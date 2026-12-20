// Polls the contextive-api predict routes. Falls back to labeled sample fixtures when
// the API is unavailable (never mixes sample rows into a live view: once the API has
// answered, a failed poll keeps the last real reading and marks it stale).

import { useEffect, useMemo, useRef, useState } from 'react';
import { LIVE_HISTORY_DAYS, POLL_MS, PREDICT_API_BASE, PREDICT_API_KEY, REPLAY_DAYS } from './config';
import { COINS, coinApiPath, parseCoinsApi, type CoinId, type CoinsMeta } from './coins';
import { buildFixtures } from './fixtures';
import type { HorizonMetaMap } from './types';
import { acceptHistoryRows, acceptScorecard, liveFailureMode, liveHistoryDays, mergeHistory, normalizeBacktest, snapshotStale } from './logic';
import {
  HORIZONS,
  type Horizon,
  type Backtest,
  type Bar,
  type HistoryRow,
  type LiveSnapshot,
  type NewsItem,
  type Post,
  type PostsResponse,
  type Scorecard,
} from './types';

/** soon: the API has no predict routes for this coin yet (404 on /live): "Model coming soon". */
export type DataMode = 'connecting' | 'live' | 'sample' | 'soon';
export type SampleReason = 'forced' | 'api-unavailable' | null;

/** A non-2xx answer, with its status (404 = no predict routes for this coin yet). */
export class HttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

/** GET one of a coin's predict routes (default PEPE, the original /v1/predict/pepe). */
export async function fetchPredict<T>(coin: CoinId, path: string, signal?: AbortSignal): Promise<T> {
  return getJson<T>(path, signal, coinApiPath(coin));
}

async function getJson<T>(path: string, signal?: AbortSignal, base: string = coinApiPath('pepe')): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  const onAbort = () => ctl.abort();
  if (signal?.aborted) ctl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(`${PREDICT_API_BASE}${base}${path}`, {
      headers: PREDICT_API_KEY ? { 'X-API-Key': PREDICT_API_KEY } : undefined,
      signal: ctl.signal,
    });
    if (!res.ok) throw new HttpError(res.status);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Some APIs wrap lists as {items: [...]} or {data: [...]}; accept both shapes. */
function asList<T>(x: unknown): T[] {
  if (Array.isArray(x)) return x as T[];
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    for (const k of ['items', 'data', 'rows', 'results', 'bars', 'posts', 'news', 'history']) {
      if (Array.isArray(o[k])) return o[k] as T[];
    }
  }
  return [];
}

export interface PredictData {
  mode: DataMode;
  sampleReason: SampleReason;
  live: LiveSnapshot | null;
  liveStale: boolean;
  liveUpdatedAt: number | null;
  bars: Bar[] | null;
  history: Record<string, HistoryRow[]> | null;
  posts: Post[] | null;
  /** "ok", a pause message from the API, or null before the first answer */
  postsStatus: string | null;
  backtestPending: boolean;
  news: NewsItem[] | null;
  backtest: Backtest | null;
  /** live forward-test scorecard; null until it answers (or when the route isn't deployed) */
  scorecard: Scorecard | null;
  failed: { bars: boolean; history: boolean; posts: boolean; news: boolean; backtest: boolean };
  /** per-horizon: the last /history request for that horizon failed */
  historyFailed: Partial<Record<Horizon, boolean>>;
  /** Replayed record (model trained before the period). Fetched only while it is selected. */
  replay: ReplayData;
}

export interface ReplayData {
  scorecard: Scorecard | null;
  /** cached per horizon: each replayed history is ~0.8 MB, so only the selected one is fetched */
  history: Partial<Record<Horizon, HistoryRow[]>>;
  /** history failures are per horizon, like the cache, so one horizon's error never marks another */
  failed: { scorecard: boolean; history: Partial<Record<Horizon, boolean>> };
}

const NO_REPLAY: ReplayData = { scorecard: null, history: {}, failed: { scorecard: false, history: {} } };

function usePoll(enabled: boolean, ms: number, run: (signal: AbortSignal) => Promise<void>, key: string = '') {
  const ref = useRef(run);
  ref.current = run;
  useEffect(() => {
    if (!enabled) return;
    const ctl = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    // One loop per hook: a tab-return poll never starts while another is in flight,
    // and every run clears any pending timer before scheduling the next one.
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        // Skip work while the tab is hidden; catch up on return.
        if (document.visibilityState !== 'hidden') await ref.current(ctl.signal).catch(() => {});
      } finally {
        inFlight = false;
      }
      if (ctl.signal.aborted) return;
      clearTimeout(t);
      t = setTimeout(tick, ms);
    };
    tick();
    const onVis = () => {
      if (document.visibilityState !== 'visible' || inFlight) return;
      clearTimeout(t);
      tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      ctl.abort();
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled, ms, key]);
}

// ── GET /v1/predict/coins ─────────────────────────────────────────────────────
// One list for every coin, fetched once per visit and shared by the index and the coin
// pages. Null until it answers, and whenever it 404s or errors: callers then fall back to
// COINS. A failure is not cached, so the next page mount tries again.
let coinsMeta: CoinsMeta | null = null;
let coinsMetaReq: Promise<CoinsMeta | null> | null = null;
export function loadCoinsMeta(): Promise<CoinsMeta | null> {
  coinsMetaReq ??= getJson<unknown>('', undefined, '/v1/predict/coins')
    .then((j) => {
      coinsMeta = parseCoinsApi(j);
      if (!coinsMeta) coinsMetaReq = null;
      return coinsMeta;
    })
    .catch(() => {
      coinsMetaReq = null;
      return null;
    });
  return coinsMetaReq;
}
export function useCoinsMeta(): CoinsMeta | null {
  const [m, setM] = useState<CoinsMeta | null>(coinsMeta);
  useEffect(() => {
    let on = true;
    void loadCoinsMeta().then((x) => {
      if (on && x) setM(x);
    });
    return () => {
      on = false;
    };
  }, []);
  return m;
}

/** `noModel`: the coin has no model by status (research, or pending): a failed /live then
 *  reads as coming soon / research, never as sample data. */
export function usePredictData(forcedSample: boolean, opts: { xPaused?: boolean; stub?: boolean; fallback?: boolean; gbmError?: boolean; replay?: Horizon | null; coin?: CoinId; noModel?: boolean; horizons?: Horizon[]; horizonMeta?: HorizonMetaMap | null } = {}): PredictData {
  const xPaused = !!opts.xPaused;
  const stub = !!opts.stub;
  const fallback = !!opts.fallback;
  const gbmError = !!opts.gbmError;
  const replayH = opts.replay ?? null;
  const coin = opts.coin ?? 'pepe';
  const coinCfg = COINS[coin];
  // The coin's horizons (from GET /v1/predict/coins once it answers); history is fetched for each.
  const horizons = opts.horizons ?? coinCfg.horizons;
  const hKey = horizons.join(',');
  const fixtureHs = useMemo(() => (hKey ? (hKey.split(',') as Horizon[]) : []), [hKey]);
  // Every request below goes to this coin's routes only. The page is keyed by coin, so a
  // coin switch remounts this hook and no cached row can carry over to another coin.
  const getJson = <T,>(path: string, signal?: AbortSignal) => fetchPredict<T>(coin, path, signal);
  const fixtures = useMemo(() => (forcedSample ? buildFixtures(Date.now(), { xPaused, stub, fallback, gbmError, coin: coinCfg, horizons: fixtureHs }) : null), [forcedSample, xPaused, stub, fallback, gbmError, coinCfg, hKey]);
  const [mode, setMode] = useState<DataMode>(forcedSample ? 'sample' : 'connecting');
  const [sampleReason, setSampleReason] = useState<SampleReason>(forcedSample ? 'forced' : null);
  const [sample, setSample] = useState(fixtures);
  // The coin's horizons can arrive after sample data was built (a ?mock=1 visit, or the API
  // failing before /coins answers): rebuild the sample so every listed horizon has data.
  const sampleHKey = useRef(hKey);
  useEffect(() => {
    if (sampleHKey.current === hKey) return;
    sampleHKey.current = hKey;
    setSample((s) => (s ? fixtures ?? buildFixtures(Date.now(), { xPaused, stub, fallback, gbmError, coin: coinCfg, horizons: fixtureHs }) : s));
  }, [hKey, fixtures]);
  const [live, setLive] = useState<LiveSnapshot | null>(null);
  const [liveStale, setLiveStale] = useState(false);
  const [liveUpdatedAt, setLiveUpdatedAt] = useState<number | null>(null);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [history, setHistory] = useState<Record<string, HistoryRow[]> | null>(null);
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [postsStatus, setPostsStatus] = useState<string | null>(null);
  const [backtestPending, setBacktestPending] = useState(false);
  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [backtest, setBacktest] = useState<Backtest | null>(null);
  const [scorecard, setScorecard] = useState<Scorecard | null>(null);
  const [failed, setFailed] = useState({ bars: false, history: false, posts: false, news: false, backtest: false });
  const [historyFailed, setHistoryFailed] = useState<Partial<Record<Horizon, boolean>>>({});
  const [replaySc, setReplaySc] = useState<Scorecard | null>(null);
  const [replayHist, setReplayHist] = useState<Partial<Record<Horizon, HistoryRow[]>>>({});
  const [replayFailed, setReplayFailed] = useState<ReplayData['failed']>({ scorecard: false, history: {} });
  const everLive = useRef(false);
  const noModel = useRef(!!opts.noModel);
  noModel.current = !!opts.noModel;
  const metaRef = useRef<HorizonMetaMap | null>(opts.horizonMeta ?? null);
  metaRef.current = opts.horizonMeta ?? null;
  // Re-poll history when horizon_meta changes how many days a horizon may ask for.
  const daysKey = horizons.map((h) => liveHistoryDays(h, LIVE_HISTORY_DAYS, opts.horizonMeta)).join(',');
  // Set once a /live 404 has put this coin in "coming soon"; cleared by any successful /live.
  const soonRef = useRef(false);
  const fail = (k: keyof typeof failed, v: boolean) => setFailed((f) => (f[k] === v ? f : { ...f, [k]: v }));

  // /live drives the mode. Keep trying even in fallback so the page goes live on its own.
  usePoll(!forcedSample, POLL_MS.live, async (signal) => {
    try {
      const snap = await getJson<LiveSnapshot>('/live', signal);
      if (!snap || !snap.price || !Array.isArray(snap.predictions)) throw new Error('bad shape');
      everLive.current = true;
      soonRef.current = false;
      setLive(snap);
      // A 200 is not proof of fresh data: a snapshot whose as_of is old reads Delayed.
      setLiveStale(snapshotStale(snap.as_of, Date.now()));
      setLiveUpdatedAt(Date.now());
      setMode('live');
      setSampleReason(null);
    } catch (e) {
      if (signal.aborted) return;
      const next = liveFailureMode({ everLive: everLive.current, soon: soonRef.current || noModel.current, status: e instanceof HttpError ? e.status : null });
      if (next === 'stale') setLiveStale(true);
      else if (next === 'soon') {
        // No predict routes for this coin yet: say so, never fill the page with sample data.
        soonRef.current = true;
        setMode('soon');
        setSampleReason(null);
      } else {
        setSample((s) => s ?? buildFixtures(Date.now(), { xPaused, stub, fallback, gbmError, coin: coinCfg, horizons: fixtureHs }));
        setMode('sample');
        setSampleReason('api-unavailable');
      }
    }
  });

  const isLive = mode === 'live';
  usePoll(isLive, POLL_MS.feed, async (signal) => {
    try {
      const res = await getJson<PostsResponse | Post[]>('/posts?limit=20', signal);
      setPosts(asList<Post>(res));
      setPostsStatus(!Array.isArray(res) && typeof res?.feed_status === 'string' ? res.feed_status : 'ok');
      fail('posts', false);
    } catch {
      if (!signal.aborted) fail('posts', true);
    }
  });
  usePoll(isLive, POLL_MS.feed, async (signal) => {
    try {
      setNews(asList<NewsItem>(await getJson('/news?limit=20', signal)));
      fail('news', false);
    } catch {
      if (!signal.aborted) fail('news', true);
    }
  });
  usePoll(isLive, POLL_MS.slow, async (signal) => {
    try {
      setBars(asList<Bar>(await getJson('/bars?interval=30m&hours=72', signal)));
      fail('bars', false);
    } catch {
      if (!signal.aborted) fail('bars', true);
    }
  });
  usePoll(isLive, POLL_MS.slow, async (signal) => {
    const hs = hKey ? (hKey.split(',') as Horizon[]) : [];
    // Probability-only (Family S) history is capped at 2 days by the API (422 above it).
    const res = await Promise.allSettled(hs.map((h) => getJson(`/history?source=live&horizon=${h}&days=${liveHistoryDays(h, LIVE_HISTORY_DAYS, metaRef.current)}`, signal)));
    if (signal.aborted) return;
    const fresh: Partial<Record<string, HistoryRow[]>> = {};
    const bad: Partial<Record<Horizon, boolean>> = {};
    res.forEach((r, i) => {
      // A response that carries replayed rows is never shown as live.
      const rows = r.status === 'fulfilled' ? acceptHistoryRows(asList<HistoryRow>(r.value), 'live') : null;
      if (rows) fresh[hs[i]] = rows;
      else bad[hs[i]] = true;
    });
    // Keep the last good rows for horizons that failed this round.
    setHistory((prev) => mergeHistory(prev, fresh));
    setHistoryFailed(bad);
    fail('history', res.length > 0 && res.every((r) => r.status === 'rejected'));
  }, `${hKey}|${daysKey}`);
  usePoll(isLive, POLL_MS.slow, async (signal) => {
    try {
      const bt = await getJson<Backtest | { status?: string }>('/backtest', signal);
      if (bt && (bt as { status?: string }).status === 'pending') {
        setBacktest(null);
        setBacktestPending(true);
        fail('backtest', false);
        return;
      }
      // families.short (the minutes test) is folded into the usual windows / rows / extras.
      const b = normalizeBacktest(bt);
      if (!b) throw new Error('bad shape');
      setBacktest(b);
      setBacktestPending(false);
      fail('backtest', false);
    } catch {
      if (!signal.aborted) fail('backtest', true);
    }
  });

  // Live scorecard. Optional: until it answers (or while the route isn't deployed) it stays
  // null and the track record is computed from /history; a failed poll keeps the last one.
  usePoll(isLive, POLL_MS.slow, async (signal) => {
    try {
      const sc = acceptScorecard(await getJson<unknown>('/scorecard?source=live&days=30&window=48', signal), 'live');
      if (!sc) throw new Error('bad shape');
      setScorecard(sc);
    } catch {
      // keep the last good scorecard
    }
  });

  // Replayed record: polled only while the visitor has it selected.
  const replayOn = isLive && replayH !== null;
  usePoll(replayOn, POLL_MS.slow, async (signal) => {
    try {
      const sc = acceptScorecard(await getJson<unknown>(`/scorecard?source=replay&days=${REPLAY_DAYS}&window=48`, signal), 'replay');
      if (!sc) throw new Error('bad shape');
      setReplaySc(sc);
      setReplayFailed((f) => (f.scorecard ? { ...f, scorecard: false } : f));
    } catch {
      if (!signal.aborted) setReplayFailed((f) => (f.scorecard ? f : { ...f, scorecard: true }));
    }
  });
  // Keyed on the horizon so switching horizons fetches straight away.
  usePoll(
    replayOn,
    POLL_MS.slow,
    async (signal) => {
      if (!replayH) return;
      try {
        const rows = acceptHistoryRows(asList<HistoryRow>(await getJson(`/history?source=replay&horizon=${replayH}&days=${REPLAY_DAYS}`, signal)), 'replay');
        if (!rows) throw new Error('not replayed rows');
        setReplayHist((prev) => ({ ...prev, [replayH]: rows }));
        setReplayFailed((f) => (f.history[replayH] ? { ...f, history: { ...f.history, [replayH]: false } } : f));
      } catch {
        if (!signal.aborted) setReplayFailed((f) => (f.history[replayH] ? f : { ...f, history: { ...f.history, [replayH]: true } }));
      }
    },
    replayH ?? '',
  );

  const wantReplay = replayH !== null;
  const sampleRp = useMemo(() => (wantReplay && sample ? sampleReplay(sample) : NO_REPLAY), [wantReplay, sample]);
  const replay = useMemo<ReplayData>(
    () => (wantReplay ? { scorecard: replaySc, history: replayHist, failed: replayFailed } : NO_REPLAY),
    [wantReplay, replaySc, replayHist, replayFailed],
  );

  if (mode === 'sample' && sample) {
    return {
      mode,
      sampleReason,
      live: sample.live,
      liveStale: false,
      liveUpdatedAt: Date.parse(sample.live.as_of ?? ''),
      bars: sample.bars,
      history: sample.history,
      posts: sample.posts.items,
      postsStatus: sample.posts.feed_status,
      backtestPending: false,
      news: sample.news,
      backtest: sample.backtest,
      scorecard: sample.scorecard,
      failed: { bars: false, history: false, posts: false, news: false, backtest: false },
      historyFailed: {},
      // Sample replay is the same SAMPLE data relabelled; the page keeps the SAMPLE tag on it.
      replay: sampleRp,
    };
  }
  return { mode, sampleReason, live, liveStale, liveUpdatedAt, bars, history, posts, postsStatus, backtestPending, news, backtest, scorecard, failed, historyFailed, replay };
}

function sampleReplay(sample: NonNullable<ReturnType<typeof buildFixtures>>): ReplayData {
  const history: Partial<Record<Horizon, HistoryRow[]>> = {};
  for (const h of Object.keys(sample.history ?? {}) as Horizon[]) {
    const rows = sample.history?.[h];
    if (rows) history[h] = rows.map((r) => ({ ...r, source: 'replay' as const }));
  }
  return {
    scorecard: sample.scorecard ? { ...sample.scorecard, source: 'replay' } : null,
    history,
    failed: { scorecard: false, history: {} },
  };
}
