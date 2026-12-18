import { valueCar } from './specscan'
import { applyAlert, noNotify, valuationTerms, type Notify } from './decide'
import type { Env } from './env'
import type { Store, ValuationRow } from './store'

export const VALUATE_BATCH = 20

export type ValuateDeps = { fetchFn?: typeof fetch; notify?: Notify }

/** Cron: value up to 20 pending cars; stop at the first retry and defer every pending car. */
export async function valuatePending(store: Store, env: Env, now: string, deps: ValuateDeps = {}): Promise<void> {
  const notify = deps.notify ?? noNotify
  const settings = await store.loadSettings()
  const cars = await store.listPendingCars(now, VALUATE_BATCH)

  for (const car of cars) {
    if (!car.vin || car.mileage === null) {
      await store.updateCar(car.id, { status: 'needs_vin' })
      continue
    }
    const r = await valueCar(car.vin, car.mileage, env, deps.fetchFn)
    if (r.kind === 'retry') {
      await store.deferPendingCars(new Date(Date.parse(now) + r.afterSeconds * 1000).toISOString())
      return
    }
    if (r.kind === 'fatal') {
      console.warn(`valuate: car ${car.id} failed: ${r.error}`)
      await store.updateCar(car.id, { status: 'error' })
      continue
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
    await store.updateCar(car.id, { status: 'valued', retry_after: null })
    await applyAlert(store, car, valuation, settings, notify)
  }
}
