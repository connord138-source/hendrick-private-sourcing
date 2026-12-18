import { createClient } from '@supabase/supabase-js'
import { DEFAULT_SETTINGS, type Confidence, type Settings } from '@sourcing/shared'
import type { Env } from './env'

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
  /** `pending_value` cars whose retry_after is null or ≤ now, oldest first_seen_at first. */
  listPendingCars(now: string, limit: number): Promise<CarRow[]>
  /** Set retry_after on every `pending_value` car whose retry_after is null or earlier. */
  deferPendingCars(retryAfter: string): Promise<void>
  saveValuation(row: ValuationRow): Promise<void>
  latestValuation(carId: string): Promise<ValuationRow | null>
}

function mergeSettings(stored: unknown): Settings {
  return stored && typeof stored === 'object' ? { ...DEFAULT_SETTINGS, ...(stored as Partial<Settings>) } : DEFAULT_SETTINGS
}

const ts = (s: string) => Date.parse(s)

export type MemoryTables = {
  cars: CarRow[]
  posts: PostRow[]
  price_history: PriceHistoryRow[]
  valuations: ValuationRow[]
  /** `settings.data` of row 1; null when the row is missing. */
  settings: Partial<Settings> | null
}

/** In-memory Store for tests; behaves like supabaseStore. `tables` is exposed for assertions. */
export function memoryStore(seed: Partial<MemoryTables> = {}): Store & { tables: MemoryTables } {
  const tables: MemoryTables = {
    cars: [...(seed.cars ?? [])],
    posts: [...(seed.posts ?? [])],
    price_history: [...(seed.price_history ?? [])],
    valuations: [...(seed.valuations ?? [])],
    settings: seed.settings ?? null,
  }
  let nextId = 1
  const id = (prefix: string) => `${prefix}-${nextId++}`
  const copy = <T>(row: T | undefined): T | null => (row ? structuredClone(row) : null)

  return {
    tables,
    async loadSettings() {
      return mergeSettings(tables.settings)
    },
    async findPost(source, sourceId) {
      return copy(tables.posts.find((p) => p.source === source && p.source_id === sourceId))
    },
    async getCar(carId) {
      return copy(tables.cars.find((c) => c.id === carId))
    },
    async findCarByVin(vin) {
      return copy(tables.cars.find((c) => c.vin === vin))
    },
    async findCarsByFuzzyKeys(keys) {
      return tables.cars.filter((c) => keys.includes(c.fuzzy_key)).map((c) => structuredClone(c))
    },
    async insertCar(car) {
      if (car.vin && tables.cars.some((c) => c.vin === car.vin)) throw new Error('duplicate vin')
      const row = { ...structuredClone(car), id: id('car') }
      tables.cars.push(row)
      return structuredClone(row)
    },
    async updateCar(carId, patch) {
      const row = tables.cars.find((c) => c.id === carId)
      if (!row) throw new Error(`no car ${carId}`)
      if (patch.vin && tables.cars.some((c) => c.id !== carId && c.vin === patch.vin)) throw new Error('duplicate vin')
      Object.assign(row, structuredClone(patch))
    },
    async insertPost(post) {
      if (tables.posts.some((p) => p.source === post.source && p.source_id === post.source_id)) throw new Error('duplicate post')
      const row = { ...structuredClone(post), id: id('post') }
      tables.posts.push(row)
      return structuredClone(row)
    },
    async updatePost(postId, patch) {
      const row = tables.posts.find((p) => p.id === postId)
      if (!row) throw new Error(`no post ${postId}`)
      Object.assign(row, structuredClone(patch))
    },
    async listPosts(carId) {
      return tables.posts.filter((p) => p.car_id === carId).map((p) => structuredClone(p))
    },
    async addPriceHistory(row) {
      tables.price_history.push({ ...row })
    },
    async listPendingCars(now, limit) {
      return tables.cars
        .filter((c) => c.status === 'pending_value' && (c.retry_after === null || ts(c.retry_after) <= ts(now)))
        .sort((a, b) => ts(a.first_seen_at) - ts(b.first_seen_at))
        .slice(0, limit)
        .map((c) => structuredClone(c))
    },
    async deferPendingCars(retryAfter) {
      for (const c of tables.cars) {
        if (c.status === 'pending_value' && (c.retry_after === null || ts(c.retry_after) < ts(retryAfter))) {
          c.retry_after = retryAfter
        }
      }
    },
    async saveValuation(row) {
      tables.valuations.push(structuredClone(row))
    },
    async latestValuation(carId) {
      const rows = tables.valuations.filter((v) => v.car_id === carId)
      rows.sort((a, b) => ts(b.valued_at) - ts(a.valued_at))
      return copy(rows[0])
    },
  }
}

/** Supabase-backed Store (service key, bypasses RLS). Thin mapping; not unit tested. */
export function supabaseStore(env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_SERVICE_KEY'>): Store {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const check = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(`supabase: ${r.error.message}`)
    return r.data
  }
  const toValuation = (v: any): ValuationRow => ({ ...v, margin: v.margin === null ? null : Number(v.margin) })

  return {
    async loadSettings() {
      const row = check(await db.from('settings').select('data').eq('id', 1).maybeSingle())
      return mergeSettings(row?.data)
    },
    async findPost(source, sourceId) {
      return check(await db.from('posts').select('*').eq('source', source).eq('source_id', sourceId).maybeSingle())
    },
    async getCar(carId) {
      return check(await db.from('cars').select('*').eq('id', carId).maybeSingle())
    },
    async findCarByVin(vin) {
      return check(await db.from('cars').select('*').eq('vin', vin).maybeSingle())
    },
    async findCarsByFuzzyKeys(keys) {
      return check(await db.from('cars').select('*').in('fuzzy_key', keys)) ?? []
    },
    async insertCar(car) {
      return check(await db.from('cars').insert(car).select('*').single()) as CarRow
    },
    async updateCar(carId, patch) {
      check(await db.from('cars').update(patch).eq('id', carId))
    },
    async insertPost(post) {
      return check(await db.from('posts').insert(post).select('*').single()) as PostRow
    },
    async updatePost(postId, patch) {
      check(await db.from('posts').update(patch).eq('id', postId))
    },
    async listPosts(carId) {
      return check(await db.from('posts').select('*').eq('car_id', carId)) ?? []
    },
    async addPriceHistory(row) {
      check(await db.from('price_history').insert(row))
    },
    async listPendingCars(now, limit) {
      return (
        check(
          await db
            .from('cars')
            .select('*')
            .eq('status', 'pending_value')
            .or(`retry_after.is.null,retry_after.lte.${now}`)
            .order('first_seen_at', { ascending: true })
            .limit(limit),
        ) ?? []
      )
    },
    async deferPendingCars(retryAfter) {
      check(
        await db
          .from('cars')
          .update({ retry_after: retryAfter })
          .eq('status', 'pending_value')
          .or(`retry_after.is.null,retry_after.lt.${retryAfter}`),
      )
    },
    async saveValuation(row) {
      check(await db.from('valuations').insert(row))
    },
    async latestValuation(carId) {
      const row = check(
        await db.from('valuations').select('*').eq('car_id', carId).order('valued_at', { ascending: false }).limit(1).maybeSingle(),
      )
      return row ? toValuation(row) : null
    },
  }
}
