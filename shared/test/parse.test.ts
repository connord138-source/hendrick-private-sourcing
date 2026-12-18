import { describe, expect, it } from 'vitest'
import { findVin, matchMake, parseMileage, parsePrice, parseTitle } from '../src/index'

describe('parsePrice', () => {
  it('reads plain and obo prices', () => {
    expect(parsePrice('$139,500')).toBe(139500)
    expect(parsePrice('$139,500 obo')).toBe(139500)
    expect(parsePrice('Price: $ 85000.00')).toBe(85000)
    expect(parsePrice('$139,500 or $120,000 trade')).toBe(139500)
  })
  it('treats junk as no price', () => {
    expect(parsePrice('$1')).toBeNull()
    expect(parsePrice('$123')).toBeNull()
    expect(parsePrice('$999')).toBeNull()
    expect(parsePrice('')).toBeNull()
    expect(parsePrice('Free')).toBeNull()
    expect(parsePrice('call for price')).toBeNull()
    expect(parsePrice('$1,450/mo')).toBeNull()
    expect(parsePrice('$1,450 per month')).toBeNull()
    expect(parsePrice('$1,450 a month')).toBeNull()
    expect(parsePrice('$5,000 down')).toBeNull()
  })
})

describe('parseMileage', () => {
  it('reads the common spellings', () => {
    expect(parseMileage('14k miles')).toBe(14000)
    expect(parseMileage('14.2k')).toBe(14200)
    expect(parseMileage('14,000 mi')).toBe(14000)
    expect(parseMileage('14000 miles')).toBe(14000)
    expect(parseMileage('Mileage: 14,000')).toBe(14000)
    expect(parseMileage('Driven 14,000 miles, garaged')).toBe(14000)
  })
  it('converts kilometers only when stated', () => {
    expect(parseMileage('22,500 km')).toBe(13981)
    expect(parseMileage('22,500 kilometers')).toBe(13981)
    expect(parseMileage('22,500 miles')).toBe(22500)
  })
  it('returns null for numbers that are not mileage', () => {
    expect(parseMileage('')).toBeNull()
    expect(parseMileage('14000')).toBeNull()
    expect(parseMileage('$139,500')).toBeNull()
    expect(parseMileage('$139k')).toBeNull()
    expect(parseMileage('5 miles from downtown')).toBeNull()
    expect(parseMileage('2019 GT3')).toBeNull()
  })
})

describe('findVin', () => {
  it('finds a valid VIN case-insensitively and uppercases it', () => {
    expect(findVin('vin wp0ac2a94ks123456 clean')).toBe('WP0AC2A94KS123456')
    expect(findVin('WBS8M9C57J5K12345')).toBe('WBS8M9C57J5K12345')
    expect(findVin('VIN: WP0AC2A9XKS123106.')).toBe('WP0AC2A9XKS123106')
  })
  it('skips invalid candidates and returns the first valid one', () => {
    expect(findVin('WP0AC2A99KS123456 then WP0AC2A94KS123456')).toBe('WP0AC2A94KS123456')
  })
  it('rejects I/O/Q, bad check digits, bad lengths', () => {
    expect(findVin('VIN WP0AC2A9OKS123456')).toBeNull()
    expect(findVin('WP0AC2A9IKS123456')).toBeNull()
    expect(findVin('WP0AC2A9QKS123456')).toBeNull()
    expect(findVin('WP0AC2A99KS123456')).toBeNull()
    expect(findVin('WP0AC2A94KS12345')).toBeNull()
    expect(findVin('WP0AC2A94KS1234567')).toBeNull()
    expect(findVin('no vin here')).toBeNull()
  })
})

describe('parseTitle', () => {
  it('flags branded titles', () => {
    expect(parseTitle('rebuilt title, runs great')).toBe('branded')
    expect(parseTitle('Salvage title')).toBe('branded')
    expect(parseTitle('rebuild title')).toBe('branded')
    expect(parseTitle('flood damage')).toBe('branded')
    expect(parseTitle('lemon law buyback')).toBe('branded')
  })
  it('recognises clean titles and unknowns', () => {
    expect(parseTitle('Clean title in hand')).toBe('clean')
    expect(parseTitle('clear title, no liens')).toBe('clean')
    expect(parseTitle('beautiful car')).toBe('unknown')
    expect(parseTitle('')).toBe('unknown')
  })
  it('does not brand a title that denies the brand', () => {
    expect(parseTitle('clean title, never salvaged')).toBe('clean')
    expect(parseTitle('no salvage, no flood')).toBe('unknown')
  })
})

describe('matchMake', () => {
  const m = (t: string) => matchMake(t)
  it('matches Porsche, Ferrari, Lamborghini, McLaren with any model', () => {
    expect(m('2019 Porsche 911 GT3')).toEqual({ make: 'Porsche', model: '911', year: 2019 })
    expect(m('Porsche GT3 RS 2021')).toEqual({ make: 'Porsche', model: '911', year: 2021 })
    expect(m('2020 Porsche Taycan Turbo S')).toEqual({ make: 'Porsche', model: 'Taycan', year: 2020 })
    expect(m('2018 Ferrari 488 GTB')).toEqual({ make: 'Ferrari', model: '488', year: 2018 })
    expect(m('2017 Lamborghini Huracán LP610')).toEqual({ make: 'Lamborghini', model: 'Huracan', year: 2017 })
    expect(m('2019 McLaren 720S Spider')).toEqual({ make: 'McLaren', model: '720S', year: 2019 })
    expect(m('Ferrari')).toEqual({ make: 'Ferrari', model: null, year: null })
  })
  it('matches Mercedes-AMG only', () => {
    expect(m('2020 Mercedes-AMG GT R')).toEqual({ make: 'Mercedes-AMG', model: 'AMG GT', year: 2020 })
    expect(m('2021 Mercedes AMG C63 S')).toEqual({ make: 'Mercedes-AMG', model: 'C63', year: 2021 })
    expect(m('2019 AMG GT')).toEqual({ make: 'Mercedes-AMG', model: 'AMG GT', year: 2019 })
    expect(m('2022 Mercedes-Benz G 63')?.make).toBe('Mercedes-AMG')
    expect(m('2022 Mercedes-Benz G 63')?.model).toBe('G63')
    expect(m('2018 Mercedes E63 S')).toMatchObject({ make: 'Mercedes-AMG', model: 'E63' })
    expect(m('2023 Mercedes GT 63 S')).toMatchObject({ make: 'Mercedes-AMG', model: 'AMG GT' })
    expect(m('2019 Mercedes-Benz C300')).toBeNull()
    expect(m('2019 Mercedes-Benz G550')).toBeNull()
    expect(m('2019 Mercedes-Benz E350 63k miles')).toBeNull()
  })
  it('matches BMW M cars only', () => {
    expect(m('2021 BMW M3 Competition')).toEqual({ make: 'BMW M', model: 'M3', year: 2021 })
    expect(m('2018 BMW M5')).toMatchObject({ make: 'BMW M', model: 'M5' })
    expect(m('2020 BMW X5 M Competition')).toMatchObject({ make: 'BMW M', model: 'X5 M' })
    expect(m('2020 BMW X3M')).toMatchObject({ make: 'BMW M', model: 'X3 M' })
    expect(m('2023 BMW XM')).toMatchObject({ make: 'BMW M', model: 'XM' })
    expect(m('2020 BMW M240i')).toBeNull()
    expect(m('2020 BMW M340i')).toBeNull()
    expect(m('2020 BMW M550i')).toBeNull()
    expect(m('2020 BMW X5 M50i')).toBeNull()
    expect(m('2020 BMW X5 M Sport')).toBeNull()
    expect(m('2020 BMW 330i M Sport')).toBeNull()
  })
  it('matches Audi RS only', () => {
    expect(m('2019 Audi RS6 Avant')).toEqual({ make: 'Audi RS', model: 'RS6', year: 2019 })
    expect(m('2020 Audi RS Q8')).toMatchObject({ make: 'Audi RS', model: 'RS Q8' })
    expect(m('2022 Audi RS e-tron GT')).toMatchObject({ make: 'Audi RS', model: 'RS e-tron GT' })
    expect(m('2018 Audi TT RS')).toMatchObject({ make: 'Audi RS', model: 'TT RS' })
    expect(m('2017 Audi R8 V10')).toMatchObject({ make: 'Audi RS', model: 'R8' })
    expect(m('2019 Audi S4')).toBeNull()
    expect(m('2019 Audi SQ5')).toBeNull()
    expect(m('2019 Audi A4')).toBeNull()
  })
  it('returns null for other makes', () => {
    expect(m('2019 Toyota Camry')).toBeNull()
    expect(m('')).toBeNull()
  })
})
