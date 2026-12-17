import { describe, expect, it } from 'vitest';
import { acceptHistoryRows, acceptScorecard, bandPoints, defaultTrackSource, inBandOf, pastCalls, recordSpan, REPLAY_LABEL, trackStats, trackSummary, wilson } from './logic';
import { fmtSpan } from './format';
import type { HistoryRow, Scorecard } from './types';
import prodReplay from './__fixtures__/scorecard.prod-replay.json';
import prodLiveWarming from './__fixtures__/scorecard.prod-live-warming.json';
import prodPending from './__fixtures__/scorecard.prod-pending.json';
import replay1h from './__fixtures__/history.prod-replay-1h.json';

const replaySc = prodReplay as unknown as Scorecard;
const liveSc = prodLiveWarming as unknown as Scorecard;
const rows1h = replay1h as unknown as HistoryRow[];

describe('which record the track record opens on', () => {
  it('opens on Live, and on Replayed only while the live scorecard is pending', () => {
    expect(defaultTrackSource(prodPending as unknown as Scorecard)).toBe('replay');
    expect(defaultTrackSource(liveSc)).toBe('live'); // warming_up is not pending
    expect(defaultTrackSource(null)).toBe('live');
  });
  it('names the replayed record in full', () => {
    expect(REPLAY_LABEL).toBe('Replayed (model trained before this period)');
  });
});

describe('a record is never shown as the other one', () => {
  it('accepts a scorecard only for the record it echoes', () => {
    expect(acceptScorecard(replaySc, 'replay')).toBe(replaySc);
    expect(acceptScorecard(replaySc, 'live')).toBeNull();
    expect(acceptScorecard(liveSc, 'replay')).toBeNull();
    expect(acceptScorecard(liveSc, 'live')).toBe(liveSc);
    // An older API with no `source` echo is live, never replayed.
    const { source: _s, ...old } = liveSc;
    expect(acceptScorecard(old, 'live')).not.toBeNull();
    expect(acceptScorecard(old, 'replay')).toBeNull();
    expect(acceptScorecard({ ...replaySc, horizons: [] }, 'replay')).toBeNull();
    expect(acceptScorecard(null, 'live')).toBeNull();
  });
  it('rejects history that mixes in the other record', () => {
    expect(acceptHistoryRows(rows1h, 'replay')).toBe(rows1h);
    expect(acceptHistoryRows(rows1h, 'live')).toBeNull();
    expect(acceptHistoryRows([...rows1h, { ...rows1h[0], source: 'live' }], 'replay')).toBeNull();
    const noField = rows1h.map(({ source: _s, ...r }) => r as HistoryRow);
    expect(acceptHistoryRows(noField, 'replay')).toBeNull();
    expect(acceptHistoryRows(noField, 'live')).toBe(noField);
  });
});

describe('the real replayed record', () => {
  it('spans Nov 2 – Dec 17 2026 for 1.0.0-oos', () => {
    expect(recordSpan(replaySc)).toEqual(['2026-11-02T04:30:00Z', '2026-12-17T03:00:00Z']);
    expect(replaySc.model_version).toBe('1.0.0-oos');
  });
  it('reads 1h from the scorecard, with the interval re-sized on independent calls', () => {
    const t = trackStats(replaySc, '1h', rows1h);
    expect(t.source).toBe('scorecard');
    expect(t.hitRate).toBeCloseTo(0.5288, 4);
    expect(t.nIndependent).toBe(1078);
    const api = replaySc.horizons['1h']!.hit_rate!.ci95!;
    expect(t.hitCi![1] - t.hitCi![0]).toBeGreaterThan(api[1] - api[0]);
    expect(t.hitCi).toEqual(wilson(Math.round(t.hitRate! * 1078), 1078));
  });
  it('states the inside-range rate over the few calls that had a range', () => {
    const t = trackStats(replaySc, '1h', rows1h);
    expect(t.nBand).toBe(89);
    expect(t.inBand).toBeCloseTo(70 / 89, 9);
    expect(t.n).toBe(2156);
  });
  it('24h does not beat a coin flip on the replay', () => {
    const t = trackStats(replaySc, '24h', []);
    expect(t.hitRate).toBeLessThan(0.5);
    expect(t.nIndependent).toBe(44);
  });
});

describe('replayed rows without a range', () => {
  const noBand = rows1h.find((r) => r.band_lo == null && r.matured)!;
  const withBand = rows1h.find((r) => r.band_lo != null)!;
  it('are never counted inside or outside a range', () => {
    expect(noBand).toBeTruthy();
    expect(inBandOf(noBand)).toBeNull();
    expect(inBandOf({ ...noBand, in_band: null, band_lo: null, band_hi: 1 })).toBeNull();
    const s = trackSummary(rows1h);
    expect(s.nBand).toBe(rows1h.filter((r) => r.matured && r.band_lo != null && r.band_hi != null && r.actual_price != null).length);
  });
  it('draw no band or predicted point', () => {
    const ts = (r: HistoryRow) => Date.parse(r.target_time) / 1000;
    const all = rows1h.map((r) => ({ ...r, ts: ts(r) }));
    expect(bandPoints(all).length).toBe(rows1h.filter((r) => r.band_lo != null && r.band_hi != null).length);
    expect(bandPoints(all).every((p) => Number.isFinite(p.lo) && Number.isFinite(p.hi))).toBe(true);
    const past = pastCalls(rows1h, 0, Infinity);
    expect(past.every((r) => r.pred_price != null)).toBe(true);
    expect(past.length).toBe(rows1h.filter((r) => r.pred_price != null).length);
    expect(withBand).toBeTruthy();
  });
});

describe('the replay period', () => {
  it('reads as one span in UTC', () => {
    expect(fmtSpan('2026-11-02T04:30:00Z', '2026-12-17T03:00:00Z')).toBe('Nov 2 – Dec 17, 2026');
    expect(fmtSpan('2025-12-20T00:00:00Z', '2026-01-03T00:00:00Z')).toBe('Dec 20, 2025 – Jan 3, 2026');
    expect(fmtSpan('nope', '2026-01-03T00:00:00Z')).toBe('—');
  });
});
