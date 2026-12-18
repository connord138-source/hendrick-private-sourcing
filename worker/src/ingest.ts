import {
  candidateKeys, carKey, findVin, findYear, hasOtherMake, isPriceDrop, isRelist, isSameCar, matchMake,
  milesFromWilmington, parseMileage, parsePrice, parseTitle, passesCriteria,
  type CarLike, type RawListing, type Settings,
} from '@sourcing/shared'
import { applyAlert, askingPrice, noNotify, type Notify } from './decide'
import type { Env } from './env'
import { hasIngestKey, json } from './http'
import type { CarEvent, CarRow, NewCar, PostRow, Store } from './store'

export type ListingResult = { source: string; sourceId: string; status: 'accepted' | 'skipped'; reason?: string }
/** `results` has one entry per listing sent, in order, so the scraper can remember what was accepted. */
export type IngestResult = { accepted: number; skipped: { reason: string; count: number }[]; results: ListingResult[] }
export type IngestDeps = { notify?: Notify }

export async function handleIngest(request: Request, env: Env, store: Store, now: string, deps: IngestDeps = {}): Promise<Response> {
  if (!hasIngestKey(request, env)) return json({ error: 'unauthorized' }, 401)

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
  const results: ListingResult[] = []
  let accepted = 0

  for (const item of listings) {
    const id = idOf(item)
    const skip = (reason: string) => {
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
      results.push({ ...id, status: 'skipped', reason })
    }
    if (!isRawListing(item)) {
      skip('invalid')
      continue
    }
    if (!isHttpUrl(item.url)) {
      skip('bad_url') // the page links to it; never store javascript:, data: or junk
      continue
    }
    let stored: PostRow | null
    try {
      stored = await store.findPost(item.source, item.sourceId)
    } catch (e) {
      console.error(`ingest: ${item.source} ${item.sourceId} lookup failed: ${e instanceof Error ? e.message : e}`)
      skip('error')
      continue
    }
    const l = stored ? withStoredText(item, stored) : item
    const check = passesCriteria(l, settings)
    if (!check.ok) {
      skip(check.reason ?? 'criteria')
      continue
    }
    try {
      await ingestOne(store, l, stored, settings, now, notify)
      accepted++
      results.push({ ...id, status: 'accepted' })
    } catch (e) {
      console.error(`ingest: ${item.source} ${item.sourceId} failed: ${e instanceof Error ? e.message : e}`)
      skip('error')
    }
  }
  return { accepted, skipped: [...skipped].map(([reason, count]) => ({ reason, count })), results }
}

/** source and sourceId as sent, or '' when missing (an invalid listing still gets its result entry). */
function idOf(item: unknown): { source: string; sourceId: string } {
  const l = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
  return {
    source: typeof l.source === 'string' ? l.source : '',
    sourceId: typeof l.sourceId === 'string' ? l.sourceId : '',
  }
}

/**
 * A card-level re-send of a stored post (empty description, maybe empty title or location) judged
 * alone could fail the criteria the full post passed, e.g. a make named only in the description.
 * Fill its empty text from the stored post first. (Mileage text is not stored; the description,
 * which usually carries it, is.)
 */
function withStoredText(l: RawListing, stored: PostRow): RawListing {
  const fill = (sent: string, kept: string | null) => (sent.trim() === '' && kept ? kept : sent)
  return {
    ...l,
    title: fill(l.title, stored.title),
    description: fill(l.description, stored.description),
    locationText: fill(l.locationText, stored.location_text),
  }
}

function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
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

async function ingestOne(
  store: Store, l: RawListing, existingPost: PostRow | null, s: Settings, now: string, notify: Notify,
): Promise<void> {
  const parsed = parseListing(l)
  if (!parsed) return // passesCriteria already required a make match
  // A re-send without a price never wipes a known one.
  const p = existingPost && parsed.price === null ? { ...parsed, price: existingPost.price } : parsed
  const car = await findCar(store, l, p, existingPost)

  const carId = car ? car.id : (await store.insertCar(newCar(p, now))).id
  const priorPrice = existingPost?.price ?? null
  const postDropped = priorPrice !== null && p.price !== null && isPriceDrop(priorPrice, p.price)
  const askingBefore = car ? await askingPrice(store, car.id) : null
  const postId = await upsertPost(store, l, p, carId, existingPost, now)
  if (!existingPost || priorPrice !== p.price) {
    await store.addPriceHistory({ post_id: postId, price: p.price, seen_at: now })
  }
  if (!car) {
    await refreshDistance(store, carId, null)
    return
  }

  const askingAfter = await askingPrice(store, car.id)
  let event: CarEvent | null = null
  if (isRelist(car.last_seen_at, now, s.relistDays)) event = 'relist'
  else if (askingBefore !== null && askingAfter !== null) {
    // A drop in the car's asking price (its cheapest post): this post's own drop of ≥ $500 that lowers
    // asking at all, or asking lowered by ≥ $500 however it happened (e.g. a cheaper second post).
    if ((postDropped && askingAfter < askingBefore) || isPriceDrop(askingBefore, askingAfter)) event = 'price_drop'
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
  if ((car.status === 'needs_vin' || car.status === 'new') && (car.vin ?? patch.vin) && mileage !== null) {
    // Only a car with an asking price is worth a SpecScan call; a price-less one waits as `new`.
    const status = askingAfter !== null ? 'pending_value' : 'new'
    if (status !== car.status) patch.status = status
  }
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
    status: p.vin && p.mileage !== null ? (p.price !== null ? 'pending_value' : 'new') : 'needs_vin',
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
    // A card-level re-report (Facebook sends cards for posts it already sent in full) carries empty text
    // and only the card's one photo: never let an empty value replace a stored one, nor a shorter photo
    // list a longer one. Price and last_seen_at always update.
    const keep = (sent: string, stored: string | null) => (sent.trim() === '' && stored ? stored : sent)
    await store.updatePost(existing.id, {
      ...fields,
      title: keep(fields.title, existing.title),
      description: keep(fields.description, existing.description),
      location_text: keep(fields.location_text, existing.location_text),
      photo_urls: fields.photo_urls.length < existing.photo_urls.length ? existing.photo_urls : fields.photo_urls,
    })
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
