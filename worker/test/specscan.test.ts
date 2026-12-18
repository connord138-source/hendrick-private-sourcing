import { describe, it, expect, vi } from 'vitest'
import { valueCar } from '../src/specscan'

const env = { SPECSCAN_URL: 'https://api.example.test', SPECSCAN_PARTNER_KEY: 'pk_specscan_' + 'a'.repeat(64) }
const VIN = 'WP0AB2A99FS123456'

function staff(over: Record<string, unknown> = {}) {
  return {
    market_value: 98000, range_low: 92000, range_high: 104000, confidence: 'high',
    listings: 14, withheld: [], notes: [], cautions: [], estimates: {},
    specscan_url: `https://specscan.net/VIN?vin=${VIN}`, ...over
  }
}
const okBody = (over: Record<string, unknown> = {}) => ({ ok: true, partner: 'hendrick-sourcing', staff: staff(over) })
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const mock = (r: Response | (() => Response)) =>
  vi.fn(async () => (typeof r === 'function' ? r() : r)) as unknown as typeof fetch & ReturnType<typeof vi.fn>

describe('valueCar', () => {
  it('maps an ok answer', async () => {
    const body = okBody()
    const r = await valueCar(VIN, 12000, env, mock(reply(body)))
    expect(r).toEqual({
      kind: 'ok', marketValue: 98000, low: 92000, high: 104000, confidence: 'high', listings: 14,
      withheld: [], specscanUrl: `https://specscan.net/VIN?vin=${VIN}`, raw: body
    })
  })

  it('maps confidence labels', async () => {
    const conf = async (c: unknown) => {
      const r = await valueCar(VIN, 1, env, mock(reply(okBody({ confidence: c }))))
      return r.kind === 'ok' ? r.confidence : r.kind
    }
    expect(await conf('high')).toBe('high')
    expect(await conf('medium')).toBe('high')
    expect(await conf('low')).toBe('low')
    expect(await conf('very_low')).toBe('very_low')
    expect(await conf('none')).toBe('very_low')
    expect(await conf('unverified')).toBe('very_low')
    expect(await conf(null)).toBe('very_low')
  })

  it('maps withheld with no value to withheld', async () => {
    const r = await valueCar(VIN, 1, env, mock(reply(okBody({ market_value: null, range_low: null, range_high: null, confidence: null, withheld: ['too_few_listings'] }))))
    expect(r).toMatchObject({ kind: 'ok', confidence: 'withheld', marketValue: null, withheld: ['too_few_listings'] })
  })

  it('maps withheld with a real value to low (daily review)', async () => {
    const r = await valueCar(VIN, 1, env, mock(reply(okBody({ confidence: 'high', withheld: ['too_few_listings'] }))))
    expect(r).toMatchObject({ kind: 'ok', confidence: 'low', marketValue: 98000 })
  })

  it('ignores estimate-only codes: rule_not_set with medium confidence is high', async () => {
    const body = okBody({ confidence: 'medium', withheld: ['rule_not_set'] })
    const r = await valueCar(VIN, 1, env, mock(reply(body)))
    expect(r).toMatchObject({ kind: 'ok', confidence: 'high', withheld: [] })
    expect((r as any).raw).toEqual(body)
  })

  it('rule_not_set plus a real gate code with a value is low, filtered list returned', async () => {
    const body = okBody({ confidence: 'high', withheld: ['rule_not_set', 'too_few_listings'] })
    const r = await valueCar(VIN, 1, env, mock(reply(body)))
    expect(r).toMatchObject({ kind: 'ok', confidence: 'low', withheld: ['too_few_listings'] })
    expect((r as any).raw).toEqual(body)
  })

  it('429 daily_cap retries after Retry-After', async () => {
    const f = mock(reply({ ok: false, error: 'daily_cap' }, 429, { 'Retry-After': '3600' }))
    expect(await valueCar(VIN, 1, env, f)).toEqual({ kind: 'retry', afterSeconds: 3600 })
  })

  it('429 monthly_cap retries after Retry-After', async () => {
    const f = mock(reply({ ok: false, error: 'monthly_cap' }, 429, { 'Retry-After': '86400' }))
    expect(await valueCar(VIN, 1, env, f)).toEqual({ kind: 'retry', afterSeconds: 86400 })
  })

  it('429 without a usable Retry-After falls back to 3600', async () => {
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: false, error: 'daily_cap' }, 429)))).toEqual({ kind: 'retry', afterSeconds: 3600 })
  })

  it.each(['not_configured', 'partner_store_unavailable', 'valuation_unavailable'])('503 %s retries after 600', async (error) => {
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: false, error }, 503)))).toEqual({ kind: 'retry', afterSeconds: 600 })
  })

  it('401 is fatal', async () => {
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: false, error: 'unauthorized' }, 401)))).toEqual({ kind: 'fatal', error: 'unauthorized' })
  })

  it.each(['partner_paused', 'server_calls_only'])('403 %s is fatal with the body code', async (error) => {
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: false, error }, 403)))).toEqual({ kind: 'fatal', error })
  })

  it('200 without ok:true or staff is fatal bad_response', async () => {
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: true })))).toEqual({ kind: 'fatal', error: 'bad_response' })
    expect(await valueCar(VIN, 1, env, mock(reply({ ok: false, staff: staff() })))).toEqual({ kind: 'fatal', error: 'bad_response' })
    expect(await valueCar(VIN, 1, env, mock(new Response('not json', { status: 200 })))).toEqual({ kind: 'fatal', error: 'bad_response' })
  })

  it('a network error retries after 600', async () => {
    const f = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    expect(await valueCar(VIN, 1, env, f)).toEqual({ kind: 'retry', afterSeconds: 600 })
  })

  it('sends the key, no Origin, and the expected body', async () => {
    const f = mock(reply(okBody()))
    await valueCar(VIN, 12345, env, f)
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.example.test/v1/partner/value')
    expect(init.method).toBe('POST')
    const headers = new Headers(init.headers)
    expect(headers.get('X-Partner-Key')).toBe(env.SPECSCAN_PARTNER_KEY)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.has('Origin')).toBe(false)
    expect(JSON.parse(init.body as string)).toEqual({ vin: VIN, mileage: 12345, plan: 'sell', condition: 'good' })
  })

  it('F5: trailing slashes on SPECSCAN_URL are stripped', async () => {
    const f = mock(reply(okBody()))
    await valueCar(VIN, 12345, { ...env, SPECSCAN_URL: 'https://api.example.test//' }, f)
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('https://api.example.test/v1/partner/value')
  })
})
