#!/usr/bin/env node
/* =============================================================================
   Granular UI QA harness — app-agnostic runner.
   -----------------------------------------------------------------------------
   Copy this file into the project (conventionally `qa/harness.js`) and write a
   suites module next to it. The harness owns the runtime: target resolution,
   assertion recording, per-test crash isolation, console-error collection,
   suite filtering, and the report. It knows nothing about any particular app.

     TARGET=http://127.0.0.1:4321 SUITES=./my.suites.js node qa/harness.js
     TARGET=https://app.example.com node qa/harness.js --only=step4,preview
     node qa/harness.js --json=/tmp/out.json --headed

   Requires: playwright (`npm i -D playwright && npx playwright install chromium`)

   The suites module exports an array of:

     {
       name:    "step4-theme",          // --only matches on a prefix of this
       about:   "every theme token",    // printed beside the name
       forgive: /Failed to load .*404/, // optional; console errors to ignore
                                        //   in THIS suite only
       async run(page, ctx, api) { … }  // api = { check, eq, near, has, skip, T, … }
     }

   Project extensions (all app-agnostic; see qa/README.md):
     HTTP_USER / HTTP_PASS  HTTP Basic credentials for every context (never printed)
     suite.entry            path to open before run(); null = a blank page
     suite.viewport         {width, height} for that suite's context
     suites.prepare(ctx,api) optional hook run on each new context (routes, listeners)
     failed network requests (requestfailed, HTTP >= 400) are collected like console
     errors and asserted zero at the end; suite.forgive applies to both.

   Read references/rules.md before writing assertions. The rules are not style
   preferences; each one is written next to a specific assertion that passed
   while the product was broken.
   ========================================================================== */

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

/* --------------------------------------------------------------- arguments */
const argv = process.argv.slice(2);
const arg = (k) => {
  const hit = argv.find((a) => a.startsWith("--" + k + "="));
  return hit ? hit.slice(k.length + 3) : "";
};
const only = arg("only").split(",").filter(Boolean);
const jsonOut = arg("json");
const HEADED = argv.includes("--headed");
const ENTRY = process.env.ENTRY || "/index.html";
const VW = Number(process.env.VW || 1440);
const VH = Number(process.env.VH || 1000);

/* ------------------------------------------------------------------ target */
/* No default, deliberately. Suites in one repo drifted into reading different
   variable names while all falling back to localhost, so running a suite
   against production with the wrong variable name tested localhost and
   reported a clean pass. A green run against the wrong target is worse than a
   red one: it removes the suspicion that would have found the problem. */
function resolveTarget() {
  const t = process.env.TARGET || process.env.BASE;
  if (!t) {
    console.error(
      "\n  No target set.\n\n" +
        "  TARGET=http://127.0.0.1:4321 node " + path.basename(process.argv[1]) + "\n" +
        "  TARGET=https://app.example.com node " + path.basename(process.argv[1]) + "\n\n" +
        "  BASE is accepted as an alias. There is deliberately no default:\n" +
        "  a typo in the variable name would otherwise run against localhost\n" +
        "  and report a pass.\n"
    );
    process.exit(2);
  }
  return String(t).replace(/\/+$/, "");
}
const TARGET = resolveTarget();
const URL_ = TARGET + ENTRY;

/* ----------------------------------------------------------- tiny runtime */
const R = [];
let suiteName = "";
let forgive = null;
const consoleErrors = [];
const pageErrors = [];
const netErrors = [];
/* Basic Auth comes from the environment only, and is never printed or logged. */
const AUTH = process.env.HTTP_USER ? { username: process.env.HTTP_USER, password: process.env.HTTP_PASS || "" } : null;

const C = { g: "\x1b[32m", r: "\x1b[31m", y: "\x1b[33m", d: "\x1b[2m", x: "\x1b[0m" };

function banner(n) {
  console.log("\n" + C.d + "──────── " + n + C.x);
}
function rec(pass, name, detail, isSkip) {
  R.push({ suite: suiteName, name, pass, detail: detail == null ? "" : String(detail), skip: !!isSkip });
  const tag = isSkip ? C.y + "SKIP" : pass ? C.g + " ok " : C.r + "FAIL";
  const d = detail != null && detail !== "" ? C.d + "  [" + detail + "]" + C.x : "";
  console.log("  " + tag + C.x + " " + name + d);
}

/* One check is one contract. Never assert two things in one check: a compound
   assertion tells you something is wrong but not which half. */
const check = (name, cond, detail) => rec(!!cond, name, detail);

const eq = (name, actual, expected) =>
  rec(actual === expected, name,
    actual === expected ? String(actual)
      : "got " + JSON.stringify(actual) + " · want " + JSON.stringify(expected));

const near = (name, actual, expected, tol) =>
  rec(Math.abs(actual - expected) <= tol, name, "got " + actual + " · want " + expected + "±" + tol);

const has = (name, hay, needle) => {
  const s = String(hay == null ? "" : hay);
  const ok = s.indexOf(needle) >= 0;
  rec(ok, name, ok ? needle : "missing " + JSON.stringify(needle) + " in " + JSON.stringify(s.slice(0, 120)));
};

const miss = (name, hay, needle) => {
  const s = String(hay == null ? "" : hay);
  rec(s.indexOf(needle) < 0, name, s.indexOf(needle) < 0 ? "absent" : "unexpectedly present: " + JSON.stringify(needle));
};

/* A check that cannot run reports SKIP. It never reports a pass, and it never
   vanishes from the count — an environment that silently drops assertions
   looks identical to one where they all passed. */
const skip = (name, why) => rec(true, name, why, true);

/* Every test body is wrapped so one throw cannot end the run. Everything gets
   exercised on every pass, which is the whole point of running granularly. */
async function T(name, fn) {
  try {
    await fn();
  } catch (e) {
    const m = e && e.message ? e.message.split("\n")[0].slice(0, 160) : String(e);
    rec(false, name, "threw: " + m);
  }
}

/* ------------------------------------------------------------ page factory */
async function fresh(ctx, gotoUrl) {
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    /* Noise is forgiven narrowly and explicitly: only the pattern the current
       suite declared, and only while that suite is running. A blanket ignore
       list is how a real error gets to hide behind an expected one. */
    if (forgive && forgive.test(t)) return;
    consoleErrors.push(suiteName + ": " + t.slice(0, 200));
  });
  page.on("pageerror", (e) => pageErrors.push(suiteName + ": " + String(e.message).slice(0, 200)));
  /* A request that fails or answers >= 400 is as much a defect as a console error,
     and it does not always log one (a fetch the app catches stays silent). */
  page.on("requestfailed", (r) => {
    const t = "failed " + r.method() + " " + r.url().slice(0, 140) + " " + ((r.failure() && r.failure().errorText) || "");
    if (/ERR_ABORTED/.test(t)) return; // navigation away / AbortController: not a failure
    if (forgive && forgive.test(t)) return;
    netErrors.push(suiteName + ": " + t);
  });
  page.on("response", (r) => {
    if (r.status() < 400) return;
    const t = r.status() + " " + r.request().method() + " " + r.url().slice(0, 140);
    if (forgive && forgive.test(t)) return;
    netErrors.push(suiteName + ": " + t);
  });
  if (gotoUrl === null) return page;
  await page.goto(gotoUrl || URL_, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  return page;
}

const wants = (name) => !only.length || only.some((o) => name.startsWith(o));

const ctxOptions = (extra) => Object.assign({ viewport: { width: VW, height: VH } }, AUTH ? { httpCredentials: AUTH } : {}, extra || {});
const api = { check, eq, near, has, miss, skip, T, fresh, R, TARGET, URL_, wants, ctxOptions, AUTH: !!AUTH, browser: null, prepare: null,
  /* A context made by a suite gets the same credentials and prepare hook as the harness's. */
  async newContext(extra) {
    const c = await api.browser.newContext(ctxOptions(extra));
    c.setDefaultTimeout(Number(process.env.TIMEOUT || 15000));
    if (api.prepare) await api.prepare(c, api);
    return c;
  },
};

/* ------------------------------------------------------------------- main */
async function main() {
  const suitesPath = process.env.SUITES || "./suites.js";
  const resolved = suitesPath.startsWith(".")
    ? path.resolve(path.dirname(process.argv[1]), suitesPath)
    : suitesPath;
  let suites;
  try {
    suites = require(resolved);
  } catch (e) {
    console.error("\n  Could not load suites module: " + resolved + "\n  " + e.message + "\n");
    process.exit(2);
  }

  console.log("\n  target: " + TARGET);
  console.log("  auth:   " + (AUTH ? "basic (HTTP_USER / HTTP_PASS)" : "none"));
  console.log("  suites: " + resolved + (only.length ? "  (--only " + only.join(",") + ")" : ""));

  const browser = await chromium.launch({ headless: !HEADED });
  api.browser = browser;
  api.prepare = typeof suites.prepare === "function" ? suites.prepare : null;
  const t0 = Date.now();

  for (const s of suites) {
    if (!wants(s.name)) continue;
    suiteName = s.name;
    forgive = s.forgive || null;
    banner(s.name + (s.about ? " — " + s.about : ""));
    const ctx = await api.newContext(s.viewport ? { viewport: s.viewport } : {});
    let page = null;
    try {
      if (s.before) await s.before(ctx, api);
      page = await fresh(ctx, s.entry === null ? null : s.entry ? TARGET + s.entry : undefined);
      await s.run(page, ctx, api);
    } catch (e) {
      const m = e && e.message ? e.message.split("\n")[0].slice(0, 200) : String(e);
      rec(false, "suite completed", "aborted: " + m);
    }
    await ctx.close();
  }
  forgive = null;

  suiteName = "console";
  banner("console — nothing should be logging errors");
  check("no console errors across the whole run", consoleErrors.length === 0, consoleErrors.slice(0, 4).join(" | "));
  check("no uncaught page errors across the whole run", pageErrors.length === 0, pageErrors.slice(0, 4).join(" | "));
  check("no failed network requests across the whole run", netErrors.length === 0, netErrors.length + ": " + netErrors.slice(0, 4).join(" | "));

  /* ----------------------------------------------------------- the report */
  const total = R.length;
  const skipped = R.filter((r) => r.skip).length;
  const failed = R.filter((r) => !r.pass);
  const passed = total - failed.length - skipped;

  console.log("\n" + "═".repeat(64));
  console.log(TARGET);
  console.log(
    total + " checks · " + passed + " passed · " + failed.length + " failed · " +
    skipped + " skipped · " + ((Date.now() - t0) / 1000).toFixed(0) + "s"
  );

  if (skipped) {
    console.log("\n" + C.y + "SKIPPED" + C.x);
    R.filter((r) => r.skip).forEach((r) => console.log("  · " + r.suite + " / " + r.name + " — " + r.detail));
  }
  if (failed.length) {
    console.log("\n" + C.r + "FAILURES" + C.x);
    const by = {};
    failed.forEach((f) => { (by[f.suite] = by[f.suite] || []).push(f); });
    Object.keys(by).forEach((k) => {
      console.log("\n  " + k);
      by[k].forEach((f) => console.log("    · " + f.name + (f.detail ? "\n      " + f.detail : "")));
    });
  }
  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(
      { target: TARGET, total, passed, failed: failed.length, skipped, results: R }, null, 1));
    console.log("\n  json: " + jsonOut);
  }

  await browser.close();
  process.exit(failed.length ? 1 : 0);
}

module.exports = api;
if (require.main === module) main();
