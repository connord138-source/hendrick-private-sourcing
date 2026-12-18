// Builds shared/data/places.json: "city|st" -> [lat, lon] for US places.
//
// Dataset: npm package `zipcodes` (devDependency of shared only), US ZIP
//          codes with city, state, latitude, longitude.
// License: BSD (zipcodes package).
//
// Keys are lowercase city + "|" + lowercase 2-letter state. Coordinates are
// averaged across all ZIPs of the same key and rounded to 3 decimals, to keep
// the file small because the Worker bundles it.
//
// Run: node shared/scripts/build-places.mjs
import { createRequire } from 'node:module'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const zipcodes = require('zipcodes')

const sums = new Map()
for (const z of Object.values(zipcodes.codes)) {
  if (z.country && z.country !== 'US') continue
  if (!z.city || !z.state || typeof z.latitude !== 'number' || typeof z.longitude !== 'number') continue
  const key = `${z.city.trim().toLowerCase()}|${z.state.trim().toLowerCase()}`
  const s = sums.get(key) ?? { lat: 0, lon: 0, n: 0 }
  s.lat += z.latitude
  s.lon += z.longitude
  s.n += 1
  sums.set(key, s)
}

const round3 = (x) => Math.round(x * 1000) / 1000
const out = {}
for (const key of [...sums.keys()].sort()) {
  const s = sums.get(key)
  out[key] = [round3(s.lat / s.n), round3(s.lon / s.n)]
}

const here = dirname(fileURLToPath(import.meta.url))
const file = join(here, '..', 'data', 'places.json')
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, JSON.stringify(out))
console.log(`wrote ${Object.keys(out).length} places to ${file}`)
