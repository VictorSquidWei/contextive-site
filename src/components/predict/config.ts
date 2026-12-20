// Endpoints and polling cadence for /predict. Override the API base with
// VITE_PREDICT_API_URL (falls back to VITE_CONTEXTIVE_API_URL, then production).

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

export const PREDICT_API_BASE = (
  env.VITE_PREDICT_API_URL || env.VITE_CONTEXTIVE_API_URL || 'https://api.contextive.info'
).replace(/\/$/, '');

/** Optional key for the predict routes, sent only if VITE_PREDICT_API_KEY is set.
 *  The predict routes are keyless, so production leaves it unset. Deliberately NOT the
 *  signal-demo key (VITE_CONTEXTIVE_API_KEY): any custom header makes every GET a
 *  non-simple CORS request, so the browser sends an OPTIONS preflight first, and the API
 *  counts preflights against its per-IP limit (120 a minute). With the demo key reused here,
 *  one coin page load cost about 40 of those 120 (20 GETs + 20 preflights), and opening
 *  three coin pages inside a minute hit 429, whose response carries no CORS headers, so
 *  the page fell back to "Unavailable" / sample data. */
export const PREDICT_API_KEY = env.VITE_PREDICT_API_KEY;

// Per-coin API paths (/v1/predict/{coin}) and Binance symbols live in coins.ts.

export const POLL_MS = {
  live: 15_000,
  feed: 60_000,
  slow: 5 * 60_000,
  restPrice: 5_000,
} as const;

// Replayed track record: the out-of-sample replay window the API keeps (max 90).
export const REPLAY_DAYS = 45;
/** Live track record: how far back the live call log reaches. */
/** Family S (minutes) /history is capped at this many days by the API (422 above it). */
export const SHORT_HISTORY_DAYS = 2;
export const LIVE_HISTORY_DAYS = 7;

// Binance public market-data hosts (no key; read-only) are built per symbol in coins.ts;
// both hosts are in vercel.json connect-src.

/** ?mock=1 forces sample data (fixtures) even if the API is up. */
export function mockForced(search: string): boolean {
  const v = new URLSearchParams(search).get('mock');
  return v === '1' || v === 'true' || v === 'paused' || v === 'stub' || v === 'fallback' || v === 'gbm_error';
}

/** ?mock=paused previews the X feed's credit-exhausted pause state with sample data. */
export function mockXPaused(search: string): boolean {
  return new URLSearchParams(search).get('mock') === 'paused';
}

/** ?mock=stub previews the placeholder-model state (every call 50/50) with sample data. */
export function mockStub(search: string): boolean {
  return new URLSearchParams(search).get('mock') === 'stub';
}

/** ?mock=fallback previews the backup-model state (LLM unavailable, price-only GBM served the calls). */
export function mockFallback(search: string): boolean {
  return new URLSearchParams(search).get('mock') === 'fallback';
}

/** ?mock=gbm_error previews the whole serve chain failing (LLM → GBM → stub): the API
 *  reports model_status "fallback" but every row is the placeholder (is_stub, gbm_error). */
export function mockGbmError(search: string): boolean {
  return new URLSearchParams(search).get('mock') === 'gbm_error';
}
