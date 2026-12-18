/**
 * Craigslist page parsers: pure functions on saved HTML, no browser.
 *
 * PROVISIONAL. Nobody building this could load Craigslist, so these rules and the fixtures
 * (test/fixtures/cl-*.html) are modeled on Craigslist's known page structure, not on saved pages.
 * During home PC setup (Task 14) `npm start -- --save-fixtures` saves real pages; tune this file
 * against them. Navigation (../craigslist.ts) does not need to change.
 *
 * ASSUMPTIONS (unchecked until Task 14):
 * - Results, static (no JavaScript): `li.cl-static-search-result` holding an <a href> plus `.title`,
 *   `.price`, `.location`. Results, JS gallery: `.cl-search-result` / `.gallery-card` holding a link,
 *   a title, a price (`.priceinfo`) and `.meta`/`.location`. Either way a posting link is any <a> whose
 *   href is `https://<region>.craigslist.org/.../<id>.html` or a relative `/.../d/.../<id>.html`.
 * - Detail: title `#titletextonly` or <h1>; price `.price`; body `#postingbody` (with a leading
 *   "QR Code Link to This Post" line); attributes are `.attrgroup span` / `.attr` rows read as
 *   "label: value" (odometer, VIN, title status); photos `#thumbs a[href]`, `.gallery img[src]`,
 *   `meta[property="og:image"]`.
 * - Blocked: an interstitial saying "This IP has been automatically blocked", or HTTP 403.
 */
import { parse, type HTMLElement } from 'node-html-parser'

export type Card = {
  sourceId: string
  /** Canonical absolute posting URL, no query or hash. */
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
  photoUrls: string[]
  sellerType: 'private' | 'dealer'
}

const POSTING_RE = /^(?:https?:\/\/[a-z0-9.-]+\.craigslist\.org)?\/(?:[^?#]*\/)?(\d+)\.html$/i
const BLOCK_PHRASES = ['this ip has been automatically blocked', 'your ip has been blocked', 'has been blocked by craigslist']
const MILEAGE_IN_TEXT_RE = /\d[\d,.]*\s*k?\s*(?:miles?|mi|km)\b/i
const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim()

/** Id and canonical URL of a posting link, or null if the href is not a posting. */
function postingOf(href: string, baseUrl: string): { id: string; url: string } | null {
  let u: URL
  try {
    u = new URL(href, baseUrl)
  } catch {
    return null
  }
  if (!/(^|\.)craigslist\.org$/i.test(u.hostname)) return null
  const id = u.pathname.match(POSTING_RE)?.[1] ?? u.pathname.match(/\/(\d+)\.html$/)?.[1]
  if (!id) return null
  return { id, url: `${u.origin}${u.pathname}` }
}

/** Result cards in page order, one per posting id (the anchor that carries text wins). */
export function parseResults(html: string, baseUrl: string): Card[] {
  const doc = parse(html)
  const byId = new Map<string, Card>()
  const order: string[] = []
  for (const a of doc.querySelectorAll('a[href]')) {
    const p = postingOf(a.getAttribute('href') ?? '', baseUrl)
    if (!p) continue
    // The card is the nearest result container; a bare link is its own card.
    let card: HTMLElement = a
    for (let n: HTMLElement | null = a.parentNode as HTMLElement | null; n; n = n.parentNode as HTMLElement | null) {
      const cls = n.getAttribute?.('class') ?? ''
      if (/\b(?:cl-static-search-result|cl-search-result|gallery-card)\b/.test(cls) || n.tagName?.toLowerCase() === 'li') {
        card = n
        break
      }
    }
    const title =
      clean(card.querySelector('.title, .posting-title, .label')?.text) ||
      clean(a.querySelector('.title, .label')?.text) ||
      clean(a.text)
    const priceText = clean(card.querySelector('.price, .priceinfo')?.text)
    const meta = clean(card.querySelector('.location, .meta')?.text)
    const mileageText = meta.match(MILEAGE_IN_TEXT_RE)?.[0] ?? ''
    const locationText = mileageText ? '' : meta
    const src = card.querySelector('img')?.getAttribute('src')
    const next: Card = { sourceId: p.id, url: p.url, title, priceText, locationText, mileageText, photoUrl: src || null }
    const prev = byId.get(p.id)
    if (!prev) {
      byId.set(p.id, next)
      order.push(p.id)
    } else if (!prev.title && next.title) {
      byId.set(p.id, { ...next, photoUrl: next.photoUrl ?? prev.photoUrl })
    }
  }
  return order.map((id) => byId.get(id)!)
}

/** "label: value" pairs from the attribute rows. */
function attributes(doc: HTMLElement): Map<string, string> {
  const out = new Map<string, string>()
  for (const el of doc.querySelectorAll('.attrgroup span, .attrgroup .attr, p.attrgroup > span, div.attr')) {
    const label = clean(el.querySelector('.labl')?.text)
    const value = clean(el.querySelector('.valu')?.text)
    if (label && value) {
      out.set(label.replace(/:$/, '').toLowerCase(), value)
      continue
    }
    const m = clean(el.text).match(/^([^:]{1,40}):\s*(.+)$/)
    if (m) out.set(m[1].trim().toLowerCase(), m[2].trim())
  }
  return out
}

/** What a posting's own page adds to its card. Missing fields come back empty. */
export function parseDetail(html: string, _url: string): DetailFields {
  const doc = parse(html)
  const attrs = attributes(doc)

  const title = clean((doc.querySelector('#titletextonly') ?? doc.querySelector('h1'))?.text)
  const priceText = clean(doc.querySelector('.price')?.text)

  const body = doc.querySelector('#postingbody')
  const bodyLines = (body?.structuredText ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^QR Code Link to This Post$/i.test(l))
  let description = bodyLines.join('\n')

  const odometer = attrs.get('odometer')
  const mileageText = odometer ? `${odometer} miles` : ''
  const vin = attrs.get('vin')
  if (vin) description += `${description ? '\n' : ''}VIN: ${vin}`
  const titleStatus = attrs.get('title status')
  if (titleStatus) description += `${description ? '\n' : ''}Title: ${titleStatus} title`

  const photos = [
    ...doc.querySelectorAll('#thumbs a[href]').map((a) => a.getAttribute('href') ?? ''),
    ...doc.querySelectorAll('.gallery img[src]').map((i) => i.getAttribute('src') ?? ''),
    ...doc.querySelectorAll('meta[property="og:image"]').map((m) => m.getAttribute('content') ?? ''),
  ].filter((u) => /^https?:\/\//.test(u))

  const attrText = [...attrs.entries()].map(([k, v]) => `${k} ${v}`).join(' ')
  const dealer = /\bdealer\b/i.test(attrText) || doc.querySelector('.posted-by-dealer, [data-posted-by="dealer"]') !== null ||
    /posted by\s*:?\s*dealer/i.test(doc.text)

  return { title, priceText, description, mileageText, photoUrls: [...new Set(photos)], sellerType: dealer ? 'dealer' : 'private' }
}

/** Craigslist's IP-block interstitial, or an HTTP 403. */
export function detectBlocked(html: string, status?: number): boolean {
  if (status === 403) return true
  const text = clean(parse(html).text).toLowerCase()
  return BLOCK_PHRASES.some((p) => text.includes(p))
}
