import type { Settings } from '@sourcing/shared'
import type { Log } from './log'
import type { SourceName } from './sources'

const TIMEOUT_MS = 30_000

export type HealthReport = { ok: true } | { ok: false; error: string }
export type SourceHealth = { paused: boolean }

/** The Worker's health and settings routes, called with the ingest key. Failures are logged and become null. */
export interface WorkerApi {
  /** Paused state per scraped source, or null when the Worker could not be reached. */
  getHealth(): Promise<Partial<Record<SourceName, SourceHealth>> | null>
  /** The settings Connor edits on the page, or null when the Worker could not be reached. */
  getSettings(): Promise<Settings | null>
  reportHealth(source: SourceName, report: HealthReport): Promise<void>
}

export type WorkerApiOptions = { baseUrl: string; key: string; fetchFn?: typeof fetch; log: Log }

export function createWorkerApi({ baseUrl, key, fetchFn = fetch, log }: WorkerApiOptions): WorkerApi {
  const base = baseUrl.replace(/\/+$/, '')

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown | null> {
    if (!base) return null // --save-fixtures without a Worker configured
    try {
      const res = await fetchFn(`${base}${path}`, {
        method,
        headers: { 'X-Ingest-Key': key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) {
        log(`worker: ${method} ${path} → HTTP ${res.status}`)
        return null
      }
      return await res.json()
    } catch (e) {
      log(`worker: ${method} ${path} failed: ${e instanceof Error ? e.message : e}`)
      return null
    }
  }

  return {
    async getHealth() {
      const body = (await call('GET', '/api/health')) as { sources?: ({ source?: unknown; paused?: unknown } | null)[] } | null
      if (!body || typeof body !== 'object' || !Array.isArray(body.sources)) return null
      const out: Partial<Record<SourceName, SourceHealth>> = {}
      for (const s of body.sources) {
        if (!s || typeof s !== 'object') return null // malformed answer: use the last-known state
        if (s.source === 'facebook' || s.source === 'craigslist') out[s.source] = { paused: s.paused === true }
      }
      return out
    },
    async getSettings() {
      const body = (await call('GET', '/api/settings')) as { settings?: unknown } | null
      const s = body?.settings as Settings | undefined
      return s && typeof s === 'object' && Array.isArray(s.makes) ? s : null
    },
    async reportHealth(source, report) {
      await call('POST', `/api/health/${source}`, report)
    },
  }
}
