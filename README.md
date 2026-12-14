# Option Buyer Screen (mobile web app)

A GitHub Action downloads NSE bhavcopies every weekday evening (20:00 IST), runs the screen and publishes a phone-friendly page on GitHub Pages. Install it on your home screen like an app.

## Setup (about 10 minutes, no coding)
1. On github.com create a **public** repository (for example `option-screen`). Public repos get free Actions and Pages.
2. Upload everything in this folder, keeping the structure. Hidden folder `.github` matters: if the web uploader skips it, create the file `.github/workflows/screen.yml` with "Add file → Create new file" and paste the contents.
3. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
4. **Actions** tab → "Nightly option screen" → **Run workflow**. The first run downloads about 60 sessions and takes several minutes.
5. When it finishes, open `https://<your-username>.github.io/<repo-name>/` on your phone.
   - Android Chrome: menu → Install app.
   - iPhone Safari: Share → Add to Home Screen.

Your watchlist, filters and catalysts are saved in your phone's browser only.

## Live scorecard (nightly)
Every night the job logs what the screen suggests (single options and debit spreads, 2/3 signals or better) before the outcome is known, then follows each for 10 sessions. Results appear on the Backtest tab under "Live scorecard", about two weeks after the first night. The job saves its log in `log/scorecard-state.json` in the repo, so don't delete that file.

## Option backtest (weekly)
**Actions → Weekly option backtest → Run workflow** runs once now and then every Sunday. It downloads about 250 sessions, simulates buying the suggested single options and debit spreads with execution costs, and saves `docs/backtest.json` to the repo. The Backtest tab reads it after the next nightly run. The first run takes a long time.

## If NSE blocks the download from GitHub
The run fails with a message about the inbox. Download the two files per day yourself (F&O UDiFF zip and `sec_bhavdata_full` csv, 21+ sessions), upload them to the `inbox/` folder in the repo, and run the workflow again. They are read from there.

## Settings
`SESSIONS` in `.github/workflows/screen.yml` (default 60). More sessions give a better backtest and IV rank.

## Test locally
`node scripts/screen.mjs --local path/to/folder` (Node 20+), then serve `docs/` with any static server.

Screening aid only, not investment advice.
