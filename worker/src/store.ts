import { DEFAULT_SETTINGS, type Confidence, type Settings } from '@sourcing/shared'

// Row types use the column names of supabase/migrations/001_init.sql. Timestamps are ISO strings.

export type CarStatus = 'new' | 'needs_vin' | 'pending_value' | 'valued' | 'error'
export type Alert = 'push' | 'review' | 'page' | 'no_deal'
export type CarEvent = 'new' | 'relist' | 'price_drop'

export type CarRow = {
  id: string
  vin: string | null
  fuzzy_key: string
  year: number | null
  make: string
  model: string | null
  trim: string | null
  mileage: number | null
  status: CarStatus
  alert: Alert | null
  alerted_at: string | null
  first_seen_at: string
  last_seen_at: string
  is_relist: boolean
  distance_miles: number | null
  title_status: string | null
  last_event: CarEvent | null
  last_event_at: string | null
  retry_after: string | null
}

export type PostRow = {
  id: string
  car_id: string
  source: 'facebook' | 'craigslist'
  source_id: string
  url: string
  title: string | null
  description: string | null
  price: number | null
  location_text: string | null
  photo_urls: string[]
  first_seen_at: string
  last_seen_at: string
}

export type PriceHistoryRow = { post_id: string; price: number | null; seen_at: string }

export type ValuationRow = {
  car_id: string
  market_value: number | null
  range_low: number | null
  range_high: number | null
  confidence: Confidence
  listings: number
  withheld: string[]
  max_buy: number | null
  margin: number | null
  raw: unknown
  valued_at: string
}

export type HealthSource = 'facebook' | 'craigslist' | 'specscan'

export type SourceHealthRow = {
  source: HealthSource
  last_ok_at: string | null
  last_error: string | null
  paused: boolean
  alerted: boolean
  /** Facebook / Craigslist: the "has not reported in" push went out; cleared by the next ok report. */
  stale_alerted: boolean
}

export type OutcomeStatus = 'passed' | 'contacted' | 'bought' | 'sold'

export type OutcomeRow = {
  car_id: string
  status: OutcomeStatus
  price_paid: number | null
  sold_price: number | null
  notes: string | null
  updated_at: string
}

/** Page tabs: deals = alert push, review = alert review, needs_vin = status needs_vin, all = every car. */
export type CarTab = 'deals' | 'needs_vin' | 'review' | 'all'

export type ReviewedCar = { car: CarRow; valuation: ValuationRow }

export type NewCar = Omit<CarRow, 'id'>
export type NewPost = Omit<PostRow, 'id'>

/** Every database read/write the Worker's ingest and valuation do. */
export interface Store {
  loadSettings(): Promise<Settings>
  findPost(source: PostRow['source'], sourceId: string): Promise<PostRow | null>
  getCar(id: string): Promise<CarRow | null>
  findCarByVin(vin: string): Promise<CarRow | null>
  findCarsByFuzzyKeys(keys: string[]): Promise<CarRow[]>
  insertCar(car: NewCar): Promise<CarRow>
  updateCar(id: string, patch: Partial<NewCar>): Promise<void>
  insertPost(post: NewPost): Promise<PostRow>
  updatePost(id: string, patch: Partial<NewPost>): Promise<void>
  listPosts(carId: string): Promise<PostRow[]>
  addPriceHistory(row: PriceHistoryRow): Promise<void>
  /** `pending_value` cars whose retry_after is null or ≤ now, newest first_seen_at first. */
  listPendingCars(now: string, limit: number): Promise<CarRow[]>
  /** Set retry_after on every `pending_value` car whose retry_after is null or earlier. */
  deferPendingCars(retryAfter: string): Promise<void>
  /**
   * Move up to `limit` `error` cars whose retry_after is null or ≤ now back to `pending_value`
   * (retry_after cleared). Returns how many moved.
   */
  requeueErrorCars(now: string, limit: number): Promise<number>
  saveValuation(row: ValuationRow): Promise<void>
  latestValuation(carId: string): Promise<ValuationRow | null>
  /**
   * Claim a `pending_value` car for valuation: set retry_after = until, but only if retry_after
   * is null or ≤ now. False when another run already holds it.
   */
  claimCar(id: string, now: string, until: string): Promise<boolean>
  /**
   * `push` cars not yet alerted for their latest event: alerted_at null, or last_event
   * relist / price_drop with last_event_at > alerted_at. Newest last_event_at first.
   */
  listUnsentPushes(limit: number): Promise<CarRow[]>
  /** `review` cars whose latest valuation is at or after `since`, with that valuation; newest first. */
  listReviewedSince(since: string): Promise<ReviewedCar[]>
  getSourceHealth(source: HealthSource): Promise<SourceHealthRow | null>
  /** Insert or update the source's health row. */
  updateSourceHealth(source: HealthSource, patch: Partial<Omit<SourceHealthRow, 'source'>>): Promise<void>

  // Page API
  /**
   * Cars on a tab, newest last_event_at first (nulls last), at most `limit`. A non-empty `q`
   * keeps cars whose make/model/trim/vin contains it (case-insensitive), whose year equals it,
   * or that have a post whose title contains it.
   */
  listCars(tab: CarTab, q: string, limit: number): Promise<CarRow[]>
  listPostsForCars(carIds: string[]): Promise<PostRow[]>
  /** The latest valuation of each car that has one. */
  latestValuationsForCars(carIds: string[]): Promise<ValuationRow[]>
  outcomesForCars(carIds: string[]): Promise<OutcomeRow[]>
  upsertOutcome(row: OutcomeRow): Promise<void>
  saveSettings(settings: Settings): Promise<void>
  listSourceHealth(): Promise<SourceHealthRow[]>
  countCarsByStatus(status: CarStatus): Promise<number>
}

/** Stored settings over the defaults; `margins` is merged key by key. */
export function mergeSettings(stored: unknown): Settings {
  if (!stored || typeof stored !== 'object') return DEFAULT_SETTINGS
  const s = stored as Partial<Settings>
  const margins = s.margins && typeof s.margins === 'object' ? s.margins : {}
  return { ...DEFAULT_SETTINGS, ...s, margins: { ...DEFAULT_SETTINGS.margins, ...margins } }
}

/** The text form of a search: trimmed, lowercased. */
export const searchText = (q: string) => q.trim().toLowerCase()

/** The year a search names, when it is exactly four digits; else null. */
export const yearQuery = (q: string): number | null => (/^\d{4}$/.test(q) ? Number(q) : null)

export const ts = (s: string) => Date.parse(s)

/** True when a `push` car has not been alerted for its latest event. */
export function isUnsentPush(c: Pick<CarRow, 'alert' | 'alerted_at' | 'last_event' | 'last_event_at'>): boolean {
  if (c.alert !== 'push') return false
  if (c.alerted_at === null) return true
  return (
    (c.last_event === 'relist' || c.last_event === 'price_drop') &&
    c.last_event_at !== null &&
    ts(c.last_event_at) > ts(c.alerted_at)
  )
}

export { memoryStore, type MemoryTables } from './store-memory'
export { supabaseStore } from './store-supabase'
