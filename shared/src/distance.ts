import places from '../data/places.json'

const WILMINGTON = { lat: 34.2257, lon: -77.9447 }
const EARTH_RADIUS_MILES = 3958.8
const ROAD_FACTOR = 1.2

const STATE_NAMES: Record<string, string> = {
  alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca',
  colorado: 'co', connecticut: 'ct', delaware: 'de', 'district of columbia': 'dc',
  florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il',
  indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la',
  maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi', minnesota: 'mn',
  mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv',
  'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny',
  'north carolina': 'nc', 'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok',
  oregon: 'or', pennsylvania: 'pa', 'rhode island': 'ri', 'south carolina': 'sc',
  'south dakota': 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt',
  virginia: 'va', washington: 'wa', 'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy',
}
const STATE_CODES = new Set(Object.values(STATE_NAMES))

const coords = places as unknown as Record<string, [number, number]>

function toRad(deg: number): number {
  return (deg * Math.PI) / 180
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(a))
}

/** "City, ST" / "City, State Name" with optional trailing ZIP -> "city|st", or null. */
function placeKey(text: string): string | null {
  const comma = text.indexOf(',')
  if (comma < 0) return null
  const city = text.slice(0, comma).trim().replace(/\s+/g, ' ').toLowerCase()
  const state = text
    .slice(comma + 1)
    .trim()
    .replace(/\s*\d{5}(-\d{4})?$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
  if (!city) return null
  const code = STATE_CODES.has(state) ? state : STATE_NAMES[state]
  return code ? `${city}|${code}` : null
}

/** Road-ish miles from Wilmington, NC (straight line x 1.2, rounded); null if the place is unknown. */
export function milesFromWilmington(locationText: string): number | null {
  const key = placeKey(locationText ?? '')
  if (!key) return null
  const point = coords[key]
  if (!point) return null
  return Math.round(haversineMiles(WILMINGTON.lat, WILMINGTON.lon, point[0], point[1]) * ROAD_FACTOR)
}
