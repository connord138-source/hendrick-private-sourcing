# Home PC setup (scraper)

This sets up the scraper on your Windows home PC. It opens Facebook Marketplace and Craigslist on a schedule and sends what it finds to the Worker. Commands are for PowerShell. Run one step at a time and check what you see before moving on.

## Order of setup

Do these three in order. The PC needs values from the first two.

1. **SpecScan partner key:** `docs/specscan-partner-setup.md`
2. **Cloud side (Supabase, Pushover, Worker, page):** `docs/deploy-cloud.md`. You will need the **Worker address** (`https://hendrick-sourcing.<your-subdomain>.workers.dev`) and the **ingest key** (`INGEST_KEY`) from it.
3. **This PC:** this document.

Keys never go in chat or email. Paste them only into the places named in these guides.

## Install the tools

1. Open PowerShell and install Node.js (LTS) and Git:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   winget install Git.Git
   ```

   If `winget` is not found, download and run the installers instead: https://nodejs.org (the **LTS** button) and https://git-scm.com/download/win. Accept the defaults.
2. Close PowerShell and open a new one. Check both are installed:

   ```powershell
   node --version
   git --version
   ```

   You should see a version number for each (Node 20 or higher).

## Get the code

3. Pick a folder and clone the repo:

   ```powershell
   cd $HOME
   git clone https://github.com/connord138-source/hendrick-private-sourcing
   cd hendrick-private-sourcing
   ```

   You should see a new folder `hendrick-private-sourcing`.
4. Switch to the branch you were told to use. Once the work is merged this is `main`, which you already have, so skip this step. Until then it is `phase-1`:

   ```powershell
   git checkout phase-1
   ```

   You should see `Switched to branch 'phase-1'`.
5. Install the code's packages:

   ```powershell
   npm ci
   ```

   It ends without red `npm error` lines (warnings are fine).
6. Install the browser the scraper uses:

   ```powershell
   npx playwright install chromium
   ```

   You should see a download progress bar and then the prompt again.

Use `npm.cmd` (not `npm`) for the scraper commands below. In Windows PowerShell, plain `npm` drops the `--` before a flag such as `--login`, and the scraper then starts its normal schedule instead.

## Settings file

7. Create the settings file from the template:

   ```powershell
   Copy-Item scraper\.env.example scraper\.env
   notepad scraper\.env
   ```
8. Fill in the values after the `=` signs, then save and close Notepad:
   - `INGEST_URL`: the Worker address from the cloud setup, with nothing after `.workers.dev`
   - `INGEST_KEY`: the same key you stored as the Worker secret `INGEST_KEY` (it is in your scratch note from `docs/deploy-cloud.md` step 11)
   - `FB_MARKETPLACE_BASE`: leave empty for now; step 11 sets it
   - `FB_RADIUS_KM`: leave empty. It defaults to 805 (500 miles, Marketplace's largest distance), which covers far-tier cars.
   - `DATA_DIR`: leave empty. The browser profile, queue and logs then live in `%LOCALAPPDATA%\sourcing`. Set it only if you want them elsewhere.

   `scraper\.env` is not part of the repo and must never be committed or shared.

## Sign in to Facebook

9. Start the sign-in window:

   ```powershell
   npm.cmd run start -w scraper -- --login
   ```

   A Chromium window opens on Facebook's sign-in page.
10. In that window, sign in with the Facebook account the scraper will use, and clear any security prompt. When it works the PowerShell window prints `Logged in. You can close this window.` and the browser closes. If the window closes before you finish a security prompt, run the command again and finish the prompt. (It waits up to 10 minutes. If it says `No Facebook sign-in after 10 minutes`, run the command again.)
11. Set the Marketplace city. The scraper's window closes by itself as soon as sign-in works, so use your normal browser (Chrome or Edge) signed in to the same Facebook account. Go to https://www.facebook.com/marketplace/, click the location, set it to **Wilmington, North Carolina**, and apply. Copy the address from the address bar up to and including the location part, and leave off anything after it (a `?` and what follows, or `/search...`). It looks like this (your location part may be a number instead of a name):

    ```
    https://www.facebook.com/marketplace/wilmington
    ```

    Paste it after `FB_MARKETPLACE_BASE=` in `scraper\.env` and save. The address sets the city only. The distance comes from `FB_RADIUS_KM`, which the scraper adds to every search itself, so the radius you pick in your own browser does not matter.

## Save sample pages (needed once)

The Facebook and Craigslist readers were built against sample pages. They need one tuning pass against real pages.

12. Run:

    ```powershell
    npm.cmd run start -w scraper -- --save-fixtures
    ```

    It visits each source once, saves each page it loads and posts nothing. It can take several minutes (it pauses between pages on purpose). When it ends you get the prompt back.
13. Open the folder `scraper\test\fixtures\live\` inside the repo folder. It should hold many `.html` files. Zip the folder and send the zip to the developer, and only to the developer. These pages can contain other people's listing details (names, locations, phone numbers). Do not post them anywhere else.

Wait for the developer's tuned update, then update the PC (see "Updating later") before step 14.

## First real run

14. Run every source once, this time posting to the Worker:

    ```powershell
    npm.cmd run start -w scraper -- --once
    ```

    The Chromium window opens, loads searches and closes at the end. Lines print as it goes.
15. Check:
    - The page (your Cloudflare Pages address) shows listings on the **All seen** tab.
    - The page's **Health** tab shows a recent **Last OK** time for Facebook and Craigslist.

    If a source shows a problem instead, see "When a push says Facebook needs you" and "Logs" below.

16. Check the distance. Open one of the saved search pages from the `--save-fixtures` run, or watch the scraper's own Facebook window on a search during a run. Confirm that listings from far away (Charlotte, Richmond, Atlanta) appear, not only local cars. If only local cars show, tell the developer.

## Keep the PC awake

17. Set the power plan to never sleep or hibernate while plugged in:

    ```powershell
    powercfg /change standby-timeout-ac 0
    powercfg /change hibernate-timeout-ac 0
    ```

    No output means it worked. The screen may still turn off; that is fine. Stay signed in to Windows (do not sign out).

    Windows must also sign in by itself after a restart (a Windows update or a power cut). The scraper starts only once you are signed in, so without this it stays off until someone signs in at the PC. Use one of these:
    - **netplwiz:** press Windows+R, type `netplwiz` and press Enter. Untick **Users must enter a user name and password to use this computer**, click **OK**, and enter your Windows password twice. If that box is missing, first turn off **Settings → Accounts → Sign-in options → For improved security, only allow Windows Hello sign-in for Microsoft accounts on this device**, then open `netplwiz` again.
    - **Autologon (Microsoft Sysinternals):** download it from https://learn.microsoft.com/sysinternals/downloads/autologon, run `Autologon64.exe`, enter your password and click **Enable**. It stores the password encrypted.

    Restart the PC once to check: it should reach the desktop without a password and the scraper's windows should open.

## Start automatically at sign-in

The scraper must run in your signed-in session because its browser window has to be visible (you use it to clear Facebook checks).

### Option A: PowerShell (quickest)

18. Open PowerShell in the repo folder and run this whole block:

    ```powershell
    $repo = (Get-Location).Path
    $user = "$env:USERDOMAIN\$env:USERNAME"
    $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c npm run start -w scraper" -WorkingDirectory $repo
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName "Hendrick Sourcing Scraper" -Action $action -Trigger $trigger `
      -Principal $principal -Settings $settings
    ```

    You should see a table with the task name and state `Ready`.

### Option B: Task Scheduler screens

18. Open **Task Scheduler** (Start menu) and click **Create Task** (not "Basic Task").
    - **General:** name `Hendrick Sourcing Scraper`. Select **Run only when user is logged on**. Leave **Run with highest privileges** unticked.
    - **Triggers → New:** **Begin the task:** At log on, **Specific user:** your user. Tick **Enabled**. OK.
    - **Actions → New:** **Start a program**. Program: `cmd.exe`. Arguments: `/c npm run start -w scraper`. **Start in:** the full path of the repo folder (for example `C:\Users\you\hendrick-private-sourcing`). OK.
    - **Settings:** tick **If the task fails, restart every:** `1 minute`, **Attempt to restart up to:** `999` times. Untick **Stop the task if it runs longer than**. Leave **If the task is already running** at **Do not start a new instance**.
    - OK.

### Check it

19. Start it without signing out, then look:

    ```powershell
    Start-ScheduledTask -TaskName "Hendrick Sourcing Scraper"
    ```

    A console window and the scraper's Chromium window appear. In the log (see "Logs") the newest file shows a line `scraper started: ...`. Sign out and back in once to confirm it also starts on its own.

To stop it for maintenance: `Stop-ScheduledTask -TaskName "Hendrick Sourcing Scraper"`, and close any leftover Chromium window.

## Logs

Logs are in `%LOCALAPPDATA%\sourcing\logs`, one file per day named `scraper-YYYY-MM-DD.log`:

```powershell
explorer "$env:LOCALAPPDATA\sourcing\logs"
Get-Content (Get-ChildItem "$env:LOCALAPPDATA\sourcing\logs" | Sort-Object Name | Select-Object -Last 1).FullName -Tail 50
```

When you send a problem to the developer, send the log lines, not your keys or the `.env` file.

## When a push says Facebook needs you

Facebook sometimes shows a security check or signs the account out. The scraper stops visiting Facebook and sends one push titled `Sourcing problem: facebook`.

1. Go to the PC and look at the scraper's Chromium window.
2. Clear the check (or sign in again) in that window. Do not close the window.
3. Open the page, go to the **Health** tab and press **Resume Facebook**.

Facebook stays paused until you press Resume. Craigslist keeps running meanwhile.

## When a push says a source has not reported in

If Facebook or Craigslist has not finished a good run for 3 hours, you get one push like `Craigslist has not reported in 4 hours. Check the home PC.` (Facebook is only checked between 10 am and 11 pm, because it does not run at night.)

1. Check the PC is on and signed in to Windows, and that the scraper's console window is open. If not, sign in (or run `Start-ScheduledTask -TaskName "Hendrick Sourcing Scraper"`).
2. Open the page's **Health** tab. If the source shows `no_results`, its searches came back with no listings at all, which usually means the site changed its pages. If it shows `craigslist_blocked`, Craigslist is blocking the PC; the scraper waits 2 hours and then longer between tries (up to 12 hours) until it clears.
3. Otherwise look at the newest log (see "Logs") and send the last lines to the developer.

You get one push per quiet spell. The next good run clears it.

## Updating later

```powershell
Stop-ScheduledTask -TaskName "Hendrick Sourcing Scraper"
cd $HOME\hendrick-private-sourcing
git pull
npm ci
Start-ScheduledTask -TaskName "Hendrick Sourcing Scraper"
```

If you are still on `phase-1`, `git pull` updates that branch. Once told to use `main`, run `git checkout main` first. Close any leftover Chromium window before restarting.

## End-to-end check

Do this after the first real run and the scheduled task are working.

1. **A known listing appears.** Open a Marketplace or Craigslist listing you know matches (for example a Porsche 911 over $60,000 near you). Within a scheduled run or two it appears on the page's **All seen** tab. If you cannot wait, run `npm.cmd run start -w scraper -- --once` while the scheduled task is stopped.
2. **A VIN gets valued.** On the page open **Get the VIN**, pick a listing that needs one, enter a real VIN and save. Within about 5 minutes (the Worker checks every five minutes) the car shows a value. If it stays unvalued, look at the **Health** tab's SpecScan row.
3. **A push reaches the phone.** Either use the **Send Notification** form on https://pushover.net, or run this with your values typed in (not saved anywhere):

   ```powershell
   Invoke-RestMethod -Method Post -Uri https://api.pushover.net/1/messages.json -Body @{
     token = Read-Host "Pushover API token"
     user  = Read-Host "Pushover user key"
     message = "Hendrick Sourcing test"
   }
   ```

   You should see `status 1`, and the phone shows the message within seconds. Use the same API token and user key the Worker has.

## Known limits

- The Facebook and Craigslist readers were built against sample pages. They need one tuning pass after you send the saved pages (steps 12 and 13). Until then they may miss listings or fields.
- The Facebook distance setting (`radius` in the search address) is unconfirmed until the far-listings check after the first `--once` run.
- Facebook pausing on a security check is expected from time to time. It needs you (see above).
- Craigslist can block the PC's internet address for a while if it sees too many requests. The Health tab shows it; it usually clears on its own. The scraper waits 2 hours after a block, doubling up to 12 hours while it lasts. Do not retry in a loop.
