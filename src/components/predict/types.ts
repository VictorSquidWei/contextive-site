// Data contract for the /predict page. Mirrors the contextive-api routes under
// /v1/predict/pepe/* exactly; see the PR description for the endpoint list.

/** A horizon key: a count and a unit, e.g. "5m", "6h", "10d". Which ones a coin serves comes
 *  from GET /v1/predict/coins (`horizons`); HORIZONS is the fallback when that list is missing. */
export type Horizon = `${number}${'m' | 'h' | 'd'}`;
export const HORIZONS: Horizon[] = ['1h', '3h', '6h', '12h', '24h'];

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
  /** null on probability-only (Family S, family "short") calls: no price path or band */
  pred_price: number | null;
  band_lo: number | null;
  band_hi: number | null;
  model: string;
  /** optional per-horizon caveat from the API, e.g. "probability quality only; not tradeable after costs" */
  caveat?: string | null;
  /** "closed" (made on a closed 30m bar), "forming", or "close_1m" (Family S, made on a closed 1m bar) */
  kind?: string;
  /** Family S: the call was written after its slot */
  late?: boolean;
}

/** One horizon's entry in GET /v1/predict/coins `horizon_meta`. The page reads group, family,
 *  serve, badge and caveat from here. `badge` true/false is the API's verdict and is final;
 *  null means the API leaves it to the held-out test (backtest) rule. */
export interface HorizonMeta {
  minutes: number | null;
  group: 'minutes' | 'hours' | 'days' | (string & {}) | null;
  /** "short" = Family S (probability only); "main" = the price-path models */
  family: 'short' | 'main' | (string & {}) | null;
  /** "gbm" or "climatology" (the base rate) */
  serve: string | null;
  badge: boolean | null;
  caveat: string | null;
}
export type HorizonMetaMap = Partial<Record<string, HorizonMeta>>;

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
  /** null on replayed calls made before the sentiment data the price model reads existed */
  pred_price: number | null;
  band_lo: number | null;
  band_hi: number | null;
  p_up: number;
  actual_price: number | null;
  hit: boolean | null;
  in_band?: boolean | null;
  /** target time passed and the realized price is known */
  matured?: boolean;
  /** direction the call pointed (from p_up); null = exactly 50/50, no call */
  called?: 'up' | 'down' | null;
  /** what happened; "flat" is left out of hit rate and calibration */
  outcome?: 'up' | 'down' | 'flat' | 'dead' | null;
  realized_return?: number | null;
  /** Family S: the move stayed within one price step, so the call is left out ("flat") */
  dead?: boolean | null;
  late?: boolean;
  model?: string;
  is_stub?: boolean;
  /** which record the row is from: calls served live, or the replayed out-of-sample record */
  source?: TrackSource;
}

/** The track record's two records: calls served live, or the replayed out-of-sample run. */
export type TrackSource = 'live' | 'replay';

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
  /** optional caveat shown with the badge, e.g. "probability quality only; not tradeable after costs" */
  caveat?: string | null;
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

/** A skill score with a bootstrap 95% interval (by test day). */
export interface BacktestSkill {
  point: number;
  ci95: [number, number] | null;
  n_days?: number;
  n_boot?: number;
}

/** Per-horizon extras in backtest.json (GBM window): the frozen feature set and log-loss skill
 *  with intervals. feature_set "price" means the model IS the price-only model there. */
export interface BacktestExtras {
  feature_set?: string | null;
  caveat?: string | null;
  /** "climatology" when the served call is the base rate */
  serve?: string | null;
  logloss_model?: number | null;
  logloss_climatology?: number | null;
  /** vs climatology (the base rate; AUC 0.5): >0 = better than a coin flip */
  logloss_skill_vs_climatology?: BacktestSkill | null;
  /** vs the price-only model; null when the model is the price-only model */
  logloss_skill_vs_price_only?: BacktestSkill | null;
  /** newer backtests (SOL, DOGE, ADA): block-bootstrap skill vs climatology and vs naive */
  skill_vs_climatology?: BacktestBlockSkill | null;
  skill_vs_naive?: BacktestBlockSkill | null;
  /** Holm correction across the horizons, vs climatology */
  holm_vs_climatology?: { p?: number | null; p_holm?: number | null; 'reject_at_0.05'?: boolean | null } | null;
}

/** Skill with a block-bootstrap 95% interval (newer backtest format). */
export interface BacktestBlockSkill {
  logloss_skill?: number | null;
  logloss_skill_ci95?: [number, number] | null;
  p_one_sided?: number | null;
  block_days?: number | null;
  n_blocks?: number | null;
  n_boot?: number | null;
}

export interface Backtest {
  generated_at: string;
  variants_tried: number | null;
  /** variants tried for the days (Family L) models, when published */
  variants_tried_long?: number | null;
  /** variants tried for the minutes (Family S) models, from families.short */
  variants_tried_short?: number | null;
  fee_bps: number | null;
  windows: BacktestWindow[];
  horizons: BacktestHorizon[];
  extras?: (Partial<Record<Horizon, BacktestExtras>> & { caveat_by_h?: Record<string, string | null> | null }) | null;
  notes?: string | null;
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

// ── Live scorecard (GET /scorecard?days=30&window=48&model_version=) ────────
// The live forward-test record for one model version, scored server-side from matured,
// non-placeholder calls (contextive-api app/predict/scorecard.py). backtest.json stays the
// source for held-out numbers. Shape mirrors the API exactly; optional fields are the ones
// a warming-up horizon or a pending scorecard leaves out.

/** k of n, with a 95% Wilson interval computed on n (the server does not adjust for overlap) */
export interface ScorecardRate {
  k: number;
  n: number;
  rate: number | null;
  ci95: [number, number] | null;
}

/** Family S (family "short") rates: a value and an interval, no counts. */
export interface ScorecardValue {
  value: number | null;
  ci95: [number, number] | null;
}

export interface ScorecardRollingPoint {
  /** target time of the newest call in the window (ISO) */
  t: string;
  n: number;
  n_independent: number;
  hit_rate: number;
}

export interface ScorecardCalBin {
  /** P(up) bin edges */
  lo: number;
  hi: number;
  n: number;
  n_independent: number;
  /** mean stated P(up) in the bin; null when empty */
  mean_p: number | null;
  /** share of those calls where the price went up; null when empty */
  frac_up: number | null;
  ci95: [number, number] | null;
}

export type ScorecardHorizonStatus = 'warming_up' | 'ok' | (string & {});

export interface ScorecardHorizon {
  status: ScorecardHorizonStatus;
  /** matured calls of this model version (flat outcomes and no-calls included) */
  n: number;
  n_flat: number;
  /** calls at exactly 50/50: no direction, left out of hit rate */
  n_no_call?: number;
  n_primary: number;
  n_fallback: number;
  n_independent: number;
  first_target: string | null;
  last_target: string | null;
  // present when status is "ok"
  /** Family S rows send { value, ci95 } instead */
  hit_rate?: ScorecardRate | ScorecardValue;
  band_coverage?: ScorecardRate;
  /** "short" on Family S rows, which use the fields below and have no band */
  family?: string;
  /** Family S: the period this row covers, in days */
  days?: number;
  n_rows?: number;
  n_called?: number;
  /** Family S: matured calls whose move stayed within one price step (flat), left out */
  n_dead?: number;
  n_late?: number;
  n_unfillable?: number;
  n_pending?: number;
  /** Family S: the floors this row waits for while warming up */
  min_matured?: number;
  min_days?: number;
  /** Family S: distinct days with matured calls (the API will require at least 3) */
  n_days?: number;
  /** Family S: log-loss skill vs climatology (always guessing the usual up/down mix) */
  skill_vs_climatology?: { log_loss: number | null; ci95: [number, number] | null } | null;
  brier?: number | null;
  log_loss?: number | null;
  baselines?: {
    naive?: { brier?: number | null; log_loss?: number | null; hit_rate?: ScorecardRate | null } | null;
    momentum?: { hit_rate?: ScorecardRate | null } | null;
    climatology?: { p_up?: number | null; log_loss?: number | null; brier?: number | null } | null;
  } | null;
  /** 1 - model/naive; >0 means its stated chances beat always-50/50 */
  skill_vs_naive?: { brier: number | null; log_loss: number | null } | null;
  rolling?: ScorecardRollingPoint[];
  calibration?: ScorecardCalBin[];
}

export type ScorecardStatus = 'pending' | 'warming_up' | 'ok' | (string & {});

export interface ScorecardVersion {
  model_version: string | null;
  rows: number;
  matured: number;
  first: string;
  last: string;
}

export interface Scorecard {
  as_of: string;
  /** echoed ?source (absent on older APIs: live) */
  source?: TrackSource;
  days: number;
  window: number;
  model_version: string | null;
  versions: ScorecardVersion[];
  definitions: Record<string, string>;
  /** the band's nominal coverage (0.8) */
  nominal_band_coverage: number;
  status: ScorecardStatus;
  /** matured calls a horizon needs before it is scored (absent while pending) */
  min_matured?: number;
  /** independent (non-overlapping) windows a horizon also needs; older APIs omit it (10) */
  min_independent?: number;
  /** keyed by horizon; empty while pending */
  horizons: Partial<Record<Horizon, ScorecardHorizon>>;
  /** Family S: distinct days of matured calls needed before a short horizon is rated */
  min_days?: number;
}
