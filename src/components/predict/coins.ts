// Per-coin configuration for /predict/{coin}. Pure data and helpers only: the page,
// data hook and price stream read everything coin-specific from here.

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
}

export const COINS: Record<CoinId, CoinConfig> = {
  pepe: { id: 'pepe', name: 'PEPE', ticker: 'PEPE', pair: 'PEPE / USDT', sig: 4, binance: 'PEPEUSDT', priceFeed: "Binance's public PEPE/USDT feed", samplePrice: 0.0000035, lowLiquidity: null },
  sol: { id: 'sol', name: 'Solana', ticker: 'SOL', pair: 'SOL / USDT', sig: 4, binance: 'SOLUSDT', priceFeed: "Binance's public SOL/USDT feed", samplePrice: 185, lowLiquidity: null },
  doge: { id: 'doge', name: 'Dogecoin', ticker: 'DOGE', pair: 'DOGE / USDT', sig: 4, binance: 'DOGEUSDT', priceFeed: "Binance's public DOGE/USDT feed", samplePrice: 0.32, lowLiquidity: null },
  ada: { id: 'ada', name: 'Cardano', ticker: 'ADA', pair: 'ADA / USDT', sig: 4, binance: 'ADAUSDT', priceFeed: "Binance's public ADA/USDT feed", samplePrice: 0.88, lowLiquidity: null },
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
