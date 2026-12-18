const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const num = new Intl.NumberFormat('en-US')

export const money = (n: number | null | undefined) => (typeof n === 'number' ? usd.format(n) : '—')
export const miles = (n: number | null | undefined) => (typeof n === 'number' ? `${num.format(n)} mi` : 'Mileage unknown')

export function carTitle(c: { year: number | null; make: string; model: string | null; trim: string | null }) {
  return [c.year, c.make, c.model, c.trim].filter((x) => x !== null && x !== '').join(' ')
}

/** "just now", "12 min ago", "5 h ago", "3 d ago". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return '—'
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}

export const CONFIDENCE_TEXT = {
  high: 'High confidence',
  low: 'Low confidence',
  very_low: 'Very low confidence',
  withheld: 'Value withheld',
} as const

export const SOURCE_NAME = { facebook: 'Facebook', craigslist: 'Craigslist', specscan: 'SpecScan' } as const

/** The URL if it is http(s), else undefined. Post and SpecScan URLs come from outside; never link anything else. */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}
