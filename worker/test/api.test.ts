import { describe, it, expect, vi, afterEach } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@sourcing/shared'
import { handleApi } from '../src/api'
import { checkStaleSources } from '../src/alerts'
import { memoryStore, type CarRow, type MemoryTables, type PostRow, type ValuationRow } from '../src/store'
import { env, later, NOW, PUSHOVER, reply, VIN1, VIN2, VIN3 } from './helpers'

afterEach(() => vi.restoreAllMocks())

const AUTH_URL = 'https://db.example.test/auth/v1/user'
const PAGE_ORIGIN = 'https://page.example.test'

/** fetch mock: Supabase auth answers by token, Pushover answers with `pushover()`. */
function fakeFetch(pushover: () => Response = () => reply({ status: 1 })) {
  const pushes: Record<string, string>[] = []
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === PUSHOVER) {
      pushes.push(Object.fromEntries(new URLSearchParams(String(init?.body))))
      return pushover()
    }
    if (url === AUTH_URL) {
      const h = new Headers(init?.headers)
      if (h.get('apikey') !== 'anon-key') return reply({ msg: 'no apikey' }, 401)
      const token = h.get('Authorization')
      const confirmed = { email_confirmed_at: '2026-12-01T00:00:00Z' }
      if (token === 'Bearer good') return reply({ id: 'u1', email: 'connor@example.test', ...confirmed })
      if (token === 'Bearer stranger') return reply({ id: 'u2', email: 'someone@else.test', ...confirmed })
      if (token === 'Bearer unconfirmed') return reply({ id: 'u3', email: 'other@example.test', email_confirmed_at: null })
      return reply({ msg: 'invalid JWT' }, 401)
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
  return { fn, pushes }
}

type Opts = { token?: string | null; ingestKey?: string; body?: unknown; fetch?: ReturnType<typeof fakeFetch> }

async function call(store: ReturnType<typeof memoryStore>, method: string, path: string, opts: Opts = {}) {
  const headers: Record<string, string> = {}
  const token = opts.token === undefined ? 'good' : opts.token
  if (token !== null) headers.Authorization = `Bearer ${token}`
  if (opts.ingestKey) headers['X-Ingest-Key'] = opts.ingestKey
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  const request = new Request(`https://worker.example.test${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const f = opts.fetch ?? fakeFetch()
  const res = await handleApi(request, env, store, NOW, { fetchFn: f.fn })
  const text = await res.text()
  return { res, status: res.status, body: text ? JSON.parse(text) : null, pushes: f.pushes }
}

function car(over: Partial<CarRow> = {}): CarRow {
  return {
    id: 'c1', vin: VIN1, fuzzy_key: '2019|porsche|911|14', year: 2019, make: 'Porsche', model: '911', trim: 'GT3',
    mileage: 14000, status: 'valued', alert: 'push', alerted_at: null,
    first_seen_at: later(-60), last_seen_at: later(-10), is_relist: false, distance_miles: 130, title_status: 'clean',
    last_event: 'new', last_event_at: later(-60), retry_after: null, ...over,
  }
}

function post(over: Partial<PostRow> = {}): PostRow {
  return {
    id: 'p1', car_id: 'c1', source: 'facebook', source_id: 'fb-1', url: 'https://fb/1', title: '2019 Porsche 911 GT3',
    description: 'desc', price: 139500, location_text: 'Raleigh, NC', photo_urls: ['https://img/1.jpg'],
    first_seen_at: later(-60), last_seen_at: later(-10), ...over,
  }
}

function valuation(over: Partial<ValuationRow> = {}): ValuationRow {
  return {
    car_id: 'c1', market_value: 171000, range_low: 160000, range_high: 180000, confidence: 'high', listings: 10,
    withheld: [], max_buy: 142800, margin: 0.1, raw: { staff: { specscan_url: 'https://specscan.test/r/1' } },
    valued_at: later(-30), ...over,
  }
}

const seeded = (over: Partial<MemoryTables> = {}) =>
  memoryStore({
    cars: [
      car(),
      car({ id: 'c2', vin: null, mileage: null, status: 'needs_vin', alert: null, make: 'McLaren', model: '720S', trim: null, last_event_at: later(-20) }),
      car({ id: 'c3', vin: VIN2, alert: 'review', make: 'Ferrari', model: '488', trim: 'Pista', last_event_at: later(-40) }),
      car({ id: 'c4', vin: null, alert: 'page', status: 'valued', make: 'Audi RS', model: 'RS6', trim: null, last_event_at: later(-5) }),
    ],
    posts: [
      post(),
      post({ id: 'p1b', source: 'craigslist', source_id: 'cl-1', url: 'https://cl/1', price: 135000 }),
      post({ id: 'p2', car_id: 'c2', source_id: 'fb-2', title: 'McLaren 720S Spider low miles', price: null }),
      post({ id: 'p3', car_id: 'c3', source_id: 'fb-3', title: 'Ferrari 488 Pista' }),
      post({ id: 'p4', car_id: 'c4', source_id: 'fb-4', title: 'Avant wagon, Nardo grey' }),
    ],
    valuations: [valuation({ valued_at: later(-50), market_value: 160000 }), valuation(), valuation({ car_id: 'c3', raw: {} })],
    ...over,
  })

describe('auth and CORS', () => {
  it('no JWT → 401 JSON, with CORS headers', async () => {
    const r = await call(seeded(), 'GET', '/api/cars', { token: null })
    expect(r.status).toBe(401)
    expect(r.body).toEqual({ error: 'unauthorized' })
    expect(r.res.headers.get('Access-Control-Allow-Origin')).toBe(PAGE_ORIGIN)
  })

  it('a token Supabase refuses → 401', async () => {
    const r = await call(seeded(), 'GET', '/api/cars', { token: 'expired' })
    expect(r.status).toBe(401)
  })

  it('a valid token whose email is not allowed → 403', async () => {
    const r = await call(seeded(), 'GET', '/api/cars', { token: 'stranger' })
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'forbidden' })
  })

  it('an allowed email that is not confirmed → 403', async () => {
    const r = await call(seeded(), 'GET', '/api/cars', { token: 'unconfirmed' })
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'forbidden' })
  })

  it('the allowed email matches case-insensitively and Supabase is asked with the anon key', async () => {
    const f = fakeFetch()
    const r = await call(seeded(), 'GET', '/api/cars', { fetch: f })
    expect(r.status).toBe(200)
    const [url, init] = f.fn.mock.calls[0]
    expect(url).toBe(AUTH_URL)
    expect(new Headers(init.headers).get('apikey')).toBe('anon-key')
  })

  it('OPTIONS preflight → 204 with CORS headers, no auth needed', async () => {
    const r = await call(seeded(), 'OPTIONS', '/api/cars/c1/vin', { token: null })
    expect(r.status).toBe(204)
    expect(r.res.headers.get('Access-Control-Allow-Origin')).toBe(PAGE_ORIGIN)
    expect(r.res.headers.get('Access-Control-Allow-Headers')).toBe('Authorization, Content-Type')
    expect(r.res.headers.get('Access-Control-Allow-Methods')).toBe('GET, PUT, PATCH, POST, OPTIONS')
  })

  it('unknown /api route → 404 JSON', async () => {
    const r = await call(seeded(), 'GET', '/api/nope')
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ error: 'not_found' })
    expect(r.res.headers.get('Content-Type')).toBe('application/json')
  })

  it('a page route does not accept the ingest key instead of a JWT', async () => {
    const r = await call(seeded(), 'GET', '/api/cars', { token: null, ingestKey: env.INGEST_KEY })
    expect(r.status).toBe(401)
  })
})

describe('GET /api/cars', () => {
  const ids = (body: any) => body.cars.map((c: any) => c.id)

  it('all → every car, newest last_event_at first', async () => {
    const r = await call(seeded(), 'GET', '/api/cars?tab=all')
    expect(r.status).toBe(200)
    expect(ids(r.body)).toEqual(['c4', 'c2', 'c3', 'c1'])
  })

  it('no tab means all', async () => {
    expect(ids((await call(seeded(), 'GET', '/api/cars')).body)).toEqual(['c4', 'c2', 'c3', 'c1'])
  })

  it('deals / review / needs_vin filter on alert and status', async () => {
    const store = seeded()
    expect(ids((await call(store, 'GET', '/api/cars?tab=deals')).body)).toEqual(['c1'])
    expect(ids((await call(store, 'GET', '/api/cars?tab=review')).body)).toEqual(['c3'])
    expect(ids((await call(store, 'GET', '/api/cars?tab=needs_vin')).body)).toEqual(['c2'])
  })

  it('F6: a price-less `new` car shows only under all', async () => {
    const store = seeded()
    store.tables.cars.push(car({ id: 'c5', vin: VIN3, status: 'new', alert: null, last_event_at: later(-1) }))
    expect(ids((await call(store, 'GET', '/api/cars?tab=all')).body)).toContain('c5')
    for (const tab of ['deals', 'review', 'needs_vin']) {
      expect(ids((await call(store, 'GET', `/api/cars?tab=${tab}`)).body)).not.toContain('c5')
    }
  })

  it('an unknown tab → 400', async () => {
    const r = await call(seeded(), 'GET', '/api/cars?tab=sold')
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ error: 'invalid_tab' })
  })

  it('q matches make, model, trim, vin, year and post titles, case-insensitively', async () => {
    const store = seeded()
    const q = async (text: string, tab = 'all') => ids((await call(store, 'GET', `/api/cars?tab=${tab}&q=${encodeURIComponent(text)}`)).body)
    expect(await q('mclaren')).toEqual(['c2'])
    expect(await q('PISTA')).toEqual(['c3'])
    expect(await q(VIN1.toLowerCase())).toEqual(['c1'])
    expect(await q('nardo')).toEqual(['c4'])
    expect(await q('spider')).toEqual(['c2'])
    expect(await q('2019')).toEqual(['c4', 'c2', 'c3', 'c1'])
    expect(await q('porsche', 'review')).toEqual([])
  })

  it('CarView carries posts, the latest valuation with specscan_url, asking and outcome', async () => {
    const store = seeded()
    store.tables.outcomes.push({ car_id: 'c1', status: 'contacted', price_paid: null, sold_price: null, notes: 'called', updated_at: NOW })
    const r = await call(store, 'GET', '/api/cars?tab=deals')
    expect(r.body.cars[0]).toEqual({
      id: 'c1', year: 2019, make: 'Porsche', model: '911', trim: 'GT3', vin: VIN1, mileage: 14000,
      status: 'valued', alert: 'push', last_event: 'new', last_event_at: later(-60), first_seen_at: later(-60),
      is_relist: false, distance_miles: 130, title_status: 'clean', asking: 135000,
      posts: [
        { source: 'facebook', url: 'https://fb/1', title: '2019 Porsche 911 GT3', price: 139500, location_text: 'Raleigh, NC',
          photo_urls: ['https://img/1.jpg'], first_seen_at: later(-60), last_seen_at: later(-10) },
        { source: 'craigslist', url: 'https://cl/1', title: '2019 Porsche 911 GT3', price: 135000, location_text: 'Raleigh, NC',
          photo_urls: ['https://img/1.jpg'], first_seen_at: later(-60), last_seen_at: later(-10) },
      ],
      valuation: {
        market_value: 171000, range_low: 160000, range_high: 180000, confidence: 'high', listings: 10,
        max_buy: 142800, margin: 0.1, valued_at: later(-30), specscan_url: 'https://specscan.test/r/1',
      },
      outcome: { status: 'contacted', price_paid: null, sold_price: null, notes: 'called', updated_at: NOW },
    })
  })

  it('no valuation, no priced post, no outcome → nulls; missing specscan_url → null', async () => {
    const store = seeded()
    const r = await call(store, 'GET', '/api/cars?tab=all')
    const byId = Object.fromEntries(r.body.cars.map((c: any) => [c.id, c]))
    expect(byId.c2.valuation).toBeNull()
    expect(byId.c2.asking).toBeNull()
    expect(byId.c2.outcome).toBeNull()
    expect(byId.c3.valuation.specscan_url).toBeNull()
  })

  it('cars without last_event_at sort last', async () => {
    const store = memoryStore({ cars: [car({ id: 'n1', last_event_at: null }), car({ id: 'a', vin: null }), car({ id: 'n2', vin: VIN2, last_event_at: null })] })
    expect(ids((await call(store, 'GET', '/api/cars')).body)).toEqual(['a', 'n1', 'n2'])
  })

  it('returns at most 200 cars', async () => {
    const cars = Array.from({ length: 205 }, (_, i) => car({ id: `x${i}`, vin: null, last_event_at: later(-i) }))
    const r = await call(memoryStore({ cars }), 'GET', '/api/cars')
    expect(r.body.cars).toHaveLength(200)
    expect(r.body.cars[0].id).toBe('x0')
  })
})

describe('PATCH /api/cars/:id/vin', () => {
  it('an invalid VIN → 400 invalid_vin', async () => {
    const r = await call(seeded(), 'PATCH', '/api/cars/c2/vin', { body: { vin: 'WP0AB2A93FS123457', mileage: 12000 } })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ error: 'invalid_vin' })
  })

  it('a car without mileage needs one → 400 mileage_required', async () => {
    const r = await call(seeded(), 'PATCH', '/api/cars/c2/vin', { body: { vin: VIN3 } })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ error: 'mileage_required' })
  })

  it('a malformed mileage → 400 invalid_mileage', async () => {
    for (const mileage of [-5, 0, 12.5, 1_000_000, '12000']) {
      const r = await call(seeded(), 'PATCH', '/api/cars/c2/vin', { body: { vin: VIN3, mileage } })
      expect(r.status).toBe(400)
      expect(r.body).toEqual({ error: 'invalid_mileage' })
    }
  })

  it('a VIN already on another car → 409 vin_in_use with that car id', async () => {
    const r = await call(seeded(), 'PATCH', '/api/cars/c2/vin', { body: { vin: VIN1, mileage: 12000 } })
    expect(r.status).toBe(409)
    expect(r.body).toEqual({ error: 'vin_in_use', car_id: 'c1' })
  })

  it('unknown car → 404', async () => {
    const r = await call(seeded(), 'PATCH', '/api/cars/zzz/vin', { body: { vin: VIN1, mileage: 12000 } })
    expect(r.status).toBe(404)
  })

  it('success: stores the VIN (upper-cased) and mileage, sets pending_value, clears retry_after', async () => {
    const store = seeded()
    store.tables.cars[1].retry_after = later(30)
    const r = await call(store, 'PATCH', '/api/cars/c2/vin', { body: { vin: ` ${VIN3.toLowerCase()} `, mileage: 12000 } })
    expect(r.status).toBe(200)
    expect(r.body.car).toMatchObject({ id: 'c2', vin: VIN3, mileage: 12000, status: 'pending_value' })
    const row = store.tables.cars.find((c) => c.id === 'c2')!
    expect(row).toMatchObject({ vin: VIN3, mileage: 12000, status: 'pending_value', retry_after: null })
    expect(row.fuzzy_key).toBe('2019|mclaren|720s|12')
  })

  it('a car that has mileage keeps it when none is sent; its own VIN is not a conflict', async () => {
    const store = seeded()
    const r = await call(store, 'PATCH', '/api/cars/c1/vin', { body: { vin: VIN1 } })
    expect(r.status).toBe(200)
    expect(r.body.car).toMatchObject({ vin: VIN1, mileage: 14000, status: 'pending_value' })
  })
})

describe('PUT /api/cars/:id/outcome', () => {
  it('upserts the outcome and shows it on the car', async () => {
    const store = seeded()
    let r = await call(store, 'PUT', '/api/cars/c1/outcome', { body: { status: 'contacted', notes: 'left a message' } })
    expect(r.status).toBe(200)
    expect(r.body.outcome).toEqual({ status: 'contacted', price_paid: null, sold_price: null, notes: 'left a message', updated_at: NOW })
    r = await call(store, 'PUT', '/api/cars/c1/outcome', { body: { status: 'bought', price_paid: 130000 } })
    expect(r.body.outcome).toMatchObject({ status: 'bought', price_paid: 130000, notes: null })
    expect(store.tables.outcomes).toHaveLength(1)
    const cars = await call(store, 'GET', '/api/cars?tab=deals')
    expect(cars.body.cars[0].outcome.status).toBe('bought')
  })

  it('a bad status or price → 400; unknown car → 404', async () => {
    const store = seeded()
    expect((await call(store, 'PUT', '/api/cars/c1/outcome', { body: { status: 'maybe' } })).body).toEqual({ error: 'invalid_status' })
    for (const price_paid of [0, -1, 1.5, '100']) {
      const r = await call(store, 'PUT', '/api/cars/c1/outcome', { body: { status: 'bought', price_paid } })
      expect(r.status).toBe(400)
      expect(r.body).toEqual({ error: 'invalid_price' })
    }
    expect((await call(store, 'PUT', '/api/cars/zzz/outcome', { body: { status: 'passed' } })).status).toBe(404)
  })

  it('a body that is not JSON → 400 bad_json', async () => {
    const request = new Request('https://worker.example.test/api/cars/c1/outcome', {
      method: 'PUT', headers: { Authorization: 'Bearer good', 'Content-Type': 'application/json' }, body: '{oops',
    })
    const res = await handleApi(request, env, seeded(), NOW, { fetchFn: fakeFetch().fn })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_json' })
  })
})

describe('settings', () => {
  const valid = (): Settings => structuredClone(DEFAULT_SETTINGS)

  it('GET returns the defaults when nothing is stored', async () => {
    const r = await call(memoryStore(), 'GET', '/api/settings')
    expect(r.body).toEqual({ settings: DEFAULT_SETTINGS })
  })

  it('GET also takes the ingest key (the scraper reads its searches); PUT does not', async () => {
    const store = memoryStore({ settings: { relistDays: 21 } as Partial<Settings> as Settings })
    const r = await call(store, 'GET', '/api/settings', { token: null, ingestKey: env.INGEST_KEY })
    expect(r.status).toBe(200)
    expect(r.body.settings.relistDays).toBe(21)
    expect((await call(store, 'GET', '/api/settings', { token: null, ingestKey: 'wrong' })).status).toBe(401)
    const put = await call(store, 'PUT', '/api/settings', { token: null, ingestKey: env.INGEST_KEY, body: { settings: valid() } })
    expect(put.status).toBe(401)
  })

  it('partial stored margins are deep-merged with the defaults', async () => {
    const store = memoryStore({ settings: { margins: { under: 0.25 } as Settings['margins'], relistDays: 21 } })
    const r = await call(store, 'GET', '/api/settings')
    expect(r.body.settings.margins).toEqual({ under: 0.25, mid: 0.15, over: 0.1 })
    expect(r.body.settings.relistDays).toBe(21)
    expect((await store.loadSettings()).margins.mid).toBe(0.15)
  })

  it('a valid PUT round-trips', async () => {
    const store = memoryStore()
    const s = { ...valid(), margins: { under: 0.22, mid: 0.16, over: 0.12 }, makes: ['Porsche', 'Ferrari'], localFactor: 1.1 }
    const put = await call(store, 'PUT', '/api/settings', { body: { settings: s } })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({ settings: s })
    expect((await call(store, 'GET', '/api/settings')).body).toEqual({ settings: s })
  })

  it('margin 0.7 → 400 field margins.under', async () => {
    const s = { ...valid(), margins: { under: 0.7, mid: 0.15, over: 0.1 } }
    const r = await call(memoryStore(), 'PUT', '/api/settings', { body: { settings: s } })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ error: 'invalid_settings', field: 'margins.under' })
  })

  it('F4: each margin must be between 0.01 and 0.6', async () => {
    for (const [under, field] of [[0, 'margins.under'], [0.005, 'margins.under'], [0.61, 'margins.under']] as const) {
      const r = await call(memoryStore(), 'PUT', '/api/settings', { body: { settings: { ...valid(), margins: { under, mid: 0.15, over: 0.1 } } } })
      expect(r.body, String(under)).toEqual({ error: 'invalid_settings', field })
    }
    const r = await call(memoryStore(), 'PUT', '/api/settings', { body: { settings: { ...valid(), margins: { under: 0.6, mid: 0.15, over: 0.01 } } } })
    expect(r.status).toBe(200)
  })

  it('each bad field is named', async () => {
    const cases: Array<[Partial<Record<keyof Settings, unknown>>, string]> = [
      [{ marginBreaks: [150000, 75000] }, 'marginBreaks'],
      [{ marginBreaks: [75000] }, 'marginBreaks'],
      [{ margins: { under: 0.2, mid: -0.1, over: 0.1 } }, 'margins.mid'],
      [{ margins: { under: 0.2, mid: 0.15, over: 0 } }, 'margins.over'],
      [{ reconTransport: 0 }, 'reconTransport'],
      [{ minPrice: 60000.5 }, 'minPrice'],
      [{ maxMiles: '60000' }, 'maxMiles'],
      [{ localMiles: -1 }, 'localMiles'],
      [{ relistDays: undefined }, 'relistDays'],
      [{ minYear: 1989 }, 'minYear'],
      [{ minYear: 2101 }, 'minYear'],
      [{ localFactor: 0 }, 'localFactor'],
      [{ farFactor: 2.5 }, 'farFactor'],
      [{ makes: [] }, 'makes'],
      [{ makes: ['Porsche', 'Toyota'] }, 'makes'],
    ]
    for (const [patch, field] of cases) {
      const r = await call(memoryStore(), 'PUT', '/api/settings', { body: { settings: { ...valid(), ...patch } } })
      expect(r.status, field).toBe(400)
      expect(r.body).toEqual({ error: 'invalid_settings', field })
    }
  })

  it('a missing settings object → 400 field settings; the store is untouched', async () => {
    const store = memoryStore()
    const r = await call(store, 'PUT', '/api/settings', { body: { margins: { under: 0.2 } } })
    expect(r.body).toEqual({ error: 'invalid_settings', field: 'settings' })
    expect(store.tables.settings).toBeNull()
  })
})

describe('health', () => {
  const report = (store: ReturnType<typeof memoryStore>, source: string, body: unknown, f = fakeFetch()) =>
    call(store, 'POST', `/api/health/${source}`, { token: null, ingestKey: env.INGEST_KEY, body, fetch: f })

  it('the scraper route needs the ingest key, not a JWT', async () => {
    const store = memoryStore()
    expect((await call(store, 'POST', '/api/health/facebook', { body: { ok: true } })).status).toBe(401)
    expect((await call(store, 'POST', '/api/health/facebook', { token: null, ingestKey: 'wrong', body: { ok: true } })).status).toBe(401)
  })

  it('ok → last_ok_at = now, last_error cleared, the staleness alert re-armed', async () => {
    const store = memoryStore({
      source_health: [{ source: 'craigslist', last_ok_at: null, last_error: 'timeout', paused: false, alerted: false, stale_alerted: true }],
    })
    const r = await report(store, 'craigslist', { ok: true })
    expect(r.status).toBe(200)
    expect(r.body.health).toEqual({ source: 'craigslist', last_ok_at: NOW, last_error: null, paused: false, alerted: false, stale_alerted: false })
  })

  it('an error report leaves stale_alerted as it is', async () => {
    const store = memoryStore({
      source_health: [{ source: 'craigslist', last_ok_at: null, last_error: null, paused: false, alerted: false, stale_alerted: true }],
    })
    const r = await report(store, 'craigslist', { ok: false, error: 'no_results' })
    expect(r.body.health).toMatchObject({ last_error: 'no_results', stale_alerted: true })
  })

  it('checkpoint twice → one health alert, paused stays true (Review Focus 5)', async () => {
    const store = memoryStore()
    const f = fakeFetch()
    const first = await report(store, 'facebook', { ok: false, error: 'checkpoint' }, f)
    const second = await report(store, 'facebook', { ok: false, error: 'checkpoint' }, f)
    expect(f.pushes).toHaveLength(1)
    expect(f.pushes[0].message).toBe('Facebook needs you: security check. Scraping paused until you resume it on the page.')
    expect(first.body.health).toMatchObject({ paused: true, alerted: true, last_error: 'checkpoint' })
    expect(second.body.health).toMatchObject({ paused: true, alerted: true, last_error: 'checkpoint' })
  })

  it('an ok report does not unpause', async () => {
    const store = memoryStore()
    await report(store, 'facebook', { ok: false, error: 'checkpoint' })
    const r = await report(store, 'facebook', { ok: true })
    expect(r.body.health).toMatchObject({ paused: true, alerted: true, last_ok_at: NOW, last_error: null })
  })

  it('logged_out twice → one alert with the logged-out wording, paused', async () => {
    const store = memoryStore()
    const f = fakeFetch()
    await report(store, 'craigslist', { ok: false, error: 'logged_out' }, f)
    const r = await report(store, 'craigslist', { ok: false, error: 'logged_out' }, f)
    expect(f.pushes).toHaveLength(1)
    expect(f.pushes[0].message).toBe('Craigslist needs you: logged out. Scraping paused until you resume it on the page.')
    expect(r.body.health).toMatchObject({ paused: true, alerted: true, last_error: 'logged_out' })
  })

  it('a failed alert send → alerted stays false, so the next report tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = memoryStore()
    const down = fakeFetch(() => reply({}, 500))
    const r = await report(store, 'facebook', { ok: false, error: 'checkpoint' }, down)
    expect(r.body.health).toMatchObject({ paused: true, alerted: false })
    const up = fakeFetch()
    const again = await report(store, 'facebook', { ok: false, error: 'checkpoint' }, up)
    expect(up.pushes).toHaveLength(1)
    expect(again.body.health).toMatchObject({ paused: true, alerted: true })
  })

  it('any other error → last_error only: no pause, no alert', async () => {
    const store = memoryStore()
    const f = fakeFetch()
    const r = await report(store, 'facebook', { ok: false, error: 'timeout loading page' }, f)
    expect(f.pushes).toHaveLength(0)
    expect(r.body.health).toMatchObject({ last_error: 'timeout loading page', paused: false, alerted: false })
  })

  it('bad source or body → 400', async () => {
    const store = memoryStore()
    expect((await report(store, 'specscan', { ok: true })).body).toEqual({ error: 'invalid_source' })
    expect((await report(store, 'facebook', { error: 'x' })).body).toEqual({ error: 'invalid_body' })
    expect((await report(store, 'facebook', { ok: false })).body).toEqual({ error: 'invalid_body' })
  })

  it('resume (JWT) clears paused, alerted and last_error; the next checkpoint alerts again', async () => {
    const store = memoryStore()
    const f = fakeFetch()
    await report(store, 'facebook', { ok: false, error: 'checkpoint' }, f)
    expect((await call(store, 'POST', '/api/health/facebook/resume', { token: null, ingestKey: env.INGEST_KEY })).status).toBe(401)
    const r = await call(store, 'POST', '/api/health/facebook/resume')
    expect(r.status).toBe(200)
    expect(r.body.health).toMatchObject({ source: 'facebook', paused: false, alerted: false, last_error: null })
    await report(store, 'facebook', { ok: false, error: 'checkpoint' }, f)
    expect(f.pushes).toHaveLength(2)
  })

  it('resume sets last_ok_at = now, so it does not set off a staleness push', async () => {
    const store = memoryStore({
      source_health: [
        { source: 'facebook', last_ok_at: later(-600), last_error: 'checkpoint', paused: true, alerted: true, stale_alerted: false },
        { source: 'craigslist', last_ok_at: NOW, last_error: null, paused: false, alerted: false, stale_alerted: false },
      ],
    })
    const r = await call(store, 'POST', '/api/health/facebook/resume')
    expect(r.body.health).toMatchObject({ paused: false, last_ok_at: NOW })
    const f = fakeFetch()
    await checkStaleSources(store, env, later(5), f.fn)
    expect(f.pushes).toEqual([])
  })

  it('GET /api/health: all three sources (missing ones as nulls) and counts; works with JWT or ingest key', async () => {
    const store = seeded({
      source_health: [{ source: 'facebook', last_ok_at: NOW, last_error: 'checkpoint', paused: true, alerted: true, stale_alerted: false }],
    })
    store.tables.cars.push(car({ id: 'c5', vin: null, status: 'pending_value' }), car({ id: 'c6', vin: null, status: 'error' }))
    const viaJwt = await call(store, 'GET', '/api/health')
    expect(viaJwt.status).toBe(200)
    expect(viaJwt.body).toEqual({
      sources: [
        { source: 'facebook', last_ok_at: NOW, last_error: 'checkpoint', paused: true, alerted: true, stale_alerted: false },
        { source: 'craigslist', last_ok_at: null, last_error: null, paused: false, alerted: false, stale_alerted: false },
        { source: 'specscan', last_ok_at: null, last_error: null, paused: false, alerted: false, stale_alerted: false },
      ],
      counts: { pending_value: 1, needs_vin: 1, error: 1 },
    })
    const viaKey = await call(store, 'GET', '/api/health', { token: null, ingestKey: env.INGEST_KEY })
    expect(viaKey.body).toEqual(viaJwt.body)
    expect((await call(store, 'GET', '/api/health', { token: null, ingestKey: 'wrong' })).status).toBe(401)
  })
})
