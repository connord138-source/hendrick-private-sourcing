import { askingPrice, type Notify } from './decide'
import type { Env } from './env'
import { isUnsentPush, type CarRow, type HealthSource, type PostRow, type Store, type ValuationRow } from './store'

export const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json'
export const UNSENT_BATCH = 10
export const DIGEST_LINES = 15
/** Pushover rejects longer messages. */
export const MESSAGE_MAX = 1024
/** The cron leaves pushes this fresh to the immediate notify, so the two never send the same event. */
export const CRON_PUSH_DELAY_MS = 2 * 60_000

type PushoverEnv = Pick<Env, 'PUSHOVER_TOKEN' | 'PUSHOVER_USER' | 'PAGE_URL'>
type Message = { title: string; message: string; url: string; url_title: string; priority: 0 | 1 }

const MINUTE = 60_000
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const carLink = (env: PushoverEnv, carId: string) => `${env.PAGE_URL}/#/car/${carId}`
const name = (...parts: Array<string | number | null>) => parts.filter((p) => p !== null && p !== '').join(' ')

const CONFIDENCE = { high: 'high', low: 'low', very_low: 'very low', withheld: 'withheld' } as const
const SOURCE = { facebook: 'Facebook', craigslist: 'Craigslist' } as const
const EVENT = { new: 'new', relist: 'relist', price_drop: 'price drop' } as const

/** POST one Pushover message. Never throws: false on any failure. */
async function pushover(m: Message, env: PushoverEnv, fetchFn: typeof fetch): Promise<boolean> {
  const body = new URLSearchParams({
    token: env.PUSHOVER_TOKEN,
    user: env.PUSHOVER_USER,
    title: m.title,
    message: m.message,
    url: m.url,
    url_title: m.url_title,
    priority: String(m.priority),
  })
  try {
    const res = await fetchFn(PUSHOVER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    if (res.ok) return true
    console.error(`pushover: "${m.title}" refused with HTTP ${res.status}`)
  } catch (e) {
    console.error(`pushover: "${m.title}" failed: ${e instanceof Error ? e.message : e}`)
  }
  return false
}

/** 14,000 → "14k", 14,200 → "14.2k". */
function thousands(miles: number): string {
  return `${Math.round(miles / 100) / 10}k`
}

function age(from: string, now: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(from)) / MINUTE))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

function place(locationText: string | null, distance: number | null): string | null {
  const city = (locationText ?? '').split(',')[0].trim()
  if (distance === null) return city ? `${city} (distance unknown)` : null
  return city ? `${city} (${Math.round(distance)} mi)` : `${Math.round(distance)} mi away`
}

/** The three-line push body. `post` is the car's cheapest post; its price is the asking price. */
export function pushMessage(car: CarRow, valuation: ValuationRow, post: PostRow, now: string): string {
  const line1 = [
    name(car.year, car.make, car.model, car.trim),
    car.mileage === null ? null : `${thousands(car.mileage)} mi`,
    place(post.location_text, car.distance_miles),
  ]
  const money = (n: number | null) => (n === null ? '?' : dollars(n))
  const line2 =
    `Asking ${money(post.price)} · Max buy ${money(valuation.max_buy)} · ` +
    `Value ${money(valuation.market_value)} (${CONFIDENCE[valuation.confidence]})`
  const event = car.last_event ?? 'new'
  const line3 = `${SOURCE[post.source]} · ${EVENT[event]} ${age(car.last_event_at ?? car.first_seen_at, now)} ago`
  return [line1.filter((s) => s !== null).join(' · '), line2, line3].join('\n')
}

/** Send the push alert for a car; stamps alerted_at = now only when Pushover accepts it. */
export async function sendPush(
  car: CarRow,
  valuation: ValuationRow,
  post: PostRow,
  env: PushoverEnv,
  store: Store,
  now: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const sent = await pushover(
    {
      title: `Deal: ${name(car.year, car.make, car.model)}`,
      message: pushMessage(car, valuation, post, now),
      url: carLink(env, car.id),
      url_title: 'Open car',
      priority: 1,
    },
    env,
    fetchFn,
  )
  if (sent) {
    try {
      await store.updateCar(car.id, { alerted_at: now })
    } catch (e) {
      // The push went out; a missing stamp only risks a repeat push, so still report it sent.
      console.error(`sendPush: car ${car.id} sent but alerted_at not saved: ${e instanceof Error ? e.message : e}`)
    }
  }
  return sent
}

/**
 * Push a car if it has an unsent push; false when there is nothing to send or the send failed.
 * `minAgeMs` skips a car whose triggering time (relist / price drop: last_event_at; otherwise the
 * latest valuation) is newer than that, leaving it to the immediate notify.
 */
async function pushCar(
  store: Store,
  env: PushoverEnv,
  carId: string,
  now: string,
  fetchFn?: typeof fetch,
  minAgeMs = 0,
): Promise<boolean> {
  const car = await store.getCar(carId)
  if (!car || !isUnsentPush(car)) return false
  const valuation = await store.latestValuation(carId)
  if (!valuation) return false
  const eventDriven = (car.last_event === 'relist' || car.last_event === 'price_drop') && car.last_event_at !== null
  const triggeredAt = eventDriven ? car.last_event_at! : valuation.valued_at
  if (Date.parse(now) - Date.parse(triggeredAt) < minAgeMs) return false
  const priced = (await store.listPosts(carId)).filter((p) => p.price !== null)
  if (priced.length === 0) return false
  const cheapest = priced.reduce((a, b) => (b.price! < a.price! ? b : a))
  return sendPush(car, valuation, cheapest, env, store, now, fetchFn)
}

/** The Notify for ingest and valuation: sends the push at once (a failure is retried by the cron). */
export function notifier(store: Store, env: PushoverEnv, now: string, fetchFn?: typeof fetch): Notify {
  return async (carId) => {
    await pushCar(store, env, carId, now, fetchFn)
  }
}

/** Cron: send up to 10 unsent pushes at least 2 min past their trigger. Returns how many were sent. */
export async function sendUnsentPushes(store: Store, env: PushoverEnv, now: string, fetchFn?: typeof fetch): Promise<number> {
  let sent = 0
  for (const car of await store.listUnsentPushes(UNSENT_BATCH)) {
    if (await pushCar(store, env, car.id, now, fetchFn, CRON_PUSH_DELAY_MS)) sent++
  }
  return sent
}

/** Cron 7 am Eastern: one message listing review cars valued in the past 24 h. False when nothing was sent. */
export async function sendDailyDigest(store: Store, env: PushoverEnv, now: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const cars = await store.listReviewedSince(new Date(Date.parse(now) - 24 * 60 * MINUTE).toISOString())
  if (cars.length === 0) return false
  const lines: string[] = []
  for (const { car, valuation } of cars.slice(0, DIGEST_LINES)) {
    const asking = await askingPrice(store, car.id)
    const value = valuation.market_value
    lines.push(
      `${name(car.year, car.make, car.model)} · Asking ${asking === null ? '?' : dollars(asking)} · ` +
        `Value ${value === null ? '?' : dollars(value)}`,
    )
  }
  return pushover(
    {
      title: `Daily review: ${cars.length} ${cars.length === 1 ? 'car' : 'cars'}`,
      message: fitDigest(lines, cars.length),
      url: `${env.PAGE_URL}/#/review`,
      url_title: 'Open review list',
      priority: 0,
    },
    env,
    fetchFn,
  )
}

/** Drop lines from the end into "and {k} more" until the message fits Pushover's limit. */
function fitDigest(lines: string[], total: number): string {
  for (let shown = lines.length; shown >= 0; shown--) {
    const rest = total - shown
    const message = [...lines.slice(0, shown), ...(rest > 0 ? [`and ${rest} more`] : [])].join('\n')
    if (message.length <= MESSAGE_MAX || shown === 0) return message
  }
  return ''
}

/** A scraped source that has not reported ok for longer than this gets one push. */
export const STALE_HOURS = 3
/** Facebook only runs 07:00–23:00 Eastern; check it 10:00–23:00 so the overnight gap never trips it. */
const FB_CHECK_HOURS = { start: 10, end: 23 }
const HOUR = 60 * MINUTE

const easternHour = (now: string) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)))

/**
 * Cron (every 5 min): one health push per silent spell when Facebook or Craigslist has not reported
 * ok for over 3 hours (never reported counts). Paused sources are skipped (they already alerted).
 * stale_alerted is set only after a successful send; the next ok report clears it.
 */
export async function checkStaleSources(store: Store, env: PushoverEnv, now: string, fetchFn?: typeof fetch): Promise<void> {
  for (const source of ['facebook', 'craigslist'] as const) {
    if (source === 'facebook') {
      const hour = easternHour(now)
      if (hour < FB_CHECK_HOURS.start || hour >= FB_CHECK_HOURS.end) continue
    }
    const health = await store.getSourceHealth(source)
    if (health?.paused || health?.stale_alerted) continue
    const last = health?.last_ok_at ?? null
    const hours = last === null ? null : (Date.parse(now) - Date.parse(last)) / HOUR
    if (hours !== null && hours <= STALE_HOURS) continue
    const message =
      hours === null
        ? `${SOURCE[source]} has not reported yet. Check the home PC.`
        : `${SOURCE[source]} has not reported in ${Math.floor(hours)} hours. Check the home PC.`
    if (await sendHealthAlert(source, message, env, fetchFn)) await store.updateSourceHealth(source, { stale_alerted: true })
  }
}

/** Plain health message; the once-only logic lives with the caller. */
export async function sendHealthAlert(
  source: HealthSource,
  message: string,
  env: PushoverEnv,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  return pushover({ title: `Sourcing problem: ${source}`, message, url: env.PAGE_URL, url_title: 'Open page', priority: 0 }, env, fetchFn)
}
