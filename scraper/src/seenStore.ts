import { readJson, writeJson } from './jsonFile'
import type { SourceName } from './sources'

const KEEP_DAYS = 90
const DAY_MS = 86_400_000

/** accepted: the Worker stored it. rejected: the Worker skipped it (dealer, wrong make, branded title, …). */
export type SeenStatus = 'accepted' | 'rejected'
export type SeenEntry = { source: SourceName; sourceId: string; status: SeenStatus }

type Entry = { at: string; status: SeenStatus }
type Data = Partial<Record<SourceName, Record<string, Entry>>>

/** Listings the Worker has already answered for, by source and sourceId, with its answer. */
export interface SeenStore {
  /** The Worker's answer for this listing, or null when it never answered. */
  get(source: SourceName, sourceId: string): SeenStatus | null
  /**
   * Record the Worker's answers. Never call this for queued listings. An accepted listing stays
   * accepted (only its date is refreshed): a later rejection of its card-level re-send must not
   * stop it being sent again.
   */
  record(entries: SeenEntry[]): void
}

/** An entry from the file: {at, status}, or a bare date from before statuses were kept (read as accepted). */
function readEntry(raw: unknown): Entry | null {
  if (typeof raw === 'string') return { at: raw, status: 'accepted' }
  if (raw && typeof raw === 'object') {
    const { at, status } = raw as Record<string, unknown>
    if (typeof at === 'string' && (status === 'accepted' || status === 'rejected')) return { at, status }
  }
  return null
}

/** File-backed seen-store: {[source]: {[sourceId]: {at, status}}}. Entries older than 90 days are pruned on load. */
export function createSeenStore(file: string, now: () => Date = () => new Date(), log?: (msg: string) => void): SeenStore {
  const loaded = readJson<Record<string, Record<string, unknown>>>(file, {}, log)
  const cutoff = now().getTime() - KEEP_DAYS * DAY_MS
  const data: Data = {}
  for (const [source, ids] of Object.entries(loaded && typeof loaded === 'object' ? loaded : {})) {
    const kept: Record<string, Entry> = {}
    for (const [id, raw] of Object.entries(ids && typeof ids === 'object' ? ids : {})) {
      const e = readEntry(raw)
      if (e && Date.parse(e.at) >= cutoff) kept[id] = e
    }
    data[source as SourceName] = kept
  }

  return {
    get: (source, sourceId) => data[source]?.[sourceId]?.status ?? null,
    record(entries) {
      if (entries.length === 0) return
      const at = now().toISOString()
      for (const e of entries) {
        const ids = (data[e.source] ??= {})
        const status = ids[e.sourceId]?.status === 'accepted' ? 'accepted' : e.status
        ids[e.sourceId] = { at, status }
      }
      writeJson(file, data)
    },
  }
}
