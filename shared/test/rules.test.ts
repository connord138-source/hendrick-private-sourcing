import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS as S, decideAlert, marginFor, maxBuy } from '../src/index'

describe('DEFAULT_SETTINGS', () => {
  it('holds the seeded values', () => {
    expect(S.makes).toEqual(['Porsche', 'Ferrari', 'Lamborghini', 'McLaren', 'Mercedes-AMG', 'BMW M', 'Audi RS'])
    expect(S.marginBreaks).toEqual([75_000, 150_000])
    expect(S.margins).toEqual({ under: 0.2, mid: 0.15, over: 0.1 })
    expect(S).toMatchObject({ reconTransport: 3000, localMiles: 250, localFactor: 1.05, farFactor: 0.9, minYear: 2015, maxMiles: 60_000, minPrice: 60_000, relistDays: 14 })
  })
})

describe('marginFor', () => {
  it('steps at the break points', () => {
    expect(marginFor(74_999, S)).toBe(0.2)
    expect(marginFor(75_000, S)).toBe(0.15)
    expect(marginFor(150_000, S)).toBe(0.15)
    expect(marginFor(150_001, S)).toBe(0.1)
  })
})

describe('maxBuy', () => {
  it('is value x (1 - margin) - recon, rounded to $100', () => {
    expect(maxBuy(120_000, S)).toBe(99_000)
    expect(maxBuy(100_000, S)).toBe(82_000)
    expect(maxBuy(80_050, S)).toBe(65_000) // 65,042.5 -> 65,000
  })
})

describe('decideAlert', () => {
  it('local tier allows asking up to max buy x 1.05', () => {
    expect(decideAlert({ asking: 103_900, value: 120_000, confidence: 'high', miles: 130 }, S)).toBe('push')
    expect(decideAlert({ asking: 103_950, value: 120_000, confidence: 'high', miles: 130 }, S)).toBe('push')
    expect(decideAlert({ asking: 104_000, value: 120_000, confidence: 'high', miles: 130 }, S)).toBe('no_deal')
  })
  it('far tier allows asking up to max buy x 0.90', () => {
    expect(decideAlert({ asking: 103_900, value: 120_000, confidence: 'high', miles: 900 }, S)).toBe('no_deal')
    expect(decideAlert({ asking: 89_000, value: 120_000, confidence: 'high', miles: 900 }, S)).toBe('push')
  })
  it('250 miles exactly is local', () => {
    expect(decideAlert({ asking: 103_900, value: 120_000, confidence: 'high', miles: 250 }, S)).toBe('push')
    expect(decideAlert({ asking: 103_900, value: 120_000, confidence: 'high', miles: 251 }, S)).toBe('no_deal')
  })
  it('routes by confidence once it is a deal', () => {
    expect(decideAlert({ asking: 99_000, value: 120_000, confidence: 'low', miles: 130 }, S)).toBe('review')
    expect(decideAlert({ asking: 99_000, value: 120_000, confidence: 'very_low', miles: 130 }, S)).toBe('page')
    expect(decideAlert({ asking: 99_000, value: 120_000, confidence: 'withheld', miles: 130 }, S)).toBe('page')
  })
  it('a non-deal is no_deal whatever the confidence', () => {
    expect(decideAlert({ asking: 150_000, value: 120_000, confidence: 'withheld', miles: 130 }, S)).toBe('no_deal')
    expect(decideAlert({ asking: 150_000, value: 120_000, confidence: 'low', miles: 130 }, S)).toBe('no_deal')
  })
  it('unknown distance is treated as local', () => {
    expect(decideAlert({ asking: 99_000, value: 120_000, confidence: 'high', miles: null }, S)).toBe('push')
  })
})
