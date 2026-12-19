// Per-coin configuration for /predict/{coin}. Pure data and helpers only: the page,
// data hook and price stream read everything coin-specific from here.

import { HORIZONS, type Horizon, type HorizonMetaMap } from './types';
import { parseHorizonMeta, sortHorizons } from './horizons';

export type CoinId = 'pepe' | 'sol' | 'doge' | 'ada' | 'sfm';

export interface CoinConfig {
  id: CoinId;
  /** display name, e.g. "SafeMoon" */
  name: string;
  /** ticker, e.g. "SFM" */
  ticker: string;
  /** pair label shown in the status bar */
  pair: string;
  /** significant digits for prices (priceParts / fmtPrice); sub-cent prices get subscript zeros */
  sig: number;
  /** Binance spot symbol for the live stream, or null when there is no Binance market
   *  (the page then shows the API's /live price, polled) */
  binance: string | null;
  /** where the live price comes from, for the methodology footer */
  priceFeed: string;
  /** sample-mode anchor: a plausible scale for generated sample data, not a quote */
  samplePrice: number;
  /** thin-market warning shown on the page and index (SafeMoon) */
  lowLiquidity: string | null;
  /** live | pending | research. In COINS this is the fallback used when GET /v1/predict/coins
   *  is unavailable; null means "let /live decide" (a 404 there still reads coming soon). */
  status: CoinStatus | null;
  /** where `status` came from */
  statusFrom: 'api' | 'config';
  /** research-only coins: the liquidity-gate figures behind "no model" */
  research: { zeroVolumeShare: number; medianDailyVolumeUsd: number } | null;
  /** horizons this coin serves, shortest first. GET /v1/predict/coins decides; this is the
   *  fallback when it doesn't answer (the original five hour horizons). */
  horizons: Horizon[];
  /** per-horizon group, family, serve, badge and caveat from GET /v1/predict/coins
   *  `horizon_meta`; empty when it doesn't answer or sends none (the page then falls back to
   *  the key's suffix, the /live model id and the backtest) */
  horizonMeta: HorizonMetaMap;
}

/** Coin status from GET /v1/predict/coins: live (model serving), pending (model coming),
 *  research (tracked for price and attention only; no model planned). */
export type CoinStatus = 'live' | 'pending' | 'research';
export const COIN_STATUSES: readonly CoinStatus[] = ['live', 'pending', 'research'];

export const DEFAULT_LOW_LIQUIDITY = 'Very low liquidity: prices from a thin market';

export const COINS: Record<CoinId, CoinConfig> = {
  pepe: { id: 'pepe', name: 'PEPE', ticker: 'PEPE', pair: 'PEPE / USDT', sig: 4, binance: 'PEPEUSDT', priceFeed: "Binance's public PEPE/USDT feed", samplePrice: 0.0000035, lowLiquidity: null, status: null, statusFrom: 'config', research: null, horizons: HORIZONS, horizonMeta: {} },
  sol: { id: 'sol', name: 'Solana', ticker: 'SOL', pair: 'SOL / USDT', sig: 4, binance: 'SOLUSDT', priceFeed: "Binance's public SOL/USDT feed", samplePrice: 185, lowLiquidity: null, status: null, statusFrom: 'config', research: null, horizons: HORIZONS, horizonMeta: {} },
  doge: { id: 'doge', name: 'Dogecoin', ticker: 'DOGE', pair: 'DOGE / USDT', sig: 4, binance: 'DOGEUSDT', priceFeed: "Binance's public DOGE/USDT feed", samplePrice: 0.32, lowLiquidity: null, status: null, statusFrom: 'config', research: null, horizons: HORIZONS, horizonMeta: {} },
  ada: { id: 'ada', name: 'Cardano', ticker: 'ADA', pair: 'ADA / USDT', sig: 4, binance: 'ADAUSDT', priceFeed: "Binance's public ADA/USDT feed", samplePrice: 0.88, lowLiquidity: null, status: null, statusFrom: 'config', research: null, horizons: HORIZONS, horizonMeta: {} },
  sfm: {
    id: 'sfm',
    name: 'SafeMoon',
    ticker: 'SFM',
    pair: 'SFM / USD',
    sig: 4,
    binance: null,
    priceFeed: 'the prediction API (SafeMoon has no Binance market; prices come from a DEX pool)',
    samplePrice: 0.000000145,
    lowLiquidity: 'Very low liquidity: prices from a thin DEX pool',
    // Failed the liquidity gate (about 78% of 30m bars with zero volume, median volume about
    // $400 a day): tracked for research, no model planned.
    status: 'research',
    statusFrom: 'config',
    research: { zeroVolumeShare: 0.78, medianDailyVolumeUsd: 400 },
    horizons: [],
    horizonMeta: {},
  },
};

/** Index order. */
export const COIN_IDS: CoinId[] = ['pepe', 'sol', 'doge', 'ada', 'sfm'];

export function isCoinId(v: unknown): v is CoinId {
  return typeof v === 'string' && (COIN_IDS as string[]).includes(v);
}

/** /predict/:coin param → coin, case-insensitive; null for anything unknown. */
export function coinFromParam(param: string | null | undefined): CoinId | null {
  const v = (param ?? '').trim().toLowerCase();
  return isCoinId(v) ? v : null;
}

/** Path of a coin's full page. */
export const coinPath = (id: CoinId) => `/predict/${id}`;

/** API base path for a coin's predict routes. */
export const coinApiPath = (id: CoinId) => `/v1/predict/${id}`;

export const binanceWs = (symbol: string) => `wss://data-stream.binance.vision/ws/${symbol.toLowerCase()}@trade`;
export const binanceRest = (symbol: string) => `https://data-api.binance.vision/api/v3/ticker/price?symbol=${symbol.toUpperCase()}`;

/** /predict used to be the PEPE page. Old deep links (a ?coin=, ?mock=… preview or the
 *  #chart full-screen hash) go to the coin page they meant; the bare /predict is the index.
 *  Returns the target (path + kept search + hash), or null to show the index. */
export function legacyPredictRedirect(search: string, hash: string): string | null {
  const q = new URLSearchParams(search);
  const want = q.get('coin');
  const coin = want != null ? coinFromParam(want) ?? 'pepe' : null;
  q.delete('coin');
  const legacy = coin != null || q.has('mock') || /^#chart$/i.test(hash);
  if (!legacy) return null;
  const rest = q.toString();
  return `${coinPath(coin ?? 'pepe')}${rest ? `?${rest}` : ''}${hash}`;
}

export type PredictRoute = { kind: 'index' } | { kind: 'coin'; coin: CoinId } | { kind: 'redirect'; to: string };

/** What /predict and /predict/:coin show. `param` is the :coin segment (undefined on /predict).
 *  Unknown coins go to the index; a coin in the wrong case goes to its canonical path. */
export function resolvePredictRoute(param: string | undefined, search: string, hash: string): PredictRoute {
  if (param === undefined) {
    const to = legacyPredictRedirect(search, hash);
    return to ? { kind: 'redirect', to } : { kind: 'index' };
  }
  const coin = coinFromParam(param);
  if (!coin) return { kind: 'redirect', to: '/predict' };
  if (param !== coin) return { kind: 'redirect', to: `${coinPath(coin)}${search}${hash}` };
  return { kind: 'coin', coin };
}

/** One coin from GET /v1/predict/coins (only `id` and `status` are required). */
export interface CoinApiEntry {
  id: CoinId;
  status: CoinStatus;
  name?: string;
  symbol?: string;
  model_id?: string | null;
  decimals?: number;
  price_source?: string;
  liquidity_flag?: boolean;
  /** horizon keys it serves ("1h", "2d", later "5m"), valid keys only, shortest first */
  horizons?: Horizon[];
  /** per-horizon meta, valid keys and fields only */
  horizon_meta?: HorizonMetaMap;
}
export type CoinsMeta = Partial<Record<CoinId, CoinApiEntry>>;

/** Parse GET /v1/predict/coins: a list, or `{ coins: [...] }`. Entries for coins this site
 *  doesn't know, or with an unknown status, are dropped (those coins fall back to COINS).
 *  Null when the payload isn't a list at all. */
export function parseCoinsApi(json: unknown): CoinsMeta | null {
  const list = Array.isArray(json)
    ? json
    : json && typeof json === 'object' && Array.isArray((json as { coins?: unknown }).coins)
      ? (json as { coins: unknown[] }).coins
      : null;
  if (!list) return null;
  const out: CoinsMeta = {};
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const id = typeof e.id === 'string' ? coinFromParam(e.id) : null;
    const status = typeof e.status === 'string' ? (e.status.trim().toLowerCase() as CoinStatus) : null;
    if (!id || !status || !COIN_STATUSES.includes(status)) continue;
    out[id] = {
      id,
      status,
      ...(typeof e.name === 'string' && e.name.trim() ? { name: e.name.trim() } : {}),
      ...(typeof e.symbol === 'string' ? { symbol: e.symbol } : {}),
      ...(typeof e.model_id === 'string' || e.model_id === null ? { model_id: e.model_id as string | null } : {}),
      ...(typeof e.decimals === 'number' && Number.isFinite(e.decimals) ? { decimals: e.decimals } : {}),
      ...(typeof e.price_source === 'string' ? { price_source: e.price_source } : {}),
      ...(typeof e.liquidity_flag === 'boolean' ? { liquidity_flag: e.liquidity_flag } : {}),
      ...(Array.isArray(e.horizons) ? { horizons: sortHorizons(e.horizons as unknown[] as string[]) } : {}),
      ...(e.horizon_meta && typeof e.horizon_meta === 'object' ? { horizon_meta: parseHorizonMeta(e.horizon_meta) } : {}),
    };
  }
  return out;
}

/** The coins API is the source of truth for status, display name and the liquidity flag when
 *  it answers; everything else (and any coin it omits) comes from COINS. */
export function resolveCoin(cfg: CoinConfig, entry: CoinApiEntry | null | undefined): CoinConfig {
  if (!entry) return { ...cfg, statusFrom: 'config' };
  return {
    ...cfg,
    name: entry.name ?? cfg.name,
    status: entry.status,
    statusFrom: 'api',
    horizons: entry.horizons ?? cfg.horizons,
    horizonMeta: entry.horizon_meta ?? cfg.horizonMeta,
    lowLiquidity: entry.liquidity_flag === true ? cfg.lowLiquidity ?? DEFAULT_LOW_LIQUIDITY : entry.liquidity_flag === false ? null : cfg.lowLiquidity,
  };
}

/** The status a page renders with: ?mock (forced sample) previews the model layout for a
 *  pending coin; research coins never get a model layout, mock or not. */
export function viewStatus(status: CoinStatus | null, forcedSample: boolean): CoinStatus | null {
  return forcedSample && status === 'pending' ? null : status;
}

/** How the page and index row treat a coin: research (no model, by design), soon (pending, or
 *  /live says there is no model yet), or model (follow /live). */
export function coinTreatment(status: CoinStatus | null, liveSaysNoModel: boolean): 'research' | 'soon' | 'model' {
  if (status === 'research') return 'research';
  if (status === 'pending' || liveSaysNoModel) return 'soon';
  return 'model';
}
