export type Settings = {
  margins: { under: number; mid: number; over: number }
  marginBreaks: [number, number]
  reconTransport: number
  localMiles: number
  localFactor: number
  farFactor: number
  minYear: number
  maxMiles: number
  minPrice: number
  makes: string[]
  relistDays: number
}

export type Confidence = 'high' | 'low' | 'very_low' | 'withheld'

export type RawListing = {
  source: 'facebook' | 'craigslist'
  sourceId: string
  url: string
  title: string
  description: string
  priceText: string
  mileageText: string
  locationText: string
  photoUrls: string[]
  seenAt: string
  sellerType: 'private' | 'dealer' | 'unknown'
}

export type CarLike = {
  vin: string | null
  year: number | null
  make: string
  model: string | null
  mileage: number | null
}
