import { describe, it, expect } from 'vitest'
import { milesFromWilmington } from '../src/distance'

describe('milesFromWilmington', () => {
  it('Raleigh, NC is 120-150 miles', () => {
    const d = milesFromWilmington('Raleigh, NC')!
    expect(d).toBeGreaterThanOrEqual(120)
    expect(d).toBeLessThanOrEqual(150)
  })
  it('Charlotte, NC is 190-230 miles', () => {
    const d = milesFromWilmington('Charlotte, NC')!
    expect(d).toBeGreaterThanOrEqual(190)
    expect(d).toBeLessThanOrEqual(230)
  })
  it('Miami, FL is over 600 miles', () => {
    expect(milesFromWilmington('Miami, FL')!).toBeGreaterThan(600)
  })
  it('returns null without a state or for empty text', () => {
    expect(milesFromWilmington('Raleigh')).toBeNull()
    expect(milesFromWilmington('')).toBeNull()
    expect(milesFromWilmington('   ')).toBeNull()
  })
  it('returns null for unknown places or states', () => {
    expect(milesFromWilmington('Nowhereville, NC')).toBeNull()
    expect(milesFromWilmington('Raleigh, Narnia')).toBeNull()
  })
  it('full state names equal codes, case and whitespace insensitive', () => {
    const a = milesFromWilmington('Raleigh, NC')
    expect(milesFromWilmington('raleigh, north carolina')).toBe(a)
    expect(milesFromWilmington('  Raleigh ,   NC  ')).toBe(a)
  })
  it('accepts a trailing ZIP', () => {
    expect(milesFromWilmington('Raleigh, NC 27601')).toBe(milesFromWilmington('Raleigh, NC'))
    expect(milesFromWilmington('Raleigh, North Carolina 27601-1234')).toBe(milesFromWilmington('Raleigh, NC'))
  })
  it('Wilmington itself is within a few miles', () => {
    expect(milesFromWilmington('Wilmington, NC')!).toBeLessThan(10)
  })
})
