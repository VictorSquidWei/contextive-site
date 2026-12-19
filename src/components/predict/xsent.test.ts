import { describe, expect, it } from 'vitest';
import { xTracked } from './logic';
import { fmtPrice, srPrice } from './format';
import type { LiveSnapshot } from './types';

const NOT_STARTED = { status: 'not_started', last_ok_at: null };
const OK = { status: 'ok', last_ok_at: '2026-12-19T11:10:40Z' };
const live = (posts: number | null, feeds?: Record<string, unknown>) =>
  ({ sentiment: { score: null, label: null, change_1h: null, posts_24h: posts, mention_velocity_pct: null, mentions_last_hour: null }, feeds }) as unknown as LiveSnapshot;

describe('xTracked (X sentiment panel)', () => {
  it('hides on a price-only coin: no posts and no X ingest started (prod SOL, Dec 19)', () => {
    expect(xTracked(live(0, { binance_1m: OK, x_counts: NOT_STARTED, x_search: NOT_STARTED, tagger: NOT_STARTED }))).toBe(false);
    expect(xTracked(live(null, { binance_1m: OK }))).toBe(false);
  });
  it('keeps PEPE: X ingest running, even with no posts in the last 24h', () => {
    expect(xTracked(live(299, { x_counts: OK, x_search: OK }))).toBe(true);
    expect(xTracked(live(0, { x_counts: OK, x_search: OK }))).toBe(true);
  });
  it('shows whenever there are posts, and assumes tracked without a feeds list', () => {
    expect(xTracked(live(5, { x_search: NOT_STARTED }))).toBe(true);
    expect(xTracked(live(0))).toBe(true);
    expect(xTracked(null)).toBe(true);
  });
});

describe('SafeMoon-scale prices keep 4 significant digits', () => {
  it('2.67e-7 reads 0.0₆2670 (no truncation to the API decimals)', () => {
    expect(fmtPrice(2.67e-7)).toBe('0.0₆2670');
    expect(fmtPrice(2.6789e-7)).toBe('0.0₆2679');
    expect(srPrice(2.67e-7)).toBe('0.000000267');
  });
});
