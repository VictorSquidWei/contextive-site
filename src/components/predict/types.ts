// Data contract for the /predict page. Mirrors the contextive-api routes under
// /v1/predict/pepe/* exactly; see the PR description for the endpoint list.

export type Horizon = '1h' | '3h' | '6h' | '12h' | '24h';
export const HORIZONS: Horizon[] = ['1h', '3h', '6h', '12h', '24h'];
export const HORIZON_HOURS: Record<Horizon, number> = { '1h': 1, '3h': 3, '6h': 6, '12h': 12, '24h': 24 };

/** `fallback`: the LLM model failed for that slot and the price-only GBM served it.
 *  Typed open-ended so a status the page doesn't know yet still parses (and degrades safely). */
export type ModelStatus = 'stub' | 'live' | 'none' | 'fallback' | (string & {});

/** Optional per-row model provenance, e.g. model_version "pepe-gbm-pa-20261215-ab12cd3",
 *  fallback_reason "tinker_unavailable" | "tinker_timeout". */
export interface ModelProvenance {
  model_status?: ModelStatus;
  model_version?: string | null;
  fallback_reason?: string | null;
  /** The placeholder served this row (e.g. LLM and GBM both failed: fallback_reason "gbm_error"). */
  is_stub?: boolean;
}

export interface Prediction extends ModelProvenance {
  horizon: Horizon;
  made_at: string;
  target_time: string;
  /** price the call was made from (the latest closed 30m bar) */
  base_price?: number | null;
  p_up: number;
  pred_price: number;
  band_lo: number;
  band_hi: number;
  model: string;
  /** "closed" (made on a closed 30m bar) or "forming" */
  kind?: string;
}

export interface FeedState {
  status: string;
  last_ok_at: string | null;
}

export interface LiveSnapshot {
  as_of: string | null;
  symbol?: string;
  price: { last: number | null; change_1h: number | null; change_24h: number | null };
  predictions: Prediction[];
  model_status?: ModelStatus;
  model_version?: string | null;
  fallback_reason?: string | null;
  sentiment: {
    /** -1..1, null when no tagged posts in the window */
    score: number | null;
    /** bullish | bearish | neutral | null */
    label: string | null;
    change_1h: number | null;
    posts_24h: number | null;
    /** already in percent (12 = +12%) */
    mention_velocity_pct: number | null;
    mentions_last_hour: number | null;
  };
  /** pause message for the X post feed, e.g. "paused, X credit exhausted"; null when running */
  x_feed?: string | null;
  feeds?: Record<string, FeedState>;
}

export interface HistoryRow extends ModelProvenance {
  made_at: string;
  target_time: string;
  base_price?: number | null;
  pred_price: number;
  band_lo: number;
  band_hi: number;
  p_up: number;
  actual_price: number | null;
  hit: boolean | null;
  in_band?: boolean | null;
  model?: string;
  is_stub?: boolean;
}

export interface Post {
  created_at: string;
  paraphrase: string;
  /** bullish | bearish | neutral */
  sentiment: string | null;
  speaker_role: string | null;
  topic: string | null;
  intensity?: number | null;
  url: string | null;
}

export interface PostsResponse {
  /** "ok" or a pause message */
  feed_status: string;
  items: Post[];
}

export interface NewsItem {
  seendate: string;
  title: string;
  domain: string;
  url: string | null;
  tone: number | null;
  source?: string;
}

export interface BacktestWindow {
  id: string;
  label: string;
  start: string;
  end: string;
  model: string;
}

export interface BacktestHorizon {
  horizon: Horizon;
  window: string;
  test_n: number;
  /** number of non-overlapping test windows (independent samples); null/absent = unknown */
  n_eff?: number | null;
  model_acc: number;
  model_auc: number | null;
  price_only_acc: number | null;
  price_only_auc: number | null;
  naive_acc: number | null;
  naive_auc: number | null;
  baseline_acc: number | null;
  baseline_auc: number | null;
  brier_skill: number | null;
  direction_hit_rate: number | null;
  band_coverage: number | null;
  mae_pct: number | null;
  naive_mae_pct: number | null;
  ret_after_fees: number | null;
  ret_buy_hold: number | null;
  test_start: string;
  test_end: string;
}

export interface Backtest {
  generated_at: string;
  variants_tried: number | null;
  fee_bps: number | null;
  windows: BacktestWindow[];
  horizons: BacktestHorizon[];
}

export interface Bar {
  /** ISO string (API) or unix seconds; normalized by toSec() */
  t: number | string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  n?: number;
  closed?: boolean;
}
