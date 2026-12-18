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
