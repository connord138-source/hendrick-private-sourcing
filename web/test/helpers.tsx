import { DEFAULT_SETTINGS } from '@sourcing/shared'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { createApi } from '../src/api'
import { App } from '../src/App'
import type { Auth } from '../src/auth'
import type { CarView } from '../src/types'

export const API = 'https://worker.test'

export function car(over: Partial<CarView> = {}): CarView {
  return {
    id: 'car-1', year: 2019, make: 'Porsche', model: '911', trim: 'GT3', vin: 'WP0AC2A97KS149876', mileage: 14000,
    status: 'valued', alert: 'push', last_event: 'new', last_event_at: '2026-12-18T12:00:00Z',
    first_seen_at: '2026-12-18T12:00:00Z', is_relist: false, distance_miles: 130, title_status: 'clean',
    asking: 142000,
    posts: [{
      source: 'facebook', url: 'https://www.facebook.com/marketplace/item/111', title: '2019 Porsche 911 GT3',
      price: 142000, location_text: 'Raleigh, NC', photo_urls: [], first_seen_at: '2026-12-18T12:00:00Z',
      last_seen_at: '2026-12-18T12:00:00Z',
    }],
    valuation: {
      market_value: 180000, range_low: 170000, range_high: 190000, confidence: 'high', listings: 12,
      max_buy: 159000, margin: 0.1, valued_at: '2026-12-18T12:05:00Z', specscan_url: 'https://specscan.test/r/1',
    },
    outcome: null,
    ...over,
  }
}

type Reply = { status?: number; body: unknown }
type Handler = (req: { method: string; path: string; body: unknown }) => Reply | undefined

/** A fetch that answers from `handler` and records every call. */
export function fakeFetch(handler: Handler) {
  const calls: { method: string; path: string; body: unknown; auth: string | null }[] = []
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const auth = new Headers(init.headers).get('Authorization')
    const path = url.pathname + url.search
    calls.push({ method, path, body, auth })
    const reply = handler({ method, path, body }) ?? defaults(method, url.pathname)
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
  })
  return { fn: fn as unknown as typeof fetch, calls }
}

function defaults(method: string, path: string): Reply {
  if (path === '/api/cars') return { body: { cars: [] } }
  if (path === '/api/settings') return { body: { settings: DEFAULT_SETTINGS } }
  if (path === '/api/health') {
    return {
      body: {
        sources: ['facebook', 'craigslist', 'specscan'].map((source) => ({
          source, last_ok_at: null, last_error: null, paused: false, alerted: false,
        })),
        counts: { pending_value: 0, needs_vin: 0, error: 0 },
      },
    }
  }
  return { status: 404, body: { error: `no fake for ${method} ${path}` } }
}

export function fakeAuth(email: string | null = 'connor@hendrick.test'): Auth {
  return {
    currentEmail: async () => email,
    getToken: async () => (email ? 'token-abc' : null),
    onChange: () => () => {},
    signIn: async () => null,
    signOut: async () => {},
  }
}

export function renderApp(opts: { hash?: string; handler?: Handler; auth?: Auth } = {}) {
  window.location.hash = opts.hash ?? ''
  const fetch = fakeFetch(opts.handler ?? (() => undefined))
  const auth = opts.auth ?? fakeAuth()
  const api = createApi({ baseUrl: API, getToken: auth.getToken, fetchFn: fetch.fn })
  render(<App auth={auth} api={api} />)
  return fetch
}
