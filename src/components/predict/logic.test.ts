import { describe, expect, it } from 'vitest';
import { maturedCalls, calledDir, independentCi, rollingScale, topBaseline, beatsText, calFromScorecard, scorecardRow, trackStats, wilson, alwaysUpRate, calibrationBins, calibrationVerdict, inBandOf, rollingHitRate, scoredCalls, trackSummary, chanceOf, forecastHeadline, pickMarkLabels, stripScale, stripY, drawnHorizons, forecastSuffix, pastPlaceholderAt, isPlaceholderCall, PLACEHOLDER_TITLE, acceptSeed, ascUnique, bandAt, bandExtent, readoutKind, segmentHorizon, bestHorizon, buildForwardPath, callLean, callSummary, effectiveModelStatus, emptyTrackText, fallbackReasonText, GESTURE_WINDOW_MS, initialFit, interpAt, isChartHash, isFallbackCall, isUserRangeChange, leanBar, mergeHistory, MIN_N_EFF, modelChip, nextFit, nextResolutionIn, pastCalls, priceSourceLabel, rangeFrom, rangeMoved, STEP, unscoredStatus, qualityVerdict, typicalMissText, brierText, qualityCallNote, featureSentence, edgeText, extrasFor, heldOutRead, padLogicalRight } from './logic';
import { fmtPrice, fmtPriceRange, priceParts } from './format';
import { buildFixtures } from './fixtures';
import type { Backtest, BacktestHorizon, HistoryRow, Horizon, Prediction, Scorecard, ScorecardCalBin, ScorecardHorizon, ScorecardRate } from './types';
import prodPending from './__fixtures__/scorecard.prod-pending.json';
import apiOk from './__fixtures__/scorecard.api-ok.json';
import apiMixed from './__fixtures__/scorecard.api-mixed.json';
import prodBacktest from './__fixtures__/backtest.prod.json';

const iso = (s: number) => new Date(s * 1000).toISOString();

describe('ascUnique', () => {
  it('sorts by time and drops duplicates', () => {
    const out = ascUnique([{ time: 3, value: 3 }, { time: 1, value: 1 }, { time: 2, value: 2 }, { time: 1, value: 9 }]);
    expect(out.map((r) => r.time)).toEqual([1, 2, 3]);
    expect(out[0].value).toBe(9); // later valued row wins
  });

  it('keeps a valued row over whitespace at the same time, in either order', () => {
    expect(ascUnique([{ time: 10, value: 5 }, { time: 10 }])).toEqual([{ time: 10, value: 5 }]);
    expect(ascUnique([{ time: 10 }, { time: 10, value: 5 }])).toEqual([{ time: 10, value: 5 }]);
  });

  it('collapses repeated whitespace', () => {
    expect(ascUnique([{ time: 10 }, { time: 10 }])).toEqual([{ time: 10 }]);
  });
});

describe('buildForwardPath', () => {
  const anchorT = 1_800_000_000 - (1_800_000_000 % STEP); // on the 30m grid
  const pred = (h: Horizon, hours: number, price: number): Prediction => ({
    horizon: h,
    made_at: iso(anchorT),
    target_time: iso(anchorT + hours * 3600), // grid-aligned target time
    p_up: 0.5,
    pred_price: price,
    band_lo: price * 0.98,
    band_hi: price * 1.02,
    model: 'test',
  });
  const preds = [pred('1h', 1, 1.01e-6), pred('3h', 3, 1.03e-6), pred('6h', 6, 1.06e-6), pred('24h', 24, 1.24e-6)];

  it('keeps grid-aligned target times as valued points (not erased by whitespace)', () => {
    const { points } = buildForwardPath(preds, '6h', anchorT, 1e-6);
    const at = (h: number) => points.find((p) => p.time === anchorT + h * 3600);
    expect(at(1)?.value).toBe(1.01e-6);
    expect(at(3)?.value).toBe(1.03e-6);
    expect(at(6)?.value).toBe(1.06e-6);
    // whitespace still fills the rest of the grid, with no duplicate times
    expect(points.some((p) => p.value == null)).toBe(true);
    expect(new Set(points.map((p) => p.time)).size).toBe(points.length);
  });

  it('stops at the selected horizon and starts at the anchor', () => {
    const { points, preds: used } = buildForwardPath(preds, '3h', anchorT, 1e-6);
    expect(used.map((p) => p.horizon)).toEqual(['1h', '3h']);
    expect(points[0]).toEqual({ time: anchorT, value: 1e-6 });
    expect(points.filter((p) => p.value != null)).toHaveLength(3);
  });

  it('returns nothing without predictions', () => {
    expect(buildForwardPath([], '6h', anchorT, 1e-6).points).toEqual([]);
  });
});

describe('mergeHistory', () => {
  const row = (p: number): HistoryRow => ({
    made_at: iso(0),
    target_time: iso(3600),
    pred_price: p,
    band_lo: p,
    band_hi: p,
    p_up: 0.5,
    actual_price: null,
    hit: null,
  });

  it('keeps last good rows for horizons that failed this round', () => {
    const prev = { '1h': [row(1)], '3h': [row(3)] };
    const out = mergeHistory(prev, { '1h': [row(11)] });
    expect(out?.['1h'][0].pred_price).toBe(11);
    expect(out?.['3h'][0].pred_price).toBe(3);
  });

  it('returns the previous state when nothing answered', () => {
    const prev = { '1h': [row(1)] };
    expect(mergeHistory(prev, {})).toBe(prev);
    expect(mergeHistory(null, {})).toBeNull();
  });

  it('accepts an empty list as a real answer', () => {
    expect(mergeHistory({ '1h': [row(1)] }, { '1h': [] })?.['1h']).toEqual([]);
  });
});

describe('bestHorizon', () => {
  const r = (horizon: Horizon, model_auc: number, price_only_auc: number, naive_auc: number, n_eff: number | null | 'missing' = 500) =>
    ({ horizon, model_auc, price_only_auc, naive_auc, test_n: 5000, ...(n_eff === 'missing' ? {} : { n_eff }) }) as BacktestHorizon;

  it('picks the highest model AUC among horizons beating both baselines', () => {
    expect(bestHorizon([r('1h', 0.52, 0.51, 0.5), r('6h', 0.56, 0.53, 0.5), r('12h', 0.6, 0.61, 0.5)])).toBe('6h');
  });

  it('returns null when no horizon beats both baselines', () => {
    expect(bestHorizon([r('1h', 0.51, 0.52, 0.5), r('3h', 0.5, 0.49, 0.5)])).toBeNull();
  });

  it(`qualifies with n_eff >= ${MIN_N_EFF}`, () => {
    expect(MIN_N_EFF).toBe(100);
    expect(bestHorizon([r('6h', 0.6, 0.5, 0.5, 100)])).toBe('6h');
    expect(bestHorizon([r('6h', 0.6, 0.5, 0.5, 936)])).toBe('6h');
  });

  it('does not qualify with n_eff 99, even when test_n is large', () => {
    expect(bestHorizon([r('6h', 0.6, 0.5, 0.5, 99)])).toBeNull();
    // the lower-AUC horizon with enough windows wins instead
    expect(bestHorizon([r('3h', 0.55, 0.5, 0.5, 312), r('6h', 0.6, 0.5, 0.5, 99)])).toBe('3h');
  });

  it('gives no badge when n_eff is missing or null', () => {
    const missing = r('6h', 0.6, 0.5, 0.5, 'missing');
    expect('n_eff' in missing).toBe(false);
    expect(bestHorizon([missing])).toBeNull();
    expect(bestHorizon([r('6h', 0.6, 0.5, 0.5, null)])).toBeNull();
  });

  it('gives no badge when no horizon qualifies', () => {
    expect(
      bestHorizon([
        r('1h', 0.51, 0.52, 0.5, 936), // loses to price-only
        r('3h', 0.53, 0.51, 0.54, 312), // loses to naive
        r('12h', 0.6, 0.5, 0.5, 78), // too few windows
        r('24h', 0.6, 0.5, 0.5, null), // n_eff unknown
      ])
    ).toBeNull();
    expect(bestHorizon([])).toBeNull();
  });

  it('matches the sample data: 6h in the no-LLM window, none in the LLM window', () => {
    const fx = buildFixtures(Date.parse('2026-12-14T12:00:00Z'));
    const byWin = (w: string) => fx.backtest.horizons.filter((h) => h.window === w);
    expect(byWin('gbm_2026').map((h) => h.n_eff)).toEqual([936, 312, 156, 78, 39]);
    expect(bestHorizon(byWin('gbm_2026'))).toBe('6h');
    expect(bestHorizon(byWin('llm_post_release'))).toBeNull();
  });
});

describe('priceParts / fmtPrice', () => {
  it('formats typical PEPE prices', () => {
    expect(fmtPrice(0.00000346)).toBe('0.0₅3460');
    expect(priceParts(0.00000346)).toEqual({ lead: '0.0', zeros: 5, digits: '3460' });
  });

  it('handles exact powers of ten', () => {
    expect(fmtPrice(1e-6)).toBe('0.0₅1000');
    expect(fmtPrice(1e-5)).toBe('0.0₄1000');
    expect(fmtPrice(1e-7)).toBe('0.0₆1000');
    expect(fmtPrice(0.001)).toBe('0.001000');
  });

  it('carries rounding across a power of ten', () => {
    expect(fmtPrice(0.0000099996)).toBe('0.0₄1000'); // rounds up to 1.000e-5 = 0.00001
    expect(fmtPrice(0.00000099996)).toBe('0.0₅1000');
    expect(fmtPrice(0.00099996)).toBe('0.001000');
  });

  it('round-trips the value it shows', () => {
    for (const v of [3.4567e-6, 9.9999e-6, 1e-6, 1.0001e-8, 7.2e-4, 5e-9]) {
      const x = priceParts(v);
      const shown = x.zeros == null ? Number(x.lead) : Number(`0.${'0'.repeat(x.zeros)}${x.digits}`);
      expect(Math.abs(shown - v) / v).toBeLessThan(1e-3);
    }
  });

  it('leaves cent-and-up prices and edge values alone', () => {
    // Rounded up to a cent: still 4 significant digits, trailing zeros kept.
    expect(fmtPrice(0.0099996)).toBe('0.01000');
    expect(fmtPrice(0)).toBe('0');
    expect(fmtPrice(null)).toBe('—');
    expect(fmtPrice(-0.00000346)).toBe('−0.0₅3460');
  });
});

describe('nextFit (chart viewport policy)', () => {
  it('waits for data, then fits on the first load', () => {
    expect(nextFit(initialFit, '1|6h', false)).toEqual({ fit: false, state: initialFit });
    expect(nextFit(initialFit, '1|6h', true)).toEqual({ fit: true, state: { key: '1|6h', userAdjusted: false } });
  });

  it('keeps refitting on later polls while the user has not zoomed (newer rows stay in view)', () => {
    const s = { key: '1|6h', userAdjusted: false };
    expect(nextFit(s, '1|6h', true).fit).toBe(true);
  });

  it('keeps the user range on later polls once they zoomed or panned', () => {
    const s = { key: '1|6h', userAdjusted: true };
    expect(nextFit(s, '1|6h', true)).toEqual({ fit: false, state: s });
  });

  it('refits and clears the user flag on a new horizon or chart instance', () => {
    const s = { key: '1|6h', userAdjusted: true };
    expect(nextFit(s, '1|12h', true)).toEqual({ fit: true, state: { key: '1|12h', userAdjusted: false } });
    expect(nextFit(s, '2|6h', true)).toEqual({ fit: true, state: { key: '2|6h', userAdjusted: false } });
  });
});

describe('isUserRangeChange (what counts as the user zooming or panning)', () => {
  const set = { from: 100, to: 160 };
  const now = 10_000;
  const base = { programmatic: false, expected: set, next: set, gestureAt: now - 100, now };

  it('a tap or click without a range change does not mark the chart adjusted', () => {
    expect(isUserRangeChange(base)).toBe(false);
    // and the next poll still refits
    const s = { key: '1|6h', userAdjusted: isUserRangeChange(base) };
    expect(nextFit(s, '1|6h', true).fit).toBe(true);
  });

  it('a gesture that moves the range marks it adjusted, and polls then keep the range', () => {
    const zoomed = { ...base, next: { from: 120, to: 150 } };
    expect(isUserRangeChange(zoomed)).toBe(true);
    const s = { key: '1|6h', userAdjusted: isUserRangeChange(zoomed) };
    expect(nextFit(s, '1|6h', true).fit).toBe(false);
  });

  it('our own fit/setVisibleRange never counts, even right after a gesture', () => {
    expect(isUserRangeChange({ ...base, programmatic: true, next: { from: 0, to: 200 } })).toBe(false);
  });

  it('a range change with no recent gesture (resize, new live bar) does not count', () => {
    expect(isUserRangeChange({ ...base, gestureAt: null, next: { from: 101, to: 161 } })).toBe(false);
    expect(isUserRangeChange({ ...base, gestureAt: now - GESTURE_WINDOW_MS - 1, next: { from: 120, to: 150 } })).toBe(false);
  });

  it('rangeMoved ignores sub-bar jitter and missing ranges', () => {
    expect(rangeMoved(set, { from: 100.1, to: 160.1 })).toBe(false);
    expect(rangeMoved(set, { from: 101, to: 160 })).toBe(true);
    expect(rangeMoved(null, set)).toBe(false);
    expect(rangeMoved(set, null)).toBe(false);
  });
});

describe('priceSourceLabel', () => {
  it('labels each source so REST and stream prices are never confused', () => {
    expect(priceSourceLabel('websocket', 'live')).toBe('Binance · stream');
    expect(priceSourceLabel('rest-seed', 'live')).toBe('Binance · REST · stream connecting…');
    expect(priceSourceLabel('rest', 'live')).toBe('Binance · 5s poll');
    expect(priceSourceLabel('sample', 'sample')).toBe('Simulated ticks');
  });

  it('says connecting (never "pending") before the first price', () => {
    for (const m of ['live', 'connecting'] as const) {
      expect(priceSourceLabel('none', m)).toBe('Binance · connecting…');
      expect(priceSourceLabel('none', m)).not.toMatch(/pending/i);
    }
    expect(priceSourceLabel('none', 'sample')).toBe('Simulated ticks');
  });
});

describe('acceptSeed (late REST seed never overwrites a newer price)', () => {
  const base = { cancelled: false, pricedAlready: false, fallbackStarted: false };
  it('accepts the seed when it is the first price', () => {
    expect(acceptSeed(base)).toBe(true);
  });
  it('drops it once any price has landed (stream or fallback poll)', () => {
    expect(acceptSeed({ ...base, pricedAlready: true })).toBe(false);
  });
  it('drops it once fallback polling has started, even before its first answer', () => {
    expect(acceptSeed({ ...base, fallbackStarted: true })).toBe(false);
  });
  it('drops it after cleanup or abort', () => {
    expect(acceptSeed({ ...base, cancelled: true })).toBe(false);
  });
});

describe('pastCalls (the past-calls layer never draws over the forecast)', () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const row = (target: string) => ({ target_time: target, pred_price: 3.4e-6, band_lo: 3.3e-6, band_hi: 3.5e-6 });
  const rows = [row('2026-12-15T00:00:00Z'), row('2026-12-15T06:00:00Z'), row('2026-12-15T06:30:00Z'), row('2026-12-15T12:00:00Z')];
  it('keeps calls already due, drops pending ones and those left of the chart', () => {
    const out = pastCalls(rows, at('2026-12-15T01:00:00Z'), at('2026-12-15T06:30:00Z'));
    expect(out.map((r) => r.target_time)).toEqual(['2026-12-15T06:00:00Z', '2026-12-15T06:30:00Z']);
  });
  it('drops rows without a finite prediction', () => {
    expect(pastCalls([{ ...row('2026-12-15T06:00:00Z'), pred_price: NaN }], 0, at('2026-12-15T07:00:00Z'))).toEqual([]);
  });
});

describe('callLean / callSummary (one-line reading of a call)', () => {
  it('treats 50% as no call and reads leans vs firm calls', () => {
    expect(callLean(0.5)).toEqual({ dir: 0, firm: false });
    expect(callLean(0.503)).toEqual({ dir: 0, firm: false });
    expect(callLean(0.54)).toEqual({ dir: 1, firm: false });
    expect(callLean(0.62)).toEqual({ dir: 1, firm: true });
    expect(callLean(0.38)).toEqual({ dir: -1, firm: true });
    expect(callLean(null)).toEqual({ dir: 0, firm: false });
    expect(callLean(NaN)).toEqual({ dir: 0, firm: false });
  });

  it('never gives a placeholder model a directional reading', () => {
    expect(callSummary(0.9, true)).toBe('Placeholder · no real call');
    expect(callSummary(0.5, true)).toBe('Placeholder · no real call');
  });

  it('summarises live calls in a few words', () => {
    expect(callSummary(0.5, false)).toBe('50/50 · no lean');
    expect(callSummary(0.54, false)).toBe('Leans up');
    expect(callSummary(0.45, false)).toBe('Leans down');
    expect(callSummary(0.7, false)).toBe('Calls up');
    expect(callSummary(undefined, false)).toBe('No call yet');
  });
});

describe('leanBar (diverging P(up) bar)', () => {
  it('draws nothing at 50% and grows from the centre', () => {
    expect(leanBar(0.5)).toEqual({ left: 50, width: 0 });
    expect(leanBar(0.6).left).toBe(50);
    expect(leanBar(0.6).width).toBeCloseTo(10);
    expect(leanBar(0.3).left).toBeCloseTo(30);
    expect(leanBar(0.3).width).toBeCloseTo(20);
    expect(leanBar(1.4)).toEqual({ left: 50, width: 50 });
    expect(leanBar(null)).toEqual({ left: 50, width: 0 });
  });
});

describe('nextResolutionIn (what an empty track record is waiting for)', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  it('returns the soonest unresolved target in the future', () => {
    const rows = [
      { target_time: '2026-12-15T03:00:00Z', actual_price: null },
      { target_time: '2026-12-15T01:00:00Z', actual_price: null },
      { target_time: '2026-12-14T23:00:00Z', actual_price: null }, // overdue: being scored
      { target_time: '2026-12-15T00:30:00Z', actual_price: 1e-6 }, // already resolved
    ];
    expect(nextResolutionIn(rows, now)).toBe(3600_000);
  });
  it('is null with nothing pending', () => {
    expect(nextResolutionIn([], now)).toBeNull();
    expect(nextResolutionIn(null, now)).toBeNull();
  });
});

describe('fmtPriceRange', () => {
  it('writes the shared subscript-zero prefix once', () => {
    expect(fmtPriceRange(3.36e-6, 3.42e-6)).toBe('0.0₅336–342');
  });
  it('falls back to two full prices across a zero-count boundary', () => {
    expect(fmtPriceRange(9.9e-7, 1.02e-6)).toBe('0.0₆990–0.0₅102');
  });
  it('dashes missing input', () => {
    expect(fmtPriceRange(null, 1e-6)).toBe('—');
    // Cent-and-up bands (SOL, DOGE, ADA) keep 4 significant digits so close edges stay distinct.
    expect(fmtPriceRange(185.04, 185.16)).toBe('185.0–185.2');
    expect(fmtPriceRange(0.05012, 0.05019)).toBe('0.05012–0.05019');
  });
});

describe('unscoredStatus / emptyTrackText', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  const due = { target_time: '2026-12-14T23:00:00Z', actual_price: null };
  const later = { target_time: '2026-12-15T02:00:00Z', actual_price: null };
  it('counts due calls separately from upcoming ones', () => {
    expect(unscoredStatus([due, later], now)).toEqual({ due: 1, nextMs: 2 * 3600_000 });
  });
  it('says a due call is waiting to be scored, not that nothing is logged', () => {
    expect(emptyTrackText([due], now, '6h', false)).toBe('1 6h call due · waiting to be scored');
    expect(emptyTrackText([due, { ...due }], now, '6h', false)).toBe('2 6h calls due · waiting to be scored');
  });
  it('counts down to the first call, then falls back to nothing logged', () => {
    expect(emptyTrackText([later], now, '6h', false)).toBe('No 6h call scored yet · first scores in 2:00:00');
    expect(emptyTrackText([], now, '6h', false)).toBe('No 6h calls logged yet');
  });
  it('skips placeholder calls: they never score, so they are not the next to score', () => {
    // Real prod at 02:17Z: a 02:30 placeholder 1h call, then the first model call at 03:00.
    const t = Date.parse('2026-12-17T02:17:12Z');
    const stub = { target_time: '2026-12-17T02:30:00Z', actual_price: null, is_stub: true };
    const model = { target_time: '2026-12-17T03:00:00Z', actual_price: null, is_stub: false };
    const stubDue = { target_time: '2026-12-17T02:00:00Z', actual_price: null, is_stub: true };
    expect(emptyTrackText([stubDue, stub, model], t, '1h', false)).toBe('No 1h call scored yet · first scores in 42:48');
    expect(unscoredStatus([stubDue, stub, model], t).due).toBe(0);
    expect(emptyTrackText([stub], t, '1h', false)).toBe('Only placeholder 1h calls so far · they are never scored');
  });
  it('separates loading from failed history', () => {
    expect(emptyTrackText(null, now, '1h', false)).toBe('Loading history');
    expect(emptyTrackText(null, now, '1h', true)).toBe('History unavailable · retrying');
  });
});

describe('modelChip (status label mapping)', () => {
  it('shows no chip for the primary model or a missing status', () => {
    expect(modelChip('live')).toBeNull();
    expect(modelChip(undefined)).toBeNull();
    expect(modelChip('')).toBeNull();
  });
  it('labels placeholder and empty states', () => {
    expect(modelChip('stub')?.text).toBe('Model: placeholder');
    expect(modelChip('none')?.text).toBe('Model: no calls yet');
  });
  it('labels fallback as the price-only backup with the reason in the title', () => {
    const c = modelChip('fallback', 'tinker_timeout', 'pepe-gbm-pa-20261215-ab12cd3');
    expect(c?.kind).toBe('fallback');
    expect(c?.text).toBe('Model: backup (price-only)');
    expect(c?.short).toBe('Backup model');
    expect(c?.title).toContain('Primary model timed out; price-only backup model in use.');
    expect(c?.title).toContain('pepe-gbm-pa-20261215-ab12cd3');
    expect(modelChip('fallback')?.title).toBe('Primary model unavailable; price-only backup model in use.');
    expect(modelChip('fallback', 'llm_error')?.title).toBe('Primary model error; price-only backup model in use.');
  });
  it('degrades unknown statuses to a neutral chip, never the primary model', () => {
    const c = modelChip('shadow');
    expect(c?.kind).toBe('unknown');
    expect(c?.text).toBe('Model: status unknown');
  });
  it('maps every known reason to friendly text and degrades unknown ones', () => {
    expect(fallbackReasonText('tinker_unavailable')).toBe('Primary model service unavailable');
    expect(fallbackReasonText('tinker_timeout')).toBe('Primary model timed out');
    expect(fallbackReasonText('breaker_open')).toBe('Primary model paused after repeated failures');
    expect(fallbackReasonText('llm_error')).toBe('Primary model error');
    expect(fallbackReasonText('quota_hit')).toBe('Primary model unavailable (quota hit)');
    expect(fallbackReasonText('  ')).toBe('Primary model unavailable');
    expect(fallbackReasonText(null)).toBe('Primary model unavailable');
  });
});

describe('isFallbackCall', () => {
  it('prefers the row status, then its reason, then the snapshot status', () => {
    expect(isFallbackCall({ model_status: 'live' }, 'fallback')).toBe(false);
    expect(isFallbackCall({ model_status: 'fallback' }, 'live')).toBe(true);
    expect(isFallbackCall({ fallback_reason: 'tinker_timeout' }, 'live')).toBe(true);
    expect(isFallbackCall({}, 'fallback')).toBe(true);
    expect(isFallbackCall({}, 'live')).toBe(false);
    expect(isFallbackCall(undefined, 'fallback')).toBe(false);
  });
});

describe('rangeFrom (chart range control)', () => {
  const t0 = 1_000_000;
  const a = t0 + 8 * 86400;
  it('keeps the inline default for auto', () => {
    expect(rangeFrom('auto', t0, a, true)).toBe(t0);
    expect(rangeFrom('auto', t0, a, false)).toBe(a - 86400);
  });
  it('shows the requested span, never before the first bar', () => {
    expect(rangeFrom('12h', t0, a, true)).toBe(a - 12 * 3600);
    expect(rangeFrom('3d', t0, a, true)).toBe(a - 3 * 86400);
    expect(rangeFrom('3d', t0, t0 + 3600, true)).toBe(t0);
  });
});

describe('interpAt / bandAt (crosshair readout)', () => {
  const pts = [{ time: 10, value: 1 }, { time: 20 }, { time: 30, value: 3 }];
  it('interpolates like the drawn line, skipping whitespace', () => {
    expect(interpAt(pts, 10)).toBe(1);
    expect(interpAt(pts, 20)).toBe(2);
    expect(interpAt(pts, 30)).toBe(3);
  });
  it('is null outside the drawn span or with no values', () => {
    expect(interpAt(pts, 5)).toBeNull();
    expect(interpAt(pts, 31)).toBeNull();
    expect(interpAt([{ time: 1 }], 1)).toBeNull();
  });
  it('reads both band edges', () => {
    const band = [{ time: 0, lo: 1, hi: 3 }, { time: 10, lo: 2, hi: 6 }];
    expect(bandAt(band, 5)).toEqual({ lo: 1.5, hi: 4.5 });
    expect(bandAt(band, 11)).toBeNull();
  });
});

describe('isChartHash', () => {
  it('opens only on #chart', () => {
    expect(isChartHash('#chart')).toBe(true);
    expect(isChartHash('#CHART')).toBe(true);
    expect(isChartHash('')).toBe(false);
    expect(isChartHash('#campaigns')).toBe(false);
    expect(isChartHash(undefined)).toBe(false);
  });
});

describe('effectiveModelStatus', () => {
  it('reports backup when any row fell back under a live or missing snapshot status', () => {
    expect(effectiveModelStatus('live', [{ model_status: 'live' }, { model_status: 'fallback' }])).toBe('fallback');
    expect(effectiveModelStatus(undefined, [{ fallback_reason: 'tinker_unavailable' }])).toBe('fallback');
    expect(effectiveModelStatus('live', [{ model_status: 'live' }])).toBe('live');
  });
  it('keeps explicit stub/none/fallback and unknown statuses as they are', () => {
    expect(effectiveModelStatus('stub', [{ model_status: 'fallback' }])).toBe('stub');
    expect(effectiveModelStatus('none', [])).toBe('none');
    expect(effectiveModelStatus('shadow', [{ model_status: 'fallback' }])).toBe('shadow');
  });
});

describe('bandExtent (band autoscale over the visible range)', () => {
  const band = [{ time: 0, lo: 10, hi: 20 }, { time: 10_000, lo: 30, hi: 60 }];
  it('counts a sparse band where it crosses the view, with no point inside', () => {
    expect(bandExtent(band, 4_000, 6_000)).toEqual({ minValue: 18, maxValue: 44 });
  });
  it('includes points inside the view plus the interpolated edges', () => {
    const b3 = [...band, { time: 20_000, lo: 5, hi: 25 }];
    expect(bandExtent(b3, 5_000, 15_000)).toEqual({ minValue: 17.5, maxValue: 60 });
  });
  it('covers everything for an unbounded range, nothing outside the band', () => {
    expect(bandExtent(band, -Infinity, Infinity)).toEqual({ minValue: 10, maxValue: 60 });
    expect(bandExtent(band, 20_000, 30_000)).toBeNull();
    expect(bandExtent([], 0, 1)).toBeNull();
  });
});

describe('readoutKind (crosshair: past call vs forecast)', () => {
  it('prefers the past call where both are drawn, up to the last past call', () => {
    expect(readoutKind(100, 1, 2, 100)).toBe('past'); // latest due call on the forecast start
    expect(readoutKind(90, 1, 2, 100)).toBe('past'); // due call drawn past the last bar
  });
  it('shows the forecast beyond the last past call, and either one alone', () => {
    expect(readoutKind(110, 1, 2, 100)).toBe('forecast');
    expect(readoutKind(50, 1, null, 100)).toBe('past');
    expect(readoutKind(150, null, 2, 100)).toBe('forecast');
    expect(readoutKind(150, null, null, 100)).toBeNull();
  });
});

describe('segmentHorizon (whose call is under the crosshair)', () => {
  const marks = [{ horizon: '1h' as const, time: 100 }, { horizon: '3h' as const, time: 300 }, { horizon: '24h' as const, time: 2400 }];
  it('picks the horizon that ends the hovered segment', () => {
    expect(segmentHorizon(marks, 50)).toBe('1h');
    expect(segmentHorizon(marks, 100)).toBe('1h');
    expect(segmentHorizon(marks, 101)).toBe('3h');
    expect(segmentHorizon(marks, 2000)).toBe('24h');
  });
  it('follows drawn (time) order: crossing horizons, and ties keep the drawn one', () => {
    const crossed = [{ horizon: '3h' as const, time: 500 }, { horizon: '6h' as const, time: 400 }];
    expect(segmentHorizon(crossed, 350)).toBe('6h');
    const tied = [{ horizon: '1h' as const, time: 100 }, { horizon: '3h' as const, time: 100 }, { horizon: '6h' as const, time: 600 }];
    expect(segmentHorizon(tied, 100)).toBe('3h');
    expect(segmentHorizon(tied, 101)).toBe('6h');
  });
  it('is null past the last point', () => {
    expect(segmentHorizon(marks, 2401)).toBeNull();
    expect(segmentHorizon([], 1)).toBeNull();
  });
});

describe('gbm_error / stub rows are placeholders, not backup', () => {
  it('flags gbm_error, is_stub and stub rows (and everything under a stub snapshot)', () => {
    expect(isPlaceholderCall({ fallback_reason: 'gbm_error', model_status: 'fallback' }, 'fallback')).toBe(true);
    expect(isPlaceholderCall({ is_stub: true }, 'fallback')).toBe(true);
    expect(isPlaceholderCall({ model_status: 'stub' }, 'live')).toBe(true);
    expect(isPlaceholderCall({}, 'stub')).toBe(true);
    expect(isPlaceholderCall({ fallback_reason: 'tinker_timeout' }, 'fallback')).toBe(false);
    expect(isPlaceholderCall({}, 'live')).toBe(false);
  });
  it('never counts a placeholder row as a backup call', () => {
    expect(isFallbackCall({ fallback_reason: 'gbm_error', model_status: 'fallback' }, 'fallback')).toBe(false);
    expect(isFallbackCall({ is_stub: true }, 'fallback')).toBe(false);
  });
  it('placeholder wins over backup and live in the chip status', () => {
    expect(effectiveModelStatus('fallback', [{ fallback_reason: 'tinker_timeout' }, { fallback_reason: 'gbm_error' }])).toBe('stub');
    expect(effectiveModelStatus('fallback', [{ is_stub: true }])).toBe('stub');
    expect(effectiveModelStatus('live', [{ model_status: 'live' }, { model_status: 'stub' }])).toBe('stub');
    expect(effectiveModelStatus('fallback', [{ fallback_reason: 'tinker_timeout' }])).toBe('fallback');
  });
  it('labels placeholders without naming a model', () => {
    const c = modelChip('stub');
    expect(c?.text).toBe('Model: placeholder');
    expect(c?.short).toBe('Placeholder');
    expect(c?.title).toBe('Prediction models unavailable; placeholder values shown, not a forecast.');
    expect(PLACEHOLDER_TITLE).not.toMatch(/pepe-|gbm|tinker/i);
    const viaFallback = modelChip('fallback', 'gbm_error', 'stub-v0');
    expect(viaFallback?.kind).toBe('stub');
    expect(viaFallback?.title).not.toContain('stub-v0');
  });
});

describe('?mock=gbm_error fixture', () => {
  it('reports fallback but serves only placeholder rows', () => {
    const live = buildFixtures(Date.parse('2026-12-15T00:00:00Z'), { gbmError: true }).live;
    expect(live.model_status).toBe('fallback');
    expect(live.predictions.every((p) => isPlaceholderCall(p, live.model_status))).toBe(true);
    expect(live.predictions.some((p) => isFallbackCall(p, live.model_status))).toBe(false);
    expect(effectiveModelStatus(live.model_status, live.predictions)).toBe('stub');
    expect(modelChip(effectiveModelStatus(live.model_status, live.predictions))?.text).toBe('Model: placeholder');
  });
});

describe('placeholder provenance from the snapshot', () => {
  const snap = { model_status: 'fallback', fallback_reason: 'gbm_error' };
  it('unflagged rows inherit a snapshot gbm_error', () => {
    expect(isPlaceholderCall({}, snap)).toBe(true);
    expect(isPlaceholderCall({ model_status: 'fallback' }, snap)).toBe(true);
    expect(isFallbackCall({}, snap)).toBe(false);
  });
  it("a row's own provenance wins over the snapshot", () => {
    expect(isPlaceholderCall({ model_status: 'live' }, snap)).toBe(false);
    expect(isPlaceholderCall({ fallback_reason: 'tinker_timeout' }, snap)).toBe(false);
    expect(isFallbackCall({ fallback_reason: 'tinker_timeout' }, snap)).toBe(true);
  });
  it('a plain fallback snapshot is not a placeholder; the status string still works', () => {
    expect(isPlaceholderCall({}, { model_status: 'fallback', fallback_reason: 'tinker_timeout' })).toBe(false);
    expect(isPlaceholderCall({}, 'stub')).toBe(true);
    expect(isFallbackCall({}, 'fallback')).toBe(true);
  });
  it('effectiveModelStatus uses the snapshot reason', () => {
    expect(effectiveModelStatus('fallback', [{}], 'gbm_error')).toBe('stub');
    expect(effectiveModelStatus('fallback', [{}], 'tinker_timeout')).toBe('fallback');
  });
});

describe('forward band order', () => {
  const anchorT = 1_800_000_000 - (1_800_000_000 % STEP);
  const pred = (h: Horizon, hours: number, price: number): Prediction => ({
    horizon: h, made_at: iso(anchorT), target_time: iso(anchorT + hours * 3600), p_up: 0.5,
    pred_price: price, band_lo: price * 0.9, band_hi: price * 1.1, model: 'test',
  });
  it('is time-sorted and unique even when target times cross or clamp', () => {
    // 3h targets before 1h (crossing); 6h and 12h both overdue → clamped to the same time.
    const preds = [pred('1h', 2, 1), pred('3h', 1, 2), pred('6h', -5, 3), pred('12h', -3, 4)];
    const { band, points } = buildForwardPath(preds, '12h', anchorT, 1);
    const ts = band.map((b) => b.time);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(new Set(ts).size).toBe(ts.length);
    // On equal times the later horizon wins, for band and line alike.
    const clamped = anchorT + 60;
    expect(band.find((b) => b.time === clamped)?.lo).toBeCloseTo(4 * 0.9);
    expect(points.find((p) => p.time === clamped)?.value).toBe(4);
    // bandAt / bandExtent agree with the drawn band.
    expect(bandAt(band, anchorT + 3600)?.lo).toBeCloseTo(2 * 0.9);
    expect(bandExtent(band, anchorT + 3600, anchorT + 7200)?.maxValue).toBeCloseTo(2 * 1.1);
  });
});

describe('pastPlaceholderAt', () => {
  const rows = [{ ts: 100 }, { ts: 200, is_stub: true }, { ts: 300 }, { ts: 400, fallback_reason: 'gbm_error' }];
  it('flags points and segments drawn from a placeholder row', () => {
    expect(pastPlaceholderAt(rows, 100)).toBe(false);
    expect(pastPlaceholderAt(rows, 150)).toBe(true); // segment ends at the stub row
    expect(pastPlaceholderAt(rows, 200)).toBe(true);
    expect(pastPlaceholderAt(rows, 350)).toBe(true);
    expect(pastPlaceholderAt([{ ts: 100 }, { ts: 200 }], 150)).toBe(false);
    expect(pastPlaceholderAt(rows, 50)).toBe(false);
    expect(pastPlaceholderAt([], 50)).toBe(false);
  });
});

describe('forecast legend label', () => {
  it('reflects every drawn segment, placeholder first', () => {
    expect(forecastSuffix([{ stub: false, backup: false }])).toBe('');
    expect(forecastSuffix([{ stub: true, backup: false }, { stub: true, backup: false }])).toBe(' (placeholder)');
    expect(forecastSuffix([{ stub: true, backup: false }, { stub: false, backup: false }])).toBe(' (partly placeholder)');
    expect(forecastSuffix([{ stub: false, backup: true }, { stub: true, backup: false }])).toBe(' (partly placeholder)');
    expect(forecastSuffix([{ stub: false, backup: true }])).toBe(' (backup model)');
    expect(forecastSuffix([{ stub: false, backup: true }, { stub: false, backup: false }])).toBe(' (partly backup)');
  });
  it('drawnHorizons matches the forward path set', () => {
    const p = (h: Horizon) => ({ horizon: h }) as Prediction;
    expect(drawnHorizons([p('6h'), p('1h'), p('24h'), p('3h')], '6h')).toEqual(['1h', '3h', '6h']);
    expect(drawnHorizons([p('6h'), p('1h')], '24h')).toEqual(['1h', '6h']);
  });
});

describe('pickMarkLabels', () => {
  const m = (key: string, x: number | null) => ({ key, x });
  it('labels every marker when they are far apart', () => {
    expect([...pickMarkLabels([m('1h', 100), m('3h', 200), m('6h', 300)], '6h', 24)].sort()).toEqual(['1h', '3h', '6h']);
  });
  it('drops crowded labels but always keeps the selected one', () => {
    const s = pickMarkLabels([m('1h', 600), m('3h', 612), m('6h', 636)], '1h', 24);
    expect(s.has('1h')).toBe(true);
    expect(s.has('3h')).toBe(false); // 12px from 1h
    expect(s.has('6h')).toBe(true); // 36px from 1h
  });
  it('prefers the furthest-out label among unselected crowded ones', () => {
    const s = pickMarkLabels([m('1h', 600), m('3h', 610), m('6h', 620)], '24h', 24);
    expect([...s]).toEqual(['6h']);
  });
  it('skips off-screen markers', () => {
    expect([...pickMarkLabels([m('1h', null), m('3h', 50)], '1h', 24)]).toEqual(['3h']);
  });
});

describe('chanceOf', () => {
  it('reads P(up) as the likelier direction', () => {
    expect(chanceOf(0.6)).toMatchObject({ pct: 60, dir: 1 });
    expect(chanceOf(0.46)).toMatchObject({ pct: 54, dir: -1 });
    expect(chanceOf(0.502)).toMatchObject({ pct: 50, dir: 0 });
    expect(chanceOf(null)).toBeNull();
    expect(chanceOf(NaN)).toBeNull();
  });
});

describe('forecastHeadline', () => {
  const c = (pUp: number | null, stub = false) => ({ pUp, stub });
  it('summarises agreement', () => {
    expect(forecastHeadline([c(0.6), c(0.55), c(0.57)])).toBe('Leans up at every horizon');
    expect(forecastHeadline([c(0.6), c(0.55), c(0.4), c(0.57), c(0.58)])).toBe('Leans up at 4 of 5 horizons');
    expect(forecastHeadline([c(0.4), c(0.45), c(0.6)])).toBe('Leans down at 2 of 3 horizons');
  });
  it('says mixed or no lean', () => {
    expect(forecastHeadline([c(0.6), c(0.4), c(0.5)])).toBe('Mixed: up at 1, down at 1, 50/50 at 1');
    expect(forecastHeadline([c(0.5), c(0.501)])).toBe('No lean: every call is close to 50/50');
  });
  it('ignores placeholders and returns null without real calls', () => {
    expect(forecastHeadline([c(0.9, true), c(0.9, true)])).toBeNull();
    expect(forecastHeadline([c(0.9, true), c(0.4)])).toBe('Leans down at the one horizon called');
  });
  it('does not claim every horizon when some are placeholder or missing', () => {
    expect(forecastHeadline([c(0.6), c(0.57), c(0.9, true), { pUp: null, stub: false }])).toBe('Leans up at all 2 horizons with a call');
  });
});

describe('stripScale / stripY', () => {
  it('covers every band with a tidy step and a floor', () => {
    expect(stripScale([{ lo: -0.001, hi: 0.002, mid: 0 }])).toBe(0.005);
    expect(stripScale([{ lo: -0.012, hi: 0.03, mid: 0.01 }])).toBe(0.05);
    expect(stripScale([{ lo: null, hi: null, mid: null }])).toBe(0.005);
  });
  it('maps 0 to the middle and clamps', () => {
    expect(stripY(0, 0.01)).toBe(50);
    expect(stripY(0.01, 0.01)).toBe(0);
    expect(stripY(-0.02, 0.01)).toBe(100);
  });
});

describe('track record helpers', () => {
  const t0 = 1_800_000_000;
  const row = (i: number, p_up: number, hit: boolean | null, extra: Partial<HistoryRow> = {}): HistoryRow => ({
    made_at: iso(t0 + i * 3600 - 3600),
    target_time: iso(t0 + i * 3600),
    base_price: 1,
    pred_price: 1,
    band_lo: 0.98,
    band_hi: 1.02,
    p_up,
    actual_price: hit == null ? null : 1.01,
    hit,
    ...extra,
  });

  it('scoredCalls drops unscored and placeholder rows and sorts oldest first', () => {
    const s = scoredCalls([row(3, 0.6, true), row(1, 0.6, false), row(2, 0.6, null), row(4, 0.5, true, { is_stub: true }), row(5, 0.5, true, { fallback_reason: 'gbm_error' })]);
    expect(s.map((r) => r.target_time)).toEqual([iso(t0 + 3600), iso(t0 + 3 * 3600)]);
  });

  it('inBandOf prefers the API flag, else checks the band either way round', () => {
    expect(inBandOf({ in_band: false, actual_price: 1, band_lo: 0.9, band_hi: 1.1 })).toBe(false);
    expect(inBandOf({ actual_price: 1, band_lo: 1.1, band_hi: 0.9 })).toBe(true);
    expect(inBandOf({ actual_price: null, band_lo: 0.9, band_hi: 1.1 })).toBeNull();
  });

  it('rollingHitRate waits for minN and uses a trailing window', () => {
    const rows = Array.from({ length: 6 }, (_, i) => row(i, 0.6, i % 2 === 0));
    const r = rollingHitRate(rows, 4, 3);
    expect(r.map((x) => x.n)).toEqual([3, 4, 4, 4]);
    expect(r[0].rate).toBeCloseTo(2 / 3);
    expect(r[1].rate).toBe(0.5);
  });

  it('alwaysUpRate counts rises from the base price', () => {
    expect(alwaysUpRate([row(1, 0.6, true, { actual_price: 1.1 }), row(2, 0.6, true, { actual_price: 0.9 }), row(3, 0.6, true, { base_price: null })])).toEqual({ rate: 0.5, n: 2 });
    expect(alwaysUpRate([row(1, 0.6, null)])).toBeNull();
  });

  it('calibrationBins buckets by the chance of the called direction', () => {
    const bins = calibrationBins([row(1, 0.62, true), row(2, 0.38, false), row(3, 0.52, true), row(4, 0.9, true)]);
    expect(bins.map((b) => [b.lo, b.n])).toEqual([[0.5, 1], [0.6, 2], [0.7, 1]]);
    expect(bins[1].said).toBeCloseTo(0.62);
    expect(bins[1].happened).toBe(0.5);
  });

  it('calibrationVerdict needs enough calls and reads the signed gap', () => {
    expect(calibrationVerdict([{ lo: 0.6, hi: 0.65, n: 10, said: 0.6, happened: 0.6 }]).kind).toBe('few');
    expect(calibrationVerdict([{ lo: 0.6, hi: 0.65, n: 40, said: 0.62, happened: 0.6 }]).kind).toBe('ok');
    expect(calibrationVerdict([{ lo: 0.6, hi: 0.65, n: 40, said: 0.62, happened: 0.5 }]).kind).toBe('over');
    expect(calibrationVerdict([{ lo: 0.6, hi: 0.65, n: 40, said: 0.55, happened: 0.7 }]).kind).toBe('under');
  });

  it('trackSummary combines hit rate, band and the always-up baseline', () => {
    const s = trackSummary([row(1, 0.6, true, { actual_price: 1.01 }), row(2, 0.6, false, { actual_price: 1.05 }), row(3, 0.6, null)]);
    expect(s).toEqual({ n: 2, hitRate: 0.5, inBand: 0.5, alwaysUp: 1, nBand: 2 });
    expect(trackSummary(null)).toEqual({ n: 0, hitRate: null, inBand: null, alwaysUp: null, nBand: 0 });
  });
});

describe('scorecard adapter', () => {
  // pending: captured from prod (curl https://api.contextive.info/v1/predict/pepe/scorecard).
  // ok / mixed: produced by the API's own scorecard() (contextive-api app/predict/scorecard.py)
  // on synthetic calls, so the shape is the server's, not a guess.
  const pending = prodPending as unknown as Scorecard;
  const ok = apiOk as unknown as Scorecard;
  const mixed = apiMixed as unknown as Scorecard;
  const bin = (x: Partial<ScorecardCalBin>): ScorecardCalBin => ({ lo: 0, hi: 0.1, n: 0, n_independent: 0, mean_p: null, frac_up: null, ci95: null, ...x });
  const hz = (extra: Partial<ScorecardHorizon> = {}): ScorecardHorizon => ({
    status: 'ok', n: 120, n_flat: 0, n_no_call: 0, n_primary: 120, n_fallback: 0, n_independent: 120, first_target: null, last_target: null,
    hit_rate: { k: 67, n: 120, rate: 67 / 120, ci95: [0.47, 0.65] }, ...extra,
  });
  const card = (horizons: Scorecard['horizons'], extra: Partial<Scorecard> = {}): Scorecard => ({
    as_of: iso(0), days: 30, window: 48, model_version: 'v1', versions: [], definitions: {}, nominal_band_coverage: 0.8, status: 'ok', min_matured: 20, horizons, ...extra,
  });

  it('scorecardRow reads the horizon-keyed payload', () => {
    expect(scorecardRow(ok, '6h')?.status).toBe('ok');
    expect(scorecardRow(mixed, '24h')?.status).toBe('warming_up');
    expect(scorecardRow(pending, '1h')).toBeNull();
    expect(scorecardRow(null, '1h')).toBeNull();
  });
  it('prod pending scorecard falls back to /history with the nominal band', () => {
    expect(pending.status).toBe('pending');
    const t = trackStats(pending, '1h', []);
    expect(t.source).toBe('history');
    expect(t.bandNominal).toBe(0.8);
  });
  it('a warming_up horizon shows counts only, no rates', () => {
    const raw = scorecardRow(mixed, '12h')!;
    const t = trackStats(mixed, '12h', []);
    expect(t).toMatchObject({ source: 'scorecard', status: 'warming_up', n: raw.n, minMatured: 20, hitRate: null, hitCi: null, inBand: null, rolling: [], bins: [] });
    expect(t.baselines).toEqual([]);
  });
  it('an ok horizon reads the {k,n,rate,ci95} rates and the momentum baseline', () => {
    const raw = scorecardRow(mixed, '1h')!;
    const t = trackStats(mixed, '1h', []);
    expect(t.status).toBe('ok');
    const hr = raw.hit_rate as ScorecardRate;
    expect(t.hitRate).toBe(hr.rate);
    expect(t.nScored).toBe(hr.n);
    expect(t.inBand).toBe(raw.band_coverage!.rate);
    expect(t.brierSkill).toBe(raw.skill_vs_naive!.brier);
    // naive is always 50/50: it has no hit rate, the coin flip line stands in for it
    expect(t.baselines.map((b) => b.key)).toEqual(['momentum']);
    expect(t.rolling.length).toBe(raw.rolling!.length);
    expect(t.rolling.every((p, i, a) => !i || a[i - 1].t <= p.t)).toBe(true);
    expect(t.binsSource).toBe('scorecard');
  });
  it('hit-rate interval is re-sized on independent calls', () => {
    const raw = scorecardRow(mixed, '1h')!;
    const t = trackStats(mixed, '1h', []);
    expect(raw.n_independent).toBeLessThan((raw.hit_rate as ScorecardRate).n);
    expect(t.hitCi![1] - t.hitCi![0]).toBeGreaterThan(raw.hit_rate!.ci95![1] - raw.hit_rate!.ci95![0]);
    // with no overlap the API's interval is kept
    expect(independentCi(0.5, 100, 100, [0.4, 0.6])).toEqual([0.4, 0.6]);
    expect(independentCi(null, 100, 10, [0.4, 0.6])).toBeNull();
  });
  it('calFromScorecard folds P(up) bins into called-direction bins', () => {
    const bins = calFromScorecard([
      bin({ lo: 0.3, hi: 0.4, n: 10, n_independent: 10, mean_p: 0.3, frac_up: 0.3, ci95: [0.1, 0.6] }),
      bin({ lo: 0.5, hi: 0.6, n: 0 }),
      bin({ lo: 0.6, hi: 0.7, n: 20, n_independent: 20, mean_p: 0.62, frac_up: 0.6 }),
    ]);
    expect(bins.map((b) => [b.n, +b.said.toFixed(2), +b.happened.toFixed(2)])).toEqual([[20, 0.62, 0.6], [10, 0.7, 0.7]]);
    expect(bins[1].ci?.map((v) => +v.toFixed(2))).toEqual([0.4, 0.9]);
  });
  it('calFromScorecard merges mirrored bins and sizes intervals on independent calls', () => {
    const [m] = calFromScorecard([
      bin({ n: 300, n_independent: 30, mean_p: 0.43, frac_up: 0.4 }),
      bin({ n: 100, n_independent: 10, mean_p: 0.57, frac_up: 0.7 }),
    ]);
    expect(m.n).toBe(400);
    expect(m.nInd).toBe(40);
    expect(+m.happened.toFixed(3)).toBe(0.625);
    expect(m.ci![1] - m.ci![0]).toBeGreaterThan(0.25);
  });
  it('calFromScorecard reads the real API bins', () => {
    const raw = scorecardRow(ok, '1h')!.calibration!;
    const bins = calFromScorecard(raw);
    expect(bins.length).toBeGreaterThan(0);
    expect(bins.reduce((a, b) => a + b.n, 0)).toBe(raw.reduce((a, b) => a + b.n, 0));
    expect(bins.every((b) => b.said >= 0.5 && b.ci != null)).toBe(true);
  });
  it('beatsText respects the margin of error', () => {
    expect(beatsText({ hitRate: 0.48, hitCi: null, baselines: [] })).toMatch(/does not beat a coin flip/);
    expect(beatsText({ hitRate: 0.56, hitCi: [0.49, 0.62], baselines: [{ key: 'momentum', label: 'momentum', rate: 0.51 }] })).toMatch(/within the margin of error/);
    expect(beatsText({ hitRate: 0.6, hitCi: [0.55, 0.65], baselines: [{ key: 'momentum', label: 'momentum', rate: 0.51 }] })).toMatch(/beyond the margin of error/);
    expect(beatsText({ hitRate: 0.55, hitCi: null, baselines: [{ key: 'always_up', label: 'always up', rate: 0.58 }] })).toMatch(/does not beat the always up baseline \(58%\)/);
  });
  it('calibrationVerdict treats a gap inside every margin of error as about right', () => {
    const bins = [{ lo: 0.5, hi: 0.6, n: 60, said: 0.56, happened: 0.64, ci: [0.5, 0.75] as [number, number] }];
    expect(calibrationVerdict(bins).kind).toBe('ok');
    expect(calibrationVerdict([{ ...bins[0], ci: [0.6, 0.7] }]).kind).toBe('under');
    expect(calibrationVerdict([{ ...bins[0], ci: null }]).kind).toBe('under');
  });
  it('calibrationVerdict does not let opposite errors cancel', () => {
    const b = (said: number, happened: number, ci?: [number, number]) => ({ lo: 0.5, hi: 0.6, n: 50, said, happened, ci: ci ?? null });
    expect(calibrationVerdict([b(0.55, 0.65), b(0.65, 0.55)]).kind).toBe('mixed');
    expect(calibrationVerdict([b(0.55, 0.65, [0.6, 0.7]), b(0.65, 0.55, [0.5, 0.6])]).kind).toBe('mixed');
    expect(calibrationVerdict([b(0.55, 0.65, [0.6, 0.7]), b(0.65, 0.6, [0.5, 0.7])]).kind).toBe('under');
  });
  it('topBaseline never drops below a coin flip', () => {
    expect(topBaseline({ baselines: [{ key: 'momentum', label: 'momentum', rate: 0.47 }] }).label).toBe('coin flip');
    expect(topBaseline({ baselines: [{ key: 'momentum', label: 'momentum', rate: 0.53 }] }).label).toBe('momentum');
  });
  it('trackStats falls back to history calibration when no scorecard bin is usable', () => {
    expect(trackStats(card({ '1h': hz({ calibration: [] }) }), '1h', []).binsSource).toBe('history');
    expect(trackStats(card({ '1h': hz({ calibration: [bin({ n: 0 })] }) }), '1h', []).binsSource).toBe('history');
    expect(trackStats(card({ '1h': hz() }), '3h', []).source).toBe('history');
  });
  it('scoredCalls counts calls the way the scorecard does', () => {
    const row = (p_up: number, extra: Partial<HistoryRow> = {}) => ({ made_at: iso(0), target_time: iso(3600), pred_price: 1, band_lo: 0.9, band_hi: 1.1, p_up, hit: true, ...extra }) as HistoryRow;
    // only exactly 50/50 is no call; a 50.2% call is scored, as the server scores it
    expect(scoredCalls([row(0.5), row(0.502), row(0.6)]).map((r) => r.p_up)).toEqual([0.502, 0.6]);
    // the API's called / outcome fields win: no-calls and flat outcomes are left out
    expect(scoredCalls([row(0.6, { called: null }), row(0.6, { outcome: 'flat', hit: false }), row(0.4, { called: 'down', outcome: 'down' })]).map((r) => r.called)).toEqual(['down']);
    expect(calledDir({ p_up: 0.49 })).toBe(-1);
    expect(calledDir({ p_up: 0.5 })).toBe(0);
  });
  it('rollingScale widens past 20–80% only when needed', () => {
    expect(rollingScale([0.4, 0.6])).toEqual([0.2, 0.8]);
    expect(rollingScale([0.4, 0.85])).toEqual([0.2, 0.9]);
    expect(rollingScale([0.12, 0.6])).toEqual([0.1, 0.8]);
    expect(rollingScale([0.03])).toEqual([0, 0.8]);
    expect(rollingScale([0.99])).toEqual([0.2, 1]);
  });
  it('wilson brackets the rate', () => {
    const [lo, hi] = wilson(56, 100)!;
    expect(lo).toBeGreaterThan(0.45);
    expect(hi).toBeLessThan(0.66);
    expect(wilson(0, 0)).toBeNull();
  });
});

describe('band coverage in the history fallback', () => {
  const base = { target_time: '2026-12-16T00:00:00Z', band_lo: 0.9, band_hi: 1.1, base_price: 1 };
  it('counts flat outcomes and 50/50 calls, as the scorecard does', () => {
    const rows = [
      { ...base, p_up: 0.6, hit: true, outcome: 'up' as const, actual_price: 1.05 },
      { ...base, p_up: 0.6, hit: null, outcome: 'flat' as const, actual_price: 1 },
      { ...base, p_up: 0.5, hit: null, called: null, outcome: 'down' as const, actual_price: 1.2 },
      { ...base, p_up: 0.6, hit: null, matured: false, actual_price: null },
    ];
    expect(maturedCalls(rows)).toHaveLength(3);
    const s = trackSummary(rows);
    expect(s.n).toBe(1);
    expect(s.inBand).toBeCloseTo(2 / 3, 9);
  });
});

describe('how good is this', () => {
  const r = (o: Partial<BacktestHorizon> = {}): BacktestHorizon => ({ horizon: '6h', window: 'w', test_n: 1000, n_eff: 156, model_acc: 0.54, model_auc: 0.556, price_only_acc: 0.52, price_only_auc: 0.531, naive_acc: 0.51, naive_auc: 0.5, baseline_acc: null, baseline_auc: null, brier_skill: 0.017, direction_hit_rate: null, band_coverage: 0.8, mae_pct: 0.0158, naive_mae_pct: 0.0169, ret_after_fees: null, ret_buy_hold: null, test_start: '', test_end: '', ...o });
  it('qualityVerdict uses the badge gate', () => {
    expect(qualityVerdict(r()).kind).toBe('beats');
    expect(qualityVerdict(r({ n_eff: 99 })).kind).toBe('few');
    expect(qualityVerdict(r({ n_eff: null })).kind).toBe('few');
    expect(qualityVerdict(r({ model_auc: 0.52 })).kind).toBe('mixed');
    expect(qualityVerdict(r({ model_auc: 0.52 })).text).toMatch(/naive baseline but not the price-only/);
    expect(qualityVerdict(r({ model_auc: 0.49 })).kind).toBe('none');
    expect(qualityVerdict(r({ naive_auc: null })).kind).toBe('unknown');
    expect(qualityVerdict(null).kind).toBe('unknown');
    expect(qualityVerdict(r({ model_auc: null })).text).toMatch(/no skill score for the model/);
    expect(qualityVerdict(r({ naive_auc: null })).text).toMatch(/missing a baseline/);
    expect(qualityVerdict(r()).text).toMatch(/skill score \(AUC\)/);
  });

  it('qualityCallNote names every horizon not served by the tested model', () => {
    const m = (horizon: string, source: 'model' | 'placeholder' | 'backup') => ({ horizon, source });
    expect(qualityCallNote('1h', [m('1h', 'model'), m('3h', 'model')])).toBeNull();
    expect(qualityCallNote('1h', [m('1h', 'model')], true)).toMatch(/placeholder values/);
    expect(qualityCallNote('1h', [m('1h', 'backup')])).toMatch(/^The 1h call showing now comes from the backup/);
    expect(qualityCallNote('1h', [m('1h', 'backup'), m('3h', 'backup')])).toBe('Every call showing now comes from the backup (price-only) model, not the model tested here.');
    expect(qualityCallNote('1h', [m('1h', 'backup'), m('3h', 'placeholder')])).toMatch(/^The 1h call showing now comes/);
    const t = qualityCallNote('1h', [m('1h', 'model'), m('3h', 'backup'), m('6h', 'backup'), m('24h', 'placeholder')]);
    expect(t).toMatch(/3h and 6h calls showing now come from the backup/);
    expect(t).toMatch(/24h call showing now is a placeholder/);
    expect(t).not.toMatch(/1h/);
  });
  it('typicalMissText compares with the naive guess', () => {
    expect(typicalMissText(0.0158, 0.0169)).toMatch(/1\.58%.*7% closer than the naive guess \(1\.69%\)/);
    expect(typicalMissText(0.02, 0.0199)).toMatch(/about the same as/);
    expect(typicalMissText(0.022, 0.02)).toMatch(/10% further off/);
    expect(typicalMissText(null, 0.02)).toBeNull();
  });
  it('brierText reads the sign', () => {
    expect(brierText(0.017)).toMatch(/slightly better.*\+0\.017/);
    expect(brierText(-0.011)).toMatch(/worse.*−0\.011/);
    expect(brierText(0.002)).toMatch(/about as good/);
    expect(brierText(null)).toBeNull();
  });
});

describe('held-out gate on the real backtest.json', () => {
  // captured from prod: curl https://api.contextive.info/v1/predict/pepe/backtest
  const bt = prodBacktest as unknown as Backtest;
  const verdict = (h: Horizon) => {
    const r = bt.horizons.find((x) => x.horizon === h)!;
    return qualityVerdict(r, extrasFor(r, bt.extras, bt.windows)).kind;
  };
  it('only 1h and 3h beat both baselines outside the margin of error', () => {
    expect(['1h', '3h', '6h', '12h', '24h'].map((h) => verdict(h as Horizon))).toEqual(['beats', 'beats', 'noise', 'noise', 'noise']);
  });
  it('Most accurate follows the intervals: 1h, never 24h', () => {
    expect(bestHorizon(bt.horizons, bt.extras, bt.windows)).toBe('1h');
    // without the intervals the old AUC-only gate would have picked 24h
    expect(bestHorizon(bt.horizons.filter((x) => x.horizon === '24h'), bt.extras, bt.windows)).toBeNull();
  });
  it('a price-only feature set is compared with a coin flip, not with itself', () => {
    const r = bt.horizons.find((x) => x.horizon === '3h')!;
    const h = heldOutRead(r, extrasFor(r, bt.extras, bt.windows));
    expect(h).toMatchObject({ modelIsPriceOnly: true, second: 'coin_flip', secondAuc: 0.5, beatsNaive: true, beatsSecond: true, clear: true });
    const r24 = bt.horizons.find((x) => x.horizon === '24h')!;
    const h24 = heldOutRead(r24, extrasFor(r24, bt.extras, bt.windows));
    expect(h24.modelIsPriceOnly).toBe(false);
    expect(h24.edges.map((e) => e.vs)).toEqual(['a coin flip', 'the price-only model']);
    expect(h24.clear).toBe(false);
  });
  it('equal AUCs without extras are read as the price-only model', () => {
    const r = bt.horizons.find((x) => x.horizon === '1h')!;
    expect(heldOutRead(r, null)).toMatchObject({ modelIsPriceOnly: true, clear: null });
  });
  it('extras are ignored for a non-GBM window', () => {
    const r = { ...bt.horizons[0], window: 'llm_post_release' };
    const windows = [...bt.windows, { id: 'llm_post_release', label: 'LLM', start: '', end: '', model: 'llm' }];
    expect(extrasFor(r, bt.extras, windows)).toBeNull();
    expect(extrasFor(bt.horizons[0], bt.extras, windows)).not.toBeNull();
  });
  it('edgeText states the interval and whether it includes zero', () => {
    expect(edgeText({ vs: 'a coin flip', point: 0.0064, ci: [0.0045, 0.008], days: 349 })).toBe('+0.64% log-loss skill vs a coin flip (95% interval +0.45% to +0.80%, 349 test days).');
    expect(edgeText({ vs: 'a coin flip', point: 0.0006, ci: [-0.0014, 0.0027], days: null })).toMatch(/−0.14% to \+0.27%\), which includes zero\.$/);
  });
});

describe('featureSentence', () => {
  const H = ['1h', '3h', '6h', '12h', '24h'] as const;
  it('reads the real frozen feature sets', () => {
    const f = featureSentence((prodBacktest as unknown as Backtest).extras, H);
    expect(f).toEqual({ text: 'The model uses price history only at 1h, 3h, 6h and 12h, and price history and X mention volume at 24h.', sentiment: false });
  });
  it('flags sentiment and handles a single set or none', () => {
    expect(featureSentence({ '1h': { feature_set: 'price_attn_sent' } }, H)).toEqual({ text: 'The model uses price history, X mention volume and X post sentiment at 1h.', sentiment: true });
    expect(featureSentence(null, H)).toBeNull();
  });
});

describe('padLogicalRight', () => {
  it('leaves padPx between the last bar and the plot edge', () => {
    const r = padLogicalRight({ from: 0, to: 100 }, 700, 28);
    const spacing = 700 / (r.to - r.from);
    expect((r.to - 100) * spacing).toBeCloseTo(28, 6);
    expect(r.from).toBe(0);
  });
  it('is a no-op for empty ranges or a plot narrower than the pad', () => {
    expect(padLogicalRight({ from: 5, to: 5 }, 700, 28)).toEqual({ from: 5, to: 5 });
    expect(padLogicalRight({ from: 0, to: 10 }, 20, 28)).toEqual({ from: 0, to: 10 });
  });
});
