/* Contextive /predict: per-control and per-contract checks.

   Run it (from the repo root, after `npm --prefix qa ci && npx --prefix qa playwright install chromium`):
     TARGET=https://contextive.info HTTP_USER=... HTTP_PASS=... \
       SUITES=./predict.suites.js node qa/harness.js

   Expectations come from the live API (/coins horizon_meta, /live, /scorecard,
   /history), fetched here in Node, never from constants in this file: the
   product contract is that the page is driven by the API, so the test is too.

   The API allows 120 requests a minute per IP and the suite shares that bucket
   with the pages it opens, so every page load is paced on the API's own
   x-ratelimit headers (see pace()). A 429 during a run is a harness fault, not
   a finding, unless a suite is measuring the request budget on purpose. */

const fs = require("fs");
const path = require("path");

const API = process.env.API || "https://api.contextive.info/v1/predict";
const API_ORIGIN = new URL(API).origin;
const SHOTS = process.env.SHOTS || ""; // e.g. /tmp/ui_audit/after: screenshots per page and viewport
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 1000 };
/* Same rule as the page's LIVE_STALE_MS: a snapshot older than this is not live. */
const STALE_MS = 10 * 60_000;
/* Local runs (TARGET=http://127.0.0.1:4173 after `vite build && vite preview`):
   the API's CORS allowlist does not include localhost, so API calls are relayed
   from Node with the CORS header added. Off for any non-local target. */
const RELAY = /^http:\/\/(127\.0\.0\.1|localhost)/.test(process.env.TARGET || "");

/* ------------------------------------------------------------ rate pacing */
const rl = { remaining: null, reset: 0 };
function noteRate(h) {
  const rem = Number(h["x-ratelimit-remaining"]);
  const reset = Number(h["x-ratelimit-reset"]);
  if (Number.isFinite(rem)) rl.remaining = rem;
  if (Number.isFinite(reset)) rl.reset = reset;
}
async function pace(need) {
  const waitMs = rl.reset * 1000 - Date.now() + 1500;
  if (rl.remaining != null && rl.remaining < need && waitMs > 0) {
    console.log("  \x1b[2m… waiting " + Math.ceil(waitMs / 1000) + "s for the API rate window\x1b[0m");
    await new Promise((r) => setTimeout(r, waitMs));
    rl.remaining = null;
  }
}
const PAGE_COST = 50; // a coin page before the preflight fix cost ~40 calls

/* --------------------------------------------------------- API (in Node) */
const cache = {};
async function get(p) {
  if (cache[p]) return cache[p];
  await pace(5);
  const r = await fetch(API + p);
  noteRate(Object.fromEntries(r.headers));
  if (!r.ok) throw new Error("API " + p + " answered " + r.status);
  return (cache[p] = await r.json());
}
const coins = async () => (await get("/coins")).coins;
const coinOf = async (id) => (await coins()).find((c) => c.id === id);
const groupsOf = (c) => {
  /* Horizon groups in /coins order, from horizon_meta; [] when there is none (PEPE). */
  const meta = c.horizon_meta || {};
  const out = [];
  for (const h of c.horizons) {
    const g = meta[h] && meta[h].group;
    if (!g) continue;
    let grp = out.find((x) => x.group === g);
    if (!grp) out.push((grp = { group: g, horizons: [] }));
    grp.horizons.push(h);
  }
  return out;
};

/* ------------------------------------------------------------- page bits */
const BAR = "div.sticky.z-30";
const STRIP = 'section[aria-labelledby="pd-horizons"]';
const TRACK = 'section[aria-labelledby="pd-track"]';
const GROUPS = '[role="group"][aria-label="Horizon range"]';
/* textContent, not innerText: the bar is small-caps (text-transform), and innerText
   would report "LIVE" and upper-case the model id. */
const statusText = (page) => page.locator(BAR + ' [role="status"]').first().textContent().then((t) => t.trim());
const barText = (page) => page.locator(BAR).first().textContent();
const tickerOf = (c) => String(c.symbol || "").replace(/USDT?$/, "");
const stripCards = (page) => page.locator(STRIP + " button[aria-pressed][aria-label]");
const chartToggle = (page) => page.locator('#pd-chart-toggle button');

async function openCoin(ctx, api, id, hash) {
  await pace(PAGE_COST);
  const page = await api.fresh(ctx, api.TARGET + "/predict/" + id + (hash || ""));
  await page.locator(BAR + ' [role="status"]').first().waitFor();
  await page.waitForFunction((sel) => {
    const t = document.querySelector(sel);
    return t && !/Connecting/.test(t.textContent || "");
  }, BAR + ' [role="status"]', { timeout: 20000 }).catch(() => {});
  return page;
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true });
}

/* Hit-test a control at its centre: a control covered by something else looks
   fine in the DOM and does nothing when tapped. */
const reachable = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && (hit === el || el.contains(hit));
});

/* ------------------------------------------------------------------ suites */
const suites = [];

/* Every context: pace on the API's headers, render in UTC (the track table
   formats the day in UTC and the clock in local time), and on local runs relay
   the API so CORS does not block it. */
suites.prepare = async (ctx) => {
  ctx.on("response", (r) => { if (r.url().startsWith(API_ORIGIN)) noteRate(r.headers()); });
  if (RELAY) {
    /* Vercel Analytics only exists on a deployment. */
    await ctx.route("**/_vercel/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await ctx.route(API_ORIGIN + "/**", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, headers: Object.assign({}, res.headers(), { "access-control-allow-origin": "*" }) });
    });
  }
  /* Self-test (mutation check): QA_MUTATE=badge|group feeds the page a doctored /coins,
     so the horizon_meta checks must fail. Run with --only=coin-sol; a pass means a blind check. */
  if (process.env.QA_MUTATE) await ctx.route(API_ORIGIN + "/v1/predict/coins", async (route) => {
    const res = await route.fetch(); const j = await res.json();
    const sol = j.coins.find((c) => c.id === "sol");
    if (process.env.QA_MUTATE === "badge") sol.horizon_meta["1m"].badge = false;
    if (process.env.QA_MUTATE === "group") for (const h of ["2d","3d","7d","10d"]) sol.horizon_meta[h].group = "hours";
    await route.fulfill({ response: res, json: j, headers: Object.assign({}, res.headers(), { "access-control-allow-origin": "*" }) });
  });
};

suites.push({
  name: "gate",
  about: "HTTP Basic Auth in front of /predict (Node requests, no browser)",
  entry: null,
  async run(page, ctx, { check, eq, has, skip, T, TARGET, AUTH }) {
    if (RELAY) { skip("password gate", "vite preview has no Vercel middleware; run against a deployment"); return; }
    for (const p of ["/predict", "/predict/sol", "/predict/sfm"]) {
      await T("no credentials: " + p + " is refused", async () => {
        const r = await fetch(TARGET + p, { redirect: "manual" });
        eq("no credentials: " + p + " answers 401", r.status, 401);
        has("401 on " + p + " asks for Basic auth", r.headers.get("www-authenticate"), "Basic");
      });
    }
    await T("wrong password is refused", async () => {
      const r = await fetch(TARGET + "/predict", { headers: { authorization: "Basic " + Buffer.from((process.env.HTTP_USER || "x") + ":wrong-" + Date.now()).toString("base64") } });
      eq("wrong password answers 401", r.status, 401);
    });
    if (!AUTH) { skip("right credentials", "HTTP_USER / HTTP_PASS not set"); return; }
    const auth = { authorization: "Basic " + Buffer.from(process.env.HTTP_USER + ":" + process.env.HTTP_PASS).toString("base64") };
    await T("right credentials are let in", async () => {
      const r = await fetch(TARGET + "/predict/sol", { headers: auth });
      eq("right credentials answer 200", r.status, 200);
      has("a gated page is not cached by shared caches", r.headers.get("cache-control") || "", "no-store");
    });
    await T("the rest of the site stays public", async () => {
      const r = await fetch(TARGET + "/");
      eq("home answers 200 without credentials", r.status, 200);
    });
    await T("the password never ships to the browser", async () => {
      const html = await (await fetch(TARGET + "/predict", { headers: auth })).text();
      const assets = [...html.matchAll(/\/assets\/[^"']+\.js/g)].map((m) => m[0]);
      let leaked = false;
      for (const a of new Set(assets)) {
        const js = await (await fetch(TARGET + a)).text();
        if (js.includes(process.env.HTTP_PASS)) leaked = true;
      }
      check("password string is absent from the HTML and " + assets.length + " JS bundles", !leaked && !html.includes(process.env.HTTP_PASS), leaked ? "found in a bundle" : "absent");
    });
  },
});

suites.push({
  name: "index",
  about: "the coins table is driven by /coins",
  entry: null,
  async run(page, ctx, api) {
    const { check, eq, has, miss, T } = api;
    const list = await coins();
    await pace(PAGE_COST);
    page = await api.fresh(ctx, api.TARGET + "/predict");
    const rows = page.locator('section[aria-labelledby="pd-index"] li a');
    await rows.first().waitFor();
    await page.waitForTimeout(1500);
    eq("one row per /coins entry", await rows.count(), list.length);
    for (const [i, c] of list.entries()) {
      const row = rows.nth(i);
      await T(c.id + " row", async () => {
        has(c.id + ": row names the coin", await row.innerText(), c.name);
        eq(c.id + ": row links to its page", await row.getAttribute("href"), "/predict/" + c.id);
        const chip = (await row.locator('span[class*="grid-area:status"]').textContent()).trim().toLowerCase();
        eq(c.id + ": status chip matches /coins status", chip, c.status === "research" ? "research" : "live");
        const labels = await row.locator('span[class*="grid-area:calls"] > span > span:first-child').allTextContents();
        const extra = labels.map((s) => s.trim()).filter((h) => h && !c.horizons.includes(h));
        check(c.id + ": every call column is a horizon the coin serves", extra.length === 0, extra.length ? "not served: " + extra.join(",") : labels.join(","));
      });
    }
    const body = await page.locator("main").innerText();
    miss("no row reads Unavailable", body.toUpperCase(), "UNAVAILABLE");
    miss("no row reads Delayed while the API is fresh", body.toUpperCase(), "DELAYED");
    has("lede spans the served range (1 minute to 10 days)", body, "from 1 minute to 10 days ahead");
  },
});

for (const id of ["pepe", "sol", "doge", "ada"]) {
  suites.push({
    name: "coin-" + id,
    about: "/predict/" + id + " against its own /coins, /live, /scorecard and /history",
    entry: null,
    viewport: DESKTOP,
    async run(page, ctx, api) {
      const { check, eq, near, has, miss, skip, T } = api;
      const c = await coinOf(id);
      const live = await get("/" + id + "/live");
      const sc = await get("/" + id + "/scorecard?source=live&days=30&window=48");
      const groups = groupsOf(c);
      const meta = c.horizon_meta || {};
      const call = (h) => live.predictions.find((p) => p.horizon === h);

      check(id + ": API snapshot is fresh against the clock", Date.now() - Date.parse(live.as_of) < STALE_MS, "as_of " + live.as_of);
      page = await openCoin(ctx, api, id);

      eq(id + ": heading", (await page.locator("h1").first().innerText()).replace(/\s+/g, " ").trim(), c.name + " (" + tickerOf(c) + "), predicted live.");
      eq(id + ": status badge reads Live", await statusText(page), "Live");
      miss(id + ": no sample data on a live coin", await page.locator("main").innerText(), "Sample data");

      await T(id + ": model label", async () => {
        const sel = await page.locator(STRIP + ' button[aria-pressed="true"][aria-label]').first().getAttribute("aria-label");
        const h = (await page.locator('#pd-chart-toggle button[aria-pressed="true"]').innerText()).trim();
        const want = call(h) && call(h).model;
        has(id + ": status bar names the model serving the selected " + h + " call", await barText(page), want);
        check(id + ": a strip card is selected", !!sel, sel);
      });

      await T(id + ": price", async () => {
        const t = await page.locator('section[aria-labelledby="pd-price"]').innerText().catch(() => "");
        const sr = await page.locator('section[aria-labelledby="pd-price"] .sr-only').first().textContent();
        const shown = Number((sr || "").match(/[\d.]+/)[0]);
        near(id + ": price is within 2% of /live price.last", Math.abs(shown / live.price.last - 1) * 100, 0, 2);
        check(id + ": price panel is not empty", t.length > 0);
      });
      await T(id + ": sentiment", async () => {
        const t = await page.locator("#pd-sent").textContent();
        has(id + ": sentiment score from /live is shown", t, live.sentiment.score.toFixed(2));
      });

      /* ---------------------------------------------------- horizon groups */
      const tabs = page.locator(STRIP + " " + GROUPS + " button");
      /* One group (PEPE: all hours) renders no tabs, same as no meta at all. */
      if (groups.length < 2) {
        eq(id + ": no horizon-range tabs anywhere on the page", await page.locator(GROUPS).count(), 0);
        const hs = (await chartToggle(page).allInnerTexts()).map((s) => s.trim());
        eq(id + ": horizons shown are exactly /coins horizons", hs.join(","), c.horizons.join(","));
        eq(id + ": one strip card per horizon", await stripCards(page).count(), c.horizons.length);
        if (id === "pepe") eq("pepe: serves only 1h/3h/6h/12h/24h", c.horizons.join(","), "1h,3h,6h,12h,24h");
      } else {
        const names = (await tabs.locator("span:first-child").allInnerTexts()).map((s) => s.trim().toLowerCase());
        eq(id + ": group tabs follow horizon_meta groups", names.join(","), groups.map((g) => g.group).join(","));
        for (const [gi, g] of groups.entries()) {
          await T(id + " " + g.group + " tab", async () => {
            await tabs.nth(gi).click();
            await page.waitForTimeout(250);
            eq(id + " " + g.group + ": tab is the only one pressed", (await tabs.evaluateAll((b) => b.map((x) => x.getAttribute("aria-pressed")))).join(","), groups.map((_, j) => String(j === gi)).join(","));
            const hs = (await chartToggle(page).allInnerTexts()).map((s) => s.trim());
            eq(id + " " + g.group + ": chart toggle lists exactly the group's horizons", hs.join(","), g.horizons.join(","));
            const cards = stripCards(page);
            eq(id + " " + g.group + ": one strip card per group horizon", await cards.count(), g.horizons.length);
            for (const [i, h] of g.horizons.entries()) {
              const label = (await cards.nth(i).getAttribute("aria-label")) || "";
              const m = meta[h] || {};
              const base = m.serve === "climatology" || /climatology/.test((call(h) || {}).model || "");
              const badged = /beats baselines|most accurate/.test(label);
              if (base) has(id + " " + h + ": base-rate call says so", label, "no edge, base rate");
              /* badge true/false is the API's decision; null leaves it to the held-out rule (unit-tested in logic.test.ts). */
              if (typeof m.badge === "boolean") eq(id + " " + h + ": badge iff horizon_meta.badge", badged, m.badge && !base);
              else if (base) eq(id + " " + h + ": a base-rate call is never badged", badged, false);
              if (m.badge && m.caveat && !base) has(id + " " + h + ": caveat from horizon_meta", label, m.caveat);
              if (badged) has(id + " " + h + ": badge wording matches family", label, m.family === "short" ? "beats baselines" : "most accurate");
            }
            /* Selecting a card selects its call everywhere, and the model label follows it. */
            const last = g.horizons[g.horizons.length - 1];
            await cards.nth(g.horizons.length - 1).click();
            await page.waitForTimeout(250);
            eq(id + " " + last + ": clicked card is pressed", await cards.nth(g.horizons.length - 1).getAttribute("aria-pressed"), "true");
            eq(id + " " + last + ": chart toggle follows the card", (await page.locator('#pd-chart-toggle button[aria-pressed="true"]').innerText()).trim(), last);
            has(id + " " + last + ": model label follows the selected call", await barText(page), (call(last) || {}).model);
          });
        }
        /* Back to the group that holds 6h so the rest runs on the default view. */
        await tabs.nth(groups.findIndex((g) => g.horizons.includes("6h"))).click();
      }

      /* ---------------------------------------------------- track record */
      await T(id + ": track record", async () => {
        const track = page.locator(TRACK);
        const src = track.locator('[role="group"][aria-label="Which track record"] button');
        if (await src.count()) eq(id + ": track record opens on Live", (await src.filter({ hasText: "Live" }).getAttribute("aria-pressed")), "true");
        const hs = (await page.locator("#pd-track-toggle button").allInnerTexts()).map((s) => s.trim());
        const h = hs.includes("1h") ? "1h" : hs[0];
        await page.locator("#pd-track-toggle button", { hasText: new RegExp("^" + h + "$") }).click();
        await page.waitForTimeout(400);
        const hist = await get("/" + id + "/history?source=live&horizon=" + h + "&days=30");
        const rows = Array.isArray(hist) ? hist : hist.rows || hist.history || [];
        const fmt = (iso) => {
          const d = new Date(iso);
          return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) + " " +
            d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
        };
        const real = new Set(rows.filter((r) => r.source === "live" && !r.is_stub).map((r) => fmt(r.made_at)));
        const calls = track.locator("table").filter({ has: page.locator("caption", { hasText: /calls: what each said/ }) });
        const shown = (await calls.locator("tbody th[scope=row]").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim()).slice(0, 12);
        const fake = shown.filter((s) => !real.has(s));
        check(id + " " + h + ": every listed call is a real live call in /history", shown.length > 0 && fake.length === 0, fake.length ? "not in /history: " + fake.slice(0, 3).join(" | ") : shown.length + " rows");
        miss(id + ": no replayed rows in the Live track record", await calls.locator("tbody").textContent(), "Replay");
      });

      await T(id + ": warming up", async () => {
        const hz = sc.horizons || {};
        const hs = Object.keys(hz).filter((h) => c.horizons.includes(h));
        const warm = hs.filter((h) => hz[h].status === "warming_up");
        const ok = hs.filter((h) => hz[h].status === "ok");
        for (const [kind, h] of [["warming", warm[0]], ["ok", ok[0]]]) {
          if (!h) { skip(id + ": a " + kind + " horizon", "scorecard has none"); continue; }
          const gi = groups.findIndex((g) => g.horizons.includes(h));
          if (gi >= 0 && groups.length > 1) await tabs.nth(gi).click();
          await page.locator("#pd-track-toggle button", { hasText: new RegExp("^" + h + "$") }).click();
          await page.waitForTimeout(300);
          const n = await page.locator(TRACK + ' p[role="status"]').filter({ hasText: /^Warming up/ }).count();
          eq(id + " " + h + ": scorecard " + hz[h].status + (kind === "warming" ? " shows" : " hides") + " the Warming up notice", n, kind === "warming" ? 1 : 0);
          if (kind === "warming" && hz[h].family === "short") {
            eq(id + " " + h + ": warm-up bar shows n_days", await page.locator('[role=progressbar][aria-label="' + h + ' scorecard warm-up"]').getAttribute("aria-valuenow"), String(hz[h].n_days));
          }
        }
        /* Per-horizon scorecard table: warming rows show a dash and counts, and the
           matured count is never written as a fraction of its floor ("139/20"). */
        const table = page.locator(TRACK + " table").filter({ has: page.locator("caption", { hasText: /calls by horizon/ }) });
        for (const w of warm) {
          const wg = groups.findIndex((g) => g.horizons.includes(w));
          if (wg >= 0 && groups.length > 1) { await tabs.nth(wg).click(); await page.waitForTimeout(200); }
          const row = table.locator("tbody tr").filter({ has: page.locator("th", { hasText: new RegExp("^" + w + "$") }) });
          if (!(await row.count())) { skip(id + " " + w + ": scorecard table row", "not listed in this table view"); continue; }
          const t = (await row.first().textContent()).replace(/\s+/g, " ");
          has(id + " " + w + ": table row reads warming up", t, "warming up");
          has(id + " " + w + ": table row shows a dash for the unrated columns", t, "—");
          const floor = hz[w].min_matured ?? sc.min_matured;
          /* Family S rows past the matured floor name only the count and the days (unit-tested). */
          if (floor != null && hz[w].family !== "short") has(id + " " + w + ": matured count reads 'N matured (min " + floor + ")'", t, "matured (min " + floor + ")");
          check(id + " " + w + ": no 'N/" + floor + " matured' fraction", !/\d\/\d+ matured/.test(t), t.slice(0, 90));
        }
        const sWarm = hs.filter((h) => (meta[h] || {}).family === "short" && hz[h].n_days < hz[h].min_days);
        const sBad = sWarm.filter((h) => hz[h].status !== "warming_up");
        check(id + ": API keeps S horizons warming_up until min_days", sBad.length === 0, sBad.join(",") || sWarm.join(",") || "none short");
      });

      /* ---------------------------------------------------- full screen */
      await T(id + ": full-screen chart", async () => {
        const open = page.getByRole("button", { name: "Open chart full screen" });
        await open.evaluate((b) => b.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        check(id + ": full-screen button is reachable", await reachable(open));
        await open.click();
        const dlg = page.locator('[role="dialog"][aria-modal="true"]');
        await dlg.waitFor();
        eq(id + ": opening sets #chart", new URL(page.url()).hash, "#chart");
        check(id + ": focus moves into the dialog", await dlg.evaluate((d) => d.contains(document.activeElement)));
        const fh = page.locator("#pd-full-h button");
        if ((await fh.count()) > 1) {
          await fh.nth(0).click();
          eq(id + ": dialog horizon toggle presses the clicked one", await fh.nth(0).getAttribute("aria-pressed"), "true");
        }
        const all = dlg.getByRole("button", { name: /All horizons/ });
        if (await all.count()) {
          const before = await all.getAttribute("aria-pressed");
          await all.click();
          check(id + ": All horizons toggles aria-pressed", (await all.getAttribute("aria-pressed")) !== before, before + " -> " + (await all.getAttribute("aria-pressed")));
          await all.click();
        }
        await page.keyboard.press("Escape");
        await dlg.waitFor({ state: "detached" });
        eq(id + ": Esc closes and clears the hash", new URL(page.url()).hash, "");
        check(id + ": focus returns to the open button", await open.evaluate((b) => document.activeElement === b));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        has(id + ": a second Esc does not leave the page", page.url(), "/predict/" + id);
        await open.click();
        await dlg.waitFor();
        await page.goBack();
        await dlg.waitFor({ state: "detached" });
        has(id + ": Back closes the dialog and stays on the page", page.url(), "/predict/" + id);
        await open.click();
        await dlg.waitFor();
        await page.getByRole("button", { name: "Close full-screen chart" }).click();
        await dlg.waitFor({ state: "detached" });
        check(id + ": close button closes", (await dlg.count()) === 0);
      });

      await T(id + ": coin switcher", async () => {
        const cur = page.locator('nav[aria-label="Coins"] a[aria-current="page"]');
        eq(id + ": switcher marks this coin current", await cur.getAttribute("href"), "/predict/" + id);
      });
      await page.close();
    },
  });
}

suites.push({
  name: "deep-link",
  about: "/predict/sol#chart opens the full-screen chart",
  entry: null,
  async run(page, ctx, api) {
    page = await openCoin(ctx, api, "sol", "#chart");
    const dlg = page.locator('[role="dialog"][aria-modal="true"]');
    await dlg.waitFor().catch(() => {});
    api.eq("deep link opens the dialog", await dlg.count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    api.has("Esc from a deep link stays on the coin", page.url(), "/predict/sol");
  },
});

suites.push({
  name: "research",
  about: "SafeMoon is research only: no forecast",
  entry: null,
  async run(page, ctx, api) {
    const { eq, has, miss } = api;
    const c = await coinOf("sfm");
    page = await openCoin(ctx, api, "sfm");
    eq("sfm: heading has no 'predicted live'", (await page.locator("h1").first().innerText()).replace(/\s+/g, " ").trim(), c.name + " (" + tickerOf(c) + ")");
    eq("sfm: status badge reads Research only", await statusText(page), "Research only");
    eq("sfm: no forecast strip", await page.locator(STRIP).count(), 0);
    miss("sfm: no model label in the status bar", await barText(page), "@");
    has("sfm: low-liquidity note is shown", (await page.locator("main").innerText()).toLowerCase(), "liquidity");
  },
});

suites.push({
  name: "stale",
  about: "a 200 with an old as_of must not read Live",
  entry: null,
  async run(page, ctx, api) {
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    await ctx.route(API_ORIGIN + "/v1/predict/*/live", async (route) => {
      const res = await route.fetch();
      const j = await res.json();
      j.as_of = old;
      await route.fulfill({ response: res, json: j, headers: Object.assign({}, res.headers(), RELAY ? { "access-control-allow-origin": "*" } : {}) });
    });
    page = await openCoin(ctx, api, "sol");
    api.eq("coin page: a 2-hour-old snapshot reads Delayed", await statusText(page), "Delayed");
    await page.close();
    await pace(PAGE_COST);
    page = await api.fresh(ctx, api.TARGET + "/predict");
    await page.waitForTimeout(1500);
    const chip = (await page.locator('section[aria-labelledby="pd-index"] li a').filter({ hasText: "Solana" }).locator('span[class*="grid-area:status"]').textContent()).trim().toLowerCase();
    api.eq("index: a 2-hour-old snapshot reads Delayed", chip, "delayed");
  },
});

suites.push({
  name: "routing",
  about: "coin URLs normalise",
  entry: null,
  /* API calls are blocked here: these checks are about the URL, and blocking keeps the rate budget for the rest. */
  forgive: /api\.contextive\.info|Failed to fetch|ERR_FAILED|CORS/i,
  async before(ctx) {
    await ctx.route(API_ORIGIN + "/**", (r) => r.abort());
  },
  async run(page, ctx, api) {
    for (const [from, to] of [["/predict/SOL", "/predict/sol"], ["/predict/nope", "/predict"], ["/predict?coin=doge", "/predict/doge"], ["/predict#chart", "/predict/pepe#chart"]]) {
      await api.T(from, async () => {
        await page.goto(api.TARGET + from);
        await page.waitForTimeout(800);
        const u = new URL(page.url());
        api.eq(from + " lands on " + to, u.pathname + u.search + u.hash, to);
      });
    }
  },
});

/* Request budget: what one page load costs against the API's 120/min per IP. */
suites.push({
  name: "budget",
  about: "requests per page load (first load only, before the first poll)",
  entry: null,
  async run(page, ctx, api) {
    const { eq, check } = api;
    /* The page's shortest API poll is /live every 15 s (POLL_MS.live in config.ts).
       Only requests that start before it are the page load; anything later is a
       poll, and counting it made this check flaky when a load ran long. */
    const FIRST_POLL_MS = 15_000;
    for (const [id, p] of [["sol", "/predict/sol"], ["index", "/predict"]]) {
      await api.T(id + " budget", async () => {
        await pace(80);
        const seen = [];
        const pg = await api.fresh(ctx, null);
        let t0 = 0;
        pg.on("request", (r) => { if (r.url().startsWith(API_ORIGIN)) seen.push({ r, t: Date.now() - t0 }); });
        t0 = Date.now();
        await pg.goto(api.TARGET + p, { waitUntil: "networkidle" });
        await pg.waitForTimeout(2500);
        const settled = Date.now() - t0;
        const first = seen.filter((x) => x.t < FIRST_POLL_MS);
        const gets = first.filter((x) => x.r.method() === "GET").map((x) => x.r);
        const list = () => seen.map((x) => (x.t / 1000).toFixed(1) + "s " + x.r.method() + " " + x.r.url().replace(API, "") + (x.t >= FIRST_POLL_MS ? "  (poll, not counted)" : "")).join("\n        ");
        check(id + ": first load settles before the first poll", settled < FIRST_POLL_MS + 2500, (settled / 1000).toFixed(1) + "s");
        /* A non-safelisted request header makes the browser send an OPTIONS
           preflight before every GET, which the API counts against the same limit.
           Safelisted and browser-set headers; anything else was set by the page. */
        const SAFE = /^(accept|accept-language|content-language|content-type|range|referer|user-agent|sec-.*|origin|accept-encoding|cache-control|pragma|priority|connection|host)$/i;
        const custom = new Set();
        for (const r of gets) for (const k of Object.keys(await r.allHeaders())) if (!SAFE.test(k) && !k.startsWith(":")) custom.add(k);
        check(id + ": API calls send no header that forces a CORS preflight", custom.size === 0, [...custom].join(",") || "only safelisted headers");
        const want = id === "sol" ? 7 + (await coinOf("sol")).horizons.length : 1 + 2 * (await coins()).length;
        eq(id === "sol" ? "sol: first load makes 7 + one history per horizon GETs" : "index: first load makes one /coins plus /live and /backtest per coin", gets.length, want);
        /* On a mismatch, print every API request seen, with its start time, so the
           extra (or missing) calls are named rather than guessed at. */
        if (gets.length !== want) console.log("      requests (" + seen.length + "):\n        " + list());
        await pg.close();
      });
    }
  },
});

/* Layout and accessibility at phone and desktop width. */
for (const [vp, size] of [["phone", PHONE], ["desktop", DESKTOP]]) {
  suites.push({
    name: "a11y-" + vp,
    about: "overflow, target size, axe (contrast, names) at " + size.width + "px",
    entry: null,
    viewport: size,
    async run(page, ctx, api) {
      const { check, eq, skip } = api;
      const axePath = (() => { try { return require.resolve("axe-core/axe.min.js"); } catch (e) { return null; } })();
      const actx = await api.newContext({ viewport: size, bypassCSP: true });
      for (const p of ["/predict", "/predict/pepe", "/predict/sol", "/predict/sfm"]) {
        await api.T(vp + " " + p, async () => {
          await pace(PAGE_COST);
          const pg = await api.fresh(actx, api.TARGET + p);
          await pg.waitForTimeout(1500);
          await shot(pg, (p.replace(/\//g, "_").slice(1) || "predict") + "-" + vp);
          const over = await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          eq(vp + " " + p + ": no horizontal overflow", over, 0);
          if (p !== "/predict") {
            const h = await pg.locator(BAR).first().evaluate((b) => b.getBoundingClientRect().height);
            check(vp + " " + p + ": status bar is one line", h <= 48, Math.round(h) + "px");
          }
          /* WCAG 2.5.8: 24×24, or a 24px circle around the centre that hits no other target. */
          const small = await pg.evaluate(() => {
            const els = [...document.querySelectorAll("button, a[href], [role=button], input, select")].filter((e) => {
              const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
              return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !e.closest("p, li p, td p");
            });
            const rs = els.map((e) => e.getBoundingClientRect());
            const bad = [];
            els.forEach((e, i) => {
              const r = rs[i];
              if (r.width >= 24 && r.height >= 24) return;
              const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              const clash = rs.some((o, j) => {
                if (j === i || els[j].contains(e) || e.contains(els[j])) return false;
                const dx = Math.max(o.left - cx, 0, cx - o.right), dy = Math.max(o.top - cy, 0, cy - o.bottom);
                return Math.hypot(dx, dy) < 12;
              });
              if (clash) bad.push((e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 24) + " " + Math.round(r.width) + "x" + Math.round(r.height));
            });
            return bad;
          });
          check(vp + " " + p + ": targets are 24px or spaced (WCAG 2.5.8)", small.length === 0, small.slice(0, 5).join(" | ") || "all pass");
          if (!axePath) { skip(vp + " " + p + ": axe", "axe-core not installed (npm --prefix qa ci)"); }
          else {
            await pg.addScriptTag({ path: axePath });
            const res = await pg.evaluate(() => window.axe.run(document, { runOnly: ["color-contrast", "button-name", "link-name", "image-alt", "aria-allowed-attr", "aria-valid-attr-value", "aria-required-attr", "label", "nested-interactive"] }));
            for (const rule of ["color-contrast", "button-name", "link-name"]) {
              const v = res.violations.find((x) => x.id === rule);
              check(vp + " " + p + ": axe " + rule, !v, v ? v.nodes.length + " nodes: " + v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ") : "clean");
            }
            const other = res.violations.filter((x) => !["color-contrast", "button-name", "link-name"].includes(x.id));
            check(vp + " " + p + ": axe ARIA rules", other.length === 0, other.map((x) => x.id + "×" + x.nodes.length).join(", ") || "clean");
          }
          await pg.close();
        });
      }
      await actx.close();
    },
  });
}

/* Footer channel cards: a URL may wrap only after "/" or ".", never mid-word.
   Each character's line is read from a Range, so a break is found where the
   next character starts lower than the one before it. */
suites.push({
  name: "footer",
  about: "channel URLs wrap only at / or . (390, 768, 1440 px)",
  entry: null,
  async run(page, ctx, api) {
    for (const w of [390, 768, 1440]) {
      await api.T("footer " + w, async () => {
        await pace(PAGE_COST);
        const c2 = await api.newContext({ viewport: { width: w, height: 900 } });
        const pg = await api.fresh(c2, api.TARGET + "/predict");
        const cards = await pg.evaluate(() => [...document.querySelectorAll("footer [title]")].map((card) => {
          const el = [...card.querySelectorAll("div")].reverse().find((d) => d.textContent.trim() === card.getAttribute("title"));
          if (!el) return { value: card.getAttribute("title"), bad: ["value element not found"], overflow: false };
          const chars = [];
          const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.length; i++) chars.push([n, i]);
          const r = document.createRange();
          const tops = chars.map(([n, i]) => { r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getClientRects()[0]; return b ? b.top : null; });
          const text = chars.map(([n, i]) => n.data[i]).join("");
          const bad = [];
          for (let i = 1; i < tops.length; i++) {
            if (tops[i] == null || tops[i - 1] == null || tops[i] - tops[i - 1] < 4) continue;
            if (!"/.".includes(text[i - 1])) bad.push(text.slice(0, i) + "|" + text.slice(i));
          }
          return { value: text, bad, overflow: el.scrollWidth > el.clientWidth + 1 };
        }));
        api.eq("footer " + w + "px: four channel cards", cards.length, 4);
        for (const c of cards) {
          api.check("footer " + w + "px: " + c.value + " breaks only after / or .", c.bad.length === 0, c.bad.join(" ; ") || "ok");
          api.check("footer " + w + "px: " + c.value + " stays inside its card", !c.overflow);
        }
        if (SHOTS) {
          fs.mkdirSync(SHOTS, { recursive: true });
          await pg.locator("footer").last().screenshot({ path: path.join(SHOTS, "footer-" + w + ".png") });
        }
        await c2.close();
      });
    }
  },
});

module.exports = suites;
