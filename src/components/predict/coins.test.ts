import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import backtest from './__fixtures__/backtest.prod.json';
import { COINS, COIN_IDS, DEFAULT_LOW_LIQUIDITY, binanceRest, binanceWs, coinApiPath, coinFromParam, coinPath, coinTreatment, legacyPredictRedirect, parseCoinsApi, resolveCoin, resolvePredictRoute, viewStatus } from './coins';
import { fmtPrice, srPrice } from './format';
import { buildFixtures } from './fixtures';
import { coinRowStatus, heldOutHeadline, latestCalls, liveFailureMode, LIVE_STALE_MS, priceSourceLabel, snapshotStale } from './logic';
import type { Backtest, LiveSnapshot } from './types';
import PredictIndex from './PredictIndex';
import PredictPage from './PredictPage';

describe('coin routing', () => {
  it('knows the five coins, PEPE first', () => {
    expect(COIN_IDS).toEqual(['pepe', 'sol', 'doge', 'ada', 'sfm']);
  });
  it('parses the :coin segment case-insensitively and rejects unknowns', () => {
    expect(coinFromParam('sol')).toBe('sol');
    expect(coinFromParam('SFM')).toBe('sfm');
    expect(coinFromParam('btc')).toBeNull();
    expect(coinFromParam('')).toBeNull();
    expect(coinFromParam(undefined)).toBeNull();
  });
  it('builds page and API paths per coin', () => {
    expect(coinPath('doge')).toBe('/predict/doge');
    expect(coinApiPath('pepe')).toBe('/v1/predict/pepe');
    expect(coinApiPath('sfm')).toBe('/v1/predict/sfm');
  });
  it('/predict is the index; old PEPE deep links still land on PEPE', () => {
    expect(legacyPredictRedirect('', '')).toBeNull();
    expect(legacyPredictRedirect('?utm_source=x', '')).toBeNull();
    expect(legacyPredictRedirect('?coin=sol', '')).toBe('/predict/sol');
    expect(legacyPredictRedirect('?coin=DOGE&mock=1', '')).toBe('/predict/doge?mock=1');
    expect(legacyPredictRedirect('?coin=bogus', '')).toBe('/predict/pepe');
    expect(legacyPredictRedirect('?mock=stub', '')).toBe('/predict/pepe?mock=stub');
    expect(legacyPredictRedirect('', '#chart')).toBe('/predict/pepe#chart');
  });
  it('resolves both routes', () => {
    expect(resolvePredictRoute(undefined, '', '')).toEqual({ kind: 'index' });
    expect(resolvePredictRoute(undefined, '?coin=ada', '')).toEqual({ kind: 'redirect', to: '/predict/ada' });
    expect(resolvePredictRoute('pepe', '', '')).toEqual({ kind: 'coin', coin: 'pepe' });
    expect(resolvePredictRoute('sfm', '?mock=1', '')).toEqual({ kind: 'coin', coin: 'sfm' });
    expect(resolvePredictRoute('SOL', '?mock=1', '#chart')).toEqual({ kind: 'redirect', to: '/predict/sol?mock=1#chart' });
    expect(resolvePredictRoute('btc', '', '')).toEqual({ kind: 'redirect', to: '/predict' });
  });
  it('keeps the PEPE Binance URLs exactly as before', () => {
    expect(binanceWs('PEPEUSDT')).toBe('wss://data-stream.binance.vision/ws/pepeusdt@trade');
    expect(binanceRest('PEPEUSDT')).toBe('https://data-api.binance.vision/api/v3/ticker/price?symbol=PEPEUSDT');
    expect(binanceWs('SOLUSDT')).toBe('wss://data-stream.binance.vision/ws/solusdt@trade');
  });
  it('SafeMoon has no Binance market and carries the liquidity note', () => {
    expect(COINS.sfm.binance).toBeNull();
    expect(COINS.sfm.lowLiquidity).toBe('Very low liquidity: prices from a thin DEX pool');
    for (const id of ['pepe', 'sol', 'doge', 'ada'] as const) expect(COINS[id].lowLiquidity).toBeNull();
  });
});

describe('per-coin price formatting', () => {
  it('formats each coin at its own scale', () => {
    expect(fmtPrice(185.1234, COINS.sol.sig)).toBe('185.1');
    expect(fmtPrice(0.32123, COINS.doge.sig)).toBe('0.3212');
    expect(fmtPrice(0.88123, COINS.ada.sig)).toBe('0.8812');
    expect(fmtPrice(0.000000145, COINS.sfm.sig)).toBe('0.0₆1450');
    expect(fmtPrice(0.0000035, COINS.pepe.sig)).toBe('0.0₅3500');
  });
  it('keeps 4 significant digits on round values (no 0.05 vs 0.05001 between breakpoints)', () => {
    expect(fmtPrice(0.05, COINS.doge.sig)).toBe('0.05000');
    expect(fmtPrice(0.05001, COINS.doge.sig)).toBe('0.05001');
    expect(fmtPrice(0.050012, COINS.doge.sig)).toBe('0.05001');
    expect(fmtPrice(60.3, COINS.sol.sig)).toBe('60.30');
    expect(fmtPrice(1234.5, COINS.sol.sig)).toBe('1,235');
    expect(fmtPrice(0.00000417, COINS.pepe.sig)).toBe('0.0₅4170');
  });
  it('speaks prices as plain decimals, never exponent notation', () => {
    expect(srPrice(1.452e-7, 4)).toBe('0.0000001452');
    expect(srPrice(0.00000422, 4)).toBe(String(Number((0.00000422).toPrecision(4))));
    expect(srPrice(60.1, 4)).toBe('60.1');
    expect(srPrice(1e-7, 4)).toBe('0.0000001');
  });
  it('labels the price source for a coin without a Binance stream', () => {
    expect(priceSourceLabel('none', 'live', false)).toBe('Prediction API · 15s poll');
    expect(priceSourceLabel('websocket', 'live')).toBe(priceSourceLabel('websocket', 'live', true));
  });
});

describe('API 404: model coming soon', () => {
  it('a 404 before any answer means coming soon, never sample data', () => {
    expect(liveFailureMode({ everLive: false, status: 404 })).toBe('soon');
    expect(liveFailureMode({ everLive: false, status: 503 })).toBe('sample');
    expect(liveFailureMode({ everLive: false, status: null })).toBe('sample');
    expect(liveFailureMode({ everLive: true, status: 404 })).toBe('stale');
  });
  it('coming soon survives a later transient error instead of flipping to sample data', () => {
    expect(liveFailureMode({ everLive: false, soon: true, status: 503 })).toBe('soon');
    expect(liveFailureMode({ everLive: false, soon: true, status: null })).toBe('soon');
    expect(liveFailureMode({ everLive: true, soon: true, status: 503 })).toBe('stale');
  });
});

describe('per-coin sample data', () => {
  const NOW = Date.UTC(2026, 11, 19, 12);
  it('PEPE sample data is unchanged by the coin option', () => {
    expect(JSON.stringify(buildFixtures(NOW, { coin: COINS.pepe }))).toBe(JSON.stringify(buildFixtures(NOW)));
  });
  it('scales to the coin and uses its symbol', () => {
    const f = buildFixtures(NOW, { coin: COINS.sol });
    expect(f.live.symbol).toBe('SOLUSDT');
    expect(f.live.price.last).toBeGreaterThan(100);
    expect(f.live.price.last).toBeLessThan(400);
    expect(buildFixtures(NOW, { coin: COINS.sfm }).live.symbol).toBe('SFMUSD');
  });
});

describe('index rows', () => {
  const live = (o: Partial<LiveSnapshot>): LiveSnapshot => ({ ...buildFixtures(Date.UTC(2026, 11, 19)).live, ...o }) as LiveSnapshot;
  it('row status covers every state', () => {
    expect(coinRowStatus({ live: null, notFound: true, failed: false })).toBe('soon');
    expect(coinRowStatus({ live: null, notFound: false, failed: false })).toBe('loading');
    expect(coinRowStatus({ live: null, notFound: false, failed: true })).toBe('unavailable');
    expect(coinRowStatus({ live: live({ model_status: 'none', predictions: [] }), notFound: false, failed: false })).toBe('soon');
    expect(coinRowStatus({ live: live({ model_status: 'warming_up', predictions: [] }), notFound: false, failed: false })).toBe('warming');
    expect(coinRowStatus({ live: live({}), notFound: false, failed: false })).toBe('live');
    // A failed poll after a good one keeps the last reading, but never as Live.
    expect(coinRowStatus({ live: live({}), notFound: false, failed: true })).toBe('stale');
    expect(coinRowStatus({ live: live({ model_status: 'none', predictions: [] }), notFound: false, failed: true })).toBe('soon');
    const stub = buildFixtures(Date.UTC(2026, 11, 19), { stub: true }).live;
    expect(coinRowStatus({ live: stub, notFound: false, failed: false })).toBe('placeholder');
    const fb = buildFixtures(Date.UTC(2026, 11, 19), { fallback: true }).live;
    expect(coinRowStatus({ live: fb, notFound: false, failed: false })).toBe('backup');
  });
  it('latest calls: one per horizon, placeholders never get a direction', () => {
    const calls = latestCalls(live({}));
    expect(calls.map((c) => c.h)).toEqual(['1h', '3h', '6h', '12h', '24h']);
    expect(calls.every((c) => c.kind === 'call')).toBe(true);
    const stub = latestCalls(buildFixtures(Date.UTC(2026, 11, 19), { stub: true }).live);
    expect(stub.every((c) => c.kind === 'placeholder')).toBe(true);
    expect(latestCalls(null).every((c) => c.kind === 'none')).toBe(true);
  });
  it('held-out headline from the prod backtest', () => {
    expect(heldOutHeadline(backtest as unknown as Backtest)).toMatch(/^(Beats both baselines at |No horizon beats both baselines yet)/);
    expect(heldOutHeadline(null)).toBeNull();
    expect(heldOutHeadline({ horizons: [] } as unknown as Backtest)).toBeNull();
  });
  it('the index renders one keyboard-reachable link row per coin, SafeMoon tagged', () => {
    const html = renderToString(
      createElement(MemoryRouter, { initialEntries: ['/predict'] }, createElement(Routes, null, createElement(Route, { path: '/predict', element: createElement(PredictIndex) }))),
    );
    for (const id of COIN_IDS) expect(html).toContain(`href="/predict/${id}"`);
    expect(html).toContain('SafeMoon');
    expect(html.match(/low liquidity/gi)?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('GET /v1/predict/coins', () => {
  const api = [
    { id: 'pepe', name: 'PEPE', symbol: 'PEPEUSDT', status: 'live', model_id: 'pepe-gbm', decimals: 10, price_source: 'binance', liquidity_flag: false },
    { id: 'SOL', name: 'Solana', status: 'pending' },
    { id: 'sfm', name: 'SafeMoon', status: 'research', liquidity_flag: true },
    { id: 'btc', status: 'live' },
    { id: 'doge', status: 'paused' },
    null,
  ];
  it('parses a list or { coins }, dropping unknown coins and statuses', () => {
    const m = parseCoinsApi(api)!;
    expect(Object.keys(m).sort()).toEqual(['pepe', 'sfm', 'sol']);
    expect(m.sol).toEqual({ id: 'sol', status: 'pending', name: 'Solana' });
    expect(m.pepe?.decimals).toBe(10);
    expect(parseCoinsApi({ coins: api })).toEqual(m);
    expect(parseCoinsApi({ error: 'nope' })).toBeNull();
    expect(parseCoinsApi(null)).toBeNull();
  });
  it('the API wins for status, name and liquidity flag; COINS fills the rest', () => {
    const m = parseCoinsApi(api)!;
    const sol = resolveCoin(COINS.sol, m.sol);
    expect(sol).toMatchObject({ status: 'pending', statusFrom: 'api', binance: 'SOLUSDT', sig: 4 });
    expect(resolveCoin(COINS.pepe, m.pepe).lowLiquidity).toBeNull();
    expect(resolveCoin(COINS.sol, { id: 'sol', status: 'live', liquidity_flag: true }).lowLiquidity).toBe(DEFAULT_LOW_LIQUIDITY);
    expect(resolveCoin(COINS.sfm, { id: 'sfm', status: 'research', liquidity_flag: true }).lowLiquidity).toBe(COINS.sfm.lowLiquidity);
    expect(resolveCoin(COINS.sfm, { id: 'sfm', status: 'live', name: 'SafeMoon V2' })).toMatchObject({ status: 'live', name: 'SafeMoon V2' });
  });
  it('falls back to COINS when the API has nothing: SafeMoon research, the rest follow /live', () => {
    expect(resolveCoin(COINS.sfm, undefined)).toMatchObject({ status: 'research', statusFrom: 'config' });
    for (const id of ['pepe', 'sol', 'doge', 'ada'] as const) expect(resolveCoin(COINS[id], null).status).toBeNull();
  });
  it('maps status to treatment: research, pending = coming soon, live follows /live', () => {
    expect(coinTreatment('research', false)).toBe('research');
    expect(coinTreatment('research', true)).toBe('research');
    expect(coinTreatment('pending', false)).toBe('soon');
    expect(coinTreatment('live', true)).toBe('soon');
    expect(coinTreatment('live', false)).toBe('model');
    expect(coinTreatment(null, false)).toBe('model');
    expect(coinTreatment(null, true)).toBe('soon');
  });
  it('?mock still previews the model layout for a pending coin, never for a research one', () => {
    expect(coinTreatment(viewStatus('pending', true), false)).toBe('model');
    expect(coinTreatment(viewStatus('pending', false), false)).toBe('soon');
    expect(coinTreatment(viewStatus('research', true), false)).toBe('research');
  });
  it('row status: research and pending win over whatever /live says', () => {
    const live = buildFixtures(Date.UTC(2026, 11, 19)).live;
    expect(coinRowStatus({ live, notFound: false, failed: false, status: 'research' })).toBe('research');
    expect(coinRowStatus({ live: null, notFound: true, failed: false, status: 'research' })).toBe('research');
    expect(coinRowStatus({ live, notFound: false, failed: false, status: 'pending' })).toBe('soon');
    expect(coinRowStatus({ live, notFound: false, failed: false, status: 'live' })).toBe('live');
  });
});

describe('sample data text', () => {
  const NOW = Date.UTC(2026, 11, 19, 12);
  it('is coin-neutral for every coin but PEPE', () => {
    for (const id of ['sol', 'doge', 'ada', 'sfm'] as const) {
      const f = buildFixtures(NOW, { coin: COINS[id] });
      const text = [...f.posts.items.map((p) => p.paraphrase), ...f.news.map((n) => n.title)].join(' ');
      expect(text).not.toMatch(/frog|pepe|meme/i);
      expect(text).toContain(COINS[id].ticker);
    }
  });
});

describe('research-only coin rendering', () => {
  const render = (path: string, el: Parameters<typeof createElement>[0], route: string) =>
    renderToString(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null, createElement(Route, { path: route, element: createElement(el) }))));
  it('index: SafeMoon gets a Research chip, the gate headline and no call grid', () => {
    const html = render('/predict', PredictIndex, '/predict');
    expect(html).toContain('Research');
    expect(html).toContain('No model · fails liquidity gate');
    // One five-column call grid per modelled coin (four), none for SafeMoon.
    expect(html.match(/grid-cols-5/g)?.length).toBe(4);
  });
  it('SafeMoon page: research heading, why-no-model card, no calls or attention placeholder', () => {
    const html = render('/predict/sfm', PredictPage, '/predict/:coin').replace(/<!-- -->/g, '');
    expect(html).toContain('Research only: SafeMoon trades too thinly for a meaningful model. This page tracks its price and X attention.');
    expect(html).toContain('Why no model');
    expect(html).toContain('~78%');
    expect(html).toContain('~$400');
    expect(html).toContain('href="/predict"');
    expect(html).toContain('Low liquidity');
    expect(html).not.toContain('any call on it');
    expect(html).not.toContain('Model coming soon');
    expect(html).not.toContain('predicted live');
    expect(html).not.toContain('X attention<');
  });
});

describe('stale snapshots', () => {
  const NOW = Date.UTC(2026, 11, 20, 10);
  const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
  it('a snapshot older than the limit is stale; a fresh or undated one is not', () => {
    expect(snapshotStale(iso(LIVE_STALE_MS + 1000), NOW)).toBe(true);
    expect(snapshotStale(iso(60_000), NOW)).toBe(false);
    expect(snapshotStale(null, NOW)).toBe(false);
    expect(snapshotStale('not a date', NOW)).toBe(false);
  });
  it('an index row answering 200 with old data reads Delayed, never Live', () => {
    const live = { ...buildFixtures(NOW).live, as_of: iso(2 * 3600_000) } as LiveSnapshot;
    expect(coinRowStatus({ live, notFound: false, failed: false, now: NOW })).toBe('stale');
    expect(coinRowStatus({ live: { ...live, as_of: iso(30_000) }, notFound: false, failed: false, now: NOW })).toBe('live');
  });
});
