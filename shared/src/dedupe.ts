import type { CarLike } from './types'

type Priced = CarLike & { price: number | null }

const MILEAGE_TOLERANCE = 500
const PRICE_TOLERANCE = 0.1
const PRICE_DROP_MIN = 500
const DAY_MS = 24 * 60 * 60 * 1000

function keyFor(l: CarLike, bucket: string): string {
  return `${l.year}|${l.make}|${l.model}|${bucket}`.toLowerCase()
}

/** Coarse lookup key: VIN, else year|make|model|thousand-mile bucket. Not the match decision. */
export function carKey(l: CarLike): string {
  if (l.vin) return l.vin.toUpperCase()
  return keyFor(l, l.mileage === null ? '?' : String(Math.floor(l.mileage / 1000)))
}

/** Keys to look up so cars within 500 miles are found across a bucket edge. */
export function candidateKeys(l: CarLike): string[] {
  if (l.vin || l.mileage === null) return [carKey(l)]
  const bucket = Math.floor(l.mileage / 1000)
  return [bucket - 1, bucket, bucket + 1].map((b) => keyFor(l, String(b)))
}

export function isSameCar(a: Priced, b: Priced): boolean {
  if (a.vin && b.vin) return a.vin.toUpperCase() === b.vin.toUpperCase()
  if (a.year === null || a.year !== b.year) return false
  if (a.make.toLowerCase() !== b.make.toLowerCase()) return false
  if (!a.model || !b.model || a.model.toLowerCase() !== b.model.toLowerCase()) return false
  if (a.mileage === null || b.mileage === null) return false
  if (Math.abs(a.mileage - b.mileage) > MILEAGE_TOLERANCE) return false
  if (a.price !== null && b.price !== null) {
    if (Math.abs(a.price - b.price) > PRICE_TOLERANCE * Math.max(a.price, b.price)) return false
  }
  return true
}

export function isRelist(lastSeenAt: string, now: string, relistDays: number): boolean {
  return Date.parse(now) - Date.parse(lastSeenAt) >= relistDays * DAY_MS
}

export function isPriceDrop(prev: number, next: number): boolean {
  return prev - next >= PRICE_DROP_MIN
}
