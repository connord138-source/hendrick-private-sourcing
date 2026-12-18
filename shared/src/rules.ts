import type { Confidence, Settings } from './types'

export const DEFAULT_SETTINGS: Settings = {
  margins: { under: 0.2, mid: 0.15, over: 0.1 },
  marginBreaks: [75_000, 150_000],
  reconTransport: 3000,
  localMiles: 250,
  localFactor: 1.05,
  farFactor: 0.9,
  minYear: 2015,
  maxMiles: 60_000,
  minPrice: 60_000,
  makes: ['Porsche', 'Ferrari', 'Lamborghini', 'McLaren', 'Mercedes-AMG', 'BMW M', 'Audi RS'],
  relistDays: 14,
}

export function marginFor(value: number, s: Settings): number {
  const [low, high] = s.marginBreaks
  if (value < low) return s.margins.under
  if (value <= high) return s.margins.mid
  return s.margins.over
}

export function maxBuy(value: number, s: Settings): number {
  return Math.round((value * (1 - marginFor(value, s)) - s.reconTransport) / 100) * 100
}

export type AlertDecision = 'push' | 'review' | 'page' | 'no_deal'

export function decideAlert(
  a: { asking: number; value: number; confidence: Confidence; miles: number | null },
  s: Settings,
): AlertDecision {
  const local = a.miles === null || a.miles <= s.localMiles
  const factor = local ? s.localFactor : s.farFactor
  // round to cents so float noise (e.g. 99000 * 1.05) cannot flip a boundary case
  const limit = Math.round(maxBuy(a.value, s) * factor * 100) / 100
  if (a.asking > limit) return 'no_deal'
  if (a.confidence === 'high') return 'push'
  if (a.confidence === 'low') return 'review'
  return 'page'
}
