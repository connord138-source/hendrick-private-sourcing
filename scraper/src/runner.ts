import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, type RawListing, type Settings } from '@sourcing/shared'
import type { Log } from './log'
import { mayRunNow, nextRunDelayMs } from './schedule'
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

/** What the runner remembers between runs, for when the Worker cannot be reached. */
export type RunState = { settings: Settings | null; paused: Partial<Record<SourceName, boolean>> }
export const createRunState = (): RunState => ({ settings: null, paused: {} })

export type RunDeps = {
  api: WorkerApi
  ingest: { postListings(listings: RawListing[]): Promise<void> }
  seen: Pick<SeenStore, 'has' | 'record'>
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

function context(source: Source, page: Page, settings: Settings, deps: RunDeps, onVisit?: () => Promise<void>): SourceContext {
  const log = (msg: string) => deps.log(`${source.name}: ${msg}`)
  return {
    page,
    settings,
    seen: (sourceId) => deps.seen.has(source.name, sourceId),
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
 */
export async function runSourceOnce(source: Source, deps: RunDeps): Promise<void> {
  const name = source.name
  const log = (msg: string) => deps.log(`${name}: ${msg}`)

  const health = await deps.api.getHealth()
  if (health) deps.state.paused[name] = health[name]?.paused ?? false
  else log('Worker unreachable for health; using the last-known state')
  if (deps.state.paused[name]) {
    log('paused on the page; skipping this run')
    return
  }

  try {
    const settings = await loadSettings(deps)
    const ctx = context(source, await deps.page(name), settings, deps)
    if (source.checkLoggedIn) {
      const state = await source.checkLoggedIn(ctx)
      if (state !== 'ok') throw new LoginStateError(state)
    }
    const listings = await withTimeout(source.collect(ctx), COLLECT_TIMEOUT_MS)
    log(`collected ${listings.length} listings`)
    await deps.ingest.postListings(listings)
    await deps.api.reportHealth(name, { ok: true })
  } catch (e) {
    if (e instanceof LoginStateError) {
      log(`needs you: ${e.state}; skipping this run`)
      deps.state.paused[name] = true // the Worker pauses it too; stay off it if the Worker is down
      await deps.api.reportHealth(name, { ok: false, error: e.state })
      return
    }
    const error = errorText(e)
    log(`run failed: ${error}`)
    await deps.api.reportHealth(name, { ok: false, error })
  }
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
  const ctx = context(source, page, await loadSettings(deps), { ...deps, seen: { has: () => false, record: () => {} } }, save)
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
    if (mayRunNow(source.name, now())) await runSourceOnce(source, deps)
    if (signal.aborted) return
    const delay = nextRunDelayMs(source.name, now(), deps.rand)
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
