import { describe, expect, it } from 'vitest'
import { candidateKeys, carKey, isPriceDrop, isRelist, isSameCar } from '../src/index'

const gt3 = { vin: null, year: 2022, make: 'Porsche', model: '911 GT3', mileage: 14_200 }

describe('carKey', () => {
  it('uses the uppercased VIN when present', () => {
    expect(carKey({ ...gt3, vin: 'wp0zzz99zts392124' })).toBe('WP0ZZZ99ZTS392124')
  })
  it('falls back to year|make|model|mileage bucket, lowercased', () => {
    expect(carKey(gt3)).toBe('2022|porsche|911 gt3|14')
  })
  it('uses ? when mileage is unknown', () => {
    expect(carKey({ ...gt3, mileage: null })).toBe('2022|porsche|911 gt3|?')
  })
})

describe('candidateKeys', () => {
  it('returns just the VIN key when there is a VIN', () => {
    expect(candidateKeys({ ...gt3, vin: 'abc' })).toEqual(['ABC'])
  })
  it('returns neighbouring buckets, including the 14,400 car key', () => {
    expect(candidateKeys(gt3)).toContain(carKey({ ...gt3, mileage: 14_400 }))
    expect(candidateKeys(gt3)).toHaveLength(3)
  })
  it('returns only the ? key when mileage is null', () => {
    expect(candidateKeys({ ...gt3, mileage: null })).toEqual(['2022|porsche|911 gt3|?'])
  })
})

describe('isSameCar', () => {
  const fb = { ...gt3, mileage: 14_200, price: 139_500 }
  const cl = { ...gt3, mileage: 14_400, price: 138_000 }
  it('matches FB and CL posts of the same GT3 without VIN', () => {
    expect(isSameCar(fb, cl)).toBe(true)
  })
  it('does not match mileage 800 apart', () => {
    expect(isSameCar(fb, { ...cl, mileage: 15_000 })).toBe(false)
  })
  it('does not match when prices differ by more than 10%', () => {
    expect(isSameCar(fb, { ...cl, price: 110_000 })).toBe(false)
  })
  it('ignores price when one is missing', () => {
    expect(isSameCar(fb, { ...cl, price: null })).toBe(true)
  })
  it('is case-insensitive on make and model', () => {
    expect(isSameCar(fb, { ...cl, make: 'PORSCHE', model: '911 gt3' })).toBe(true)
  })
  it('does not match different year, make or model', () => {
    expect(isSameCar(fb, { ...cl, year: 2021 })).toBe(false)
    expect(isSameCar(fb, { ...cl, make: 'Ferrari' })).toBe(false)
    expect(isSameCar(fb, { ...cl, model: '911 GT3 RS' })).toBe(false)
  })
  it('does not match when a model or mileage is missing', () => {
    expect(isSameCar({ ...fb, model: null }, { ...cl, model: null })).toBe(false)
    expect(isSameCar({ ...fb, mileage: null }, cl)).toBe(false)
  })
  it('same VINs match despite different mileage and price', () => {
    expect(isSameCar({ ...fb, vin: 'abc', mileage: 1_000 }, { ...cl, vin: 'ABC', mileage: 30_000, price: 50_000 })).toBe(true)
  })
  it('different VINs never match', () => {
    expect(isSameCar({ ...fb, vin: 'AAA' }, { ...cl, vin: 'BBB' })).toBe(false)
  })
  it('one VIN and one none falls back to the non-VIN rule', () => {
    expect(isSameCar({ ...fb, vin: 'AAA' }, cl)).toBe(true)
  })
})

describe('isRelist', () => {
  const last = '2026-12-01T12:00:00.000Z'
  it('13 days is not a relist, 14 is', () => {
    expect(isRelist(last, '2026-12-14T12:00:00.000Z', 14)).toBe(false)
    expect(isRelist(last, '2026-12-15T12:00:00.000Z', 14)).toBe(true)
  })
})

describe('isPriceDrop', () => {
  it('needs a drop of at least $500', () => {
    expect(isPriceDrop(139_500, 139_200)).toBe(false)
    expect(isPriceDrop(139_500, 135_000)).toBe(true)
    expect(isPriceDrop(139_500, 139_000)).toBe(true)
  })
})
