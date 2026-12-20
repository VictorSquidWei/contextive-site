// Pure helpers for /predict, kept free of React and the chart library so they can be
// unit-tested (see logic.test.ts).

import { HORIZONS, type Backtest, type BacktestExtras, type BacktestHorizon, type BacktestSkill, type HistoryRow, type Horizon, type HorizonMetaMap, type LiveSnapshot, type Prediction, type Scorecard, type ScorecardCalBin, type ScorecardHorizon, type ScorecardHorizonStatus, type TrackSource } from './types';
import { fmtCountdown, fmtDateTimeUtc, fmtList, fmtNum, toSec } from './format';
import { LIVE_HISTORY_DAYS, POLL_MS, SHORT_HISTORY_DAYS } from './config';
import type { CoinStatus } from './coins';
import { horizonHours, isProbabilityOnly } from './horizons';

export const STEP = 1800; // 30m grid, seconds

/** Minimum non-overlapping test windows (n_eff) before a horizon may be called "most accurate". */
export const MIN_N_EFF = 100;

type Timed = { time: unknown; value?: number };
const hasValue = (r: Timed) => typeof r.value === 'number' && Number.isFinite(r.value);

/** Sort by time and keep one row per timestamp. A row with a value always wins over
 *  whitespace (a row without a value); between two valued rows the later one wins. */
export function ascUnique<T extends Timed>(rows: T[]): T[] {
  const out: T[] = [];
  const sorted = [...rows].sort((a, b) => (a.time as number) - (b.time as number));
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last.time === r.time) {
      if (hasValue(r) || !hasValue(last)) out[out.length - 1] = r;
    } else out.push(r);
  }
  return out;
}

export interface ForwardPoint {
  time: number;
  value?: number;
}
export interface ForwardBand {
  time: number;
  lo: number;
  hi: number;
}

/** Forward path for the main chart: the anchor (last bar), each prediction up to the
 *  selected horizon, then whitespace on the 30m grid so the future axis stays linear. */
export function buildForwardPath(
  predictions: Prediction[],
  horizon: Horizon,
  anchorT: number,
  anchorP: number | null | undefined
): { points: ForwardPoint[]; band: ForwardBand[]; preds: Prediction[] } {
  const maxH = horizonHours(horizon);
  // Probability-only calls (Family S) have no price or band, so they draw no path.
  const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const preds = predictions
    .filter((p) => horizonHours(p.horizon) <= maxH && fin(p.pred_price) && fin(p.band_lo) && fin(p.band_hi))
    .sort((x, y) => horizonHours(x.horizon) - horizonHours(y.horizon));
  const points: ForwardPoint[] = [];
  const band: ForwardBand[] = [];
  const p0 = anchorP ?? preds[0]?.pred_price;
  if (p0 == null || !preds.length) return { points, band, preds };
  points.push({ time: anchorT, value: p0 });
  band.push({ time: anchorT, lo: p0, hi: p0 });
  for (const p of preds) {
    const t = forwardTime(p, anchorT);
    points.push({ time: t, value: p.pred_price as number });
    band.push({ time: t, lo: p.band_lo as number, hi: p.band_hi as number });
  }
  const end = band[band.length - 1].time + STEP * 2;
  for (let t = anchorT - (anchorT % STEP) + STEP; t <= end; t += STEP) points.push({ time: t });
  // Band in time order like the line (crossing or clamped target times), so bandAt /
  // bandExtent can search it; on equal times the later horizon wins, as for the line.
  return { points: ascUnique(points), band: ascUnique(band), preds };
}

export const forwardTime = (p: Prediction, anchorT: number) => Math.max(toSec(p.target_time), anchorT + 60);

/** Merge a history refresh into the last good state. Horizons that failed this round
 *  keep their previous rows; horizons that answered are replaced. */
export function mergeHistory(
  prev: Record<string, HistoryRow[]> | null,
  fresh: Partial<Record<string, HistoryRow[]>>
): Record<string, HistoryRow[]> | null {
  const keys = Object.keys(fresh).filter((k) => Array.isArray(fresh[k]));
  if (!keys.length) return prev;
  const out: Record<string, HistoryRow[]> = { ...(prev ?? {}) };
  for (const k of keys) out[k] = fresh[k] as HistoryRow[];
  return out;
}

/** "Most accurate" only where the model beats BOTH baselines (price-only and naive) on
 *  AUC with at least MIN_N_EFF non-overlapping test windows (n_eff); among those, the highest
 *  model AUC. A missing or null n_eff never qualifies. Otherwise null. */
export function bestHorizon(rows: BacktestHorizon[] | undefined, extras?: Backtest['extras'], windows?: Backtest['windows']): Horizon | null {
  // A horizon that does not survive the Holm correction is never "most accurate".
  const beats = (rows ?? []).filter((r) => {
    const v = qualityVerdict(r, extrasFor(r, extras, windows));
    return v.kind === 'beats' && !v.holmFail;
  });
  if (!beats.length) return null;
  return [...beats].sort((a, b) => (b.model_auc ?? 0) - (a.model_auc ?? 0))[0].horizon;
}

/** Days of /history to ask for: LIVE_HISTORY_DAYS of calls, plus the horizon itself past a
 *  day, so a 7d or 10d call made a week ago is still in the window once it matures. */
export function liveHistoryDays(h: string, base: number = LIVE_HISTORY_DAYS, meta?: HorizonMetaMap | null): number {
  // Family S /history is capped at SHORT_HISTORY_DAYS (the API answers 422 beyond it).
  if (isProbabilityOnly(h, meta)) return SHORT_HISTORY_DAYS;
  const hrs = horizonHours(h);
  return Number.isFinite(hrs) && hrs > 24 ? base + Math.ceil(hrs / 24) : base;
}

/** The test windows with at least one row for these horizons (days have their own read-once
 *  window). When none match (older payloads without window ids), every window. */
export function windowsForHorizons(bt: Backtest | null | undefined, hs: readonly Horizon[]): Backtest['windows'] {
  const windows = bt?.windows ?? [];
  const rows = bt?.horizons ?? [];
  const hit = windows.filter((w) => rows.some((r) => r.window === w.id && hs.includes(r.horizon)));
  return hit.length ? hit : windows;
}

/** backtest.json's extras describe the GBM window; rows of any other window get none. */
export function extrasFor(r: BacktestHorizon, extras?: Backtest['extras'], windows?: Backtest['windows']): BacktestExtras | null {
  const ex = extras?.[r.horizon];
  if (!ex) return null;
  const w = windows?.find((x) => x.id === r.window);
  if (windows && windows.length > 1 && w && w.model !== 'gbm') return null;
  return ex;
}

export interface HeldOutRead {
  /** the model is the price-only model at this horizon, so it can't be its own baseline */
  modelIsPriceOnly: boolean;
  /** the second baseline: the price-only model, or a coin flip when the model is price-only */
  second: 'price_only' | 'coin_flip';
  secondLabel: string;
  secondAuc: number | null;
  beatsNaive: boolean | null;
  beatsSecond: boolean | null;
  /** the published intervals on its edge; clear = every one sits above zero */
  edges: { vs: string; point: number; ci: [number, number]; days: number | null }[];
  clear: boolean | null;
  /** newer backtests publish intervals vs climatology AND naive; then those intervals are the gate */
  ciGate: boolean;
  /** survives the Holm correction across horizons (vs climatology); null when not published */
  holm: boolean | null;
}

const PRICE_ONLY_SETS = new Set(['price', 'price_long']);
/** 'price' and its variants ('price_long' for the days models) use price history only;
 *  'price_attn' and the like add X data, so they still face the price-only baseline. */
export function isPriceOnlyFeatureSet(fs: string | null | undefined): boolean {
  return fs != null && PRICE_ONLY_SETS.has(fs);
}

/** How one held-out horizon compares with its two baselines, using backtest.json's intervals
 *  when it has them. Where the frozen feature set is price only, the "price-only baseline" is
 *  the model itself, so the bar it must clear is a coin flip (AUC 0.5, log-loss skill > 0). */
export function heldOutRead(r: BacktestHorizon, ex?: BacktestExtras | null): HeldOutRead {
  const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const modelIsPriceOnly =
    ex?.feature_set != null ? isPriceOnlyFeatureSet(ex.feature_set) : fin(r.model_auc) && r.model_auc === r.price_only_auc && r.model_acc === r.price_only_acc;
  // Family S (minutes) tests have no price-only model; their second bar is climatology (AUC 0.5),
  // which the block-bootstrap skill measures. Only then, so older rows missing it stay incomplete.
  const noPriceOnly = !modelIsPriceOnly && !fin(r.price_only_auc) && !fin(r.price_only_acc) && ex?.skill_vs_climatology != null;
  const vsFlip = modelIsPriceOnly || noPriceOnly;
  const second = vsFlip ? 'coin_flip' : 'price_only';
  const secondAuc = vsFlip ? (fin(r.baseline_auc) ? r.baseline_auc : 0.5) : fin(r.price_only_auc) ? r.price_only_auc : null;
  const edges: HeldOutRead['edges'] = [];
  const add = (vs: string, k: BacktestExtras['logloss_skill_vs_climatology']) => {
    if (k && fin(k.point) && k.ci95 && k.ci95.length === 2 && fin(k.ci95[0]) && fin(k.ci95[1])) edges.push({ vs, point: k.point, ci: k.ci95, days: k.n_days ?? null });
  };
  // Newer format: block-bootstrap intervals vs climatology and vs naive. When both are there,
  // a horizon counts only if both lower bounds clear zero (point accuracy alone overclaims).
  const block = (k: BacktestExtras['skill_vs_climatology']): BacktestSkill | null =>
    k && fin(k.logloss_skill) && k.logloss_skill_ci95
      ? { point: k.logloss_skill, ci95: k.logloss_skill_ci95, n_days: fin(k.n_blocks) ? k.n_blocks * (fin(k.block_days) ? k.block_days : 1) : undefined }
      : null;
  const clim = block(ex?.skill_vs_climatology);
  const naive = block(ex?.skill_vs_naive);
  const ciGate = clim != null && naive != null;
  add('a coin flip', clim ?? ex?.logloss_skill_vs_climatology);
  if (naive) add('the naive baseline', naive);
  if (!vsFlip) add('the price-only model', ex?.logloss_skill_vs_price_only);
  const rj = ex?.holm_vs_climatology?.['reject_at_0.05'];
  return {
    modelIsPriceOnly,
    second,
    secondLabel: vsFlip ? 'coin flip' : 'price-only',
    secondAuc,
    // Family S rows carry no naive AUC; their naive comparison is the log-loss skill vs naive.
    beatsNaive: fin(r.model_auc) && fin(r.naive_auc) ? r.model_auc > r.naive_auc : naive ? naive.point > 0 : null,
    beatsSecond: fin(r.model_auc) && secondAuc != null ? r.model_auc > secondAuc : null,
    edges,
    clear: edges.length ? edges.every((e) => e.ci[0] > 0) : null,
    ciGate: ciGate && edges.some((e) => e.vs === 'the naive baseline') && edges.some((e) => e.vs === 'a coin flip'),
    holm: typeof rj === 'boolean' ? rj : null,
  };
}

/** Viewport policy for the charts: fit on a new chart instance or horizon, keep
 *  following new data while the user hasn't zoomed or panned, and leave their range
 *  alone once they have (until the horizon or instance changes). */
export interface FitState {
  key: string | null;
  userAdjusted: boolean;
}
export const initialFit: FitState = { key: null, userAdjusted: false };

export function nextFit(s: FitState, key: string, hasData: boolean): { fit: boolean; state: FitState } {
  if (!hasData) return { fit: false, state: s };
  if (key !== s.key) return { fit: true, state: { key, userAdjusted: false } };
  return { fit: !s.userAdjusted, state: s };
}

export interface LogicalRange {
  from: number;
  to: number;
}

/** True when the visible range differs from the expected one by more than `eps` bars. */
export function rangeMoved(expected: LogicalRange | null, next: LogicalRange | null, eps = 0.25): boolean {
  if (!expected || !next) return false;
  return Math.abs(next.from - expected.from) > eps || Math.abs(next.to - expected.to) > eps;
}

/** How long after a direct gesture (wheel, drag, pinch, key) a range change counts as the user's. */
export const GESTURE_WINDOW_MS = 1500;

/** A visible-range change marks the chart as user-adjusted only if (1) it isn't one of our own
 *  fit/setVisibleRange calls, (2) the range actually moved from the last range we set or
 *  accepted, and (3) it follows a direct gesture. A tap or a page scroll (no range change) never
 *  counts; neither does a resize or a new live bar shifting the range (no gesture). */
export function isUserRangeChange(a: {
  programmatic: boolean;
  expected: LogicalRange | null;
  next: LogicalRange | null;
  gestureAt: number | null;
  now: number;
}): boolean {
  if (a.programmatic) return false;
  if (a.gestureAt == null || a.now - a.gestureAt > GESTURE_WINDOW_MS) return false;
  return rangeMoved(a.expected, a.next);
}

/** Status-bar label for where the displayed price comes from. */
export function priceSourceLabel(source: 'websocket' | 'rest-seed' | 'rest' | 'sample' | 'none', mode: 'live' | 'sample' | 'connecting', binance = true): string {
  // A coin with no Binance market (SafeMoon) shows the prediction API's /live price, polled.
  if (!binance && source !== 'sample' && mode !== 'sample') return `Prediction API · ${POLL_MS.live / 1000}s poll`;
  switch (source) {
    case 'websocket':
      return 'Binance · stream';
    case 'rest-seed':
      return 'Binance · REST · stream connecting…';
    case 'rest':
      return 'Binance · 5s poll';
    case 'sample':
      return 'Simulated ticks';
    default:
      return mode === 'sample' ? 'Simulated ticks' : 'Binance · connecting…';
  }
}

/** The one-off REST seed is shown only if nothing newer exists: no price has landed yet
 *  (stream, fallback poll or anything else), the fallback poll hasn't started, and the
 *  effect is still running. */
export function acceptSeed(s: { cancelled: boolean; pricedAlready: boolean; fallbackStarted: boolean }): boolean {
  return !s.cancelled && !s.pricedAlready && !s.fallbackStarted;
}

/** History rows to draw as "past calls": target time inside the chart and already
 *  reached (at or before the last bar). Calls still pending are the forward path. */
export function pastCalls<T extends { target_time: string; pred_price: number | null }>(
  rows: T[],
  t0: number,
  anchorT: number
): (T & { ts: number; pred_price: number })[] {
  return rows
    .map((r) => ({ ...r, ts: toSec(r.target_time) }))
    .filter((r): r is T & { ts: number; pred_price: number } => r.ts >= t0 && r.ts <= anchorT && r.pred_price != null && Number.isFinite(r.pred_price));
}

/** Band points for the rows that have a range (early replayed calls don't). */
export function bandPoints<T extends { ts: number; band_lo: number | null; band_hi: number | null }>(rows: T[]): { time: number; lo: number; hi: number }[] {
  const out: { time: number; lo: number; hi: number }[] = [];
  for (const r of rows) if (r.band_lo != null && r.band_hi != null && Number.isFinite(r.band_lo) && Number.isFinite(r.band_hi)) out.push({ time: r.ts, lo: r.band_lo, hi: r.band_hi });
  return out.sort((x, y) => x.time - y.time);
}

// ── Reading a call at a glance ───────────────────────────────────────────────

/** P(up) within this distance of 0.5 reads as "50/50": no directional call. */
export const FLAT_EPS = 0.005;
/** P(up) at least this far from 0.5 reads as a firm call rather than a lean. */
export const FIRM_EPS = 0.1;

export type Lean = { dir: 1 | -1 | 0; firm: boolean };

/** Direction and strength of a call from its P(up). Non-finite input is "no call". */
export function callLean(pUp: number | null | undefined): Lean {
  if (pUp == null || !Number.isFinite(pUp)) return { dir: 0, firm: false };
  const d = pUp - 0.5;
  if (Math.abs(d) < FLAT_EPS) return { dir: 0, firm: false };
  return { dir: d > 0 ? 1 : -1, firm: Math.abs(d) >= FIRM_EPS };
}

/** Two-to-four word reading of one horizon's call, e.g. "Leans up". A placeholder
 *  (stub) model never gets a directional reading, whatever its numbers say. */
export function callSummary(pUp: number | null | undefined, stub: boolean, exact = false): string {
  if (stub) return 'Placeholder · no real call';
  if (pUp == null || !Number.isFinite(pUp)) return 'No call yet';
  // `exact` (Family S): any lean off exactly 0.5 is the call that gets scored.
  const l = exact ? { dir: exactDir(pUp), firm: Math.abs(pUp - 0.5) >= FIRM_EPS } : callLean(pUp);
  if (l.dir === 0) return '50/50 · no lean';
  const word = l.dir > 0 ? 'up' : 'down';
  return l.firm ? `Calls ${word}` : `Leans ${word}`;
}

/** Diverging P(up) bar geometry, in percent of the track: a bar grows from the 50% centre
 *  toward 100% (up) or 0% (down), so a 50/50 call draws nothing. */
export function leanBar(pUp: number | null | undefined): { left: number; width: number } {
  if (pUp == null || !Number.isFinite(pUp)) return { left: 50, width: 0 };
  const p = Math.max(0, Math.min(1, pUp)) * 100;
  return p >= 50 ? { left: 50, width: p - 50 } : { left: p, width: 50 - p };
}

/** A logged call waiting on its outcome; provenance marks placeholders, which never score. */
type PendingRow = Provenance & { target_time: string; actual_price: number | null };

/** Milliseconds until the next unresolved call's target time (the next row that will be
 *  scored), or null when none is pending. Used to say what an empty track record waits on. */
export function nextResolutionIn(rows: PendingRow[] | null | undefined, now: number): number | null {
  let best: number | null = null;
  for (const r of rows ?? []) {
    // Placeholder calls are never scored, so they can't be the next one to score.
    if (r.actual_price != null || isPlaceholderCall(r, null)) continue;
    const t = Date.parse(r.target_time);
    if (!Number.isFinite(t)) continue;
    const ms = t - now;
    if (ms > 0 && (best == null || ms < best)) best = ms;
  }
  return best;
}

/** Unscored calls: how many are already due (target time passed, waiting to be scored) and
 *  how long until the next one comes due. */
export function unscoredStatus(rows: PendingRow[] | null | undefined, now: number): { due: number; nextMs: number | null } {
  let due = 0;
  for (const r of rows ?? []) {
    if (r.actual_price != null || isPlaceholderCall(r, null)) continue;
    const t = Date.parse(r.target_time);
    if (Number.isFinite(t) && t <= now) due += 1;
  }
  return { due, nextMs: nextResolutionIn(rows, now) };
}

/** What a horizon's empty track record is waiting for, in one line. */
export function emptyTrackText(
  rows: PendingRow[] | null | undefined,
  now: number,
  h: string,
  failed: boolean,
  /** target time of the live call for this horizon: the first result when nothing is logged yet */
  firstAt?: string | null
): string {
  if (!rows) return failed ? 'History unavailable · retrying' : 'Loading history';
  const { due, nextMs } = unscoredStatus(rows, now);
  if (due > 0) return `${due} ${h} call${due === 1 ? '' : 's'} due · waiting to be scored`;
  // Days-long horizons: a countdown in hours reads badly, so name the date instead.
  const firstIn = (ms: number) => (ms > 24 * 3600_000 ? `first results on ${fmtDateTimeUtc(now + ms)}` : `first scores in ${fmtCountdown(ms)}`);
  if (nextMs != null) return `No ${h} call scored yet · ${firstIn(nextMs)}`;
  const t = firstAt ? Date.parse(firstAt) : NaN;
  if (!rows.length && Number.isFinite(t) && t > now) return `No ${h} call scored yet · ${firstIn(t - now)}`;
  if (rows.some((r) => isPlaceholderCall(r, null))) return `Only placeholder ${h} calls so far · they are never scored`;
  return `No ${h} calls logged yet`;
}

// ── Model status ─────────────────────────────────────────────────────────────
export type ModelChipKind = 'stub' | 'none' | 'fallback' | 'unknown';

/** Known /live fallback_reason values → a plain-language cause. */
export const FALLBACK_REASONS: Record<string, string> = {
  tinker_unavailable: 'Primary model service unavailable',
  tinker_timeout: 'Primary model timed out',
  breaker_open: 'Primary model paused after repeated failures',
  llm_error: 'Primary model error',
};

/** One line for the backup tooltip's cause. Known reasons get friendly text; unknown
 *  ones are shown humanised ("new_reason" → "Primary model unavailable (new reason)");
 *  a missing reason falls back to a generic line. */
export function fallbackReasonText(reason: string | null | undefined): string {
  const key = (reason ?? '').trim().toLowerCase();
  if (FALLBACK_REASONS[key]) return FALLBACK_REASONS[key];
  const raw = key.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return raw ? `Primary model unavailable (${raw})` : 'Primary model unavailable';
}

/** Tooltip for placeholder calls. Names no model: no model made them. */
export const PLACEHOLDER_TITLE = 'Prediction models unavailable; placeholder values shown, not a forecast.';

type Provenance = { model_status?: string | null; fallback_reason?: string | null; is_stub?: boolean | null };

/** Snapshot-level provenance: the /live status string, or the snapshot itself (so its
 *  fallback_reason counts too). */
export type LiveProvenance = string | Provenance | null | undefined;
const snapOf = (live: LiveProvenance): Provenance => (live != null && typeof live === 'object' ? live : { model_status: live });
const isGbmError = (reason: string | null | undefined) => (reason ?? '').trim().toLowerCase() === 'gbm_error';

/** Whether the placeholder served a call: the snapshot is a stub, the row is flagged
 *  is_stub / model_status "stub", or the serve chain fell through the GBM too
 *  (fallback_reason "gbm_error": LLM → GBM → stub). A row without its own reason
 *  inherits a snapshot-level gbm_error unless it says it came from the live model.
 *  Such calls are never a forecast, a badge candidate or part of model accuracy. */
export function isPlaceholderCall(p: Provenance | null | undefined, live: LiveProvenance): boolean {
  const snap = snapOf(live);
  if (snap.model_status === 'stub') return true;
  if (!p) return false;
  if (p.is_stub === true || p.model_status === 'stub' || isGbmError(p.fallback_reason)) return true;
  if (p.fallback_reason) return false;
  const own = p.model_status ?? '';
  return (own === '' || own === 'fallback') && snap.model_status === 'fallback' && isGbmError(snap.fallback_reason);
}

/** Status-bar chip for the model behind the current calls. `live` (the primary model)
 *  and a missing status get no chip; anything unrecognised gets a neutral
 *  "status unknown" chip rather than passing as the primary model. */
export function modelChip(
  status: string | null | undefined,
  reason?: string | null,
  version?: string | null
): { kind: ModelChipKind; text: string; short: string; title: string } | null {
  if (status == null || status === '' || status === 'live') return null;
  if (status === 'stub') return { kind: 'stub', text: 'Model: placeholder', short: 'Placeholder', title: PLACEHOLDER_TITLE };
  if (status === 'none') return { kind: 'none', text: 'Model: no calls yet', short: 'No calls yet', title: 'No model has made a call yet' };
  // gbm_error: the backup failed too, so the placeholder served it; never call it a backup.
  if (status === 'fallback' && (reason ?? '').trim().toLowerCase() === 'gbm_error') return modelChip('stub');
  if (status === 'fallback') {
    const title = [
      `${fallbackReasonText(reason)}; price-only backup model in use.`,
      version ? `Model: ${version}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return { kind: 'fallback', text: 'Model: backup (price-only)', short: 'Backup model', title };
  }
  return { kind: 'unknown', text: 'Model: status unknown', short: 'Model: unknown', title: `The prediction service reported an unrecognised model status (${status})` };
}

/** The status the chip should show. Rows can report their own fallback while the
 *  snapshot still says `live` (or nothing); then the chip says backup, not primary. */
export function effectiveModelStatus(
  status: string | null | undefined,
  rows: Provenance[] | null | undefined,
  reason?: string | null
): string | null | undefined {
  if (status === 'stub' || status === 'none') return status;
  // Any placeholder row (the whole serve chain failed) wins over backup and live.
  const snap = { model_status: status, fallback_reason: reason };
  if ((rows ?? []).some((r) => isPlaceholderCall(r, snap))) return 'stub';
  if (status === 'fallback') return status;
  const known = status == null || status === '' || status === 'live';
  if (known && (rows ?? []).some((r) => isFallbackCall(r, status))) return 'fallback';
  return status;
}

/** Whether a call came from the price-only backup. A row's own provenance wins;
 *  otherwise it inherits the snapshot-level status. */
export function isFallbackCall(p: Provenance | null | undefined, live: LiveProvenance): boolean {
  if (!p || isPlaceholderCall(p, live)) return false;
  const liveStatus = snapOf(live).model_status;
  if (p.model_status != null && p.model_status !== '') return p.model_status === 'fallback';
  if (p.fallback_reason) return true;
  return liveStatus === 'fallback';
}

// ── Chart range, crosshair readout, full-screen state ────────────────────────

export type ChartRange = 'auto' | '12h' | '24h' | '3d';
export const CHART_RANGES: Exclude<ChartRange, 'auto'>[] = ['12h', '24h', '3d'];
const RANGE_S: Record<Exclude<ChartRange, 'auto'>, number> = { '12h': 12 * 3600, '24h': 24 * 3600, '3d': 72 * 3600 };

/** Left edge of the visible window. "auto" keeps the inline chart's default: all loaded bars
 *  on wide screens, the last 24h on phones. Never earlier than the first bar. */
export function rangeFrom(range: ChartRange, t0: number, anchorT: number, wide: boolean): number {
  if (range === 'auto') return wide ? t0 : Math.max(t0, anchorT - RANGE_S['24h']);
  return Math.max(t0, anchorT - RANGE_S[range]);
}

/** Linear interpolation on a time-sorted series, matching how the line is drawn between
 *  points. Null outside the series' span (the line isn't drawn there). */
export function interpAt(pts: { time: number; value?: number }[], t: number): number | null {
  const v = pts.filter((p): p is { time: number; value: number } => typeof p.value === 'number' && Number.isFinite(p.value));
  if (!v.length || t < v[0].time || t > v[v.length - 1].time) return null;
  let lo = 0;
  let hi = v.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (v[m].time <= t) lo = m;
    else hi = m;
  }
  const a = v[lo];
  const b = v[hi];
  if (t === a.time || a.time === b.time) return a.value;
  if (t === b.time) return b.value;
  return a.value + ((b.value - a.value) * (t - a.time)) / (b.time - a.time);
}

/** Band edges at time t, interpolated the same way as the drawn band. */
export function bandAt(band: { time: number; lo: number; hi: number }[], t: number): { lo: number; hi: number } | null {
  const lo = interpAt(band.map((b) => ({ time: b.time, value: b.lo })), t);
  const hi = interpAt(band.map((b) => ({ time: b.time, value: b.hi })), t);
  return lo == null || hi == null ? null : { lo, hi };
}

/** What the crosshair is over. `kind` says whether the call value is a past call (already
 *  due) or the forward path, so the readout can label it. */
export interface Readout {
  time: number;
  actual: number | null;
  call: number | null;
  band: { lo: number; hi: number } | null;
  kind: 'past' | 'forecast' | null;
  /** Forecasts: the horizon whose segment of the forward path is under the crosshair
   *  (each horizon's call can come from a different model). */
  fwdHorizon?: Horizon | null;
  /** Past calls: the hovered segment comes from a placeholder row, not a model. */
  pastStub?: boolean;
}

/** The forward-path segment at time t ends at the first drawn point at or after t. Points
 *  are ordered by time the way the line is (stable sort; on equal times the later horizon
 *  is the one drawn, as in ascUnique), so overdue or crossing horizons resolve the same. */
export function segmentHorizon(marks: { horizon: Horizon; time: number }[], t: number): Horizon | null {
  const sorted = [...marks].sort((a, b) => a.time - b.time);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].time < t) continue;
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].time === sorted[i].time) j++;
    return sorted[j].horizon;
  }
  return null;
}

/** The full-screen chart is open when the URL hash is #chart (so a shared link opens it
 *  and browser back closes it). */
export const CHART_HASH = '#chart';
export const isChartHash = (hash: string | null | undefined) => (hash ?? '').toLowerCase() === CHART_HASH;

/** Price extent of a band over the visible time range [from, to]: the points inside it plus
 *  the band interpolated at both edges, so sparse bands (forward points hours apart) still
 *  count where they cross the view's edges, exactly as the renderer draws them. */
export function bandExtent(band: { time: number; lo: number; hi: number }[], from: number, to: number): { minValue: number; maxValue: number } | null {
  let minValue = Infinity;
  let maxValue = -Infinity;
  const take = (lo: number, hi: number) => {
    if (lo < minValue) minValue = lo;
    if (hi > maxValue) maxValue = hi;
  };
  for (const d of band) if (d.time >= from && d.time <= to) take(d.lo, d.hi);
  for (const t of [from, to]) {
    if (!Number.isFinite(t)) continue;
    const e = bandAt(band, t);
    if (e) take(e.lo, e.hi);
  }
  return Number.isFinite(minValue) ? { minValue, maxValue } : null;
}

/** Which call the crosshair readout shows at time t. A past (already due) call wins
 *  wherever one is drawn, including the forecast's start point and due calls drawn past
 *  the last bar while bars lag; the forecast is shown only beyond the last past call. */
export function readoutKind(t: number, past: number | null, fwd: number | null, lastPastT: number | null): 'past' | 'forecast' | null {
  if (past != null && (fwd == null || (lastPastT != null && t <= lastPastT))) return 'past';
  if (fwd != null) return 'forecast';
  return null;
}

/** Whether the past-call line at time t is drawn from a placeholder row: either end of the
 *  segment under t (rows sorted by ts, as drawn) was a placeholder, not a model's call. */
export function pastPlaceholderAt(rows: (Provenance & { ts: number })[], t: number): boolean {
  const sorted = [...rows].sort((a, b) => a.ts - b.ts);
  if (!sorted.length || t < sorted[0].ts || t > sorted[sorted.length - 1].ts) return false;
  const i = sorted.findIndex((r) => r.ts >= t);
  const b = sorted[i];
  if (b.ts === t) return sorted.filter((r) => r.ts === t).some((r) => isPlaceholderCall(r, null));
  const a = sorted[i - 1];
  return isPlaceholderCall(a, null) || isPlaceholderCall(b, null);
}

/** Legend label for the forward path, from the calls it draws (each horizon's segment can
 *  come from a different source). Any placeholder wins: all → "placeholder", some →
 *  "partly placeholder"; then backup the same way; otherwise no suffix. */
export function forecastSuffix(drawn: { stub: boolean; backup: boolean }[]): string {
  const stubs = drawn.filter((d) => d.stub).length;
  if (stubs) return stubs === drawn.length ? ' (placeholder)' : ' (partly placeholder)';
  const backups = drawn.filter((d) => d.backup).length;
  if (backups) return backups === drawn.length ? ' (backup model)' : ' (partly backup)';
  return '';
}

/** Horizons whose calls the forward path draws: each one present, up to `upTo`, in order
 *  (the same set buildForwardPath uses). */
export function drawnHorizons(predictions: Prediction[], upTo: Horizon): Horizon[] {
  const maxH = horizonHours(upTo);
  return predictions
    .filter((p) => horizonHours(p.horizon) <= maxH)
    .sort((x, y) => horizonHours(x.horizon) - horizonHours(y.horizon))
    .map((p) => p.horizon);
}

// ── Forecast labels on the chart ─────────────────────────────────────────────
/** Which forward-marker labels to draw so none overlap. `x` is each marker's pixel
 *  position (null: off screen). The selected horizon always keeps its label; the others,
 *  furthest out first, are labelled only with at least `minGap` px to every kept label. */
export function pickMarkLabels(marks: { key: string; x: number | null }[], selected: string, minGap: number): Set<string> {
  const keep: { key: string; x: number }[] = [];
  const sel = marks.find((m) => m.key === selected && m.x != null && Number.isFinite(m.x));
  if (sel) keep.push({ key: sel.key, x: sel.x as number });
  const rest = marks
    .filter((m): m is { key: string; x: number } => m.key !== selected && m.x != null && Number.isFinite(m.x))
    .sort((a, b) => b.x - a.x);
  for (const m of rest) if (keep.every((k) => Math.abs(k.x - m.x) >= minGap)) keep.push(m);
  return new Set(keep.map((k) => k.key));
}

// ── Forecast strip ───────────────────────────────────────────────────────────
/** A call's chance read as a plain direction: "60% up", "54% down", or 50/50. */
export function chanceOf(pUp: number | null | undefined, exact = false): { pct: number; dir: 1 | -1 | 0; txt: string } | null {
  if (pUp == null || !Number.isFinite(pUp)) return null;
  const p = Math.max(0, Math.min(1, pUp));
  // `exact` (Family S): those probabilities sit within a few points of 50, so whole percents
  // would hide the lean that gets scored. One decimal, and no lean only at exactly 0.5 (the
  // API's called = None rule).
  if (exact) {
    const dir = exactDir(p);
    const pct = Math.round((dir < 0 ? 1 - p : p) * 1000) / 10;
    return { pct, dir, txt: pct.toFixed(1) };
  }
  const dir = callLean(p).dir;
  const pct = Math.round((dir < 0 ? 1 - p : p) * 100);
  return { pct, dir, txt: String(pct) };
}

function exactDir(p: number): 1 | -1 | 0 {
  return p > 0.5 ? 1 : p < 0.5 ? -1 : 0;
}

/** One sentence for the whole strip, from the calls that are real (placeholders excluded):
 *  "Leans up at every horizon", "Leans up at 4 of 5 horizons", "Mixed: up at 2, down at 2". */
/** Pass every horizon, placeholder or missing ones too (pUp null), so "every" stays true. */
export const FLAT_HEADLINE = 'No lean: every call is close to 50/50';

export function forecastHeadline(calls: { pUp: number | null | undefined; stub: boolean; exact?: boolean }[]): string | null {
  const real = calls.filter((c) => !c.stub && c.pUp != null && Number.isFinite(c.pUp));
  if (!real.length) return null;
  // `exact` (Family S): the same rule as its cards, a lean whenever p_up is not exactly 0.5.
  const dirOf = (c: { pUp: number | null | undefined; exact?: boolean }) => (c.exact ? exactDir(c.pUp as number) : callLean(c.pUp).dir);
  const up = real.filter((c) => dirOf(c) > 0).length;
  const down = real.filter((c) => dirOf(c) < 0).length;
  const n = real.length;
  // "every horizon" only when every horizon passed in has a real call; placeholder or
  // missing horizons make it "all N with a call".
  const of = (k: number) =>
    k === n ? (n === 1 ? 'at the one horizon called' : n === calls.length ? 'at every horizon' : `at all ${n} horizons with a call`) : `at ${k} of ${n} horizons`;
  if (!up && !down) return FLAT_HEADLINE;
  if (up > down && up * 2 > n) return `Leans up ${of(up)}`;
  if (down > up && down * 2 > n) return `Leans down ${of(down)}`;
  return `Mixed: up at ${up}, down at ${down}${n - up - down ? `, 50/50 at ${n - up - down}` : ''}`;
}

/** Shared vertical scale for the strip, in fractional change vs the live price: symmetric
 *  around 0 and wide enough for every band, so ranges keep their real size across horizons. */
export function stripScale(calls: { lo: number | null; hi: number | null; mid: number | null }[], floor = 0.005): number {
  let m = 0;
  for (const c of calls) for (const v of [c.lo, c.hi, c.mid]) if (v != null && Number.isFinite(v)) m = Math.max(m, Math.abs(v));
  // A little headroom, then round up to a tidy step so the axis labels read cleanly.
  const need = Math.max(floor, m * 1.08);
  const steps = [0.005, 0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5, 1];
  return steps.find((s) => s >= need) ?? need;
}

/** Position on a symmetric scale [-max, +max] as a percent from the top (0 = +max). */
export const stripY = (v: number, max: number) => Math.max(0, Math.min(100, 50 - (v / max) * 50));

// ── Track record ─────────────────────────────────────────────────────────────
type Scorable = Provenance & {
  target_time: string;
  p_up: number;
  hit: boolean | null;
  called?: 'up' | 'down' | null;
  outcome?: 'up' | 'down' | 'flat' | 'dead' | null;
  matured?: boolean | null;
  actual_price: number | null;
  base_price?: number | null;
  band_lo: number | null;
  band_hi: number | null;
  in_band?: boolean | null;
};

/** Whether the outcome landed inside the call's band (the API's flag, else computed). */
export function inBandOf(r: Pick<Scorable, 'in_band' | 'actual_price' | 'band_lo' | 'band_hi'>): boolean | null {
  if (r.in_band != null) return r.in_band;
  if (r.actual_price == null || !Number.isFinite(r.actual_price)) return null;
  // No range on this call (early replayed calls): nothing to land inside.
  if (r.band_lo == null || r.band_hi == null || !Number.isFinite(r.band_lo) || !Number.isFinite(r.band_hi)) return null;
  const lo = Math.min(r.band_lo, r.band_hi);
  const hi = Math.max(r.band_lo, r.band_hi);
  return r.actual_price >= lo && r.actual_price <= hi;
}

/** Direction a past call pointed, as the scorecard defines it: the API's `called` when
 *  sent, else the sign of p_up - 0.5 (exactly 0.5 is no call). Unlike callLean, there is no
 *  dead zone, so the page counts the same calls the server does. */
export function calledDir(r: Pick<Scorable, 'p_up' | 'called'>): -1 | 0 | 1 {
  if (r.called === 'up') return 1;
  if (r.called === 'down') return -1;
  if (r.called === null) return 0;
  if (r.p_up == null || !Number.isFinite(r.p_up) || r.p_up === 0.5) return 0;
  return r.p_up > 0.5 ? 1 : -1;
}

/** Calls that count toward a hit rate, as the scorecard counts them: matured (hit known),
 *  made by a model (not a placeholder), with a direction (not exactly 50/50) and a move to
 *  be right about (flat outcomes are left out). Oldest first. */
export function scoredCalls<T extends Scorable>(rows: T[] | null | undefined): T[] {
  return (rows ?? [])
    .filter((r) => r.hit != null && !isPlaceholderCall(r, null) && calledDir(r) !== 0 && r.outcome !== 'flat')
    .sort((a, b) => Date.parse(a.target_time) - Date.parse(b.target_time));
}

/** Matured model calls, flat outcomes and 50/50 calls included: the set the scorecard's
 *  band coverage counts (a range can hold the outcome whether or not the call had a side). */
export function maturedCalls<T extends Scorable>(rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter(
    (r) => (r.matured === true || r.hit != null || r.outcome != null || (r.actual_price != null && Number.isFinite(r.actual_price))) && r.matured !== false && !isPlaceholderCall(r, null),
  );
}

/** Hit rate over the last `window` scored calls at each call, once at least `minN` exist. */
export function rollingHitRate(rows: Scorable[], window = 20, minN = 10): { t: number; rate: number; n: number }[] {
  const s = scoredCalls(rows);
  const out: { t: number; rate: number; n: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    const from = Math.max(0, i - window + 1);
    const n = i - from + 1;
    if (n < minN) continue;
    let hits = 0;
    for (let j = from; j <= i; j++) if (s[j].hit) hits++;
    out.push({ t: toSec(s[i].target_time), rate: hits / n, n });
  }
  return out;
}

/** "Always up" baseline: the share of scored calls whose price rose from the call's base
 *  price. Null when no row carries both prices. */
export function alwaysUpRate(rows: Scorable[]): { rate: number; n: number } | null {
  const s = scoredCalls(rows).filter((r) => r.base_price != null && r.actual_price != null && Number.isFinite(r.base_price) && Number.isFinite(r.actual_price));
  if (!s.length) return null;
  return { rate: s.filter((r) => (r.actual_price as number) > (r.base_price as number)).length / s.length, n: s.length };
}

export interface CalBin {
  lo: number;
  hi: number;
  n: number;
  /** mean stated chance of the called direction */
  said: number;
  /** share that hit */
  happened: number;
  /** interval on `happened`, when the server supplies one */
  ci?: [number, number] | null;
  /** independent (non-overlapping) calls in the group, when known */
  nInd?: number | null;
}

/** Calibration buckets by the chance the model gave its called direction (max(p, 1−p)):
 *  "of the calls it gave ~60%, how many hit?". Empty buckets are dropped. */
export function calibrationBins(rows: Scorable[], edges = [0.5, 0.55, 0.6, 0.65, 0.7]): CalBin[] {
  const s = scoredCalls(rows).filter((r) => Number.isFinite(r.p_up));
  const bins = edges.map((lo, i) => ({ lo, hi: edges[i + 1] ?? 1, n: 0, saidSum: 0, hits: 0 }));
  for (const r of s) {
    const c = Math.max(r.p_up, 1 - r.p_up);
    let k = bins.length - 1;
    while (k > 0 && c < bins[k].lo) k--;
    const b = bins[k];
    b.n++;
    b.saidSum += c;
    if (r.hit) b.hits++;
  }
  return bins.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, said: b.saidSum / b.n, happened: b.hits / b.n }));
}

/** Fewest scored calls before calibration gets a verdict. */
export const MIN_CAL_N = 30;

/** Plain reading of calibration: how far, on average, "happened" sits from "said". */
export function calibrationVerdict(bins: CalBin[], tol = 0.03): { kind: 'few' | 'ok' | 'over' | 'under' | 'mixed'; text: string; gap: number | null } {
  const n = bins.reduce((a, b) => a + b.n, 0);
  if (n < MIN_CAL_N) return { kind: 'few', text: `Too few scored calls to judge yet (${n} of ${MIN_CAL_N})`, gap: null };
  const gap = bins.reduce((a, b) => a + (b.happened - b.said) * b.n, 0) / n;
  // Absolute gap too, so groups that are off in opposite directions can't cancel out.
  const absGap = bins.reduce((a, b) => a + Math.abs(b.happened - b.said) * b.n, 0) / n;
  const MIXED = { kind: 'mixed' as const, text: 'Mixed: too sure on some calls and not sure enough on others', gap };
  const OVER = { kind: 'over' as const, text: 'Overconfident: its calls hit less often than it said', gap };
  const UNDER = { kind: 'under' as const, text: 'Underconfident: its calls hit more often than it said', gap };
  if (absGap <= tol) return { kind: 'ok', text: 'Its chances have been about right', gap };
  if (bins.every((b) => b.ci)) {
    // A margin of error on every group: only groups whose interval misses the stated chance count.
    const off = bins.filter((b) => b.said < b.ci![0] || b.said > b.ci![1]);
    if (!off.length) return { kind: 'ok', text: 'About right, within the margin of error so far', gap };
    const under = off.some((b) => b.happened > b.said);
    const over = off.some((b) => b.happened < b.said);
    return under && over ? MIXED : under ? UNDER : OVER;
  }
  if (Math.abs(gap) <= tol) return MIXED;
  return gap < 0 ? OVER : UNDER;
}

/** One horizon's forward-test summary: hit rate, inside-band rate and the live baselines. */
export function trackSummary(rows: Scorable[] | null | undefined): { n: number; hitRate: number | null; inBand: number | null; nBand: number; alwaysUp: number | null } {
  const s = scoredCalls(rows ?? []);
  // Band coverage counts every matured call, as the scorecard does; the hit rate only scored ones.
  const band = maturedCalls(rows).map(inBandOf).filter((v): v is boolean => v != null);
  return {
    n: s.length,
    hitRate: s.length ? s.filter((r) => r.hit).length / s.length : null,
    inBand: band.length ? band.filter(Boolean).length / band.length : null,
    nBand: band.length,
    alwaysUp: alwaysUpRate(rows ?? [])?.rate ?? null,
  };
}

// ── Live scorecard adapter ───────────────────────────────────────────────────
/** One horizon's scorecard entry (keyed by horizon in the API). */
export function scorecardRow(sc: Scorecard | null | undefined, h: Horizon): ScorecardHorizon | null {
  const r = sc?.horizons?.[h];
  return r && typeof r === 'object' ? r : null;
}

/** 95% interval sized on independent calls. The API's ci95 is Wilson on every call, but
 *  overlapping calls (a 24h call every 30 min) are not independent, so that interval is too
 *  narrow. With n_independent below n, re-size it on n_independent; else keep the API's. */
export function independentCi(rate: number | null | undefined, n: number, nInd: number | null | undefined, ci95: [number, number] | null | undefined): [number, number] | null {
  if (rate == null || !Number.isFinite(rate) || !(n > 0)) return null;
  if (nInd != null && Number.isFinite(nInd) && nInd > 0 && nInd < n) return wilson(Math.round(rate * nInd), nInd);
  return ci95 && ci95.length === 2 ? ci95 : wilson(Math.round(rate * n), n);
}

/** Scorecard calibration bins (P(up) space) folded into "chance of the called direction"
 *  space, so they read like the client-side bins: a bin of 40% P(up) calls is a bin of 60%
 *  "down" calls, and its hit rate is the share that did not go up. */
export function calFromScorecard(bins: ScorecardCalBin[] | null | undefined): CalBin[] {
  // Fold each P(up) bin into the called direction (P(up) 0.4 is a 60% "down" call), then
  // merge the mirrored pair (0.4–0.5 with 0.5–0.6, …) so each confidence level shows once.
  const groups = new Map<number, CalBin[]>();
  for (const b of bins ?? []) {
    if (!b || !(b.n > 0) || b.mean_p == null || b.frac_up == null || !Number.isFinite(b.mean_p) || !Number.isFinite(b.frac_up)) continue;
    const up = b.mean_p >= 0.5;
    const said = up ? b.mean_p : 1 - b.mean_p;
    const happened = up ? b.frac_up : 1 - b.frac_up;
    const nInd = b.n_independent != null && Number.isFinite(b.n_independent) && b.n_independent > 0 ? b.n_independent : null;
    const raw = b.ci95 && b.ci95.length === 2 ? ((up ? [b.ci95[0], b.ci95[1]] : [1 - b.ci95[1], 1 - b.ci95[0]]) as [number, number]) : null;
    const ci = independentCi(happened, b.n, nInd, raw);
    const k = Math.min(4, Math.max(0, Math.floor((said - 0.5) * 10 + 1e-9)));
    const g = groups.get(k) ?? [];
    g.push({ lo: 0.5 + k / 10, hi: 0.6 + k / 10, n: b.n, said, happened, ci, nInd });
    groups.set(k, g);
  }
  return [...groups.values()]
    .map((g): CalBin => {
      if (g.length === 1) return g[0];
      const n = g.reduce((a, x) => a + x.n, 0);
      const said = g.reduce((a, x) => a + x.said * x.n, 0) / n;
      const happened = g.reduce((a, x) => a + x.happened * x.n, 0) / n;
      // Size the merged interval on independent calls, else keep the widest supplied one.
      const ind = g.every((x) => x.nInd != null) ? g.reduce((a, x) => a + (x.nInd as number), 0) : null;
      const ci: [number, number] | null =
        ind != null ? independentCi(happened, n, ind, null) : g.every((x) => x.ci) ? [Math.min(...g.map((x) => x.ci![0])), Math.max(...g.map((x) => x.ci![1]))] : null;
      return { lo: g[0].lo, hi: g[0].hi, n, said, happened, ci, nInd: ind };
    })
    .sort((a, b) => a.said - b.said);
}

export interface TrackStats {
  source: 'scorecard' | 'history';
  /** this horizon's scorecard status: warming_up shows counts only */
  status: ScorecardHorizonStatus | null;
  /** matured calls (scorecard) or scored calls (history) */
  n: number;
  /** calls the hit rate is over: flat outcomes and 50/50 calls left out */
  nScored: number;
  nIndependent: number | null;
  nFallback: number | null;
  nFlat: number | null;
  nNoCall: number | null;
  /** matured calls needed before the scorecard scores a horizon */
  minMatured: number | null;
  /** independent windows needed too (scorecard `min_independent`, else null) */
  minIndependent: number | null;
  hitRate: number | null;
  /** 95% interval, sized on independent calls */
  hitCi: [number, number] | null;
  inBand: number | null;
  /** calls the inside-range rate is over (replayed calls without a range are left out) */
  nBand: number | null;
  bandNominal: number | null;
  /** Brier skill vs always-50/50; >0 = its stated chances beat a coin flip */
  brierSkill: number | null;
  /** live baselines to beat, as hit rates */
  baselines: { key: string; label: string; rate: number }[];
  rolling: { t: number; rate: number; n: number }[];
  bins: CalBin[];
  /** where `bins` came from: the scorecard, or /history when the scorecard has none */
  binsSource: 'scorecard' | 'history';
  /** Family S (probability-only) details; absent on the price-path horizons */
  short?: ShortTrack;
}

/** Family S track details: no band, a log-loss skill vs climatology instead of hit-rate
 *  baselines, and dead (flat within one price step) calls counted separately. */
export interface ShortTrack {
  /** matured calls whose move stayed within one price step: left out of every rate */
  nDead: number | null;
  nLate: number | null;
  nUnfillable: number | null;
  /** distinct days with matured calls, and the floor the scorecard will require */
  nDays: number | null;
  minDays: number;
  /** the period the scorecard row covers, in days */
  days: number | null;
  /** log-loss skill vs climatology (always guessing the usual up/down mix); >0 beats it */
  skill: number | null;
  skillCi: [number, number] | null;
  /** climatology's own log loss and up share, for the tooltip */
  climatologyPUp: number | null;
}

/** Days of data the live scorecard will need before it rates a Family S horizon. */
export const SHORT_MIN_DAYS = 3;

const finN = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const finPair = (v: unknown): [number, number] | null => (Array.isArray(v) && v.length === 2 && finN(v[0]) && finN(v[1]) ? [v[0], v[1]] : null);

/** A Family S scorecard row: family "short", or a { value, ci95 } hit rate. */
export function isShortScorecardRow(r: ScorecardHorizon | null | undefined): boolean {
  if (!r) return false;
  if (typeof r.family === 'string') return r.family === 'short';
  return !!r.hit_rate && typeof r.hit_rate === 'object' && 'value' in r.hit_rate;
}

function shortTrackStats(sc: Scorecard | null | undefined, r: ScorecardHorizon, rows: HistoryRow[] | null | undefined): TrackStats {
  const hr = r.hit_rate && 'value' in r.hit_rate ? r.hit_rate : null;
  const sk = r.skill_vs_climatology ?? null;
  const minDays = finN(r.min_days) ? r.min_days : finN(sc?.min_days) ? sc.min_days : SHORT_MIN_DAYS;
  const short: ShortTrack = {
    nDead: finN(r.n_dead) ? r.n_dead : null,
    nLate: finN(r.n_late) ? r.n_late : null,
    nUnfillable: finN(r.n_unfillable) ? r.n_unfillable : null,
    nDays: finN(r.n_days) ? r.n_days : null,
    minDays,
    days: finN(r.days) ? r.days : null,
    skill: finN(sk?.log_loss) ? sk!.log_loss : null,
    skillCi: finPair(sk?.ci95),
    climatologyPUp: finN(r.baselines?.climatology?.p_up) ? r.baselines!.climatology!.p_up! : null,
  };
  const n = finN(r.n) ? r.n : 0;
  const nScored = finN(r.n_called) ? r.n_called : n;
  const ok = r.status === 'ok';
  const rate = ok && hr && finN(hr.value) && nScored > 0 ? hr.value : null;
  return {
    source: 'scorecard',
    status: r.status,
    n,
    nScored: ok ? nScored : 0,
    nIndependent: null,
    nFallback: null,
    nFlat: null,
    nNoCall: null,
    minMatured: finN(r.min_matured) ? r.min_matured : sc?.min_matured ?? null,
    minIndependent: null,
    hitRate: rate,
    hitCi: rate != null ? finPair(hr?.ci95) : null,
    // No band on probability-only calls.
    inBand: null,
    nBand: null,
    bandNominal: null,
    brierSkill: null,
    baselines: [],
    rolling: ok ? rollingHitRate(rows ?? []) : [],
    bins: ok ? calibrationBins(rows ?? []) : [],
    binsSource: 'history',
    short: ok ? short : { ...short, skill: null, skillCi: null },
  };
}

/** A Family S call whose move stayed within one price step (dead band): `dead`, or outcome "dead". */
export function isDeadRow(r: { dead?: boolean | null; outcome?: string | null }): boolean {
  return r.dead === true || r.outcome === 'dead';
}

/** Family S track from /history alone (no scorecard row yet): dead calls counted from the rows. */
function shortFromRows(rows: HistoryRow[] | null | undefined): ShortTrack {
  const rs = rows ?? [];
  const dead = rs.filter(isDeadRow).length;
  return { nDead: dead, nLate: null, nUnfillable: null, nDays: null, minDays: SHORT_MIN_DAYS, days: null, skill: null, skillCi: null, climatologyPUp: null };
}

/** The strongest bar to clear: the best live baseline, or a coin flip if that's higher. */
export function topBaseline(t: Pick<TrackStats, 'baselines'>): { key: string; label: string; rate: number } {
  return t.baselines.reduce((a, b) => (b.rate > a.rate ? b : a), { key: 'coin_flip', label: 'coin flip', rate: 0.5 });
}

/** The live track record for one horizon: the server scorecard when it covers this horizon
 *  (counts only while warming up), otherwise computed from the /history rows. */
export function trackStats(sc: Scorecard | null | undefined, h: Horizon, rows: HistoryRow[] | null | undefined, probOnly = false): TrackStats {
  const r = sc && sc.status !== 'pending' ? scorecardRow(sc, h) : null;
  if (r && isShortScorecardRow(r)) return shortTrackStats(sc, r, rows);
  const nominal = sc?.nominal_band_coverage != null && Number.isFinite(sc.nominal_band_coverage) ? sc.nominal_band_coverage : null;
  if (r) {
    const counts = {
      source: 'scorecard' as const,
      status: r.status,
      n: r.n ?? 0,
      nIndependent: r.n_independent ?? null,
      nFallback: r.n_fallback ?? null,
      nFlat: r.n_flat ?? null,
      nNoCall: r.n_no_call ?? null,
      minMatured: sc?.min_matured ?? null,
      minIndependent: sc?.min_independent ?? null,
      bandNominal: nominal,
    };
    if (r.status !== 'ok')
      // Warming up: too few matured calls to score; the API sends counts only, and the page
      // makes no rate claim of its own for this model version either.
      return { ...counts, nScored: 0, hitRate: null, hitCi: null, inBand: null, nBand: null, brierSkill: null, baselines: [], rolling: [], bins: [], binsSource: 'scorecard' };
    const hr = r.hit_rate && 'n' in r.hit_rate ? r.hit_rate : undefined;
    const baselines: TrackStats['baselines'] = [];
    const mo = r.baselines?.momentum?.hit_rate;
    if (mo && mo.n > 0 && mo.rate != null && Number.isFinite(mo.rate)) baselines.push({ key: 'momentum', label: 'momentum', rate: mo.rate });
    const cal = calFromScorecard(r.calibration);
    return {
      ...counts,
      nScored: hr?.n ?? 0,
      hitRate: hr && hr.n > 0 ? hr.rate : null,
      hitCi: hr && hr.n > 0 ? independentCi(hr.rate, hr.n, r.n_independent, hr.ci95) : null,
      inBand: r.band_coverage && r.band_coverage.n > 0 ? r.band_coverage.rate : null,
      nBand: r.band_coverage ? r.band_coverage.n : null,
      brierSkill: r.skill_vs_naive?.brier ?? null,
      baselines,
      rolling: (r.rolling ?? [])
        .filter((p) => p && p.hit_rate != null && Number.isFinite(p.hit_rate))
        .map((p) => ({ t: toSec(p.t), rate: p.hit_rate, n: p.n }))
        .sort((a, b) => a.t - b.t),
      // An absent, empty or all-unusable calibration falls back to the /history bins.
      ...(cal.length ? { bins: cal, binsSource: 'scorecard' as const } : { bins: calibrationBins(rows ?? []), binsSource: 'history' as const }),
    };
  }
  const s = trackSummary(rows);
  return {
    source: 'history',
    status: null,
    n: s.n,
    nScored: s.n,
    nIndependent: null,
    nFallback: null,
    nFlat: null,
    nNoCall: null,
    minMatured: null,
    minIndependent: null,
    hitRate: s.hitRate,
    hitCi: null,
    inBand: s.inBand,
    nBand: s.nBand,
    bandNominal: nominal,
    brierSkill: null,
    baselines: s.alwaysUp != null ? [{ key: 'always_up', label: 'always up', rate: s.alwaysUp }] : [],
    rolling: rollingHitRate(rows ?? []),
    bins: calibrationBins(rows ?? []),
    binsSource: 'history',
    ...(probOnly ? { inBand: null, nBand: null, bandNominal: null, short: shortFromRows(rows) } : {}),
  };
}

/** Family S lead line under the hit rate: log-loss skill vs climatology, with its interval
 *  when the API sends one. Null when there is no skill figure. */
export function shortSkillText(s: Pick<ShortTrack, 'skill' | 'skillCi'> | null | undefined): string | null {
  if (!s || s.skill == null) return null;
  const pct = fmtSkill;
  const base = 'always-guessing-the-usual-mix (climatology)';
  if (s.skill <= 0) return `Its chances do not beat ${base} on log loss so far (${pct(s.skill)}).`;
  if (!s.skillCi) return `Its chances beat ${base} on log loss by ${pct(s.skill)} so far; no interval yet, so this can swing a lot.`;
  if (s.skillCi[0] <= 0) return `Its chances beat ${base} on log loss by ${pct(s.skill)}, but within the margin of error (${pct(s.skillCi[0])} to ${pct(s.skillCi[1])}).`;
  return `Its chances beat ${base} on log loss by ${pct(s.skill)}, beyond the margin of error (${pct(s.skillCi[0])} to ${pct(s.skillCi[1])}).`;
}

/** Family S warming progress: "45 matured 1m calls · 1 of 3 days". */
export function shortWarmingLead(t: Pick<TrackStats, 'n' | 'short' | 'minMatured'>, h: string): string {
  const days = t.short?.nDays != null ? ` · ${fmtNum(t.short.nDays)} of ${fmtNum(t.short.minDays)} days` : '';
  const of = t.minMatured != null && t.n < t.minMatured ? ` of ${fmtNum(t.minMatured)}` : '';
  return `Warming up: ${fmtNum(t.n)}${of} matured ${h} call${t.n === 1 && !of ? '' : 's'}${days}`;
}

/** Family S warming rule: both floors the scorecard waits for. */
export function shortWarmingRule(t: Pick<TrackStats, 'short' | 'minMatured'>, h: string): string {
  const days = t.short?.minDays ?? SHORT_MIN_DAYS;
  return `The live scorecard rates ${h} once it has at least ${t.minMatured != null ? `${fmtNum(t.minMatured)} matured calls and ` : ''}${fmtNum(days)} days of them`;
}

/** Family S warming table cell: "warming up · 45 matured · 1/3 days", or
 *  "7 matured (min 20)" while below the matured floor (same wording as warmingCell). */
export function shortWarmingCell(t: Pick<TrackStats, 'n' | 'short' | 'minMatured'>): string {
  const days = t.short?.nDays != null ? ` · ${fmtNum(t.short.nDays)}/${fmtNum(t.short.minDays)} days` : '';
  const of = t.minMatured != null && t.n < t.minMatured ? ` (min ${fmtNum(t.minMatured)})` : '';
  return `warming up · ${fmtNum(t.n)} matured${of}${days}`;
}

/** Log-loss skill as a signed percent: +1.2%, −0.4%. */
export function fmtSkill(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)}%`;
}

/** Plain reading of a hit rate against a coin flip and every live baseline. */
export function beatsText(t: Pick<TrackStats, 'hitRate' | 'hitCi' | 'baselines'>): string | null {
  if (t.hitRate == null) return null;
  const bars = [{ label: 'a coin flip', rate: 0.5 }, ...t.baselines.map((b) => ({ label: `the ${b.label} baseline`, rate: b.rate }))];
  const top = bars.reduce((a, b) => (b.rate > a.rate ? b : a));
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  if (t.hitRate <= top.rate) return `That does not beat ${top.label} (${pct(top.rate)}) so far.`;
  // With an interval: only "clearly" ahead when the whole interval clears the bar.
  if (t.hitCi && t.hitCi[0] <= top.rate) return `Ahead of ${top.label} (${pct(top.rate)}), but within the margin of error so far.`;
  return `That beats ${bars.length > 1 ? 'a coin flip and every live baseline' : 'a coin flip'} so far${t.hitCi ? ', beyond the margin of error' : ''}.`;
}

/** Wilson score interval for k hits in n (95% by default). */
export function wilson(k: number, n: number, z = 1.96): [number, number] | null {
  if (!(n > 0)) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** Y range for the rolling hit-rate chart: 20–80% unless the data or a reference line goes
 *  past it, then widened in 10-point steps (within 0–100%) so nothing is clamped. */
export function rollingScale(rates: number[], refs: (number | null | undefined)[] = []): [number, number] {
  const v = [...rates, ...refs].filter((x): x is number => x != null && Number.isFinite(x));
  const mn = Math.min(...v, 1);
  const mx = Math.max(...v, 0);
  const lo = mn < 0.22 ? Math.max(0, Math.floor((mn - 0.02) * 10 + 1e-9) / 10) : 0.2;
  const hi = mx > 0.78 ? Math.min(1, Math.ceil((mx + 0.02) * 10 - 1e-9) / 10) : 0.8;
  return [lo, hi];
}

// ── How good is this (held-out backtest, in plain words) ────────────────────

export type QualityKind = 'few' | 'beats' | 'noise' | 'mixed' | 'none' | 'unknown';

/** One held-out horizon in plain words; also the Most-accurate gate. "Beats both" needs at
 *  least MIN_N_EFF independent test windows, an AUC above both baselines, and, where
 *  backtest.json publishes intervals, every interval on its edge above zero. */
/** `n`: how many horizons the correction covers (the test window's horizons; 5 for 1h–24h). */
export const holmNote = (n: number = HORIZONS.length) => `not significant after correcting for ${n} horizon${n === 1 ? '' : 's'}`;
export const HOLM_NOTE = holmNote();

export function qualityVerdict(r: BacktestHorizon | null | undefined, ex?: BacktestExtras | null, holmN: number = HORIZONS.length): { kind: QualityKind; short: string; text: string; holmFail?: boolean } {
  if (!r) return { kind: 'unknown', short: 'No result', text: 'No held-out result for this horizon.' };
  const n = typeof r.n_eff === 'number' && Number.isFinite(r.n_eff) ? r.n_eff : null;
  const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  if (!ok(r.model_auc))
    return { kind: 'unknown', short: 'Incomplete', text: 'The test has no skill score for the model, so there is nothing to judge.' };
  const h = heldOutRead(r, ex);
  if (h.beatsNaive == null || h.beatsSecond == null)
    return { kind: 'unknown', short: 'Incomplete', text: 'The test is missing a baseline, so there is nothing fair to compare against.' };
  if (n == null || n < MIN_N_EFF)
    return {
      kind: 'few',
      short: 'Too few tests',
      text: `Only ${n == null ? 'an unknown number of' : n} independent test windows (needs ${MIN_N_EFF}), too few to tell skill from luck.`,
    };
  const po = h.modelIsPriceOnly ? 'This horizon uses price data only, so it is compared with a coin flip instead of with itself. ' : '';
  const bars = `the naive baseline and ${h.second === 'coin_flip' ? 'a coin flip' : 'the price-only model'}`;
  const tail = ' Direction accuracy below can rank them differently.';
  if (h.beatsNaive && h.beatsSecond) {
    if (h.clear === false)
      return { kind: 'noise', short: 'Within noise', text: `${po}Its skill score (AUC) is ahead of ${bars} on paper, but the 95% interval on its log-loss edge includes zero, so it could be luck.${tail}` };
    if (h.ciGate && h.holm === false)
      return {
        kind: 'beats',
        short: 'Beats both*',
        holmFail: true,
        text: `${po}Its log-loss edge over the naive baseline and a coin flip is above zero even at the low end of its 95% interval, but it is ${holmNote(holmN)} (Holm), so it is not marked most accurate.${tail}`,
      };
    if (h.ciGate)
      return {
        kind: 'beats',
        short: 'Beats both',
        text: `${po}Its log-loss edge over the naive baseline and a coin flip is above zero even at the low end of its 95% interval${h.holm === true ? `, and it stays significant after correcting for ${holmN} horizon${holmN === 1 ? '' : 's'}` : ''}.${tail}`,
      };
    return {
      kind: 'beats',
      short: 'Beats both',
      text: `${po}Its skill score (AUC) beats ${bars} on the held-out test by a small margin${h.clear ? ', and its log-loss edge is above zero even at the low end of its 95% interval' : ''}.${tail}`,
    };
  }
  if (h.beatsNaive || h.beatsSecond) {
    const yes = h.beatsNaive ? 'the naive baseline' : h.second === 'coin_flip' ? 'a coin flip' : 'the price-only model';
    const no = h.beatsNaive ? (h.second === 'coin_flip' ? 'a coin flip' : 'the price-only model') : 'the naive baseline';
    return { kind: 'mixed', short: 'Mixed', text: `${po}Its skill score (AUC) beats ${yes} but not ${no}.${tail}` };
  }
  return { kind: 'none', short: 'No better', text: `${po}Its skill score (AUC) is no better than a simple baseline on the held-out test.${tail}` };
}

/** One edge interval in plain words, e.g. "+0.64% better log loss than a coin flip
 *  (95% interval +0.45% to +0.80%, 349 test days)". */
export function edgeText(e: HeldOutRead['edges'][number]): string {
  const pct = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(2)}%`;
  return `${pct(e.point)} log-loss skill vs ${e.vs} (95% interval ${pct(e.ci[0])} to ${pct(e.ci[1])}${e.days ? `, ${e.days} test days` : ''})${e.ci[0] > 0 ? '' : ', which includes zero'}.`;
}

/** Typical miss of the price call vs the naive guess, in plain words (mae as fractions). */
export function typicalMissText(mae: number | null | undefined, naive: number | null | undefined): string | null {
  if (mae == null || !Number.isFinite(mae)) return null;
  const m = `${(mae * 100).toFixed(2)}%`;
  if (naive == null || !Number.isFinite(naive) || naive <= 0) return `Its price call missed by ${m} on a typical call.`;
  const d = mae / naive - 1;
  const cmp = Math.abs(d) < 0.01 ? 'about the same as' : d < 0 ? `${Math.round(-d * 100)}% closer than` : `${Math.round(d * 100)}% further off than`;
  return `Its price call missed by ${m} on a typical call, ${cmp} the naive guess (${(naive * 100).toFixed(2)}%).`;
}

/** Brier skill in plain words: >0 means its stated chances beat the baseline's. */
export function brierText(s: number | null | undefined): string | null {
  if (s == null || !Number.isFinite(s)) return null;
  const v = `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(3)}`;
  if (Math.abs(s) < 0.005) return `Its stated chances were about as good as the baseline's (Brier skill ${v}; 0 means no better).`;
  return s > 0
    ? `Its stated chances were slightly better than the baseline's (Brier skill ${v}; 0 means no better).`
    : `Its stated chances were worse than the baseline's (Brier skill ${v}; 0 means no better).`;
}

export type CallSource = 'model' | 'placeholder' | 'backup';

/** Note under "How good is this" when calls showing now are not the tested model. Covers the
 *  selected horizon and any other horizon, so no row reads as describing a call it does not. */
export function qualityCallNote(selected: string, calls: { horizon: string; source: CallSource }[], allPlaceholder = false): string | null {
  if (allPlaceholder) return 'The calls showing now are placeholder values, not this model. These results are for the model, not the placeholder.';
  const list = (hs: string[]) => (hs.length < 2 ? hs.join('') : `${hs.slice(0, -1).join(', ')} and ${hs[hs.length - 1]}`);
  const of = (src: CallSource) => calls.filter((c) => c.source === src).map((c) => c.horizon);
  const parts: string[] = [];
  const ph = of('placeholder');
  const bk = of('backup');
  const every = (hs: string[]) => calls.length > 1 && hs.length === calls.length;
  if (ph.length)
    parts.push(every(ph) ? 'Every call showing now is a placeholder value, not this model.' : `The ${list(ph)} ${ph.length > 1 ? 'calls showing now are placeholders' : 'call showing now is a placeholder value'}, not this model.`);
  if (bk.length)
    parts.push(
      every(bk)
        ? 'Every call showing now comes from the backup (price-only) model, not the model tested here.'
        : `The ${list(bk)} ${bk.length > 1 ? 'calls showing now come' : 'call showing now comes'} from the backup (price-only) model, not the model tested here.`,
    );
  // Lead with the selected horizon's note so the detail on the right is never misread.
  const selSrc = calls.find((c) => c.horizon === selected)?.source;
  if (selSrc === 'placeholder' && bk.length) parts.unshift(...parts.splice(0, 1));
  if (selSrc === 'backup' && ph.length) parts.unshift(...parts.splice(1, 1));
  return parts.length ? parts.join(' ') : null;
}

const FEATURE_WORDS: Record<string, string> = {
  price: 'price history only',
  price_attn: 'price history and X mention volume',
  price_attn_sent: 'price history, X mention volume and X post sentiment',
  price_long: 'longer-range price history',
};

/** What the model reads, per horizon, from backtest.json's frozen feature sets, e.g. "The model uses
 *  price history only at 1h, 3h, 6h and 12h, and price history and X mention volume at 24h."
 *  Null when the sets are not published (the page then makes no per-feature claim). */
export function featureSentence(extras: Backtest['extras'] | null | undefined, order: readonly Horizon[]): { text: string; sentiment: boolean } | null {
  const groups = new Map<string, Horizon[]>();
  for (const h of order) {
    const f = extras?.[h]?.feature_set;
    if (!f) continue;
    groups.set(f, [...(groups.get(f) ?? []), h]);
  }
  if (!groups.size) return null;
  const list = (hs: string[]) => (hs.length < 2 ? hs.join('') : `${hs.slice(0, -1).join(', ')} and ${hs[hs.length - 1]}`);
  const parts = [...groups.entries()].map(([f, hs]) => `${FEATURE_WORDS[f] ?? `the "${f}" feature set`} at ${list(hs)}`);
  const text = groups.size === 1 ? `The model uses ${parts[0]}.` : `The model uses ${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}.`;
  return { text, sentiment: [...groups.keys()].some((f) => f.includes('sent')) };
}

/** Right-edge room for the time axis: the last tick label is centred on the last bar, so at
 *  the plot edge it clips into the price scale ("07:"). Extends the logical range so the last
 *  bar sits at least padPx in from the edge. The chart draws no ticks past the last bar,
 *  so nothing else lands in the gap. Returns the range unchanged if it already has the room. */
export function padLogicalRight(r: LogicalRange, plotWidth: number, padPx: number): LogicalRange {
  const bars = r.to - r.from;
  if (!(bars > 0) || !(plotWidth > padPx) || !(padPx > 0)) return r;
  const need = (padPx * bars) / (plotWidth - padPx);
  return { from: r.from, to: Math.max(r.to, r.to + need) };
}

// ── Live / replayed record ───────────────────────────────────────────────────
/** The replayed record's label, everywhere it is named in full. */
export const REPLAY_LABEL = 'Replayed (model trained before this period)';

/** Which record the track record opens on: Live, unless the live scorecard is still pending
 *  (no live call has matured), in which case the replayed record is the only one to show. */
export function defaultTrackSource(live: Pick<Scorecard, 'status'> | null | undefined): TrackSource {
  return live?.status === 'pending' ? 'replay' : 'live';
}

/** A /scorecard answer for the requested record, or null when it is malformed or echoes the
 *  other record (so live numbers are never shown as replayed, or replayed ones as live). */
export function acceptScorecard(sc: unknown, want: TrackSource): Scorecard | null {
  if (!sc || typeof sc !== 'object') return null;
  const o = sc as Scorecard;
  if (!o.status || !o.horizons || typeof o.horizons !== 'object' || Array.isArray(o.horizons)) return null;
  if ((o.source ?? 'live') !== want) return null;
  return o;
}

/** /history rows for the requested record, or null when any row says it is from the other one.
 *  Rows without the field are kept only for live (older APIs had no replayed record). */
export function acceptHistoryRows(rows: HistoryRow[], want: TrackSource): HistoryRow[] | null {
  for (const r of rows) if ((r.source ?? 'live') !== want) return null;
  return rows;
}

/** The replayed record's period from the scorecard's versions, e.g. ["2026-11-02T…", "2026-12-17T…"]. */
export function recordSpan(sc: Pick<Scorecard, 'versions'> | null | undefined): [string, string] | null {
  const v = (sc?.versions ?? []).filter((x) => x && x.first && x.last);
  if (!v.length) return null;
  const first = v.map((x) => x.first).sort()[0];
  const last = v.map((x) => x.last).sort().slice(-1)[0];
  return [first, last];
}

// ── Warming-up floors ────────────────────────────────────────────────────────
/** Floors a horizon must clear before the live scorecard rates it. */
export const DEFAULT_MIN_MATURED = 20;
export const DEFAULT_MIN_INDEPENDENT = 10;

const floorOf = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : dflt);

/** Both floors from the payload, with the defaults when absent (APIs before `min_independent`). */
export function warmingFloors(t: Pick<TrackStats, 'minMatured' | 'minIndependent'>): { matured: number; independent: number } {
  return { matured: floorOf(t.minMatured, DEFAULT_MIN_MATURED), independent: floorOf(t.minIndependent, DEFAULT_MIN_INDEPENDENT) };
}

/** "Warming up: 139 matured 12h calls (min 20), 6 of 10 independent windows". The matured
 *  count is not written as a fraction of its floor: past the floor, "139 of 20" reads wrong. */
export function warmingLead(t: Pick<TrackStats, 'n' | 'nIndependent' | 'minMatured' | 'minIndependent'>, h: string): string {
  const f = warmingFloors(t);
  const ind = t.nIndependent != null ? `${fmtNum(t.nIndependent)} of ${fmtNum(f.independent)} independent windows` : `needs ${fmtNum(f.independent)} independent windows`;
  return `Warming up: ${fmtNum(t.n)} matured ${h} call${t.n === 1 ? '' : 's'} (min ${fmtNum(f.matured)}), ${ind}`;
}

/** Compact table cell: "warming up · 139 matured (min 20) · 6/10 independent" */
export function warmingCell(t: Pick<TrackStats, 'n' | 'nIndependent' | 'minMatured' | 'minIndependent'>): string {
  const f = warmingFloors(t);
  return `warming up · ${fmtNum(t.n)} matured (min ${fmtNum(f.matured)}) · ${t.nIndependent != null ? fmtNum(t.nIndependent) : '—'}/${fmtNum(f.independent)} independent`;
}

/** The banner's rule: both floors, named once. */
export function warmingRule(t: Pick<TrackStats, 'minMatured' | 'minIndependent'>): string {
  const f = warmingFloors(t);
  return `The live scorecard scores a horizon once this model has at least ${fmtNum(f.matured)} matured calls and ${fmtNum(f.independent)} independent (non-overlapping) windows there`;
}

// ── /predict index ───────────────────────────────────────────────────────────
/** One coin's row on the index, from that coin's /live (and the 404 when it has no routes). */
export type CoinRowStatus = 'loading' | 'live' | 'backup' | 'placeholder' | 'warming' | 'soon' | 'research' | 'stale' | 'unavailable';

export const COIN_STATUS_LABEL: Record<CoinRowStatus, string> = {
  loading: 'Loading',
  live: 'Live',
  backup: 'Live · backup model',
  placeholder: 'Placeholder',
  warming: 'Warming up',
  soon: 'Coming soon',
  research: 'Research',
  stale: 'Delayed',
  unavailable: 'Unavailable',
};

/** How old a /live snapshot's `as_of` may be before the page stops calling it Live.
 *  The API stamps `as_of` from the latest 1m price bar, so a healthy snapshot is at most a
 *  minute or two old (the DEX-priced research coin runs a few minutes behind). Ten minutes is
 *  well past that jitter and well short of the 30-minute call cadence, so a pipeline that has
 *  stopped writing reads Delayed before its next call would have been due. */
export const LIVE_STALE_MS = 10 * 60_000;

/** True when a snapshot answered (HTTP 200) but its data is old: `as_of` older than
 *  LIVE_STALE_MS against `now`. A missing or unparseable `as_of` is not proof of staleness. */
export function snapshotStale(asOf: string | null | undefined, now: number, maxAgeMs: number = LIVE_STALE_MS): boolean {
  if (!asOf) return false;
  const t = Date.parse(asOf);
  return Number.isFinite(t) && now - t > maxAgeMs;
}

/** `now`: when given, a snapshot whose `as_of` is older than LIVE_STALE_MS reads Delayed,
 *  exactly like a failed poll, so an API that keeps answering 200 with frozen data never
 *  reads Live. */
export function coinRowStatus(s: { live: LiveSnapshot | null; notFound: boolean; failed: boolean; status?: CoinStatus | null; now?: number }): CoinRowStatus {
  // The coins API (or its fallback in COINS) wins: research coins have no model by design,
  // pending ones read coming soon whatever /live says.
  if (s.status === 'research') return 'research';
  if (s.status === 'pending' || s.notFound) return 'soon';
  if (!s.live) return s.failed ? 'unavailable' : 'loading';
  const ms = s.live.model_status ?? '';
  if (ms === 'none') return 'soon';
  // The latest poll failed, or answered with old data: the row still shows its last reading,
  // but never as Live.
  if (s.failed || (s.now != null && snapshotStale(s.live.as_of, s.now))) return 'stale';
  if (ms === 'warming_up' || ms === 'warming') return 'warming';
  const preds = Array.isArray(s.live.predictions) ? s.live.predictions : [];
  if (!preds.length) return 'warming';
  const eff = effectiveModelStatus(ms, preds, s.live.fallback_reason);
  if (eff === 'stub') return 'placeholder';
  if (eff === 'fallback') return 'backup';
  return 'live';
}

export type IndexCall = { h: Horizon; kind: 'none' } | { h: Horizon; kind: 'placeholder' } | { h: Horizon; kind: 'call'; dir: 1 | -1 | 0; pct: number };

/** The latest call per horizon, compact. Placeholder calls never get a direction. */
export function latestCalls(live: LiveSnapshot | null): IndexCall[] {
  const preds = live && Array.isArray(live.predictions) ? live.predictions : [];
  return HORIZONS.map((h): IndexCall => {
    const p = preds.find((x) => x.horizon === h);
    if (!p) return { h, kind: 'none' };
    if (isPlaceholderCall(p, live)) return { h, kind: 'placeholder' };
    const c = chanceOf(p.p_up);
    return c ? { h, kind: 'call', dir: c.dir, pct: c.pct } : { h, kind: 'none' };
  });
}

const listOf = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** One-line held-out read for the index, using the page's own gate ("beats" = beats both
 *  baselines, with a log-loss edge clear of zero where published, on enough test windows).
 *  First test window only, like the page's default. Null when there's no backtest. */
export function heldOutHeadline(bt: Backtest | null | undefined): string | null {
  if (!bt || !Array.isArray(bt.horizons) || !bt.horizons.length) return null;
  const win = bt.windows?.[0]?.id ?? null;
  const rows = bt.horizons.filter((r) => !r.window || !win || r.window === win);
  const beats = HORIZONS.flatMap((h) => {
    const r = rows.find((x) => x.horizon === h);
    const v = r ? qualityVerdict(r, extrasFor(r, bt.extras, bt.windows)) : null;
    return v?.kind === 'beats' ? [v.holmFail ? `${h}*` : h] : [];
  });
  if (!beats.length) return 'No horizon beats both baselines yet';
  if (beats.length === HORIZONS.length && !beats.some((b) => b.endsWith('*'))) return 'Beats both baselines at every horizon';
  return `Beats both baselines at ${listOf(beats)}`;
}

/** Whether X sentiment is tracked for this coin. False only when /live reports no posts
 *  (posts_24h null or 0) AND lists its feeds with no X ingest started (x_search and x_counts
 *  absent or not_started), as on price-only coins. Without a feeds list, assume tracked. */
export function xTracked(live: Pick<LiveSnapshot, 'sentiment' | 'feeds'> | null | undefined): boolean {
  if (!live) return true;
  const posts = live.sentiment?.posts_24h;
  if (posts != null && Number.isFinite(posts) && posts > 0) return true;
  const f = live.feeds;
  if (!f || typeof f !== 'object') return true;
  const started = (k: string) => f[k] != null && f[k].status !== 'not_started';
  return started('x_search') || started('x_counts');
}

/** What a failed /live poll means. Once the API has answered, keep the last reading (stale),
 *  even on a later 404. Before that, a 404 means this coin has no predict routes yet ("Model
 *  coming soon", never sample data), and a coin already coming soon stays so through a
 *  transient error. Any other failure falls back to labelled sample data. */
export function liveFailureMode(s: { everLive: boolean; soon?: boolean; status: number | null }): 'stale' | 'soon' | 'sample' {
  if (s.everLive) return 'stale';
  if (s.soon || s.status === 404) return 'soon';
  return 'sample';
}

/** True when the open group has model calls (not placeholder, not base rate) but none of them
 *  is the "most accurate" horizon, so the strip's lean gets "· no proven edge yet". Never
 *  before the backtest has loaded (a badge may still come), and never on the flat headline,
 *  which claims no lean to qualify. */
export function leanUnproven(
  calls: readonly { horizon: string; called: boolean; baseRate: boolean }[],
  best: string | null | undefined | ReadonlySet<string>,
  opts: { backtestLoaded?: boolean; headline?: string | null } = {},
): boolean {
  if (opts.backtestLoaded === false || opts.headline === FLAT_HEADLINE) return false;
  const model = calls.filter((c) => c.called && !c.baseRate);
  const has = (h: string) => (best instanceof Set ? best.has(h) : h === best);
  return model.length > 0 && !model.some((c) => has(c.horizon));
}

// ── Backtest families ────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ROW_NUMS = ['model_auc', 'price_only_acc', 'price_only_auc', 'naive_acc', 'naive_auc', 'baseline_acc', 'baseline_auc', 'brier_skill', 'direction_hit_rate', 'band_coverage', 'mae_pct', 'naive_mae_pct', 'ret_after_fees', 'ret_buy_hold'] as const;

/** A families.short skill block ({ log_loss, log_loss_ci95, … }) in the extras' shape. */
function familySkill(v: unknown): BacktestExtras['skill_vs_climatology'] {
  if (!isObj(v)) return null;
  const ci = finPair(v.log_loss_ci95 ?? v.ci95);
  const point = numOrNull(v.log_loss ?? v.logloss_skill);
  if (point == null) return null;
  return { logloss_skill: point, logloss_skill_ci95: ci, p_one_sided: numOrNull(v.p_one_sided), n_blocks: numOrNull(v.n_blocks), block_days: numOrNull(v.block_days) };
}

/** A families.short row ({ auc, hit_rate, n, … }) as a backtest row, plus its extras. Rows
 *  already in the backtest shape pass through. */
function familyRow(r: Record<string, unknown>): { row: Record<string, unknown>; ex: BacktestExtras | null } {
  if ('model_auc' in r || 'model_acc' in r) return { row: r, ex: null };
  const clim = familySkill(r.skill_vs_climatology);
  const naive = familySkill(r.skill_vs_naive);
  const row = { ...r, model_auc: r.auc, model_acc: r.hit_rate, direction_hit_rate: r.hit_rate, test_n: r.n_scored ?? r.n, baseline_auc: 0.5 };
  const ex: BacktestExtras = {
    serve: typeof r.serve === 'string' ? r.serve : null,
    caveat: typeof r.caveat === 'string' ? r.caveat : null,
    logloss_model: numOrNull(r.log_loss),
    logloss_climatology: numOrNull(r.log_loss_climatology),
    skill_vs_climatology: clim,
    skill_vs_naive: naive,
  };
  return { row, ex };
}

/** One family's rows: an array of rows, or an object keyed by horizon. */
function familyRows(v: unknown): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.filter(isObj);
  if (isObj(v)) return Object.entries(v).filter(([, r]) => isObj(r)).map(([h, r]) => ({ horizon: h, ...(r as Record<string, unknown>) }));
  return [];
}

/** /backtest with any `families` (e.g. families.short, the minutes test) folded into the usual
 *  windows / horizons / extras, so every family renders the same way. The family may send
 *  `windows` or a single `window`, and its rows as a list or keyed by horizon. Rows already at
 *  the top level win; family rows without a window take the family's window. Null when the
 *  payload has no usable rows anywhere. */
export function normalizeBacktest(raw: unknown): Backtest | null {
  if (!isObj(raw)) return null;
  const windows: Backtest['windows'] = Array.isArray(raw.windows) ? [...(raw.windows as Backtest['windows'])] : [];
  const horizons: BacktestHorizon[] = Array.isArray(raw.horizons) ? [...(raw.horizons as BacktestHorizon[])] : [];
  const extras: NonNullable<Backtest['extras']> = isObj(raw.extras) ? { ...(raw.extras as NonNullable<Backtest['extras']>) } : {};
  const fams = isObj(raw.families) ? raw.families : {};
  let variantsShort: number | null = numOrNull(raw.variants_tried_short);
  let extrasAdded = false;
  for (const [name, fam] of Object.entries(fams)) {
    if (!isObj(fam)) continue;
    const fw: Backtest['windows'] = (Array.isArray(fam.windows) ? fam.windows : isObj(fam.window) ? [fam.window] : []).filter(
      (w): w is Backtest['windows'][number] => isObj(w) && typeof w.id === 'string',
    );
    const rows = familyRows(fam.horizons ?? fam.rows);
    if (!rows.length) continue;
    const first = rows[0];
    const fallbackId = fw[0]?.id ?? (typeof fam.window === 'string' ? fam.window : `${name}_test`);
    if (!fw.length)
      fw.push({ id: fallbackId, label: typeof fam.label === 'string' ? fam.label : name === 'short' ? 'Minutes test, read once' : `${name} test`, start: String(first.test_start ?? ''), end: String(first.test_end ?? ''), model: typeof fam.model === 'string' && !fam.model.includes('@') ? fam.model : 'gbm' });
    for (const w of fw) if (!windows.some((x) => x.id === w.id)) windows.push(w);
    for (const raw of rows) {
      const { row: r, ex: rowEx } = familyRow(raw);
      const h = r.horizon as string;
      if (rowEx && !(h in extras)) {
        (extras as Record<string, unknown>)[h] = rowEx;
        extrasAdded = true;
      }
      const win = typeof r.window === 'string' ? r.window : fallbackId;
      if (horizons.some((x) => x.horizon === h && x.window === win)) continue;
      const row = { ...r, horizon: h, window: win, test_n: numOrNull(r.test_n) ?? 0, n_eff: numOrNull(r.n_eff), model_acc: numOrNull(r.model_acc) ?? NaN, test_start: String(r.test_start ?? ''), test_end: String(r.test_end ?? '') } as Record<string, unknown>;
      for (const k of ROW_NUMS) row[k] = numOrNull(r[k]);
      horizons.push(row as unknown as BacktestHorizon);
    }
    if (isObj(fam.extras))
      for (const [h, ex] of Object.entries(fam.extras))
        if (isObj(ex) && !(h in extras)) {
          (extras as Record<string, unknown>)[h] = ex;
          extrasAdded = true;
        }
    if (name === 'short' && variantsShort == null) variantsShort = numOrNull(fam.variants_tried);
  }
  if (!horizons.length && !Array.isArray(raw.horizons)) return null;
  // Without families the payload passes through as before (extras untouched, windows defaulted).
  const out = { ...(raw as unknown as Backtest), windows, horizons, ...(extrasAdded ? { extras } : {}) };
  if (variantsShort != null) out.variants_tried_short = variantsShort;
  delete (out as { families?: unknown }).families;
  return out;
}

/** Main chart panel title. Probability-only groups (Family S) draw no predicted price, so the
 *  title says "calls"; every other group keeps its title unchanged. */
export function chartTitle(probOnly: boolean): string {
  return probOnly ? 'Actual vs calls · last 72h' : 'Actual vs predicted · 30m bars';
}

/** The held-out badge note. Family S ("beats baselines") names every badged horizon, then
 *  states each caveat only for the horizons horizon_meta attaches it to. Other families keep
 *  "Most accurate at …: caveat." per caveat. */
export function badgeNote(beats: readonly string[], groups: readonly { hs: readonly string[]; caveat: string; beats: boolean }[]): string | null {
  const parts = [
    beats.length ? `Beats baselines at ${fmtList(beats)}.` : null,
    ...groups.map((g) => (g.beats ? `${fmtList(g.hs)}: ${g.caveat}.` : `Most accurate at ${g.hs.join(', ')}: ${g.caveat}.`)),
  ].filter((x): x is string => !!x);
  return parts.length ? parts.join(' ') : null;
}
