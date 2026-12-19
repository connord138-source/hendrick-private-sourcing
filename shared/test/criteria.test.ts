import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS as S, matchMake, passesCriteria, type RawListing } from '../src/index'

const base: RawListing = {
  source: 'facebook', sourceId: '1', url: 'https://x/1', title: '2019 Porsche 911 GT3', description: 'Clean title. 14k miles.',
  priceText: '$139,500', mileageText: '14,000 miles', locationText: 'Raleigh, NC', photoUrls: [], seenAt: '2026-12-18T00:00:00Z', sellerType: 'private',
}
const L = (o: Partial<RawListing>): RawListing => ({ ...base, ...o })

describe('passesCriteria', () => {
  it('accepts a good private listing', () => {
    expect(passesCriteria(base, S)).toEqual({ ok: true })
    expect(passesCriteria(L({ sellerType: 'unknown' }), S).ok).toBe(true)
  })
  it('accepts titles without the make word, and reads the description when the title has no match', () => {
    for (const title of ['2019 911 GT3', '2018 488 GTB', '2020 Huracan Evo', '720S Spider', '2019 RS6 Avant', '2021 M3 Competition', '2017 R8 V10', 'Lambo Aventador'])
      expect(passesCriteria(L({ title }), S).ok, title).toBe(true)
    expect(passesCriteria(L({ title: 'Must sell', description: '2019 Porsche 911 GT3, 14k miles' }), S).ok).toBe(true)
    expect(passesCriteria(L({ title: '2019 Honda Accord' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: '2020 Mustang GT500', description: 'fast' }), S)).toEqual({ ok: false, reason: 'make' })
  })
  it('does not read phone numbers, prices or other brands as models', () => {
    const civic = '2012 Honda Civic'
    expect(passesCriteria(L({ title: civic, description: 'Call 910-812-3456' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: civic, description: 'Only $911 down' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: civic, description: '(910) 458-1234' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: '2019 Toyota Camry', description: 'faster than a 911' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: '2019 GT3 for sale', description: 'call 910-555-1234' }), S).ok).toBe(true)
    expect(matchMake('2019 GT3 for sale')?.make).toBe('Porsche')
  })
  it('rejects dealers first', () => {
    expect(passesCriteria(L({ sellerType: 'dealer', title: '2010 Toyota' }), S)).toEqual({ ok: false, reason: 'dealer' })
  })
  it('rejects makes not wanted', () => {
    expect(passesCriteria(L({ title: '2019 Toyota Camry' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(L({ title: '2019 BMW M340i' }), S)).toEqual({ ok: false, reason: 'make' })
    expect(passesCriteria(base, { ...S, makes: ['Ferrari'] })).toEqual({ ok: false, reason: 'make' })
  })
  it('rejects old model years, with description fallback', () => {
    expect(passesCriteria(L({ title: '2014 BMW M3' }), S)).toEqual({ ok: false, reason: 'year' })
    expect(passesCriteria(L({ title: 'Porsche 911 GT3', description: '2012 model, 14k miles' }), S)).toEqual({ ok: false, reason: 'year' })
    expect(passesCriteria(L({ title: '1995 Porsche 911' }), S)).toEqual({ ok: false, reason: 'year' })
    expect(passesCriteria(L({ title: '2015 Porsche 911' }), S).ok).toBe(true)
  })
  it('missing year passes', () => {
    expect(passesCriteria(L({ title: 'Porsche 911 GT3', description: 'nice' }), S).ok).toBe(true)
  })
  it('rejects high mileage; falls back to description; missing passes', () => {
    expect(passesCriteria(L({ mileageText: '60,000 miles' }), S)).toEqual({ ok: false, reason: 'mileage' })
    expect(passesCriteria(L({ mileageText: '59,999 miles' }), S).ok).toBe(true)
    expect(passesCriteria(L({ mileageText: '', description: 'Has 75,000 miles' }), S)).toEqual({ ok: false, reason: 'mileage' })
    expect(passesCriteria(L({ mileageText: '', description: 'nice car' }), S).ok).toBe(true)
  })
  it('rejects low prices; junk or missing price passes', () => {
    expect(passesCriteria(L({ priceText: '$59,999' }), S)).toEqual({ ok: false, reason: 'price' })
    expect(passesCriteria(L({ priceText: '$60,000' }), S).ok).toBe(true)
    expect(passesCriteria(L({ priceText: '$123' }), S).ok).toBe(true)
    expect(passesCriteria(L({ priceText: 'call' }), S).ok).toBe(true)
  })
  it('rejects branded titles, allows unstated', () => {
    expect(passesCriteria(L({ description: 'Salvage title, 14k miles' }), S)).toEqual({ ok: false, reason: 'title' })
    expect(passesCriteria(L({ title: '2019 Porsche 911 GT3 rebuilt' }), S)).toEqual({ ok: false, reason: 'title' })
    expect(passesCriteria(L({ description: 'runs great' }), S).ok).toBe(true)
  })
  it('reports the first failing check in order', () => {
    expect(passesCriteria(L({ title: '2010 Porsche 911', mileageText: '90,000 miles', priceText: '$50,000' }), S).reason).toBe('year')
  })
})

describe('dealer wording in a "private" listing', () => {
  it('fails with reason dealer', () => {
    const l = L({ description: 'Clean title. *Trades Welcome* *Shipping Nationwide*' })
    expect(passesCriteria(l, S)).toEqual({ ok: false, reason: 'dealer' })
  })
})
