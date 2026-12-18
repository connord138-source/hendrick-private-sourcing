import type { RawListing, Settings } from '@sourcing/shared'
import type { Page } from 'playwright'

export type { Page }
export type SourceName = 'facebook' | 'craigslist'
export type LoginState = 'ok' | 'checkpoint' | 'logged_out'

/** What the runner hands a source for one run. */
/** Thrown by a source that hits a security check or a login page partway through a run. */
export class LoginStateError extends Error {
  constructor(public state: 'checkpoint' | 'logged_out') {
    super(`facebook ${state}`)
    this.name = 'LoginStateError'
  }
}

export interface SourceContext {
  /** The source's own tab. */
  page: Page
  settings: Settings
  /** The Worker's earlier answer for this listing: accepted, rejected (skipped), or null if never answered. */
  seen: (sourceId: string) => 'accepted' | 'rejected' | null
  /** page.goto + wait for load. Always load pages through this: the runner hooks it to save fixtures. */
  visit: (url: string) => Promise<void>
  /**
   * Call once per search with the number of result cards it showed. A run with no listings whose
   * every search showed zero cards is reported as no_results (a broken reader or a blank page),
   * not as ok.
   */
  reportCards: (n: number) => void
  /** Random human-like wait between minMs and maxMs. */
  pause: (minMs: number, maxMs: number) => Promise<void>
  log: (msg: string) => void
}

export interface Source {
  name: SourceName
  collect(ctx: SourceContext): Promise<RawListing[]>
  /** Facebook only: is the profile signed in, or stuck on a security check? */
  checkLoggedIn?(ctx: SourceContext): Promise<LoginState>
}
