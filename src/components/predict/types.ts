// Data contract for the /predict page. Mirrors the contextive-api routes under
// /v1/predict/pepe/* exactly; see the PR description for the endpoint list.

export type Horizon = '1h' | '3h' | '6h' | '12h' | '24h';
export const HORIZONS: Horizon[] = ['1h', '3h', '6h', '12h', '24h'];
export const HORIZON_HOURS: Record<Horizon, number> = { '1h': 1, '3h': 3, '6h': 6, '12h': 12, '24h': 24 };

export interface Prediction {
  horizon: Horizon;
  made_at: string;
  target_time: string;
  p_up: number;
  pred_price: number;
  band_lo: number;
  band_hi: number;
  model: string;
}

export interface LiveSnapshot {
  as_of: string;
  price: { last: number; change_1h: number | null; change_24h: number | null };
  predictions: Prediction[];
  sentiment: {
    /** -1..1 */
    score: number;
    label: string;
    change_1h: number | null;
    posts_24h: number | null;
    mention_velocity_pct: number | null;
    mentions_last_hour: number | null;
  };
}

export interface HistoryRow {
  made_at: string;
  target_time: string;
  pred_price: number;
  band_lo: number;
  band_hi: number;
  p_up: number;
  actual_price: number | null;
  hit: boolean | null;
}

export interface Post {
  created_at: string;
  paraphrase: string;
  sentiment: number | string | null;
  role: string | null;
  topic: string | null;
  url: string | null;
}

export interface NewsItem {
  published_at: string;
  title: string;
  domain: string;
  url: string | null;
  tone: number | null;
}

export interface BacktestHorizon {
  horizon: Horizon;
  test_n: number;
  model_acc: number;
  model_auc: number | null;
  baseline_acc: number;
  baseline_auc: number | null;
  brier_skill: number | null;
  direction_hit_rate: number | null;
  mae_pct: number | null;
  test_start: string;
  test_end: string;
}

export interface Backtest {
  horizons: BacktestHorizon[];
  generated_at: string;
}

export interface Bar {
  /** unix seconds or ISO string; normalized by toSec() */
  t: number | string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
