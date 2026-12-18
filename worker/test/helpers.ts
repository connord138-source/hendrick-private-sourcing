import { vi } from 'vitest'
import type { RawListing } from '@sourcing/shared'
import type { Env } from '../src/env'

export const env: Env = {
  SPECSCAN_URL: 'https://api.example.test',
  SPECSCAN_PARTNER_KEY: 'pk_specscan_' + 'a'.repeat(64),
  INGEST_KEY: 'ingest-secret',
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_SERVICE_KEY: 'service-key',
  PUSHOVER_TOKEN: 'po-token',
  PUSHOVER_USER: 'po-user',
  PAGE_URL: 'https://page.example.test',
  SUPABASE_ANON_KEY: 'anon-key',
  ALLOWED_EMAILS: 'Connor@Example.test, other@example.test',
}

// Valid check digits.
export const VIN1 = 'WP0AB2A93FS123456'
export const VIN2 = 'WP0AB2A95FS123457'
export const VIN3 = 'WP0AB2A97FS123458'

export const NOW = '2026-12-18T15:00:00.000Z'
export const later = (minutes: number, from = NOW) => new Date(Date.parse(from) + minutes * 60_000).toISOString()

export function listing(over: Partial<RawListing> = {}): RawListing {
  return {
    source: 'facebook',
    sourceId: 'fb-1',
    url: 'https://facebook.com/marketplace/item/1',
    title: '2019 Porsche 911 GT3',
    description: 'Clean title. 14,000 miles.',
    priceText: '$160,000',
    mileageText: '',
    locationText: 'Raleigh, NC',
    photoUrls: [],
    seenAt: NOW,
    sellerType: 'private',
    ...over,
  }
}

export function specscanOk(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    partner: 'hendrick-sourcing',
    staff: {
      market_value: 180000, range_low: 170000, range_high: 190000, confidence: 'high',
      listings: 12, withheld: [], specscan_url: null, ...over,
    },
  }
}

export const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** fetch mock answering each call with the next response (last one repeats). */
export function fetchSeq(...responses: Array<() => Response>) {
  let i = 0
  return vi.fn(async () => responses[Math.min(i++, responses.length - 1)]()) as unknown as typeof fetch &
    ReturnType<typeof vi.fn>
}

export function ingestRequest(listings: unknown, key: string | null = env.INGEST_KEY, raw?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (key !== null) headers['X-Ingest-Key'] = key
  return new Request('https://worker.example.test/ingest', {
    method: 'POST',
    headers,
    body: raw ?? JSON.stringify({ listings }),
  })
}

export const PUSHOVER = 'https://api.pushover.net/1/messages.json'

/**
 * fetch mock that routes by URL: Pushover calls get `pushover()`, everything else (SpecScan)
 * gets `specscan()`. `pushes` holds the form fields of each Pushover request.
 */
export function fetchRouter(specscan: () => Response, pushover: () => Response = () => reply({ status: 1 })) {
  const pushes: Record<string, string>[] = []
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === PUSHOVER) {
      pushes.push(Object.fromEntries(new URLSearchParams(String(init?.body))))
      return pushover()
    }
    return specscan()
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
  const specscanCalls = () => fn.mock.calls.filter((c: any[]) => c[0] !== PUSHOVER).length
  return { fn, pushes, specscanCalls }
}
