export function parsePrice(text: string): number | null {
  if (/\bcall\b|\/\s*mo\b|per\s+month|a\s+month|\bdown\b/i.test(text)) return null
  const m = text.match(/\$\s*(\d[\d,]*(?:\.\d+)?)/)
  if (!m) return null
  const n = Math.round(Number(m[1].replace(/,/g, '')))
  if (n < 1000 || isPlaceholderPrice(n)) return null
  return n
}

/** "$1,234,567", "$111,111", "$9,999,999": sellers who won't post a real price. */
export function isPlaceholderPrice(n: number): boolean {
  const d = String(n)
  if (n >= 5_000_000) return true
  if (d.length >= 5 && /^(\d)\1+$/.test(d)) return true
  return d.length >= 5 && '1234567890'.startsWith(d)
}

/**
 * Wording that dealers (and dealers posting as people) use and private sellers rarely do.
 * Bare "dealer" is left out on purpose: private sellers write "dealer serviced".
 */
const DEALER_WORDING = new RegExp(
  [
    'financing (?:is )?available', 'we finance', 'in-house financing', 'easy financing', 'financing options',
    'trades? (?:are )?welcome', 'we take trades', 'trade-?ins? (?:are )?welcome',
    'shipping nationwide', 'nationwide shipping', 'we ship nationwide',
    'certified pre-?owned', '\\bcpo\\b',
    'no hidden fees', '\\bdoc(?:ument(?:ation)?)? fees?\\b', '\\bdealer fees?\\b', 'plus tax,? (?:tag|title)',
    '\\bstock ?(?:#|no\\.?|number)', 'my bank or yours',
    'visit (?:us|our)\\b', 'our (?:inventory|showroom|dealership|lot)\\b', 'come see us',
    '\\b(?:auto|car) (?:sales|group)\\b', '\\bautogroup\\b', '\\bhendrick\\b',
  ].join('|'),
  'i',
)

export function looksLikeDealer(text: string): boolean {
  return DEALER_WORDING.test(text)
}

const MILES_PER_KM = 0.621371
const OFF_TOPIC = '(?!\\s*(?:from|away|to|north|south|east|west|of)\\b)'

function toMiles(num: string, k: string | undefined, unit: string | undefined): number | null {
  let n = Number(num.replace(/,/g, ''))
  if (!Number.isFinite(n)) return null
  if (k) n *= 1000
  if (unit && /^k/i.test(unit)) n *= MILES_PER_KM
  return Math.round(n)
}

export function parseMileage(text: string): number | null {
  // number with a unit: "14,000 mi", "14k miles", "22,500 km"
  const unitRe = new RegExp(`(?<![$\\d.,])(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k)?\\s*(miles?|mi|kilometers|kilometres|km)\\b${OFF_TOPIC}`, 'i')
  const withUnit = text.match(unitRe)
  if (withUnit) return toMiles(withUnit[1], withUnit[2], withUnit[3])
  // labelled: "Mileage: 14,000", "odometer 14k"
  const labelled = text.match(/(?:mileage|odometer|miles)\s*[:=-]?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i)
  if (labelled) return toMiles(labelled[1], labelled[2], undefined)
  // bare "14.2k" (not a price)
  const bareK = text.match(/(?<![$\d.,])(\d+(?:\.\d+)?)\s*k\b/i)
  if (bareK) return toMiles(bareK[1], 'k', undefined)
  return null
}

const VIN_VALUES: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
}
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]

function validVin(v: string): boolean {
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return false
  let sum = 0
  for (let i = 0; i < 17; i++) {
    const c = v[i]
    sum += (/\d/.test(c) ? Number(c) : VIN_VALUES[c]) * VIN_WEIGHTS[i]
  }
  const r = sum % 11
  return v[8] === (r === 10 ? 'X' : String(r))
}

export function findVin(text: string): string | null {
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z0-9]{17}(?![A-Za-z0-9])/g)) {
    const v = m[0].toUpperCase()
    if (validVin(v)) return v
  }
  return null
}

const BRANDS = 'salvage|rebuilt|rebuild|flood|lemon'

export function parseTitle(text: string): 'clean' | 'branded' | 'unknown' {
  const t = text.toLowerCase().replace(new RegExp(`\\b(?:no|not|never|non)[ -]+(?:a[ -]+)?(?:${BRANDS})\\w*`, 'g'), ' ')
  if (new RegExp(`\\b(?:${BRANDS})`).test(t)) return 'branded'
  if (/\b(?:clean|clear)\s+title\b|\btitle:?\s*(?:is\s+)?(?:clean|clear)\b/.test(t)) return 'clean'
  return 'unknown'
}

export function findYear(text: string): number | null {
  const m = text.match(/(?<![$\d.,])(19[5-9]\d|20[0-3]\d)(?![\d,])/)
  return m ? Number(m[1]) : null
}

type Match = { make: string; model: string | null; year: number | null }

const PORSCHE_MODELS: Array<[RegExp, string]> = [
  [/\b911\b|\bgt[23]\b|\bcarrera(?!\s*gt)\b/, '911'],
  [/(?<![\d\-().,$])718(?![\d\-().,$])|\bgt4\b/, '718'],
  [/\bcarrera\s*gt\b/, 'Carrera GT'],
  [/\b918\b/, '918'],
  [/\bcayman\b/, 'Cayman'],
  [/\bboxster\b/, 'Boxster'],
  [/\btaycan\b/, 'Taycan'],
  [/\bpanamera\b/, 'Panamera'],
  [/\bmacan\b/, 'Macan'],
  [/\bcayenne\b/, 'Cayenne'],
]

function normalizeModelToken(tok: string): string {
  return /\d/.test(tok) ? tok.toUpperCase() : tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase()
}

// first usable token after the make word, e.g. "Ferrari 488 GTB" -> "488"
function tokenAfter(t: string, makeWord: RegExp): string | null {
  const idx = t.search(makeWord)
  if (idx < 0) return null
  const rest = t.slice(idx).replace(makeWord, ' ')
  for (const raw of rest.split(/[\s,/|()-]+/)) {
    const tok = raw.replace(/[^a-z0-9]/g, '')
    if (!tok || /^(19[5-9]\d|20[0-3]\d)$/.test(tok)) continue
    if (/^(for|sale|the|a|an|with|obo|only|new|used|clean)$/.test(tok)) continue
    return normalizeModelToken(tok)
  }
  return null
}

const AMG_DESIGNATION = /\b(a|c|cla|clk|cls|e|g|gla|glb|glc|gle|gls|gl|ml|r|s|sl|slc|slk|cl)\s*-?(43|45|53|55|63|65)(?:\s*s)?\b/

function matchMercedes(t: string): { make: string; model: string | null } | null {
  const hasAmg = /\bamg\b/.test(t)
  if (!hasAmg && !/\bmercedes\b|\bbenz\b/.test(t)) return null
  if (/\bamg\s*gt\b/.test(t) || /\bgt\s*-?\s*(?:43|53|63|65)\b/.test(t)) return { make: 'Mercedes-AMG', model: 'AMG GT' }
  const d = t.match(AMG_DESIGNATION)
  if (d) return { make: 'Mercedes-AMG', model: `${d[1].toUpperCase()}${d[2]}` }
  return hasAmg ? { make: 'Mercedes-AMG', model: null } : null
}

function matchBmw(t: string): { make: string; model: string | null } | null {
  if (!/\bbmw\b/.test(t)) return null
  const x = t.match(/\b(x[3-6])\s*m\b(?!\s*(?:sport|package|pkg|performance|line))/)
  if (x) return { make: 'BMW M', model: `${x[1].toUpperCase()} M` }
  if (/\bxm\b/.test(t)) return { make: 'BMW M', model: 'XM' }
  const m = t.match(/\bm([234568])\b/)
  if (m) return { make: 'BMW M', model: `M${m[1]}` }
  return null
}

function matchAudi(t: string): { make: string; model: string | null } | null {
  if (!/\baudi\b/.test(t)) return null
  if (/\brs\s*-?\s*q8\b/.test(t)) return { make: 'Audi RS', model: 'RS Q8' }
  if (/\brs\s*-?\s*e-?tron\s*gt\b/.test(t)) return { make: 'Audi RS', model: 'RS e-tron GT' }
  if (/\btt\s*-?\s*rs\b/.test(t)) return { make: 'Audi RS', model: 'TT RS' }
  const rs = t.match(/\brs\s*-?\s*([3-7])\b/)
  if (rs) return { make: 'Audi RS', model: `RS${rs[1]}` }
  if (/\br8\b/.test(t)) return { make: 'Audi RS', model: 'R8' }
  return null
}

type ModelRule = [RegExp, string | null]
const FALLBACK_RULES: Array<{ make: string; rules: ModelRule[] }> = [
  { make: 'Porsche', rules: [
    [/(?<![\d\-().,$])911(?![\d\-().,$])|\bgt[23]\b/, '911'], [/(?<![\d\-().,$])718(?![\d\-().,$])|\bgt4\b/, '718'], [/\bcayman\b/, 'Cayman'], [/\bboxster\b/, 'Boxster'],
    [/\btaycan\b/, 'Taycan'], [/\bmacan\b/, 'Macan'], [/\bcayenne\b/, 'Cayenne'] ] },
  { make: 'Ferrari', rules: [
    [/(?<![\d\-().,$])458(?![\d\-().,$])/, '458'], [/(?<![\d\-().,$])488(?![\d\-().,$])/, '488'], [/\bf8\b/, 'F8'], [/(?<![\d\-().,$])812(?![\d\-().,$])/, '812'], [/\bsf90\b/, 'SF90'],
    [/\broma\b/, 'Roma'], [/\bportofino\b/, 'Portofino'], [/\bf12\b/, 'F12'], [/(?<![\d\-().,$])296(?![\d\-().,$])/, '296'] ] },
  { make: 'Lamborghini', rules: [
    [/\bhuracan\b/, 'Huracan'], [/\baventador\b/, 'Aventador'], [/\burus\b/, 'Urus'], [/\bgallardo\b/, 'Gallardo'],
    [/\brevuelto\b/, 'Revuelto'], [/\blambo\b/, null] ] },
  { make: 'McLaren', rules: [
    [/\b570s\b/, '570S'], [/\b600lt\b/, '600LT'], [/\b720s\b/, '720S'], [/\b750s\b/, '750S'],
    [/\b765lt\b/, '765LT'], [/\bartura\b/, 'Artura'] ] },
  { make: 'Audi RS', rules: [
    [/\brs\s*-?\s*q8\b/, 'RS Q8'], [/\brs\s*-?\s*e-?tron\s*gt\b/, 'RS e-tron GT'], [/\btt\s*-?\s*rs\b/, 'TT RS'],
    [/\brs\s*-?\s*([3-7])\b/, 'RS#'], [/\br8\b/, 'R8'] ] },
]

const OTHER_BRANDS = /\b(?:honda|toyota|ford|chevrolet|chevy|nissan|lexus|tesla|acura|infiniti|hyundai|kia|mazda|subaru|volkswagen|vw|volvo|jeep|dodge|chrysler|ram|gmc|cadillac|buick|lincoln|mitsubishi|jaguar|land rover|range rover|maserati|bentley|rolls-royce|aston martin|lotus|alfa romeo|mini|fiat|genesis|rivian|lucid|audi|bmw|mercedes|benz)\b/i

/** True when the text names a make we don't buy (or a wanted make that did not match a wanted model). */
export function hasOtherMake(text: string): boolean {
  return OTHER_BRANDS.test(text)
}

// Titles without the make word ("2019 911 GT3", "720S Spider"): unambiguous model tokens only.
function matchByModel(t: string, year: number | null): Match | null {
  for (const { make, rules } of FALLBACK_RULES) {
    for (const [re, model] of rules) {
      const m = t.match(re)
      if (m) return { make, model: model === 'RS#' ? `RS${m[1]}` : model, year }
    }
  }
  const bmw = t.match(/\bm([2-8])\b/)
  if (bmw && year !== null) return { make: 'BMW M', model: `M${bmw[1]}`, year }
  return null
}

export function matchMake(title: string): Match | null {
  const t = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const year = findYear(title)
  const done = (make: string, model: string | null): Match => ({ make, model, year })

  if (/\bporsche\b/.test(t)) {
    const hit = PORSCHE_MODELS.find(([re]) => re.test(t))
    return done('Porsche', hit ? hit[1] : tokenAfter(t, /\bporsche\b/))
  }
  if (/\bferrari\b/.test(t)) return done('Ferrari', tokenAfter(t, /\bferrari\b/))
  if (/\blamborghini\b/.test(t)) return done('Lamborghini', tokenAfter(t, /\blamborghini\b/))
  if (/\bmclaren\b/.test(t)) return done('McLaren', tokenAfter(t, /\bmclaren\b/))
  const merc = matchMercedes(t)
  if (merc) return done(merc.make, merc.model)
  const bmw = matchBmw(t)
  if (bmw) return done(bmw.make, bmw.model)
  const audi = matchAudi(t)
  if (audi) return done(audi.make, audi.model)
  if (hasOtherMake(t)) return null
  return matchByModel(t, year)
}
