# Deploy the cloud side (Supabase + Cloudflare Worker)

Run these once, in order, on your PC. The commands are for PowerShell; run them from the repo folder unless a step says otherwise. Keep a scratch note open for the values you copy. Do not save it in the repo.

## Supabase

1. Go to https://supabase.com, sign in, and click **New project**. Pick a name (for example `hendrick-sourcing`), a strong database password and the region closest to you (US East). Wait until the project shows as ready.
2. Open **SQL Editor**, then **New query**. Paste the whole of `supabase/migrations/001_init.sql` and click **Run**. It should finish with "Success. No rows returned".
3. Open a new query, paste the whole of `supabase/migrations/002_specscan_health.sql` and click **Run**.
4. Open a new query, paste the whole of `supabase/migrations/003_lock_tables.sql` and click **Run**. This locks every table so that only the Worker can read or write it.
5. Open **Table Editor** and check that these tables exist: `cars`, `posts`, `price_history`, `valuations`, `outcomes`, `settings`, `source_health`. The `settings` table has one row.
6. Open **Authentication → Users → Add user → Create new user**. Enter your work email and a password, and tick **Auto Confirm User**. This is the login for the page.
7. Required: open **Authentication → Sign In / Providers** and turn off **Allow new users to sign up**, then save. Do not skip this step. The anon key is public inside the page, so with sign-ups on anyone could create an account.

   Two things protect the data:
   - The locked tables from step 4 mean nobody can read or change them through Supabase directly. Only the Worker can.
   - The Worker's `ALLOWED_EMAILS` check (step 16) means only your confirmed email can use the page.
8. Open **Project Settings → API** (or **API Keys**) and copy three values into your scratch note:
   - **Project URL** (`https://<ref>.supabase.co`) → `SUPABASE_URL`
   - **anon / publishable key** → `SUPABASE_ANON_KEY`
   - **service_role / secret key** → `SUPABASE_SERVICE_KEY`. This one can read and change everything. Never put it in the page, the repo or chat.

## Pushover

9. Install the Pushover app on your phone and sign in. At https://pushover.net, copy **Your User Key** → `PUSHOVER_USER`.
10. On pushover.net, click **Create an Application/API Token**, name it `Hendrick Sourcing`, and copy the **API Token** → `PUSHOVER_TOKEN`.

## Ingest key

11. Make a random key that the home PC scraper uses to talk to the Worker:

    ```powershell
    $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''
    ```

    (On a Mac or Linux: `openssl rand -hex 32`.) Copy the 64-character result → `INGEST_KEY`. You will also put it in the scraper's `.env` (see `docs/home-pc-setup.md`).

## SpecScan key

12. If you do not have the Hendrick partner key yet, follow `docs/specscan-partner-setup.md` steps 1–5 → `SPECSCAN_PARTNER_KEY`.

## Cloudflare Worker

13. Open PowerShell in the repo's `worker` folder:

    ```powershell
    cd worker
    npx wrangler login
    ```

    A browser window opens. Sign in to Cloudflare and click **Allow**.
14. Store each secret. Run each line and paste the value when asked:

    ```powershell
    npx wrangler secret put SUPABASE_SERVICE_KEY
    npx wrangler secret put SUPABASE_ANON_KEY
    npx wrangler secret put SPECSCAN_PARTNER_KEY
    npx wrangler secret put INGEST_KEY
    npx wrangler secret put PUSHOVER_TOKEN
    npx wrangler secret put PUSHOVER_USER
    ```

    The first one may ask to create the Worker `hendrick-sourcing`. Answer yes.
15. Open `worker/wrangler.toml` and replace the placeholders under `[vars]`:
    - `SUPABASE_URL`: the Project URL from step 8, no trailing slash
    - `SPECSCAN_URL`: SpecScan's backend base URL, no trailing slash
    - `PAGE_URL`: the page's address on Cloudflare Pages, no trailing slash. If the page is not deployed yet, use the address it will have (`https://<project>.pages.dev`) and deploy again once it is live.
16. Still in `[vars]`, set `ALLOWED_EMAILS` to the email from step 6. To add someone later, separate emails with commas: `"you@hendrickauto.com,other@hendrickauto.com"`.
17. Deploy:

    ```powershell
    npx wrangler deploy
    ```

    Copy the Worker address it prints (`https://hendrick-sourcing.<your-subdomain>.workers.dev`) → `WORKER_URL`.

## Smoke checks

These are the first time the Worker talks to the real Supabase. In particular, the Supabase `.or(...)` and `.in(...)` filters used for duplicate matching, the valuation queue and the page search have only been tested against an in-memory copy, so these checks are where any problem with them shows up.

18. In a second PowerShell window, watch the Worker's log while you test:

    ```powershell
    cd worker
    npx wrangler tail
    ```

19. Back in the first window, set two variables:

    ```powershell
    $W = "https://hendrick-sourcing.<your-subdomain>.workers.dev"
    $K = "<your INGEST_KEY>"
    ```

20. Send one sample listing. It has no VIN, so no SpecScan call is made:

    ```powershell
    $listing = @{
      source = "craigslist"; sourceId = "smoke-test-1"; url = "https://example.com/smoke-test-1"
      title = "2019 Porsche 911 GT3"; description = "Clean title. 14,000 miles. Smoke test, delete me."
      priceText = "`$160,000"; mileageText = ""; locationText = "Raleigh, NC"; photoUrls = @()
      seenAt = (Get-Date).ToUniversalTime().ToString("o"); sellerType = "private"
    }
    Invoke-RestMethod -Method Post -Uri "$W/ingest" -Headers @{ "X-Ingest-Key" = $K } `
      -ContentType "application/json" -Body (@{ listings = @($listing) } | ConvertTo-Json -Depth 5)
    ```

    Expected: `accepted` is `1` and `skipped` is empty.
21. In Supabase **Table Editor → cars**, check there is one row: Porsche 911, year 2019, mileage 14000, status `needs_vin`. **posts** has one row with `source_id` `smoke-test-1`.
22. Send the same command from step 20 again. Expected: `accepted` is `1`, and there is still only one car and one post (the listing was matched, not duplicated).
23. Check health and counts:

    ```powershell
    Invoke-RestMethod -Uri "$W/api/health" -Headers @{ "X-Ingest-Key" = $K } | ConvertTo-Json -Depth 5
    ```

    Expected: three sources (facebook, craigslist, specscan) and `counts` with `needs_vin` = 1. A wrong key gives an error (401) instead.
24. Wait for the next five-minute cron and check the `wrangler tail` window: no lines starting with `cron:` or `supabase:`.
25. Delete the test car: **Table Editor → cars**, select the smoke-test row, **Delete**. Its post goes with it.
26. If anything fails, copy the error from the `wrangler tail` window and send it to the developer. Never send the keys.

## Later changes

- Changed a value in `wrangler.toml`: run `npx wrangler deploy` again.
- Changed a secret: run `npx wrangler secret put <NAME>` again. It takes effect without a redeploy.

## Web page

The page is a static site on Cloudflare Pages. It talks only to the Worker, using your Supabase sign-in. Do these after the Worker is deployed and you have `WORKER_URL`.

1. Push the repo to GitHub if it is not there yet.
2. In the Cloudflare dashboard open **Workers & Pages → Create → Pages → Connect to Git**. Pick the `hendrick-private-sourcing` repository and the branch you deploy from.
3. Set up the build:
   - **Framework preset:** None
   - **Build command:** `npm run build -w web`
   - **Build output directory:** `web/dist`
   - **Root directory:** leave empty (the repo root)
4. Under **Environment variables (advanced)**, add these three for **Production** (and for **Preview** too if you want preview builds to work):
   - `VITE_API_URL` = `WORKER_URL`, no trailing slash
   - `VITE_SUPABASE_URL` = `SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY` = `SUPABASE_ANON_KEY` (the anon / publishable key, never the service_role key)
5. If the build log complains about the Node version, add one more variable, `NODE_VERSION` = `20`, and retry the deployment.
6. Click **Save and Deploy**. When it finishes, copy the address it shows (`https://<project>.pages.dev`) → `PAGE_URL`.
7. Open `worker/wrangler.toml` and set `PAGE_URL` under `[vars]` to that address, no trailing slash. Then deploy the Worker again so it accepts calls from the page and puts the right link in push alerts:

   ```powershell
   cd worker
   npx wrangler deploy
   cd ..
   ```

8. Open `PAGE_URL` on your phone and sign in with the email and password from step 6 of the Supabase section. The Deals tab should load (it may be empty). If it says it can't reach the server, check that `VITE_API_URL` and the Worker's `PAGE_URL` match the real addresses, then redeploy the one you changed.
9. Changing an environment variable on Pages takes effect only after a new deployment: **Deployments → … → Retry deployment**.

To try the page on your PC (optional): copy `web/.env.example` to `web/.env.local`, fill in the three values, and run `npm run dev -w web`. The Worker only answers pages served from `PAGE_URL`, so this works only while the Worker's `PAGE_URL` is `http://localhost:5173`. Set it back to the Pages address and redeploy the Worker when you are done.
