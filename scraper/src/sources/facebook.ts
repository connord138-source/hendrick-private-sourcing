/**
 * Facebook Marketplace source: navigation only. Page reading lives in ./facebook/parse.ts so real
 * saved pages (Task 14, --save-fixtures) can tune the parser without touching this file.
 *
 * Read-only: it loads search and listing pages and scrolls. It never clicks, messages, follows,
 * saves, signs in or submits a form.
 *
 * ASSUMPTIONS (unchecked until Task 14): the search path `<FB_MARKETPLACE_BASE>/search` and its query
 * parameter names minPrice, minYear, maxMileage, radius (km), sortBy=creation_time_descend, exact=false.
 */
import { passesCriteria, type RawListing, type Settings } from '@sourcing/shared'
import { DEFAULT_FB_RADIUS_KM, loadConfig } from '../config'
import { LoginStateError, type LoginState, type Source, type SourceContext } from './types'
import { detectLoginState, parseDetail, parseResults, type Card } from './facebook/parse'

const MARKETPLACE_HOME = 'https://www.facebook.com/marketplace/'
const MAX_DETAIL_PAGES = 15

/** Search term per make in the settings. A make not listed here is not searched. */
const SEARCH_TERMS: Record<string, string> = {
  Porsche: 'Porsche',
  Ferrari: 'Ferrari',
  Lamborghini: 'Lamborghini',
  McLaren: 'McLaren',
  'Mercedes-AMG': 'AMG',
  'BMW M': 'BMW M',
  'Audi RS': 'Audi RS',
}

/** The saved-search URL for one make, or null when the make has no search term. */
export function searchUrl(base: string, make: string, s: Settings, radiusKm: number = DEFAULT_FB_RADIUS_KM): string | null {
  const term = SEARCH_TERMS[make]
  if (!term) return null
  return (
    `${base.replace(/\/+$/, '')}/search?query=${encodeURIComponent(term)}` +
    `&minPrice=${s.minPrice}&minYear=${s.minYear}&maxMileage=${s.maxMiles}&radius=${radiusKm}&sortBy=creation_time_descend&exact=false`
  )
}

const cardListing = (c: Card, seenAt: string): RawListing => ({
  source: 'facebook',
  sourceId: c.sourceId,
  url: c.url,
  title: c.title,
  description: '',
  priceText: c.priceText,
  mileageText: c.mileageText,
  locationText: c.locationText,
  photoUrls: c.photoUrl ? [c.photoUrl] : [],
  seenAt,
  sellerType: 'unknown',
})

/** `marketplaceBase` is read at run time (after scraper/.env is loaded). */
export function createFacebookSource(marketplaceBase: () => string, radiusKm: () => number = () => DEFAULT_FB_RADIUS_KM): Source {
  async function currentState(ctx: SourceContext): Promise<LoginState> {
    return detectLoginState(await ctx.page.content(), ctx.page.url())
  }

  return {
    name: 'facebook',

    async checkLoggedIn(ctx) {
      await ctx.visit(MARKETPLACE_HOME)
      return currentState(ctx)
    },

    async collect(ctx) {
      /**
       * Load a page, pausing 4–12 s first (also before the first search: checkLoggedIn has usually just
       * loaded Marketplace); stop the run on a checkpoint or sign-in page.
       */
      const load = async (url: string) => {
        await ctx.pause(4000, 12000)
        await ctx.visit(url)
        const state = await currentState(ctx)
        if (state !== 'ok') throw new LoginStateError(state)
      }

      const base = marketplaceBase()
      const cards: Card[] = []
      const ids = new Set<string>()
      for (const make of ctx.settings.makes) {
        const url = searchUrl(base, make, ctx.settings, radiusKm())
        if (!url) {
          ctx.log(`no search term for make "${make}"; skipped`)
          continue
        }
        await load(url)
        for (let i = 0; i < 2; i++) {
          await ctx.page.mouse.wheel(0, 2500)
          await ctx.pause(2000, 4000)
        }
        const found = parseResults(await ctx.page.content(), ctx.page.url())
        ctx.log(`${make}: ${found.length} cards`)
        ctx.reportCards(found.length)
        for (const c of found) {
          if (ids.has(c.sourceId)) continue
          ids.add(c.sourceId)
          cards.push(c)
        }
      }

      const out: RawListing[] = []
      let details = 0
      let deferred = 0
      for (const card of cards) {
        const seenAt = new Date().toISOString()
        const listing = cardListing(card, seenAt)
        const seen = ctx.seen(card.sourceId)
        // Accepted before: send the card every run so price drops and relists reach the Worker.
        if (seen === 'accepted') {
          out.push(listing)
          continue
        }
        // Rejected before (dealer, branded title, …): its card alone would look acceptable, so never send it.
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
          locationText: d.locationText || listing.locationText,
          photoUrls: d.photoUrls.length > 0 ? d.photoUrls : listing.photoUrls,
          sellerType: d.sellerType,
          seenAt: new Date().toISOString(),
        })
      }
      ctx.log(`${cards.length} cards, ${details} detail pages${deferred ? `, ${deferred} left for the next run` : ''}`)
      return out
    },
  }
}

export const facebookSource = createFacebookSource(() => loadConfig().fbMarketplaceBase, () => loadConfig().fbRadiusKm)
