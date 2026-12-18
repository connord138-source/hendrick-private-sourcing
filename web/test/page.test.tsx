import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { car, fakeAuth, renderApp } from './helpers'

describe('Deals tab', () => {
  it('shows asking, max buy and a link to the post', async () => {
    const fetch = renderApp({
      handler: ({ path }) => (path.startsWith('/api/cars?tab=deals') ? { body: { cars: [car()] } } : undefined),
    })
    const card = await screen.findByRole('article', { name: /2019 Porsche 911 GT3/ })
    expect(within(card).getByText('$142,000')).toBeInTheDocument()
    expect(within(card).getByText('$159,000')).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: /view on facebook/i })).toHaveAttribute(
      'href', 'https://www.facebook.com/marketplace/item/111',
    )
    expect(within(card).getByRole('link', { name: /specscan report/i })).toHaveAttribute('href', 'https://specscan.test/r/1')
    expect(fetch.calls[0].auth).toBe('Bearer token-abc')
  })
})

describe('unsafe links', () => {
  it('renders no link for a javascript: post URL or a data: SpecScan URL', async () => {
    const bad = car({
      posts: [{ ...car().posts[0], url: 'javascript:alert(1)' }],
      valuation: { ...car().valuation!, specscan_url: 'data:text/html,x' },
    })
    renderApp({ handler: ({ path }) => (path.startsWith('/api/cars?tab=deals') ? { body: { cars: [bad] } } : undefined) })
    const card = await screen.findByRole('article', { name: /2019 Porsche 911 GT3/ })
    expect(within(card).queryByRole('link', { name: /view on/i })).not.toBeInTheDocument()
    expect(within(card).queryByRole('link', { name: /specscan report/i })).not.toBeInTheDocument()
    expect(card.querySelector('a[href^="javascript:"], a[href^="data:"]')).toBeNull()
  })

  it('Get the VIN renders no link for a javascript: post URL', async () => {
    const bad = car({ id: 'car-9', vin: null, status: 'needs_vin', valuation: null, posts: [{ ...car().posts[0], url: 'javascript:alert(1)' }] })
    renderApp({ hash: '#/vin', handler: ({ path }) => (path.startsWith('/api/cars?tab=needs_vin') ? { body: { cars: [bad] } } : undefined) })
    const card = await screen.findByRole('article', { name: /2019 Porsche 911 GT3/ })
    expect(within(card).queryByRole('link', { name: /view on/i })).not.toBeInTheDocument()
  })
})

describe('car link from a push', () => {
  it('#/car/:id shows that car', async () => {
    renderApp({
      hash: '#/car/car-2',
      handler: ({ path }) =>
        path.startsWith('/api/cars?tab=all')
          ? { body: { cars: [car(), car({ id: 'car-2', make: 'Ferrari', model: '488', trim: 'Pista' })] } }
          : undefined,
    })
    expect(await screen.findByRole('article', { name: /Ferrari 488 Pista/ })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: /Porsche 911/ })).not.toBeInTheDocument()
  })
})

describe('Get the VIN tab', () => {
  const needsVin = car({ id: 'car-9', vin: null, mileage: null, status: 'needs_vin', valuation: null })

  it('submit sends the VIN and mileage', async () => {
    const fetch = renderApp({
      hash: '#/vin',
      handler: ({ method, path }) => {
        if (path.startsWith('/api/cars?tab=needs_vin')) return { body: { cars: [needsVin] } }
        if (method === 'PATCH') return { body: { car: { ...needsVin, vin: 'WP0AC2A97KS149876', mileage: 14000 } } }
      },
    })
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('VIN'), 'WP0AC2A97KS149876')
    await user.type(screen.getByLabelText('Mileage'), '14000')
    await user.click(screen.getByRole('button', { name: 'Submit VIN' }))
    await waitFor(() => expect(fetch.calls.some((c) => c.method === 'PATCH')).toBe(true))
    const patch = fetch.calls.find((c) => c.method === 'PATCH')!
    expect(patch.path).toBe('/api/cars/car-9/vin')
    expect(patch.body).toEqual({ vin: 'WP0AC2A97KS149876', mileage: 14000 })
  })

  it('says the VIN is not valid on invalid_vin', async () => {
    renderApp({
      hash: '#/vin',
      handler: ({ method, path }) => {
        if (path.startsWith('/api/cars?tab=needs_vin')) return { body: { cars: [needsVin] } }
        if (method === 'PATCH') return { status: 400, body: { error: 'invalid_vin' } }
      },
    })
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('VIN'), 'NOTAVIN')
    await user.type(screen.getByLabelText('Mileage'), '14000')
    await user.click(screen.getByRole('button', { name: 'Submit VIN' }))
    expect(await screen.findByText("That VIN isn't valid")).toBeInTheDocument()
  })
})

describe('Settings tab', () => {
  it('save sends the margins as fractions', async () => {
    const fetch = renderApp({
      hash: '#/settings',
      handler: ({ method, body }) => (method === 'PUT' ? { body } : undefined),
    })
    const user = userEvent.setup()
    const under = await screen.findByLabelText(/margin under/i)
    await user.clear(under)
    await user.type(under, '20')
    const mid = screen.getByLabelText(/margin between/i)
    await user.clear(mid)
    await user.type(mid, '12.5')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(fetch.calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = fetch.calls.find((c) => c.method === 'PUT')!
    expect(put.path).toBe('/api/settings')
    const sent = (put.body as { settings: { margins: Record<string, number>; makes: string[] } }).settings
    expect(sent.margins).toEqual({ under: 0.2, mid: 0.125, over: 0.1 })
    expect(sent.makes).toContain('Porsche')
  })

  it('F4: a blank margin or a non-numeric field is named on the page and nothing is sent', async () => {
    const fetch = renderApp({ hash: '#/settings', handler: ({ method, body }) => (method === 'PUT' ? { body } : undefined) })
    const user = userEvent.setup()
    const under = await screen.findByLabelText(/margin under/i)
    await user.clear(under)
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/lowest-price margin/i)

    await user.type(under, '20')
    const minPrice = screen.getByLabelText(/minimum asking price/i)
    await user.clear(minPrice)
    await user.type(minPrice, 'abc')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/minimum asking price/i))
    expect(fetch.calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('shows the field named by a 400', async () => {
    renderApp({
      hash: '#/settings',
      handler: ({ method }) => (method === 'PUT' ? { status: 400, body: { error: 'invalid_settings', field: 'minYear' } } : undefined),
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Save settings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/minimum model year/i)
  })
})

describe('Health tab', () => {
  it('Resume calls the resume endpoint for a paused source', async () => {
    const fetch = renderApp({
      hash: '#/health',
      handler: ({ method, path }) => {
        if (path === '/api/health' && method === 'GET') {
          return {
            body: {
              sources: [
                { source: 'facebook', last_ok_at: null, last_error: 'checkpoint', paused: true, alerted: true },
                { source: 'craigslist', last_ok_at: '2026-12-18T12:00:00Z', last_error: null, paused: false, alerted: false },
                { source: 'specscan', last_ok_at: null, last_error: null, paused: false, alerted: false },
              ],
              counts: { pending_value: 2, needs_vin: 3, error: 0 },
            },
          }
        }
        if (method === 'POST') {
          return { body: { health: { source: 'facebook', last_ok_at: null, last_error: null, paused: false, alerted: false } } }
        }
      },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Resume Facebook' }))
    await waitFor(() => expect(fetch.calls.some((c) => c.method === 'POST')).toBe(true))
    expect(fetch.calls.find((c) => c.method === 'POST')!.path).toBe('/api/health/facebook/resume')
  })
})

describe('signed out', () => {
  it('shows the sign-in form and calls no API', async () => {
    const fetch = renderApp({ auth: fakeAuth(null) })
    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(fetch.calls).toHaveLength(0)
  })
})
