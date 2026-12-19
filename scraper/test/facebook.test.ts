import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, passesCriteria, type RawListing, type Settings } from '@sourcing/shared'
import { createIngestClient } from '../src/ingestClient'
import { createSeenStore } from '../src/seenStore'
import { createFacebookSource, searchUrl } from '../src/sources/facebook'
import { detectLoginState, parseDetail, parseResults } from '../src/sources/facebook/parse'
import { LoginStateError, type Page, type SourceContext } from '../src/sources'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/fb-${name}.html`, import.meta.url), 'utf8')
const RESULTS = fixture('results')
const DETAIL = fixture('detail')
const DETAIL_DEALER = fixture('detail-dealer')
const CHECKPOINT = fixture('checkpoint')
const LOGIN = fixture('login')
const BASE = 'https://www.facebook.com/marketplace/wilmington'
const item = (id: string) => `https://www.facebook.com/marketplace/item/${id}/`

const PORSCHE = '1029384756102938'
const AMG = '5566778899001122'
const CAYENNE = '3344556677889900'
const TACOMA = '7788990011223344'

describe('parseResults', () => {
  it('reads cards with sourceId, canonical url, price, title, location, mileage and photo', () => {
    const cards = parseResults(RESULTS, BASE)
    expect(cards.map((c) => c.sourceId)).toEqual([PORSCHE, AMG, CAYENNE, TACOMA])
    expect(cards[0]).toEqual({
      sourceId: PORSCHE,
      url: item(PORSCHE),
      title: '2019 Porsche 911 Carrera S Coupe 2D',
      priceText: '$89,500',
      locationText: 'Raleigh, NC',
      mileageText: '14K miles',
      photoUrl: 'https://scontent-atl3-1.xx.fbcdn.net/v/t45.5328-4/porsche1.jpg?stp=c0.43.261.261a',
    })
  })

  it('canonicalizes absolute links and keeps one card per item id', () => {
    const cards = parseResults(RESULTS, BASE)
    expect(cards.find((c) => c.sourceId === CAYENNE)?.url).toBe(item(CAYENNE))
    expect(cards.filter((c) => c.sourceId === PORSCHE)).toHaveLength(1)
    for (const c of cards) expect(c.url).not.toMatch(/[?&]/)
  })

  it('a page with no item links → no cards', () => {
    expect(parseResults(LOGIN, BASE)).toEqual([])
  })
})

describe('parseDetail', () => {
  it('private seller: description with VIN, mileage, location, photos', () => {
    const d = parseDetail(DETAIL, item(PORSCHE))
    expect(d.title).toBe('2019 Porsche 911 Carrera S Coupe 2D')
    expect(d.priceText).toBe('$89,500')
    expect(d.mileageText).toBe('Driven 14,000 miles')
    expect(d.locationText).toBe('Raleigh, NC')
    expect(d.description).toContain('VIN wp0ac2a92ks149876')
    expect(d.description).toContain('Clean title in hand.')
    expect(d.description).not.toContain('See less')
    expect(d.description).not.toContain('Seller information')
    expect(d.photoUrls).toEqual([
      'https://scontent-atl3-1.xx.fbcdn.net/v/t45.5328-4/porsche1-full.jpg',
      'https://scontent-atl3-1.xx.fbcdn.net/v/t45.5328-4/porsche2-full.jpg',
    ])
    // "dealer serviced" in the description does not make the seller a dealer
    expect(d.sellerType).toBe('private')
  })

  it('dealer seller → sellerType dealer', () => {
    const d = parseDetail(DETAIL_DEALER, item(CAYENNE))
    expect(d.sellerType).toBe('dealer')
    expect(d.mileageText).toBe('Driven 9,800 miles')
    expect(d.locationText).toBe('Myrtle Beach, SC')
  })

  it("the account's own listing (Mark as sold / Mark as pending) → dealer, so it is never bought", () => {
    const own = DETAIL.replace('Seller information', 'Mark as sold</span><span>Mark as pending</span><span>Seller information')
    expect(own).not.toBe(DETAIL)
    expect(parseDetail(own, item(PORSCHE)).sellerType).toBe('dealer')
  })

  it('no seller section → unknown', () => {
    expect(parseDetail('<html><body><h1>2020 McLaren 720S</h1><span>$210,000</span></body></html>', item('1')).sellerType).toBe('unknown')
  })
})

describe('detectLoginState', () => {
  it('checkpoint fixture → checkpoint', () => {
    expect(detectLoginState(CHECKPOINT, 'https://www.facebook.com/marketplace/')).toBe('checkpoint')
  })
  it('/checkpoint URL → checkpoint', () => {
    expect(detectLoginState(RESULTS, 'https://www.facebook.com/checkpoint/828281030927956/')).toBe('checkpoint')
  })
  it('login fixture → logged_out', () => {
    expect(detectLoginState(LOGIN, 'https://www.facebook.com/marketplace/')).toBe('logged_out')
  })
  it('/login URL → logged_out', () => {
    expect(detectLoginState('<html><body></body></html>', 'https://www.facebook.com/login/?next=%2Fmarketplace%2F')).toBe('logged_out')
  })
  it('an item page whose description says "confirm your identity" → ok', () => {
    const html = DETAIL.replace('Serious buyers only.', 'Serious buyers only; please confirm your identity with a license before a test drive.')
    expect(html).toContain('confirm your identity')
    expect(detectLoginState(html, item(PORSCHE))).toBe('ok')
  })
  it('a results page whose card text has a security-check phrase → ok (it has listing links)', () => {
    const html = RESULTS.replace('Raleigh, NC</span></div>\n        <div class="x1iorvi4"><span class="x1lliihq x6ikm8r" dir="auto">14K', 'Raleigh, NC</span></div><span>security check done</span>\n        <div class="x1iorvi4"><span class="x1lliihq x6ikm8r" dir="auto">14K')
    expect(html).toContain('security check done')
    expect(detectLoginState(html, `${BASE}/search?query=Porsche`)).toBe('ok')
  })
  it('an item URL that redirected to a checkpoint path, or shows the login form, is still caught', () => {
    expect(detectLoginState(CHECKPOINT, 'https://www.facebook.com/checkpoint/1501092823525282/?next=%2Fmarketplace%2Fitem%2F1%2F')).toBe('checkpoint')
    expect(detectLoginState(LOGIN, item(PORSCHE))).toBe('logged_out')
  })
  it('results and detail pages → ok', () => {
    expect(detectLoginState(RESULTS, `${BASE}/search?query=Porsche`)).toBe('ok')
    expect(detectLoginState(DETAIL, item(PORSCHE))).toBe('ok')
  })
})

describe('searchUrl', () => {
  it('builds one URL per make from the settings', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, minPrice: 70_000, minYear: 2017, maxMiles: 50_000 }
    expect(searchUrl(`${BASE}/`, 'Porsche', s)).toBe(
      `${BASE}/search?query=Porsche&minPrice=70000&minYear=2017&maxMileage=50000&radius=805&sortBy=creation_time_descend&exact=false`,
    )
    const terms = DEFAULT_SETTINGS.makes.map((m) => new URL(searchUrl(BASE, m, s)!).searchParams.get('query'))
    expect(terms).toEqual(['Porsche', 'Ferrari', 'Lamborghini', 'McLaren', 'AMG', 'BMW M', 'Audi RS'])
    expect(searchUrl(BASE, 'Toyota', s)).toBeNull()
    expect(searchUrl(BASE, 'Porsche', s, 160)).toContain('&radius=160&')
  })
})

// ---- collect / checkLoggedIn with a fake context ----

const HOME = '<html><body><div role="main"><h1>Marketplace</h1></div></body></html>'

/** A results page with n Porsche cards, ids 9000000000000001… */
function manyResults(n: number): { html: string; ids: string[] } {
  const ids = Array.from({ length: n }, (_, i) => String(9000000000000001 + i))
  const cards = ids
    .map((id) => `<a href="/marketplace/item/${id}/?ref=search"><span>$99,000</span><span>2020 Porsche 911 Carrera</span><span>Raleigh, NC</span><span>12K miles</span></a>`)
    .join('')
  return { html: `<html><body><div role="main">${cards}</div></body></html>`, ids }
}

type FakeOpts = {
  results?: string
  details?: Record<string, string>
  /** ids the Worker accepted before */
  seen?: string[]
  rejected?: string[]
  seenFn?: SourceContext['seen']
  settings?: Partial<Settings>
}

function fakeCtx(opts: FakeOpts = {}) {
  let html = ''
  let url = 'about:blank'
  const visits: string[] = []
  const pauses: [number, number][] = []
  const wheel = vi.fn(async () => {})
  const page = { content: async () => html, url: () => url, mouse: { wheel } } as unknown as Page
  const accepted = new Set(opts.seen ?? [])
  const rejected = new Set(opts.rejected ?? [])
  const cardCounts: number[] = []
  const ctx: SourceContext = {
    page,
    settings: { ...DEFAULT_SETTINGS, makes: ['Porsche'], ...opts.settings },
    reportCards: (n) => void cardCounts.push(n),
    seen: opts.seenFn ?? ((id) => (accepted.has(id) ? 'accepted' : rejected.has(id) ? 'rejected' : null)),
    async visit(u) {
      visits.push(u)
      url = u
      const id = u.match(/\/marketplace\/item\/(\d+)/)?.[1]
      if (id) {
        html = opts.details?.[id] ?? DETAIL
        if (html === CHECKPOINT) url = 'https://www.facebook.com/checkpoint/1501092823525282/' // Facebook redirects there
      }
      else if (u.includes('/search')) html = opts.results ?? RESULTS
      else html = HOME
    },
    pause: async (min, max) => {
      pauses.push([min, max])
    },
    log: () => {},
  }
  return { ctx, visits, pauses, wheel, cardCounts }
}

const source = createFacebookSource(() => BASE)

describe('facebookSource.collect', () => {
  it('seen card → card-level listing with no detail visit; unseen target → merged detail listing', async () => {
    const { ctx, visits } = fakeCtx({ seen: [AMG], settings: { makes: ['Porsche', 'Mercedes-AMG'] }, details: { [CAYENNE]: DETAIL_DEALER } })
    const out = await source.collect(ctx)

    const details = visits.filter((u) => u.includes('/item/'))
    expect(details).toEqual([item(PORSCHE), item(CAYENNE)]) // not the seen AMG, not the Tacoma
    expect(visits.filter((u) => u.includes('/search'))).toHaveLength(2)

    const amg = out.find((l) => l.sourceId === AMG)!
    expect(amg).toMatchObject({
      source: 'facebook', url: item(AMG), title: '2021 Mercedes-Benz AMG GT C Coupe', description: '',
      priceText: '$118,000', mileageText: '22K miles', locationText: 'Charlotte, NC', sellerType: 'unknown',
      photoUrls: ['https://scontent-atl3-1.xx.fbcdn.net/v/t45.5328-4/amggt.jpg'],
    })
    expect(Date.parse(amg.seenAt)).not.toBeNaN()

    const porsche = out.find((l) => l.sourceId === PORSCHE)!
    expect(porsche).toMatchObject({
      source: 'facebook', url: item(PORSCHE), mileageText: 'Driven 14,000 miles', locationText: 'Raleigh, NC', sellerType: 'private',
    })
    expect(porsche.description).toContain('wp0ac2a92ks149876')
    expect(porsche.photoUrls).toHaveLength(2)

    expect(out.find((l) => l.sourceId === CAYENNE)?.sellerType).toBe('dealer')
    expect(out.find((l) => l.sourceId === TACOMA)).toBeUndefined() // not a target make; unseen, so not emitted
    expect(out.filter((l) => l.sourceId === PORSCHE)).toHaveLength(1) // shows up in both searches, emitted once
  })

  it('a rejected id is ignored entirely: no detail visit, not emitted', async () => {
    const { ctx, visits } = fakeCtx({ rejected: [CAYENNE] })
    const out = await source.collect(ctx)
    expect(visits).not.toContain(item(CAYENNE))
    expect(out.find((l) => l.sourceId === CAYENNE)).toBeUndefined()
  })

  it('next run: a dealer listing the Worker skipped is not re-emitted; an accepted one is re-emitted card-level', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'scraper-fb-'))
    try {
      const store = createSeenStore(path.join(dir, 'seen.json'))
      // A stand-in Worker answering like POST /ingest: skipped when passesCriteria fails.
      const fetchFn = (async (_url: string, init?: RequestInit) => {
        const { listings } = JSON.parse(String(init?.body)) as { listings: RawListing[] }
        const results = listings.map((l) => {
          const c = passesCriteria(l, DEFAULT_SETTINGS)
          return c.ok ? { source: l.source, sourceId: l.sourceId, status: 'accepted' } : { source: l.source, sourceId: l.sourceId, status: 'skipped', reason: c.reason }
        })
        return new Response(JSON.stringify({ accepted: 0, skipped: [], results }), { status: 200 })
      }) as unknown as typeof fetch
      const ingest = createIngestClient({
        baseUrl: 'https://worker.test', key: 'k', queueFile: path.join(dir, 'queue.json'), log: () => {}, fetchFn,
        onAnswered: (entries) => store.record(entries),
      })
      const seenFn = (id: string) => store.get('facebook', id)
      const details = { [CAYENNE]: DETAIL_DEALER }

      const run1 = fakeCtx({ details, seenFn })
      const out1 = await source.collect(run1.ctx)
      expect(out1.find((l) => l.sourceId === CAYENNE)?.sellerType).toBe('dealer')
      await ingest.postListings(out1)
      expect([store.get('facebook', PORSCHE), store.get('facebook', CAYENNE)]).toEqual(['accepted', 'rejected'])

      const run2 = fakeCtx({ details, seenFn })
      const out2 = await source.collect(run2.ctx)
      expect(run2.visits.filter((u) => u.includes('/item/'))).toEqual([])
      expect(out2.map((l) => l.sourceId)).toEqual([PORSCHE])
      expect(out2[0]).toMatchObject({ description: '', sellerType: 'unknown', priceText: '$89,500', mileageText: '14K miles' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('scrolls each results page twice and pauses 4–12 s before every page load', async () => {
    const { ctx, visits, pauses, wheel } = fakeCtx({ settings: { makes: ['Porsche', 'Ferrari'] } })
    await source.collect(ctx)
    expect(wheel).toHaveBeenCalledTimes(4)
    expect(pauses.filter(([a, b]) => a === 2000 && b === 4000)).toHaveLength(4)
    expect(pauses.filter(([a, b]) => a === 4000 && b === 12000)).toHaveLength(visits.length)
  })

  it('checkLoggedIn then collect: a 4–12 s pause between the Marketplace home visit and the first search', async () => {
    const { ctx, visits } = fakeCtx()
    const events: string[] = []
    const visit = ctx.visit
    ctx.visit = async (u) => {
      events.push(`visit ${u}`)
      await visit(u)
    }
    ctx.pause = async (min, max) => void events.push(`pause ${min}-${max}`)
    expect(await source.checkLoggedIn!(ctx)).toBe('ok')
    await source.collect(ctx)
    expect(events[0]).toBe('visit https://www.facebook.com/marketplace/')
    const firstSearch = events.findIndex((e) => e.startsWith('visit') && e.includes('/search'))
    expect(firstSearch).toBe(2)
    expect(events[1]).toBe('pause 4000-12000')
    expect(visits[1]).toContain('/search')
  })

  it('opens at most 15 detail pages per run; the rest wait for the next run unemitted', async () => {
    const { html, ids } = manyResults(20)
    const { ctx, visits } = fakeCtx({ results: html })
    const out = await source.collect(ctx)
    const details = visits.filter((u) => u.includes('/item/'))
    expect(details).toEqual(ids.slice(0, 15).map(item))
    expect(out.map((l) => l.sourceId)).toEqual(ids.slice(0, 15))
  })

  it('seen cards do not count against the 15 detail pages', async () => {
    const { html, ids } = manyResults(20)
    const { ctx, visits } = fakeCtx({ results: html, seen: ids.slice(0, 5) })
    const out = await source.collect(ctx)
    expect(visits.filter((u) => u.includes('/item/'))).toEqual(ids.slice(5, 20).map(item))
    expect(out).toHaveLength(20)
  })

  it('a detail visit redirected to a checkpoint throws LoginStateError', async () => {
    const { ctx } = fakeCtx({ details: { [PORSCHE]: CHECKPOINT } })
    await expect(source.collect(ctx)).rejects.toEqual(new LoginStateError('checkpoint'))
  })

  it('a search page that comes back as the login page throws LoginStateError(logged_out)', async () => {
    const { ctx } = fakeCtx({ results: LOGIN })
    const err = await source.collect(ctx).catch((e) => e)
    expect(err).toBeInstanceOf(LoginStateError)
    expect(err.state).toBe('logged_out')
  })

  it('F1: reports the card count of every search to the runner', async () => {
    const { ctx, cardCounts } = fakeCtx({ settings: { makes: ['Porsche', 'Ferrari'] } })
    await source.collect(ctx)
    const perSearch = parseResults(RESULTS, `${BASE}/search`).length
    expect(cardCounts).toEqual([perSearch, perSearch])
    const empty = fakeCtx({ results: '<html><body><div role="main"></div></body></html>' })
    await source.collect(empty.ctx)
    expect(empty.cardCounts).toEqual([0])
  })

  it('search URLs come from the base and the settings', async () => {
    const { ctx, visits } = fakeCtx({ settings: { makes: ['BMW M'], minPrice: 65_000 } })
    await source.collect(ctx)
    expect(visits[0]).toBe(`${BASE}/search?query=BMW%20M&minPrice=65000&minYear=2015&maxMileage=60000&radius=805&sortBy=creation_time_descend&exact=false`)
  })
})

describe('facebookSource.checkLoggedIn', () => {
  it('visits Marketplace and reports the page state', async () => {
    const ok = fakeCtx()
    expect(await source.checkLoggedIn!(ok.ctx)).toBe('ok')
    expect(ok.visits).toEqual(['https://www.facebook.com/marketplace/'])

    const cp = fakeCtx()
    cp.ctx.visit = async () => {}
    ;(cp.ctx.page as unknown as { content: () => Promise<string> }).content = async () => CHECKPOINT
    expect(await source.checkLoggedIn!(cp.ctx)).toBe('checkpoint')
  })
})

describe('loadConfig: FB_MARKETPLACE_BASE', () => {
  it('defaults to Wilmington and trims a trailing slash', async () => {
    const { loadConfig, DEFAULT_FB_MARKETPLACE_BASE } = await import('../src/config')
    expect(loadConfig({}, 'linux', '/home/x').fbMarketplaceBase).toBe(DEFAULT_FB_MARKETPLACE_BASE)
    expect(DEFAULT_FB_MARKETPLACE_BASE).toBe('https://www.facebook.com/marketplace/wilmington')
    expect(loadConfig({ FB_MARKETPLACE_BASE: ' https://www.facebook.com/marketplace/108234/ ' }, 'linux', '/home/x').fbMarketplaceBase)
      .toBe('https://www.facebook.com/marketplace/108234')
  })
  it('FB_RADIUS_KM defaults to 805 and ignores bad values', async () => {
    const { loadConfig } = await import('../src/config')
    expect(loadConfig({}, 'linux', '/home/x').fbRadiusKm).toBe(805)
    expect(loadConfig({ FB_RADIUS_KM: '400' }, 'linux', '/home/x').fbRadiusKm).toBe(400)
    expect(loadConfig({ FB_RADIUS_KM: 'abc' }, 'linux', '/home/x').fbRadiusKm).toBe(805)
    expect(loadConfig({ FB_RADIUS_KM: '-5' }, 'linux', '/home/x').fbRadiusKm).toBe(805)
  })
})
