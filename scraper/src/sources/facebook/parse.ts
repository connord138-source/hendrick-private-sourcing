/**
 * Facebook Marketplace page parsers: pure functions on saved HTML, no browser.
 *
 * PROVISIONAL. Nobody building this could load Facebook, so these rules and the test fixtures
 * (test/fixtures/fb-*.html) are modeled on Marketplace's known page structure, not on saved pages.
 * During home PC setup (Task 14) `npm start -- --save-fixtures` saves real pages; tune this file
 * against them. Navigation (../facebook.ts) does not need to change.
 *
 * Generated class names are never used. What the parsers rely on (all ASSUMPTIONS until checked):
 * - Results: every card is an <a> whose href contains /marketplace/item/<digits>; its text lines are
 *   price ("$89,500", a struck-out old price may follow), title, "City, ST", and "14K miles".
 *   The card's first <img> is its photo.
 * - Detail: title is the <h1>; price is the first "$…" line; "Listed … in City, ST" gives the location;
 *   "Driven 14,000 miles" gives the mileage; the description is the text after a "Seller's description"
 *   heading; photos are <img alt="Product photo of …">; the seller section starts at "Seller information"
 *   or "Seller details", and a dealer shows "Dealership" / "Dealer" / "Sold by … dealership".
 * - Login state: /checkpoint URL → checkpoint; security-check wording → checkpoint only off a listing
 *   page and only when the page has no listing links; /login URL or an email + pass form → logged_out.
 */
import { parse, type HTMLElement, type Node } from 'node-html-parser'
import type { LoginState } from '../types'

export type Card = {
  sourceId: string
  /** Canonical: https://www.facebook.com/marketplace/item/<id>/ with no tracking params. */
  url: string
  title: string
  priceText: string
  locationText: string
  mileageText: string
  photoUrl: string | null
}

export type DetailFields = {
  title: string
  priceText: string
  description: string
  mileageText: string
  locationText: string
  photoUrls: string[]
  sellerType: 'private' | 'dealer' | 'unknown'
}

const ITEM_RE = /\/marketplace\/item\/(\d+)/
const PRICE_RE = /^(?:US)?\$\s?\d|^free$/i
const MILEAGE_RE = /\d[\d,.]*\s*k?\s*(?:miles?|mi|km)\b/i
const LOCATION_RE = /^[A-Za-z][A-Za-z .'-]*,\s*[A-Z]{2}$/
const DRIVEN_RE = /^Driven\s+[\d,.]+\s*k?\s*(?:miles|km)\b/i
const LISTED_IN_RE = /^Listed\b.*\bin\s+(.+)$/i
const DESCRIPTION_HEADING_RE = /^(?:Seller's description|Seller’s description|Description)$/i
const SELLER_HEADING_RE = /^Seller (?:information|details)$/i
const DESCRIPTION_STOP_RE = /^(?:See less|See more|See translation|Location is approximate|Today's picks)$/i
const CHECKPOINT_PHRASES = ['confirm your identity', 'security check', 'we suspended your account', 'your account has been locked']
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template'])

export const canonicalItemUrl = (id: string) => `https://www.facebook.com/marketplace/item/${id}/`

/** Every non-empty text node under `root`, trimmed, in document order. */
function textLines(root: Node): string[] {
  const out: string[] = []
  const walk = (n: Node) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) {
        const t = c.text.replace(/\s+/g, ' ').trim()
        if (t) out.push(t)
      } else if (c.nodeType === 1 && !SKIP_TAGS.has((c as HTMLElement).tagName?.toLowerCase())) {
        walk(c)
      }
    }
  }
  walk(root)
  return out
}

const mainOf = (doc: HTMLElement) => doc.querySelector('[role="main"]') ?? doc.querySelector('body') ?? doc

/** Result cards, in page order, one per item id. */
export function parseResults(html: string, baseUrl: string): Card[] {
  const doc = parse(html)
  const cards: Card[] = []
  const ids = new Set<string>()
  for (const a of doc.querySelectorAll('a[href]')) {
    let href: string
    try {
      href = new URL(a.getAttribute('href') ?? '', baseUrl).pathname
    } catch {
      continue
    }
    const id = href.match(ITEM_RE)?.[1]
    if (!id || ids.has(id)) continue
    ids.add(id)

    const lines = textLines(a)
    const priceText = lines.find((l) => PRICE_RE.test(l)) ?? ''
    const mileageText = lines.find((l) => MILEAGE_RE.test(l) && !PRICE_RE.test(l)) ?? ''
    const locationText = lines.find((l) => LOCATION_RE.test(l)) ?? ''
    const title = lines.find((l) => !PRICE_RE.test(l) && l !== mileageText && l !== locationText) ?? ''
    const src = a.querySelector('img')?.getAttribute('src')
    cards.push({ sourceId: id, url: canonicalItemUrl(id), title, priceText, locationText, mileageText, photoUrl: src || null })
  }
  return cards
}

/** What a listing's own page adds to its card. Missing fields come back empty. */
export function parseDetail(html: string, _url: string): DetailFields {
  const doc = parse(html)
  const main = mainOf(doc)
  const lines = textLines(main)
  const headings = new Set(main.querySelectorAll('h1, h2, h3, h4').map((h) => h.text.replace(/\s+/g, ' ').trim()))

  const title = main.querySelector('h1')?.text.replace(/\s+/g, ' ').trim() || ''
  const priceText = lines.find((l) => PRICE_RE.test(l)) ?? ''
  const mileageText = lines.find((l) => DRIVEN_RE.test(l)) ?? ''
  const listedIn = lines.map((l) => l.match(LISTED_IN_RE)?.[1]).find(Boolean)
  const locationText = listedIn?.trim() ?? lines.find((l) => LOCATION_RE.test(l)) ?? ''

  const description: string[] = []
  const descStart = lines.findIndex((l) => DESCRIPTION_HEADING_RE.test(l))
  if (descStart >= 0) {
    for (const l of lines.slice(descStart + 1)) {
      if (DESCRIPTION_STOP_RE.test(l) || SELLER_HEADING_RE.test(l) || headings.has(l)) break
      description.push(l)
    }
  }

  const photoUrls = [
    ...new Set(
      main
        .querySelectorAll('img')
        .filter((img) => /^Product photo/i.test(img.getAttribute('alt') ?? ''))
        .map((img) => img.getAttribute('src') ?? '')
        .filter((src) => /^https?:\/\//.test(src)),
    ),
  ]

  return { title, priceText, description: description.join('\n'), mileageText, locationText, photoUrls, sellerType: sellerType(lines) }
}

/** dealer: a dealer marker line, or "dealer" anywhere in the seller section. private: a seller section without one. */
function sellerType(lines: string[]): DetailFields['sellerType'] {
  const sellerStart = lines.findIndex((l) => SELLER_HEADING_RE.test(l))
  const sellerLines = sellerStart >= 0 ? lines.slice(sellerStart + 1) : []
  // The account's own listings (Connor lists Hendrick cars) show "Mark as sold" / "Mark as pending":
  // never a private-party buy, so they are excluded like a dealer.
  if (lines.some((l) => /^mark as (?:sold|pending)$/i.test(l))) return 'dealer'
  const isDealer =
    lines.some((l) => /^(?:dealership|dealer)$/i.test(l) || /^sold by\b.*\bdealer(?:ship)?\b/i.test(l)) ||
    sellerLines.some((l) => /\bdealer(?:ship)?\b/i.test(l))
  if (isDealer) return 'dealer'
  return sellerStart >= 0 ? 'private' : 'unknown'
}

/** Is this page Marketplace, a security check, or the sign-in page? */
export function detectLoginState(html: string, url: string): LoginState {
  let path = ''
  try {
    path = new URL(url).pathname
  } catch {
    path = url
  }
  const doc = parse(html)
  if (path.includes('/checkpoint')) return 'checkpoint'
  // Security-check wording counts only off a listing page and only on a page with no listing links,
  // so a seller's description ("confirm your identity before test drives") never pauses Facebook.
  const onItemPage = ITEM_RE.test(path)
  const hasItemLinks = doc.querySelectorAll('a[href]').some((a) => ITEM_RE.test(a.getAttribute('href') ?? ''))
  if (!onItemPage && !hasItemLinks) {
    const text = textLines(doc).join(' ').toLowerCase()
    if (CHECKPOINT_PHRASES.some((p) => text.includes(p))) return 'checkpoint'
  }
  if (path.includes('/login') || (doc.querySelector('input[name="email"]') && doc.querySelector('input[name="pass"]'))) return 'logged_out'
  return 'ok'
}
