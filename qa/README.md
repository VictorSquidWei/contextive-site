# /predict UI QA suite

One assertion per contract, run against a real browser. `harness.js` is the
runner (generic); `predict.suites.js` holds the /predict checks.

## Run

```sh
npm --prefix qa ci
npx --prefix qa playwright install chromium

# a deployment (gate included). Credentials come from the environment only.
TARGET=https://contextive.info HTTP_USER=... HTTP_PASS=... \
  SUITES=./predict.suites.js node qa/harness.js

# local build: API calls are relayed from Node because the API's CORS
# allowlist has no localhost; the gate suite skips (no Vercel middleware)
npm run build && npx vite preview --port 4173 &
TARGET=http://127.0.0.1:4173 SUITES=./predict.suites.js node qa/harness.js
```

Options: `--only=coin-sol,stale` (prefix match), `--json=out.json`,
`SHOTS=/dir` (full-page screenshots from the a11y suites), `--headed`.
A full run takes 4–8 minutes, most of it waiting on the API rate window.

The package lives in `qa/` so the app's install (and Vercel's build) never
pulls in a browser.

## Suites

| Suite | What it pins |
|---|---|
| gate | 401 + `WWW-Authenticate: Basic` without or with wrong credentials on /predict, /predict/sol, /predict/sfm; 200 + `no-store` with them; home stays public; the password is absent from the HTML and every JS bundle |
| index | one row per `/coins` entry, name, link, status chip (Live / Research), call columns are horizons the coin serves, no Unavailable / Delayed while the API is fresh, lede range |
| coin-pepe, coin-sol, coin-doge, coin-ada | API `as_of` fresh against the clock; heading; Live badge; model label equals the selected call's `model` and follows the selection; price within 2% of `/live`; sentiment score; PEPE: no horizon-range tabs and exactly 1h–24h; others: tabs equal horizon_meta groups, each tab's toggle and strip equal that group's horizons, one pressed tab; badge iff `horizon_meta.badge` (when it is a boolean), caveat text, "no edge, base rate" for climatology; track record opens on Live and every listed call exists as a live, non-stub row in `/history`; Warming up notice iff scorecard `warming_up`, warm-up bar shows `n_days`; full-screen open / focus / Esc / focus return / double Esc / Back / close button / All horizons; coin switcher `aria-current` |
| deep-link | `/predict/sol#chart` opens the dialog; Esc stays on the coin |
| research | SafeMoon: heading without "predicted live", Research only badge, no forecast strip, no model label, liquidity note |
| stale | `/live` rewritten to a 2-hour-old `as_of`: the coin page and the index row read Delayed |
| routing | `/predict/SOL`, `/predict/nope`, `/predict?coin=doge`, `/predict#chart` land where they should (API blocked: URL-only) |
| budget | counted on the first load only (requests that start before the first 15 s /live poll): API calls send only safelisted headers (no CORS preflight); SOL = 7 + one `/history` per horizon GETs; index = 1 + 2 per coin; on a mismatch every API request is printed with its start time |
| a11y-phone, a11y-desktop | 390 and 1440 px on /predict, pepe, sol, sfm: no horizontal overflow, status bar one line, WCAG 2.5.8 target size (24px or spaced), axe color-contrast / button-name / link-name / ARIA rules |
| footer | at 390, 768 and 1440 px on /predict: four channel cards, each URL breaks only after `/` or `.` (per-character line positions from a Range), and stays inside its card |
| console | no console errors, no page errors, no failed or ≥400 requests across the whole run |

Expected values are read from the API in Node at run time (`/coins`
horizon_meta, `/live`, `/scorecard`, `/history`), never hardcoded here.

## Baseline

| Target | Checks | Pass | Fail | Skip |
|---|---|---|---|---|
| production `main` b65abbd, before this branch (Dec 20 2026) | 321 | 295 | 25 | 1 |
| local build of this branch (gate skips: no middleware) | 311 | 309 | 0 | 2 |

The 25 production failures are the five defects fixed on this branch: model
label (13), stale snapshot (2), preflight header (2), contrast (8). The
horizon_meta grouping fix is latent (meta and suffixes agree today) and is
caught by `QA_MUTATE=group`.

## Rules learned

- Pace on the API's own `x-ratelimit-remaining` / `x-ratelimit-reset`. The suite
  shares the 120/min per-IP bucket with the pages it opens; a 429 mid-run is a
  harness fault, not a finding.
- Read small-caps text with `textContent`: `innerText` applies
  `text-transform` and reports "LIVE" and an upper-cased model id.
- The track record has two tables with `th[scope=row]` (calls and the
  per-horizon scorecard). Select the calls table by its caption.
- `horizon_meta.badge` is `true`/`false` for Family S and `null` for the main
  family, where the held-out rule (unit-tested) decides. Only assert booleans.
- Playwright routes: the last registered wins. A doctoring route must be added
  after the relay route or it never runs (this hid a mutation once).
- Playwright's `allHeaders()` includes browser-set headers (`accept-encoding`,
  `cache-control`, `pragma`, `priority`); only page-set ones force a preflight.
- Scroll a control to the centre before hit-testing it: the sticky nav and
  status bar cover anything scrolled to the top edge.

## Self-test

`QA_MUTATE=badge` or `QA_MUTATE=group` with `--only=coin-sol` feeds the page a
doctored `/coins`. The horizon_meta checks must fail; if they pass, a check has
gone blind.
