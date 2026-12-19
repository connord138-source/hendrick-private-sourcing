/**
 * Craigslist source: navigation only. Page reading lives in ./craigslist/parse.ts so real saved
 * pages (Task 14, --save-fixtures) can tune the parser without touching this file.
 *
 * Read-only: it loads search and posting pages. It never clicks, replies, flags or submits anything.
 *
 * ASSUMPTIONS (unchecked until Task 14): `/search/cto` (cars & trucks by owner) and its query
 * parameters query, min_price, min_auto_year, max_auto_miles, sort=date; `|` as the OR operator.
 */
import { passesCriteria, type RawListing, type Settings } from '@sourcing/shared'
import type { Source } from './types'
import { detectBlocked, parseDetail, parseResults, type Card } from './craigslist/parse'

const MAX_DETAIL_PAGES = 15

/** Craigslist region subdomain → city and state (both resolve in shared/data/places.json). */
export const REGIONS: Record<string, string> = {
  wilmington: 'Wilmington, NC',
  raleigh: 'Raleigh, NC',
  fayetteville: 'Fayetteville, NC',
  greensboro: 'Greensboro, NC',
  charlotte: 'Charlotte, NC',
  myrtlebeach: 'Myrtle Beach, SC',
  charleston: 'Charleston, SC',
  florencesc: 'Florence, SC',
  norfolk: 'Norfolk, VA',
  outerbanks: 'Kill Devil Hills, NC',
  eastnc: 'Greenville, NC',
  richmond: 'Richmond, VA',
}

/**
 * Search word per make in the settings. Single words only: real saved pages (Dec 2026) showed the
 * quoted phrases "bmw m" / "audi rs" inside the OR query returned no results in every region.
 * BMW and Audi bring in non-M / non-RS cars; the make filter drops those from the card titles.
 */
const SEARCH_TERMS: Record<string, string> = {
  Porsche: 'porsche',
  Ferrari: 'ferrari',
  Lamborghini: 'lamborghini',
  McLaren: 'mclaren',
  'Mercedes-AMG': 'amg',
  'BMW M': 'bmw',
  'Audi RS': 'audi',
}

/** `porsche|ferrari|amg|bmw` from the settings' makes, or null when no make has a term. */
export function searchQuery(s: Settings): string | null {
  const terms = [...new Set(s.makes.map((m) => SEARCH_TERMS[m]).filter(Boolean))]
  return terms.length ? terms.join('|') : null
}

/** One search URL per region: all makes in a single OR query. */
export function searchUrl(region: string, s: Settings): string | null {
  const q = searchQuery(s)
  if (!q) return null
  return (
    `https://${region}.craigslist.org/search/cto?query=${encodeURIComponent(q)}` +
    `&min_price=${s.minPrice}&min_auto_year=${s.minYear}&max_auto_miles=${s.maxMiles}&sort=date`
  )
}

const cardListing = (c: Card, region: string, seenAt: string): RawListing => ({
  source: 'craigslist',
  sourceId: c.sourceId,
  url: c.url,
  title: c.title,
  description: '',
  priceText: c.priceText,
  mileageText: c.mileageText,
  locationText: REGIONS[region],
  photoUrls: c.photoUrl ? [c.photoUrl] : [],
  seenAt,
  sellerType: 'private', // the cto category is by-owner only
})

/**
 * Craigslist's search page fills in its results with JavaScript after the page has loaded
 * (real saved pages showed "retrieving results"). Wait until a posting link appears or the
 * "no results" box is actually shown, up to 15 s, then read whatever is there.
 */
const RESULTS_READY = `(() => {
  const posting = [...document.querySelectorAll('a[href]')].some((a) => /\\/\\d+\\.html(?:[?#]|$)/.test(a.getAttribute('href') || ''))
  const none = document.querySelector('.cl-no-results-widget')
  return posting || (none !== null && none.offsetParent !== null)
})()`

export async function waitForResults(page: { waitForFunction?: (fn: string, arg?: unknown, opts?: { timeout?: number }) => Promise<unknown> }): Promise<void> {
  if (typeof page.waitForFunction !== 'function') return
  try {
    await page.waitForFunction(RESULTS_READY, undefined, { timeout: 15_000 })
  } catch {
    // timed out: read the page as it is
  }
}

export const craigslistSource: Source = {
  name: 'craigslist',

  async collect(ctx) {
    /** Load a page, pausing 3–8 s first (also before the first search); a blocked page ends the run. */
    const load = async (url: string) => {
      await ctx.pause(3000, 8000)
      await ctx.visit(url)
      if (detectBlocked(await ctx.page.content())) throw new Error('craigslist_blocked')
    }

    const cards: { card: Card; region: string }[] = []
    const ids = new Set<string>()
    for (const region of Object.keys(REGIONS)) {
      const url = searchUrl(region, ctx.settings)
      if (!url) {
        ctx.log('no search term for any configured make; skipped')
        return []
      }
      await load(url)
      await waitForResults(ctx.page as never)
      const found = parseResults(await ctx.page.content(), ctx.page.url())
      ctx.log(`${region}: ${found.length} cards`)
      ctx.reportCards(found.length)
      for (const c of found) {
        if (ids.has(c.sourceId)) continue
        ids.add(c.sourceId)
        cards.push({ card: c, region })
      }
    }

    const out: RawListing[] = []
    let details = 0
    let deferred = 0
    for (const { card, region } of cards) {
      const listing = cardListing(card, region, new Date().toISOString())
      const seen = ctx.seen(card.sourceId)
      // Accepted before: send the card every run so price drops and relists reach the Worker.
      if (seen === 'accepted') {
        out.push(listing)
        continue
      }
      if (seen === 'rejected') continue
      if (!passesCriteria(listing, ctx.settings).ok) continue
      // Over the cap: leave it unseen; it gets its detail visit on a later run.
      if (details >= MAX_DETAIL_PAGES) {
        deferred++
        continue
      }
      details++
      await load(card.url)
      const d = parseDetail(await ctx.page.content(), card.url)
      out.push({
        ...listing,
        title: d.title || listing.title,
        description: d.description,
        priceText: d.priceText || listing.priceText,
        mileageText: d.mileageText || listing.mileageText,
        photoUrls: d.photoUrls.length > 0 ? d.photoUrls : listing.photoUrls,
        sellerType: d.sellerType,
        seenAt: new Date().toISOString(),
      })
    }
    ctx.log(`${cards.length} cards, ${details} detail pages${deferred ? `, ${deferred} left for the next run` : ''}`)
    return out
  },
}
