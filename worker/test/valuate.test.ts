import { describe, it, expect, vi } from 'vitest'
import { valuatePending } from '../src/valuate'
import { memoryStore, type CarRow } from '../src/store'
import { env, fetchSeq, later, NOW, reply, specscanOk, VIN1, VIN2, VIN3 } from './helpers'

function car(id: string, vin: string, over: Partial<CarRow> = {}): CarRow {
  return {
    id, vin, fuzzy_key: '2019|porsche|911|14', year: 2019, make: 'Porsche', model: '911', trim: null,
    mileage: 14000, status: 'pending_value', alert: null, alerted_at: null,
    first_seen_at: NOW, last_seen_at: NOW, is_relist: false, distance_miles: 139, title_status: 'clean',
    last_event: 'new', last_event_at: NOW, retry_after: null, ...over,
  }
}

function seeded(cars: CarRow[], price = 160000) {
  return memoryStore({
    cars,
    posts: cars.map((c, i) => ({
      id: `p${i}`, car_id: c.id, source: 'facebook' as const, source_id: `fb-${i}`, url: `https://fb/${i}`,
      title: '2019 Porsche 911 GT3', description: '', price, location_text: 'Raleigh, NC', photo_urls: [],
      first_seen_at: NOW, last_seen_at: NOW,
    })),
  })
}

const run = later(5)

describe('valuatePending', () => {
  it('values a pending car: saves the valuation with max buy and margin, marks it valued, alerts', async () => {
    const store = seeded([car('c1', VIN1)])
    const notify = vi.fn(async () => {})
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn, notify })

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(JSON.parse((fetchFn.mock.calls[0] as any)[1].body)).toMatchObject({ vin: VIN1, mileage: 14000 })
    expect(store.tables.cars[0]).toMatchObject({ status: 'valued', alert: 'push' })
    expect(store.tables.valuations).toEqual([
      {
        car_id: 'c1', market_value: 180000, range_low: 170000, range_high: 190000, confidence: 'high',
        listings: 12, withheld: [], max_buy: 159000, margin: 0.1, raw: specscanOk(), valued_at: run,
      },
    ])
    expect(notify).toHaveBeenCalledWith('c1', 'new')
  })

  it('429 on car 1: every car stays pending_value with retry_after, none marked no_deal (Review Focus 3)', async () => {
    const store = seeded([car('c1', VIN1), car('c2', VIN2, { first_seen_at: later(1) }), car('c3', VIN3, { first_seen_at: later(2) })])
    const fetchFn = fetchSeq(() => reply({ error: 'daily_cap' }, 429, { 'Retry-After': '3600' }))
    await valuatePending(store, env, run, { fetchFn })

    expect(fetchFn).toHaveBeenCalledTimes(1)
    for (const c of store.tables.cars) {
      expect(c.status).toBe('pending_value')
      expect(c.alert).toBeNull()
      expect(c.retry_after).toBe(later(65))
    }
    expect(store.tables.valuations).toHaveLength(0)

    // Before Retry-After passes nothing is tried; afterwards the cars are valued.
    const ok = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, later(30), { fetchFn: ok })
    expect(ok).not.toHaveBeenCalled()
    await valuatePending(store, env, later(65), { fetchFn: ok })
    expect(ok).toHaveBeenCalledTimes(3)
    expect(store.tables.cars.every((c) => c.status === 'valued')).toBe(true)
  })

  it('503 mid-run stops the run and defers the remaining cars', async () => {
    const store = seeded([car('c1', VIN1), car('c2', VIN2, { first_seen_at: later(1) }), car('c3', VIN3, { first_seen_at: later(2) })])
    const fetchFn = fetchSeq(() => reply(specscanOk()), () => reply({}, 503))
    await valuatePending(store, env, run, { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['valued', 'pending_value', 'pending_value'])
    expect(store.tables.cars[0].retry_after).toBeNull()
    expect(store.tables.cars[1].retry_after).toBe(later(15))
    expect(store.tables.cars[2].retry_after).toBe(later(15))
  })

  it('skips a car whose retry_after is in the future', async () => {
    const store = seeded([car('c1', VIN1, { retry_after: later(10) }), car('c2', VIN2, { retry_after: run })])
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['pending_value', 'valued'])
  })

  it('fatal marks the car error and the next car is still valued', async () => {
    const store = seeded([car('c1', VIN1), car('c2', VIN2, { first_seen_at: later(1) })])
    const fetchFn = fetchSeq(() => reply({ error: 'invalid_vin' }, 400), () => reply(specscanOk()))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await valuatePending(store, env, run, { fetchFn })
    expect(store.tables.cars.map((c) => c.status)).toEqual(['error', 'valued'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid_vin'))
    warn.mockRestore()
  })

  it('a valuation with no market value alerts page and stores no max buy', async () => {
    const store = seeded([car('c1', VIN1)])
    const notify = vi.fn(async () => {})
    const fetchFn = fetchSeq(() =>
      reply(specscanOk({ market_value: null, range_low: null, range_high: null, confidence: null, withheld: ['too_few_listings'] })),
    )
    await valuatePending(store, env, run, { fetchFn, notify })
    expect(store.tables.cars[0]).toMatchObject({ status: 'valued', alert: 'page' })
    expect(store.tables.valuations[0]).toMatchObject({ market_value: null, confidence: 'withheld', max_buy: null, margin: null })
    expect(notify).not.toHaveBeenCalled()
  })

  it('a car with no known price alerts page', async () => {
    const store = seeded([car('c1', VIN1)])
    store.tables.posts[0].price = null
    await valuatePending(store, env, run, { fetchFn: fetchSeq(() => reply(specscanOk())) })
    expect(store.tables.cars[0].alert).toBe('page')
  })

  it('low confidence goes to review, a far car uses the far factor', async () => {
    const store = seeded([car('c1', VIN1), car('c2', VIN2, { distance_miles: 1306, first_seen_at: later(1) })])
    // far limit = 159,000 × 0.90 = 143,100 → 160,000 asking is no deal
    const fetchFn = fetchSeq(() => reply(specscanOk({ confidence: 'low' })), () => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn })
    expect(store.tables.cars.map((c) => c.alert)).toEqual(['review', 'no_deal'])
  })

  it('values at most 20 cars per run, oldest first', async () => {
    const vins = Array.from({ length: 21 }, (_, i) => `${VIN1}-${i}`)
    const store = seeded(vins.map((v, i) => car(`c${i}`, v, { first_seen_at: later(21 - i) })))
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(20)
    expect(store.tables.cars.find((c) => c.id === 'c0')!.status).toBe('pending_value')
  })

  it('uses stored settings over the defaults', async () => {
    const store = seeded([car('c1', VIN1)])
    store.tables.settings = { reconTransport: 20000 }
    await valuatePending(store, env, run, { fetchFn: fetchSeq(() => reply(specscanOk())) })
    // 180,000 × 0.9 − 20,000 = 142,000; × 1.05 = 149,100 < 160,000
    expect(store.tables.cars[0].alert).toBe('no_deal')
    expect(store.tables.valuations[0].max_buy).toBe(142000)
  })
})
