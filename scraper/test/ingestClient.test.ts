import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RawListing } from '@sourcing/shared'
import { createIngestClient } from '../src/ingestClient'
import { createSeenStore } from '../src/seenStore'

const URL_BASE = 'https://worker.example.test'
const KEY = 'ingest-secret'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'scraper-ingest-'))
  dirs.push(d)
  return d
}

const listing = (sourceId: string, source: RawListing['source'] = 'facebook'): RawListing => ({
  source, sourceId, url: `https://example.test/${sourceId}`, title: '2019 Porsche 911', description: '',
  priceText: '$150,000', mileageText: '14,000', locationText: 'Raleigh, NC', photoUrls: [],
  seenAt: '2026-12-18T15:00:00Z', sellerType: 'private',
})
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => listing(String(from + i)))

const ok = (body: unknown = { accepted: 1, skipped: [] }) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const status = (code: number) => new Response(JSON.stringify({ error: 'x' }), { status: code })

/** fetch that answers from `answer`, recording each request's listing ids. */
function fakeFetch(answer: (n: number) => Response | Error) {
  const calls: { url: string; key: string | null; ids: string[] }[] = []
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { listings: RawListing[] }
    calls.push({ url, key: new Headers(init?.headers).get('X-Ingest-Key'), ids: body.listings.map((l) => l.sourceId) })
    const a = answer(calls.length)
    if (a instanceof Error) throw a
    return a
  })
  return { fn: fn as unknown as typeof fetch, calls }
}

function client(fetchFn: typeof fetch, dir: string, onAnswered = vi.fn()) {
  const sleeps: number[] = []
  const c = createIngestClient({
    baseUrl: URL_BASE, key: KEY, queueFile: path.join(dir, 'queue.json'), fetchFn,
    sleep: async (ms) => void sleeps.push(ms), log: () => {}, onAnswered,
  })
  return { ...c, sleeps, onAnswered }
}
const queued = (dir: string) => (JSON.parse(readFileSync(path.join(dir, 'queue.json'), 'utf8')) as RawListing[]).map((l) => l.sourceId)

describe('postListings', () => {
  it('posts to /ingest with the ingest key and reports the answered batch', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => ok())
    const c = client(f.fn, dir)
    await c.postListings([listing('a')])
    expect(f.calls).toEqual([{ url: `${URL_BASE}/ingest`, key: KEY, ids: ['a'] }])
    expect(c.onAnswered).toHaveBeenCalledWith([{ source: 'facebook', sourceId: 'a', status: 'accepted' }])
  })

  it('posts in batches of 50', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => ok())
    const c = client(f.fn, dir)
    await c.postListings(many(120))
    expect(f.calls.map((x) => x.ids.length)).toEqual([50, 50, 20])
    expect(c.onAnswered).toHaveBeenCalledTimes(3)
  })

  it('5xx on every try → retried 3× with 2 s, 8 s, 30 s backoff, then queued; nothing marked seen', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => status(503))
    const c = client(f.fn, dir)
    await c.postListings([listing('a'), listing('b')])
    expect(f.calls).toHaveLength(4)
    expect(c.sleeps).toEqual([2000, 8000, 30000])
    expect(queued(dir)).toEqual(['a', 'b'])
    expect(c.onAnswered).not.toHaveBeenCalled()
  })

  it('network errors and 429 are retried like 5xx', async () => {
    const dir = tempDir()
    const f = fakeFetch((n) => (n === 1 ? new TypeError('fetch failed') : n === 2 ? status(429) : ok()))
    const c = client(f.fn, dir)
    await c.postListings([listing('a')])
    expect(f.calls).toHaveLength(3)
    expect(c.onAnswered).toHaveBeenCalledOnce()
    expect(existsSync(path.join(dir, 'queue.json')) ? queued(dir) : []).toEqual([])
  })

  it('a failed post is queued and sent first on the next success', async () => {
    const dir = tempDir()
    let down = true
    const f = fakeFetch(() => (down ? new TypeError('fetch failed') : ok()))
    const c = client(f.fn, dir)
    await c.postListings([listing('a')])
    expect(queued(dir)).toEqual(['a'])

    down = false
    f.calls.length = 0
    await c.postListings([listing('b')])
    expect(f.calls.map((x) => x.ids)).toEqual([['a'], ['b']])
    expect(queued(dir)).toEqual([])
    expect(c.onAnswered.mock.calls.map((x) => x[0].map((l: RawListing) => l.sourceId))).toEqual([['a'], ['b']])
  })

  it('the queue survives a restart (a new client on the same file flushes it), even with nothing new to post', async () => {
    const dir = tempDir()
    await client(fakeFetch(() => status(500)).fn, dir).postListings([listing('a')])
    const f = fakeFetch(() => ok())
    await client(f.fn, dir).postListings([])
    expect(f.calls.map((x) => x.ids)).toEqual([['a']])
    expect(queued(dir)).toEqual([])
  })

  it('while the queue cannot be flushed, new listings join the queue behind it', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => status(502))
    const c = client(f.fn, dir)
    await c.postListings([listing('a')])
    f.calls.length = 0
    await c.postListings([listing('b')])
    expect(f.calls.every((x) => x.ids.join() === 'a')).toBe(true) // only the queue head was tried
    expect(queued(dir)).toEqual(['a', 'b'])
  })

  it('400 → dropped, not queued, not retried, not marked seen', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => status(400))
    const c = client(f.fn, dir)
    await c.postListings([listing('a')])
    expect(f.calls).toHaveLength(1)
    expect(existsSync(path.join(dir, 'queue.json')) ? queued(dir) : []).toEqual([])
    expect(c.onAnswered).not.toHaveBeenCalled()
  })

  it('concurrent posts from two sources do not lose queued listings', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => status(503))
    const c = client(f.fn, dir)
    await Promise.all([c.postListings([listing('a')]), c.postListings([listing('b', 'craigslist')])])
    expect(queued(dir).sort()).toEqual(['a', 'b'])
  })

  it.each([401, 403])('%i (wrong ingest key) → queued at once, not retried, not dropped, not marked seen', async (code) => {
    const dir = tempDir()
    const logs: string[] = []
    const f = fakeFetch(() => status(code))
    const onAnswered = vi.fn()
    const c = createIngestClient({
      baseUrl: URL_BASE, key: KEY, queueFile: path.join(dir, 'queue.json'), fetchFn: f.fn,
      sleep: async () => {}, log: (m) => void logs.push(m), onAnswered,
    })
    await c.postListings([listing('a'), listing('b')])
    expect(f.calls).toHaveLength(1)
    expect(queued(dir)).toEqual(['a', 'b'])
    expect(onAnswered).not.toHaveBeenCalled()
    expect(logs.some((m) => m.includes('ERROR') && m.includes('INGEST_KEY'))).toBe(true)
  })

  it('a failed seen-store write is logged and never causes a re-post or a queue entry', async () => {
    const dir = tempDir()
    const f = fakeFetch(() => ok())
    const c = client(f.fn, dir, vi.fn(() => {
      throw new Error('disk full')
    }))
    await expect(c.postListings([listing('a')])).resolves.toBeUndefined()
    expect(f.calls).toHaveLength(1)
    expect(existsSync(path.join(dir, 'queue.json')) ? queued(dir) : []).toEqual([])
  })

  it('a corrupt queue file is set aside, not fatal', async () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'queue.json'), '{not json')
    const f = fakeFetch(() => ok())
    await client(f.fn, dir).postListings([listing('a')])
    expect(f.calls.map((x) => x.ids)).toEqual([['a']])
  })
})

describe('answers recorded per listing', () => {
  it("the Worker's results: accepted → accepted, skipped → rejected, skipped for 'error' → left out to retry", async () => {
    const dir = tempDir()
    const f = fakeFetch(() => ok({
      accepted: 1,
      skipped: [{ reason: 'dealer', count: 1 }, { reason: 'error', count: 1 }],
      results: [
        { source: 'facebook', sourceId: 'a', status: 'accepted' },
        { source: 'facebook', sourceId: 'b', status: 'skipped', reason: 'dealer' },
        { source: 'facebook', sourceId: 'c', status: 'skipped', reason: 'error' },
      ],
    }))
    const c = client(f.fn, dir)
    await c.postListings([listing('a'), listing('b'), listing('c')])
    expect(c.onAnswered).toHaveBeenCalledWith([
      { source: 'facebook', sourceId: 'a', status: 'accepted' },
      { source: 'facebook', sourceId: 'b', status: 'rejected' },
    ])
  })

  it('no results in the answer (older Worker) → every listing accepted', async () => {
    const c = client(fakeFetch(() => ok({ accepted: 2, skipped: [] })).fn, tempDir())
    await c.postListings([listing('a'), listing('b', 'craigslist')])
    expect(c.onAnswered).toHaveBeenCalledWith([
      { source: 'facebook', sourceId: 'a', status: 'accepted' },
      { source: 'craigslist', sourceId: 'b', status: 'accepted' },
    ])
  })
})

describe('seen-store', () => {
  const NOW = new Date('2026-12-18T15:00:00Z')
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
  const entry = (sourceId: string, status: 'accepted' | 'rejected' = 'accepted', source: RawListing['source'] = 'facebook') =>
    ({ source, sourceId, status })

  it('records answers per source and returns them from get()', () => {
    const file = path.join(tempDir(), 'seen.json')
    const s = createSeenStore(file, () => NOW)
    s.record([entry('a'), entry('d', 'rejected'), entry('b', 'accepted', 'craigslist')])
    expect([s.get('facebook', 'a'), s.get('facebook', 'd'), s.get('craigslist', 'a'), s.get('craigslist', 'b')])
      .toEqual(['accepted', 'rejected', null, 'accepted'])
    const reopened = createSeenStore(file, () => NOW)
    expect([reopened.get('facebook', 'a'), reopened.get('facebook', 'd')]).toEqual(['accepted', 'rejected'])
    const at = NOW.toISOString()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      facebook: { a: { at, status: 'accepted' }, d: { at, status: 'rejected' } },
      craigslist: { b: { at, status: 'accepted' } },
    })
  })

  it('a later answer replaces an earlier rejection', () => {
    const s = createSeenStore(path.join(tempDir(), 'seen.json'), () => NOW)
    s.record([entry('a', 'rejected')])
    s.record([entry('a')])
    expect(s.get('facebook', 'a')).toBe('accepted')
  })

  it('F2: accepted is never downgraded to rejected; the entry is refreshed instead', () => {
    const file = path.join(tempDir(), 'seen.json')
    let now = new Date(NOW.getTime() - 86_400_000)
    const s = createSeenStore(file, () => now)
    s.record([entry('a')])
    now = NOW
    s.record([entry('a', 'rejected')])
    expect(s.get('facebook', 'a')).toBe('accepted')
    expect(JSON.parse(readFileSync(file, 'utf8')).facebook.a).toEqual({ at: NOW.toISOString(), status: 'accepted' })
  })

  it('old entries that are a bare date read as accepted; junk entries are dropped', () => {
    const file = path.join(tempDir(), 'seen.json')
    writeFileSync(file, JSON.stringify({ facebook: { old: daysAgo(1), junk: 42, bad: { at: daysAgo(1), status: 'maybe' } } }))
    const s = createSeenStore(file, () => NOW)
    expect([s.get('facebook', 'old'), s.get('facebook', 'junk'), s.get('facebook', 'bad')]).toEqual(['accepted', null, null])
  })

  it('entries older than 90 days are pruned on load', () => {
    const file = path.join(tempDir(), 'seen.json')
    writeFileSync(file, JSON.stringify({
      facebook: { old: daysAgo(91), recent: daysAgo(89), rej: { at: daysAgo(95), status: 'rejected' } },
      craigslist: { gone: daysAgo(120) },
    }))
    const s = createSeenStore(file, () => NOW)
    expect([s.get('facebook', 'old'), s.get('facebook', 'recent'), s.get('facebook', 'rej'), s.get('craigslist', 'gone')])
      .toEqual([null, 'accepted', null, null])
  })

  it('a missing file is an empty store', () => {
    const s = createSeenStore(path.join(tempDir(), 'none', 'seen.json'), () => NOW)
    expect(s.get('facebook', 'a')).toBeNull()
    s.record([entry('a')])
    expect(s.get('facebook', 'a')).toBe('accepted')
  })
})
