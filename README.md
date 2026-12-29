# @parttimeklselangor — IG Story & Threads posting pipeline (Project 5)

Reads the **PartTimeKLSelangor — Daily Posting Queue** Google Sheet, renders 9:16 (1080x1920) job cards in 3 rotating themes (Dark / Light / Navy), and publishes through the **official** Meta APIs only:

- **IG Story** — Instagram Graph API v21.0 (Class A + Class B)
- **Threads** — Threads API v1.0 (graph.threads.net) — **Class A only**. Class B is hard-blocked from Threads even if the row says YES. Story cards and Threads posts for both classes use the **KL/SELANGOR JOB INTEL** badge.

Runs on GitHub Actions for free (13 hourly slots, 9:00 AM–9:00 PM MYT). No paid services.

## Files
| File | Purpose |
|---|---|
| `post.mjs` | Main pipeline (`--dry` = render + print payloads only, no git, no Meta calls) |
| `templates/{dark,light,navy}.html` + `templates/common.js` | Dynamic cards for Class A & B, 240px top/bottom safe zones, auto-fit scaling |
| `assets/fonts/` | Bundled Montserrat, Plus Jakarta Sans, Noto Sans SC (GB subset) — identical rendering on GitHub runners |
| `assets/logo.svg`, `assets/logo-white.svg` | Logos |
| `state.json` | Dedup map (`posted[jobId].ig / .threads`) + `lastThemeIndex` for Auto rotation (dark → light → navy) |
| `safety_stop.json` | Circuit breaker lock (`"stopped": true` halts every run) |
| `refresh_threads_token.mjs` | Refreshes the 60-day Threads token |
| `.github/workflows/publish.yml` | Staggered schedule + manual run |

## One-time setup
1. **Repo must be Public** — Meta downloads the Story PNG from `raw.githubusercontent.com`. Tokens are never in the code; they live only in GitHub Secrets.
2. **GitHub Secrets** (Settings → Secrets and variables → Actions):
   - `IG_USER_ID` — numeric Instagram Business ID of @parttimeklselangor
   - `IG_ACCESS_TOKEN` — long-lived Page token
   - `THREADS_USER_ID` — numeric Threads user ID (optional until Threads is ready)
   - `THREADS_ACCESS_TOKEN` — long-lived Threads token (optional until Threads is ready)
   - If the Threads secrets are missing, Threads is skipped gracefully and IG Stories still post.
3. **Google Sheet access**: open the queue sheet → **Share** → General access → **Anyone with the link: Viewer**. The bot reads it via CSV export (no login). Sheet ID defaults to `1Bmq2zk-Le97JLmLEBUVinHV3ScBVosPGnwr481ex0kI` (override with `SHEET_ID`).
4. Enable the workflow under the **Actions** tab if GitHub asks.

## Queue rules (sheet)
- Only rows with **Status = `Ready`** are considered. `Sample (do not post)`, `Posted`, `Skipped`, and any **Job ID starting with `SAMPLE`** are skipped.
- **Post Date** must be today or yesterday (MYT). Change with `MAX_AGE_DAYS`.
- `Publish IG Story?` = NO skips the Story. `Publish Threads?` = YES posts to Threads only when Class = A.
- `Theme` = Auto rotates dark → light → navy; or force `Navy` / `Dark` / `Light`.
- Blacklisted scam phrases (easy money, guaranteed income, deposit fee, 刷单, crypto, MLM, loans, etc.) → row skipped as `NEEDS_REVIEW`.
- Because the bot reads the sheet read-only, dedup is kept in `state.json` (a job is never posted twice even if its Status stays `Ready`). Update `IG Story Posted At` / `Threads Posted At` manually if you want the sheet to show it.

## Schedule & slots
- Cron `0 1-13 * * *` (UTC) = hourly 9:00 AM–9:00 PM MYT.
- **Off-peak** (9:00–11:59, 14:00–17:59 MYT): Class B first, then Class A.
- **Peak** (12:00–13:59, 18:00–21:59 MYT): Class A first, then Class B.
- `MAX_PER_RUN` = 2 by default (max 3). Stories are spaced by a random 45–90 s gap (`STORY_GAP_MIN_MS` / `STORY_GAP_MAX_MS`). 13 slots × 2 = up to 26 Stories/day.
- Manual run: Actions → *Publish @parttimeklselangor* → **Run workflow** (choose dry run / slot mode).

## Meta safety circuit breaker
The run stops immediately (no retry) and writes `safety_stop.json` + prints the `🚨 URGENT — META SAFETY STOP` alert when:
- Meta returns error code **4, 17, 32 or 613**, or
- the error text contains *Action Blocked, restricted, Suspicious, Checkpoint, Spam, Community Standards, Try again later, unusual, captcha, rate limit*, or
- **2 consecutive publish failures** happen.

While `safety_stop.json` has `"stopped": true`, every scheduled run exits without posting.

**Reset (only after Jonathan or Salimah replies `确认安全，恢复执行`):** edit `safety_stop.json` in GitHub and set it to
```json
{ "stopped": false }
```
then commit.

## Local testing
```bash
npm install
npx playwright install chromium
CSV_FILE=test/queue-test.csv SLOT_MODE=all MAX_PER_RUN=3 node post.mjs --dry
# reads the live Google Sheet instead when CSV_FILE is not set:
node post.mjs --dry
```
Dry-run PNGs go to `out/`.

## Threads token refresh (~every 45 days)
```bash
THREADS_ACCESS_TOKEN=<current token> node refresh_threads_token.mjs
```
Copy `refreshed_threads_token.txt` into the `THREADS_ACCESS_TOKEN` secret, then delete the file.
