import { describe, expect, it } from 'vitest'
import { safeHref } from '../src/format'

describe('safeHref', () => {
  it('keeps http and https links', () => {
    expect(safeHref('http://raleigh.craigslist.org/cto/d/1.html')).toBe('http://raleigh.craigslist.org/cto/d/1.html')
    expect(safeHref('https://www.facebook.com/marketplace/item/1')).toBe('https://www.facebook.com/marketplace/item/1')
  })

  it('drops javascript, data, garbage and missing values', () => {
    expect(safeHref('javascript:alert(1)')).toBeUndefined()
    expect(safeHref(' JavaScript:alert(1)')).toBeUndefined()
    expect(safeHref('data:text/html,x')).toBeUndefined()
    expect(safeHref('not a url')).toBeUndefined()
    expect(safeHref('')).toBeUndefined()
    expect(safeHref(null)).toBeUndefined()
    expect(safeHref(undefined)).toBeUndefined()
  })
})
