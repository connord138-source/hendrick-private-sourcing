import { chromium, type BrowserContext, type Page } from 'playwright'
import type { Log } from './log'
import type { SourceName } from './sources'

const LOGIN_URL = 'https://www.facebook.com/login'
const LOGIN_POLL_MS = 3_000
const LOGIN_WAIT_MS = 10 * 60_000

export interface Browser {
  /** The source's own tab, opened on first use (and again if it or the window was closed). */
  pageFor(source: SourceName): Promise<Page>
  close(): Promise<void>
}

/** One shared Chromium window on the persistent profile: real window, not headless. */
export function openBrowser(profileDir: string, log: Log): Browser {
  let context: Promise<BrowserContext> | null = null
  let closing = false
  const pages = new Map<SourceName, Page>()

  const getContext = () => {
    context ??= chromium.launchPersistentContext(profileDir, { headless: false, viewport: null }).then((ctx) => {
      ctx.on('close', () => {
        if (!closing) log('browser: window closed; it will reopen on the next run')
        context = null
        pages.clear()
      })
      return ctx
    })
    context.catch(() => {
      context = null
    })
    return context
  }

  return {
    async pageFor(source) {
      const ctx = await getContext()
      const existing = pages.get(source)
      if (existing && !existing.isClosed()) return existing
      // The persistent context opens with one blank tab; use it for the first source.
      const blank = pages.size === 0 ? ctx.pages().find((p) => p.url() === 'about:blank') : undefined
      const page = blank ?? (await ctx.newPage())
      pages.set(source, page)
      return page
    },
    async close() {
      closing = true
      const ctx = context
      context = null
      if (ctx) await (await ctx).close().catch(() => {})
    },
  }
}

/** --login: open Facebook's sign-in page and wait (up to 10 min) for Connor to sign in. */
export async function waitForFacebookLogin(browser: Browser, log: Log): Promise<boolean> {
  const page = await browser.pageFor('facebook')
  await page.goto(LOGIN_URL, { waitUntil: 'load' })
  log('Sign in to Facebook in the browser window. Waiting up to 10 minutes...')
  const deadline = Date.now() + LOGIN_WAIT_MS
  while (Date.now() < deadline) {
    const cookies = await page.context().cookies('https://www.facebook.com')
    if (cookies.some((c) => c.name === 'c_user' && c.value !== '')) return true
    await new Promise((r) => setTimeout(r, LOGIN_POLL_MS))
  }
  return false
}
