import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import backtest from './__fixtures__/backtest.prod.json';
import { COINS, COIN_IDS, binanceRest, binanceWs, coinApiPath, coinFromParam, coinPath, legacyPredictRedirect, resolvePredictRoute } from './coins';
import { fmtPrice } from './format';
import { buildFixtures } from './fixtures';
import { coinRowStatus, heldOutHeadline, latestCalls, liveFailureMode, priceSourceLabel } from './logic';
import type { Backtest, LiveSnapshot } from './types';
import PredictIndex from './PredictIndex';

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
    expect(fmtPrice(185.1234, COINS.sol.sig)).toBe('185.12');
    expect(fmtPrice(0.32123, COINS.doge.sig)).toBe('0.32123');
    expect(fmtPrice(0.88123, COINS.ada.sig)).toBe('0.88123');
    expect(fmtPrice(0.000000145, COINS.sfm.sig)).toBe('0.0₆1450');
    expect(fmtPrice(0.0000035, COINS.pepe.sig)).toBe('0.0₅3500');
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
