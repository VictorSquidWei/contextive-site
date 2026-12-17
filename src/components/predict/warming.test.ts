import { describe, expect, it } from 'vitest';
import { DEFAULT_MIN_INDEPENDENT, DEFAULT_MIN_MATURED, trackStats, warmingCell, warmingFloors, warmingLead, warmingRule } from './logic';
import type { Scorecard } from './types';
import prodLiveWarming from './__fixtures__/scorecard.prod-live-warming.json';

const live = prodLiveWarming as unknown as Scorecard;
const counts = (n: number, nIndependent: number | null, minMatured: number | null = 20, minIndependent: number | null = 10) => ({ n, nIndependent, minMatured, minIndependent });

describe('warming-up floors', () => {
  it('reads both floors from the payload', () => {
    expect(warmingFloors({ minMatured: 30, minIndependent: 12 })).toEqual({ matured: 30, independent: 12 });
  });
  it('falls back to 20 and 10 when the API does not send them', () => {
    expect(DEFAULT_MIN_MATURED).toBe(20);
    expect(DEFAULT_MIN_INDEPENDENT).toBe(10);
    expect(warmingFloors({ minMatured: null, minIndependent: null })).toEqual({ matured: 20, independent: 10 });
    expect(warmingFloors({ minMatured: Number.NaN, minIndependent: 0 })).toEqual({ matured: 20, independent: 10 });
  });
  it('trackStats carries min_independent, or null on today\'s prod payload', () => {
    expect(live.min_independent).toBeUndefined();
    const t = trackStats(live, '1h', []);
    expect(t.status).toBe('warming_up');
    expect(t.minMatured).toBe(20);
    expect(t.minIndependent).toBeNull();
    expect(warmingFloors(t).independent).toBe(10);
    expect(trackStats({ ...live, min_independent: 12 }, '1h', []).minIndependent).toBe(12);
  });
});

describe('warming-up copy names both floors', () => {
  it('headline', () => {
    expect(warmingLead(counts(22, 2), '6h')).toBe('Warming up: 22 of 20 matured 6h calls, 2 of 10 independent windows');
    expect(warmingLead(counts(3, 1, null, null), '1h')).toBe('Warming up: 3 of 20 matured 1h calls, 1 of 10 independent windows');
    expect(warmingLead(counts(1200, 9, 20, 10), '24h')).toBe('Warming up: 1,200 of 20 matured 24h calls, 9 of 10 independent windows');
  });
  it('never invents an independent count the API did not send', () => {
    expect(warmingLead(counts(5, null), '3h')).toBe('Warming up: 5 of 20 matured 3h calls, needs 10 independent windows');
    expect(warmingCell(counts(5, null))).toBe('warming up · 5/20 matured · —/10 independent');
  });
  it('table cell and banner', () => {
    expect(warmingCell(counts(22, 2))).toBe('warming up · 22/20 matured · 2/10 independent');
    expect(warmingRule({ minMatured: null, minIndependent: null })).toBe('The live scorecard scores a horizon once this model has at least 20 matured calls and 10 independent (non-overlapping) windows there');
  });
});
