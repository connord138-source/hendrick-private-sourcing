import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, findVin, passesCriteria, type Settings } from '@sourcing/shared'
import { craigslistSource, REGIONS, searchUrl, waitForResults } from '../src/sources/craigslist'
import { detectBlocked, parseDetail, parseResults } from '../src/sources/craigslist/parse'
import { sources, type Page, type SourceContext } from '../src/sources'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/cl-${name}.html`, import.meta.url), 'utf8')
const STATIC = fixture('results-static')
const GALLERY = fixture('results-gallery')
const DETAIL = fixture('detail')
const REBUILT = fixture('detail-rebuilt')
const BLOCKED = fixture('blocked')
const BASE = 'https://raleigh.craigslist.org/search/cto?query=porsche'
const post = (region: string, id: string) => `https://${region}.craigslist.org/cto/d/x/${id}.html`

describe('parseResults', () => {
  it('static results → cards with id, canonical url, title, price, location', () => {
    const cards = parseResults(STATIC, BASE)
    expect(cards.map((c) => c.sourceId)).toEqual(['7712345601', '7712345602', '7712345603', '7712345604', '7712345605'])
    expect(cards[0]).toEqual({
      sourceId: '7712345601',
      url: 'https://raleigh.craigslist.org/cto/d/raleigh-2019-porsche-911-carrera-s/7712345601.html',
      title: '2019 Porsche 911 Carrera S',
      priceText: '$89,500',
      locationText: 'Raleigh',
      mileageText: '',
      photoUrl: null,
    })
    for (const c of cards) expect(c.url).not.toMatch(/[?#]/)
  })

  it('relative links resolve against the page; a duplicate anchor without text does not replace the card with text', () => {
    const cards = parseResults(STATIC, BASE)
    const mc = cards.find((c) => c.sourceId === '7712345604')!
    expect(mc.url).toBe('https://raleigh.craigslist.org/cto/d/cary-2020-mclaren-720s/7712345604.html')
    expect(mc.title).toBe('2020 McLaren 720S')
    expect(cards.filter((c) => c.sourceId === '7712345604')).toHaveLength(1)
  })

  it('gallery results → cards with photo, price, mileage from the meta line', () => {
    const cards = parseResults(GALLERY, 'https://charlotte.craigslist.org/search/cto')
    expect(cards.map((c) => c.sourceId)).toEqual(['7799000011', '7799000012'])
    expect(cards[0]).toMatchObject({
      url: 'https://charlotte.craigslist.org/cto/d/charlotte-2020-ferrari-f8-tributo/7799000011.html',
      title: '2020 Ferrari F8 Tributo',
      priceText: '$349,000',
      mileageText: '8k mi',
      photoUrl: 'https://images.craigslist.org/00a0a_abc_300x300.jpg',
    })
    expect(cards[1].url).toBe('https://charlotte.craigslist.org/cto/d/monroe-2017-audi-rs7/7799000012.html')
  })

  it('a page with no posting links → no cards', () => {
    expect(parseResults(BLOCKED, BASE)).toEqual([])
  })
})

describe('parseDetail', () => {
  it('odometer, VIN and clean title from attributes; description without the QR line', () => {
    const d = parseDetail(DETAIL, post('raleigh', '7712345601'))
    expect(d.title).toBe('2019 Porsche 911 Carrera S')
    expect(d.priceText).toBe('$89,500')
    expect(d.mileageText).toBe('14000 miles')
    expect(d.description).toContain('One owner, garage kept.')
    expect(d.description).not.toContain('QR Code')
    expect(d.description).toContain('\nVIN: WP0AC2A92KS149876')
    expect(d.description).toContain('\nTitle: clean title')
    expect(d.photoUrls).toEqual([
      'https://images.craigslist.org/00a0a_abc_600x450.jpg',
      'https://images.craigslist.org/00b0b_def_600x450.jpg',
    ])
    expect(d.sellerType).toBe('private')
    expect(findVin(d.description)).toBe('WP0AC2A92KS149876')
  })

  it('"dealer" in the attributes → sellerType dealer', () => {
    const html = DETAIL.replace('</div>\n</div>\n<div id="thumbs">', '<div class="attr"><span class="labl">posted by:</span> <span class="valu">dealer</span></div></div>\n</div>\n<div id="thumbs">')
    expect(html).toContain('posted by:')
    expect(parseDetail(html, '').sellerType).toBe('dealer')
  })
})

describe('detectBlocked', () => {
  it('blocked interstitial or HTTP 403 → true; normal pages → false', () => {
    expect(detectBlocked(BLOCKED)).toBe(true)
    expect(detectBlocked('<html></html>', 403)).toBe(true)
    expect(detectBlocked(STATIC)).toBe(false)
    expect(detectBlocked(DETAIL, 200)).toBe(false)
  })
})

describe('regions and search URLs', () => {
  it('every region key has a city, state that resolves in places.json', () => {
    const places = JSON.parse(readFileSync(new URL('../../shared/data/places.json', import.meta.url), 'utf8')) as Record<string, unknown>
    expect(Object.keys(REGIONS)).toEqual([
      'wilmington', 'raleigh', 'fayetteville', 'greensboro', 'charlotte', 'myrtlebeach',
      'charleston', 'florencesc', 'norfolk', 'outerbanks', 'eastnc', 'richmond',
    ])
    for (const [region, text] of Object.entries(REGIONS)) {
      const [city, st] = text.split(', ')
      expect(places[`${city.toLowerCase()}|${st.toLowerCase()}`], region).toBeDefined()
    }
  })

  it('one OR query from the settings', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, minPrice: 70_000, minYear: 2017, maxMiles: 50_000 }
    const url = new URL(searchUrl('raleigh', s)!)
    expect(url.origin + url.pathname).toBe('https://raleigh.craigslist.org/search/cto')
    expect(url.searchParams.get('query')).toBe('porsche|ferrari|lamborghini|mclaren|amg|bmw|audi')
    expect([...url.searchParams].slice(1)).toEqual([
      ['min_price', '70000'], ['min_auto_year', '2017'], ['max_auto_miles', '50000'], ['sort', 'date'],
    ])
    expect(searchUrl('raleigh', { ...s, makes: ['Toyota'] })).toBeNull()
  })
})

// ---- collect with a fake context ----

type FakeOpts = {
  results?: string
  /** results per region, overriding `results` */
  byRegion?: Record<string, string>
  details?: Record<string, string>
  seen?: string[]
  rejected?: string[]
  settings?: Partial<Settings>
}

function fakeCtx(opts: FakeOpts = {}) {
  let html = ''
  let url = 'about:blank'
  const visits: string[] = []
  const pauses: [number, number][] = []
  const page = { content: async () => html, url: () => url } as unknown as Page
  const accepted = new Set(opts.seen ?? [])
  const rejected = new Set(opts.rejected ?? [])
  const cardCounts: number[] = []
  const ctx: SourceContext = {
    page,
    settings: { ...DEFAULT_SETTINGS, ...opts.settings },
    reportCards: (n) => void cardCounts.push(n),
    seen: (id) => (accepted.has(id) ? 'accepted' : rejected.has(id) ? 'rejected' : null),
    async visit(u) {
      visits.push(u)
      url = u
      const region = u.match(/^https:\/\/([a-z]+)\.craigslist\.org/)![1]
      const id = u.match(/\/(\d+)\.html$/)?.[1]
      if (id) html = opts.details?.[id] ?? DETAIL
      else html = opts.byRegion?.[region] ?? opts.results ?? '<html><body></body></html>'
    },
    pause: async (min, max) => void pauses.push([min, max]),
    log: () => {},
  }
  return { ctx, visits, pauses, cardCounts }
}

const searches = (visits: string[]) => visits.filter((u) => u.includes('/search/cto'))
const detailsOf = (visits: string[]) => visits.filter((u) => u.endsWith('.html'))

describe('waitForResults', () => {
  it('waits on the page for results before reading it, and tolerates a timeout', async () => {
    const calls: { opts?: { timeout?: number } }[] = []
    await waitForResults({ waitForFunction: async (_fn, _arg, opts) => void calls.push({ opts }) })
    expect(calls).toEqual([{ opts: { timeout: 15_000 } }])
    await expect(waitForResults({ waitForFunction: async () => { throw new Error('Timeout 15000ms exceeded') } })).resolves.toBeUndefined()
    await expect(waitForResults({})).resolves.toBeUndefined()
  })
})

describe('craigslistSource.collect', () => {
  it('is registered with the runner and has no login check', () => {
    expect(sources).toContain(craigslistSource)
    expect(craigslistSource.name).toBe('craigslist')
    expect(craigslistSource.checkLoggedIn).toBeUndefined()
  })

  it('one search per region, with the OR query and settings values', async () => {
    const { ctx, visits } = fakeCtx({ settings: { minPrice: 65_000 } })
    await craigslistSource.collect(ctx)
    expect(searches(visits)).toEqual(Object.keys(REGIONS).map((r) => searchUrl(r, ctx.settings)))
    expect(searches(visits)).toHaveLength(12)
    expect(searches(visits)[0]).toContain('min_price=65000')
  })

  it('pauses 3–8 s before every page load, the first search included', async () => {
    const { ctx, visits, pauses } = fakeCtx({ byRegion: { raleigh: STATIC } })
    const events: string[] = []
    const visit = ctx.visit
    ctx.visit = async (u) => (events.push('visit'), visit(u))
    const pause = ctx.pause
    ctx.pause = async (a, b) => (events.push('pause'), pause(a, b))
    await craigslistSource.collect(ctx)
    expect(visits.length).toBeGreaterThan(12)
    expect(pauses).toHaveLength(visits.length)
    expect(pauses.every(([a, b]) => a === 3000 && b === 8000)).toBe(true)
    expect(events[0]).toBe('pause')
    events.forEach((e, i) => e === 'visit' && expect(events[i - 1]).toBe('pause'))
  })

  it('unseen targets → merged detail listing; seen accepted → card-level without detail; non-target and cheap ones skipped', async () => {
    const { ctx, visits } = fakeCtx({ byRegion: { raleigh: STATIC }, seen: ['7712345602'] })
    const out = await craigslistSource.collect(ctx)
    // Porsche 911 and McLaren get detail visits; AMG is seen; Tacoma is not a target; Cayenne $71k passes the pre-filter too.
    expect(detailsOf(visits)).toEqual([
      'https://raleigh.craigslist.org/cto/d/raleigh-2019-porsche-911-carrera-s/7712345601.html',
      'https://raleigh.craigslist.org/cto/d/cary-2020-mclaren-720s/7712345604.html',
      'https://raleigh.craigslist.org/cto/d/raleigh-2022-porsche-cayenne/7712345605.html',
    ])
    expect(out.map((l) => l.sourceId)).toEqual(['7712345601', '7712345602', '7712345604', '7712345605'])

    const amg = out.find((l) => l.sourceId === '7712345602')!
    expect(amg).toMatchObject({
      source: 'craigslist', title: '2021 Mercedes AMG GT C', description: '', priceText: '$118,000',
      locationText: 'Raleigh, NC', sellerType: 'private',
    })
    expect(Date.parse(amg.seenAt)).not.toBeNaN()

    const porsche = out.find((l) => l.sourceId === '7712345601')!
    expect(porsche).toMatchObject({
      source: 'craigslist', mileageText: '14000 miles', locationText: 'Raleigh, NC', sellerType: 'private',
      url: 'https://raleigh.craigslist.org/cto/d/raleigh-2019-porsche-911-carrera-s/7712345601.html',
    })
    expect(findVin(porsche.description)).toBe('WP0AC2A92KS149876')
    expect(porsche.photoUrls).toHaveLength(2)
  })

  it('a rejected id is ignored entirely', async () => {
    const { ctx, visits } = fakeCtx({ byRegion: { raleigh: STATIC }, rejected: ['7712345601'] })
    const out = await craigslistSource.collect(ctx)
    expect(detailsOf(visits).some((u) => u.includes('7712345601'))).toBe(false)
    expect(out.find((l) => l.sourceId === '7712345601')).toBeUndefined()
  })

  it('region decides locationText; a listing found in two regions is emitted once', async () => {
    const { ctx } = fakeCtx({ byRegion: { charlotte: GALLERY, norfolk: GALLERY } })
    const out = await craigslistSource.collect(ctx)
    expect(out.filter((l) => l.sourceId === '7799000011')).toHaveLength(1)
    expect(out.find((l) => l.sourceId === '7799000011')?.locationText).toBe('Charlotte, NC')
  })

  it('opens at most 15 detail pages per run across regions, in region then result order', async () => {
    const mk = (start: number, n: number) =>
      `<html><body>${Array.from({ length: n }, (_, i) => `<li class="cl-static-search-result"><a href="/cto/d/x/${start + i}.html"><div class="title">2020 Porsche 911</div><div class="price">$99,000</div></a></li>`).join('')}</body></html>`
    const { ctx, visits } = fakeCtx({ byRegion: { wilmington: mk(8000000001, 10), raleigh: mk(8100000001, 10) } })
    const out = await craigslistSource.collect(ctx)
    const d = detailsOf(visits)
    expect(d).toHaveLength(15)
    expect(d.slice(0, 10).every((u) => u.startsWith('https://wilmington.'))).toBe(true)
    expect(d.slice(10).map((u) => u.match(/(\d+)\.html/)![1])).toEqual(['8100000001', '8100000002', '8100000003', '8100000004', '8100000005'])
    expect(out).toHaveLength(15)
  })

  it('seen accepted cards do not count against the detail cap', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => String(8000000001 + i))
    const html = `<html><body>${ids.map((id) => `<li class="cl-static-search-result"><a href="/cto/d/x/${id}.html"><div class="title">2020 Porsche 911</div><div class="price">$99,000</div></a></li>`).join('')}</body></html>`
    const { ctx, visits } = fakeCtx({ byRegion: { wilmington: html }, seen: ids.slice(0, 5) })
    const out = await craigslistSource.collect(ctx)
    expect(detailsOf(visits)).toHaveLength(15)
    expect(out).toHaveLength(20)
  })

  it('rebuilt title in the attributes → passesCriteria fails with title; VIN still found', async () => {
    const { ctx } = fakeCtx({ byRegion: { raleigh: STATIC }, details: { '7712345601': REBUILT } })
    const out = await craigslistSource.collect(ctx)
    const l = out.find((x) => x.sourceId === '7712345601')!
    expect(l.description).toContain('Title: rebuilt title')
    expect(l.mileageText).toBe('9800 miles')
    expect(passesCriteria(l, DEFAULT_SETTINGS)).toEqual({ ok: false, reason: 'title' })
  })

  it('clean title in the attributes stays clean', async () => {
    const { ctx } = fakeCtx({ byRegion: { raleigh: STATIC } })
    const out = await craigslistSource.collect(ctx)
    expect(passesCriteria(out.find((x) => x.sourceId === '7712345601')!, DEFAULT_SETTINGS)).toEqual({ ok: true })
  })

  it('a blocked search page throws craigslist_blocked', async () => {
    const { ctx } = fakeCtx({ results: BLOCKED })
    await expect(craigslistSource.collect(ctx)).rejects.toThrow('craigslist_blocked')
  })

  it('a blocked detail page throws craigslist_blocked', async () => {
    const { ctx } = fakeCtx({ byRegion: { raleigh: STATIC }, details: { '7712345601': BLOCKED } })
    await expect(craigslistSource.collect(ctx)).rejects.toThrow('craigslist_blocked')
  })

  it('F1: reports the card count of every region search to the runner', async () => {
    const { ctx, cardCounts } = fakeCtx({ byRegion: { raleigh: STATIC } })
    await craigslistSource.collect(ctx)
    const counts = Object.fromEntries(Object.keys(REGIONS).map((r, i) => [r, cardCounts[i]]))
    expect(cardCounts).toHaveLength(12)
    expect(counts.raleigh).toBe(parseResults(STATIC, BASE).length)
    expect(counts.raleigh).toBeGreaterThan(0)
    expect(Object.entries(counts).filter(([r]) => r !== 'raleigh').every(([, n]) => n === 0)).toBe(true)
  })

  it('no search term for any make → no visits', async () => {
    const { ctx, visits } = fakeCtx({ settings: { makes: ['Toyota'] } })
    expect(await craigslistSource.collect(ctx)).toEqual([])
    expect(visits).toEqual([])
  })
})
