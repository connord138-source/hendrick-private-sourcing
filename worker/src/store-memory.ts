import { isUnsentPush, mergeSettings, ts, type CarRow, type PostRow, type PriceHistoryRow, type SourceHealthRow, type Store, type ValuationRow } from './store'
import type { Settings } from '@sourcing/shared'

export type MemoryTables = {
  cars: CarRow[]
  posts: PostRow[]
  price_history: PriceHistoryRow[]
  valuations: ValuationRow[]
  source_health: SourceHealthRow[]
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
    source_health: [...(seed.source_health ?? [])],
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
    async claimCar(carId, now, until) {
      const c = tables.cars.find((x) => x.id === carId)
      if (!c || c.status !== 'pending_value' || (c.retry_after !== null && ts(c.retry_after) > ts(now))) return false
      c.retry_after = until
      return true
    },
    async listUnsentPushes(limit) {
      const at = (c: CarRow) => ts(c.last_event_at ?? c.first_seen_at)
      return tables.cars.filter(isUnsentPush).sort((a, b) => at(a) - at(b)).slice(0, limit).map((c) => structuredClone(c))
    },
    async listReviewedSince(since) {
      const out = []
      for (const car of tables.cars.filter((c) => c.alert === 'review')) {
        const valuation = await this.latestValuation(car.id)
        if (valuation && ts(valuation.valued_at) >= ts(since)) out.push({ car: structuredClone(car), valuation })
      }
      return out.sort((a, b) => ts(b.valuation.valued_at) - ts(a.valuation.valued_at))
    },
    async getSourceHealth(source) {
      return copy(tables.source_health.find((h) => h.source === source))
    },
    async updateSourceHealth(source, patch) {
      const row = tables.source_health.find((h) => h.source === source)
      if (row) Object.assign(row, patch)
      else tables.source_health.push({ source, last_ok_at: null, last_error: null, paused: false, alerted: false, ...patch })
    },
  }
}


