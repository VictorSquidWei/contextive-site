import { describe, expect, it } from 'vitest';
import { caveatFor, daysFootnote, defaultHorizon, groupHorizons, horizonGroup, horizonHours, horizonLabel, horizonRangeText, horizonSpanText, isBaseRateModel, isHorizon, parseHorizonMeta, sortHorizons } from './horizons';
import { parseCoinsApi, resolveCoin, COINS } from './coins';
import { bestHorizon, emptyTrackText, FLAT_HEADLINE, leanUnproven, liveHistoryDays, heldOutRead, isPriceOnlyFeatureSet, extrasFor, windowsForHorizons, holmNote, HOLM_NOTE, qualityVerdict } from './logic';
import doge from './__fixtures__/backtest-doge.json';
import solLong from './__fixtures__/backtest-sol-long.json';
import pepeBt from './__fixtures__/backtest.prod.json';
import { fmtLeft } from './format';
import { buildFixtures } from './fixtures';
import { HORIZONS, type Backtest, type HistoryRow } from './types';

const LONG = ['1h', '3h', '6h', '12h', '24h', '2d', '3d', '7d', '10d'];

describe('horizon keys', () => {
  it('accepts m/h/d keys with a positive count only', () => {
    for (const h of ['1m', '5m', '15m', '30m', '1h', '24h', '2d', '10d']) expect(isHorizon(h)).toBe(true);
    for (const h of ['', '0h', 'h', '1w', '1.5h', ' 1h', null, 3, undefined]) expect(isHorizon(h)).toBe(false);
  });
  it('converts to hours', () => {
    expect(horizonHours('5m')).toBeCloseTo(1 / 12);
    expect(horizonHours('24h')).toBe(24);
    expect(horizonHours('10d')).toBe(240);
    expect(horizonHours('junk')).toBeNaN();
  });
  it('labels as the brief asks', () => {
    expect(['1m', '5m', '1h', '3h', '2d', '3d', '7d', '10d'].map(horizonLabel)).toEqual(['1 min', '5 min', '1 hour', '3 hours', '2 days', '3 days', '7 days', '10 days']);
    expect(horizonLabel('24h')).toBe('24 hours');
  });
  it('groups by suffix', () => {
    expect(horizonGroup('30m')).toBe('minutes');
    expect(horizonGroup('12h')).toBe('hours');
    expect(horizonGroup('7d')).toBe('days');
    expect(horizonGroup('7w')).toBeNull();
  });
});

describe('groupHorizons', () => {
  it('SOL/DOGE/ADA today: Hours and Days, no empty Minutes group', () => {
    const g = groupHorizons(LONG);
    expect(g.map((x) => x.label)).toEqual(['Hours', 'Days']);
    expect(g[0].horizons).toEqual(['1h', '3h', '6h', '12h', '24h']);
    expect(g[1].horizons).toEqual(['2d', '3d', '7d', '10d']);
  });
  it('PEPE: one Hours group', () => {
    expect(groupHorizons(HORIZONS).map((x) => x.group)).toEqual(['hours']);
  });
  it('horizon_meta group decides; the key suffix is only the fallback', () => {
    const meta = parseHorizonMeta({ '2d': { group: 'hours' }, '3d': { group: 'weeks' } });
    const g = groupHorizons(LONG, meta);
    expect(g[0].horizons).toEqual(['1h', '3h', '6h', '12h', '24h', '2d']);
    expect(g[1].horizons).toEqual(['3d', '7d', '10d']);
  });
  it('SFM and missing lists: no groups', () => {
    expect(groupHorizons([])).toEqual([]);
    expect(groupHorizons(null)).toEqual([]);
  });
  it('future short horizons appear as Minutes once listed, in any order', () => {
    const g = groupHorizons(['10d', '1h', '5m', '30m', '1m', '15m', '2d']);
    expect(g.map((x) => x.group)).toEqual(['minutes', 'hours', 'days']);
    expect(g[0].horizons).toEqual(['1m', '5m', '15m', '30m']);
  });
  it('drops junk and duplicates', () => {
    expect(sortHorizons(['2d', '2d', 'x', '1h', 7 as unknown as string])).toEqual(['1h', '2d']);
  });
});

describe('defaultHorizon', () => {
  it('prefers 6h, then the first hours horizon, then any', () => {
    expect(defaultHorizon(sortHorizons(LONG))).toBe('6h');
    expect(defaultHorizon(sortHorizons(['1m', '3h', '2d']))).toBe('3h');
    expect(defaultHorizon(sortHorizons(['2d', '3d']))).toBe('2d');
    expect(defaultHorizon([])).toBeNull();
  });
});

describe('horizonSpanText', () => {
  it('keeps the PEPE wording', () => {
    expect(horizonSpanText(HORIZONS)).toBe('the next 1, 3, 6, 12 and 24 hours');
  });
  it('spans units', () => {
    expect(horizonSpanText(LONG)).toBe('the next 1 hour out to 10 days');
    expect(horizonSpanText(['2d', '3d'])).toBe('the next 2 and 3 days');
    expect(horizonSpanText(['1h'])).toBe('the next 1 hour');
    expect(horizonSpanText([])).toBeNull();
  });
});

describe('isBaseRateModel', () => {
  it('matches climatology ids only', () => {
    expect(isBaseRateModel('sol-climatology@1.0.0')).toBe(true);
    expect(isBaseRateModel('ada-climatology')).toBe(true);
    expect(isBaseRateModel('doge-climatology-v2')).toBe(true);
    expect(isBaseRateModel('sol-gbm@1.0.0')).toBe(false);
    expect(isBaseRateModel('ada-gbm-long@1.0.0')).toBe(false);
    expect(isBaseRateModel('climatologyish@1')).toBe(false);
    expect(isBaseRateModel(null)).toBe(false);
    expect(isBaseRateModel(undefined)).toBe(false);
  });
});

describe('caveatFor', () => {
  const CAV = 'probability quality only; not tradeable after costs';
  it('reads the call, then the backtest row, then extras[h], then extras.caveat_by_h', () => {
    expect(caveatFor('1m', { caveat: 'from call' }, { caveat_by_h: { '1m': CAV } }, { caveat: 'from row' })).toBe('from call');
    expect(caveatFor('1m', { caveat: null }, { caveat_by_h: { '1m': CAV } }, { caveat: 'from row' })).toBe('from row');
    expect(caveatFor('1m', {}, { '1m': { caveat: 'from extras' }, caveat_by_h: { '1m': CAV } })).toBe('from extras');
    expect(caveatFor('5m', undefined, { caveat_by_h: { '5m': CAV } })).toBe(CAV);
  });
  it('is null-safe against partial or odd payloads', () => {
    expect(caveatFor('1h', null, null)).toBeNull();
    expect(caveatFor('1h', { caveat: '   ' }, { caveat_by_h: null })).toBeNull();
    expect(caveatFor('1h', { caveat: 5 }, { caveat_by_h: { '1h': null } })).toBeNull();
    expect(caveatFor('1h', undefined, { caveat_by_h: 'nope', '1h': 'not an object' })).toBeNull();
    expect(caveatFor('2d', undefined, { '2d': { caveat: null, serve: 'climatology' } })).toBeNull();
  });
});

describe('Holm wording', () => {
  it('days footnote names the horizon count', () => {
    expect(daysFootnote(4)).toBe('Days horizons: single 2026 test read; significance corrected across 4 horizons (Holm).');
  });
  it('PEPE keeps five; days windows can say four', () => {
    expect(HOLM_NOTE).toBe('not significant after correcting for 5 horizons');
    expect(holmNote(4)).toBe('not significant after correcting for 4 horizons');
  });
  it('qualityVerdict uses the count it is given', () => {
    const b = doge as unknown as Backtest;
    const r = b.horizons.find((x) => x.horizon === '6h')!;
    const ex = extrasFor(r, b.extras, b.windows);
    expect(qualityVerdict(r, ex).holmFail).toBe(true);
    expect(qualityVerdict(r, ex).text).toContain('not significant after correcting for 5 horizons');
    expect(qualityVerdict(r, ex, 4).text).toContain('not significant after correcting for 4 horizons');
  });
});

describe('long-horizon empty track state', () => {
  const now = Date.parse('2026-12-19T21:32:00Z');
  const row = (made: string, target: string): HistoryRow => ({ made_at: made, target_time: target, base_price: 60, pred_price: 60.1, band_lo: 55, band_hi: 64, p_up: 0.505, actual_price: null, hit: null, in_band: null, model: 'sol-climatology@1.0.0' }) as HistoryRow;
  it('names the date when the first result is more than a day out', () => {
    expect(emptyTrackText([row('2026-12-19T21:00:00Z', '2026-12-21T21:00:00Z')], now, '2d', false)).toBe('No 2d call scored yet · first results on Dec 21, 21:00 UTC');
  });
  it('no rows yet: uses the live call target time', () => {
    expect(emptyTrackText([], now, '10d', false, '2026-12-29T21:30:00Z')).toBe('No 10d call scored yet · first results on Dec 29, 21:30 UTC');
  });
  it('short horizons keep the countdown', () => {
    expect(emptyTrackText([row('2026-12-19T21:30:00Z', '2026-12-19T22:30:00Z')], now, '1h', false)).toBe('No 1h call scored yet · first scores in 58:00');
  });
  it('still loading or a bad target time does not break', () => {
    expect(emptyTrackText(null, now, '2d', false, '2026-12-21T21:30:00Z')).toBe('Loading history');
    expect(emptyTrackText([], now, '2d', false, 'not a date')).not.toContain('first results');
  });
  it('fmtLeft reads days for long waits', () => {
    expect(fmtLeft(47 * 3600_000 + 58 * 60_000)).toBe('1d 23h');
    expect(fmtLeft(58 * 60_000)).toBe('58:00');
  });
});

describe('coins API horizons', () => {
  it('parses and sorts per-coin horizon lists; resolves into the config', () => {
    const meta = parseCoinsApi({ coins: [{ id: 'sol', status: 'live', horizons: ['10d', '1h', '2d', 'bad', '24h'] }, { id: 'sfm', status: 'research', horizons: [] }, { id: 'pepe', status: 'live' }] });
    expect(meta).not.toBeNull();
    const sol = resolveCoin(COINS.sol, meta!.sol);
    expect(sol.horizons).toEqual(['1h', '24h', '2d', '10d']);
    expect(resolveCoin(COINS.sfm, meta!.sfm).horizons).toEqual([]);
    // No list sent: the static config stands (the five hour horizons).
    expect(resolveCoin(COINS.pepe, meta!.pepe).horizons).toEqual(HORIZONS);
  });
});

describe('held-out window per group (prod SOL backtest, Dec 19 2026)', () => {
  const b = solLong as unknown as Backtest;
  const days = groupHorizons(LONG)[1].horizons;
  const hours = groupHorizons(LONG)[0].horizons;
  it('days read the gbm_long_2026 window only; hours keep the 2026 GBM window', () => {
    expect(windowsForHorizons(b, days).map((w) => w.id)).toEqual(['gbm_long_2026']);
    expect(windowsForHorizons(b, hours).map((w) => w.id)).toEqual(['gbm_2026']);
  });
  it('no days horizon earns Most accurate', () => {
    const rows = b.horizons.filter((r) => r.window === 'gbm_long_2026' && days.includes(r.horizon));
    expect(rows.map((r) => r.horizon)).toEqual(days);
    expect(bestHorizon(rows, b.extras, b.windows)).toBeNull();
  });
  it('PEPE (single window, no window match needed) keeps every window', () => {
    const p = pepeBt as unknown as Backtest;
    expect(windowsForHorizons(p, HORIZONS)).toEqual(p.windows ?? []);
    expect(windowsForHorizons(null, HORIZONS)).toEqual([]);
  });
});

describe('long-horizon history and sample data', () => {
  it('asks for enough history that a days call made a week ago is still in the window', () => {
    for (const h of HORIZONS) expect(liveHistoryDays(h)).toBe(7);
    expect(liveHistoryDays('30m')).toBe(7);
    expect(liveHistoryDays('2d')).toBe(9);
    expect(liveHistoryDays('10d')).toBe(17);
    expect(liveHistoryDays('nope')).toBe(7);
  });

  it('sample mode builds calls and history for every listed horizon, PEPE unchanged', () => {
    const t = Date.parse('2026-12-14T12:00:00Z');
    const base = buildFixtures(t);
    const withLong = buildFixtures(t, { horizons: LONG as never });
    expect(Object.keys(withLong.history).sort()).toEqual([...LONG].sort());
    expect(withLong.live.predictions.map((p) => p.horizon)).toEqual(LONG);
    for (const h of LONG) expect(withLong.history[h as '1h']?.length ?? 0).toBeGreaterThan(0);
    // The hour horizons come first, so their sample values match the PEPE-only build.
    expect(withLong.live.predictions.slice(0, 5)).toEqual(base.live.predictions);
  });
});

describe('price_long feature set', () => {
  it('counts as price only, so the second bar is a coin flip', () => {
    expect(isPriceOnlyFeatureSet('price')).toBe(true);
    expect(isPriceOnlyFeatureSet('price_long')).toBe(true);
    expect(isPriceOnlyFeatureSet('price_attn')).toBe(false);
    expect(isPriceOnlyFeatureSet('price_attn_sent')).toBe(false);
    expect(isPriceOnlyFeatureSet('full')).toBe(false);
    expect(isPriceOnlyFeatureSet(null)).toBe(false);
    const bt = solLong as unknown as Backtest;
    const r = bt.horizons.find((x) => x.horizon === '2d')!;
    const read = heldOutRead(r, extrasFor(r, bt.extras, bt.windows));
    expect(read.modelIsPriceOnly).toBe(true);
    expect(read.second).toBe('coin_flip');
  });
});

describe('index lede range', () => {
  it('describes the union of the coins horizons', () => {
    expect(horizonRangeText([HORIZONS, HORIZONS])).toEqual({ text: 'for the next 1, 3, 6, 12 and 24 hours', varies: false });
    expect(horizonRangeText([HORIZONS, LONG, LONG, []])).toEqual({ text: 'from 1 hour to 10 days ahead', varies: true });
    expect(horizonRangeText([['1m', '5m', ...LONG], HORIZONS])?.text).toBe('from 1 minute to 10 days ahead');
    expect(horizonRangeText([['5m', '2d']])?.text).toBe('from 5 minutes to 2 days ahead');
    expect(horizonRangeText([[], undefined, null])).toBeNull();
    expect(horizonRangeText([['bogus']])).toBeNull();
  });
});

describe('no proven edge qualifier', () => {
  const c = (horizon: string, called = true, baseRate = false) => ({ horizon, called, baseRate });
  it('qualifies a lean only when no model call in the group holds the badge', () => {
    expect(leanUnproven([c('2d'), c('3d'), c('7d'), c('10d', true, true)], null)).toBe(true);
    expect(leanUnproven([c('1h'), c('3h')], '1h')).toBe(false);
    expect(leanUnproven([c('1h'), c('3h')], '24h')).toBe(true);
    // the badge horizon served as the base rate does not count
    expect(leanUnproven([c('1h', true, true), c('3h')], '1h')).toBe(true);
    // nothing to qualify: only base rate or placeholders
    expect(leanUnproven([c('2d', true, true), c('3d', false)], null)).toBe(false);
    expect(leanUnproven([], null)).toBe(false);
    // not before the backtest loads, and not on the flat headline
    expect(leanUnproven([c('2d')], null, { backtestLoaded: false })).toBe(false);
    expect(leanUnproven([c('2d')], null, { backtestLoaded: true, headline: FLAT_HEADLINE })).toBe(false);
    expect(leanUnproven([c('2d')], null, { backtestLoaded: true, headline: 'Leans down at every horizon' })).toBe(true);
  });
});
