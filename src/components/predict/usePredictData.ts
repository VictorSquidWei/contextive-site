// Polls the contextive-api predict routes. Falls back to labeled sample fixtures when
// the API is unavailable (never mixes sample rows into a live view: once the API has
// answered, a failed poll keeps the last real reading and marks it stale).

import { useEffect, useMemo, useRef, useState } from 'react';
import { POLL_MS, PREDICT_API_BASE, PREDICT_API_KEY, PREDICT_PATH } from './config';
import { buildFixtures } from './fixtures';
import { mergeHistory } from './logic';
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

export type DataMode = 'connecting' | 'live' | 'sample';
export type SampleReason = 'forced' | 'api-unavailable' | null;

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  const onAbort = () => ctl.abort();
  if (signal?.aborted) ctl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(`${PREDICT_API_BASE}${PREDICT_PATH}${path}`, {
      headers: PREDICT_API_KEY ? { 'X-API-Key': PREDICT_API_KEY } : undefined,
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
}

function usePoll(enabled: boolean, ms: number, run: (signal: AbortSignal) => Promise<void>) {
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
  }, [enabled, ms]);
}

export function usePredictData(forcedSample: boolean, opts: { xPaused?: boolean; stub?: boolean; fallback?: boolean; gbmError?: boolean } = {}): PredictData {
  const xPaused = !!opts.xPaused;
  const stub = !!opts.stub;
  const fallback = !!opts.fallback;
  const gbmError = !!opts.gbmError;
  const fixtures = useMemo(() => (forcedSample ? buildFixtures(Date.now(), { xPaused, stub, fallback, gbmError }) : null), [forcedSample, xPaused, stub, fallback, gbmError]);
  const [mode, setMode] = useState<DataMode>(forcedSample ? 'sample' : 'connecting');
  const [sampleReason, setSampleReason] = useState<SampleReason>(forcedSample ? 'forced' : null);
  const [sample, setSample] = useState(fixtures);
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
  const everLive = useRef(false);
  const fail = (k: keyof typeof failed, v: boolean) => setFailed((f) => (f[k] === v ? f : { ...f, [k]: v }));

  // /live drives the mode. Keep trying even in fallback so the page goes live on its own.
  usePoll(!forcedSample, POLL_MS.live, async (signal) => {
    try {
      const snap = await getJson<LiveSnapshot>('/live', signal);
      if (!snap || !snap.price || !Array.isArray(snap.predictions)) throw new Error('bad shape');
      everLive.current = true;
      setLive(snap);
      setLiveStale(false);
      setLiveUpdatedAt(Date.now());
      setMode('live');
      setSampleReason(null);
    } catch {
      if (signal.aborted) return;
      if (everLive.current) setLiveStale(true);
      else {
        setSample((s) => s ?? buildFixtures(Date.now(), { xPaused, stub, fallback, gbmError }));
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
    const res = await Promise.allSettled(HORIZONS.map((h) => getJson(`/history?horizon=${h}&days=7`, signal)));
    if (signal.aborted) return;
    const fresh: Partial<Record<string, HistoryRow[]>> = {};
    const bad: Partial<Record<Horizon, boolean>> = {};
    res.forEach((r, i) => {
      if (r.status === 'fulfilled') fresh[HORIZONS[i]] = asList<HistoryRow>(r.value);
      else bad[HORIZONS[i]] = true;
    });
    // Keep the last good rows for horizons that failed this round.
    setHistory((prev) => mergeHistory(prev, fresh));
    setHistoryFailed(bad);
    fail('history', res.every((r) => r.status === 'rejected'));
  });
  usePoll(isLive, POLL_MS.slow, async (signal) => {
    try {
      const bt = await getJson<Backtest | { status?: string }>('/backtest', signal);
      if (bt && (bt as { status?: string }).status === 'pending') {
        setBacktest(null);
        setBacktestPending(true);
        fail('backtest', false);
        return;
      }
      const b = bt as Backtest;
      if (!b || !Array.isArray(b.horizons)) throw new Error('bad shape');
      setBacktest({ ...b, windows: Array.isArray(b.windows) ? b.windows : [] });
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
      const sc = await getJson<Scorecard>('/scorecard?days=30&window=48', signal);
      if (!sc || typeof sc !== 'object' || !sc.status || !sc.horizons || typeof sc.horizons !== 'object' || Array.isArray(sc.horizons)) throw new Error('bad shape');
      setScorecard(sc);
    } catch {
      // keep the last good scorecard
    }
  });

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
    };
  }
  return { mode, sampleReason, live, liveStale, liveUpdatedAt, bars, history, posts, postsStatus, backtestPending, news, backtest, scorecard, failed, historyFailed };
}
