import { findYear, hasOtherMake, looksLikeDealer, matchMake, parseMileage, parsePrice, parseTitle } from './parse'
import type { RawListing, Settings } from './types'

export function passesCriteria(l: RawListing, s: Settings): { ok: boolean; reason?: string } {
  const fail = (reason: string) => ({ ok: false, reason })
  if (l.sellerType === 'dealer' || looksLikeDealer(`${l.title}\n${l.description}`)) return fail('dealer')

  const m = matchMake(l.title) ?? (hasOtherMake(l.title) ? null : matchMake(`${l.title} ${l.description}`))
  if (!m || !s.makes.includes(m.make)) return fail('make')

  const year = m.year ?? findYear(l.description)
  if (year !== null && year < s.minYear) return fail('year')

  const miles = parseMileage(l.mileageText) ?? parseMileage(l.description)
  if (miles !== null && miles >= s.maxMiles) return fail('mileage')

  const price = parsePrice(l.priceText)
  if (price !== null && price < s.minPrice) return fail('price')

  if (parseTitle(`${l.title} ${l.description}`) === 'branded') return fail('title')
  return { ok: true }
}
