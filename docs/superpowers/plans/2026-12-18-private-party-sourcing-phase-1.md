# Private Party Sourcing Tool – Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Facebook Marketplace and Craigslist private-party listings collected from Connor's home PC, valued by SpecScan, run through the deal rules, pushed to his phone, and shown on a web page.

**Architecture:** A Node + Playwright scraper on Connor's home PC (Windows) posts listings to a Cloudflare Worker. The Worker stores them in Supabase Postgres, values them through SpecScan `POST /v1/partner/value`, applies the deal rules, and sends Pushover alerts. A React page on Cloudflare Pages reads and updates the data through the Worker.

**Tech Stack:** TypeScript everywhere, npm workspaces, Vitest, Playwright (Chromium with a persistent profile), Cloudflare Workers + Cron Triggers (wrangler), Supabase Postgres + Auth, React + Vite on Cloudflare Pages, Pushover.

**Spec:** `docs/superpowers/specs/2026-12-18-private-party-sourcing-design.md`

## Global Constraints

- Makes: Porsche, Ferrari, Lamborghini, McLaren, Mercedes-AMG, BMW M, Audi RS
- Model year ≥ 2015, mileage < 60,000, asking ≥ $60,000, private sellers only
- Title salvage / rebuilt / flood → excluded; title not stated → allowed, flagged
- Margin: 20% if value < $75,000; 15% if $75,000–$150,000; 10% if > $150,000
- Max buy = value × (1 − margin) − 3000
- Local tier: ≤ 250 miles from Wilmington, NC (34.2257, −77.9447) → alert if asking ≤ max buy × 1.05
- Far tier: > 250 miles → alert if asking ≤ max buy × 0.90
- Confidence: high → push; low → daily review digest; very low / withheld → page only
- Relist: same car seen again after ≥ 14 days absent
- No VIN or no mileage → "Get the VIN" list, no SpecScan call
- SpecScan call: condition `good`, plan `sell`, header `X-Partner-Key` (format `pk_specscan_` + 64 hex), server-to-server only (no `Origin` header)
- SpecScan backend code is not changed. Hendrick gets one `partner_sites` row, daily cap 50.
- Facebook: saved searches only, every 30–60 min with random jitter, 7:00–23:00 America/New_York, no messages sent, stop and alert on checkpoint / login page
- Every number above is a stored setting editable on the page, seeded with these values
- Page follows Hendrick brand: blue `#00558C`, Montserrat, black/white
- Secrets (partner key, ingest key, Pushover tokens, Supabase service key) live in wrangler secrets / a local `.env` on the PC, never in the repo
- Deploys, account setup and live checks on Connor's PC are not done by implementers; they are written into `docs/` as steps for Connor

## Review Focus

1. **Junk prices** ("$1", "$123", "call for price", monthly payment shown as price): treated as no price, never valued or alerted. Test in Task 2.
2. **Messy mileage and VINs in free text** ("14k", "14,000 mi", "22,500 km", lowercase VIN, VIN with I/O/Q or a bad check digit): mileage parsed or left null; bad VIN treated as no VIN. Test in Task 2.
3. **SpecScan cap reached (429 `daily_cap` / `monthly_cap`) or down (503):** listing stays `pending_value`, retried after `Retry-After`, never marked as a bad deal or dropped. Test in Task 6.
4. **Same car on Facebook and Craigslist, or reposted:** one alert, not two. Test in Task 4 and Task 7.
5. **Facebook checkpoint persisting across runs:** one push alert, not one per run, and Facebook stays paused until Connor clears it on the page. Test in Task 9.

---

## File Structure

```
package.json                  npm workspaces: shared, supabase, worker, web, scraper
shared/src/rules.ts           margin, max buy, alert decision
shared/src/parse.ts           price, mileage, VIN, title, year/make/model parsing
shared/src/criteria.ts        passesCriteria
shared/src/distance.ts        city/state → miles from Wilmington
shared/src/dedupe.ts          car fingerprint, relist, price drop
shared/src/types.ts           RawListing, Settings, Confidence
shared/src/index.ts           re-exports
shared/data/places.json       US city/state → lat/lon
supabase/migrations/001_init.sql
worker/src/index.ts           routes + cron
worker/src/store.ts           Store interface + Supabase and in-memory implementations
worker/src/ingest.ts          POST /ingest
worker/src/specscan.ts        partner/value client
worker/src/valuate.ts         cron: value pending listings
worker/src/alerts.ts          Pushover + digest + health
worker/src/api.ts             page API
web/src/…                     React page
scraper/src/run.ts            scheduler
scraper/src/browser.ts        persistent Chromium profile
scraper/src/sources/facebook.ts
scraper/src/sources/craigslist.ts
scraper/src/ingestClient.ts
docs/home-pc-setup.md
```

---

### Task 1: Repo and deal rules

**Files:** Create `package.json`, `shared/package.json`, `shared/tsconfig.json`, `shared/src/types.ts`, `shared/src/rules.ts`, `shared/src/index.ts`; Test `shared/test/rules.test.ts`

**Interfaces – Produces:**
- `type Settings = { margins: {under: number; mid: number; over: number}; marginBreaks: [number, number]; reconTransport: number; localMiles: number; localFactor: number; farFactor: number; minYear: number; maxMiles: number; minPrice: number; makes: string[]; relistDays: number }`
- `DEFAULT_SETTINGS: Settings` (Global Constraints values)
- `marginFor(value: number, s: Settings): number`
- `maxBuy(value: number, s: Settings): number` (rounded to nearest $100)
- `type Confidence = 'high' | 'low' | 'very_low' | 'withheld'`
- `decideAlert(a: {asking: number; value: number; confidence: Confidence; miles: number | null}, s: Settings): 'push' | 'review' | 'page' | 'no_deal'`

- [ ] **Step 1: Write failing tests**
```ts
expect(marginFor(74_999, S)).toBe(0.20); expect(marginFor(75_000, S)).toBe(0.15)
expect(marginFor(150_000, S)).toBe(0.15); expect(marginFor(150_001, S)).toBe(0.10)
expect(maxBuy(120_000, S)).toBe(99_000)
expect(decideAlert({asking:103_900, value:120_000, confidence:'high', miles:130}, S)).toBe('push')
expect(decideAlert({asking:104_000, value:120_000, confidence:'high', miles:130}, S)).toBe('no_deal') // limit 103,950
expect(decideAlert({asking:103_900, value:120_000, confidence:'high', miles:900}, S)).toBe('no_deal')
expect(decideAlert({asking:89_000,  value:120_000, confidence:'high', miles:900}, S)).toBe('push')
expect(decideAlert({asking:99_000,  value:120_000, confidence:'low',  miles:130}, S)).toBe('review')
expect(decideAlert({asking:99_000,  value:120_000, confidence:'very_low', miles:130}, S)).toBe('page')
expect(decideAlert({asking:99_000,  value:120_000, confidence:'withheld', miles:130}, S)).toBe('page')
expect(decideAlert({asking:99_000,  value:120_000, confidence:'high', miles:null}, S)).toBe('push') // unknown distance treated as local, flagged on page
```
- [ ] **Step 2: Run `npm test -w shared`** → FAIL (not defined)
- [ ] **Step 3: Implement in `shared/src/rules.ts`** (deal check before confidence: a non-deal is always `no_deal`)
- [ ] **Step 4: Run `npm test -w shared`** → PASS
- [ ] **Step 5: Commit** `add deal rules`

### Task 2: Parsing and criteria

**Files:** Create `shared/src/parse.ts`, `shared/src/criteria.ts`; Test `shared/test/parse.test.ts`, `shared/test/criteria.test.ts`

**Interfaces – Produces:**
- `parsePrice(text: string): number | null` (null below $1,000, or when the text says "call", "/mo", "per month", "a month" or "down"; "obo" does not void a price)
- `parseMileage(text: string): number | null` ("14k" → 14000; km × 0.621371, rounded)
- `findVin(text: string): string | null` (17 chars, uppercased, no I/O/Q, valid check digit; else null)
- `parseTitle(text: string): 'clean' | 'branded' | 'unknown'` (salvage, rebuilt, rebuild, flood, lemon → branded)
- `matchMake(title: string): {make: string; model: string | null; year: number | null} | null` (accepts "Mercedes-AMG", "Mercedes AMG", "AMG GT", "BMW M2/M3/M4/M5/M8/X3 M/X5 M/X6 M", "Audi RS3…RS7, RS Q8, RS e-tron GT"; `make` is one of the Settings makes spelled as in Global Constraints; `model` is the normalized model token, e.g. "911", "M3", "RS6", "Huracan", "720S", "AMG GT")
- `passesCriteria(l: RawListing, s: Settings): {ok: boolean; reason?: string}` (reasons: `dealer`, `make`, `year`, `mileage`, `price`, `title`)
- `type RawListing = { source: 'facebook' | 'craigslist'; sourceId: string; url: string; title: string; description: string; priceText: string; mileageText: string; locationText: string; photoUrls: string[]; seenAt: string; sellerType: 'private' | 'dealer' | 'unknown' }`

Criteria use what can be read: a missing year, mileage or price does not fail the listing (it goes to Get the VIN later); a value that is present and out of range fails it.

- [ ] **Step 1: Write failing tests**, including Review Focus 1–2:
```ts
expect(parsePrice('$1')).toBeNull(); expect(parsePrice('$123')).toBeNull()
expect(parsePrice('$1,450/mo')).toBeNull(); expect(parsePrice('$139,500')).toBe(139500)
expect(parsePrice('$139,500 obo')).toBe(139500)
expect(parseMileage('14k miles')).toBe(14000); expect(parseMileage('22,500 km')).toBe(13981)
expect(findVin('vin wp0ac2a99ks123456')).toBe(/* valid test VIN, uppercased */)
expect(findVin('VIN WP0AC2A9OKS123456')).toBeNull() // contains O
expect(parseTitle('rebuilt title, runs great')).toBe('branded')
expect(passesCriteria(dealerListing, S)).toEqual({ok:false, reason:'dealer'})
expect(passesCriteria(gt3_2019_14k_139500, S).ok).toBe(true)
expect(passesCriteria(m3_2014, S)).toEqual({ok:false, reason:'year'})
```
Use real valid VINs for positive cases (check digit computed).
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add listing parsing and criteria`

### Task 3: Distance from Wilmington

**Files:** Create `shared/src/distance.ts`, `shared/data/places.json`, `shared/scripts/build-places.mjs`; Test `shared/test/distance.test.ts`

**Interfaces – Produces:** `milesFromWilmington(locationText: string): number | null` (straight-line haversine × 1.2 road factor, rounded)

- [ ] **Step 1: Failing tests:** "Raleigh, NC" within 120–150; "Charlotte, NC" 190–230; "Miami, FL" > 600; "Raleigh" (no state) → null; "" → null; "raleigh, north carolina" equals "Raleigh, NC"
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**; build `places.json` with `shared/scripts/build-places.mjs` from an npm-installable, permissively licensed US place/ZIP dataset (city, state, lat, lon; one entry per `"city|st"` key, coordinates averaged); record the dataset and license in the script header
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add distance lookup`

### Task 4: Duplicates, relists, price drops

**Files:** Create `shared/src/dedupe.ts`; Test `shared/test/dedupe.test.ts`

**Interfaces – Produces:**
- `carKey(l: {vin: string | null; year: number | null; make: string; model: string | null; mileage: number | null}): string` (VIN if present, else `year|make|model|round(mileage/500)`)
- `isSameCar(a: CarLike & {price: number | null}, b: CarLike & {price: number | null}): boolean` (same VIN, or same carKey and prices within 10%)
- `isRelist(lastSeenAt: string, now: string, relistDays: number): boolean`
- `isPriceDrop(prev: number, next: number): boolean` (drop ≥ $500)

- [ ] **Step 1: Failing tests:** FB and CL posts of the same GT3 without VIN, 14,200 vs 14,400 mi, $139,500 vs $138,000 → `isSameCar` true (Review Focus 4); 13 days → not relist, 14 → relist; 139,500 → 139,200 not a drop, → 135,000 drop
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add dedupe and relist rules`

### Task 5: Database

**Files:** Create `supabase/package.json`, `supabase/migrations/001_init.sql`; Test `supabase/test/schema.test.ts` (runs the migration in PGlite, `@electric-sql/pglite`, with a small preamble that creates the `authenticated` role and `auth.uid()` stub Supabase provides)

**Tables:**
- `cars` (id, car_key unique, vin, year, make, model, trim, mileage, status `new|needs_vin|pending_value|valued|error`, alert `push|review|page|no_deal|null`, alerted_at, first_seen_at, last_seen_at, is_relist, distance_miles, title_status, retry_after)
- `posts` (id, car_id → cars, source, source_id, url, title, description, price, location_text, photo_urls jsonb, first_seen_at, last_seen_at; unique(source, source_id))
- `price_history` (post_id, price, seen_at)
- `valuations` (car_id, market_value, range_low, range_high, confidence, listings, withheld text[], max_buy, margin, raw jsonb, valued_at)
- `outcomes` (car_id unique, status `passed|contacted|bought|sold`, price_paid, sold_price, notes, updated_at)
- `settings` (id = 1, data jsonb seeded with DEFAULT_SETTINGS)
- `source_health` (source primary key, last_ok_at, last_error, paused bool, alerted bool)

RLS on: only authenticated users read/write; the Worker uses the service key.

- [ ] **Step 1: Failing test:** inserting two posts with the same (source, source_id) fails; settings row 1 exists with `localMiles = 250`; seeded settings equal `DEFAULT_SETTINGS`
- [ ] **Step 2: Run `npm test -w supabase`** → FAIL
- [ ] **Step 3: Write migration**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add database schema`

### Task 6: SpecScan client and Hendrick partner row

**Files:** Create `worker/package.json`, `worker/tsconfig.json`, `worker/wrangler.toml`, `worker/src/specscan.ts`; Test `worker/test/specscan.test.ts`; Create `docs/specscan-partner-setup.md`

**Interfaces – Produces:**
`valueCar(vin: string, mileage: number, env: {SPECSCAN_URL: string; SPECSCAN_PARTNER_KEY: string}, fetchFn?: typeof fetch): Promise<{kind: 'ok'; marketValue: number | null; low: number | null; high: number | null; confidence: Confidence; listings: number; withheld: string[]; specscanUrl: string | null; raw: unknown} | {kind: 'retry'; afterSeconds: number} | {kind: 'fatal'; error: string}>`

Mapping: `staff.withheld` non-empty → `withheld`; else `staff.confidence` lowercased (`very low` → `very_low`). 429 → `retry` with `Retry-After`. 503 → `retry` 600 s. 401/403 → `fatal`.

- [ ] **Step 1: Failing tests** with mocked fetch: ok answer mapped; withheld answer mapped; 429 `daily_cap` with `Retry-After: 3600` → `{kind:'retry', afterSeconds:3600}` (Review Focus 3); 503 → retry 600; 401 → fatal; request has `X-Partner-Key`, no `Origin`, body `{vin, mileage, plan:'sell', condition:'good'}`
- [ ] **Step 2: Run `npm test -w worker`** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Write `docs/specscan-partner-setup.md`:** run `partner_key_new('hendrick-sourcing')` in SpecScan's Supabase, set the daily cap to 50 and the monthly cap to 1,500, leave margins null, store the key with `wrangler secret put SPECSCAN_PARTNER_KEY`
- [ ] **Step 6: Commit** `add SpecScan client`

### Task 7: Ingest and valuation pipeline

**Files:** Create `worker/src/store.ts`, `worker/src/ingest.ts`, `worker/src/valuate.ts`, `worker/src/index.ts`; Test `worker/test/ingest.test.ts`, `worker/test/valuate.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6
- Produces: `interface Store` (every database read/write the Worker does) with `memoryStore()` for tests and `supabaseStore(env)` (supabase-js, service key); `POST /ingest` (header `X-Ingest-Key`, body `{listings: RawListing[]}`) → `{accepted: number; skipped: {reason: string; count: number}[]}`; cron `*/5 * * * *` runs `valuatePending(store, env, now)`

Ingest: criteria → parse → match existing car (`isSameCar`) → upsert car + post + price history → status `needs_vin` (no VIN or mileage) or `pending_value`. A new price drop or relist on an already valued car re-runs `decideAlert` without a new SpecScan call.
Valuate: up to 20 `pending_value` cars per run whose `retry_after` has passed; stop the run on the first `retry` and store `retry_after` on the remaining cars.

- [ ] **Step 1: Failing tests** (`memoryStore`): no VIN → `needs_vin`, no SpecScan call; same car from CL after FB → one car, two posts, still one alert (Review Focus 4); bad ingest key → 401; 429 on car 1 → cars stay `pending_value`, none marked `no_deal`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add ingest and valuation pipeline`

### Task 8: Alerts

**Files:** Create `worker/src/alerts.ts`; Test `worker/test/alerts.test.ts`

**Interfaces – Produces:** `sendPush(car, valuation, post, env, fetchFn?)`; `sendDailyDigest(store, env, now, fetchFn?)` (cron `0 12 * * *` UTC = 7 am Eastern, standard time); `sendHealthAlert(source, message, env, fetchFn?)`

Push format (exact):
```
{year} {make} {model} {trim} · {mileage/1000}k mi · {city} ({miles} mi)
Asking ${asking} · Max buy ${maxBuy} · Value ${value} ({confidence})
{Source} · {new|relist|price drop} {age} ago
```
URL = page link to the car; priority 1 for push alerts.

- [ ] **Step 1: Failing tests:** message text matches the format for the GT3 example; a car with `alerted_at` set is not pushed again; digest lists only `review` cars from the past 24 h; empty digest sends nothing
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** (Pushover `POST https://api.pushover.net/1/messages.json`)
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add push alerts and digest`

### Task 9: Page API and source health

**Files:** Create `worker/src/api.ts`; Test `worker/test/api.test.ts`; Create `docs/deploy-cloud.md`

**Interfaces – Produces** (all require a Supabase JWT):
- `GET /api/cars?tab=deals|needs_vin|review|all&q=`
- `PATCH /api/cars/:id/vin` `{vin, mileage?}` → validates with `findVin`, sets `pending_value`
- `PUT /api/cars/:id/outcome` `{status, price_paid?, sold_price?, notes?}`
- `GET /api/settings`, `PUT /api/settings` (rejects values outside 0–0.6 for margins)
- `POST /api/health/:source` (ingest key; `{ok: boolean; error?: 'checkpoint' | 'logged_out' | string}`), `GET /api/health`, `POST /api/health/:source/resume` (JWT)

- [ ] **Step 1: Failing tests:** no JWT → 401; invalid VIN on PATCH → 400; `checkpoint` twice → one health alert, `paused = true` (Review Focus 5); resume clears `paused` and `alerted`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Write `docs/deploy-cloud.md`:** Supabase project + migration, wrangler secrets, `wrangler deploy`, check `/api/health`
- [ ] **Step 6: Commit** `add page API and health`

### Task 10: Web page

**Files:** Create `web/` (Vite React); Test `web/test/*.test.tsx` (Vitest + Testing Library)

Tabs: Deals, Get the VIN, Review, All seen, Settings, Health. Deals row: photo, year/make/model/trim, mileage, asking, max buy, value + confidence, distance, source, time listed, badges (new / relist / price drop / title not stated / distance unknown), links to the post(s) and `specscan_url`, outcome control. Supabase email login. Hendrick brand from Global Constraints. Works on a phone screen.

- [ ] **Step 1: Failing tests:** Deals tab renders asking, max buy and a link with the post URL; Get the VIN submit calls `PATCH /api/cars/:id/vin`; Settings save sends margins
- [ ] **Step 2: Run `npm test -w web`** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS; `npm run build -w web`; add Pages deploy steps to `docs/deploy-cloud.md`
- [ ] **Step 5: Commit** `add sourcing page`

### Task 11: Scraper runner

**Files:** Create `scraper/package.json`, `scraper/src/run.ts`, `scraper/src/browser.ts`, `scraper/src/ingestClient.ts`; Test `scraper/test/run.test.ts`

**Interfaces – Produces:**
- `interface Source { name: 'facebook' | 'craigslist'; collect(page: Page, s: Settings, seen: (sourceId: string) => boolean): Promise<RawListing[]>; checkLoggedIn?(page: Page): Promise<'ok' | 'checkpoint' | 'logged_out'> }`
- `nextRunDelayMs(source: 'facebook' | 'craigslist', now: Date, rand: () => number): number` (Facebook 30–60 min inside 7:00–23:00 America/New_York, else until 7:00 + 0–20 min; Craigslist 20 min)
- `postListings(listings: RawListing[]): Promise<void>` (retries 3× with backoff, keeps a local queue file if the Worker is unreachable)

Browser: `chromium.launchPersistentContext('%LOCALAPPDATA%/sourcing/profile', {headless: false})`, one tab per source, real window.

CLI flags on `run.ts`: `--login` opens the profile on facebook.com and waits for Connor to sign in, then exits; `--save-fixtures` runs each source once and writes the raw HTML of every page it loads to `scraper/test/fixtures/live/` (git-ignored) instead of posting listings.

- [ ] **Step 1: Failing tests:** at 23:10 Eastern, FB delay lands at 7:00–7:20 the next morning; at 10:00, between 30 and 60 min; paused source (from `/api/health`) is skipped; failed post goes to the queue and is sent on the next success
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `add scraper runner`

### Task 12: Facebook Marketplace source

**Files:** Create `scraper/src/sources/facebook.ts`, `scraper/test/fixtures/fb-*.html`; Test `scraper/test/facebook.test.ts`

Saved searches: one per make (Global Constraints), Marketplace vehicles category, Wilmington location, maximum radius, min price $60,000, min year 2015, max mileage 60,000. Read result cards; open the detail page only for posts not seen before that pass card-level criteria, at most 15 detail pages per run, 4–12 s random pause between pages. Detail page gives description (VIN, title), mileage, location, and seller type.

Fixtures written here are provisional, built from Marketplace's known page structure; real pages saved from Connor's session replace them during home PC setup (Task 14), and the parser is adjusted then.

- [ ] **Step 1: Write fixture pages** (results page, detail page, checkpoint page, login page)
- [ ] **Step 2: Failing tests:** results fixture → card list with sourceId and price; detail fixture → RawListing with description and location; checkpoint fixture → `checkLoggedIn` = `checkpoint`; login fixture → `logged_out`
- [ ] **Step 3: Run** → FAIL
- [ ] **Step 4: Implement** (selectors keyed to text, aria labels and `/marketplace/item/<id>` links, not generated class names)
- [ ] **Step 5: Run** → PASS
- [ ] **Step 6: Commit** `add Facebook source`

### Task 13: Craigslist source

**Files:** Create `scraper/src/sources/craigslist.ts`, fixtures; Test `scraper/test/craigslist.test.ts`

Regions within 250 mi: wilmington, raleigh, fayetteville, greensboro, charlotte, myrtlebeach, charleston, florencesc, norfolk, outerbanks, eastnc, richmond. Search `cto` (cars & trucks by owner) with `min_price=60000`, `min_auto_year=2015`, `max_auto_miles=60000`, one query per make. Detail pages only for new posts, 3–8 s pauses. Fixtures provisional, as in Task 12.

- [ ] **Step 1: Write fixtures**
- [ ] **Step 2: Failing tests:** results fixture → cards; detail fixture → RawListing with VIN (Craigslist shows VIN in attributes when entered) and odometer
- [ ] **Step 3: Run** → FAIL
- [ ] **Step 4: Implement**
- [ ] **Step 5: Run** → PASS
- [ ] **Step 6: Commit** `add Craigslist source`

### Task 14: Home PC setup guide

**Files:** Create `docs/home-pc-setup.md`

- [ ] **Step 1:** Write setup steps: install Node LTS and Git, clone the repo, `npm ci`, `npx playwright install chromium`, `.env` (INGEST_URL, INGEST_KEY), first run with `--login` to sign into Facebook in the profile window, saving real fixture pages with `--save-fixtures`, Windows power plan set to never sleep, Task Scheduler entry to start `npm run start -w scraper` at logon and restart on failure
- [ ] **Step 2:** Write the end-to-end check: a known listing appears on the page, a VIN entered on Get the VIN gets valued, a test push reaches Connor's phone
- [ ] **Step 3: Commit** `add home PC setup guide`

---

**Not in Phase 1 (spec section 9):** eBay Motors, AutoTrader, Cars.com, enthusiast classifieds, accuracy report, teammate accounts. Craigslist outside 250 mi is also deferred; Facebook's maximum radius covers far-tier cars in Phase 1.
