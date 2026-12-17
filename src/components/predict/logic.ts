// Pure helpers for /predict, kept free of React and the chart library so they can be
// unit-tested (see logic.test.ts).

import { HORIZON_HOURS, type BacktestHorizon, type HistoryRow, type Horizon, type Prediction } from './types';
import { fmtCountdown, toSec } from './format';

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
  const maxH = HORIZON_HOURS[horizon];
  const preds = predictions
    .filter((p) => HORIZON_HOURS[p.horizon] <= maxH)
    .sort((x, y) => HORIZON_HOURS[x.horizon] - HORIZON_HOURS[y.horizon]);
  const points: ForwardPoint[] = [];
  const band: ForwardBand[] = [];
  const p0 = anchorP ?? preds[0]?.pred_price;
  if (p0 == null || !preds.length) return { points, band, preds };
  points.push({ time: anchorT, value: p0 });
  band.push({ time: anchorT, lo: p0, hi: p0 });
  for (const p of preds) {
    const t = forwardTime(p, anchorT);
    points.push({ time: t, value: p.pred_price });
    band.push({ time: t, lo: p.band_lo, hi: p.band_hi });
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
export function bestHorizon(rows: BacktestHorizon[] | undefined): Horizon | null {
  const beats = (rows ?? []).filter(
    (r) =>
      r.model_auc != null &&
      r.price_only_auc != null &&
      r.naive_auc != null &&
      typeof r.n_eff === 'number' &&
      Number.isFinite(r.n_eff) &&
      r.n_eff >= MIN_N_EFF &&
      r.model_auc > r.price_only_auc &&
      r.model_auc > r.naive_auc
  );
  if (!beats.length) return null;
  return [...beats].sort((a, b) => (b.model_auc ?? 0) - (a.model_auc ?? 0))[0].horizon;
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
export function priceSourceLabel(source: 'websocket' | 'rest-seed' | 'rest' | 'sample' | 'none', mode: 'live' | 'sample' | 'connecting'): string {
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
export function pastCalls<T extends { target_time: string; pred_price: number }>(
  rows: T[],
  t0: number,
  anchorT: number
): (T & { ts: number })[] {
  return rows
    .map((r) => ({ ...r, ts: toSec(r.target_time) }))
    .filter((r) => r.ts >= t0 && r.ts <= anchorT && Number.isFinite(r.pred_price));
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
export function callSummary(pUp: number | null | undefined, stub: boolean): string {
  if (stub) return 'Placeholder · no real call';
  if (pUp == null || !Number.isFinite(pUp)) return 'No call yet';
  const l = callLean(pUp);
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

/** Milliseconds until the next unresolved call's target time (the next row that will be
 *  scored), or null when none is pending. Used to say what an empty track record waits on. */
export function nextResolutionIn(rows: { target_time: string; actual_price: number | null }[] | null | undefined, now: number): number | null {
  let best: number | null = null;
  for (const r of rows ?? []) {
    if (r.actual_price != null) continue;
    const t = Date.parse(r.target_time);
    if (!Number.isFinite(t)) continue;
    const ms = t - now;
    if (ms > 0 && (best == null || ms < best)) best = ms;
  }
  return best;
}

/** Unscored calls: how many are already due (target time passed, waiting to be scored) and
 *  how long until the next one comes due. */
export function unscoredStatus(rows: { target_time: string; actual_price: number | null }[] | null | undefined, now: number): { due: number; nextMs: number | null } {
  let due = 0;
  for (const r of rows ?? []) {
    if (r.actual_price != null) continue;
    const t = Date.parse(r.target_time);
    if (Number.isFinite(t) && t <= now) due += 1;
  }
  return { due, nextMs: nextResolutionIn(rows, now) };
}

/** What a horizon's empty track record is waiting for, in one line. */
export function emptyTrackText(
  rows: { target_time: string; actual_price: number | null }[] | null | undefined,
  now: number,
  h: string,
  failed: boolean
): string {
  if (!rows) return failed ? 'History unavailable · retrying' : 'Loading history';
  const { due, nextMs } = unscoredStatus(rows, now);
  if (due > 0) return `${due} ${h} call${due === 1 ? '' : 's'} due · waiting to be scored`;
  if (nextMs != null) return `No ${h} call scored yet · first scores in ${fmtCountdown(nextMs)}`;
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
  const maxH = HORIZON_HOURS[upTo];
  return predictions
    .filter((p) => HORIZON_HOURS[p.horizon] <= maxH)
    .sort((x, y) => HORIZON_HOURS[x.horizon] - HORIZON_HOURS[y.horizon])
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
export function chanceOf(pUp: number | null | undefined): { pct: number; dir: 1 | -1 | 0 } | null {
  if (pUp == null || !Number.isFinite(pUp)) return null;
  const p = Math.max(0, Math.min(1, pUp));
  const dir = callLean(p).dir;
  return { pct: Math.round((dir < 0 ? 1 - p : p) * 100), dir };
}

/** One sentence for the whole strip, from the calls that are real (placeholders excluded):
 *  "Leans up at every horizon", "Leans up at 4 of 5 horizons", "Mixed: up at 2, down at 2". */
/** Pass every horizon, placeholder or missing ones too (pUp null), so "every" stays true. */
export function forecastHeadline(calls: { pUp: number | null | undefined; stub: boolean }[]): string | null {
  const real = calls.filter((c) => !c.stub && c.pUp != null && Number.isFinite(c.pUp));
  if (!real.length) return null;
  const up = real.filter((c) => callLean(c.pUp).dir > 0).length;
  const down = real.filter((c) => callLean(c.pUp).dir < 0).length;
  const n = real.length;
  // "every horizon" only when every horizon passed in has a real call; placeholder or
  // missing horizons make it "all N with a call".
  const of = (k: number) =>
    k === n ? (n === 1 ? 'at the one horizon called' : n === calls.length ? 'at every horizon' : `at all ${n} horizons with a call`) : `at ${k} of ${n} horizons`;
  if (!up && !down) return 'No lean: every call is close to 50/50';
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
