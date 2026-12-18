import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, type RawListing, type Settings } from '@sourcing/shared'
import type { Log } from './log'
import { blockedBackoffMs, mayRunNow, nextRunDelayMs } from './schedule'
import type { SeenStore } from './seenStore'
import { LoginStateError, type Page, type Source, type SourceContext, type SourceName } from './sources'
import type { WorkerApi } from './workerApi'

const MAX_ERROR = 200
/** One collect may take at most this long; then the run is reported as run_timeout. */
export const COLLECT_TIMEOUT_MS = 15 * 60_000

class RunTimeout extends Error {
  constructor() {
    super('run_timeout')
  }
}

/** `work`, or a RunTimeout after `ms`. The timer is always cleared. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RunTimeout()), ms)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** The error Craigslist's source throws when Craigslist blocks the PC. */
export const CRAIGSLIST_BLOCKED = 'craigslist_blocked'

/**
 * What the runner remembers between runs: the last good settings and paused flags (for when the
 * Worker cannot be reached), and each source's count of consecutive blocked runs.
 */
export type RunState = {
  settings: Settings | null
  paused: Partial<Record<SourceName, boolean>>
  blocks: Partial<Record<SourceName, number>>
}
export const createRunState = (): RunState => ({ settings: null, paused: {}, blocks: {} })

export type RunDeps = {
  api: WorkerApi
  ingest: { postListings(listings: RawListing[]): Promise<void> }
  seen: Pick<SeenStore, 'get' | 'record'>
  /** The source's own tab, opened on first use. */
  page: (source: SourceName) => Promise<Page>
  state: RunState
  log: Log
  sleep: (ms: number) => Promise<void>
  rand: () => number
}

/** Settings from the Worker; else the last good copy; else the defaults. */
async function loadSettings(deps: RunDeps): Promise<Settings> {
  const fresh = await deps.api.getSettings()
  if (fresh) deps.state.settings = fresh
  return deps.state.settings ?? DEFAULT_SETTINGS
}

function context(
  source: Source, page: Page, settings: Settings, deps: RunDeps, onVisit?: () => Promise<void>,
  reportCards: (n: number) => void = () => {},
): SourceContext {
  const log = (msg: string) => deps.log(`${source.name}: ${msg}`)
  return {
    page,
    settings,
    seen: (sourceId) => deps.seen.get(source.name, sourceId),
    reportCards,
    async visit(url) {
      await page.goto(url, { waitUntil: 'load' })
      await onVisit?.()
    },
    pause: (minMs, maxMs) => deps.sleep(Math.round(minMs + deps.rand() * (maxMs - minMs))),
    log,
  }
}

const errorText = (e: unknown) => ((e instanceof Error ? e.message : String(e)) || 'error').slice(0, MAX_ERROR)

/**
 * One run of one source: skip it if paused on the page; check the login; collect; post; report health.
 * Never throws for a source's failure. Never reports ok for a paused source (that would clear its error).
 * Returns the error reported, or null (ok, or skipped).
 */
export async function runSourceOnce(source: Source, deps: RunDeps): Promise<string | null> {
  const name = source.name
  const log = (msg: string) => deps.log(`${name}: ${msg}`)

  const health = await deps.api.getHealth()
  if (health) deps.state.paused[name] = health[name]?.paused ?? false
  else log('Worker unreachable for health; using the last-known state')
  if (deps.state.paused[name]) {
    log('paused on the page; skipping this run')
    return null
  }

  let searches = 0
  let cards = 0
  const reportCards = (n: number) => {
    searches++
    cards += n
  }
  try {
    const settings = await loadSettings(deps)
    const ctx = context(source, await deps.page(name), settings, deps, undefined, reportCards)
    if (source.checkLoggedIn) {
      const state = await source.checkLoggedIn(ctx)
      if (state !== 'ok') throw new LoginStateError(state)
    }
    const listings = await withTimeout(source.collect(ctx), COLLECT_TIMEOUT_MS)
    log(`collected ${listings.length} listings`)
    await deps.ingest.postListings(listings)
    if (listings.length === 0 && searches > 0 && cards === 0) {
      // Every search came back empty: a changed page or a broken reader, not a quiet market.
      log(`no result cards on any of ${searches} searches`)
      await deps.api.reportHealth(name, { ok: false, error: 'no_results' })
      return 'no_results'
    }
    deps.state.blocks[name] = 0
    await deps.api.reportHealth(name, { ok: true })
    return null
  } catch (e) {
    if (e instanceof LoginStateError) {
      log(`needs you: ${e.state}; skipping this run`)
      deps.state.paused[name] = true // the Worker pauses it too; stay off it if the Worker is down
      await deps.api.reportHealth(name, { ok: false, error: e.state })
      return e.state
    }
    const error = errorText(e)
    if (error === CRAIGSLIST_BLOCKED) deps.state.blocks[name] = (deps.state.blocks[name] ?? 0) + 1
    log(`run failed: ${error}`)
    await deps.api.reportHealth(name, { ok: false, error })
    return error
  }
}

/** Wait before the next run: backing off after a Craigslist block, else the source's normal schedule. */
export function runDelayMs(source: SourceName, lastError: string | null, state: RunState, now: Date, rand: () => number): number {
  if (lastError === CRAIGSLIST_BLOCKED) return blockedBackoffMs(state.blocks[source] ?? 1)
  return nextRunDelayMs(source, now, rand)
}

/**
 * --save-fixtures: one run that writes the HTML of every page it loads to dir/{source}-{n}.html.
 * Posts nothing: no ingest, no health, no seen-store writes.
 */
export async function saveFixturesOnce(source: Source, deps: RunDeps, dir: string): Promise<void> {
  const log = (msg: string) => deps.log(`${source.name}: ${msg}`)
  mkdirSync(dir, { recursive: true })
  const page = await deps.page(source.name)
  let n = 0
  const save = async () => {
    const file = path.join(dir, `${source.name}-${++n}.html`)
    writeFileSync(file, await page.content())
    log(`saved ${file}`)
  }
  const ctx = context(source, page, await loadSettings(deps), { ...deps, seen: { get: () => null, record: () => {} } }, save)
  try {
    if (source.checkLoggedIn) {
      const state = await source.checkLoggedIn(ctx)
      if (state !== 'ok') {
        log(`needs you: ${state}; nothing collected`)
        return
      }
    }
    const listings = await source.collect(ctx)
    log(`collected ${listings.length} listings (not posted)`)
  } catch (e) {
    log(`run failed: ${errorText(e)}`)
  }
}

/** Run a source forever on its schedule, until `signal` aborts. */
export async function runLoop(source: Source, deps: RunDeps, now: () => Date, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const error = mayRunNow(source.name, now()) ? await runSourceOnce(source, deps) : null
    if (signal.aborted) return
    const delay = runDelayMs(source.name, error, deps.state, now(), deps.rand)
    deps.log(`${source.name}: next run at ${new Date(now().getTime() + delay).toISOString()}`)
    await abortableSleep(delay, signal)
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
