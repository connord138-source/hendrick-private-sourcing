import { carKey, DEFAULT_SETTINGS, findVin, type Settings } from '@sourcing/shared'
import { sendHealthAlert } from './alerts'
import type { Env } from './env'
import { corsHeaders, hasIngestKey, json, requireUser, withCors } from './http'
import type {
  CarRow, CarTab, HealthSource, OutcomeRow, OutcomeStatus, PostRow, SourceHealthRow, Store, ValuationRow,
} from './store'

export type ApiDeps = { fetchFn?: typeof fetch }

export const CARS_LIMIT = 200
const MAX_MILEAGE = 1_000_000
const TABS: CarTab[] = ['deals', 'needs_vin', 'review', 'all']
const OUTCOMES: OutcomeStatus[] = ['passed', 'contacted', 'bought', 'sold']
const SCRAPED: HealthSource[] = ['facebook', 'craigslist']
const HEALTH_SOURCES: HealthSource[] = ['facebook', 'craigslist', 'specscan']
const SOURCE_NAME = { facebook: 'Facebook', craigslist: 'Craigslist' } as const
/** Errors that mean Connor must act in the browser: pause the source and alert once. */
const NEEDS_YOU: Record<string, string> = { checkpoint: 'security check', logged_out: 'logged out' }

export type CarView = Pick<
  CarRow,
  | 'id' | 'year' | 'make' | 'model' | 'trim' | 'vin' | 'mileage' | 'status' | 'alert' | 'last_event' | 'last_event_at'
  | 'first_seen_at' | 'is_relist' | 'distance_miles' | 'title_status'
> & {
  asking: number | null
  posts: Pick<PostRow, 'source' | 'url' | 'title' | 'price' | 'location_text' | 'photo_urls' | 'first_seen_at' | 'last_seen_at'>[]
  valuation:
    | (Pick<ValuationRow, 'market_value' | 'range_low' | 'range_high' | 'confidence' | 'listings' | 'max_buy' | 'margin' | 'valued_at'> & {
        specscan_url: string | null
      })
    | null
  outcome: Omit<OutcomeRow, 'car_id'> | null
}

type Ctx = { request: Request; env: Env; store: Store; now: string; fetchFn: typeof fetch; url: URL }
type Body = Record<string, unknown>

const notFound = () => json({ error: 'not_found' }, 404)
const bad = (error: string, extra: Body = {}) => json({ error, ...extra }, 400)
const isPositiveInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0

/** Every /api/* request. Always JSON, always with CORS headers. */
export async function handleApi(request: Request, env: Env, store: Store, now: string, deps: ApiDeps = {}): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env) })
  const ctx: Ctx = { request, env, store, now, fetchFn: deps.fetchFn ?? fetch, url: new URL(request.url) }
  let res: Response
  try {
    res = await route(ctx)
  } catch (e) {
    console.error(`api: ${request.method} ${ctx.url.pathname} failed: ${e instanceof Error ? e.message : e}`)
    res = json({ error: 'internal' }, 500)
  }
  return withCors(res, env)
}

async function route(ctx: Ctx): Promise<Response> {
  const method = ctx.request.method
  let parts: string[]
  try {
    parts = ctx.url.pathname.replace(/\/+$/, '').split('/').slice(2).map(decodeURIComponent) // after "/api"
  } catch {
    return notFound() // malformed %-escape
  }
  const [a, b, c] = parts
  const user = () => requireUser(ctx.request, ctx.env, ctx.fetchFn)

  if (a === 'cars' && parts.length === 1 && method === 'GET') return (await user()) ?? listCars(ctx)
  if (a === 'cars' && parts.length === 3 && c === 'vin' && method === 'PATCH') return (await user()) ?? setVin(ctx, b)
  if (a === 'cars' && parts.length === 3 && c === 'outcome' && method === 'PUT') return (await user()) ?? setOutcome(ctx, b)
  if (a === 'settings' && parts.length === 1 && method === 'GET') {
    // The scraper reads the settings for its searches with the ingest key; only the page may change them.
    return (hasIngestKey(ctx.request, ctx.env) ? null : await user()) ?? getSettings(ctx)
  }
  if (a === 'settings' && parts.length === 1 && method === 'PUT') return (await user()) ?? putSettings(ctx)
  if (a === 'health' && parts.length === 1 && method === 'GET') {
    return (hasIngestKey(ctx.request, ctx.env) ? null : await user()) ?? getHealth(ctx)
  }
  if (a === 'health' && parts.length === 2 && method === 'POST') {
    return hasIngestKey(ctx.request, ctx.env) ? reportHealth(ctx, b) : json({ error: 'unauthorized' }, 401)
  }
  if (a === 'health' && parts.length === 3 && c === 'resume' && method === 'POST') return (await user()) ?? resume(ctx, b)
  return notFound()
}

/** The JSON object body, or a 400 response. */
async function readBody(request: Request): Promise<Body | Response> {
  try {
    const body = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : bad('bad_json')
  } catch {
    return bad('bad_json')
  }
}

// ---- cars ----

async function listCars(ctx: Ctx): Promise<Response> {
  const tab = (ctx.url.searchParams.get('tab') ?? 'all') as CarTab
  if (!TABS.includes(tab)) return bad('invalid_tab')
  const cars = await ctx.store.listCars(tab, ctx.url.searchParams.get('q') ?? '', CARS_LIMIT)
  return json({ cars: await carViews(ctx.store, cars) })
}

async function carViews(store: Store, cars: CarRow[]): Promise<CarView[]> {
  const ids = cars.map((c) => c.id)
  const [posts, valuations, outcomes] = await Promise.all([
    store.listPostsForCars(ids),
    store.latestValuationsForCars(ids),
    store.outcomesForCars(ids),
  ])
  return cars.map((car) => {
    const own = posts.filter((p) => p.car_id === car.id).sort((x, y) => Date.parse(x.first_seen_at) - Date.parse(y.first_seen_at))
    const prices = own.map((p) => p.price).filter((p): p is number => typeof p === 'number')
    const v = valuations.find((x) => x.car_id === car.id)
    const o = outcomes.find((x) => x.car_id === car.id)
    return {
      id: car.id, year: car.year, make: car.make, model: car.model, trim: car.trim, vin: car.vin, mileage: car.mileage,
      status: car.status, alert: car.alert, last_event: car.last_event, last_event_at: car.last_event_at,
      first_seen_at: car.first_seen_at, is_relist: car.is_relist, distance_miles: car.distance_miles,
      title_status: car.title_status,
      asking: prices.length ? Math.min(...prices) : null,
      posts: own.map((p) => ({
        source: p.source, url: p.url, title: p.title, price: p.price, location_text: p.location_text,
        photo_urls: p.photo_urls, first_seen_at: p.first_seen_at, last_seen_at: p.last_seen_at,
      })),
      valuation: v
        ? {
            market_value: v.market_value, range_low: v.range_low, range_high: v.range_high, confidence: v.confidence,
            listings: v.listings, max_buy: v.max_buy, margin: v.margin, valued_at: v.valued_at,
            specscan_url: specscanUrl(v.raw),
          }
        : null,
      outcome: o
        ? { status: o.status, price_paid: o.price_paid, sold_price: o.sold_price, notes: o.notes, updated_at: o.updated_at }
        : null,
    }
  })
}

function specscanUrl(raw: unknown): string | null {
  const u = (raw as { staff?: { specscan_url?: unknown } } | null)?.staff?.specscan_url
  return typeof u === 'string' && u !== '' ? u : null
}

async function setVin(ctx: Ctx, carId: string): Promise<Response> {
  const car = await ctx.store.getCar(carId)
  if (!car) return notFound()
  const body = await readBody(ctx.request)
  if (body instanceof Response) return body

  const vin = typeof body.vin === 'string' ? findVin(body.vin.trim()) : null
  if (!vin) return bad('invalid_vin')
  const sent = body.mileage
  if (sent !== undefined && sent !== null && !(isPositiveInt(sent) && sent < MAX_MILEAGE)) return bad('invalid_mileage')
  const mileage = (sent as number | null | undefined) ?? car.mileage
  if (mileage === null) return bad('mileage_required')

  const holder = await ctx.store.findCarByVin(vin)
  if (holder && holder.id !== car.id) return json({ error: 'vin_in_use', car_id: holder.id }, 409)

  await ctx.store.updateCar(car.id, {
    vin,
    mileage,
    fuzzy_key: carKey({ vin: null, year: car.year, make: car.make, model: car.model, mileage }),
    status: 'pending_value',
    retry_after: null,
  })
  const [view] = await carViews(ctx.store, [(await ctx.store.getCar(car.id))!])
  return json({ car: view })
}

async function setOutcome(ctx: Ctx, carId: string): Promise<Response> {
  if (!(await ctx.store.getCar(carId))) return notFound()
  const body = await readBody(ctx.request)
  if (body instanceof Response) return body

  if (!OUTCOMES.includes(body.status as OutcomeStatus)) return bad('invalid_status')
  const price = (x: unknown) => (x === undefined || x === null ? null : isPositiveInt(x) ? x : undefined)
  const pricePaid = price(body.price_paid)
  const soldPrice = price(body.sold_price)
  if (pricePaid === undefined || soldPrice === undefined) return bad('invalid_price')
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') return bad('invalid_notes')

  const row: OutcomeRow = {
    car_id: carId,
    status: body.status as OutcomeStatus,
    price_paid: pricePaid,
    sold_price: soldPrice,
    notes: (body.notes as string | null | undefined) ?? null,
    updated_at: ctx.now,
  }
  await ctx.store.upsertOutcome(row)
  const { car_id: _, ...outcome } = row
  return json({ outcome })
}

// ---- settings ----

async function getSettings(ctx: Ctx): Promise<Response> {
  return json({ settings: await ctx.store.loadSettings() })
}

async function putSettings(ctx: Ctx): Promise<Response> {
  const body = await readBody(ctx.request)
  if (body instanceof Response) return body
  const checked = validateSettings(body.settings)
  if ('field' in checked) return bad('invalid_settings', { field: checked.field })
  await ctx.store.saveSettings(checked.settings)
  return json({ settings: checked.settings })
}

/** The whole settings object, checked field by field; the first bad field is named. */
export function validateSettings(input: unknown): { settings: Settings } | { field: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { field: 'settings' }
  const s = input as Record<string, unknown>
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

  const m = s.margins as Record<string, unknown> | undefined
  if (!m || typeof m !== 'object') return { field: 'margins' }
  for (const k of ['under', 'mid', 'over'] as const) {
    // A zero margin would make max buy the full market value.
    if (!num(m[k]) || m[k] < 0.01 || m[k] > 0.6) return { field: `margins.${k}` }
  }
  const breaks = s.marginBreaks
  if (!Array.isArray(breaks) || breaks.length !== 2 || !breaks.every(isPositiveInt) || breaks[0] >= breaks[1]) {
    return { field: 'marginBreaks' }
  }
  for (const k of ['reconTransport', 'minPrice', 'maxMiles', 'localMiles', 'relistDays', 'minYear'] as const) {
    if (!isPositiveInt(s[k])) return { field: k }
  }
  if ((s.minYear as number) < 1990 || (s.minYear as number) > 2100) return { field: 'minYear' }
  for (const k of ['localFactor', 'farFactor'] as const) {
    if (!num(s[k]) || s[k] <= 0 || s[k] > 2) return { field: k }
  }
  const makes = s.makes
  if (!Array.isArray(makes) || makes.length === 0 || !makes.every((x) => DEFAULT_SETTINGS.makes.includes(x as string))) {
    return { field: 'makes' }
  }

  return {
    settings: {
      margins: { under: m.under as number, mid: m.mid as number, over: m.over as number },
      marginBreaks: [breaks[0], breaks[1]],
      reconTransport: s.reconTransport as number,
      localMiles: s.localMiles as number,
      localFactor: s.localFactor as number,
      farFactor: s.farFactor as number,
      minYear: s.minYear as number,
      maxMiles: s.maxMiles as number,
      minPrice: s.minPrice as number,
      makes: [...new Set(makes as string[])],
      relistDays: s.relistDays as number,
    },
  }
}

// ---- health ----

const emptyHealth = (source: HealthSource): SourceHealthRow => ({
  source, last_ok_at: null, last_error: null, paused: false, alerted: false, stale_alerted: false,
})

async function healthRow(store: Store, source: HealthSource): Promise<SourceHealthRow> {
  return (await store.getSourceHealth(source)) ?? emptyHealth(source)
}

async function getHealth(ctx: Ctx): Promise<Response> {
  const rows = await ctx.store.listSourceHealth()
  const [pending_value, needs_vin, error] = await Promise.all([
    ctx.store.countCarsByStatus('pending_value'),
    ctx.store.countCarsByStatus('needs_vin'),
    ctx.store.countCarsByStatus('error'),
  ])
  return json({
    sources: HEALTH_SOURCES.map((s) => rows.find((r) => r.source === s) ?? emptyHealth(s)),
    counts: { pending_value, needs_vin, error },
  })
}

/** Scraper report. checkpoint / logged_out pause the source and alert once until Connor resumes it. */
async function reportHealth(ctx: Ctx, source: string): Promise<Response> {
  if (!SCRAPED.includes(source as HealthSource)) return bad('invalid_source')
  const src = source as 'facebook' | 'craigslist'
  const body = await readBody(ctx.request)
  if (body instanceof Response) return body
  if (typeof body.ok !== 'boolean') return bad('invalid_body')
  if (!body.ok && (typeof body.error !== 'string' || body.error === '')) return bad('invalid_body')

  if (body.ok) {
    await ctx.store.updateSourceHealth(src, { last_ok_at: ctx.now, last_error: null, stale_alerted: false })
  } else {
    const error = body.error as string
    const wording = NEEDS_YOU[error]
    if (wording === undefined) {
      await ctx.store.updateSourceHealth(src, { last_error: error })
    } else {
      const before = await healthRow(ctx.store, src)
      await ctx.store.updateSourceHealth(src, { last_error: error, paused: true })
      if (!before.alerted) {
        const message = `${SOURCE_NAME[src]} needs you: ${wording}. Scraping paused until you resume it on the page.`
        if (await sendHealthAlert(src, message, ctx.env, ctx.fetchFn)) {
          await ctx.store.updateSourceHealth(src, { alerted: true })
        }
      }
    }
  }
  return json({ health: await healthRow(ctx.store, src) })
}

async function resume(ctx: Ctx, source: string): Promise<Response> {
  if (!HEALTH_SOURCES.includes(source as HealthSource)) return bad('invalid_source')
  const src = source as HealthSource
  // last_ok_at = now: a long pause must not set off a "has not reported" push the moment it is resumed.
  await ctx.store.updateSourceHealth(src, { paused: false, alerted: false, last_error: null, last_ok_at: ctx.now })
  return json({ health: await healthRow(ctx.store, src) })
}
