import { describe, expect, it } from 'vitest';
import { badgeKindOf, badgedHorizons, caveatFor, isProbabilityOnly, isServedBaseRate, parseHorizonMeta } from './horizons';
import { COINS, parseCoinsApi, resolveCoin } from './coins';
import {
  fmtSkill,
  heldOutRead,
  isShortScorecardRow,
  leanUnproven,
  liveHistoryDays,
  normalizeBacktest,
  qualityVerdict,
  shortSkillText,
  shortWarmingCell,
  shortWarmingLead,
  shortWarmingRule,
  isDeadRow,
  trackStats,
  windowsForHorizons,
  extrasFor,
  chanceOf,
  callSummary,
  chartTitle,
  badgeNote,
  forecastHeadline,
  FLAT_HEADLINE,
} from './logic';
import { fmtList } from './format';
import type { HorizonMetaMap } from './types';
import coinsApi from './__fixtures__/coins-family-s.json';
import solShortSc from './__fixtures__/scorecard-sol-short.json';
import solShortBt from './__fixtures__/backtest-sol-short.json';
import solBt from './__fixtures__/backtest-sol.json';
import pepeBt from './__fixtures__/backtest.prod.json';
import sol1m from './__fixtures__/history-sol-1m.json';
import solWarmSc from './__fixtures__/scorecard-sol-short-warming.json';
import solFamilies from './__fixtures__/backtest-families-short-sol.json';
import type { Backtest, HistoryRow, Horizon, Scorecard } from './types';

const coins = parseCoinsApi(coinsApi)!;
const sol = resolveCoin(COINS.sol, coins.sol);
const doge = resolveCoin(COINS.doge, coins.doge);
const ada = resolveCoin(COINS.ada, coins.ada);
const pepe = resolveCoin(COINS.pepe, coins.pepe);
const MIN: Horizon[] = ['1m', '5m', '15m', '30m'];
const sc = solShortSc as unknown as Scorecard;
const rows = sol1m as unknown as HistoryRow[];

describe('horizon_meta (Family S)', () => {
  it('parses the live /coins payload; PEPE has none', () => {
    expect(sol.horizonMeta?.['1m']).toEqual({ minutes: 1, group: 'minutes', family: 'short', serve: 'gbm', badge: true, caveat: 'probability quality only; not tradeable after costs' });
    expect(sol.horizonMeta?.['1h']?.badge).toBeNull();
    expect(pepe.horizonMeta).toEqual({});
  });
  it('drops bad keys and wrong types', () => {
    const m = parseHorizonMeta({ '1m': { family: 'SHORT', badge: 'yes', caveat: '  ' }, nope: { family: 'short' }, '5m': 3 });
    expect(Object.keys(m)).toEqual(['1m']);
    expect(m['1m']).toMatchObject({ family: 'short', badge: null, caveat: null });
  });
  it('probability-only follows family, else a null predicted price', () => {
    for (const h of MIN) expect(isProbabilityOnly(h, sol.horizonMeta, { pred_price: 1 })).toBe(true);
    expect(isProbabilityOnly('1h', sol.horizonMeta, { pred_price: null })).toBe(false);
    expect(isProbabilityOnly('1h', pepe.horizonMeta, { pred_price: 1 })).toBe(false);
    expect(isProbabilityOnly('1m', {}, { pred_price: null })).toBe(true);
  });
  it('badges come from horizon_meta where it decides, never a base-rate horizon', () => {
    expect([...badgedHorizons(MIN, sol.horizonMeta, null)]).toEqual(['1m', '5m']);
    // meta false beats the held-out pick
    expect([...badgedHorizons(MIN, sol.horizonMeta, '15m')]).toEqual(['1m', '5m']);
    expect([...badgedHorizons(MIN, ada.horizonMeta, null)]).toEqual(['1m', '5m', '15m']);
    expect(isServedBaseRate('15m', doge.horizonMeta)).toBe(true);
    expect(badgedHorizons(MIN, doge.horizonMeta, '15m').has('15m')).toBe(false);
    // main horizons (badge null) and PEPE (no meta) keep the held-out rule
    expect([...badgedHorizons(['1h', '3h'], sol.horizonMeta, '3h')]).toEqual(['3h']);
    expect([...badgedHorizons(['1h', '3h'], pepe.horizonMeta, '1h')]).toEqual(['1h']);
  });
  it('caveat comes from horizon_meta only once it covers the horizon', () => {
    expect(caveatFor('1m', { caveat: 'other' }, null, null, sol.horizonMeta)).toBe('probability quality only; not tradeable after costs');
    expect(caveatFor('15m', { caveat: 'other' }, null, null, sol.horizonMeta)).toBeNull();
    expect(caveatFor('1h', { caveat: 'from live' }, null, null, pepe.horizonMeta)).toBe('from live');
  });
  it('SOL Minutes is not "no proven edge yet": the meta badges count without a backtest', () => {
    const calls = MIN.map((h) => ({ horizon: h, called: true, baseRate: false }));
    expect(leanUnproven(calls, badgedHorizons(MIN, sol.horizonMeta, null), { backtestLoaded: true, headline: 'Leaning up' })).toBe(false);
    expect(leanUnproven(calls, new Set<Horizon>(), { backtestLoaded: true, headline: 'Leaning up' })).toBe(true);
    // the string form (Hours, PEPE) still works
    expect(leanUnproven([{ horizon: '1h', called: true, baseRate: false }], '1h', { backtestLoaded: true, headline: 'Leaning up' })).toBe(false);
  });
});

describe('Family S history window', () => {
  it('asks for 2 days on probability-only horizons (the API 422s above it)', () => {
    for (const h of MIN) expect(liveHistoryDays(h, 7, sol.horizonMeta)).toBe(2);
    expect(liveHistoryDays('1h', 7, sol.horizonMeta)).toBe(7);
    expect(liveHistoryDays('10d', 7, sol.horizonMeta)).toBe(17);
    expect(liveHistoryDays('1h', 7, pepe.horizonMeta)).toBe(7);
  });
});

describe('Family S scorecard', () => {
  const r = sc.horizons['1m'];
  it('recognises the row', () => {
    expect(isShortScorecardRow(r)).toBe(true);
    expect(isShortScorecardRow({ status: 'ok', n: 3, hit_rate: { k: 1, n: 3, rate: 0.3, ci95: [0, 1] } } as never)).toBe(false);
  });
  it('reads 45 scored calls, 19 flat, no band, skill vs climatology (the live SOL 1m row)', () => {
    const t = trackStats(sc, '1m', rows, true);
    expect(t.source).toBe('scorecard');
    expect(t.n).toBe(45);
    expect(t.nScored).toBe(45);
    expect(t.hitRate).toBeCloseTo(0.6222, 3);
    expect(t.hitCi).toBeNull();
    expect(t.inBand).toBeNull();
    expect(t.bandNominal).toBeNull();
    expect(t.baselines).toEqual([]);
    expect(t.short).toMatchObject({ nDead: 19, nLate: 0, nUnfillable: 0, nDays: 1, minDays: 3, days: 7 });
    expect(t.short?.skill).toBeCloseTo(0.01374, 4);
    expect(t.short?.climatologyPUp).toBeCloseTo(0.501, 3);
  });
  it('warming up keeps counts and drops the rate and skill', () => {
    const w = { ...sc, horizons: { '1m': { ...r, status: 'warming_up' } } } as Scorecard;
    const t = trackStats(w, '1m', rows, true);
    expect(t.status).toBe('warming_up');
    expect(t.hitRate).toBeNull();
    expect(t.nScored).toBe(0);
    expect(t.short?.skill).toBeNull();
    expect(shortWarmingLead(t, '1m')).toBe('Warming up: 45 matured 1m calls · 1 of 3 days');
    expect(shortWarmingCell(t)).toBe('warming up · 45 matured · 1/3 days');
  });
  it('min_days from the scorecard overrides the default', () => {
    const t = trackStats({ ...sc, min_days: 5 } as Scorecard, '1m', rows, true);
    expect(t.short?.minDays).toBe(5);
  });
  it('without a scorecard row, history gives no band and counts dead calls', () => {
    const t = trackStats(null, '1m', rows, true);
    expect(t.source).toBe('history');
    expect(t.inBand).toBeNull();
    expect(t.short?.nDead).toBe(rows.filter((x) => x.dead).length);
  });
  it('skill text names climatology', () => {
    expect(fmtSkill(0.01374)).toBe('+1.4%');
    expect(fmtSkill(-0.004)).toBe('−0.4%');
    expect(shortSkillText({ skill: 0.01374, skillCi: null })).toBe(
      'Its chances beat always-guessing-the-usual-mix (climatology) on log loss by +1.4% so far; no interval yet, so this can swing a lot.',
    );
    expect(shortSkillText({ skill: 0.01, skillCi: [-0.002, 0.02] })).toContain('within the margin of error');
    expect(shortSkillText({ skill: 0.01, skillCi: [0.002, 0.02] })).toContain('beyond the margin of error');
    expect(shortSkillText({ skill: -0.01, skillCi: null })).toContain('do not beat');
    expect(shortSkillText({ skill: null, skillCi: null })).toBeNull();
  });
});

describe('families.short in /backtest', () => {
  const main = solBt as unknown as Backtest;
  const short = solShortBt as unknown as Backtest;
  it('passes a payload without families through unchanged', () => {
    expect(normalizeBacktest(pepeBt)).toEqual(pepeBt);
    expect(normalizeBacktest(main)).toEqual(main);
    expect(normalizeBacktest({ status: 'pending' })).toBeNull();
    expect(normalizeBacktest(null)).toBeNull();
  });
  it('folds a full backtest object (windows, horizons list, extras) into the usual shape', () => {
    const b = normalizeBacktest({ ...main, families: { short } })!;
    expect(b.windows.map((w) => w.id)).toEqual([...main.windows.map((w) => w.id), 'short_2026']);
    expect(b.horizons.filter((r) => r.window === 'short_2026').map((r) => r.horizon)).toEqual(MIN);
    expect(b.extras?.['1m']?.skill_vs_climatology?.logloss_skill).toBeCloseTo(0.000596, 5);
    expect(b.extras?.['1h']).toEqual(main.extras?.['1h']);
    expect(b.variants_tried_short).toBe(16);
    expect((b as { families?: unknown }).families).toBeUndefined();
    expect(windowsForHorizons(b, MIN).map((w) => w.id)).toEqual(['short_2026']);
  });
  it('accepts a single window and rows keyed by horizon', () => {
    const keyed = Object.fromEntries(short.horizons.map(({ horizon, window: _w, ...rest }) => [horizon, rest]));
    const b = normalizeBacktest({ ...main, families: { short: { window: short.windows[0], horizons: keyed, extras: short.extras } } })!;
    const rs = b.horizons.filter((r) => r.window === 'short_2026');
    expect(rs.map((r) => r.horizon)).toEqual(MIN);
    expect(rs[0].price_only_auc).toBeNull();
  });
  it('makes up a window when the family sends none', () => {
    const b = normalizeBacktest({ ...main, families: { short: { horizons: short.horizons.map(({ window: _w, ...r }) => r) } } })!;
    expect(b.windows[b.windows.length - 1]).toMatchObject({ id: 'short_test', model: 'gbm' });
    expect(b.horizons.filter((r) => r.window === 'short_test')).toHaveLength(4);
  });
  it('S held-out rows compare against the naive baseline and climatology, not a missing price-only model', () => {
    const b = normalizeBacktest({ ...main, families: { short } })!;
    const r1 = b.horizons.find((r) => r.horizon === '1m')!;
    const ex = extrasFor(r1, b.extras, b.windows);
    const read = heldOutRead(r1, ex);
    expect(read.second).toBe('coin_flip');
    expect(read.edges.map((e) => e.vs)).toEqual(['a coin flip', 'the naive baseline']);
    const v = qualityVerdict(r1, ex, 4);
    expect(v.kind).toBe('beats');
    // a main row that lacks price-only and has no climatology skill stays incomplete
    const bare = { ...main.horizons[0], price_only_acc: null, price_only_auc: null };
    expect(heldOutRead(bare, null).second).toBe('price_only');
  });
});

describe('live API contract (API #74)', () => {
  it('warming S row: counts against the row floors, no metrics', () => {
    const w = solWarmSc as unknown as Scorecard;
    const t = trackStats(w, '1m', rows, true);
    expect(t.status).toBe('warming_up');
    expect(t.hitRate).toBeNull();
    expect(t.minMatured).toBe(20);
    expect(t.short).toMatchObject({ nDays: 1, minDays: 3, nDead: 23 });
    expect(shortWarmingLead(t, '1m')).toBe(`Warming up: ${t.n} matured 1m calls · 1 of 3 days`);
    expect(shortWarmingRule(t, '1m')).toBe('The live scorecard rates 1m once it has at least 20 matured calls and 3 days of them');
    expect(shortWarmingLead({ ...t, n: 7 }, '5m')).toBe('Warming up: 7 of 20 matured 5m calls · 1 of 3 days');
    expect(shortWarmingCell({ ...t, n: 7 })).toBe('warming up · 7 matured (min 20) · 1/3 days');
  });
  it('dead calls: the flag or outcome "dead"', () => {
    expect(isDeadRow({ dead: true })).toBe(true);
    expect(isDeadRow({ outcome: 'dead' })).toBe(true);
    expect(isDeadRow({ dead: false, outcome: 'flat' })).toBe(false);
  });
  it('families.short keyed by horizon becomes a Minutes window with rows and extras', () => {
    const main = solBt as unknown as Backtest;
    const b = normalizeBacktest({ ...main, families: solFamilies })!;
    const ws = windowsForHorizons(b, MIN);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ id: 'short_test', label: 'Minutes test, read once', model: 'gbm', start: '2026-01-01T00:00:00Z' });
    const r1 = b.horizons.find((r) => r.horizon === '1m')!;
    expect(r1.model_auc).toBeCloseTo(0.5168, 4);
    expect(r1.model_acc).toBeCloseTo(0.5115, 4);
    expect(r1.test_n).toBe(377727);
    expect(r1.n_eff).toBe(377727);
    const ex = extrasFor(r1, b.extras, b.windows)!;
    expect(ex.skill_vs_climatology?.logloss_skill_ci95?.[0]).toBeCloseTo(0.000421, 6);
    expect(qualityVerdict(r1, ex, 4).kind).toBe('beats');
    // 15m: the climatology interval spans zero, so it reads as noise
    const r15 = b.horizons.find((r) => r.horizon === '15m')!;
    expect(qualityVerdict(r15, extrasFor(r15, b.extras, b.windows), 4).kind).toBe('noise');
    // main rows and extras untouched
    expect(b.horizons.filter((r) => r.window !== 'short_test')).toEqual(main.horizons);
    expect(b.extras?.['1h']).toEqual(main.extras?.['1h']);
  });
});

describe('Family S review fixes', () => {
  const metaS = { '1m': { minutes: 1, group: 'minutes', family: 'short', serve: 'gbm', badge: true, caveat: 'probability quality only; not tradeable after costs' }, '1h': { minutes: 60, group: 'hours', family: 'main', serve: 'gbm', badge: null, caveat: null } } as unknown as HorizonMetaMap;

  it('S badges read "beats baselines"; other families keep "most accurate"', () => {
    expect(badgeKindOf('1m', metaS)).toBe('beats');
    expect(badgeKindOf('1h', metaS)).toBe('best');
    expect(badgeKindOf('3h', null)).toBe('best');
  });

  it('lists every badged horizon', () => {
    expect(fmtList(['1m'])).toBe('1m');
    expect(fmtList(['1m', '5m'])).toBe('1m and 5m');
    expect(fmtList(['1m', '5m', '15m'])).toBe('1m, 5m and 15m');
    expect(fmtList([])).toBe('');
  });

  it('exact chance shows one decimal and the lean the API scores', () => {
    expect(chanceOf(0.494, true)).toEqual({ pct: 50.6, dir: -1, txt: '50.6' });
    expect(chanceOf(0.5004, true)).toEqual({ pct: 50, dir: 1, txt: '50.0' });
    expect(chanceOf(0.5, true)).toEqual({ pct: 50, dir: 0, txt: '50.0' });
    expect(callSummary(0.498, false, true)).toBe('Leans down');
    expect(callSummary(0.5, false, true)).toBe('50/50 · no lean');
  });

  it('default chance is unchanged (whole percents, flat band)', () => {
    expect(chanceOf(0.497)).toEqual({ pct: 50, dir: 0, txt: '50' });
    expect(chanceOf(0.494)).toEqual({ pct: 51, dir: -1, txt: '51' });
    expect(chanceOf(0.62)).toEqual({ pct: 62, dir: 1, txt: '62' });
    expect(callSummary(0.498, false)).toBe('50/50 · no lean');
  });

  it('chart title says calls for probability-only groups only', () => {
    expect(chartTitle(true)).toBe('Actual vs calls · last 72h');
    expect(chartTitle(false)).toBe('Actual vs predicted · 30m bars');
  });
});

describe('Family S held-out note and headline', () => {
  const cav = 'probability quality only; not tradeable after costs';
  it('names every badged S horizon, the caveat only where attached (ADA)', () => {
    expect(badgeNote(['1m', '5m', '15m'], [{ hs: ['1m', '5m'], caveat: cav, beats: true }])).toBe(
      `Beats baselines at 1m, 5m and 15m. 1m and 5m: ${cav}.`
    );
    expect(badgeNote([], [])).toBeNull();
  });
  it('other families keep the most-accurate note', () => {
    expect(badgeNote([], [{ hs: ['1h'], caveat: 'x', beats: false }])).toBe('Most accurate at 1h: x.');
  });
  it('exact headline leans whenever p_up is off 0.5; default keeps the flat band', () => {
    const ps = [0.585, 0.501, 0.504, 0.51];
    expect(forecastHeadline(ps.map((pUp) => ({ pUp, stub: false, exact: true })))).toBe('Leans up at every horizon');
    expect(forecastHeadline(ps.map((pUp) => ({ pUp, stub: false })))).toBe('Mixed: up at 2, down at 0, 50/50 at 2');
    expect(forecastHeadline([0.5, 0.5].map((pUp) => ({ pUp, stub: false, exact: true })))).toBe(FLAT_HEADLINE);
  });
});
