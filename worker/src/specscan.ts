import type { Confidence } from '@sourcing/shared'

export type ValueResult =
  | {
      kind: 'ok'
      marketValue: number | null
      low: number | null
      high: number | null
      confidence: Confidence
      listings: number
      withheld: string[]
      specscanUrl: string | null
      raw: unknown
    }
  | { kind: 'retry'; afterSeconds: number }
  | { kind: 'fatal'; error: string }

const RETRY_SERVER_ERROR_SECONDS = 600
const RETRY_DEFAULT_CAP_SECONDS = 3600

// Codes about SpecScan's dealer estimate (margins are deliberately unset), not the market value.
const ESTIMATE_ONLY_CODES = new Set(['rule_not_set', 'no_acquisition_base'])

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function mapConfidence(label: unknown, withheld: string[], marketValue: number | null): Confidence {
  if (withheld.length > 0) {
    // A real value that failed SpecScan's own publish checks goes to the daily review.
    return marketValue === null ? 'withheld' : 'low'
  }
  const l = typeof label === 'string' ? label.trim().toLowerCase().replace(/\s+/g, '_') : ''
  if (l === 'high' || l === 'medium') return 'high'
  if (l === 'low') return 'low'
  return 'very_low'
}

async function errorCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown }
    return typeof body?.error === 'string' ? body.error : null
  } catch {
    return null
  }
}

export async function valueCar(
  vin: string,
  mileage: number,
  env: { SPECSCAN_URL: string; SPECSCAN_PARTNER_KEY: string },
  fetchFn: typeof fetch = fetch
): Promise<ValueResult> {
  let res: Response
  try {
    res = await fetchFn(`${env.SPECSCAN_URL.replace(/\/+$/, '')}/v1/partner/value`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Partner-Key': env.SPECSCAN_PARTNER_KEY },
      body: JSON.stringify({ vin, mileage, plan: 'sell', condition: 'good' })
    })
  } catch {
    return { kind: 'retry', afterSeconds: RETRY_SERVER_ERROR_SECONDS }
  }

  if (res.status === 429) {
    const secs = Number(res.headers.get('Retry-After'))
    return { kind: 'retry', afterSeconds: Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) : RETRY_DEFAULT_CAP_SECONDS }
  }
  if (res.status >= 500) return { kind: 'retry', afterSeconds: RETRY_SERVER_ERROR_SECONDS }
  if (res.status !== 200) {
    return { kind: 'fatal', error: (await errorCode(res)) ?? `http_${res.status}` }
  }

  let raw: any
  try {
    raw = await res.json()
  } catch {
    return { kind: 'fatal', error: 'bad_response' }
  }
  const s = raw?.staff
  if (raw?.ok !== true || !s || typeof s !== 'object' || Array.isArray(s)) {
    return { kind: 'fatal', error: 'bad_response' }
  }

  const withheld: string[] = (Array.isArray(s.withheld) ? s.withheld : []).filter(
    (w: unknown): w is string => typeof w === 'string' && !ESTIMATE_ONLY_CODES.has(w)
  )
  const marketValue = num(s.market_value)
  return {
    kind: 'ok',
    marketValue,
    low: num(s.range_low),
    high: num(s.range_high),
    confidence: mapConfidence(s.confidence, withheld, marketValue),
    listings: Number.isInteger(s.listings) ? s.listings : 0,
    withheld,
    specscanUrl: typeof s.specscan_url === 'string' ? s.specscan_url : null,
    raw
  }
}
