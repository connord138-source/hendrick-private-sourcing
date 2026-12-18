import type { Confidence } from '@sourcing/shared'

// Mirrors CarView and the health payload in worker/src/api.ts.

export type Source = 'facebook' | 'craigslist'
export type HealthSource = Source | 'specscan'
export type CarEvent = 'new' | 'relist' | 'price_drop'
export type OutcomeStatus = 'passed' | 'contacted' | 'bought' | 'sold'
export type CarTab = 'deals' | 'needs_vin' | 'review' | 'all'

export type Post = {
  source: Source
  url: string
  title: string | null
  price: number | null
  location_text: string | null
  photo_urls: string[]
  first_seen_at: string
  last_seen_at: string
}

export type Valuation = {
  market_value: number | null
  range_low: number | null
  range_high: number | null
  confidence: Confidence
  listings: number
  max_buy: number | null
  margin: number | null
  valued_at: string
  specscan_url: string | null
}

export type Outcome = {
  status: OutcomeStatus
  price_paid: number | null
  sold_price: number | null
  notes: string | null
  updated_at: string
}

export type CarView = {
  id: string
  year: number | null
  make: string
  model: string | null
  trim: string | null
  vin: string | null
  mileage: number | null
  status: 'new' | 'needs_vin' | 'pending_value' | 'valued' | 'error'
  alert: 'push' | 'review' | 'page' | 'no_deal' | null
  last_event: CarEvent | null
  last_event_at: string | null
  first_seen_at: string
  is_relist: boolean
  distance_miles: number | null
  title_status: string | null
  asking: number | null
  posts: Post[]
  valuation: Valuation | null
  outcome: Outcome | null
}

export type SourceHealth = {
  source: HealthSource
  last_ok_at: string | null
  last_error: string | null
  paused: boolean
  alerted: boolean
}

export type Health = {
  sources: SourceHealth[]
  counts: { pending_value: number; needs_vin: number; error: number }
}
