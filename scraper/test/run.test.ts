import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type RawListing, type Settings } from '@sourcing/shared'
import { blockedBackoffMs, nextRunDelayMs } from '../src/schedule'
import { COLLECT_TIMEOUT_MS, createRunState, runDelayMs, runSourceOnce, saveFixturesOnce, type RunDeps } from '../src/runner'
import { LoginStateError, type Page, type Source, type SourceContext } from '../src/sources'
import { createWorkerApi, type HealthReport, type WorkerApi } from '../src/workerApi'

const MIN = 60_000
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'scraper-run-'))
  dirs.push(d)
  return d
}

describe('nextRunDelayMs', () => {
  const at = (iso: string) => new Date(iso)
  const landsAt = (now: string, rand: () => number) => new Date(Date.parse(now) + nextRunDelayMs('facebook', at(now), rand)).toISOString()

  it('Facebook at 23:10 Eastern → 07:00–07:20 the next morning', () => {
    const now = '2026-12-19T04:10:00Z' // Dec 18, 23:10 EST
    expect(landsAt(now, () => 0)).toBe('2026-12-19T12:00:00.000Z')
    expect(landsAt(now, () => 0.999999)).toMatch(/^2026-12-19T12:19:59/)
  })

  it('Facebook at 10:00 Eastern → 30 to 60 minutes', () => {
    const now = at('2026-12-18T15:00:00Z')
    expect(nextRunDelayMs('facebook', now, () => 0)).toBe(30 * MIN)
    expect(nextRunDelayMs('facebook', now, () => 0.5)).toBe(45 * MIN)
    const top = nextRunDelayMs('facebook', now, () => 0.999999)
    expect(top).toBeGreaterThan(59 * MIN)
    expect(top).toBeLessThanOrEqual(60 * MIN)
  })

  it('Facebook at 06:59 Eastern on a July (EDT) date → about 1 min, to 07:00 + jitter', () => {
    const now = '2026-07-15T10:59:00Z' // 06:59 EDT
    expect(nextRunDelayMs('facebook', at(now), () => 0)).toBe(1 * MIN)
    expect(landsAt(now, () => 0.5)).toBe('2026-07-15T11:10:00.000Z')
  })

  it('Facebook at 23:00 exactly → next morning (the window is [07:00, 23:00))', () => {
    expect(landsAt('2026-07-16T03:00:00Z', () => 0)).toBe('2026-07-16T11:00:00.000Z')
  })

  it('Facebook run that would land after 23:00 waits for the next morning instead', () => {
    // 22:50 EST + 30–60 min would be after 23:00.
    expect(landsAt('2026-12-19T03:50:00Z', () => 0)).toBe('2026-12-19T12:00:00.000Z')
  })

  it('Facebook across the fall DST change: 23:10 EDT Oct 31 → 07:00 EST Nov 1', () => {
    expect(landsAt('2026-11-01T03:10:00Z', () => 0)).toBe('2026-11-01T12:00:00.000Z')
  })

  it('Craigslist every 20 min ± 2, any hour', () => {
    const night = at('2026-12-19T08:00:00Z') // 03:00 Eastern
    expect(nextRunDelayMs('craigslist', night, () => 0.5)).toBe(20 * MIN)
    expect(nextRunDelayMs('craigslist', night, () => 0)).toBe(18 * MIN)
    expect(nextRunDelayMs('craigslist', night, () => 0.999999)).toBeLessThanOrEqual(22 * MIN)
  })
})

describe('blockedBackoffMs (F7)', () => {
  it('2 h after one block, doubling per consecutive block, capped at 12 h', () => {
    expect([1, 2, 3, 4, 5, 10].map((n) => blockedBackoffMs(n) / (60 * MIN))).toEqual([2, 4, 8, 12, 12, 12])
  })
})

// ---- run loop ----

const listing = (sourceId: string): RawListing => ({
  source: 'facebook', sourceId, url: `https://facebook.com/marketplace/item/${sourceId}`, title: '2019 Porsche 911 GT3',
  description: '', priceText: '$150,000', mileageText: '14,000', locationText: 'Raleigh, NC', photoUrls: [],
  seenAt: '2026-12-18T15:00:00Z', sellerType: 'private',
})

function fakeApi(health: Awaited<ReturnType<WorkerApi['getHealth']>> = { facebook: { paused: false } }, settings: Settings | null = DEFAULT_SETTINGS) {
  const reports: { source: string; report: HealthReport }[] = []
  const api: WorkerApi = {
    getHealth: vi.fn(async () => health),
    getSettings: vi.fn(async () => settings),
    reportHealth: vi.fn(async (source, report) => {
      reports.push({ source, report })
    }),
  }
  return { api, reports }
}

function fakeSource(over: Partial<Source> = {}, listings: RawListing[] = [listing('1')]) {
  const collect = vi.fn(async (_ctx: SourceContext) => listings)
  return { name: 'facebook' as const, collect, ...over } satisfies Source
}

function fakePage(pages: Record<string, string> = {}) {
  let current = ''
  return {
    goto: vi.fn(async (url: string) => {
      current = url
      return null
    }),
    content: vi.fn(async () => pages[current] ?? `<html>${current}</html>`),
  } as unknown as Page & { goto: ReturnType<typeof vi.fn> }
}

function deps(api: WorkerApi, over: Partial<RunDeps> = {}) {
  const posted: RawListing[][] = []
  const d: RunDeps = {
    api,
    ingest: { postListings: vi.fn(async (l: RawListing[]) => void posted.push(l)) },
    seen: { get: () => null, record: vi.fn() },
    page: async () => fakePage(),
    state: createRunState(),
    log: () => {},
    sleep: async () => {},
    rand: () => 0,
    ...over,
  }
  return { d, posted }
}

describe('runSourceOnce', () => {
  it('collects, posts, and reports ok', async () => {
    const { api, reports } = fakeApi()
    const source = fakeSource()
    const { d, posted } = deps(api)
    await runSourceOnce(source, d)
    expect(source.collect).toHaveBeenCalledOnce()
    expect(posted).toEqual([[listing('1')]])
    expect(reports).toEqual([{ source: 'facebook', report: { ok: true } }])
  })

  it('a source paused on the page is skipped, and no health ok:true is sent', async () => {
    const { api, reports } = fakeApi({ facebook: { paused: true } })
    const source = fakeSource()
    const { d, posted } = deps(api)
    await runSourceOnce(source, d)
    expect(source.collect).not.toHaveBeenCalled()
    expect(posted).toEqual([])
    expect(reports).toEqual([])
  })

  it('checkpoint from checkLoggedIn → health POST with that error, no collect', async () => {
    const { api, reports } = fakeApi()
    const source = fakeSource({ checkLoggedIn: async () => 'checkpoint' })
    const { d, posted } = deps(api)
    await runSourceOnce(source, d)
    expect(source.collect).not.toHaveBeenCalled()
    expect(posted).toEqual([])
    expect(reports).toEqual([{ source: 'facebook', report: { ok: false, error: 'checkpoint' } }])
  })

  it('a checkpoint pauses the source locally too, so a Worker outage does not mean retrying Facebook', async () => {
    const { api } = fakeApi()
    const source = fakeSource({ checkLoggedIn: async () => 'logged_out' })
    const { d } = deps(api)
    await runSourceOnce(source, d)
    vi.mocked(api.getHealth).mockResolvedValue(null) // Worker unreachable
    await runSourceOnce(source, d)
    expect(source.collect).not.toHaveBeenCalled()
  })

  it('LoginStateError thrown partway through collect → health error with its state, local pause, nothing posted', async () => {
    const { api, reports } = fakeApi()
    const source = fakeSource({
      collect: vi.fn(async () => {
        throw new LoginStateError('checkpoint')
      }),
    })
    const { d, posted } = deps(api)
    await runSourceOnce(source, d)
    expect(reports).toEqual([{ source: 'facebook', report: { ok: false, error: 'checkpoint' } }])
    expect(posted).toEqual([])
    vi.mocked(api.getHealth).mockResolvedValue(null) // Worker unreachable: stay paused
    await runSourceOnce(source, d)
    expect(source.collect).toHaveBeenCalledOnce()
  })

  it('a collect that runs past 15 minutes → ok:false run_timeout, nothing posted', async () => {
    vi.useFakeTimers()
    try {
      const { api, reports } = fakeApi()
      const source = fakeSource({ collect: vi.fn(() => new Promise<RawListing[]>(() => {})) })
      const { d, posted } = deps(api)
      const run = runSourceOnce(source, d)
      await vi.advanceTimersByTimeAsync(COLLECT_TIMEOUT_MS - 1)
      expect(reports).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await run
      expect(COLLECT_TIMEOUT_MS).toBe(15 * MIN)
      expect(reports).toEqual([{ source: 'facebook', report: { ok: false, error: 'run_timeout' } }])
      expect(posted).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a thrown error in collect → ok:false with the message cut to 200 chars; the next run still works', async () => {
    const { api, reports } = fakeApi()
    const source = fakeSource()
    vi.mocked(source.collect).mockRejectedValueOnce(new Error('x'.repeat(300)))
    const { d, posted } = deps(api)
    await runSourceOnce(source, d)
    await runSourceOnce(source, d)
    expect(reports[0]).toEqual({ source: 'facebook', report: { ok: false, error: 'x'.repeat(200) } })
    expect(reports[1]).toEqual({ source: 'facebook', report: { ok: true } })
    expect(posted).toHaveLength(1)
  })

  it('Worker unreachable for health and settings → runs anyway with cached settings, then the defaults', async () => {
    const custom = { ...DEFAULT_SETTINGS, minPrice: 80_000 }
    const { api } = fakeApi({ facebook: { paused: false } }, custom)
    const seenSettings: Settings[] = []
    const source = fakeSource({ collect: vi.fn(async (ctx: SourceContext) => (seenSettings.push(ctx.settings), [])) })
    const { d } = deps(api)
    await runSourceOnce(source, d)
    vi.mocked(api.getHealth).mockResolvedValue(null)
    vi.mocked(api.getSettings).mockResolvedValue(null)
    await runSourceOnce(source, d)
    expect(seenSettings).toEqual([custom, custom])

    const fresh = deps(fakeApi(null, null).api).d
    await runSourceOnce(source, fresh)
    expect(seenSettings[2]).toEqual(DEFAULT_SETTINGS)
  })

  it('the context: seen asks the seen-store for this source; visit loads the page; pause waits within range', async () => {
    const { api } = fakeApi()
    const page = fakePage()
    const waits: number[] = []
    const get = vi.fn((source: string, id: string) => (source === 'facebook' && id === 'old' ? 'accepted' as const : source === 'facebook' && id === 'bad' ? 'rejected' as const : null))
    const source = fakeSource({
      collect: vi.fn(async (ctx: SourceContext) => {
        expect(ctx.page).toBe(page)
        expect([ctx.seen('old'), ctx.seen('bad'), ctx.seen('new')]).toEqual(['accepted', 'rejected', null])
        await ctx.visit('https://facebook.com/marketplace/x')
        await ctx.pause(3000, 8000)
        return []
      }),
    })
    const { d } = deps(api, { page: async () => page, seen: { get, record: vi.fn() }, sleep: async (ms) => void waits.push(ms), rand: () => 0.5 })
    await runSourceOnce(source, d)
    expect(page.goto).toHaveBeenCalledWith('https://facebook.com/marketplace/x', { waitUntil: 'load' })
    expect(waits).toEqual([5500])
  })
})

describe('zero results (F1)', () => {
  const reporting = (counts: number[], out: RawListing[] = []) =>
    fakeSource({
      collect: vi.fn(async (ctx: SourceContext) => {
        for (const n of counts) ctx.reportCards(n)
        return out
      }),
    })

  it('no listings and zero cards on every search → ok:false no_results', async () => {
    const { api, reports } = fakeApi()
    const { d } = deps(api)
    expect(await runSourceOnce(reporting([0, 0, 0]), d)).toBe('no_results')
    expect(reports).toEqual([{ source: 'facebook', report: { ok: false, error: 'no_results' } }])
  })

  it('cards on any search but no new listings → still ok', async () => {
    const { api, reports } = fakeApi()
    const { d } = deps(api)
    expect(await runSourceOnce(reporting([0, 3, 0]), d)).toBeNull()
    expect(reports).toEqual([{ source: 'facebook', report: { ok: true } }])
  })

  it('a source that reports no searches at all is not judged', async () => {
    const { api, reports } = fakeApi()
    const { d } = deps(api)
    await runSourceOnce(reporting([]), d)
    expect(reports).toEqual([{ source: 'facebook', report: { ok: true } }])
  })
})

describe('Craigslist block backoff (F7)', () => {
  const blocked = () =>
    fakeSource({ name: 'craigslist' as never, collect: vi.fn(async () => { throw new Error('craigslist_blocked') }) })

  it('counts consecutive blocks and resets after a good run; the next delay backs off only after a block', async () => {
    const { api } = fakeApi({ craigslist: { paused: false } } as never)
    const { d } = deps(api)
    const now = new Date('2026-12-18T15:00:00Z')
    const source = blocked()
    expect(await runSourceOnce(source, d)).toBe('craigslist_blocked')
    expect(runDelayMs('craigslist', 'craigslist_blocked', d.state, now, () => 0.5)).toBe(120 * MIN)
    await runSourceOnce(source, d)
    await runSourceOnce(source, d)
    expect(d.state.blocks.craigslist).toBe(3)
    expect(runDelayMs('craigslist', 'craigslist_blocked', d.state, now, () => 0.5)).toBe(480 * MIN)

    vi.mocked(source.collect).mockResolvedValueOnce([])
    expect(await runSourceOnce(source, d)).toBeNull()
    expect(d.state.blocks.craigslist).toBe(0)
    expect(runDelayMs('craigslist', null, d.state, now, () => 0.5)).toBe(20 * MIN)
  })

  it('another error does not back off', () => {
    const state = createRunState()
    state.blocks.craigslist = 2
    expect(runDelayMs('craigslist', 'timeout', state, new Date('2026-12-18T15:00:00Z'), () => 0.5)).toBe(20 * MIN)
  })
})

describe('saveFixturesOnce', () => {
  it('writes page HTML after every visit and posts nothing (no ingest, health or seen writes)', async () => {
    const dir = tempDir()
    const { api, reports } = fakeApi()
    const page = fakePage({ 'https://a.test/1': '<html>one</html>', 'https://a.test/2': '<html>two</html>' })
    const source = fakeSource({
      collect: vi.fn(async (ctx: SourceContext) => {
        expect(ctx.seen('anything')).toBeNull()
        await ctx.visit('https://a.test/1')
        await ctx.visit('https://a.test/2')
        return [listing('1')]
      }),
    })
    const { d, posted } = deps(api, { page: async () => page })
    await saveFixturesOnce(source, d, dir)
    expect(readdirSync(dir).sort()).toEqual(['facebook-1.html', 'facebook-2.html'])
    expect(readFileSync(path.join(dir, 'facebook-2.html'), 'utf8')).toBe('<html>two</html>')
    expect(posted).toEqual([])
    expect(reports).toEqual([])
    expect(d.seen.record).not.toHaveBeenCalled()
    expect(api.getHealth).not.toHaveBeenCalled()
  })
})

describe('workerApi.getHealth', () => {
  const answer = (body: unknown) =>
    createWorkerApi({
      baseUrl: 'https://worker.example.test', key: 'k', log: () => {},
      fetchFn: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch,
    })

  it.each([{ sources: [null] }, { sources: [42] }, { sources: 'x' }, null, []])('malformed answer %j → null, never a throw', async (body) => {
    await expect(answer(body).getHealth()).resolves.toBeNull()
  })

  it('a well-formed answer → paused per source', async () => {
    const health = await answer({ sources: [{ source: 'facebook', paused: true }, { source: 'specscan', paused: false }] }).getHealth()
    expect(health).toEqual({ facebook: { paused: true } })
  })

  it('malformed health after a paused answer → the runner keeps the last-known paused state', async () => {
    let body: unknown = { sources: [{ source: 'facebook', paused: true }] }
    const api = createWorkerApi({
      baseUrl: 'https://worker.example.test', key: 'k', log: () => {},
      fetchFn: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch,
    })
    const source = fakeSource()
    const { d } = deps(api)
    await runSourceOnce(source, d)
    body = { sources: [null] }
    await runSourceOnce(source, d)
    expect(source.collect).not.toHaveBeenCalled()
  })
})
