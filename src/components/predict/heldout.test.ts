import { describe, expect, it } from 'vitest';
import { bestHorizon, extrasFor, heldOutHeadline, heldOutRead, HOLM_NOTE, qualityVerdict } from './logic';
import type { Backtest, BacktestExtras, BacktestHorizon } from './types';
import sol from './__fixtures__/backtest-sol.json';
import doge from './__fixtures__/backtest-doge.json';
import ada from './__fixtures__/backtest-ada.json';
import pepe from './__fixtures__/backtest.prod.json';

const bt = (j: unknown) => j as Backtest;
const best = (b: Backtest) => bestHorizon(b.horizons, b.extras, b.windows);

// Prod backtests for the new coins (Dec 19, 2026) carry block-bootstrap log-loss intervals vs
// climatology and vs naive plus a Holm correction. Point accuracy alone said DOGE and ADA beat
// both baselines at every horizon; the intervals say otherwise.
describe('held-out gate with interval extras (SOL, DOGE, ADA)', () => {
  it('SOL counts only 1h', () => {
    expect(heldOutHeadline(bt(sol))).toBe('Beats both baselines at 1h');
    expect(best(bt(sol))).toBe('1h');
  });
  it('DOGE counts 3h and 6h, both starred: neither survives Holm, so none is most accurate', () => {
    expect(heldOutHeadline(bt(doge))).toBe('Beats both baselines at 3h* and 6h*');
    expect(best(bt(doge))).toBeNull();
    const r = bt(doge).horizons.find((x) => x.horizon === '6h')!;
    const v = qualityVerdict(r, extrasFor(r, bt(doge).extras, bt(doge).windows));
    expect(v).toMatchObject({ kind: 'beats', short: 'Beats both*', holmFail: true });
    expect(v.text).toContain(HOLM_NOTE);
  });
  it('ADA counts 1h, 3h and 6h, all surviving Holm', () => {
    expect(heldOutHeadline(bt(ada))).toBe('Beats both baselines at 1h, 3h and 6h');
    expect(best(bt(ada))).toBe('6h');
  });
  it('reads both intervals as margin-of-error edges, in test days', () => {
    const r = bt(ada).horizons.find((x) => x.horizon === '1h')!;
    const h = heldOutRead(r, extrasFor(r, bt(ada).extras, bt(ada).windows));
    expect(h.ciGate).toBe(true);
    expect(h.holm).toBe(true);
    expect(h.edges.map((e) => e.vs)).toEqual(['a coin flip', 'the naive baseline']);
    expect(h.edges[0].days).toBe(352);
  });
  it('a horizon whose AUC beats both but whose naive interval includes zero does not count', () => {
    const r: BacktestHorizon = { ...bt(ada).horizons[0] };
    const ex: BacktestExtras = {
      feature_set: 'price',
      skill_vs_climatology: { logloss_skill: 0.002, logloss_skill_ci95: [0.001, 0.003], n_blocks: 300, block_days: 1 },
      skill_vs_naive: { logloss_skill: 0.001, logloss_skill_ci95: [-0.0005, 0.002], n_blocks: 300, block_days: 1 },
      holm_vs_climatology: { 'reject_at_0.05': true },
    };
    expect(r.model_auc! > r.naive_auc!).toBe(true);
    expect(qualityVerdict(r, ex).kind).toBe('noise');
  });
  it('claims Holm significance only when the backtest publishes it', () => {
    const r: BacktestHorizon = { ...bt(ada).horizons[0] };
    const ex: BacktestExtras = {
      feature_set: 'price',
      skill_vs_climatology: { logloss_skill: 0.002, logloss_skill_ci95: [0.001, 0.003], n_blocks: 300, block_days: 1 },
      skill_vs_naive: { logloss_skill: 0.01, logloss_skill_ci95: [0.005, 0.015], n_blocks: 300, block_days: 1 },
    };
    const v = qualityVerdict(r, ex);
    expect(v.kind).toBe('beats');
    expect(v.holmFail).toBeUndefined();
    expect(v.text).not.toContain('significant');
    expect(qualityVerdict(r, { ...ex, holm_vs_climatology: { 'reject_at_0.05': true } }).text).toContain('stays significant');
  });
});

describe('held-out gate without the new extras (PEPE) is unchanged', () => {
  it('falls back to the old interval rule', () => {
    const b = bt(pepe);
    const r = b.horizons[0];
    const h = heldOutRead(r, extrasFor(r, b.extras, b.windows));
    expect(h.ciGate).toBe(false);
    expect(h.holm).toBeNull();
    expect(heldOutHeadline(b)).toBe('Beats both baselines at 1h and 3h');
    expect(bestHorizon(b.horizons, b.extras, b.windows)).toBe('1h');
  });
});
