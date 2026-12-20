// /predict — the index: one row per coin, each clicking through to /predict/{coin}.
// One /live call per coin (plus its held-out backtest, once); every row loads and fails
// on its own, so one coin's outage never blanks another's row.

import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Delta, LABEL, PANEL, Px } from './atoms';
import { COINS, COIN_IDS, binanceRest, coinPath, resolveCoin, resolvePredictRoute, type CoinConfig, type CoinId } from './coins';
import { POLL_MS } from './config';
import { COIN_STATUS_LABEL, coinRowStatus, HOLM_NOTE, heldOutHeadline, latestCalls, liveFailureMode, type CoinRowStatus, type IndexCall } from './logic';
import { fetchPredict, HttpError, useCoinsMeta } from './usePredictData';
import { horizonRangeText } from './horizons';
import type { Backtest, LiveSnapshot } from './types';

interface RowData {
  live: LiveSnapshot | null;
  /** the API has no predict routes for this coin yet */
  notFound: boolean;
  failed: boolean;
  backtest: Backtest | null;
  /** Binance spot price while the coin has no /live (coming soon) */
  market: { price: number; change24h: number | null } | null;
}

const EMPTY: RowData = { live: null, notFound: false, failed: false, backtest: null, market: null };
const INDEX_POLL_MS = POLL_MS.feed;
const MARKET_TIMEOUT_MS = 8_000;

function useCoinRow(id: CoinId): RowData {
  const [row, setRow] = useState<RowData>(EMPTY);
  useEffect(() => {
    const ctl = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    let haveBt = false;
    let everLive = false;
    let busy = false;
    let lastRun = 0;
    let marketBusy = false;
    const coin = COINS[id];
    const loadMarket = async (symbol: string) => {
      marketBusy = true;
      const mc = new AbortController();
      const stop = () => mc.abort();
      ctl.signal.addEventListener('abort', stop);
      const timer = setTimeout(stop, MARKET_TIMEOUT_MS);
      try {
        const res = await fetch(binanceRest(symbol).replace('/ticker/price?', '/ticker/24hr?'), { signal: mc.signal });
        if (res.ok) {
          const j = (await res.json()) as { lastPrice?: string; priceChangePercent?: string };
          const price = Number(j.lastPrice);
          const chg = Number(j.priceChangePercent);
          if (!ctl.signal.aborted && Number.isFinite(price) && price > 0) {
            setRow((r) => (!r.live ? { ...r, market: { price, change24h: Number.isFinite(chg) ? chg / 100 : null } } : r));
          }
        }
      } catch {
        /* no market price; the row shows a dash */
      } finally {
        clearTimeout(timer);
        ctl.signal.removeEventListener('abort', stop);
        marketBusy = false;
      }
    };
    const tick = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(t);
      if (document.visibilityState !== 'hidden') {
        lastRun = Date.now();
        try {
          const live = await fetchPredict<LiveSnapshot>(id, '/live', ctl.signal);
          if (!live || !live.price || !Array.isArray(live.predictions)) throw new Error('bad shape');
          everLive = true;
          setRow((r) => ({ ...r, live, notFound: false, failed: false, market: null }));
          if (!haveBt) {
            try {
              const bt = await fetchPredict<Backtest | { status?: string }>(id, '/backtest', ctl.signal);
              if (bt && Array.isArray((bt as Backtest).horizons)) {
                haveBt = true;
                setRow((r) => ({ ...r, backtest: bt as Backtest }));
              }
            } catch {
              /* headline stays empty; retried next round */
            }
          }
        } catch (e) {
          if (ctl.signal.aborted) return;
          // Same rule as the coin page: once /live has answered, keep the last reading (shown as
          // Delayed), even on a later 404. Before that, a 404 means no routes yet.
          const mode = liveFailureMode({ everLive, status: e instanceof HttpError ? e.status : null });
          const notFound = mode === 'soon';
          setRow((r) => (notFound ? { ...EMPTY, notFound: true, market: r.market } : { ...r, failed: true }));
          // No /live reading yet (404, timeout, 5xx): show the public market price where there is one.
          // Detached and time-boxed, so a stalled Binance request never holds up the next /live poll.
          if (!everLive && coin.binance && !marketBusy) void loadMarket(coin.binance);
        }
      }
      busy = false;
      if (ctl.signal.aborted) return;
      t = setTimeout(tick, INDEX_POLL_MS);
    };
    // Back from a hidden tab: catch up now rather than on the next timer.
    const onVis = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRun >= INDEX_POLL_MS) void tick();
    };
    document.addEventListener('visibilitychange', onVis);
    void tick();
    return () => {
      ctl.abort();
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [id]);
  return row;
}

function StatusChip({ s }: { s: CoinRowStatus }) {
  const cls =
    s === 'live' || s === 'backup'
      ? 'bg-ink text-paper border-ink'
      : s === 'soon' || s === 'research' || s === 'placeholder'
        ? 'border-dashed border-ink/50 text-ink'
        : s === 'warming'
          ? 'border-ink/50 text-ink'
          : 'border-ink/25 text-muted';
  return (
    <span className={`inline-flex items-center gap-1.5 small-caps text-[9px] tracking-[0.18em] px-1.5 py-0.5 border whitespace-nowrap ${cls}`}>
      {(s === 'live' || s === 'backup') && <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-paper" />}
      {COIN_STATUS_LABEL[s]}
    </span>
  );
}

function CallCell({ c }: { c: IndexCall }) {
  const label = <span className="block text-[9px] small-caps tracking-[0.14em] text-muted">{c.h}</span>;
  if (c.kind === 'none')
    return (
      <span className="text-center">
        {label}
        <span className="text-muted">—</span>
      </span>
    );
  if (c.kind === 'placeholder')
    return (
      <span className="text-center" title="Placeholder value, not a model call">
        {label}
        <span className="text-muted">stub</span>
      </span>
    );
  return (
    <span className="text-center" title={c.dir === 0 ? '50/50: no lean' : `${c.dir > 0 ? 'Up' : 'Down'}, ${c.pct}% chance`}>
      {label}
      <span className={c.dir > 0 ? 'pd-up' : c.dir < 0 ? 'pd-down' : 'text-muted'}>
        {c.dir === 0 ? '50/50' : (
          <>
            <span aria-hidden>{c.dir > 0 ? '▲' : '▼'}</span>
            <span className="sr-only">{c.dir > 0 ? 'up' : 'down'}</span>
            {c.pct}%
          </>
        )}
      </span>
    </span>
  );
}

const ROW_GRID =
  "grid gap-x-4 gap-y-2 items-center [grid-template-columns:minmax(0,1fr)_auto] [grid-template-areas:'coin_status'_'price_price'_'calls_calls'_'held_held'] lg:[grid-template-columns:minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,2.4fr)_minmax(0,0.95fr)_minmax(0,1.5fr)_16px] lg:[grid-template-areas:'coin_price_calls_status_held_go']";

function CoinRow({ id, coin }: { id: CoinId; coin: CoinConfig }) {
  const row = useCoinRow(id);
  // Re-rendered on every poll, so Date.now() moves a frozen snapshot to Delayed in time.
  const status = coinRowStatus({ ...row, status: coin.status, now: Date.now() });
  const research = status === 'research';
  const price = row.live?.price.last ?? row.market?.price ?? null;
  const chg = row.live ? row.live.price.change_24h : row.market?.change24h ?? null;
  // No model output on coming-soon or research rows; research rows omit the call grid entirely.
  const calls = research ? null : latestCalls(status === 'soon' ? null : row.live);
  const held = research ? 'No model · fails liquidity gate' : status === 'soon' ? 'Coming soon' : heldOutHeadline(row.backtest) ?? (row.live ? '—' : '');
  const fromMarket = !row.live && row.market != null;
  // First /live still in flight: research and pending rows already know their status, but the
  // price slot stays blank rather than claiming there is no price.
  const pending = !row.live && !row.notFound && !row.failed;
  return (
    <li className="border-t border-ink/10 first:border-t-0">
      <Link
        to={coinPath(id)}
        className={`${ROW_GRID} px-3 sm:px-4 py-3 hover:bg-ink/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink focus-visible:-outline-offset-2 group`}
      >
        <span className="[grid-area:coin] min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-display font-bold text-[16px] text-ink">{coin.name}</span>
          {coin.name !== coin.ticker && <span className="font-mono text-[11px] text-muted">{coin.ticker}</span>}
          {coin.lowLiquidity && (
            <span className="small-caps text-[9px] tracking-[0.16em] px-1.5 py-0.5 border border-dashed border-ink/60 text-ink whitespace-nowrap" title={coin.lowLiquidity}>
              Low liquidity
            </span>
          )}
        </span>
        <span className="[grid-area:price] flex items-baseline gap-3 font-mono text-[13px] min-w-0" title={fromMarket ? 'Binance spot price' : undefined}>
          <Px value={price} sig={coin.sig} className="text-ink font-bold" />
          {chg != null ? <span className="text-[11px]"><Delta v={chg} /></span> : <span className="text-[11px] text-muted">{price == null ? (pending ? '' : 'no price') : '24h —'}</span>}
          {fromMarket && <span className="text-[10px] text-muted">Binance</span>}
        </span>
        {calls && (
          <span className="[grid-area:calls] grid grid-cols-5 gap-1 font-mono text-[12px] tabular-nums">
            {calls.map((c) => (
              <CallCell key={c.h} c={c} />
            ))}
          </span>
        )}
        <span className="[grid-area:status] justify-self-end lg:justify-self-start">
          <StatusChip s={status} />
        </span>
        <span className="[grid-area:held] text-[12px] text-muted leading-snug" title={held.includes('*') ? `*${HOLM_NOTE[0].toUpperCase()}${HOLM_NOTE.slice(1)}` : undefined}>{held}</span>
        <span aria-hidden className="[grid-area:go] hidden lg:block text-muted group-hover:text-ink">→</span>
      </Link>
    </li>
  );
}

export default function PredictIndex() {
  const { search, hash } = useLocation();
  // /predict used to be the PEPE page: old deep links (?coin=, ?mock=, #chart) keep working.
  const route = resolvePredictRoute(undefined, search, hash);
  const legacy = route.kind === 'redirect' ? route.to : null;
  // Status, name and liquidity flag from GET /v1/predict/coins when it answers; COINS otherwise.
  const meta = useCoinsMeta();
  // The lede's range is the union of the horizons the coins list (COINS until /coins answers).
  const range = horizonRangeText(COIN_IDS.map((id) => resolveCoin(COINS[id], meta?.[id]).horizons));
  useEffect(() => {
    if (legacy) return;
    const prev = document.title;
    document.title = 'Live crypto predictions · Contextive';
    return () => {
      document.title = prev;
    };
  }, [legacy]);
  if (legacy) return <Navigate to={legacy} replace />;
  return (
    <main className="pb-16">
      <header className="max-w-screen-xl mx-auto px-6 lg:px-12 pt-8 pb-6 lg:pt-12">
        <div className="small-caps text-muted">// Predict · experimental research</div>
        <h1 className="display font-bold text-[34px] sm:text-[48px] leading-[1.02] mt-3 text-ink text-balance">Crypto, predicted live.</h1>
        <p className="mt-3 max-w-2xl text-[15px] text-muted leading-relaxed">
          {range
            ? `Each modelled coin gets its own calls ${range.text}${range.varies ? ', depending on the coin' : ''}, each scored when its time comes.`
            : 'Each modelled coin gets its own calls, each scored when its time comes.'}{' '}
          Pick a coin for its live chart, track record and held-out test.
        </p>
      </header>
      <div className="max-w-screen-xl mx-auto px-3 sm:px-6 lg:px-12">
        <div className="dark bg-paper text-ink border border-ink/20 dossier-shadow-deep">
          <section className={`${PANEL} m-2 sm:m-3`} aria-labelledby="pd-index">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 sm:px-4 py-2.5 border-b border-ink/10">
              <span aria-hidden className="inline-block w-1.5 h-1.5 rotate-45 bg-ink shrink-0" />
              <h2 id="pd-index" className="small-caps text-[10px] tracking-[0.22em] text-ink leading-snug">Coins</h2>
            </div>
            <div aria-hidden className={`${ROW_GRID} hidden lg:grid px-3 sm:px-4 py-2 border-b border-ink/10 ${LABEL}`}>
              <span className="[grid-area:coin]">Coin</span>
              <span className="[grid-area:price]">Price · 24h</span>
              <span className="[grid-area:calls]">Latest call · chance of its direction</span>
              <span className="[grid-area:status]">Model</span>
              <span className="[grid-area:held]">Held-out test</span>
            </div>
            <ul>
              {COIN_IDS.map((id) => (
                <CoinRow key={id} id={id} coin={resolveCoin(COINS[id], meta?.[id])} />
              ))}
            </ul>
          </section>
          <footer className="border-t border-ink/15 px-3 sm:px-4 py-4 grid gap-4 md:grid-cols-2 text-[12px] leading-relaxed text-muted">
            <p>
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Not financial advice</span>
              Experimental research models. Predictions can be wrong, and a past hit rate does not promise a future one.
            </p>
            <p>
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Reading the table</span>
              Each call shows the direction the model leans and its chance for it. "Held-out test" uses the same bar as each coin's page: a horizon counts only if it beats both baselines on data the model never saw, by more than the margin of error where one is published. A * marks a horizon that is {HOLM_NOTE}.
              Coins marked coming soon have no model serving calls yet. Research coins trade too thinly for a model; their pages track price and X attention only.
            </p>
          </footer>
        </div>
      </div>
    </main>
  );
}
