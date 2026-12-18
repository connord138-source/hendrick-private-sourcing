import type { Settings } from '@sourcing/shared'
import type { CarTab, CarView, Health, HealthSource, Outcome, OutcomeStatus, SourceHealth } from './types'

/** A non-2xx answer from the Worker. `code` is the API's `error` field. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown>,
  ) {
    super(`${status} ${code}`)
  }
}

export type OutcomeInput = { status: OutcomeStatus; price_paid: number | null; sold_price: number | null }

export type Api = ReturnType<typeof createApi>

/** Client for the Worker's /api routes. Every call carries the Supabase access token. */
export function createApi(opts: { baseUrl: string; getToken: () => Promise<string | null>; fetchFn?: typeof fetch }) {
  const base = opts.baseUrl.replace(/\/+$/, '')
  const fetchFn = opts.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args))

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await opts.getToken()
    const headers: Record<string, string> = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    let res: Response
    try {
      res = await fetchFn(`${base}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new ApiError(0, 'network', {})
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) throw new ApiError(res.status, typeof data.error === 'string' ? data.error : 'http_error', data)
    return data as T
  }

  const id = encodeURIComponent

  return {
    async listCars(tab: CarTab, q = ''): Promise<CarView[]> {
      const params = new URLSearchParams({ tab })
      if (q.trim()) params.set('q', q.trim())
      return (await call<{ cars: CarView[] }>('GET', `/api/cars?${params}`)).cars
    },
    async setVin(carId: string, vin: string, mileage?: number): Promise<CarView> {
      const body = mileage === undefined ? { vin } : { vin, mileage }
      return (await call<{ car: CarView }>('PATCH', `/api/cars/${id(carId)}/vin`, body)).car
    },
    async setOutcome(carId: string, outcome: OutcomeInput): Promise<Outcome> {
      return (await call<{ outcome: Outcome }>('PUT', `/api/cars/${id(carId)}/outcome`, outcome)).outcome
    },
    async getSettings(): Promise<Settings> {
      return (await call<{ settings: Settings }>('GET', '/api/settings')).settings
    },
    async saveSettings(settings: Settings): Promise<Settings> {
      return (await call<{ settings: Settings }>('PUT', '/api/settings', { settings })).settings
    },
    async getHealth(): Promise<Health> {
      return call<Health>('GET', '/api/health')
    },
    async resume(source: HealthSource): Promise<SourceHealth> {
      return (await call<{ health: SourceHealth }>('POST', `/api/health/${id(source)}/resume`)).health
    },
  }
}

/** Plain words for an API failure. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.'
  if (e.code === 'network') return "Can't reach the server. Check your connection and try again."
  if (e.status === 401) return 'Your sign-in has expired. Sign out and sign in again.'
  return `The server said no (${e.code}). Try again, or tell the developer if it keeps happening.`
}
