// Live ticks from Binance's public market-data websocket for the coin's pair (PEPE/USDT by
// default), with REST polling as the fallback. A coin with no Binance market gets no ticks:
// the page shows the prediction API's polled /live price instead. In sample mode no network is used: a small seeded walk stands in.

import { useEffect, useRef, useState } from 'react';
import { POLL_MS } from './config';
import { binanceRest, binanceWs } from './coins';
import { acceptSeed } from './logic';

/** websocket: trade stream · rest-seed: one REST read while the stream connects ·
 *  rest: REST polling fallback while the stream is down · sample: simulated · none: no price yet */
export type PriceSource = 'websocket' | 'rest-seed' | 'rest' | 'sample' | 'none';

export interface LiveTick {
  price: number | null;
  /** ms epoch of the last tick */
  at: number | null;
  /** +1 up, -1 down, 0 unchanged, relative to the previous tick */
  dir: -1 | 0 | 1;
  /** increments on every price change; key for the flash animation */
  seq: number;
  source: PriceSource;
}

const THROTTLE_MS = 400; // the trade stream can fire many times a second

const EMPTY: LiveTick = { price: null, at: null, dir: 0, seq: 0, source: 'none' };

/** `symbol`: the Binance spot symbol (default PEPEUSDT), or null for no Binance market. */
export function useLivePrice(mode: 'live' | 'sample' | 'off', samplePrice: number | null, symbol: string | null = 'PEPEUSDT'): LiveTick {
  const WS_URL = binanceWs(symbol ?? 'PEPEUSDT');
  const REST_URL = binanceRest(symbol ?? 'PEPEUSDT');
  if (!symbol && mode === 'live') mode = 'off';
  // The tick is tagged with the mode that produced it, so a simulated price can never be
  // shown under a live page (not even for the render before the reset effect runs).
  const [state, setState] = useState<{ mode: typeof mode; tick: LiveTick }>({ mode, tick: EMPTY });
  const lastRef = useRef<number | null>(null);
  const sampleSeed = useRef(samplePrice);
  sampleSeed.current = samplePrice;

  useEffect(() => {
    // Every mode change starts from nothing: no carried-over price, direction or history.
    lastRef.current = null;
    setState({ mode, tick: EMPTY });
    if (mode === 'off') return;
    let cancelled = false;
    const setTick = (f: (t: LiveTick) => LiveTick) => setState((st) => (st.mode === mode ? { mode, tick: f(st.tick) } : st));
    let pending: { p: number; src: PriceSource } | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    let pushed = false; // any price (stream, fallback poll or seed) has been accepted
    const push = (p: number, src: PriceSource) => {
      if (!Number.isFinite(p) || p <= 0) return;
      pushed = true;
      pending = { p, src };
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (cancelled || !pending) return;
        const { p: np, src: s } = pending;
        pending = null;
        const prev = lastRef.current;
        lastRef.current = np;
        setTick((t) => ({
          price: np,
          at: Date.now(),
          dir: prev == null || np === prev ? t.dir : np > prev ? 1 : -1,
          seq: prev == null || np !== prev ? t.seq + 1 : t.seq,
          source: s,
        }));
      }, THROTTLE_MS);
    };

    if (mode === 'sample') {
      let p = sampleSeed.current ?? 0.0000035;
      let s = 7;
      const step = () => {
        s = (s * 9301 + 49297) % 233280;
        const u = s / 233280 - 0.5;
        p = p * (1 + u * 0.0016);
        push(p, 'sample');
      };
      step();
      const id = setInterval(step, 1600);
      return () => {
        cancelled = true;
        clearInterval(id);
        if (flushTimer) clearTimeout(flushTimer);
      };
    }

    // live: websocket first, REST fallback while the socket is down.
    let ws: WebSocket | null = null;
    let restId: ReturnType<typeof setInterval> | null = null;
    let retryId: ReturnType<typeof setTimeout> | null = null;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let restStarted = false;
    const seedCtl = new AbortController();

    // Seed the price at once from REST so the header doesn't wait for the first stream
    // trade (often several seconds). Accepted only if no other price has landed and the
    // fallback poll hasn't started; aborted when the fallback starts or on cleanup.
    (async () => {
      try {
        const r = await fetch(REST_URL, { signal: seedCtl.signal });
        if (!r.ok) return;
        const j = (await r.json()) as { price?: string };
        if (j.price && acceptSeed({ cancelled: cancelled || seedCtl.signal.aborted, pricedAlready: pushed, fallbackStarted: restStarted })) {
          push(Number(j.price), 'rest-seed');
        }
      } catch {
        /* aborted, or the stream / REST fallback will cover it */
      }
    })();

    const startRest = () => {
      if (restId || cancelled) return;
      restStarted = true;
      seedCtl.abort(); // the fallback poll owns REST from here
      const poll = async () => {
        try {
          const r = await fetch(REST_URL);
          if (!r.ok) return;
          const j = (await r.json()) as { price?: string };
          if (j.price) push(Number(j.price), 'rest');
        } catch {
          /* keep the last price */
        }
      };
      poll();
      restId = setInterval(poll, POLL_MS.restPrice);
    };
    const stopRest = () => {
      if (restId) clearInterval(restId);
      restId = null;
    };
    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      // No trade for 20s: the socket may be silently stuck; let REST cover it.
      watchdog = setTimeout(() => startRest(), 20_000);
    };
    const connect = () => {
      if (cancelled) return;
      try {
        ws = new WebSocket(WS_URL);
      } catch {
        startRest();
        return;
      }
      armWatchdog();
      ws.onopen = () => {
        attempts = 0;
      };
      ws.onmessage = (ev) => {
        try {
          const m = JSON.parse(ev.data as string) as { p?: string; c?: string };
          const v = Number(m.p ?? m.c);
          if (Number.isFinite(v)) {
            stopRest();
            armWatchdog();
            push(v, 'websocket');
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = () => {
        if (cancelled) return;
        startRest();
        attempts += 1;
        retryId = setTimeout(connect, Math.min(60_000, 2000 * 2 ** attempts));
      };
      ws.onerror = () => ws?.close();
    };
    connect();

    return () => {
      cancelled = true;
      seedCtl.abort();
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      stopRest();
      if (retryId) clearTimeout(retryId);
      if (watchdog) clearTimeout(watchdog);
      if (flushTimer) clearTimeout(flushTimer);
    };
  }, [mode, WS_URL, REST_URL]);

  return state.mode === mode ? state.tick : EMPTY;
}

export function usePrefersReducedMotion(): boolean {
  const q = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return !!reduced;
}

/** Re-renders every `ms` (for countdowns and "x ago" labels). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
