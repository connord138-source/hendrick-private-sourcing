import { decideAlert, marginFor, maxBuy, type Settings } from '@sourcing/shared'
import type { Alert, CarEvent, CarRow, Store, ValuationRow } from './store'

export type Notify = (carId: string, event: CarEvent) => Promise<void>
export const noNotify: Notify = async () => {}

/** Max buy and margin for a valuation row; null when there is no market value. */
export function valuationTerms(marketValue: number | null, s: Settings): { max_buy: number | null; margin: number | null } {
  if (marketValue === null) return { max_buy: null, margin: null }
  return { max_buy: maxBuy(marketValue, s), margin: marginFor(marketValue, s) }
}

/** Lowest current price across the car's posts, or null if none has a price. */
export async function askingPrice(store: Store, carId: string): Promise<number | null> {
  const prices = (await store.listPosts(carId))
    .map((p) => p.price)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p))
  return prices.length ? Math.min(...prices) : null
}

/**
 * Decide the car's alert from a valuation, store it, and notify when it newly becomes `push`
 * or a relist / price drop after the last alert keeps it at `push`.
 */
export async function applyAlert(
  store: Store,
  car: CarRow,
  valuation: Pick<ValuationRow, 'market_value' | 'confidence'>,
  s: Settings,
  notify: Notify,
): Promise<Alert> {
  const asking = await askingPrice(store, car.id)
  const alert: Alert =
    asking === null || valuation.market_value === null
      ? 'page'
      : decideAlert({ asking, value: valuation.market_value, confidence: valuation.confidence, miles: car.distance_miles }, s)
  await store.updateCar(car.id, { alert })

  if (alert === 'push') {
    const event = car.last_event ?? 'new'
    const newlyPush = car.alert !== 'push'
    const freshEvent =
      (event === 'relist' || event === 'price_drop') &&
      car.last_event_at !== null &&
      (car.alerted_at === null || Date.parse(car.last_event_at) > Date.parse(car.alerted_at))
    if (newlyPush || freshEvent) await notify(car.id, event)
  }
  return alert
}
