import { createClient } from '@supabase/supabase-js'
import type { Env } from './env'
import {
  isUnsentPush, mergeSettings, searchText, yearQuery,
  type CarRow, type OutcomeRow, type PostRow, type ReviewedCar, type SourceHealthRow, type Store, type ValuationRow,
} from './store'

/** Cap on post matches for a title search; their car ids go into one `id.in.(…)` filter. */
const TITLE_MATCHES = 500
/** Cap on candidate rows read for unsent pushes (the newest ones). */
const UNSENT_CANDIDATES = 50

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
            .order('first_seen_at', { ascending: false })
            .limit(limit),
        ) ?? []
      )
    },
    async requeueErrorCars(now, limit) {
      const due: { id: string }[] =
        check(
          await db.from('cars').select('id').eq('status', 'error').or(`retry_after.is.null,retry_after.lte.${now}`).limit(limit),
        ) ?? []
      if (due.length === 0) return 0
      check(
        await db.from('cars').update({ status: 'pending_value', retry_after: null }).eq('status', 'error').in('id', due.map((c) => c.id)),
      )
      return due.length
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
    async claimCar(carId, now, until) {
      const rows = check(
        await db
          .from('cars')
          .update({ retry_after: until })
          .eq('id', carId)
          .eq('status', 'pending_value')
          .or(`retry_after.is.null,retry_after.lte.${now}`)
          .select('id'),
      )
      return (rows ?? []).length === 1
    },
    async listUnsentPushes(limit) {
      // PostgREST cannot compare two columns, so fetch the candidates and finish the test here.
      const rows: CarRow[] =
        check(
          await db
            .from('cars')
            .select('*')
            .eq('alert', 'push')
            .or('alerted_at.is.null,last_event.in.(relist,price_drop)')
            .order('last_event_at', { ascending: false, nullsFirst: false })
            .limit(UNSENT_CANDIDATES),
        ) ?? []
      return rows.filter(isUnsentPush).slice(0, limit)
    },
    async listReviewedSince(since) {
      // Valuations in the window first (bounded by time), then only their cars that are on review.
      const vals: any[] =
        check(await db.from('valuations').select('*').gte('valued_at', since).order('valued_at', { ascending: false })) ?? []
      if (vals.length === 0) return []
      const ids = [...new Set(vals.map((v) => v.car_id as string))]
      const cars: CarRow[] = check(await db.from('cars').select('*').in('id', ids).eq('alert', 'review')) ?? []
      const out: ReviewedCar[] = []
      for (const car of cars) {
        const v = vals.find((x) => x.car_id === car.id) // newest first, so the latest
        if (v) out.push({ car, valuation: toValuation(v) })
      }
      return out.sort((a, b) => Date.parse(b.valuation.valued_at) - Date.parse(a.valuation.valued_at))
    },
    async getSourceHealth(source) {
      return check(await db.from('source_health').select('*').eq('source', source).maybeSingle())
    },
    async updateSourceHealth(source, patch) {
      check(await db.from('source_health').upsert({ source, ...patch }, { onConflict: 'source' }))
    },
    async listCars(tab, q, limit) {
      let query = db.from('cars').select('*')
      if (tab === 'deals') query = query.eq('alert', 'push')
      else if (tab === 'review') query = query.eq('alert', 'review')
      else if (tab === 'needs_vin') query = query.eq('status', 'needs_vin')
      // Values go inside double quotes in the `or` filter; quotes, backslashes and wildcards are dropped.
      const text = searchText(q).replace(/["\\*%]/g, ' ').trim()
      if (text !== '') {
        const posts: { car_id: string }[] =
          check(await db.from('posts').select('car_id').ilike('title', `%${text}%`).limit(TITLE_MATCHES)) ?? []
        const ors = ['make', 'model', 'trim', 'vin'].map((col) => `${col}.ilike."*${text}*"`)
        const year = yearQuery(text)
        if (year !== null) ors.push(`year.eq.${year}`)
        const ids = [...new Set(posts.map((p) => p.car_id))]
        if (ids.length > 0) ors.push(`id.in.(${ids.join(',')})`)
        query = query.or(ors.join(','))
      }
      return check(await query.order('last_event_at', { ascending: false, nullsFirst: false }).limit(limit)) ?? []
    },
    async listPostsForCars(carIds) {
      if (carIds.length === 0) return []
      return check(await db.from('posts').select('*').in('car_id', carIds)) ?? []
    },
    async latestValuationsForCars(carIds) {
      if (carIds.length === 0) return []
      const rows: any[] =
        check(await db.from('valuations').select('*').in('car_id', carIds).order('valued_at', { ascending: false })) ?? []
      const latest = new Map<string, ValuationRow>()
      for (const v of rows) if (!latest.has(v.car_id)) latest.set(v.car_id, toValuation(v))
      return [...latest.values()]
    },
    async outcomesForCars(carIds) {
      if (carIds.length === 0) return []
      return (check(await db.from('outcomes').select('*').in('car_id', carIds)) ?? []) as OutcomeRow[]
    },
    async upsertOutcome(row) {
      check(await db.from('outcomes').upsert(row, { onConflict: 'car_id' }))
    },
    async saveSettings(settings) {
      check(await db.from('settings').upsert({ id: 1, data: settings }, { onConflict: 'id' }))
    },
    async listSourceHealth() {
      return (check(await db.from('source_health').select('*')) ?? []) as SourceHealthRow[]
    },
    async countCarsByStatus(status) {
      const r = await db.from('cars').select('id', { count: 'exact', head: true }).eq('status', status)
      if (r.error) throw new Error(`supabase: ${r.error.message}`)
      return r.count ?? 0
    },
  }
}

