# Private Party Sourcing Tool – Design

Owner: Connor, Hendrick Automotive Group (Wilmington, NC)
Status: approved by Connor, 2026-12-18

## 1. Intent

Find high-end vehicles listed by private sellers, early, and tell Connor which ones are worth buying for inventory and at what price. The advantage is buying cars before they reach auction, where every dealer sees them. Speed matters more than catching every listing.

Success: a steady stream of private-party cars bought below SpecScan value with the target gross intact, found before other dealers reach the seller.

## 2. Goals, non-goals, anti-goals

Goals
- Watch the main private-party sources on a schedule and catch new listings, relists and price drops
- Value each listing with SpecScan and compare the asking price with a max buy price
- Send a push alert for good deals and show every candidate on a web page with a link to the original post
- Log outcomes (bought, price paid, sold price) so SpecScan's accuracy and the deal formula can be checked

Non-goals (for now)
- Messaging sellers automatically. Connor contacts sellers himself.
- Valuing listings without a VIN
- Dealer listings and auctions
- Teammate accounts (designed for, not built)

Anti-goals
- Getting Connor's Facebook account restricted through aggressive scraping
- A flood of alerts that trains him to ignore them
- Changes to SpecScan that move any valuation

## 3. What it looks for

- Makes: Porsche, Ferrari, Lamborghini, McLaren, Mercedes-AMG, BMW M, Audi RS (the SpecScan makes)
- Model year 2015+, under 60,000 miles, asking $60,000+
- Private sellers only
- Title: clean, or not stated (flagged). Salvage, rebuilt and flood titles are excluded.

All of these are settings on the page, not hard-coded.

## 4. Sources

| Source | How | Phase |
|---|---|---|
| Facebook Marketplace | Scraper computer, Connor's logged-in Chrome | 1 |
| Craigslist | Scraper computer | 1 |
| eBay Motors | Official API from the cloud | 2 |
| AutoTrader (private seller filter) | Scraper computer | 2 |
| Cars.com (private seller filter) | Scraper computer | 2 |
| Enthusiast classifieds (Rennlist, others) | Scraper computer | 3 |

Facebook rules, to protect the account: saved searches only, checked every 30 to 60 minutes with random timing, 7am to 11pm, no bulk page loads, no automated messages. If Facebook shows a checkpoint or login prompt, the scraper stops Facebook and sends Connor a push alert.

## 5. Valuation

- Listing has a VIN and mileage: call SpecScan `POST /v1/partner/value` with a Hendrick partner key, condition `good`, plan `sell`. Use the `staff` block (market_value, range, confidence, listings, withheld). The built-in partner estimate is not used, because recon and transport are fixed dollars.
- Listing lacks a VIN or mileage: no SpecScan call. It goes to the **Get the VIN** list. When Connor enters the VIN (and mileage if missing), it is valued and run through the same rules.
- SpecScan backend: no code changes. One new partner_sites row for Hendrick with daily and monthly caps (starting at 50 a day, adjusted after the first weeks of real volume). Repeats and relists of the same car are answered from SpecScan's reuse cache.

## 6. Deal rules

- Margin by SpecScan value: 20% under $75k, 15% from $75k to $150k, 10% over $150k
- Max buy = value × (1 − margin) − $3,000 (recon + transport)
- Within ~250 miles of Wilmington: alert when asking ≤ max buy × 1.05
- Farther away: alert only when asking ≤ max buy × 0.90
- Confidence: high → push alert; low → daily review list; very low or withheld → shown on the page, no alert
- New listings, relists and price drops sort to the top

All numbers are settings on the page.

## 7. What Connor sees

Push alert (Pushover):
```
2019 Porsche 911 GT3 · 14k mi · Raleigh (130 mi)
Asking $139,500 · Max buy $142,800 · Value $171,000 (high)
Facebook · new 22 min ago
```
Tapping it opens the car on the page.

Web page:
- **Deals:** cars that pass the rules, newest first, with asking price, max buy, value, confidence, distance, source, how long it has been listed, and a link to the original post and the SpecScan report
- **Get the VIN:** listings missing a VIN or mileage, with a box to enter them
- **Review:** low-confidence values
- **All seen:** everything collected, searchable
- **Settings:** makes, filters, margins, distance tiers, alert rules
- **Outcome on each car:** passed / contacted / bought (price paid) / sold (sale price)
- **Health:** last successful run per source and any errors

## 8. How it is built

Approaches considered
- **A. Cloud app plus a scraper on an always-on computer (chosen).** Scraping from a residential or business connection in a real browser is the least likely to be blocked or flagged, and the page works anywhere and is ready for teammates.
- B. Everything on one computer. Simplest, but the page is stuck on one network and hard to share.
- C. Chrome extension for Facebook. Lowest risk but only runs while Connor's Chrome is open, so overnight listings are missed.

Parts
- **Scraper computer:** Connor's home PC, always on. Node + Playwright driving a persistent Chrome profile logged into Connor's Facebook. Sends listings to the cloud over HTTPS with a secret key.
- **Cloud:** Cloudflare Worker (ingest, valuation calls, deal rules, alerts) + Supabase Postgres (listings, price history, valuations, outcomes, settings) + Cloudflare Pages (React page) + Supabase Auth (one user now, teammates later).
- **Alerts:** Pushover.

Duplicates and relists: a listing is keyed by source + post ID. The same car across sites or reposts is matched by VIN, or by year + model + mileage within 500 + similar price + photo hash. A car that reappears after 14+ days gone counts as a relist. Every price seen is kept, so price drops show.

Limit: "not listed for some time" can only be detected for cars the tool has seen before, so relist detection improves the longer it runs.

## 9. Phases

1. Facebook + Craigslist, valuation, deal rules, push alerts, page with Deals / Get the VIN / Review / outcomes
2. eBay Motors, AutoTrader, Cars.com
3. Enthusiast classifieds, accuracy report (alert value vs price paid vs sold), teammate accounts

## 10. Calls made by Claude (check these)

- Pushover over ntfy (private by default, reliable on iPhone, one-time fee)
- SpecScan condition defaults to "good"
- Starting SpecScan cap of 50 valuations a day
- Facebook schedule (30–60 min, 7am–11pm)
- Missing mileage goes to Get the VIN alongside missing VIN
- Unstated title is allowed but flagged
- 250-mile local tier, 10% extra discount for far-away cars
- Phase order above

## 11. Left to the builder

Scraper selectors per site, database schema details, page styling (Hendrick brand standards), photo-hash method, retry and backoff details.

## 12. Answers from Connor

- Scraper computer: Connor's home PC (must be set to never sleep)
- Pushover: Connor is creating the account
- Facebook saved searches: approved to create them from section 3
