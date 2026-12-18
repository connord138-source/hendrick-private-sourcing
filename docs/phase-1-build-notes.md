# Phase 1 build notes

Branch `phase-1` of connord138-source/hendrick-private-sourcing. All suites pass: shared 64, supabase 12, worker 139, web 13, scraper 103. Typechecks are clean and the web page builds.

## Decisions made during the build (and what each costs if wrong)

- **SpecScan confidence.** "high" or "medium" sends a push. "low" goes to the daily review. Anything else shows on the page only. A car SpecScan valued but held back by its own checks goes to the daily review. Cost if wrong: alert volume differs.
- **SpecScan "rule_not_set" / "no_acquisition_base" are ignored.** They are about SpecScan's dealer estimate, and the tool leaves dealer margins blank on purpose. Cost: none known.
- **Duplicate detection.** Cars match on VIN, or on year, make and model with mileage within 500 and price within 10%. A post with a VIN can match one without. Cost: a missed or extra merge.
- **A cheaper second post of the same car (by $500 or more) counts as a price drop** and can push again. Cost: an extra push when one site undercuts the other.
- **Listings with no real price are not valued** until a price appears (status "new", shown under All seen). Entering a VIN by hand still queues that car for valuation. Cost: a few cars wait for a price.
- **Previously seen listings are re-sent from search results every run** (no detail page), so price drops and relists register. A listing the Worker accepted is never downgraded to rejected.
- **Stored text is never wiped.** A re-send never erases stored text, photos or price, and never erases a known VIN, mileage or title status.
- **SpecScan errors.**
  - A refused key or a setup error stops valuation and sends one alert.
  - A single car SpecScan can't value waits 24 hours, so it alerts at most once a day.
  - Cars with an invalid VIN are retried daily.
- **Push delivery.** A failed push is retried by the 5-minute cron. Pushes under 2 minutes old are left to the immediate sender, so nothing sends twice.
- **The daily digest fits Pushover's 1024-character limit** and links to the Review tab.
- **Quiet-source alert.** If Facebook or Craigslist hasn't reported in 3 hours, one push goes out. Facebook is only checked 10:00–23:00 Eastern. A source returning zero results also counts as a problem.
- **Craigslist block.** When Craigslist blocks the IP, the scraper backs off for 2 hours, doubling up to 12 hours.
- **Facebook pacing.** Every page load is preceded by a 4–12 second pause. There are at most 15 detail pages a run, and the search radius is `FB_RADIUS_KM` (default 805 km, about 500 miles; the parameter name is unconfirmed until the first live check).
- **Supabase tables are locked to the Worker.** The page signs in with Supabase, then talks only to the Worker, which checks `ALLOWED_EMAILS` (a secret). Public sign-ups must be turned off.
- **Margins must be 1%–60%.** A blank Settings field can't be saved.
- **The Facebook and Craigslist readers were built against sample pages.** They need one tuning pass using real pages saved from the home PC (`--save-fixtures`).
- **Deploys and account setup were not done here.** They are written up in `docs/specscan-partner-setup.md`, `docs/deploy-cloud.md` and `docs/home-pc-setup.md`.

## Not in Phase 1

- Catching price drops on older listings. Today the tool only sees a listing while it is near the top of the newest-first search, which is roughly its first few days. Catching later drops means re-checking older listings, which adds Facebook page loads.
- eBay Motors, AutoTrader, Cars.com, enthusiast classifieds, an accuracy report, and teammate accounts.

## Known small issues left for later

- **Text parsing.** Description fallbacks can misread "warranty to 100,000 miles" as mileage or "bought new in 2008" as the year. "Rebuilt engine" or "never been in a flood" can mark a clean title as branded. VINs written with spaces or dashes are missed.
- **Distance.** "Raleigh, NC, 27601" and "St./Saint" spellings don't resolve. Craigslist "nearby area" posts take the searched region's city. An unknown distance counts as local.
- **Facebook reader** (to settle during tuning):
  - A checkpoint served on a listing page without a redirect isn't caught until the next search.
  - The dealer scan may read past the seller block.
- **Car detail page.** A car opened from a push link must be among the 200 newest cars. A `GET /api/cars/:id` route would remove that limit.
- **First deploy.** Expect one "Craigslist has not reported yet" push until the home PC is running, and one for Facebook after 10:00.
- **Narrow duplicate-push races:**
  - two health reports arriving at the same moment;
  - a VIN entered on a car with an unsent push.
- **Housekeeping:**
  - Logs and the seen-store prune slowly or not at all.
  - The offline queue isn't capped.
  - The unsent-push query reads the 50 newest candidates.
