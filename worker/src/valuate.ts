import { valueCar } from './specscan'
import { applyAlert, noNotify, valuationTerms, type Notify } from './decide'
import { sendHealthAlert } from './alerts'
import type { Env } from './env'
import type { NewCar, Store, ValuationRow } from './store'

export const VALUATE_BATCH = 20
/** How long a run holds a car it is valuing, so an overlapping run skips it. */
export const CLAIM_MINUTES = 10

/** SpecScan refusing the partner key itself: no car can be valued until Connor fixes it. */
const KEY_REFUSED = new Set(['unauthorized', 'partner_paused', 'server_calls_only', 'http_401', 'http_403'])
/**
 * Fatal errors about the car itself: only these mark the car `error`. Every other fatal error
 * (a 404 from a wrong SPECSCAN_URL, a bad answer, an unknown 4xx) is a setup problem: the run stops,
 * cars stay pending_value, and Connor gets one health alert.
 */
const CAR_ERRORS = new Set(['invalid_vin'])
/** Error cars are tried again a day later, up to this many per day. */
export const ERROR_RETRY_HOURS = 24
export const ERROR_RETRY_BATCH = 20

export type ValuateDeps = { fetchFn?: typeof fetch; notify?: Notify }

const minutesAfter = (now: string, minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString()

/**
 * Cron: value up to 20 pending cars. Each car is claimed before SpecScan is called. Stops at the
 * first retry (deferring every pending car) or when SpecScan refuses the key (one health alert).
 */
export async function valuatePending(store: Store, env: Env, now: string, deps: ValuateDeps = {}): Promise<void> {
  const notify = deps.notify ?? noNotify
  const settings = await store.loadSettings()
  const cars = await store.listPendingCars(now, VALUATE_BATCH)
  let healthChecked = false

  for (const car of cars) {
    if (!car.vin || car.mileage === null) {
      await store.updateCar(car.id, { status: 'needs_vin' })
      continue
    }
    if (!(await store.claimCar(car.id, now, minutesAfter(now, CLAIM_MINUTES)))) continue

    const r = await valueCar(car.vin, car.mileage, env, deps.fetchFn)
    if (r.kind === 'retry') {
      await store.deferPendingCars(minutesAfter(now, r.afterSeconds / 60))
      return
    }
    if (r.kind === 'fatal' && CAR_ERRORS.has(r.error)) {
      console.warn(`valuate: car ${car.id} failed: ${r.error}`)
      await store.updateCar(car.id, { status: 'error', retry_after: minutesAfter(now, ERROR_RETRY_HOURS * 60) })
      continue
    }
    if (r.kind === 'fatal') {
      const keyRefused = KEY_REFUSED.has(r.error)
      if (!keyRefused) {
        // The error may be about this car alone (a VIN SpecScan cannot handle): hold it back a day so it
        // cannot head the newest-first queue every run and re-trigger the alert after other cars succeed.
        // (A refused key is never about one car: those cars stay ready for the moment the key is fixed.)
        await store.updateCar(car.id, { retry_after: minutesAfter(now, ERROR_RETRY_HOURS * 60) })
      }
      console.warn(`valuate: SpecScan ${keyRefused ? 'refused the partner key' : 'error'}: ${r.error}`)
      await specscanDown(store, env, r.error, keyRefused ? `SpecScan key refused: ${r.error}` : `SpecScan error: ${r.error}`, deps.fetchFn)
      return
    }
    if (!healthChecked) {
      healthChecked = true
      await keyAccepted(store, now)
    }
    const valuation: ValuationRow = {
      car_id: car.id,
      market_value: r.marketValue,
      range_low: r.low,
      range_high: r.high,
      confidence: r.confidence,
      listings: r.listings,
      withheld: r.withheld,
      ...valuationTerms(r.marketValue, settings),
      raw: r.raw,
      valued_at: now,
    }
    await store.saveValuation(valuation)
    const patch: Partial<NewCar> = { status: 'valued', retry_after: null }
    const trim = car.trim ?? trimFrom(r.raw)
    if (trim !== car.trim) patch.trim = trim
    await store.updateCar(car.id, patch)
    await applyAlert(store, { ...car, trim }, valuation, settings, notify)
  }
}

function trimFrom(raw: unknown): string | null {
  const t = (raw as { vehicle?: { trim?: unknown } } | null)?.vehicle?.trim
  return typeof t === 'string' && t.trim() !== '' ? t.trim() : null
}

/**
 * One health alert per spell of SpecScan trouble (refused key or setup error); `alerted` stays false
 * if the send fails, so the next run tries again.
 */
async function specscanDown(store: Store, env: Env, error: string, message: string, fetchFn?: typeof fetch): Promise<void> {
  const health = await store.getSourceHealth('specscan')
  if (health?.alerted) {
    if (health.last_error !== error) await store.updateSourceHealth('specscan', { last_error: error })
    return
  }
  const sent = await sendHealthAlert('specscan', message, env, fetchFn)
  await store.updateSourceHealth('specscan', { last_error: error, alerted: sent })
}

/** Daily cron: put up to 20 `error` cars whose retry time has come back in the valuation queue. */
export async function requeueErrorCars(store: Store, now: string): Promise<number> {
  return store.requeueErrorCars(now, ERROR_RETRY_BATCH)
}

/** A successful valuation re-arms the key-refused alert. */
async function keyAccepted(store: Store, now: string): Promise<void> {
  const health = await store.getSourceHealth('specscan')
  if (health && (health.alerted || health.last_error !== null)) {
    await store.updateSourceHealth('specscan', { alerted: false, last_error: null, last_ok_at: now })
  }
}
