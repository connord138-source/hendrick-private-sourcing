import { fileURLToPath } from 'node:url'
import { config as loadDotenv } from 'dotenv'
import { openBrowser, waitForFacebookLogin } from './browser'
import { loadConfig } from './config'
import { createIngestClient } from './ingestClient'
import { createLogger } from './log'
import { createRunState, runLoop, runSourceOnce, saveFixturesOnce, type RunDeps } from './runner'
import { createSeenStore } from './seenStore'
import { sources } from './sources'
import { createWorkerApi } from './workerApi'

/**
 * The scraper on Connor's PC.
 *   (no flag)        run every source on its schedule, forever
 *   --once           run every source once (with posting) and exit
 *   --login          open Facebook's sign-in page in the profile, wait for sign-in, exit
 *   --save-fixtures  run every source once, saving each loaded page's HTML to test/fixtures/live/; post nothing
 */
loadDotenv({ path: fileURLToPath(new URL('../.env', import.meta.url)) })

const FIXTURES_DIR = fileURLToPath(new URL('../test/fixtures/live/', import.meta.url))
const args = new Set(process.argv.slice(2))
const known = ['--once', '--login', '--save-fixtures']
const unknown = [...args].filter((a) => !known.includes(a))
if (unknown.length > 0 || args.size > 1) {
  console.error(`usage: npm start [-- ${known.join(' | ')}]`)
  process.exit(2)
}

const cfg = loadConfig()
const log = createLogger(cfg.logDir)
const browser = openBrowser(cfg.profileDir, log)
const stop = new AbortController()

async function shutdown(code: number): Promise<never> {
  stop.abort()
  await browser.close()
  process.exit(code)
}
process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

async function main(): Promise<void> {
  if (args.has('--login')) {
    const ok = await waitForFacebookLogin(browser, log)
    console.log(ok ? 'Logged in. You can close this window.' : 'No Facebook sign-in after 10 minutes. Run --login again.')
    return shutdown(ok ? 0 : 1)
  }

  const fixtures = args.has('--save-fixtures')
  if (!fixtures && (!cfg.ingestUrl || !cfg.ingestKey)) {
    log('INGEST_URL and INGEST_KEY must be set in scraper/.env')
    return shutdown(1)
  }
  if (sources.length === 0) log('no sources registered')

  const seen = createSeenStore(cfg.seenFile, undefined, log)
  const deps: RunDeps = {
    api: createWorkerApi({ baseUrl: cfg.ingestUrl, key: cfg.ingestKey, log }),
    ingest: createIngestClient({
      baseUrl: cfg.ingestUrl, key: cfg.ingestKey, queueFile: cfg.queueFile, log,
      onAnswered: (listings) => seen.record(listings),
    }),
    seen,
    page: (source) => browser.pageFor(source),
    state: createRunState(),
    log,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    rand: Math.random,
  }

  if (fixtures) {
    for (const source of sources) await saveFixturesOnce(source, deps, FIXTURES_DIR)
    return shutdown(0)
  }
  if (args.has('--once')) {
    for (const source of sources) await runSourceOnce(source, deps)
    return shutdown(0)
  }
  log(`scraper started: ${sources.map((s) => s.name).join(', ') || 'no sources'}; data in ${cfg.dataDir}`)
  await Promise.all(sources.map((source) => runLoop(source, deps, () => new Date(), stop.signal)))
}

main().catch(async (e) => {
  log(`fatal: ${e instanceof Error ? e.stack ?? e.message : e}`)
  await shutdown(1)
})
