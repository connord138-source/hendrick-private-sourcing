import { describe, it, expect, vi, afterEach } from 'vitest'
import { checkStaleSources, notifier, pushMessage, sendDailyDigest, sendHealthAlert, sendPush, sendUnsentPushes } from '../src/alerts'
import { handleIngest } from '../src/ingest'
import { valuatePending } from '../src/valuate'
import { memoryStore, type CarRow, type PostRow, type SourceHealthRow, type ValuationRow } from '../src/store'
import { env, fetchRouter, ingestRequest, later, listing, NOW, PUSHOVER, reply, specscanOk, VIN1, VIN2 } from './helpers'

afterEach(() => vi.restoreAllMocks())
const quiet = () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

function gt3(over: Partial<CarRow> = {}): CarRow {
  return {
    id: 'c1', vin: VIN1, fuzzy_key: '2019|porsche|911|14', year: 2019, make: 'Porsche', model: '911', trim: 'GT3',
    mileage: 14000, status: 'valued', alert: 'push', alerted_at: null,
    first_seen_at: later(-22), last_seen_at: later(-22), is_relist: false, distance_miles: 130, title_status: 'clean',
    last_event: 'new', last_event_at: later(-22), retry_after: null, ...over,
  }
}

function post(over: Partial<PostRow> = {}): PostRow {
  return {
    id: 'p1', car_id: 'c1', source: 'facebook', source_id: 'fb-1', url: 'https://fb/1', title: '2019 Porsche 911 GT3',
    description: '', price: 139500, location_text: 'Raleigh, NC', photo_urls: [], first_seen_at: NOW, last_seen_at: NOW, ...over,
  }
}

function valuation(over: Partial<ValuationRow> = {}): ValuationRow {
  return {
    car_id: 'c1', market_value: 171000, range_low: 160000, range_high: 180000, confidence: 'high', listings: 10,
    withheld: [], max_buy: 142800, margin: 0.1, raw: {}, valued_at: later(-21), ...over,
  }
}

const GT3_MESSAGE = [
  '2019 Porsche 911 GT3 · 14k mi · Raleigh (130 mi)',
  'Asking $139,500 · Max buy $142,800 · Value $171,000 (high)',
  'Facebook · new 22 min ago',
].join('\n')

describe('push message', () => {
  it('matches the format for the GT3 example', () => {
    expect(pushMessage(gt3(), valuation(), post(), NOW)).toBe(GT3_MESSAGE)
  })

  it('14,200 miles is 14.2k; no trim drops the trim; low confidence, Craigslist, price drop, hours', () => {
    const msg = pushMessage(
      gt3({ mileage: 14200, trim: null, last_event: 'price_drop', last_event_at: later(-5 * 60 - 10) }),
      valuation({ confidence: 'very_low' }),
      post({ source: 'craigslist' }),
      NOW,
    )
    expect(msg).toBe(
      [
        '2019 Porsche 911 · 14.2k mi · Raleigh (130 mi)',
        'Asking $139,500 · Max buy $142,800 · Value $171,000 (very low)',
        'Craigslist · price drop 5 h ago',
      ].join('\n'),
    )
  })

  it('distance unknown, and both city and distance unknown; relist shown in days', () => {
    const relist = { last_event: 'relist' as const, last_event_at: later(-3 * 24 * 60) }
    expect(pushMessage(gt3({ distance_miles: null, ...relist }), valuation(), post(), NOW).split('\n')).toEqual([
      '2019 Porsche 911 GT3 · 14k mi · Raleigh (distance unknown)',
      'Asking $139,500 · Max buy $142,800 · Value $171,000 (high)',
      'Facebook · relist 3 d ago',
    ])
    expect(pushMessage(gt3({ distance_miles: null }), valuation(), post({ location_text: null }), NOW).split('\n')[0]).toBe(
      '2019 Porsche 911 GT3 · 14k mi',
    )
  })
})

describe('sendPush', () => {
  it('posts the form to Pushover with priority 1 and a page link, then stamps alerted_at', async () => {
    const store = memoryStore({ cars: [gt3()], posts: [post()], valuations: [valuation()] })
    const { fn, pushes } = fetchRouter(() => reply({}))
    expect(await sendPush(gt3(), valuation(), post(), env, store, NOW, fn)).toBe(true)
    expect(fn).toHaveBeenCalledWith(PUSHOVER, expect.objectContaining({ method: 'POST' }))
    expect(pushes).toEqual([
      {
        token: 'po-token', user: 'po-user', title: 'Deal: 2019 Porsche 911', message: GT3_MESSAGE,
        url: 'https://page.example.test/#/car/c1', url_title: 'Open car', priority: '1',
      },
    ])
    expect(store.tables.cars[0].alerted_at).toBe(NOW)
  })

  it('Pushover 500 → returns false, alerted_at stays null; the next sendUnsentPushes sends and stamps it', async () => {
    quiet()
    const store = memoryStore({ cars: [gt3()], posts: [post()], valuations: [valuation()] })
    const down = fetchRouter(() => reply({}), () => reply({}, 500))
    expect(await sendPush(gt3(), valuation(), post(), env, store, NOW, down.fn)).toBe(false)
    expect(store.tables.cars[0].alerted_at).toBeNull()

    const up = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, later(5), up.fn)).toBe(1)
    expect(up.pushes).toHaveLength(1)
    expect(store.tables.cars[0].alerted_at).toBe(later(5))
  })

  it('a failed alerted_at stamp is logged and still returns true', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = memoryStore({ cars: [gt3()], posts: [post()], valuations: [valuation()] })
    store.updateCar = async () => {
      throw new Error('db down')
    }
    const { fn, pushes } = fetchRouter(() => reply({}))
    expect(await sendPush(gt3(), valuation(), post(), env, store, NOW, fn)).toBe(true)
    expect(pushes).toHaveLength(1)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('db down'))
  })

  it('a network error never throws', async () => {
    quiet()
    const store = memoryStore({ cars: [gt3()], posts: [post()], valuations: [valuation()] })
    const fn = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    expect(await sendPush(gt3(), valuation(), post(), env, store, NOW, fn)).toBe(false)
    expect(store.tables.cars[0].alerted_at).toBeNull()
  })
})

describe('sendUnsentPushes', () => {
  it('a car with alerted_at set is not pushed again', async () => {
    const store = memoryStore({ cars: [gt3({ alerted_at: later(-20) })], posts: [post()], valuations: [valuation()] })
    const { fn } = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, NOW, fn)).toBe(0)
    await notifier(store, env, NOW, fn)('c1', 'new')
    expect(fn).not.toHaveBeenCalled()
  })

  it('sends a relist after the last alert, uses the cheapest post, and sends at most 10 per run, newest first', async () => {
    const cars = Array.from({ length: 12 }, (_, i) => gt3({ id: `c${i}`, vin: null, last_event_at: later(-120 + i) }))
    cars[0] = gt3({ id: 'c0', alerted_at: later(-100), last_event: 'relist', last_event_at: later(-60) })
    const posts = cars.flatMap((c) => [
      post({ id: `${c.id}-a`, car_id: c.id, source_id: `${c.id}-a`, price: 150000 }),
      post({ id: `${c.id}-b`, car_id: c.id, source: 'craigslist', source_id: `${c.id}-b`, price: 139500 }),
    ])
    const store = memoryStore({ cars, posts, valuations: cars.map((c) => valuation({ car_id: c.id })) })
    const { pushes, fn } = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, NOW, fn)).toBe(10)
    expect(pushes[0].message).toContain('Asking $139,500')
    expect(pushes[0].message).toContain('Craigslist · relist 1 h ago')
    // The two oldest wait for the next run.
    expect(store.tables.cars.find((c) => c.id === 'c1')!.alerted_at).toBeNull()
    expect(store.tables.cars.find((c) => c.id === 'c2')!.alerted_at).toBeNull()
    expect(await sendUnsentPushes(store, env, NOW, fn)).toBe(2)
    expect(await sendUnsentPushes(store, env, NOW, fn)).toBe(0)
  })

  it('leaves a push under 2 minutes old to the immediate notify, sends it at 3 minutes', async () => {
    const store = memoryStore({
      cars: [gt3({ last_event_at: later(-60), first_seen_at: later(-60) })],
      posts: [post()],
      valuations: [valuation({ valued_at: later(-1) })],
    })
    const r = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, NOW, r.fn)).toBe(0)
    expect(r.fn).not.toHaveBeenCalled()
    expect(store.tables.cars[0].alerted_at).toBeNull()
    expect(await sendUnsentPushes(store, env, later(2), r.fn)).toBe(1)
    expect(store.tables.cars[0].alerted_at).toBe(later(2))
  })

  it('a fresh price drop is timed from last_event_at, not the older valuation', async () => {
    const car = gt3({ alerted_at: later(-100), last_event: 'price_drop', last_event_at: later(-1) })
    const store = memoryStore({ cars: [car], posts: [post()], valuations: [valuation({ valued_at: later(-200) })] })
    const r = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, NOW, r.fn)).toBe(0)
    expect(await sendUnsentPushes(store, env, later(2), r.fn)).toBe(1)
  })

  it('skips review, page and no_deal cars', async () => {
    const cars = (['review', 'page', 'no_deal'] as const).map((alert, i) => gt3({ id: `c${i}`, vin: null, alert }))
    const store = memoryStore({ cars, posts: [post()], valuations: [valuation()] })
    const { fn } = fetchRouter(() => reply({}))
    expect(await sendUnsentPushes(store, env, NOW, fn)).toBe(0)
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('push delivery through ingest and valuation', () => {
  async function ingest(store: ReturnType<typeof memoryStore>, listings: unknown[], now: string, fn: typeof fetch) {
    const res = await handleIngest(ingestRequest(listings), env, store, now, { notify: notifier(store, env, now, fn) })
    expect(res.status).toBe(200)
  }

  it('one push for the new car, none on re-ingest or cron, one more for a price drop that lowers asking', async () => {
    const store = memoryStore()
    const r = fetchRouter(() => reply(specscanOk()))
    const fb = listing({ description: `14,000 miles VIN ${VIN1}`, priceText: '$165,000' })
    await ingest(store, [fb], NOW, r.fn)
    await valuatePending(store, env, later(5), { fetchFn: r.fn, notify: notifier(store, env, later(5), r.fn) })
    expect(r.pushes).toHaveLength(1)
    expect(r.pushes[0].message).toContain('Facebook · new 5 min ago')
    expect(store.tables.cars[0].alerted_at).toBe(later(5))

    await sendUnsentPushes(store, env, later(10), r.fn)
    await ingest(store, [fb], later(60), r.fn)
    await sendUnsentPushes(store, env, later(65), r.fn)
    expect(r.pushes).toHaveLength(1)

    await ingest(store, [{ ...fb, priceText: '$160,000' }], later(120), r.fn)
    expect(r.pushes).toHaveLength(2)
    expect(r.pushes[1].message).toContain('Asking $160,000')
    expect(r.pushes[1].message).toContain('price drop 0 min ago')
    await sendUnsentPushes(store, env, later(125), r.fn)
    expect(r.pushes).toHaveLength(2)
  })

  it('a drop on the pricier of two posts records the price but raises no event and no push', async () => {
    const car = gt3({ alerted_at: later(-20) })
    const store = memoryStore({
      cars: [car],
      posts: [post({ price: 160000 }), post({ id: 'p2', source: 'craigslist', source_id: 'cl-1', price: 170000 })],
      valuations: [valuation({ market_value: 180000, max_buy: 159000 })],
    })
    const r = fetchRouter(() => reply({}))
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-1', priceText: '$165,000' })], NOW, r.fn)
    expect(store.tables.posts[1].price).toBe(165000)
    expect(store.tables.price_history).toEqual([{ post_id: 'p2', price: 165000, seen_at: NOW }])
    expect(store.tables.cars[0]).toMatchObject({ last_event: 'new', last_event_at: later(-22) })
    await sendUnsentPushes(store, env, later(5), r.fn)
    expect(r.fn).not.toHaveBeenCalled()
  })
})

describe('SpecScan key refused', () => {
  function pending(id: string, vin: string, first: string): CarRow {
    return gt3({ id, vin, status: 'pending_value', alert: null, first_seen_at: first, trim: null })
  }
  const seeded = () =>
    memoryStore({
      cars: [pending('c1', VIN1, NOW), pending('c2', VIN2, later(1))],
      posts: [post({ price: 160000 }), post({ id: 'p2', car_id: 'c2', source_id: 'fb-2', price: 160000 })],
    })

  it('401 stops the run, cars stay pending_value, one health alert across two runs; a success re-arms it', async () => {
    quiet()
    const store = seeded()
    const r = fetchRouter(() => reply({ error: 'unauthorized' }, 401))
    await valuatePending(store, env, later(5), { fetchFn: r.fn })
    expect(r.specscanCalls()).toBe(1)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['pending_value', 'pending_value'])
    expect(r.pushes).toEqual([
      expect.objectContaining({ message: 'SpecScan key refused: unauthorized', priority: '0' }),
    ])
    expect(store.tables.source_health).toEqual([
      expect.objectContaining({ source: 'specscan', alerted: true, last_error: 'unauthorized' }),
    ])

    await valuatePending(store, env, later(30), { fetchFn: r.fn })
    expect(r.specscanCalls()).toBe(2)
    expect(r.pushes).toHaveLength(1)
    expect(store.tables.cars.map((c) => c.status)).toEqual(['pending_value', 'pending_value'])

    const ok = fetchRouter(() => reply(specscanOk()))
    await valuatePending(store, env, later(60), { fetchFn: ok.fn })
    expect(store.tables.cars.map((c) => c.status)).toEqual(['valued', 'valued'])
    expect(store.tables.source_health[0]).toMatchObject({ alerted: false, last_error: null, last_ok_at: later(60) })
  })

  it('a health alert that fails to send is tried again on the next run', async () => {
    quiet()
    const store = seeded()
    const down = fetchRouter(() => reply({ error: 'partner_paused' }, 403), () => reply({}, 500))
    await valuatePending(store, env, later(5), { fetchFn: down.fn })
    expect(store.tables.source_health[0]).toMatchObject({ alerted: false, last_error: 'partner_paused' })
    const up = fetchRouter(() => reply({ error: 'partner_paused' }, 403))
    await valuatePending(store, env, later(30), { fetchFn: up.fn })
    expect(up.pushes).toHaveLength(1)
    expect(store.tables.source_health[0].alerted).toBe(true)
  })
})

describe('valuation claims and trim', () => {
  it('two overlapping runs value a car once', async () => {
    const store = memoryStore({
      cars: [gt3({ status: 'pending_value', alert: null, trim: null })],
      posts: [post({ price: 200000 })],
    })
    const r = fetchRouter(() => reply(specscanOk()))
    await Promise.all([
      valuatePending(store, env, later(5), { fetchFn: r.fn }),
      valuatePending(store, env, later(5), { fetchFn: r.fn }),
    ])
    expect(r.specscanCalls()).toBe(1)
    expect(store.tables.valuations).toHaveLength(1)
  })

  it('a claimed car (retry_after in the future) is skipped by a second run', async () => {
    const store = memoryStore({ cars: [gt3({ status: 'pending_value', alert: null })], posts: [post()] })
    expect(await store.claimCar('c1', later(5), later(15))).toBe(true)
    expect(await store.claimCar('c1', later(6), later(16))).toBe(false)
    const r = fetchRouter(() => reply(specscanOk()))
    await valuatePending(store, env, later(6), { fetchFn: r.fn })
    expect(r.fn).not.toHaveBeenCalled()
  })

  it('fills a missing trim from the SpecScan answer, keeps an existing one', async () => {
    const store = memoryStore({
      cars: [
        gt3({ id: 'c1', status: 'pending_value', alert: null, trim: null }),
        gt3({ id: 'c2', vin: VIN2, status: 'pending_value', alert: null, trim: 'Touring', first_seen_at: later(-10) }),
      ],
      posts: [post({ price: 200000 }), post({ id: 'p2', car_id: 'c2', source_id: 'fb-2', price: 200000 })],
    })
    const body = { ...specscanOk(), vehicle: { year: 2019, make: 'Porsche', model: '911', trim: 'GT3' } }
    await valuatePending(store, env, later(5), { fetchFn: fetchRouter(() => reply(body)).fn })
    expect(store.tables.cars.map((c) => c.trim)).toEqual(['GT3', 'Touring'])
  })
})

describe('sendDailyDigest', () => {
  const reviewCar = (id: string, over: Partial<CarRow> = {}) => gt3({ id, vin: null, alert: 'review', trim: null, ...over })

  it('lists only review cars valued in the past 24 h, one line each, priority 0', async () => {
    const store = memoryStore({
      cars: [
        reviewCar('c1'),
        reviewCar('c2', { year: 2020, make: 'McLaren', model: '720S' }),
        reviewCar('c3'), // valued 30 h ago
        gt3({ id: 'c4', vin: null, alert: 'push' }),
        reviewCar('c5'), // old valuation then a fresh one
      ],
      posts: ['c1', 'c2', 'c3', 'c4', 'c5'].map((c) => post({ id: `p-${c}`, car_id: c, source_id: c, price: 150000 })),
      valuations: [
        valuation({ car_id: 'c1', valued_at: later(-120) }),
        valuation({ car_id: 'c2', market_value: 250000, valued_at: later(-60) }),
        valuation({ car_id: 'c3', valued_at: later(-30 * 60) }),
        valuation({ car_id: 'c4', valued_at: later(-60) }),
        valuation({ car_id: 'c5', valued_at: later(-40 * 60) }),
        valuation({ car_id: 'c5', valued_at: later(-23 * 60) }),
      ],
    })
    const r = fetchRouter(() => reply({}))
    expect(await sendDailyDigest(store, env, NOW, r.fn)).toBe(true)
    expect(r.pushes).toHaveLength(1)
    expect(r.pushes[0]).toMatchObject({
      title: 'Daily review: 3 cars', priority: '0',
      url: 'https://page.example.test/#/review', url_title: 'Open review list',
    })
    expect(r.pushes[0].message.split('\n')).toEqual([
      '2020 McLaren 720S · Asking $150,000 · Value $250,000',
      '2019 Porsche 911 · Asking $150,000 · Value $171,000',
      '2019 Porsche 911 · Asking $150,000 · Value $171,000',
    ])
  })

  it('one car → singular title', async () => {
    const store = memoryStore({
      cars: [reviewCar('c1')],
      posts: [post({ id: 'p-c1', car_id: 'c1' })],
      valuations: [valuation({ car_id: 'c1', valued_at: later(-60) })],
    })
    const r = fetchRouter(() => reply({}))
    await sendDailyDigest(store, env, NOW, r.fn)
    expect(r.pushes[0].title).toBe('Daily review: 1 car')
  })

  it('sends nothing when there is nothing to review', async () => {
    const store = memoryStore({ cars: [gt3({ alert: 'review' })], valuations: [valuation({ valued_at: later(-25 * 60) })] })
    const r = fetchRouter(() => reply({}))
    expect(await sendDailyDigest(store, env, NOW, r.fn)).toBe(false)
    expect(r.fn).not.toHaveBeenCalled()
  })

  it('17 cars → 15 lines and "and 2 more"', async () => {
    const ids = Array.from({ length: 17 }, (_, i) => `c${i}`)
    const store = memoryStore({
      cars: ids.map((id, i) => reviewCar(id, { year: 2000 + i })),
      posts: ids.map((id) => post({ id: `p-${id}`, car_id: id, source_id: id })),
      valuations: ids.map((id, i) => valuation({ car_id: id, valued_at: later(-i) })),
    })
    const r = fetchRouter(() => reply({}))
    await sendDailyDigest(store, env, NOW, r.fn)
    const lines = r.pushes[0].message.split('\n')
    expect(r.pushes[0].title).toBe('Daily review: 17 cars')
    expect(lines).toHaveLength(16)
    expect(lines[0]).toBe('2000 Porsche 911 · Asking $139,500 · Value $171,000')
    expect(lines[14]).toMatch(/^2014 Porsche/)
    expect(lines[15]).toBe('and 2 more')
  })

  it('17 long-named cars: lines are dropped into "and k more" until the message fits 1024 characters', async () => {
    const ids = Array.from({ length: 17 }, (_, i) => `c${i}`)
    const longModel = 'Aventador LP 780-4 Ultimae Roadster Final Edition Ad Personam'
    const store = memoryStore({
      cars: ids.map((id) => reviewCar(id, { make: 'Lamborghini', model: longModel })),
      posts: ids.map((id) => post({ id: `p-${id}`, car_id: id, source_id: id, price: 1234567 })),
      valuations: ids.map((id, i) => valuation({ car_id: id, market_value: 1234567, valued_at: later(-i) })),
    })
    const r = fetchRouter(() => reply({}))
    await sendDailyDigest(store, env, NOW, r.fn)
    const msg = r.pushes[0].message
    const lines = msg.split('\n')
    expect(msg.length).toBeLessThanOrEqual(1024)
    expect(lines.length).toBeLessThan(16)
    expect(lines.at(-1)).toBe(`and ${17 - (lines.length - 1)} more`)
    // One more line would not have fit.
    expect(msg.length + lines[0].length + 1).toBeGreaterThan(1024)
  })
})

describe('checkStaleSources', () => {
  // NOW is 10:00 Eastern (EST).
  const health = (source: 'facebook' | 'craigslist', over: Partial<SourceHealthRow> = {}): SourceHealthRow => ({
    source, last_ok_at: later(-60), last_error: null, paused: false, alerted: false, stale_alerted: false, ...over,
  })
  const row = (store: ReturnType<typeof memoryStore>, source: string) => store.tables.source_health.find((h) => h.source === source)!

  it('Craigslist silent over 3 h → one push naming the hours; not repeated; re-armed after an ok report', async () => {
    const store = memoryStore({ source_health: [health('facebook', { paused: true }), health('craigslist', { last_ok_at: later(-4 * 60 - 10) })] })
    const r = fetchRouter(() => reply({}))
    await checkStaleSources(store, env, NOW, r.fn)
    expect(r.pushes).toEqual([
      expect.objectContaining({ title: 'Sourcing problem: craigslist', message: 'Craigslist has not reported in 4 hours. Check the home PC.' }),
    ])
    expect(row(store, 'craigslist').stale_alerted).toBe(true)
    await checkStaleSources(store, env, later(5), r.fn)
    expect(r.pushes).toHaveLength(1)

    // The ok report (api) clears the flag; the next silence alerts again.
    await store.updateSourceHealth('craigslist', { last_ok_at: later(10), stale_alerted: false })
    await checkStaleSources(store, env, later(20), r.fn)
    expect(r.pushes).toHaveLength(1)
    await checkStaleSources(store, env, later(10 + 3 * 60 + 5), r.fn)
    expect(r.pushes).toHaveLength(2)
  })

  it('3 h or less is not stale', async () => {
    const store = memoryStore({ source_health: [health('facebook', { last_ok_at: later(-180) }), health('craigslist', { last_ok_at: later(-179) })] })
    const r = fetchRouter(() => reply({}))
    await checkStaleSources(store, env, NOW, r.fn)
    expect(r.pushes).toEqual([])
  })

  it('Facebook is only checked 10:00–23:00 Eastern, so the overnight gap never trips it', async () => {
    const quietFb = () => memoryStore({ source_health: [health('facebook', { last_ok_at: later(-11 * 60) }), health('craigslist', { paused: true })] })
    for (const at of [later(-1), later(13 * 60 + 1), later(-9 * 60)]) {
      // 09:59, 23:01, 01:00 Eastern
      const r = fetchRouter(() => reply({}))
      await checkStaleSources(quietFb(), env, at, r.fn)
      expect(r.pushes, at).toEqual([])
    }
    const r = fetchRouter(() => reply({}))
    await checkStaleSources(quietFb(), env, NOW, r.fn)
    expect(r.pushes).toEqual([expect.objectContaining({ message: 'Facebook has not reported in 11 hours. Check the home PC.' })])
  })

  it('a paused source is not checked', async () => {
    const store = memoryStore({ source_health: [health('facebook', { last_ok_at: later(-600), paused: true }), health('craigslist', { last_ok_at: null, paused: true })] })
    const r = fetchRouter(() => reply({}))
    await checkStaleSources(store, env, NOW, r.fn)
    expect(r.pushes).toEqual([])
  })

  it('never reported (null or no row) counts as stale', async () => {
    const store = memoryStore({ source_health: [health('facebook', { last_ok_at: null })] })
    const r = fetchRouter(() => reply({}))
    await checkStaleSources(store, env, NOW, r.fn)
    expect(r.pushes.map((p) => p.message)).toEqual([
      'Facebook has not reported yet. Check the home PC.',
      'Craigslist has not reported yet. Check the home PC.',
    ])
    expect(row(store, 'craigslist').stale_alerted).toBe(true)
  })

  it('a failed send leaves stale_alerted false, so the next run tries again', async () => {
    quiet()
    const store = memoryStore({ source_health: [health('facebook'), health('craigslist', { last_ok_at: later(-300) })] })
    await checkStaleSources(store, env, NOW, fetchRouter(() => reply({}), () => reply({}, 500)).fn)
    expect(row(store, 'craigslist').stale_alerted).toBe(false)
    const up = fetchRouter(() => reply({}))
    await checkStaleSources(store, env, later(5), up.fn)
    expect(up.pushes).toHaveLength(1)
    expect(row(store, 'craigslist').stale_alerted).toBe(true)
  })
})

describe('sendHealthAlert', () => {
  it('sends at priority 0 and returns whether Pushover accepted it', async () => {
    quiet()
    const ok = fetchRouter(() => reply({}))
    expect(await sendHealthAlert('facebook', 'Checkpoint page', env, ok.fn)).toBe(true)
    expect(ok.pushes[0]).toMatchObject({ message: 'Checkpoint page', priority: '0', token: 'po-token', user: 'po-user' })
    const down = fetchRouter(() => reply({}), () => reply({}, 500))
    expect(await sendHealthAlert('facebook', 'Checkpoint page', env, down.fn)).toBe(false)
  })
})
