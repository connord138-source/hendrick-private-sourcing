import {
  candidateKeys, carKey, findVin, findYear, hasOtherMake, isPriceDrop, isRelist, isSameCar, matchMake,
  milesFromWilmington, parseMileage, parsePrice, parseTitle, passesCriteria,
  type CarLike, type RawListing, type Settings,
} from '@sourcing/shared'
import { applyAlert, askingPrice, noNotify, type Notify } from './decide'
import type { Env } from './env'
import type { CarEvent, CarRow, NewCar, PostRow, Store } from './store'

export type IngestResult = { accepted: number; skipped: { reason: string; count: number }[] }
export type IngestDeps = { notify?: Notify }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Constant-time string compare (the length may leak, the content does not). */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

export async function handleIngest(request: Request, env: Env, store: Store, now: string, deps: IngestDeps = {}): Promise<Response> {
  const key = request.headers.get('X-Ingest-Key')
  if (!env.INGEST_KEY || key === null || !safeEqual(key, env.INGEST_KEY)) return json({ error: 'unauthorized' }, 401)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'bad_json' }, 400)
  }
  const listings = (body as { listings?: unknown } | null)?.listings
  if (!Array.isArray(listings)) return json({ error: 'listings_required' }, 400)

  const result = await ingestListings(store, listings, now, deps.notify ?? noNotify)
  return json(result)
}

export async function ingestListings(store: Store, listings: unknown[], now: string, notify: Notify): Promise<IngestResult> {
  const settings = await store.loadSettings()
  const skipped = new Map<string, number>()
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
  let accepted = 0

  for (const item of listings) {
    if (!isRawListing(item)) {
      skip('invalid')
      continue
    }
    const check = passesCriteria(item, settings)
    if (!check.ok) {
      skip(check.reason ?? 'criteria')
      continue
    }
    try {
      await ingestOne(store, item, settings, now, notify)
      accepted++
    } catch (e) {
      console.error(`ingest: ${item.source} ${item.sourceId} failed: ${e instanceof Error ? e.message : e}`)
      skip('error')
    }
  }
  return { accepted, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) }
}

function isRawListing(x: unknown): x is RawListing {
  if (!x || typeof x !== 'object') return false
  const l = x as Record<string, unknown>
  const str = (k: string) => typeof l[k] === 'string'
  return (
    (l.source === 'facebook' || l.source === 'craigslist') &&
    ['sourceId', 'url', 'title', 'description', 'priceText', 'mileageText', 'locationText'].every(str) &&
    (l.sourceId as string).length > 0 &&
    (l.photoUrls === undefined || (Array.isArray(l.photoUrls) && l.photoUrls.every((u) => typeof u === 'string'))) &&
    ['private', 'dealer', 'unknown'].includes(l.sellerType as string)
  )
}

type Parsed = CarLike & { price: number | null; title_status: string; distance: number | null }

function parseListing(l: RawListing): Parsed | null {
  const text = `${l.title} ${l.description}`
  const m = matchMake(l.title) ?? (hasOtherMake(l.title) ? null : matchMake(text))
  if (!m) return null
  return {
    vin: findVin(text),
    year: m.year ?? findYear(l.description),
    make: m.make,
    model: m.model,
    mileage: parseMileage(l.mileageText) ?? parseMileage(l.description),
    price: parsePrice(l.priceText),
    title_status: parseTitle(text),
    distance: milesFromWilmington(l.locationText),
  }
}

const withoutVin = <T extends CarLike>(c: T): T => ({ ...c, vin: null })
const fuzzyKey = (c: CarLike) => carKey(withoutVin(c))
const carLike = (c: CarRow): CarLike => ({ vin: c.vin, year: c.year, make: c.make, model: c.model, mileage: c.mileage })

async function findCar(store: Store, l: RawListing, p: Parsed, post: PostRow | null): Promise<CarRow | null> {
  if (post) return store.getCar(post.car_id)
  if (p.vin) {
    const byVin = await store.findCarByVin(p.vin)
    if (byVin) return byVin
  }
  for (const car of await store.findCarsByFuzzyKeys(candidateKeys(withoutVin(p)))) {
    if (p.vin && car.vin && car.vin !== p.vin) continue
    const price = await askingPrice(store, car.id)
    if (isSameCar(withoutVin({ ...carLike(car), price }), withoutVin(p))) return car
  }
  return null
}

async function ingestOne(store: Store, l: RawListing, s: Settings, now: string, notify: Notify): Promise<void> {
  const p = parseListing(l)
  if (!p) return // passesCriteria already required a make match
  const existingPost = await store.findPost(l.source, l.sourceId)
  const car = await findCar(store, l, p, existingPost)

  const carId = car ? car.id : (await store.insertCar(newCar(p, now))).id
  const priorPrice = existingPost?.price ?? null
  const postDropped = priorPrice !== null && p.price !== null && isPriceDrop(priorPrice, p.price)
  const askingBefore = car && postDropped ? await askingPrice(store, car.id) : null
  const postId = await upsertPost(store, l, p, carId, existingPost, now)
  if (!existingPost || priorPrice !== p.price) {
    await store.addPriceHistory({ post_id: postId, price: p.price, seen_at: now })
  }
  if (!car) {
    await refreshDistance(store, carId, null)
    return
  }

  let event: CarEvent | null = null
  if (isRelist(car.last_seen_at, now, s.relistDays)) event = 'relist'
  else if (postDropped) {
    // Only a drop that lowers the car's asking price (its cheapest post) is an event.
    const askingAfter = await askingPrice(store, car.id)
    if (askingBefore !== null && askingAfter !== null && askingAfter < askingBefore) event = 'price_drop'
  }

  const patch: Partial<NewCar> = { last_seen_at: now }
  const mileage = car.mileage ?? p.mileage
  if (!car.vin && p.vin && !(await store.findCarByVin(p.vin))) patch.vin = p.vin
  if (car.mileage === null && p.mileage !== null) {
    patch.mileage = p.mileage
    patch.fuzzy_key = fuzzyKey({ ...carLike(car), mileage: p.mileage })
  }
  if ((car.title_status === null || car.title_status === 'unknown') && p.title_status !== 'unknown') {
    patch.title_status = p.title_status
  }
  if (car.status === 'needs_vin' && (car.vin ?? patch.vin) && mileage !== null) patch.status = 'pending_value'
  if (event) {
    patch.last_event = event
    patch.last_event_at = now
    if (event === 'relist') patch.is_relist = true
  }
  await store.updateCar(car.id, patch)
  await refreshDistance(store, car.id, car.distance_miles)

  if (event && car.status === 'valued') {
    const valuation = await store.latestValuation(car.id)
    const updated = await store.getCar(car.id)
    if (valuation && updated) await applyAlert(store, { ...updated, alert: car.alert }, valuation, s, notify)
  }
}

function newCar(p: Parsed, now: string): NewCar {
  return {
    vin: p.vin, fuzzy_key: fuzzyKey(p), year: p.year, make: p.make, model: p.model, trim: null, mileage: p.mileage,
    status: p.vin && p.mileage !== null ? 'pending_value' : 'needs_vin',
    alert: null, alerted_at: null, first_seen_at: now, last_seen_at: now, is_relist: false,
    distance_miles: p.distance, title_status: p.title_status, last_event: 'new', last_event_at: now, retry_after: null,
  }
}

async function upsertPost(store: Store, l: RawListing, p: Parsed, carId: string, existing: PostRow | null, now: string): Promise<string> {
  const fields = {
    url: l.url, title: l.title, description: l.description, price: p.price,
    location_text: l.locationText, photo_urls: l.photoUrls ?? [], last_seen_at: now,
  }
  if (existing) {
    await store.updatePost(existing.id, fields)
    return existing.id
  }
  const row = await store.insertPost({ ...fields, car_id: carId, source: l.source, source_id: l.sourceId, first_seen_at: now })
  return row.id
}

/** Car distance = smallest known distance across its posts. */
async function refreshDistance(store: Store, carId: string, current: number | null): Promise<void> {
  const miles = (await store.listPosts(carId))
    .map((post) => milesFromWilmington(post.location_text ?? ''))
    .filter((m): m is number => m !== null)
  const distance = miles.length ? Math.min(...miles) : null
  if (distance !== current) await store.updateCar(carId, { distance_miles: distance })
}
