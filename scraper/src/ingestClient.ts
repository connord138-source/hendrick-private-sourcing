import type { RawListing } from '@sourcing/shared'
import { readJson, writeJson } from './jsonFile'
import type { Log } from './log'
import type { SeenEntry } from './seenStore'

const BATCH = 50
const BACKOFF_MS = [2_000, 8_000, 30_000]
const TIMEOUT_MS = 60_000

export type IngestClientOptions = {
  baseUrl: string
  key: string
  /** Listings the Worker could not be reached for wait here, oldest first. */
  queueFile: string
  log: Log
  /**
   * Called with the Worker's answer for every listing of every answered batch, including flushed queue
   * batches. A listing the Worker skipped for a transient 'error' is left out, so it is tried again.
   */
  onAnswered?: (entries: SeenEntry[]) => void
  fetchFn?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export interface IngestClient {
  /** Flush the queue, then post these in batches of 50. Never throws for Worker trouble: unsent listings are queued. */
  postListings(listings: RawListing[]): Promise<void>
}

type Outcome = 'answered' | 'dropped' | 'failed'
type ListingResult = { source?: unknown; sourceId?: unknown; status?: unknown; reason?: unknown }

/**
 * The Worker's answer per listing, from its `results`. A listing with no entry (an older Worker) counts as
 * accepted, as before statuses existed.
 */
function answers(batch: RawListing[], results: unknown): SeenEntry[] {
  const byId = new Map<string, ListingResult>()
  for (const r of Array.isArray(results) ? (results as ListingResult[]) : []) {
    if (r && typeof r === 'object') byId.set(`${r.source}\u0000${r.sourceId}`, r)
  }
  const out: SeenEntry[] = []
  for (const l of batch) {
    const r = byId.get(`${l.source}\u0000${l.sourceId}`)
    if (r?.status === 'skipped' && r.reason === 'error') continue
    out.push({ source: l.source, sourceId: l.sourceId, status: r?.status === 'skipped' ? 'rejected' : 'accepted' })
  }
  return out
}

export function createIngestClient(opts: IngestClientOptions): IngestClient {
  const { key, queueFile, log, onAnswered = () => {}, fetchFn = fetch } = opts
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/ingest`

  const readQueue = (): RawListing[] => {
    const q = readJson<unknown>(queueFile, [], log)
    return Array.isArray(q) ? (q as RawListing[]) : []
  }

  /** One batch: retried 3× on network errors, 5xx and 429; 401/403 (wrong key) fail at once and queue; other 4xx dropped. */
  async function send(batch: RawListing[]): Promise<Outcome> {
    let last = ''
    let results: unknown
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': key },
          body: JSON.stringify({ listings: batch }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            accepted?: number
            skipped?: { reason: string; count: number }[]
            results?: unknown
          }
          results = body.results
          const skipped = (body.skipped ?? []).map((s) => `${s.reason} ×${s.count}`).join(', ') || 'none'
          log(`ingest: posted ${batch.length}: accepted ${body.accepted ?? '?'}, skipped ${skipped}`)
          break
        }
        if (res.status === 401 || res.status === 403) {
          // The key is wrong (or rotated): retrying will not help, but the listings are good. Keep them.
          log(`ingest: ERROR HTTP ${res.status}: the Worker rejected INGEST_KEY. Check INGEST_KEY in scraper/.env matches the Worker secret. Listings are kept in the queue.`)
          return 'failed'
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          const text = await res.text().catch(() => '')
          log(`ingest: HTTP ${res.status} ${text.slice(0, 200)}; dropped ${batch.length} listings`)
          return 'dropped'
        }
        last = `HTTP ${res.status}`
      } catch (e) {
        last = e instanceof Error ? e.message : String(e)
      }
      if (attempt >= BACKOFF_MS.length) {
        log(`ingest: Worker unreachable after ${attempt + 1} tries (${last})`)
        return 'failed'
      }
      await sleep(BACKOFF_MS[attempt])
    }
    // Outside the retry: a failed seen-store write must never cause a re-post.
    try {
      onAnswered(answers(batch, results))
    } catch (e) {
      log(`ingest: could not record seen listings: ${e instanceof Error ? e.message : e}`)
    }
    return 'answered'
  }

  async function post(listings: RawListing[]): Promise<void> {
    let queue = readQueue()
    while (queue.length > 0) {
      const batch = queue.slice(0, BATCH)
      if ((await send(batch)) === 'failed') {
        if (listings.length > 0) writeJson(queueFile, [...queue, ...listings])
        log(`ingest: ${queue.length + listings.length} listings waiting in the queue`)
        return
      }
      queue = queue.slice(batch.length)
      writeJson(queueFile, queue)
    }
    for (let i = 0; i < listings.length; i += BATCH) {
      if ((await send(listings.slice(i, i + BATCH))) === 'failed') {
        const rest = listings.slice(i)
        writeJson(queueFile, rest)
        log(`ingest: queued ${rest.length} listings`)
        return
      }
    }
  }

  // Posts run one at a time so two sources never read and write the queue file at once.
  let chain: Promise<void> = Promise.resolve()
  return {
    postListings(listings) {
      const run = chain.then(() => post(listings))
      chain = run.catch(() => {})
      return run
    },
  }
}
