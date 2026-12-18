import { describe, it, expect, vi } from 'vitest'
import { requeueErrorCars, valuatePending } from '../src/valuate'
import { memoryStore, type CarRow } from '../src/store'
import { env, fetchRouter, fetchSeq, later, NOW, reply, specscanOk, VIN1, VIN2, VIN3 } from './helpers'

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
    const store = seeded([car('c1', VIN1, { first_seen_at: later(2) }), car('c2', VIN2, { first_seen_at: later(1) }), car('c3', VIN3)])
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

  it('a car-specific fatal (invalid_vin) marks the car error until a day later, and the next car is still valued', async () => {
    const store = seeded([car('c1', VIN1, { first_seen_at: later(1) }), car('c2', VIN2)])
    const fetchFn = fetchSeq(() => reply({ error: 'invalid_vin' }, 400), () => reply(specscanOk()))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await valuatePending(store, env, run, { fetchFn })
    expect(store.tables.cars.map((c) => c.status)).toEqual(['error', 'valued'])
    expect(store.tables.cars[0].retry_after).toBe(later(24 * 60, run))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid_vin'))
    warn.mockRestore()
  })

  it.each([
    ['not_found', () => reply({ error: 'not_found' }, 404)],
    ['http_404', () => new Response('<html>Not Found</html>', { status: 404 })],
    ['bad_response', () => reply({ ok: false })],
    ['http_418', () => new Response('', { status: 418 })],
  ])('F5: a setup error (%s) stops the run, cars stay pending_value, one health alert across two runs', async (error, answer) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = seeded([car('c1', VIN1), car('c2', VIN2, { first_seen_at: later(1) })])
    const r = fetchRouter(answer)
    await valuatePending(store, env, run, { fetchFn: r.fn })
    expect(r.specscanCalls()).toBe(1)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['pending_value', 'pending_value'])
    expect(r.pushes).toEqual([expect.objectContaining({ message: `SpecScan error: ${error}` })])
    expect(store.tables.source_health).toEqual([expect.objectContaining({ source: 'specscan', alerted: true, last_error: error })])

    await valuatePending(store, env, later(30), { fetchFn: r.fn })
    expect(r.pushes).toHaveLength(1)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['pending_value', 'pending_value'])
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
    const store = seeded([car('c1', VIN1, { first_seen_at: later(1) }), car('c2', VIN2, { distance_miles: 1306 })])
    // far limit = 159,000 × 0.90 = 143,100 → 160,000 asking is no deal
    const fetchFn = fetchSeq(() => reply(specscanOk({ confidence: 'low' })), () => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn })
    expect(store.tables.cars.map((c) => c.alert)).toEqual(['review', 'no_deal'])
  })

  it('values at most 20 cars per run, newest first', async () => {
    const vins = Array.from({ length: 21 }, (_, i) => `${VIN1}-${i}`)
    const store = seeded(vins.map((v, i) => car(`c${i}`, v, { first_seen_at: later(21 - i) })))
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, run, { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(20)
    expect(store.tables.cars.find((c) => c.id === 'c20')!.status).toBe('pending_value')
    expect(JSON.parse((fetchFn.mock.calls[0] as any)[1].body).vin).toBe(`${VIN1}-0`)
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

describe('one bad car (re-review)', () => {
  it('a car whose answer is fatal but not car-specific alerts once and is not retried for 24 h', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const BAD = `${VIN1}-bad`
    // The bad car is the newest, so it comes first in the queue.
    const cars = [car('bad', BAD, { first_seen_at: later(100) }), ...Array.from({ length: 10 }, (_, i) => car(`g${i}`, `${VIN2}-${i}`, { first_seen_at: later(i) }))]
    const store = seeded(cars)
    const pushes: string[] = []
    let badCalls = 0
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://api.pushover.net/1/messages.json') {
        pushes.push(String(new URLSearchParams(String(init?.body)).get('message')))
        return reply({ status: 1 })
      }
      if (JSON.parse(String(init?.body)).vin === BAD) {
        badCalls++
        return reply({ ok: true })
      }
      return reply(specscanOk())
    }) as unknown as typeof fetch
    for (let i = 0; i < 12; i++) await valuatePending(store, env, later(5 + 5 * i), { fetchFn })
    expect(pushes).toEqual(['SpecScan error: bad_response'])
    expect(badCalls).toBe(1)
    const bad = store.tables.cars.find((c) => c.id === 'bad')!
    expect(bad).toMatchObject({ status: 'pending_value', retry_after: later(5 + 24 * 60) })
    expect(store.tables.cars.filter((c) => c.status === 'valued')).toHaveLength(10)
    warn.mockRestore()
  })
})

describe('requeueErrorCars (daily)', () => {
  it('F5: error cars due again (retry_after passed or unset) go back to pending_value, at most 20 a day', async () => {
    const due = Array.from({ length: 21 }, (_, i) => car(`e${i}`, `${VIN1}-${i}`, { status: 'error', retry_after: later(-i) }))
    const store = seeded([
      ...due,
      car('legacy', VIN2, { status: 'error', retry_after: null }),
      car('recent', VIN3, { status: 'error', retry_after: later(60) }),
      car('fine', 'X', { status: 'valued' }),
    ])
    expect(await requeueErrorCars(store, NOW)).toBe(20)
    const status = (id: string) => store.tables.cars.find((c) => c.id === id)!
    expect(store.tables.cars.filter((c) => c.status === 'pending_value')).toHaveLength(20)
    expect(status('recent')).toMatchObject({ status: 'error', retry_after: later(60) })
    expect(status('fine').status).toBe('valued')
    for (const c of store.tables.cars.filter((x) => x.status === 'pending_value')) expect(c.retry_after).toBeNull()
    expect(await requeueErrorCars(store, NOW)).toBe(2)
    expect(status('recent').status).toBe('error')
  })
})
