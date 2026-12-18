import type { RawListing } from '@sourcing/shared'
import { readJson, writeJson } from './jsonFile'
import type { SourceName } from './sources'

const KEEP_DAYS = 90
const DAY_MS = 86_400_000

type Data = Partial<Record<SourceName, Record<string, string>>>

/** Listings the Worker has already answered for, by source and sourceId. */
export interface SeenStore {
  has(source: SourceName, sourceId: string): boolean
  /** Record listings the Worker accepted or skipped. Never call this for queued listings. */
  record(listings: RawListing[]): void
}

/** File-backed seen-store: {[source]: {[sourceId]: isoDate}}. Entries older than 90 days are pruned on load. */
export function createSeenStore(file: string, now: () => Date = () => new Date(), log?: (msg: string) => void): SeenStore {
  const loaded = readJson<Data>(file, {}, log)
  const cutoff = now().getTime() - KEEP_DAYS * DAY_MS
  const data: Data = {}
  for (const [source, ids] of Object.entries(loaded && typeof loaded === 'object' ? loaded : {})) {
    const kept = Object.entries(ids ?? {}).filter(([, at]) => Date.parse(at) >= cutoff)
    data[source as SourceName] = Object.fromEntries(kept)
  }

  return {
    has: (source, sourceId) => Boolean(data[source]?.[sourceId]),
    record(listings) {
      if (listings.length === 0) return
      const at = now().toISOString()
      for (const l of listings) (data[l.source] ??= {})[l.sourceId] = at
      writeJson(file, data)
    },
  }
}
