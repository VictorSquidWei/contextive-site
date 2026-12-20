// /predict — live PEPE price predictions in a broadcast / trading-terminal frame.
//
// Honesty rules (CLAUDE.md "measure, don't estimate"):
//   * every number on screen comes from the predict API, Binance's public feed, or is
//     derived from those rows (e.g. a hit rate over the returned history);
//   * when the API is unavailable or ?mock=1 is set, seeded fixtures stand in and the
//     page says "Sample data" in the status bar, a banner, and on each panel;
//   * posts show a paraphrase and a "view on X" link only; never a username.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Delta, LABEL, PANEL, PanelHead, Px, SampleTag } from './atoms';
import { COINS, COIN_IDS, coinPath, coinTreatment, resolveCoin, resolvePredictRoute, viewStatus, type CoinConfig, type CoinId } from './coins';
import { LIVE_HISTORY_DAYS, SHORT_HISTORY_DAYS, mockFallback, mockForced, mockGbmError, mockStub, mockXPaused, REPLAY_DAYS } from './config';
import { useCoinsMeta, usePredictData, type PredictData, type ReplayData } from './usePredictData';
import { useLivePrice, useNow, usePrefersReducedMotion, type LiveTick } from './useLivePrice';
import { MainChart, TrackRecordChart } from './charts';
import { featureSentence, edgeText, extrasFor, leanUnproven, liveHistoryDays, windowsForHorizons, heldOutRead, calledDir, rollingScale, type TrackStats, topBaseline, beatsText, calibrationVerdict, inBandOf, MIN_CAL_N, trackStats, type CalBin, bestHorizon, callLean, callSummary, chanceOf, chartTitle, badgeNote, forecastHeadline, stripScale, stripY, CHART_HASH, CHART_RANGES, effectiveModelStatus, drawnHorizons, emptyTrackText, forecastSuffix, PLACEHOLDER_TITLE, isChartHash, isFallbackCall, isPlaceholderCall, MIN_N_EFF, modelChip, priceSourceLabel, type ChartRange, type Readout, qualityVerdict, typicalMissText, brierText, type QualityKind, qualityCallNote, holmNote, xTracked, defaultTrackSource, recordSpan, REPLAY_LABEL, warmingCell, warmingLead, warmingRule, shortSkillText, shortWarmingLead, shortWarmingCell, shortWarmingRule, isDeadRow, fmtSkill } from './logic';
import { badgeKindOf, type BadgeKind, badgedHorizons, isProbabilityOnly, isServedBaseRate, metaOf, caveatFor, daysFootnote, defaultHorizon, groupHorizons, groupOf, horizonGroup, horizonHours, horizonLabel, horizonSpanText, isBaseRateModel, type HorizonGroup, type HorizonGroupView } from './horizons';
import { fmtAgo, fmtClock, fmtCountdown, fmtDay, fmtLeft, fmtNum, fmtPct, fmtPriceRange, fmtRate, fmtSpan, priceParts } from './format';
import {
  HORIZONS,
  type Backtest,
  type BacktestHorizon,
  type Horizon,
  type HistoryRow,
  type LiveSnapshot,
  type NewsItem,
  type Post,
  type Prediction,
  type Scorecard,
  type TrackSource,
} from './types';

// ── Small parts ───────────────────────────────────────────────────────────────
/** The coin this page is for. Everything coin-specific reads it; the page is keyed by coin. */
const CoinCtx = createContext<CoinConfig>(COINS.pepe);
const useCoin = () => useContext(CoinCtx);

/** The coin's horizon groups (Minutes · Hours · Days, from GET /coins) and the active one.
 *  Without a provider: the five hour horizons in one group, as before groups existed. */
interface HorizonNav {
  groups: HorizonGroupView[];
  /** the group of the selected horizon */
  group: HorizonGroupView;
  selectGroup: (g: HorizonGroup) => void;
}
const ONE_GROUP: HorizonGroupView = { group: 'hours', label: 'Hours', horizons: HORIZONS };
const HorizonNavCtx = createContext<HorizonNav>({ groups: [ONE_GROUP], group: ONE_GROUP, selectGroup: () => {} });
const useHorizonNav = () => useContext(HorizonNavCtx);
/** Whether the live call at a horizon is the climatology base rate (for chart readouts). */
const BaseRateCtx = createContext<(h: Horizon) => boolean>(() => false);
/** Full labels ("2 days") only where a coin has more than one group; single-group pages keep keys. */
const useFullLabels = () => useHorizonNav().groups.length > 1;

/** Minutes · Hours · Days. Renders nothing for a coin with one group, so those pages are unchanged. */
function GroupTabs({ className = '' }: { className?: string }) {
  const nav = useHorizonNav();
  if (nav.groups.length < 2) return null;
  const span = (g: HorizonGroupView) => (g.horizons.length > 1 ? `${g.horizons[0]}–${g.horizons[g.horizons.length - 1]}` : g.horizons[0]);
  return (
    <div role="group" aria-label="Horizon range" className={`inline-flex border border-ink/25 ${className}`}>
      {nav.groups.map((g, i) => {
        const on = g.group === nav.group.group;
        return (
          <button
            key={g.group}
            type="button"
            aria-pressed={on}
            onClick={() => nav.selectGroup(g.group)}
            title={`${g.label}: ${g.horizons.map(horizonLabel).join(', ')}`}
            className={`inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[30px] px-2 sm:px-2.5 transition-colors ${i ? 'border-l border-ink/25' : ''} ${
              on ? 'bg-ink/[0.12] text-ink shadow-[inset_0_-2px_0_rgb(var(--color-ink))]' : 'text-muted hover:text-ink'
            }`}
          >
            <span className="small-caps text-[10px] tracking-[0.16em] leading-none">{g.label}</span>
            {/* Dimmed only on the active tab: on an inactive one the muted colour is already the floor for 10px text (4.5:1). */}
            <span className={`hidden sm:inline font-mono text-[10px] leading-none tabular-nums ${on ? 'opacity-70' : ''}`}>{span(g)}</span>
          </button>
        );
      })}
    </div>
  );
}

function Pending({ children = 'Pending' }: { children?: ReactNode }) {
  return <div className="small-caps text-[10px] tracking-[0.2em] text-muted border border-dashed border-ink/25 px-3 py-6 text-center">{children}</div>;
}

/** True once the element has scrolled up out of view (above the sticky top bars). */
function useOutOfView(ref: RefObject<HTMLElement>) {
  const [out, setOut] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setOut(!e.isIntersecting && e.boundingClientRect.top < 0), { rootMargin: '-120px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return out;
}

/** Height of the site's sticky nav, so the terminal's status bar can stick right below it. */
function useNavHeight() {
  const [h, setH] = useState(0);
  useEffect(() => {
    const nav = document.querySelector('nav');
    if (!nav) return;
    const read = () => setH(nav.getBoundingClientRect().height);
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    ro?.observe(nav);
    return () => ro?.disconnect();
  }, []);
  return h;
}

// ── Status bar ────────────────────────────────────────────────────────────────
/** Sticks under the site nav. Once the price panel scrolls away it carries a compact
 *  price + selected call, so the number you came for is always on screen. */
/** `noModel`: the coin shows no model output (coming soon, or research only). */
function StatusBar({ d, tick, now, compact, sel, stub, noModel }: { d: PredictData; tick: LiveTick; now: number; compact: boolean; sel: Prediction | undefined; stub: boolean; noModel: 'soon' | 'research' | null }) {
  const soon = noModel != null;
  const navH = useNavHeight();
  const bar = useRef<HTMLDivElement>(null);
  // Keyboard focus and in-page jumps land below the nav + this bar, not under them.
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.style.scrollPaddingTop;
    root.style.scrollPaddingTop = `${navH + (bar.current?.offsetHeight ?? 40) + 8}px`;
    return () => {
      root.style.scrollPaddingTop = prev;
    };
  }, [navH, compact]);
  const coin = useCoin();
  const price = tick.price ?? d.live?.price.last ?? null;
  // The live model's id is always shown once there is a call, so on phones the chip takes the pair's room.
  const hasChip = !soon && (modelChip(effectiveModelStatus(d.live?.model_status, d.live?.predictions, d.live?.fallback_reason)) != null || servingModel(sel, d.live) != null);
  const selBackup = backupTitleFor(sel, d.live);
  let badge: ReactNode;
  if (d.mode === 'sample') {
    badge = (
      <span className="inline-flex items-center gap-2 px-2 py-1 border border-dashed border-ink/50 text-ink">
        <span aria-hidden className="w-1.5 h-1.5 border border-ink" />
        Sample data
      </span>
    );
  } else if (soon) {
    badge = <span className="inline-flex items-center gap-2 px-2 py-1 border border-dashed border-ink/50 text-ink">{noModel === 'research' ? 'Research only' : 'Model coming soon'}</span>;
  } else if (d.mode === 'connecting') {
    badge = <span className="inline-flex items-center gap-2 px-2 py-1 border border-ink/30 text-muted">Connecting</span>;
  } else if (d.liveStale) {
    badge = <span className="inline-flex items-center gap-2 px-2 py-1 border border-ink/40 text-muted">Delayed</span>;
  } else {
    badge = (
      <span className="inline-flex items-center gap-2 px-2 py-1 bg-ink text-paper">
        <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-paper pd-blink" />
        Live
      </span>
    );
  }
  const src = priceSourceLabel(tick.source, d.mode === 'soon' ? 'live' : d.mode, coin.binance != null);
  return (
    // Phones: always one fixed-height line, so going compact swaps content without
    // changing the bar's height (no scroll jump).
    <div
      ref={bar}
      style={{ top: navH }}
      className={`sticky z-30 bg-paper/95 backdrop-blur-sm flex items-center gap-x-5 gap-y-2 px-3 sm:px-4 py-2 min-h-[41px] border-b border-ink/15 small-caps text-[9px] tracking-[0.2em] text-muted flex-nowrap overflow-hidden ${compact ? '' : 'sm:flex-wrap'}`}
    >
      <span className="font-bold text-ink text-[10px] shrink-0" role="status">{badge}</span>
      {/* Phones: the page heading already names the pair; give the room to the price / model chip. */}
      <span className={`font-display font-bold text-[12px] tracking-[0.14em] text-ink normal-case shrink-0 ${compact || hasChip ? 'hidden sm:inline' : ''}`}>{coin.pair}</span>
      {compact && (
        <span className="flex items-baseline gap-3 normal-case tracking-normal font-mono text-[13px] text-ink shrink-0 pd-in" aria-hidden>
          <Px value={price} className="font-bold" />
          <span className="hidden sm:inline text-[11px]"><Delta v={d.live?.price.change_1h} /></span>
          {sel && (
            <span className={`hidden md:inline text-[11px] ${stub ? 'text-muted' : ''}`}>
              {sel.horizon} → <SelCall p={sel} /> {stub ? '· placeholder' : `${isBaseRateModel(sel.model) ? '· base rate ' : selBackup ? '· backup ' : ''}· P(up) ${fmtRate(sel.p_up, 0)}`}
            </span>
          )}
        </span>
      )}
      <span className={compact ? 'hidden lg:inline' : 'hidden sm:inline'}>{src}</span>
      {!soon && <span className={compact ? "hidden sm:inline" : ""}><ModelChip live={d.live} sel={sel} /></span>}
      {!soon && d.liveUpdatedAt != null && <span className={`tabular-nums ${compact ? 'hidden xl:inline' : 'hidden sm:inline'}`}>Model {fmtAgo(new Date(d.liveUpdatedAt).toISOString(), now)}</span>}
      <span className="ml-auto tabular-nums hidden sm:inline">
        {new Date(now).toLocaleTimeString('en-US', { hour12: false, timeZoneName: 'short' })}
      </span>
    </div>
  );
}

/** The id of the model that made the selected call ("pepe-gbm@1.0.0", "sol-gbm-short@1.0.0"),
 *  else the snapshot's first call's. Horizons can be served by different models (minutes,
 *  hours, base rate), so the selected call's own id is the one that is true for what is shown. */
function servingModel(sel: Prediction | undefined, live: LiveSnapshot | null | undefined): string | null {
  const id = sel?.model ?? live?.predictions?.find((p) => p.model)?.model;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function ModelChip({ live, sel }: { live: LiveSnapshot | null | undefined; sel?: Prediction }) {
  // Reason/version: the snapshot's own, else the first backup call's.
  const fb = live?.predictions.find((p) => isFallbackCall(p, live));
  // Snapshot-level fallback: the snapshot's reason/version describe the backup. Row-level
  // fallback under a live snapshot: only the backup row's provenance does.
  const snapFb = live?.model_status === 'fallback';
  const c = modelChip(
    effectiveModelStatus(live?.model_status, live?.predictions, live?.fallback_reason),
    snapFb ? live?.fallback_reason ?? fb?.fallback_reason : fb?.fallback_reason,
    snapFb ? live?.model_version ?? fb?.model_version : fb?.model_version
  );
  if (!c) {
    // Primary model serving: name it, so the page always says which model made the call.
    const id = servingModel(sel, live);
    if (!id) return null;
    return (
      <span className="px-1.5 py-0.5 border border-ink/30 whitespace-nowrap normal-case tracking-[0.04em] font-mono" title={`Model that made the ${sel?.horizon ?? 'latest'} call`} data-model-id={id}>
        {id}
      </span>
    );
  }
  const cls = c.kind === 'stub' ? 'border-dashed border-ink/60 text-ink' : c.kind === 'fallback' ? 'border-dotted border-ink/60 text-ink' : 'border-ink/30';
  return (
    <span className={`px-1.5 py-0.5 border whitespace-nowrap ${cls}`} title={c.title}>
      <span className="sm:hidden">{c.short}</span>
      <span className="hidden sm:inline">{c.text}</span>
    </span>
  );
}

/** Tooltip for a call served by the backup model, or null if the main model made it. */
function backupTitleFor(p: Prediction | null | undefined, live: LiveSnapshot | null | undefined): string | null {
  if (!p || live?.model_status === 'stub' || !isFallbackCall(p, live)) return null;
  // The snapshot's reason/version describe the backup only when the snapshot itself fell back.
  const snapFb = live?.model_status === 'fallback';
  return modelChip('fallback', p.fallback_reason ?? (snapFb ? live?.fallback_reason : null), p.model_version ?? (snapFb ? live?.model_version : null))?.title ?? null;
}

/** A call served by the price-only backup model (the main model failed for that slot). */
function BackupTag({ title }: { title: string }) {
  return (
    <span className="small-caps text-[9px] tracking-[0.16em] px-1.5 py-0.5 border border-dotted border-ink/60 text-ink whitespace-nowrap" title={title}>
      Backup
    </span>
  );
}

// ── Ticker tape ───────────────────────────────────────────────────────────────
type FeedItem = { kind: 'x' | 'news'; at: string; text: string; meta: string; url: string | null; tone: number | null };

function toFeed(posts: Post[] | null, news: NewsItem[] | null): FeedItem[] {
  const a: FeedItem[] = (posts ?? []).map((p) => ({
    kind: 'x',
    at: p.created_at,
    text: p.paraphrase,
    meta: [p.speaker_role, p.topic].filter(Boolean).join(' · '),
    url: p.url,
    tone: p.sentiment === 'bullish' ? 1 : p.sentiment === 'bearish' ? -1 : p.sentiment === 'neutral' ? 0 : null,
  }));
  const b: FeedItem[] = (news ?? []).map((n) => ({
    kind: 'news',
    at: n.seendate,
    text: n.title,
    meta: n.domain,
    url: n.url,
    tone: n.tone,
  }));
  return [...a, ...b].sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
}

function TickerTape({ items, reduced, now }: { items: FeedItem[]; reduced: boolean; now: number }) {
  if (!items.length) return null;
  const row = (dup: boolean) =>
    items.slice(0, 24).map((it, i) => (
      <span key={`${dup ? 'b' : 'a'}${i}`} aria-hidden={dup || undefined} className="inline-flex items-center gap-2 px-5 whitespace-nowrap">
        <span className="small-caps text-[9px] tracking-[0.2em] px-1 border border-ink/30 text-muted">{it.kind === 'x' ? 'X' : 'NEWS'}</span>
        <span className="text-[12px] text-ink">{it.text}</span>
        <span className="small-caps text-[9px] tracking-[0.16em] text-muted tabular-nums">{fmtAgo(it.at, now)}</span>
        <span aria-hidden className="text-muted pl-3">/</span>
      </span>
    ));
  if (reduced) {
    return (
      <div className="border-b border-ink/15 overflow-x-auto overscroll-x-contain py-2" aria-label="Latest posts and headlines">
        <div className="flex">{row(false)}</div>
      </div>
    );
  }
  return (
    <div className="border-b border-ink/15 overflow-hidden py-2 relative pd-tape-mask" aria-label="Latest posts and headlines">
      <div className="flex w-max pd-tape" style={{ ['--pd-tape-s' as string]: `${Math.max(60, items.length * 7)}s` }}>
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}

/** A call's price, or for a probability-only call (no price) its chance of up. */
function SelCall({ p, className = '' }: { p: Prediction; className?: string }) {
  // No price (Family S): the chance of up, to one decimal since those sit near 50.
  if (p.pred_price == null) return <span className={className}>{fmtRate(p.p_up, 1)} up</span>;
  return <Px value={p.pred_price} className={className} />;
}

// ── Price hero ────────────────────────────────────────────────────────────────
function PriceHero({ d, tick, reduced, sample, now, heroRef, wide = false }: { d: PredictData; tick: LiveTick; reduced: boolean; sample: boolean; now: number; heroRef?: Ref<HTMLElement>; wide?: boolean }) {
  const p1Row = d.live?.predictions.find((p) => p.horizon === '1h');
  const stub = isPlaceholderCall(p1Row, d.live);
  const price = tick.price ?? d.live?.price.last ?? null;
  const p1 = d.live?.predictions.find((p) => p.horizon === '1h') ?? null;
  const backup1 = backupTitleFor(p1, d.live);
  const gap = price != null && p1?.pred_price != null ? p1.pred_price / price - 1 : null;
  const lastCall = useMemo(() => {
    // Placeholder rows aren't model calls, so they never stand in as the last resolved call.
    const rows = (d.history?.['1h'] ?? []).filter((r) => r.actual_price != null && !isPlaceholderCall(r, null));
    return rows.sort((a, b) => Date.parse(b.target_time) - Date.parse(a.target_time))[0] ?? null;
  }, [d.history]);
  const flash = reduced || tick.seq === 0 ? '' : tick.dir > 0 ? 'pd-flash-up' : tick.dir < 0 ? 'pd-flash-down' : '';

  return (
    <section ref={heroRef} className={`${PANEL} ${wide ? 'lg:col-span-12' : 'lg:col-span-8'} lg:order-first flex flex-col`} aria-labelledby="pd-price">
      <PanelHead title="Price vs model" sample={sample} />
      <div className="grid sm:grid-cols-2 flex-1">
        <div className="p-4 sm:p-6 sm:border-r border-ink/10 min-w-0 flex flex-col justify-center">
          <div id="pd-price" className={LABEL}>Actual · last trade</div>
          <div key={tick.seq} className={`mt-2 -mx-1 px-1 ${flash}`}>
            <span className="font-mono font-bold text-[40px] sm:text-[48px] leading-none tracking-tight text-ink">
              <Px value={price} />
            </span>
            <span aria-hidden className="ml-2 align-top text-[18px] text-ink">{tick.dir > 0 ? '▲' : tick.dir < 0 ? '▼' : ''}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[12px]">
            <span className="text-muted">1h <Delta v={d.live?.price.change_1h} /></span>
            <span className="text-muted">24h <Delta v={d.live?.price.change_24h} /></span>
          </div>
        </div>
        <div className="p-4 sm:p-6 border-t sm:border-t-0 border-ink/10 min-w-0 flex flex-col justify-center">
          <div className="flex flex-wrap items-center gap-2">
            <span className={LABEL}>Model · next hour</span>
            {stub ? <StubTag /> : backup1 && <BackupTag title={backup1} />}
          </div>
          <div className={`mt-2 font-mono font-bold text-[40px] sm:text-[48px] leading-none tracking-tight ${stub ? 'text-ink/50' : 'text-ink/80'}`}>
            <Px value={p1?.pred_price} />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[12px] text-muted">
            <span>vs now <Delta v={gap} plain={stub} /></span>
            {p1 && <span className="tabular-nums">P(up) {fmtRate(p1.p_up, 0)}</span>}
            {p1 && <LeanText pUp={p1.p_up} stub={stub} short />}
          </div>
        </div>
      </div>
      <div className="px-4 sm:px-6 py-3 border-t border-ink/10 font-mono text-[11px] text-muted flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className={LABEL}>Last resolved 1h call</span>
        {lastCall ? (
          <>
            <span>called <Px value={lastCall.pred_price} className="text-ink" /></span>
            <span>actual <Px value={lastCall.actual_price} className="text-ink" /></span>
            <span className="text-ink">{lastCall.hit == null ? '—' : lastCall.hit ? '✓ direction hit' : '✕ direction miss'}</span>
          </>
        ) : (
          <span>
            {emptyTrackText(d.history?.['1h'] ?? null, now, '1h', d.failed.history || !!d.historyFailed['1h'])}
          </span>
        )}
      </div>
    </section>
  );
}

// ── Sentiment gauge ──────────────────────────────────────────────────────────
function SentimentGauge({ d, sample }: { d: PredictData; sample: boolean }) {
  const s = d.live?.sentiment;
  const score = s && s.score != null ? Math.max(-1, Math.min(1, s.score)) : null;
  const R = 70;
  const cx = 90;
  const cy = 86;
  const ang = score == null ? null : Math.PI * (1 - (score + 1) / 2); // -1 → left, +1 → right
  const pt = (a: number, r: number) => [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  const ticks = [-1, -0.5, 0, 0.5, 1];
  return (
    <section className={`${PANEL} lg:col-span-4 lg:order-first`} aria-labelledby="pd-sent">
      <PanelHead title="X sentiment" sample={sample} />
      <div className="p-4 flex flex-col items-center">
        <svg viewBox="0 0 180 100" className="w-full max-w-[240px]" role="img" aria-labelledby="pd-sent">
          <path d={`M ${cx - R} ${cy} A ${R} ${R} 0 0 1 ${cx + R} ${cy}`} fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="10" />
          {ang != null && (
            <path
              d={`M ${cx} ${cy - R} A ${R} ${R} 0 0 ${score! >= 0 ? 1 : 0} ${pt(ang, R)[0]} ${pt(ang, R)[1]}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="10"
            />
          )}
          {ticks.map((t) => {
            const a = Math.PI * (1 - (t + 1) / 2);
            const [x1, y1] = pt(a, R + 8);
            const [x2, y2] = pt(a, R + 13);
            return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeOpacity="0.5" />;
          })}
          {ang != null && (
            <line x1={cx} y1={cy} x2={pt(ang, R - 16)[0]} y2={pt(ang, R - 16)[1]} stroke="currentColor" strokeWidth="2" style={{ transition: 'all 600ms ease-out' }} />
          )}
          <circle cx={cx} cy={cy} r="3.5" fill="currentColor" />
          <text x={cx - R - 2} y={cy + 13} fontSize="8" fill="currentColor" opacity="0.6" textAnchor="middle" fontFamily="JetBrains Mono">−1</text>
          <text x={cx + R + 2} y={cy + 13} fontSize="8" fill="currentColor" opacity="0.6" textAnchor="middle" fontFamily="JetBrains Mono">+1</text>
        </svg>
        <div id="pd-sent" className="sr-only">Sentiment score {score?.toFixed(2) ?? 'pending'} on a scale of −1 to +1</div>
        <div className="font-mono font-bold text-[28px] leading-none text-ink tabular-nums">
          {score == null ? '—' : `${score > 0 ? '+' : score < 0 ? '−' : ''}${Math.abs(score).toFixed(2)}`}
        </div>
        <div className="mt-1 small-caps text-[10px] tracking-[0.2em] text-ink">{s?.label ?? (score == null ? 'No tagged posts yet' : '—')}</div>
        <div className="mt-1 font-mono text-[11px] text-muted">
          1h <Delta v={s?.change_1h}>{s?.change_1h == null ? '—' : `${s.change_1h > 0 ? '+' : s.change_1h < 0 ? '−' : '±'}${Math.abs(s.change_1h).toFixed(2)}`}</Delta>
        </div>
      </div>
      <dl className="grid grid-cols-3 border-t border-ink/10 text-center">
        {[
          ['Posts 24h', fmtNum(s?.posts_24h)],
          ['Last hour', fmtNum(s?.mentions_last_hour)],
          ['Velocity', s?.mention_velocity_pct == null ? '—' : `${s.mention_velocity_pct > 0 ? '+' : ''}${s.mention_velocity_pct.toFixed(0)}%`],
        ].map(([k, v], i) => (
          <div key={k} className={`py-2.5 px-1 ${i ? 'border-l border-ink/10' : ''}`}>
            <dt className="small-caps text-[10px] tracking-[0.18em] text-muted">{k}</dt>
            <dd className="font-mono text-[13px] text-ink tabular-nums mt-1">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ── Forecast strip ───────────────────────────────────────────────────────────
// One row across 1h → 24h, read like an hourly weather strip: each column leads with the
// chance (Polymarket/Kalshi style), then draws the likely range as a pill on a scale shared
// by every horizon (so a wider range really is wider), with the call as a dot and "now" as
// the dashed zero line. Choosing a column drives the chart and the detail line below.

function StubTag() {
  return (
    <span className="small-caps text-[9px] tracking-[0.12em] px-1 py-0.5 border border-dashed border-ink/60 text-ink whitespace-nowrap" title={PLACEHOLDER_TITLE}>
      Placeholder
    </span>
  );
}

function LeanText({ pUp, stub, short = false, exact = false, className = '' }: { pUp: number | null | undefined; stub: boolean; short?: boolean; exact?: boolean; className?: string }) {
  // `exact` (Family S): no lean only at exactly 0.5, as the API scores it.
  const dir = stub ? 0 : (chanceOf(pUp, exact)?.dir ?? 0);
  // `short`: next to a Placeholder tag, so the reading needn't repeat the word.
  const text = stub && short ? 'No real call' : callSummary(pUp, stub, exact);
  return <span className={`${dir > 0 ? 'pd-up' : dir < 0 ? 'pd-down' : 'text-muted'} ${className}`}>{text}</span>;
}

/** Fixed heights so the range tracks line up across columns and with the axis gutter. */
const STRIP_HEAD = 'h-[78px] sm:h-[84px]';
const STRIP_TRACK = 'h-[92px] sm:h-[120px]';
/** Probability-only cards draw one bar, not a price scale, so they need less height. */
const STRIP_TRACK_PROB = 'h-[44px] sm:h-[52px]';

interface StripCall {
  h: Horizon;
  p: Prediction | undefined;
  stub: boolean;
  backup: string | null;
  /** fractional change vs the live price */
  mid: number | null;
  lo: number | null;
  hi: number | null;
  /** served by the climatology fallback: the base rate, no edge, never badged */
  baseRate: boolean;
  caveat: string | null;
  /** Family S: a probability only, no predicted price or band */
  probOnly: boolean;
  /** how its badge reads: "most accurate", or "beats baselines" (Family S) */
  kind: BadgeKind;
}

function StripColumn({ c, max, best, selected, onSelect, now }: { c: StripCall; max: number; best: boolean; selected: boolean; onSelect: () => void; now: number }) {
  const full = useFullLabels();
  const ch = c.stub ? null : chanceOf(c.p?.p_up, c.probOnly);
  // A base-rate call is muted: no up/down colour, since it carries no edge.
  const base = c.baseRate && !c.stub;
  const tone = base || !ch || ch.dir === 0 ? (base ? 'text-muted' : 'text-ink') : ch.dir > 0 ? 'pd-up' : 'pd-down';
  const fill = c.stub || base || !ch || ch.dir === 0 ? 'bg-ink/15 border-ink/40' : ch.dir > 0 ? 'pd-pill-up' : 'pd-pill-down';
  const left = c.p ? Date.parse(c.p.target_time) - now : NaN;
  const name = full ? horizonLabel(c.h) : c.h;
  const label = c.stub
    ? `${name}: placeholder value, not a forecast`
    : base
      ? `${name}: no edge, base rate ${ch ? `${ch.txt}% ${ch.dir > 0 ? 'up' : ch.dir < 0 ? 'down' : ''}`.trim() : ''}`
      : ch
        ? `${name}: ${ch.dir === 0 ? '50/50, no lean' : `${ch.txt}% chance ${ch.dir > 0 ? 'up' : 'down'}`}${c.probOnly ? '' : `, call ${fmtPct(c.mid)} vs now`}${c.backup ? ', backup model' : ''}${best ? `, ${badgeWords(c.kind)}${c.caveat ? ` (${c.caveat})` : ''}` : ''}`
        : `${name}: no call yet`;
  // Family S: where p_up sits between down (0) and up (1), the middle being 50/50.
  const pPos = c.probOnly && !c.stub && c.p && Number.isFinite(c.p.p_up) ? Math.max(0, Math.min(1, c.p.p_up)) : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={label}
      className={`group relative min-w-0 flex flex-col justify-start items-stretch text-left border-l border-ink/10 first:border-l-0 transition-colors duration-200 ${c.stub ? 'pd-stub' : ''} ${
        selected ? 'bg-ink/[0.07] shadow-[inset_0_0_0_1px_rgb(var(--color-ink))]' : 'hover:bg-ink/[0.035]'
      }`}
    >
      <div className={`${STRIP_HEAD} px-2 sm:px-3 pt-2.5 flex flex-col`}>
        <div className="flex items-center justify-between gap-1 min-h-[18px]">
          <span className="font-display font-bold text-[16px] sm:text-[18px] leading-none text-ink whitespace-nowrap">
            {full ? (
              <>
                <span className="sm:hidden">{c.h}</span>
                <span className="hidden sm:inline">{name}</span>
              </>
            ) : (
              c.h
            )}
          </span>
          <span className="hidden sm:inline-flex">
            {c.stub ? <StubTag /> : base ? null : c.backup ? <BackupTag title={c.backup} /> : best ? <BestTag caveat={c.caveat} kind={c.kind} /> : null}
          </span>
        </div>
        <div className={`mt-2 font-mono font-bold tabular-nums leading-none text-[18px] sm:text-[24px] ${c.stub ? 'text-ink/50' : tone}`}>
          {ch ? (ch.dir === 0 ? '50/50' : `${ch.txt}%`) : '—'}
          {/* Phones: a base-rate column has room for "base rate" only, so its direction is left to the detail line. */}
          {ch && ch.dir !== 0 && <span className={`${base ? 'hidden' : 'block'} sm:inline mt-1 sm:mt-0 sm:ml-1 font-sans font-medium text-[11px] sm:text-[13px]`}>{ch.dir > 0 ? 'up' : 'down'}</span>}
        </div>
        <div className="mt-1.5 font-mono text-[10px] sm:text-[11px] leading-tight truncate">
          {c.stub ? (
            <span className="text-muted sm:hidden">Placeholder</span>
          ) : null}
          {base ? (
            <span className="text-muted" title="The model showed no edge here on its test, so this is the historical base rate, not a forecast edge">
              <span className="sm:hidden">base rate</span>
              <span className="hidden sm:inline">No edge · base rate</span>
            </span>
          ) : (
            <span className={c.stub || ch ? 'hidden sm:inline' : ''}><LeanText pUp={c.p?.p_up} stub={c.stub} short exact={c.probOnly} /></span>
          )}
        </div>
      </div>
      <div className={`${c.probOnly ? STRIP_TRACK_PROB : STRIP_TRACK} relative mx-2 sm:mx-3`} aria-hidden>
        {c.probOnly ? (
          // Probability only: a down ↔ up bar centred on 50/50, no price and no % scale.
          <>
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-ink/10" />
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-px h-4 bg-ink/50" />
            {pPos != null && (
              <>
                <div
                  className={`absolute top-1/2 -translate-y-1/2 h-1.5 rounded-full ${base ? 'bg-ink/30' : pPos > 0.5 ? 'pd-pill-up' : pPos < 0.5 ? 'pd-pill-down' : 'bg-ink/30'}`}
                  style={{ left: `${Math.min(pPos, 0.5) * 100}%`, width: `${Math.abs(pPos - 0.5) * 100}%` }}
                />
                <div className="absolute top-1/2 w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full bg-ink motion-safe:transition-[left] motion-safe:duration-200" style={{ left: `${pPos * 100}%` }} />
              </>
            )}
            <span className="absolute left-0 top-1/2 mt-2.5 font-mono text-[9px] text-muted">down</span>
            <span className="absolute right-0 top-1/2 mt-2.5 font-mono text-[9px] text-muted">up</span>
          </>
        ) : (
          <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-ink/35" />
        )}
        {/* A placeholder's numbers are not a forecast: draw no range or call for it. */}
        {c.stub && c.p && (
          <span className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center font-mono text-[9px] sm:text-[10px] text-muted bg-canvas/0">
            <span className="px-1 bg-canvas">no call</span>
          </span>
        )}
        {!c.stub && c.lo != null && c.hi != null && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 w-3 sm:w-4 rounded-full border motion-safe:transition-[top,bottom] motion-safe:duration-200 ${fill}`}
            style={{ top: `${stripY(c.hi, max)}%`, bottom: `${100 - stripY(c.lo, max)}%`, minHeight: 3 }}
          />
        )}
        {!c.stub && c.mid != null && (
          <div
            className="absolute left-1/2 w-2 h-2 -ml-1 -mt-1 rounded-full bg-ink motion-safe:transition-[top] motion-safe:duration-200"
            style={{ top: `${stripY(c.mid, max)}%` }}
          />
        )}
      </div>
      <div className="px-2 sm:px-3 pt-2 pb-2.5 font-mono tabular-nums">
        {c.probOnly ? (
          // No price on a probability-only call; the badge's caveat sits here on wider screens.
          best && c.caveat ? <div className="hidden sm:block text-[10px] leading-snug text-ink/80 font-sans" title={c.caveat}>{c.caveat}</div> : null
        ) : (
          <div className={`text-[11px] sm:text-[12px] ${c.stub ? 'text-muted' : 'text-ink'}`}>{c.stub ? '—' : fmtPct(c.mid, c.mid != null && Math.abs(c.mid) >= 0.1 ? 0 : 2)}</div>
        )}
        {/* Phones: the header row is too narrow for tags, so backup / best sit here. */}
        {/* Plain mono (not small-caps, which grows on phones) so it fits a fifth of the screen. */}
        {!c.stub && !base && (c.backup || best) && (
          <div className="sm:hidden mt-1 max-w-full">
            <span className={`inline-block max-w-full font-mono text-[9px] leading-none px-1 py-0.5 ${c.backup ? 'border border-dotted border-ink/60 text-ink' : 'bg-ink text-paper'}`} title={c.backup ?? c.caveat ?? undefined}>
              {c.backup ? 'backup' : 'best'}
            </span>
          </div>
        )}
        {!c.probOnly && <div className="hidden sm:block mt-0.5 text-[11px] text-muted">{c.stub ? '' : <Px value={c.p?.pred_price} />}</div>}
        <div className="hidden sm:block mt-0.5 text-[10px] text-muted">{c.p ? (left > 0 ? `ends in ${fmtLeft(left)}` : fmtCountdown(left)) : '—'}</div>
      </div>
    </button>
  );
}

function BaseRateTag() {
  return (
    <span className="small-caps text-[9px] tracking-[0.12em] px-1 py-0.5 border border-ink/25 text-muted whitespace-nowrap" title="The model showed no edge here on its test, so the call is the historical base rate">
      No edge · base rate
    </span>
  );
}

/** Badged columns grouped by caveat text: [{ hs: ['1m', '5m'], caveat }]. */
function caveatGroups(cs: { h: Horizon; caveat: string | null }[]): { hs: Horizon[]; caveat: string }[] {
  const out: { hs: Horizon[]; caveat: string }[] = [];
  for (const c of cs) {
    if (!c.caveat) continue;
    const g = out.find((x) => x.caveat === c.caveat);
    if (g) g.hs.push(c.h);
    else out.push({ hs: [c.h], caveat: c.caveat });
  }
  return out;
}

function badgeWords(kind: BadgeKind): string {
  return kind === 'beats' ? 'beats baselines' : 'most accurate';
}

function BestTag({ caveat = null, kind = 'best' }: { caveat?: string | null; kind?: BadgeKind }) {
  const title =
    kind === 'beats'
      ? `Beats baselines on the held-out test: better probabilities than always guessing the usual mix (climatology) and than the naive baseline${caveat ? `. Caveat: ${caveat}` : ''}`
      : `Most accurate on the held-out test: beats both baselines with at least ${MIN_N_EFF} independent test windows${caveat ? `. Caveat: ${caveat}` : ''}`;
  return (
    <span className="small-caps text-[9px] tracking-[0.12em] px-1 py-0.5 bg-ink text-paper whitespace-nowrap" title={title}>
      <span className="xl:hidden">{kind === 'beats' ? 'Beats' : 'Best'}</span>
      <span className="hidden xl:inline">{kind === 'beats' ? 'Beats baselines' : 'Most accurate'}</span>
    </span>
  );
}

function ForecastStrip({ d, horizon, setHorizon, price, badges, now, sample }: { d: PredictData; horizon: Horizon; setHorizon: (h: Horizon) => void; price: number | null; badges: ReadonlySet<Horizon>; now: number; sample: boolean }) {
  const preds = d.live?.predictions ?? [];
  const meta = useCoin().horizonMeta;
  const nav = useHorizonNav();
  const list = nav.group.horizons;
  const calls: StripCall[] = list.map((h) => {
    const p = preds.find((x) => x.horizon === h);
    const rel = (v: number | null | undefined) => (p && price && v != null && Number.isFinite(v) ? v / price - 1 : null);
    // Probability-only calls (Family S) have no price or band: nothing to place on a % scale.
    const probOnly = isProbabilityOnly(h, meta, p);
    const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
    const [lo, hi] = p && !probOnly && fin(p.band_lo) && fin(p.band_hi) ? [Math.min(p.band_lo, p.band_hi), Math.max(p.band_lo, p.band_hi)] : [null, null];
    const btRow = d.backtest?.horizons?.find((r) => r.horizon === h) ?? null;
    return { h, p, stub: isPlaceholderCall(p, d.live), backup: backupTitleFor(p, d.live), mid: probOnly ? null : rel(p?.pred_price), lo: rel(lo), hi: rel(hi), baseRate: !!p && isServedBaseRate(h, meta, p), caveat: caveatFor(h, p, d.backtest?.extras, btRow, meta), probOnly, kind: badgeKindOf(h, meta) };
  });
  // Placeholders draw nothing, so they don't set the scale either.
  const max = stripScale(calls.filter((c) => !c.stub));
  // Base-rate calls carry no edge, so they don't count as a lean.
  // A base-rate column is not a call, so "every horizon" never counts it.
  const headline = forecastHeadline(calls.map((c) => ({ pUp: c.p?.p_up, stub: c.stub || c.baseRate, exact: c.probOnly })));
  const allStub = d.live?.model_status === 'stub' || (calls.some((c) => c.p) && calls.every((c) => !c.p || c.stub));
  const anyBackup = calls.some((c) => c.backup && !c.stub && !c.baseRate);
  const hasReal = calls.some((c) => c.p && !c.stub);
  const allBackup = hasReal && calls.every((c) => !c.p || c.stub || c.backup);
  const withCall = calls.filter((c) => c.p && !c.stub);
  const allBase = withCall.length > 0 && withCall.every((c) => c.baseRate);
  const anyBase = withCall.some((c) => c.baseRate);
  // A lean with no "most accurate" horizon behind it reads stronger than the evidence: qualify it.
  // horizon_meta badges need no backtest; the held-out rule does, so wait for it there.
  const metaDecides = calls.every((c) => typeof metaOf(meta, c.h)?.badge === 'boolean');
  const unproven = !allStub && !allBase && !!headline && leanUnproven(calls.map((c) => ({ horizon: c.h, called: !!c.p && !c.stub, baseRate: c.baseRate })), badges, { backtestLoaded: d.backtest != null || metaDecides, headline });
  // Every column a probability (Family S): no % axis, and the copy says what the columns show.
  const allProb = calls.length > 0 && calls.every((c) => c.probOnly);
  const badgeCaveats = calls.filter((c) => isBadged(c) && c.caveat);
  const sel = calls.find((c) => c.h === horizon);
  function isBadged(c: StripCall) {
    return badges.has(c.h) && !c.stub && !c.backup && !c.baseRate;
  }
  const axis = (v: number) => fmtPct(v, Math.abs(max * 100 - Math.round(max * 100)) < 1e-9 ? 0 : 1);
  const last = list[list.length - 1];
  const nDaysTested = (d.backtest?.horizons ?? []).filter((r) => horizonGroup(r.horizon) === 'days' && list.includes(r.horizon)).length || list.length;
  return (
    <section className={`${PANEL} lg:col-span-12 min-w-0`} aria-labelledby="pd-horizons">
      <PanelHead
        title={`Forecast · next ${last ? horizonLabel(last) : '24 hours'}`}
        sample={sample}
        right={
          allProb ? (
            <span className="hidden md:inline-flex items-center gap-3 font-mono text-[10px] text-muted">
              <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 rounded-full bg-ink" />Chance of up</span>
              <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-px h-3 bg-ink/50" />50/50</span>
            </span>
          ) : (
          <span className="hidden md:inline-flex items-center gap-3 font-mono text-[10px] text-muted">
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-4 rounded-full border border-ink/40 bg-ink/15" />Likely range</span>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 rounded-full bg-ink" />Model's call</span>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dashed border-ink/50" />Now</span>
          </span>
          )
        }
      />
      {nav.groups.length > 1 && (
        <div className="px-3 sm:px-4 pt-3">
          <GroupTabs />
        </div>
      )}
      <div className="px-3 sm:px-4 pt-3 pb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="pd-horizons" className="font-display font-bold text-[20px] sm:text-[24px] leading-tight text-ink text-balance">
          {allStub ? 'No real forecast right now' : allBase ? 'No edge at these horizons' : headline ?? (d.live ? 'No calls yet' : 'Loading calls')}
          {unproven && <span className="font-sans font-normal text-[13px] sm:text-[14px] text-muted whitespace-nowrap"> · no proven edge yet</span>}
        </h2>
        <p className="text-[12px] text-muted">
          {allStub
            ? 'Every call below is a placeholder value while the model is unavailable.'
            : allBase
              ? 'The model did not beat simple baselines here on its test, so each column shows the historical base rate, not a forecast edge.'
              : anyBase
                ? `${withCall.filter((c) => c.baseRate).length === 1 ? 'The muted column shows' : 'Muted columns show'} the historical base rate, not a forecast edge. Choose a horizon to chart it.`
                : allBackup
              ? 'Every call comes from the backup (price-only) model. Choose a horizon to chart it.'
              : anyBackup
              ? 'Some calls come from the backup (price-only) model. Choose a horizon to chart it.'
              : allProb
              ? 'Chance the price is higher or lower when each call is scored. Choose a horizon to chart it.'
              : 'Change vs the live price. Choose a horizon to chart it.'}
        </p>
      </div>
      <div
        className={`grid grid-cols-[repeat(var(--pd-cols),minmax(0,1fr))] ${allProb ? '' : 'sm:grid-cols-[52px_repeat(var(--pd-cols),minmax(0,1fr))]'} border-t border-ink/10`}
        style={{ '--pd-cols': Math.max(1, calls.length) } as CSSProperties}
      >
        <div className={`${allProb ? 'hidden' : 'hidden sm:block'} border-r border-ink/10`} aria-hidden>
          <div className={STRIP_HEAD} />
          <div className={`${STRIP_TRACK} relative font-mono text-[10px] text-muted tabular-nums`}>
            {hasReal && <span className="absolute right-2 top-0 -translate-y-1/2">{axis(max)}</span>}
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-ink">now</span>
            {hasReal && <span className="absolute right-2 bottom-0 translate-y-1/2">{axis(-max)}</span>}
          </div>
        </div>
        {calls.map((c) => (
          <StripColumn key={c.h} c={c} max={max} best={isBadged(c)} selected={horizon === c.h} onSelect={() => setHorizon(c.h)} now={now} />
        ))}
      </div>
      <StripDetail c={sel} now={now} best={!!sel && isBadged(sel)} />
      {badgeCaveats.length > 0 && (
        // Phones have no room for the caveat on the card, so it sits under the strip there.
        <p className="sm:hidden px-3 py-2 border-t border-ink/10 text-[11px] text-muted leading-snug">
          {caveatGroups(badgeCaveats).map((g) => `Best at ${g.hs.join(', ')}: ${g.caveat}.`).join(' ')}
        </p>
      )}
      {nav.group.group === 'days' && (
        <p className="px-3 sm:px-4 py-2 border-t border-ink/10 text-[11px] text-muted leading-snug">{daysFootnote(nDaysTested)}</p>
      )}
    </section>
  );
}

/** The selected horizon in one or two plain sentences: what it says, by when, and the range. */
function StripDetail({ c, now, best }: { c: StripCall | undefined; now: number; best: boolean }) {
  const p = c?.p;
  const ch = c && !c.stub ? chanceOf(p?.p_up, c.probOnly) : null;
  const full = useFullLabels();
  const name = c ? (full ? horizonLabel(c.h) : c.h) : '';
  const fmtWhen = (iso: string) => (c && horizonGroup(c.h) === 'days' ? `${fmtDay(iso)} ${fmtClock(iso)}` : fmtClock(iso));
  return (
    <div className="px-3 sm:px-4 py-3 border-t border-ink/10 text-[13px] leading-relaxed text-muted" aria-live="polite">
      {!c || !p ? (
        <span>No {name} call yet.</span>
      ) : (
        <>
          <span className="font-display font-bold text-ink mr-2">{name} call</span>
          {c.stub && <span className="mr-2 align-middle"><StubTag /></span>}
          {!c.stub && c.baseRate && <span className="mr-2 align-middle"><BaseRateTag /></span>}
          {!c.stub && !c.baseRate && c.backup && <span className="mr-2 align-middle"><BackupTag title={c.backup} /></span>}
          {!c.stub && !c.baseRate && !c.backup && best && <span className="mr-2 align-middle"><BestTag caveat={c.caveat} kind={c.kind} /></span>}
          <span>
            made {fmtWhen(p.made_at)}, scored at {fmtWhen(p.target_time)}
            {!c.probOnly && <span className="tabular-nums"> ({Date.parse(p.target_time) - now > 0 ? `in ${fmtLeft(Date.parse(p.target_time) - now)}` : fmtCountdown(Date.parse(p.target_time) - now)})</span>}.{' '}
          </span>
          {c.stub ? (
            <span>This is a placeholder value, not a forecast.</span>
          ) : c.baseRate ? (
            <span>
              The model showed no edge at this horizon on its test, so this is the historical base rate
              {ch ? <> (<span className="font-mono">{ch.dir === 0 ? '50/50' : `${ch.txt}% ${ch.dir > 0 ? 'up' : 'down'}`}</span>)</> : null}, not a forecast edge.
              {p.band_lo != null && p.band_hi != null ? <> Typical range: <span className="font-mono text-ink">{fmtPriceRange(p.band_lo, p.band_hi)}</span>.</> : null}
            </span>
          ) : c.probOnly ? (
            // Probability only: no price call and no range to state.
            <span>
              {ch && ch.dir !== 0
                ? <>The model gives a <span className={`font-mono ${ch.dir > 0 ? 'pd-up' : 'pd-down'}`}>{ch.txt}% chance</span> the price is {ch.dir > 0 ? 'higher' : 'lower'} then.</>
                : <>The model sees it as a coin flip.</>}
            </span>
          ) : (
            <span>
              {ch && ch.dir !== 0
                ? <>The model gives a <span className={`font-mono ${ch.dir > 0 ? 'pd-up' : 'pd-down'}`}>{ch.pct}% chance</span> the price is {ch.dir > 0 ? 'higher' : 'lower'} then than when it made the call.{' '}</>
                : <>The model sees it as a coin flip.{' '}</>}
              Its call is <Px value={p.pred_price} className="text-ink font-mono" /> <span className="font-mono">({fmtPct(c.mid)} vs now)</span>, likely between{' '}
              <span className="font-mono text-ink">{fmtPriceRange(p.band_lo, p.band_hi)}</span>.
            </span>
          )}
          {c.caveat && !c.stub && <span className="block mt-1 text-[12px] text-ink/80">Caveat: {c.caveat}.</span>}
        </>
      )}
    </div>
  );
}

/** Rows for one test window. Rows without a window field (older schema) count for every window. */
function rowsForWindow(bt: Backtest | null, win: string | null): BacktestHorizon[] {
  if (!bt) return [];
  return bt.horizons.filter((r) => !r.window || !win || r.window === win);
}

/** `bare`: no wrapper, for a parent that already wraps its items (the chart head). */
function HorizonToggle({ value, onChange, id, bare = false }: { value: Horizon; onChange: (h: Horizon) => void; id: string; bare?: boolean }) {
  const nav = useHorizonNav();
  const full = nav.groups.length > 1;
  const buttons = (
    <div role="group" aria-label="Prediction horizon" id={id} className="flex border border-ink/25">
      {nav.group.horizons.map((h, i) => (
        <button
          key={h}
          type="button"
          aria-pressed={value === h}
          aria-label={full ? horizonLabel(h) : undefined}
          title={full ? horizonLabel(h) : undefined}
          onClick={() => onChange(h)}
          className={`font-mono text-[11px] min-w-[44px] sm:min-w-[40px] min-h-[44px] sm:min-h-[30px] px-2 tabular-nums transition-colors ${
            value === h ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
          } ${i ? 'border-l border-ink/25' : ''}`}
        >
          {h}
        </button>
      ))}
    </div>
  );
  if (!full) return buttons;
  if (bare)
    return (
      <>
        <GroupTabs />
        {buttons}
      </>
    );
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <GroupTabs />
      {buttons}
    </div>
  );
}

/** Chart key. Each swatch is drawn the way its line is drawn on the chart. */
function ChartLegend({ horizon, sel, stub, backup = null, backupOf, stubOf, drawn, className = '', hover = null, readout = false }: { horizon: Horizon; sel: Prediction | undefined; stub: boolean; backup?: string | null; backupOf?: (h: Horizon) => boolean; stubOf?: (h: Horizon) => boolean; drawn?: Horizon[]; className?: string; hover?: Readout | null; readout?: boolean }) {
  // The forward path draws several calls; label it from all of them, not just the selected one.
  const segs = (drawn ?? [horizon]).map((h) => ({ stub: stubOf ? stubOf(h) : stub, backup: backupOf ? backupOf(h) : !!backup }));
  const suffix = forecastSuffix(segs);
  const anyStubSeg = segs.some((g) => g.stub);
  // Family S calls have no price or band, so there is no call path or band to key.
  const probOnly = isProbabilityOnly(horizon, useCoin().horizonMeta, sel);
  return (
    <div className={`font-mono text-[11px] text-muted ${className}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-0.5 bg-ink" />Actual</span>
        {probOnly ? (
          <span>{horizon} calls are a chance of up or down, with no price to draw</span>
        ) : (
        <>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-2 bg-ink/[0.08] border-y border-dashed border-ink/30" />Past {horizon} calls</span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="relative w-5 h-2 bg-ink/15 border-y border-dashed border-ink/40">
            <span className="absolute left-0 right-0 top-1/2 border-t-2 border-dotted border-ink" />
          </span>
          <span title={anyStubSeg ? PLACEHOLDER_TITLE : backup ?? undefined}>Forecast{suffix}</span>
        </span>
        </>
        )}
      </div>
      {readout && (
        <ReadoutSlot className="mt-1.5" horizon={horizon} price={sel?.pred_price ?? hover?.actual ?? hover?.call} idle={
          sel && (
            <span className={`tabular-nums ${stub ? 'text-muted' : 'text-ink'}`}>
              {horizon} → <SelCall p={sel} /> at {fmtClock(sel.target_time)}
            </span>
          )
        }>
          {hover && <ReadoutLine r={hover} horizon={horizon} stub={stub} backupOf={backupOf} stubOf={stubOf} />}
        </ReadoutSlot>
      )}
    </div>
  );
}

// ── Chart readout + full-screen chart ────────────────────────────────────────
const fmtWhen = (t: number) =>
  new Date(t * 1000).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

/** What's under the crosshair: time, actual, the call (past or forecast) and its band. */
function ReadoutLine({ r, horizon, stub, backupOf, stubOf }: { r: Readout; horizon: Horizon; stub: boolean; backupOf?: (h: Horizon) => boolean; stubOf?: (h: Horizon) => boolean }) {
  // A forecast's provenance is per horizon: label the segment under the crosshair by its own call.
  const seg = r.fwdHorizon ?? horizon;
  const fwdLabel = `Forecast${r.fwdHorizon ? ` → ${r.fwdHorizon}` : ''}`;
  const segStub = stubOf ? stubOf(seg) : stub;
  const baseOf = useContext(BaseRateCtx);
  // Past calls carry their own history row's provenance (r.pastStub), not the live call's.
  const callStub = r.kind === 'forecast' ? segStub : !!r.pastStub;
  const callLabel = r.kind === 'forecast' ? (segStub ? `${fwdLabel} (placeholder)` : baseOf(seg) ? `${fwdLabel} (base rate)` : backupOf?.(seg) ? `${fwdLabel} (backup)` : fwdLabel) : `${horizon} call${callStub ? ' (placeholder)' : ''}`;
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0 leading-4 tabular-nums">
      <span className="text-ink">{fmtWhen(r.time)}</span>
      {/* Over the forward path there is no actual price yet; skip the empty slot. */}
      {(r.actual != null || r.kind !== 'forecast') && <span>Actual <Px value={r.actual} className="text-ink" /></span>}
      {r.call != null && (
        <span>
          {callLabel} <Px value={r.call} className={callStub ? 'text-muted' : 'text-ink'} />
        </span>
      )}
      {r.band && <span>Band <span className="text-ink">{fmtPriceRange(r.band.lo, r.band.hi)}</span></span>}
    </span>
  );
}

/** Crosshair readout box. Its height is the larger of the idle line and the longest
 *  readout this width can show (all fields, the longest call label), drawn invisibly in the
 *  same grid cell, so hovering never resizes it (the chart doesn't move under the pointer)
 *  and nothing is clipped. */
function ReadoutSlot({ horizon, price, idle, children, className = '' }: { horizon: Horizon; price: number | null | undefined; idle: ReactNode; children: ReactNode; className?: string }) {
  // Widest values at this price's magnitude: all significant digits, and a band that crosses
  // a magnitude boundary (fmtPriceRange then prints two full prices).
  const p = price != null && Number.isFinite(price) && price > 0 ? price : 3.4567e-6;
  const m = 10 ** Math.floor(Math.log10(p));
  const wide = m * 9.9999;
  const longest: Readout = { time: 0, actual: wide, call: wide, band: { lo: m * 0.999, hi: m * 9.99 }, kind: 'forecast', fwdHorizon: '12h' };
  return (
    <div className={`grid leading-4 ${className}`} aria-live="off">
      <div aria-hidden className="invisible [grid-area:1/1]">{idle}</div>
      <div aria-hidden className="invisible [grid-area:1/1]"><ReadoutLine r={longest} horizon={horizon} stub stubOf={() => true} /></div>
      <div className="[grid-area:1/1] min-w-0">{children ?? idle}</div>
    </div>
  );
}

function RangeToggle({ value, onChange }: { value: ChartRange; onChange: (r: ChartRange) => void }) {
  return (
    <div role="group" aria-label="Chart range" className="flex border border-ink/25">
      {CHART_RANGES.map((r, i) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => onChange(r)}
          className={`font-mono text-[11px] min-w-[44px] sm:min-w-[40px] min-h-[44px] sm:min-h-[30px] px-2 tabular-nums transition-colors ${
            value === r ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
          } ${i ? 'border-l border-ink/25' : ''}`}
        >
          {r}
        </button>
      ))}
    </div>
  );
}

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Full-viewport chart. Same MainChart as the inline one, with a range control, an
 *  all-horizons toggle and a crosshair readout. Esc, the close button and browser back
 *  close it; focus stays inside while open and the page behind doesn't scroll. */
function ChartOverlay({
  d,
  horizon,
  setHorizon,
  predictions,
  tick,
  reduced,
  stub,
  sample,
  onClose,
}: {
  d: PredictData;
  horizon: Horizon;
  setHorizon: (h: Horizon) => void;
  predictions: Prediction[];
  tick: LiveTick;
  reduced: boolean;
  stub: boolean;
  sample: boolean;
  onClose: () => void;
}) {
  const coin = useCoin();
  const [range, setRange] = useState<ChartRange>('24h');
  const [allPaths, setAllPaths] = useState(false);
  const [hover, setHover] = useState<Readout | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const sel = predictions.find((p) => p.horizon === horizon);
  const selBackup = backupTitleFor(sel, d.live);
  // The legend labels the forward path from every call it draws (all horizons, or up to
  // the selected one); its backup tooltip is the first drawn backup call's.
  const nav = useHorizonNav();
  const pathsTo = nav.group.horizons[nav.group.horizons.length - 1] ?? '24h';
  const drawn = drawnHorizons(predictions, allPaths ? pathsTo : horizon);
  const drawnBackup = drawn.map((h) => backupTitleFor(predictions.find((p) => p.horizon === h), d.live)).find((t) => t != null) ?? null;
  const stubOf = (h: Horizon) => isPlaceholderCall(predictions.find((p) => p.horizon === h), d.live);
  const backupOf = (h: Horizon) => !!backupTitleFor(predictions.find((p) => p.horizon === h), d.live);

  useEffect(() => {
    const prev = { body: document.body.style.overflow, html: document.documentElement.style.overflow };
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    closeBtn.current?.focus();
    return () => {
      document.body.style.overflow = prev.body;
      document.documentElement.style.overflow = prev.html;
    };
  }, []);

  // Esc and the Tab trap listen on the document, so they still work after a click on a
  // non-focusable part of the overlay (chart, readout) moves focus to <body>.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      const root = box.current;
      if (e.key !== 'Tab' || !root) return;
      const els = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!els.length) return;
      const first = els[0];
      const last = els[els.length - 1];
      const inside = root.contains(document.activeElement);
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return createPortal(
    <div className="dark">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pd-full-title"
        className="fixed inset-0 z-[70] bg-paper text-ink flex flex-col h-[100dvh] pd-in"
        style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 sm:px-4 py-2 border-b border-ink/15">
          <span aria-hidden className="inline-block w-1.5 h-1.5 rotate-45 bg-ink shrink-0" />
          <h2 id="pd-full-title" className="small-caps text-[10px] tracking-[0.22em] text-ink">{coin.ticker} · {nav.group.horizons.length > 0 && nav.group.horizons.every((h) => isProbabilityOnly(h, coin.horizonMeta)) ? 'Actual vs calls' : 'Actual vs predicted'}</h2>
          <SampleTag on={sample} />
          {stub ? <StubTag /> : selBackup && <BackupTag title={selBackup} />}
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <span className="inline-flex items-center gap-1.5">
              <span className="small-caps text-[10px] tracking-[0.18em] text-muted">Call</span>
              <HorizonToggle value={horizon} onChange={setHorizon} id="pd-full-h" />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="small-caps text-[10px] tracking-[0.18em] text-muted">Window</span>
              <RangeToggle value={range} onChange={setRange} />
            </span>
            <button
              type="button"
              aria-pressed={allPaths}
              onClick={() => setAllPaths((v) => !v)}
              title={`Draw the forecast through every horizon, ${predictions.length ? [...predictions].sort((a, b) => horizonHours(a.horizon) - horizonHours(b.horizon))[0].horizon : '1h'} to ${pathsTo}`}
              className={`font-mono text-[11px] px-2.5 min-h-[44px] sm:min-h-[30px] border transition-colors ${allPaths ? 'bg-ink text-paper border-ink' : 'border-ink/25 text-muted hover:text-ink'}`}
            >
              All horizons
            </button>
            <button
              ref={closeBtn}
              type="button"
              onClick={onClose}
              aria-label="Close full-screen chart"
              className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[30px] border border-ink/25 hover:border-ink text-ink font-mono text-[14px] leading-none"
            >
              <span aria-hidden>✕</span>
            </button>
          </div>
        </div>
        <div className="px-3 sm:px-4 py-1.5 border-b border-ink/10 font-mono text-[11px] text-muted" aria-live="off">
          <ReadoutSlot horizon={horizon} price={tick.price ?? d.live?.price.last} idle={
            <span className="tabular-nums">
              Live <Px value={tick.price ?? d.live?.price.last} className="text-ink" />
              {sel && (
                <span className="ml-3">
                  {horizon} → <SelCall p={sel} className={stub ? '' : 'text-ink'} /> at {fmtClock(sel.target_time)}
                  {stub ? ' · placeholder' : `${isBaseRateModel(sel.model) ? ' · base rate' : selBackup ? ' · backup' : ''} · P(up) ${fmtRate(sel.p_up, 0)}`}
                </span>
              )}
              <span className="hidden sm:inline ml-3">· hover or drag for values · Esc closes</span>
            </span>
          }>
            {hover && <ReadoutLine r={hover} horizon={horizon} stub={stub} backupOf={backupOf} stubOf={stubOf} />}
          </ReadoutSlot>
        </div>
        <div className="flex-1 min-h-0 p-1">
          {d.bars && d.bars.length ? (
            <MainChart
              bars={d.bars}
              history={d.history?.[horizon] ?? null}
              predictions={predictions}
              horizon={horizon}
              livePrice={tick.price}
              reducedMotion={reduced}
              range={range}
              allPaths={allPaths}
              pathsTo={pathsTo}
              onHover={setHover}
            />
          ) : (
            <div className="p-4"><Pending>{d.failed.bars ? 'Price bars unavailable' : 'Loading price bars'}</Pending></div>
          )}
        </div>
        <ChartLegend horizon={horizon} sel={undefined} stub={stub} backup={drawnBackup} backupOf={backupOf} stubOf={stubOf} drawn={drawn} className="px-3 sm:px-4 py-2 border-t border-ink/10" />
      </div>
    </div>,
    document.body
  );
}

// ── Broadcast (TV) window ────────────────────────────────────────────────────
function Broadcast({
  items,
  reduced,
  sample,
  now,
  xPause,
  postsFailed,
  newsFailed,
}: {
  items: FeedItem[];
  reduced: boolean;
  sample: boolean;
  now: number;
  xPause: string | null;
  postsFailed: boolean;
  newsFailed: boolean;
}) {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const n = Math.min(items.length, 12);
  useEffect(() => {
    if (reduced || paused || n < 2) return;
    const id = setInterval(() => setIdx((i) => (i + 1) % n), 7000);
    return () => clearInterval(id);
  }, [reduced, paused, n]);
  const cur = n ? items[idx % n] : null;
  const rest = items.filter((_, i) => i !== idx % n).slice(0, 5);

  return (
    <section
      className={`${PANEL} lg:col-span-4 flex flex-col min-w-0`}
      aria-labelledby="pd-tv"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <PanelHead
        title="On air · X + news"
        sample={sample}
        right={
          <span className="small-caps text-[9px] tracking-[0.2em] text-muted tabular-nums">
            {n ? `${(idx % n) + 1}/${n}` : ''}
          </span>
        }
      />
      <h2 id="pd-tv" className="sr-only">Newest posts and headlines</h2>
      {xPause && (
        <div role="status" className="px-4 py-2 border-b border-dashed border-ink/30 bg-ink/[0.04] flex items-baseline gap-2 text-[12px] text-muted">
          <span className="small-caps text-[9px] tracking-[0.2em] px-1.5 py-0.5 border border-ink/40 text-ink whitespace-nowrap">X feed</span>
          <span className="first-letter:uppercase">{xPause}. New X posts resume when the feed restarts; headlines keep updating.</span>
        </div>
      )}
      {(postsFailed || newsFailed) && !(postsFailed && newsFailed && !n) && (
        <div role="status" className="px-4 py-2 border-b border-dashed border-ink/30 flex items-baseline gap-2 text-[12px] text-muted">
          <span className="small-caps text-[9px] tracking-[0.2em] px-1.5 py-0.5 border border-ink/40 text-ink whitespace-nowrap">Unavailable</span>
          <span>
            {postsFailed && newsFailed
              ? 'X posts and headlines failed to refresh; showing the last items that loaded.'
              : postsFailed
                ? 'X posts are unavailable right now; headlines keep updating.'
                : 'Headlines are unavailable right now; X posts keep updating.'}
          </span>
        </div>
      )}
      <div className="relative pd-scan border-b border-ink/10 min-h-[176px] flex flex-col">
        {cur ? (
          <div key={`${idx}-${cur.at}`} className="pd-in p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center gap-2 small-caps text-[9px] tracking-[0.2em]">
              <span className="px-1.5 py-0.5 bg-ink text-paper">{cur.kind === 'x' ? 'On X' : 'Wire'}</span>
              <span className="text-muted truncate">{cur.meta}</span>
              <span className="text-muted ml-auto tabular-nums whitespace-nowrap">{fmtAgo(cur.at, now)}</span>
            </div>
            <p className="mt-3 font-display text-[18px] sm:text-[20px] leading-snug text-ink text-balance">{cur.text}</p>
            <div className="mt-auto pt-3 flex items-center justify-between gap-3">
              {cur.url ? (
                <a href={cur.url} target="_blank" rel="noopener noreferrer" className="small-caps text-[10px] tracking-[0.2em] text-ink underline underline-offset-4 py-2 -my-2">
                  {cur.kind === 'x' ? 'View on X ↗' : `Read on ${cur.meta} ↗`}
                </a>
              ) : (
                <span className="small-caps text-[9px] tracking-[0.2em] text-muted">{sample ? 'Sample item · no link' : 'No link'}</span>
              )}
              <div className="flex gap-1">
                <button type="button" aria-label="Previous item" onClick={() => setIdx((i) => (i - 1 + n) % n)} className="w-11 h-11 sm:w-9 sm:h-9 border border-ink/25 hover:border-ink text-ink font-mono text-[12px]">‹</button>
                <button type="button" aria-label="Next item" onClick={() => setIdx((i) => (i + 1) % n)} className="w-11 h-11 sm:w-9 sm:h-9 border border-ink/25 hover:border-ink text-ink font-mono text-[12px]">›</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4"><Pending>{postsFailed && newsFailed ? 'Feed unavailable' : 'Feed pending'}</Pending></div>
        )}
      </div>
      <ul className="divide-y divide-ink/10 flex-1">
        {rest.map((it, i) => (
          <li key={`${it.at}-${i}`} className="px-4 py-2.5 flex gap-3 items-baseline min-w-0">
            <span className="small-caps text-[9px] tracking-[0.16em] text-muted w-8 shrink-0">{it.kind === 'x' ? 'X' : 'News'}</span>
            <span className="text-[12px] text-ink leading-snug flex-1 min-w-0 line-clamp-2">
              {it.url ? (
                <a href={it.url} target="_blank" rel="noopener noreferrer" className="hover:underline underline-offset-2">
                  {it.text}
                  <span className="sr-only">{it.kind === 'x' ? ' (view on X)' : ` (${it.meta})`}</span>
                </a>
              ) : (
                it.text
              )}
            </span>
            <span className="font-mono text-[10px] text-muted tabular-nums whitespace-nowrap">{fmtClock(it.at)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Track record ─────────────────────────────────────────────────────────────
// What each past call said, what happened, and whether it hit; then the same calls as a
// rolling hit rate (against a coin flip and "always up") and a calibration check ("did the
// 60% calls hit about 60% of the time?", 538-style, with the count behind every bucket).

const RESULT_CHIP = 'inline-flex items-center gap-1.5 font-mono text-[11px] whitespace-nowrap';

function HitMark({ hit }: { hit: boolean }) {
  // Shape plus word, so the result never rests on colour alone.
  return (
    <span className={`${RESULT_CHIP} ${hit ? 'text-ink' : 'text-muted'}`}>
      <svg aria-hidden viewBox="0 0 10 10" className="w-2.5 h-2.5">
        {hit ? <circle cx="5" cy="5" r="4" fill="currentColor" /> : <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.4" />}
      </svg>
      {hit ? 'Hit' : 'Miss'}
    </span>
  );
}

function StatCell({ k, v, sub, first = false }: { k: string; v: ReactNode; sub?: ReactNode; first?: boolean }) {
  return (
    <div className={`px-3 sm:px-4 py-3 min-w-0 ${first ? '' : 'border-l border-ink/10'}`}>
      <dt className="small-caps text-[10px] tracking-[0.14em] text-muted">{k}</dt>
      <dd className="font-mono font-bold text-[20px] sm:text-[24px] leading-none text-ink tabular-nums mt-2">{v}</dd>
      {sub && <dd className="mt-1.5 font-mono text-[10px] sm:text-[11px] text-muted leading-snug">{sub}</dd>}
    </div>
  );
}

/** Rolling hit rate as a line on 0–100%, with the coin flip and the always-up baseline. */
function RollingChart({ pts, alwaysUp, heldOut }: { pts: { t: number; rate: number }[]; alwaysUp: number | null; heldOut: number | null }) {
  if (pts.length < 2) return null;
  const W = 300;
  const H = 90;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * W);
  const [lo, hi] = rollingScale(pts.map((p) => p.rate), [alwaysUp, heldOut]);
  const y = (v: number) => H - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * H;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.rate).toFixed(1)}`).join('');
  const ref = (v: number, cls: string, dash?: string) => <line x1={0} x2={W} y1={y(v)} y2={y(v)} className={cls} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-[90px] block" aria-hidden>
        {ref(0.5, 'stroke-[rgb(var(--color-ink)/0.45)]', '2 3')}
        {alwaysUp != null && ref(alwaysUp, 'stroke-[rgb(var(--color-ink)/0.3)]', '6 4')}
        {heldOut != null && ref(heldOut, 'stroke-[rgb(var(--color-ink)/0.3)]', '1 2')}
        <path d={d} fill="none" className="stroke-[rgb(var(--color-ink))]" strokeWidth={1.75} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="absolute right-0 top-0 font-mono text-[10px] text-muted">{Math.round(hi * 100)}%</div>
      <div className="absolute right-0 bottom-0 font-mono text-[10px] text-muted">{Math.round(lo * 100)}%</div>
    </div>
  );
}

/** Reliability chart: stated chance (x) against how often it hit (y). On the diagonal =
 *  calibrated; below = overconfident. Thin buckets (n < 10) are drawn hollow. */
function CalibrationChart({ bins }: { bins: CalBin[] }) {
  const S = 120;
  const x0 = 0.5;
  const x1 = Math.max(0.75, ...bins.map((b) => b.said + 0.03));
  const y0 = 0.2;
  const y1 = 1;
  const X = (v: number) => ((Math.min(x1, Math.max(x0, v)) - x0) / (x1 - x0)) * S;
  const Y = (v: number) => S - ((Math.min(y1, Math.max(y0, v)) - y0) / (y1 - y0)) * S;
  const maxN = Math.max(1, ...bins.map((b) => b.n));
  return (
    <svg viewBox={`-20 -6 ${S + 28} ${S + 22}`} className="w-full max-w-[220px] h-auto block" aria-hidden>
      <rect x={0} y={0} width={S} height={S} fill="none" className="stroke-[rgb(var(--color-ink)/0.15)]" />
      <line x1={X(x0)} y1={Y(x0)} x2={X(x1)} y2={Y(x1)} className="stroke-[rgb(var(--color-ink)/0.45)]" strokeDasharray="3 3" />
      <line x1={0} x2={S} y1={Y(0.5)} y2={Y(0.5)} className="stroke-[rgb(var(--color-ink)/0.12)]" />
      {bins.map((b) => {
        const r = 2.5 + 4.5 * Math.sqrt(b.n / maxN);
        const thin = b.n < 10;
        return (
          <g key={`${b.lo}|${b.said}`}>
            {b.ci ? (
              <line x1={X(b.said)} x2={X(b.said)} y1={Y(b.ci[0])} y2={Y(b.ci[1])} className="stroke-[rgb(var(--color-ink)/0.35)]" />
            ) : (
              <line x1={X(b.said)} x2={X(b.said)} y1={Y(b.said)} y2={Y(b.happened)} className="stroke-[rgb(var(--color-ink)/0.35)]" />
            )}
            <circle cx={X(b.said)} cy={Y(b.happened)} r={r} className={thin ? 'fill-none stroke-[rgb(var(--color-ink))]' : 'fill-[rgb(var(--color-ink))]'} strokeWidth={1.2} />
          </g>
        );
      })}
      <text x={0} y={S + 12} className="fill-[rgb(var(--color-muted))] font-mono" fontSize={7}>{Math.round(x0 * 100)}%</text>
      <text x={S} y={S + 12} textAnchor="end" className="fill-[rgb(var(--color-muted))] font-mono" fontSize={7}>{Math.round(x1 * 100)}%</text>
      <text x={S / 2} y={S + 12} textAnchor="middle" className="fill-[rgb(var(--color-muted))] font-mono" fontSize={7}>said</text>
      <text x={-4} y={Y(0.5) + 2} textAnchor="end" className="fill-[rgb(var(--color-muted))] font-mono" fontSize={7}>50</text>
      <text x={-4} y={Y(1) + 6} textAnchor="end" className="fill-[rgb(var(--color-muted))] font-mono" fontSize={7}>100</text>
    </svg>
  );
}

const LOG_STEP = 8;

/** Newest first: what each call said, what happened, hit or miss, inside the band or not. */
function CallLog({ rows, horizon, now, period, replay, probOnly = false }: { rows: HistoryRow[]; horizon: Horizon; now: number; period: string; replay: boolean; probOnly?: boolean }) {
  const [shown, setShown] = useState(LOG_STEP);
  useEffect(() => setShown(LOG_STEP), [horizon]);
  const all = [...rows].sort((a, b) => Date.parse(b.made_at) - Date.parse(a.made_at));
  const list = all.slice(0, shown);
  if (!all.length) return null;
  return (
    <div className="border-t border-ink/10">
      <div className="px-3 sm:px-4 pt-3 pb-1 flex items-baseline justify-between gap-3">
        <h3 className="small-caps text-[10px] tracking-[0.18em] text-ink">Every {replay ? 'replayed ' : ''}{horizon} call, newest first</h3>
        <span className="font-mono text-[10px] text-muted">{fmtNum(all.length)} {replay ? `replayed · ${period}` : `in the ${period}`}</span>
      </div>
      <div className="overflow-x-auto overscroll-x-contain">
        <table className="w-full font-mono text-[11px] sm:text-[12px] tabular-nums">
          <caption className="sr-only">{replay ? `Replayed ${horizon} calls (${REPLAY_LABEL})` : `Past ${horizon} calls`}: what each said, what happened, and whether it hit{probOnly ? '' : ' and landed inside its band'}</caption>
          <thead>
            <tr className="text-muted text-left">
              {(probOnly ? ['Made', 'Said', 'Happened', 'Direction'] : ['Made', 'Said', 'Happened', 'Direction', 'Range']).map((h, i) => (
                <th key={h} scope="col" className={`small-caps text-[10px] tracking-[0.12em] font-medium px-3 sm:px-4 py-2 whitespace-nowrap ${i ? '' : 'sticky left-0 bg-canvas'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/10">
            {list.map((r) => {
              const stub = isPlaceholderCall(r, null);
              const backup = !stub && isFallbackCall(r, null);
              const ch = stub ? null : chanceOf(r.p_up, probOnly);
              const move = r.actual_price != null && r.base_price ? r.actual_price / r.base_price - 1 : null;
              const due = Date.parse(r.target_time) - now;
              const band = inBandOf(r);
              return (
                <tr key={`${r.made_at}|${r.target_time}`} className={stub ? 'pd-stub' : ''}>
                  <th scope="row" className="text-left font-normal px-3 sm:px-4 py-2 text-muted whitespace-nowrap sticky left-0 bg-canvas">
                    {fmtDay(r.made_at)} {fmtClock(r.made_at)}
                    {replay && <> <ReplayTag small /></>}
                  </th>
                  <td className="px-3 sm:px-4 py-2 whitespace-nowrap">
                    {stub ? (
                      <StubTag />
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <span className={ch && ch.dir && !isBaseRateModel(r.model) ? (ch.dir > 0 ? 'pd-up' : 'pd-down') : 'text-muted'}>
                          {ch ? (ch.dir ? `${ch.dir > 0 ? 'Up' : 'Down'} ${ch.txt}%` : '50/50') : '—'}
                        </span>
                        {r.pred_price != null && <Px value={r.pred_price} className="text-ink" />}
                        {isBaseRateModel(r.model) && <BaseRateTag />}
                        {backup && <BackupTag title={modelChip('fallback', r.fallback_reason, r.model_version)?.title ?? 'Backup model'} />}
                      </span>
                    )}
                  </td>
                  <td className="px-3 sm:px-4 py-2 whitespace-nowrap">
                    {r.actual_price != null ? (
                      <span className="inline-flex items-center gap-2">
                        <Px value={r.actual_price} className="text-ink" />
                        {move != null && <Delta v={move} />}
                      </span>
                    ) : (
                      <span className="text-muted">{stub ? (due > 0 ? `outcome in ${fmtLeft(due)}` : 'waiting for the price') : due > 0 ? `scores in ${fmtLeft(due)}` : 'waiting to be scored'}</span>
                    )}
                  </td>
                  <td className="px-3 sm:px-4 py-2">{stub ? <span className="text-muted">not scored</span> : isDeadRow(r) ? <span className="text-muted" title="The price stayed within one price step, so there was no direction to score">flat (within 1 price step)</span> : calledDir(r) === 0 ? <span className="text-muted">no direction</span> : r.outcome === 'flat' ? <span className="text-muted" title="The price didn't move, so there was no direction to be right about">flat · not scored</span> : r.hit == null ? <span className="text-muted">—</span> : <HitMark hit={r.hit} />}</td>
                  {!probOnly && (
                    <td className="px-3 sm:px-4 py-2 whitespace-nowrap">
                      {stub || band == null ? <span className="text-muted">—</span> : <span className={band ? 'text-ink' : 'text-muted'}>{band ? 'Inside' : 'Outside'}</span>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {all.length > LOG_STEP && (
        <div className="px-3 sm:px-4 py-2 border-t border-ink/10">
          <button
            type="button"
            onClick={() => setShown((n) => (n >= all.length ? LOG_STEP : Math.min(all.length, n + LOG_STEP * 3)))}
            className="font-mono text-[11px] text-ink underline underline-offset-4 decoration-ink/40 hover:decoration-ink min-h-[44px] sm:min-h-[32px]"
          >
            {shown >= all.length ? 'Show fewer' : `Show ${Math.min(all.length - shown, LOG_STEP * 3)} more`}
          </button>
        </div>
      )}
    </div>
  );
}

/** Every horizon at once: the forward test against the live baselines and the held-out score. */
function HorizonTrackTable({ history, scorecard, horizon, setHorizon, bt, replay }: { history: Partial<Record<string, HistoryRow[]>> | null; scorecard: Scorecard | null; horizon: Horizon; setHorizon: (h: Horizon) => void; bt: BacktestHorizon[]; replay: boolean }) {
  const live = !!scorecard && scorecard.status !== 'pending';
  const period = replay
    ? `replayed, last ${scorecard?.days ?? REPLAY_DAYS} days`
    : live && scorecard?.days ? `last ${scorecard.days} days (live scorecard)` : `last ${LIVE_HISTORY_DAYS} days`;
  const list = useHorizonNav().group.horizons;
  const meta = useCoin().horizonMeta;
  const probs = list.map((h) => isProbabilityOnly(h, meta));
  // Probability-only groups (Minutes) have no range and compare against climatology.
  const allProb = list.length > 0 && probs.every(Boolean);
  const stats = list.map((h, i) => trackStats(scorecard, h, history?.[h] ?? [], probs[i]));
  // Family S rows state their own period; when they agree, the heading uses it.
  const rowDays = [...new Set(stats.map((s) => (s.source === 'scorecard' ? s.short?.days ?? null : null)))];
  const shortPeriod = !replay && live && allProb && rowDays.length === 1 && rowDays[0] != null ? `last ${rowDays[0]} days (live scorecard)` : null;
  // Rows (or calibration) the scorecard doesn't cover come from /history's 7 days: mark them.
  const mark = (s: TrackStats, part: 'rates' | 'cal') => live && (part === 'rates' ? s.source === 'history' : s.binsSource === 'history');
  const anyMark = stats.some((s) => mark(s, 'rates') || mark(s, 'cal'));
  return (
    <div className="border-t border-ink/10">
      <h3 className="px-3 sm:px-4 pt-3 pb-1 small-caps text-[10px] tracking-[0.18em] text-ink">
        Every horizon · <span className="text-muted">{shortPeriod ?? period}</span>
      </h3>
      <div className="overflow-x-auto overscroll-x-contain">
      <table className="w-full font-mono text-[11px] sm:text-[12px] tabular-nums">
        <caption className="sr-only">{replay ? 'Replayed calls' : 'Live calls'} by horizon, {shortPeriod ?? period}: {allProb ? 'hit rate, log-loss skill against climatology' : 'hit rate against the best baseline, inside-range rate'}, calibration and the held-out test score</caption>
        <thead>
          <tr className="text-muted">
            {[
              ['Horizon', 'left'],
              ['Scored', 'right'],
              ['Hit rate', 'right'],
              [allProb ? 'Skill vs climatology' : 'Best baseline', 'right'],
              ...(allProb ? [] : [['Inside range', 'right']]),
              ['Calibration', 'left'],
              ['Held-out test', 'right'],
            ].map(([h, al], i) => (
              <th key={h} scope="col" className={`small-caps text-[10px] tracking-[0.12em] font-medium px-3 sm:px-4 py-2 whitespace-nowrap ${al === 'left' ? 'text-left' : 'text-right'} ${i ? '' : 'sticky left-0 bg-canvas'}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-ink/10">
          {list.map((h, i) => {
            const s = stats[i];
            const top = topBaseline(s);
            const cal = calibrationVerdict(s.bins);
            const held = bt.find((b) => b.horizon === h);
            const sel = h === horizon;
            return (
              <tr key={h} className={sel ? 'bg-ink/[0.05]' : ''}>
                <th scope="row" className={`text-left px-3 sm:px-4 py-1.5 sticky left-0 ${sel ? 'bg-[rgb(30,30,29)]' : 'bg-canvas'}`}>
                  <span className="inline-flex items-center gap-2">
                    <button type="button" onClick={() => setHorizon(h)} aria-pressed={sel} className={`font-display font-bold text-[13px] min-h-[32px] ${sel ? 'text-ink underline underline-offset-4' : 'text-ink/80 hover:text-ink'}`}>{h}</button>
                    {replay && <ReplayTag small />}
                  </span>
                </th>
                <td className="text-right px-3 sm:px-4 py-1.5 text-muted">{fmtNum(s.n)}{mark(s, 'rates') && <sup aria-label={replay ? 'from the replayed calls' : `from the last ${LIVE_HISTORY_DAYS} days`}>†</sup>}</td>
                {s.status === 'warming_up' ? (
                  <td colSpan={2} className="text-right px-3 sm:px-4 py-1.5 text-muted whitespace-nowrap">{s.short ? shortWarmingCell(s) : warmingCell(s)}</td>
                ) : (
                  <>
                    <td className={`text-right px-3 sm:px-4 py-1.5 ${s.hitRate != null && s.hitRate > top.rate ? 'text-ink font-bold' : 'text-ink'}`}>{fmtRate(s.hitRate, 0)}</td>
                    <td className="text-right px-3 sm:px-4 py-1.5 text-muted whitespace-nowrap">{s.short ? `${fmtSkill(s.short.skill)} climatology` : `${fmtRate(top.rate, 0)} ${top.label}`}</td>
                  </>
                )}
                {!allProb && <td className="text-right px-3 sm:px-4 py-1.5 text-muted">{probs[i] ? '—' : fmtRate(s.inBand, 0)}</td>}
                <td className="text-left px-3 sm:px-4 py-1.5 text-muted whitespace-nowrap">{s.status === 'warming_up' ? '—' : cal.kind === 'few' ? 'too few calls' : cal.kind === 'ok' ? 'about right' : cal.kind === 'over' ? 'overconfident' : cal.kind === 'mixed' ? 'mixed' : 'underconfident'}{mark(s, 'cal') && !mark(s, 'rates') && <sup aria-label={replay ? 'from the replayed calls' : `from the last ${LIVE_HISTORY_DAYS} days`}>†</sup>}</td>
                <td className="text-right px-3 sm:px-4 py-1.5 text-muted">{fmtRate(held?.model_acc, 0)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {replay && !allProb && (
        <p className="px-3 sm:px-4 py-2 border-t border-ink/10 text-[11px] text-muted">
          Replayed inside-range rates cover only the replayed calls that had a range ({stats.map((s, i) => `${list[i]} ${s.nBand != null ? fmtNum(s.nBand) : '—'}`).join(' · ')}).
        </p>
      )}
      {anyMark && (
        <p className="px-3 sm:px-4 py-2 border-t border-ink/10 text-[11px] text-muted">
          {replay ? '† Not in the replayed scorecard, so computed from the replayed calls loaded for that horizon.' : `† Not in the live scorecard yet, so computed from the last ${allProb ? SHORT_HISTORY_DAYS : LIVE_HISTORY_DAYS} days of calls.`}
        </p>
      )}
    </div>
  );
}

function ReplayTag({ small }: { small?: boolean }) {
  return (
    <span className={`small-caps ${small ? 'text-[8px] px-1' : 'text-[9px] px-1.5'} tracking-[0.16em] py-0.5 border border-ink/60 text-ink whitespace-nowrap`} title={REPLAY_LABEL}>
      Replayed
    </span>
  );
}

function SourceToggle({ value, onChange }: { value: TrackSource; onChange: (s: TrackSource) => void }) {
  const opts: { id: TrackSource; label: string; title: string }[] = [
    { id: 'live', label: 'Live', title: 'Calls made in real time, scored as they mature' },
    { id: 'replay', label: 'Replayed', title: REPLAY_LABEL },
  ];
  return (
    <div role="group" aria-label="Which track record" className="flex border border-ink/25">
      {opts.map((o, i) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          title={o.title}
          className={`font-mono text-[11px] px-3 min-h-[44px] sm:min-h-[30px] whitespace-nowrap transition-colors ${
            value === o.id ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
          } ${i ? 'border-l border-ink/25' : ''}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function TrackRecord({
  rows: liveRows,
  history: liveHistory,
  scorecard: liveSc,
  failed: liveFailed,
  replay: rp,
  src,
  setSrc,
  horizon,
  setHorizon,
  sample,
  now,
  bt,
  firstAt = null,
}: {
  firstAt?: string | null;
  rows: HistoryRow[] | null;
  history: Record<string, HistoryRow[]> | null;
  scorecard: Scorecard | null;
  failed: boolean;
  replay: ReplayData;
  src: TrackSource;
  setSrc: (s: TrackSource) => void;
  horizon: Horizon;
  setHorizon: (h: Horizon) => void;
  sample: boolean;
  now: number;
  bt: BacktestHorizon[];
}) {
  // Live and Replayed never mix: every number, chart and row below comes from one record,
  // and every replayed one says so. Replay never feeds the badge, forecast or main chart.
  const isReplay = src === 'replay';
  // Live days horizons fetch a longer /history window so a call made a week ago is still there when it matures.
  // Sample data only builds calls from the last LIVE_HISTORY_DAYS, so label it that way.
  const meta = useCoin().horizonMeta;
  // Family S (minutes): probability only, so no range, and /history is capped at 2 days.
  const probOnly = isProbabilityOnly(horizon, meta);
  const liveDays = sample ? LIVE_HISTORY_DAYS : liveHistoryDays(horizon, LIVE_HISTORY_DAYS, meta);
  const rows = isReplay ? rp.history[horizon] ?? null : liveRows;
  const history = isReplay ? rp.history : liveHistory;
  const scorecard = isReplay ? rp.scorecard : liveSc;
  const failed = isReplay ? !!rp.failed.history[horizon] : liveFailed;
  const spanIso = isReplay ? recordSpan(rp.scorecard) : null;
  const span = spanIso ? fmtSpan(spanIso[0], spanIso[1]) : null;
  const liveWaiting = liveSc?.status === 'pending' || liveSc?.status === 'warming_up';
  // `failed` is per horizon: this horizon's last /history request failed.
  // Placeholder rows (is_stub / gbm_error) are listed but never counted as model accuracy.
  // Rates come from the server scorecard when it has this horizon, else from /history.
  const t = useMemo(() => trackStats(scorecard, horizon, rows, probOnly), [scorecard, horizon, rows, probOnly]);
  const short = t.short ?? null;
  const stub = (rows ?? []).some((r) => isPlaceholderCall(r, null));
  const scored = (rows ?? []).filter((r) => r.hit != null).length;
  const cal = calibrationVerdict(t.bins);
  const held = bt.find((b) => b.horizon === horizon)?.model_acc ?? null;
  // A Family S row states its own period (e.g. 7 days inside a 30-day scorecard).
  const days = t.source === 'scorecard' && short?.days ? short.days : t.source === 'scorecard' && scorecard?.days ? scorecard.days : isReplay ? REPLAY_DAYS : liveDays;
  const logDays = isReplay ? scorecard?.days ?? REPLAY_DAYS : liveDays;
  // The rates can cover the scorecard's window (e.g. 30 days) while the chart and call log
  // show /history's 7 days, so each part states its own period.
  const warming = !isReplay && t.status === 'warming_up';
  const lead =
    t.nScored === 0 || t.hitRate == null
      ? null
      : isReplay
        ? `Replayed: right on direction ${fmtRate(t.hitRate, 0)} of the time over ${fmtNum(t.nScored)} scored ${horizon} calls, ${span ?? `last ${days} days`}`
        : `Right on direction ${fmtRate(t.hitRate, 0)} of the time over ${fmtNum(t.nScored)} scored ${horizon} calls in the last ${days} days`;
  const warmLead = warming ? (short ? shortWarmingLead(t, horizon) : warmingLead(t, horizon)) : null;
  // Days of data so far against the floor the scorecard will need (Family S).
  const dayProgress = short?.nDays != null ? Math.max(0, Math.min(1, short.nDays / Math.max(1, short.minDays))) : null;
  const pending = !isReplay && liveSc?.status === 'pending';
  // The chart already draws the coin-flip line; this adds the strongest live baseline above it.
  const topLive = topBaseline(t);
  const lineBase = topLive.key === 'coin_flip' ? null : topLive;
  const ci = t.hitCi ? `${fmtRate(t.hitCi[0], 0)}–${fmtRate(t.hitCi[1], 0)}` : null;
  const rollingN = t.source === 'scorecard' && scorecard?.window ? scorecard.window : 20;
  return (
    <section className={`${PANEL} lg:col-span-12 min-w-0`} aria-labelledby="pd-track">
      <PanelHead title={`Track record · ${horizon}`} sample={sample} tag={isReplay ? <ReplayTag /> : null} right={<HorizonToggle value={horizon} onChange={setHorizon} id="pd-track-toggle" />} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 sm:px-4 py-2 border-b border-ink/10">
        <SourceToggle value={src} onChange={setSrc} />
        <span className="text-[11px] text-muted leading-snug max-w-[70ch]">
          {isReplay
            ? 'Made after the fact, not live. Switch to Live for calls made in real time.'
            : liveWaiting
              ? `Live is still ${liveSc?.status === 'pending' ? 'starting' : 'warming up'}. Replayed shows the same model recipe run over the last ${REPLAY_DAYS} days, a period it was not trained on.`
              : 'Live: calls made in real time and scored as they mature.'}
        </span>
      </div>
      {isReplay && (
        <p className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">{REPLAY_LABEL}</span>
          {rp.scorecard?.definitions?.replay ?? 'Replayed calls were made after the fact, not live, by a model trained before this period.'}
          {span ? ` Period: ${span}.` : ''} These are not live calls.
        </p>
      )}
      {isReplay && rp.failed.scorecard && (
        <p role="status" className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Delayed</span>
          The replayed scorecard didn't load{rp.scorecard ? '; showing the last one that did' : '; rates come from the replayed calls loaded below'}.
        </p>
      )}
      {warming && (
        <p role="status" className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Warming up</span>
          {short ? shortWarmingRule(t, horizon) : warmingRule(t)}, so no rate is shown yet. The calls below are listed as they mature.
        </p>
      )}
      {pending && !stub && (
        <p role="status" className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Scorecard pending</span>
          The live scorecard starts when the model's first calls mature.
        </p>
      )}
      {stub && (
        <p className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Model: placeholder</span>
          Some calls below are placeholder values, not a model's; they are listed but left out of every rate.
        </p>
      )}
      {failed && rows && (
        <p role="status" className="px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted">
          <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Delayed</span>
          The latest {horizon} history refresh failed; showing the last rows that loaded.
        </p>
      )}
      <div className="px-3 sm:px-4 pt-3 pb-3">
        <h2 id="pd-track" className="font-display font-bold text-[20px] sm:text-[24px] leading-tight text-ink text-balance">
          {warmLead ?? lead ?? (t.n > 0 && !warming ? `${fmtNum(t.n)} matured ${horizon} calls, none with a direction to score yet` : `No scored ${horizon} calls yet`)}
        </h2>
        {warming && dayProgress != null && short && (
          <div className="mt-2 flex items-center gap-3 max-w-[360px]" role="progressbar" aria-label={`${horizon} scorecard warm-up`} aria-valuemin={0} aria-valuemax={short.minDays} aria-valuenow={short.nDays ?? 0} aria-valuetext={`${fmtNum(short.nDays)} of ${fmtNum(short.minDays)} days`}>
            <div className="flex-1 h-1.5 bg-ink/10 rounded-full overflow-hidden"><div className="h-full bg-ink/70" style={{ width: `${dayProgress * 100}%` }} /></div>
          </div>
        )}
        {lead && !warming && (
          <p className="mt-1 text-[13px] text-muted max-w-[70ch]">
            {short ? shortSkillText(short) ?? 'No skill figure vs always-guessing-the-usual-mix (climatology) yet.' : beatsText(t)}{' '}
            {isReplay
              ? 'Replayed calls were made after the fact by a model trained before this period; they are not live calls.'
              : t.nScored < MIN_CAL_N ? 'Few calls so far, so this can swing a lot.' : 'Live calls are a small sample next to the held-out test below.'}
          </p>
        )}
      </div>
      <dl className="grid grid-cols-3 border-y border-ink/10">
        <StatCell
          first
          k={isReplay ? 'Replayed hit rate' : 'Direction hit rate'}
          v={fmtRate(t.hitRate, 0)}
          sub={
            <>
              {warming ? (
                <span className="block">warming up, no rate yet</span>
              ) : (
                <>
                  {ci && <span className="block" title="95% interval, sized on independent (non-overlapping) calls">likely between {ci}</span>}
                  {short ? (
                    <span>{short.climatologyPUp != null ? `the usual mix is ${fmtRate(short.climatologyPUp, 0)} up` : 'no interval yet'}</span>
                  ) : (
                    <span>coin flip 50%{t.baselines.map((b) => ` · ${b.label} ${fmtRate(b.rate, 0)}`).join('')}</span>
                  )}
                </>
              )}
            </>
          }
        />
        {short ? (
          // Probability-only calls have no range; their bar is climatology, on log loss.
          <StatCell
            k="Skill vs climatology"
            v={warming ? '—' : fmtSkill(short.skill)}
            sub={
              <>
                <span className="block">{warming ? 'warming up, no figure yet' : short.skillCi ? `likely between ${fmtSkill(short.skillCi[0])} and ${fmtSkill(short.skillCi[1])}` : 'no interval yet'}</span>
                <span>log loss vs always-guessing-the-usual-mix</span>
              </>
            }
          />
        ) : (
        <StatCell
          k={isReplay ? 'Replayed inside range' : 'Inside the range'}
          v={fmtRate(t.inBand, 0)}
          sub={
            isReplay ? (
              <>
                <span className="block" title="Early replayed calls have no range: the sentiment data it needs didn't exist yet">
                  {t.nBand ? `over ${fmtNum(t.nBand)} calls with a range` : 'no replayed calls had a range'}
                </span>
                {t.bandNominal != null && <span>aims for {fmtRate(t.bandNominal, 0)}</span>}
              </>
            ) : t.bandNominal != null ? `aims for ${fmtRate(t.bandNominal, 0)}` : 'outcome landed in the band'
          }
        />
        )}
        <StatCell
          k={`${isReplay ? 'Replayed ' : ''}${t.source === 'scorecard' ? (isReplay ? 'matured' : 'Matured') : isReplay ? 'scored' : 'Scored'} calls`}
          v={fmtNum(t.n)}
          sub={
            <>
              {t.nIndependent != null && <span className="block">{fmtNum(t.nIndependent)} independent</span>}
              {t.nNoCall || t.nFlat ? (
                <span className="block" title="Left out of the hit rate: calls at exactly 50/50, and outcomes where the price didn't move">
                  {[t.nNoCall ? `${fmtNum(t.nNoCall)} at 50/50` : null, t.nFlat ? `${fmtNum(t.nFlat)} flat` : null].filter(Boolean).join(' · ')} left out
                </span>
              ) : null}
              {t.nFallback ? <span className="block">{fmtNum(t.nFallback)} from the backup model</span> : null}
              {short?.nDead ? (
                <span className="block" title="The price stayed within one price step, so there was no direction to score; left out of every rate">
                  {fmtNum(short.nDead)} flat (within 1 price step) left out
                </span>
              ) : null}
              {short && (short.nLate || short.nUnfillable) ? (
                <span className="block">{[short.nLate ? `${fmtNum(short.nLate)} late` : null, short.nUnfillable ? `${fmtNum(short.nUnfillable)} unfillable` : null].filter(Boolean).join(' · ')}</span>
              ) : null}
              {short?.nDays != null && !warming ? <span className="block">{fmtNum(short.nDays)} of {fmtNum(short.minDays)} days of data</span> : null}
              <span>{held != null ? `held-out test ${fmtRate(held, 0)}` : 'placeholders excluded'}</span>
            </>
          }
        />
      </dl>
      <div className="grid lg:grid-cols-12">
        <div className="lg:col-span-8 min-w-0 lg:border-r border-ink/10">
          {rows && scored ? (
            <div className="relative h-[220px] sm:h-[260px] p-1">
              <TrackRecordChart rows={rows} resetKey={`${src}|${horizon}`} />
              {isReplay && (
                <span aria-hidden className="pointer-events-none absolute left-3 top-2 z-10 small-caps text-[10px] tracking-[0.2em] px-1.5 py-0.5 border border-ink/60 bg-canvas/90 text-ink">
                  Replayed
                </span>
              )}
            </div>
          ) : (
            <div className="p-4">
              <Pending>{emptyTrackText(rows, now, horizon, failed, isReplay ? null : firstAt)}</Pending>
            </div>
          )}
          <div className="px-4 py-2 border-t border-ink/10 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[10px] text-muted">
            <span className="text-ink/80">{isReplay ? `Replayed · ${span ?? `last ${logDays} days`}` : `Last ${liveDays} days`}</span>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-0.5 bg-ink" />Realized</span>
            {(rows ?? []).some((r) => r.hit != null && !isPlaceholderCall(r, null)) ? (
              <>
                {!probOnly && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dashed border-ink/60" />Predicted</span>}
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 rounded-full bg-ink" />Hit</span>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 bg-ink/40" />Miss</span>
              </>
            ) : (
              <span>Placeholder calls are not plotted as predictions</span>
            )}
          </div>
          {t.rolling.length >= 2 && (
            <div className="px-3 sm:px-4 py-3 border-t border-ink/10">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-2">
                <h3 className="small-caps text-[10px] tracking-[0.18em] text-ink">Rolling hit rate · last {rollingN} {isReplay ? 'replayed ' : ''}calls</h3>
                <span className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] text-muted">
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-0.5 bg-ink" />Model {fmtRate(t.rolling[t.rolling.length - 1].rate, 0)} now</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dotted border-ink/60" />Coin flip</span>
                  {lineBase && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dashed border-ink/40" />{lineBase.label[0].toUpperCase() + lineBase.label.slice(1)}</span>}
                </span>
              </div>
              <RollingChart pts={t.rolling} alwaysUp={lineBase?.rate ?? null} heldOut={null} />
            </div>
          )}
        </div>
        <div className="lg:col-span-4 min-w-0 px-3 sm:px-4 py-3 border-t lg:border-t-0 border-ink/10">
          <h3 className="small-caps text-[10px] tracking-[0.18em] text-ink">Calibration · {isReplay ? 'replayed · ' : ''}did its chances come true?</h3>
          <p className="mt-2 text-[13px] text-ink leading-snug">{cal.text}.</p>
          {t.bins.length > 0 && (
            <>
              <div className="mt-3 grid grid-cols-[minmax(0,160px)_1fr] sm:grid-cols-[minmax(0,220px)_1fr] lg:grid-cols-1 xl:grid-cols-[minmax(0,180px)_1fr] gap-4 items-start">
                <CalibrationChart bins={t.bins} />
                <table className="font-mono text-[11px] tabular-nums w-full">
                  <caption className="sr-only">Calibration buckets: the chance stated, how often those calls hit, and how many calls</caption>
                  <thead>
                    <tr className="text-muted text-right">
                      <th scope="col" className="small-caps text-[10px] tracking-[0.1em] font-medium text-left py-1">Said</th>
                      <th scope="col" className="small-caps text-[10px] tracking-[0.1em] font-medium py-1 pl-2">Hit</th>
                      <th scope="col" className="small-caps text-[10px] tracking-[0.1em] font-medium py-1 pl-2">Calls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/10">
                    {t.bins.map((b) => (
                      <tr key={`${b.lo}|${b.said}`} className="text-right">
                        <th scope="row" className="text-left font-normal text-muted py-1 whitespace-nowrap">about {Math.round(b.said * 100)}%</th>
                        <td className={`py-1 pl-2 ${b.n < 10 ? 'text-muted' : 'text-ink'}`}>{fmtRate(b.happened, 0)}</td>
                        <td className="py-1 pl-2 text-muted">{fmtNum(b.n)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[11px] text-muted leading-relaxed">
                Each dot is a group of calls by the chance the model gave its direction. On the dashed diagonal, its chances came true about as often as it said; below it, less often. Hollow dots have fewer than 10 calls;{' '}
                {t.bins.every((b) => b.ci)
                  ? 'the vertical lines show the margin of error'
                  : t.bins.some((b) => b.ci)
                    ? 'the vertical lines show the margin of error where known, otherwise the gap between what it said and what happened'
                    : 'the vertical lines show the gap between what it said and what happened'}
                .{t.source === 'scorecard' && t.binsSource === 'history' ? (isReplay ? ' The replayed scorecard has no calibration for this horizon, so this uses the replayed calls.' : ` The scorecard has no calibration for this horizon, so this uses the last ${liveDays} days of calls.`) : ''}
              </p>
            </>
          )}
        </div>
      </div>
      {rows && <CallLog rows={rows} horizon={horizon} now={now} period={isReplay ? span ?? `last ${logDays} days` : `last ${logDays} days`} replay={isReplay} probOnly={probOnly} />}
      <HorizonTrackTable history={history} scorecard={scorecard} horizon={horizon} setHorizon={setHorizon} bt={bt} replay={isReplay} />
    </section>
  );
}

// ── Accuracy by horizon ──────────────────────────────────────────────────────
function WindowToggle({ windows, value, onChange }: { windows: Backtest['windows']; value: string | null; onChange: (id: string) => void }) {
  if (windows.length < 2) return null;
  return (
    <div role="group" aria-label="Backtest test window" className="flex border border-ink/25">
      {windows.map((w, i) => (
        <button
          key={w.id}
          type="button"
          aria-pressed={value === w.id}
          onClick={() => onChange(w.id)}
          title={`${w.label}: test from ${w.start}`}
          className={`font-mono text-[10px] px-2 min-h-[44px] sm:min-h-[30px] whitespace-nowrap transition-colors ${
            value === w.id ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
          } ${i ? 'border-l border-ink/25' : ''}`}
        >
          {w.id === 'gbm_2026' ? 'No LLM · 2026' : w.id === 'llm_post_release' ? 'LLM · post-release' : w.label}
        </button>
      ))}
    </div>
  );
}

const fmtAuc = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(3));

const VERDICT_TONE: Record<QualityKind, string> = {
  beats: 'bg-ink text-paper',
  noise: 'border border-ink/50 text-ink',
  mixed: 'border border-ink/50 text-ink',
  none: 'border border-ink/25 text-muted',
  few: 'border border-dashed border-ink/40 text-muted',
  unknown: 'border border-dashed border-ink/25 text-muted',
};

function VerdictChip({ kind, children }: { kind: QualityKind; children: ReactNode }) {
  return <span className={`small-caps text-[9px] tracking-[0.12em] px-1.5 py-0.5 whitespace-nowrap ${VERDICT_TONE[kind]}`}>{children}</span>;
}

/** "How good is this": the held-out backtest (backtest.json) in plain words. The live
 *  track record is the section above; this is the larger, untouched test set. */
function ModelQuality({
  d,
  rows,
  best,
  bestRaw = best,
  win,
  setWin,
  sample,
  horizon,
  setHorizon,
  callNote,
  windows: shown,
  badges,
}: {
  /** the badged horizons (horizon_meta, else the held-out rule); defaults to `best` alone */
  badges?: ReadonlySet<Horizon>;
  /** the test windows that cover the active horizon group */
  windows?: Backtest['windows'];
  d: PredictData;
  rows: BacktestHorizon[];
  best: Horizon | null;
  /** the horizon that earned the mark on the backtest, even if its live call is the base rate now */
  bestRaw?: Horizon | null;
  win: string | null;
  setWin: (id: string) => void;
  sample: boolean;
  horizon: Horizon;
  setHorizon: (h: Horizon) => void;
  /** set when the calls showing now are placeholder or backup, not the tested model */
  callNote: string | null;
}) {
  const bt = d.backtest;
  const windows = bt?.windows ?? [];
  const w = windows.find((x) => x.id === win) ?? null;
  const r = rows.find((x) => x.horizon === horizon) ?? null;
  const exOf = (x: BacktestHorizon) => extrasFor(x, bt?.extras, windows);
  // The Holm family is the horizons tested together in this window (5 for 1h–24h, 4 for days).
  const holmN = rows.length || 1;
  const nav = useHorizonNav();
  const days = nav.group.group === 'days';
  const meta = useCoin().horizonMeta;
  const isBest = (h: Horizon) => (badges ? badges.has(h) : best === h);
  // Minutes are probability-only (Family S): their held-out test arrives as families.short.
  const probGroup = nav.group.horizons.length > 0 && nav.group.horizons.every((h) => isProbabilityOnly(h, meta));
  const variants = days && bt?.variants_tried_long != null ? bt.variants_tried_long : probGroup ? bt?.variants_tried_short ?? null : bt?.variants_tried;
  const anyPriceOnlyAuc = rows.some((x) => x.price_only_auc != null);
  const anyNaiveAuc = rows.some((x) => x.naive_auc != null);
  const caveatOf = (x: BacktestHorizon) => caveatFor(x.horizon, null, bt?.extras, x, meta);
  const badgeCaveats = caveatGroups(rows.filter((x) => isBest(x.horizon)).map((x) => ({ h: x.horizon, caveat: caveatOf(x) })));
  // Family S: name every badged horizon, then each caveat only where horizon_meta attaches it.
  const beatsHs = rows.filter((x) => isBest(x.horizon) && badgeKindOf(x.horizon, meta) === 'beats').map((x) => x.horizon);
  const badgeLine = badgeNote(beatsHs, badgeCaveats.map((g) => ({ ...g, beats: badgeKindOf(g.hs[0], meta) === 'beats' })));
  const v = qualityVerdict(r, r ? exOf(r) : null, holmN);
  const read = r ? heldOutRead(r, exOf(r)) : null;
  const priceOnlyHs = rows.filter((x) => heldOutRead(x, exOf(x)).modelIsPriceOnly).map((x) => x.horizon);
  const aucs = rows.flatMap((x) => [x.model_auc, x.price_only_auc, x.naive_auc]).filter((x): x is number => x != null && Number.isFinite(x));
  const lo = Math.min(0.48, ...aucs.map((x) => x - 0.01));
  const hi = Math.max(0.58, ...aucs.map((x) => x + 0.01));
  const X = (x: number) => `${Math.max(0, Math.min(1, (x - lo) / (hi - lo))) * 100}%`;
  const start = w?.start ?? rows[0]?.test_start;
  const end = w?.end ?? rows[0]?.test_end;
  const verdicts = rows.map((x) => qualityVerdict(x, exOf(x), holmN));
  const beatsCount = verdicts.filter((x) => x.kind === 'beats').length;
  const holmFails = verdicts.filter((x) => x.kind === 'beats' && x.holmFail).length;
  const lead = !rows.length
    ? null
    : beatsCount === 0
      ? 'On the held-out test, no horizon clearly beats the simple baselines yet.'
      : `On the held-out test, the model beats both simple baselines at ${beatsCount} of ${rows.length} horizons, by small margins.${holmFails ? '*' : ''}`;
  const holmLine =
    holmFails === 0
      ? null
      : holmFails === beatsCount
        ? beatsCount === 1
          ? `*It is ${holmNote(holmN)} (Holm), so it is not marked most accurate.`
          : `*${beatsCount === 2 ? 'Neither' : 'None of them'} is significant after correcting for ${holmN} horizons (Holm), so none is marked most accurate.`
        : `*${holmFails} of them ${holmFails === 1 ? 'is' : 'are'} ${holmNote(holmN)} (Holm), so ${holmFails === 1 ? 'it is' : 'they are'} not marked most accurate.`;
  const list = (hs: string[]) => (hs.length < 2 ? hs.join('') : `${hs.slice(0, -1).join(', ')} and ${hs[hs.length - 1]}`);
  const miss = typicalMissText(r?.mae_pct, r?.naive_mae_pct);
  const brier = brierText(r?.brier_skill);

  return (
    <section className={`${PANEL} lg:col-span-12 min-w-0`} aria-labelledby="pd-acc">
      <PanelHead title="How good is this · held-out test" sample={sample} right={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <GroupTabs />
            <WindowToggle windows={shown ?? windows} value={win} onChange={setWin} />
          </div>
        } />
      {!rows.length ? (
        <div className="p-4">
          <h2 id="pd-acc" className="sr-only">How good is this model</h2>
          <Pending>{d.backtestPending ? 'Backtest not published yet' : d.failed.backtest ? 'Backtest unavailable · retrying' : d.backtest ? (probGroup ? 'Held-out results loading' : 'No results for this test window') : 'Loading backtest'}</Pending>
        </div>
      ) : (
        <>
          <div className="px-3 sm:px-4 pt-4 pb-3">
            <h2 id="pd-acc" className="font-display font-bold text-[20px] sm:text-[24px] leading-tight text-ink text-balance max-w-[48ch]">{lead}</h2>
            <p className="mt-1 text-[13px] text-muted max-w-[72ch]">
              {holmLine && <span className="block mb-1 text-ink">{holmLine}</span>}
              Calls it never saw while it was built{start && end ? `, ${fmtDay(start)} – ${fmtDay(end)}` : ''}.{w ? ` Test window: ${w.label}.` : ''} A small edge is normal for {days ? '' : 'short-term '}price moves and does not mean it will make money.
              {days && <span className="block mt-1">{daysFootnote(holmN)}</span>}
            </p>
            {badgeLine && (
              <p role="note" className="mt-2 text-[12px] text-ink border-l-2 border-ink/40 pl-2 max-w-[72ch]">
                {badgeLine}
              </p>
            )}
            {callNote && (
              <p role="note" className="mt-2 text-[12px] text-ink border-l-2 border-ink/40 pl-2 max-w-[72ch]">{callNote}</p>
            )}
          </div>
          <div className="grid lg:grid-cols-12 border-t border-ink/10">
            {/* Every horizon at a glance: model vs the two baselines on one scale. */}
            <div className="lg:col-span-7 min-w-0 lg:border-r border-ink/10">
              <div className="px-3 sm:px-4 pt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-muted">
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2.5 h-2.5 rounded-full bg-ink" />Model</span>
                {anyPriceOnlyAuc && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2.5 h-2.5 rounded-full border border-ink/70" />Price only</span>}
                {anyNaiveAuc && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-0.5 h-3 bg-ink/50" />Naive</span>}
                <span className="sm:ml-auto">Skill score (AUC) · 0.50 = coin flip</span>
              </div>
              {priceOnlyHs.length > 0 && (
                <p className="px-3 sm:px-4 pt-1 text-[11px] text-muted leading-snug">
                  {list(priceOnlyHs)} {priceOnlyHs.length > 1 ? 'use' : 'uses'} price data only, so the model is the price-only model there and is compared with a coin flip instead.
                </p>
              )}
              <ul className="py-2">
                {rows.map((x) => {
                  const xr = heldOutRead(x, exOf(x));
                  const xv = qualityVerdict(x, exOf(x), holmN);
                  const on = x.horizon === horizon;
                  return (
                    <li key={x.horizon}>
                      <button
                        type="button"
                        onClick={() => setHorizon(x.horizon)}
                        aria-pressed={on}
                        aria-label={`${x.horizon}: ${xv.short}${isBest(x.horizon) ? `, ${badgeWords(badgeKindOf(x.horizon, meta))}${caveatOf(x) ? ` (${caveatOf(x)})` : ''}` : ''}. Model AUC ${fmtAuc(x.model_auc)}${xr.modelIsPriceOnly ? ' (price data only)' : `, price-only ${fmtAuc(x.price_only_auc)}`}, naive ${fmtAuc(x.naive_auc)}`}
                        className={`w-full grid grid-cols-[40px_minmax(0,1fr)] sm:grid-cols-[44px_minmax(0,1fr)_172px] xl:grid-cols-[44px_minmax(0,1fr)_200px] items-center gap-3 px-3 sm:px-4 py-2 text-left transition-colors duration-200 ${on ? 'bg-ink/[0.07]' : 'hover:bg-ink/[0.035]'}`}
                      >
                        <span className={`font-display font-bold text-[14px] ${on ? 'text-ink underline underline-offset-4' : 'text-ink'}`}>{x.horizon}</span>
                        <span className="relative h-5 block" aria-hidden>
                          <span className="absolute inset-x-0 top-1/2 border-t border-ink/15" />
                          <span className="absolute top-0 bottom-0 border-l border-dashed border-ink/30" style={{ left: X(0.5) }} />
                          {x.naive_auc != null && <span className="absolute top-1 bottom-1 w-0.5 -ml-px bg-ink/50" style={{ left: X(x.naive_auc) }} />}
                          {x.price_only_auc != null && !xr.modelIsPriceOnly && <span className="absolute top-1/2 w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full border border-ink/70 bg-canvas" style={{ left: X(x.price_only_auc) }} />}
                          {x.model_auc != null && <span className="absolute top-1/2 w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-ink" style={{ left: X(x.model_auc) }} />}
                        </span>
                        <span className="col-start-2 sm:col-start-auto flex items-center justify-start sm:justify-end gap-1.5 -mt-1 sm:mt-0">
                          {isBest(x.horizon) && <BestTag caveat={caveatOf(x)} kind={badgeKindOf(x.horizon, meta)} />}
                          <VerdictChip kind={xv.kind}>{xv.short}</VerdictChip>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="grid grid-cols-[40px_minmax(0,1fr)] sm:grid-cols-[44px_minmax(0,1fr)_172px] xl:grid-cols-[44px_minmax(0,1fr)_200px] gap-3 px-3 sm:px-4 pb-3 font-mono text-[9px] text-muted tabular-nums" aria-hidden>
                <span />
                <span className="relative h-3 block">
                  {/* lo sits just left of the coin-flip line, so only 0.50 and the top are labelled */}
                  <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: X(0.5) }}>0.50</span>
                  <span className="absolute right-0">{hi.toFixed(2)}</span>
                </span>
                <span className="hidden sm:block" />
              </div>
            </div>
            {/* The selected horizon in plain words. */}
            <div className="lg:col-span-5 min-w-0 px-3 sm:px-4 py-3 border-t lg:border-t-0 border-ink/10" aria-live="polite">
              <div className="flex items-center gap-2">
                <h3 className="font-display font-bold text-[16px] text-ink">{horizon} calls</h3>
                <VerdictChip kind={v.kind}>{v.short}</VerdictChip>
              </div>
              <p className="mt-1.5 text-[13px] text-ink leading-snug">{v.text}</p>
              {r && (
                <dl className="mt-3 divide-y divide-ink/10 text-[13px] leading-snug">
                  <div className="py-2">
                    <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Direction</dt>
                    <dd className="mt-0.5 text-ink">
                      Right {fmtRate(r.model_acc, 1)} of the time
                      <span className="text-muted">{r.price_only_acc != null && !read?.modelIsPriceOnly ? `, price-only ${fmtRate(r.price_only_acc, 1)}` : ''}{r.naive_acc != null ? `, naive ${fmtRate(r.naive_acc, 1)}` : ''}.</span>
                    </dd>
                  </div>
                  {read && read.edges.length > 0 && (
                    <div className="py-2">
                      <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Margin of error</dt>
                      {read.edges.map((e) => (
                        <dd key={e.vs} className="mt-0.5 text-ink">{edgeText(e)}</dd>
                      ))}
                    </div>
                  )}
                  {r.band_coverage != null && (
                    <div className="py-2">
                      <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Likely range</dt>
                      <dd className="mt-0.5 text-ink">
                        Held the outcome {fmtRate(r.band_coverage, 0)} of the time <span className="text-muted">(it aims for about 80%).</span>
                      </dd>
                    </div>
                  )}
                  {miss && (
                    <div className="py-2">
                      <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Typical miss</dt>
                      <dd className="mt-0.5 text-ink">{miss}</dd>
                    </div>
                  )}
                  {brier && (
                    <div className="py-2">
                      <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Its chances</dt>
                      <dd className="mt-0.5 text-ink">{brier}</dd>
                    </div>
                  )}
                  <div className="py-2">
                    <dt className="small-caps text-[10px] tracking-[0.16em] text-muted">Sample</dt>
                    <dd className="mt-0.5 text-ink">
                      {fmtNum(r.test_n)} test calls, {r.n_eff != null ? `${fmtNum(r.n_eff)} independent` : 'independent count unknown'}
                      <span className="text-muted"> (needs {fmtNum(MIN_N_EFF)} for any claim).</span>
                    </dd>
                  </div>
                </dl>
              )}
            </div>
          </div>
          <details className="group border-t border-ink/10">
            <summary className="px-3 sm:px-4 py-2.5 cursor-pointer list-none flex items-center gap-2 small-caps text-[10px] tracking-[0.18em] text-ink hover:bg-ink/[0.035]">
              <span aria-hidden className="inline-block transition-transform duration-200 motion-reduce:transition-none group-open:rotate-90">›</span>
              All numbers
            </summary>
            <div className="overflow-x-auto overscroll-x-contain border-t border-ink/10">
              <table className="w-full font-mono text-[11px] tabular-nums">
                <caption className="sr-only">Backtest metrics by horizon for the selected test window</caption>
                <thead>
                  <tr className="text-muted">
                    {[
                      ['Horizon', 'Horizon'],
                      ['AUC', 'Model skill score; 0.5 = coin flip'],
                      ['Price AUC', 'Price-only baseline skill score'],
                      ['Naive AUC', 'Naive baseline skill score'],
                      ['Acc', 'Model direction accuracy', 'Model accuracy'],
                      ['Price', 'Price-only direction accuracy', 'Price-only accuracy'],
                      ['Naive', 'Naive direction accuracy', 'Naive accuracy'],
                      ['Range', 'Share of outcomes inside the likely range'],
                      ['Brier skill', 'Brier skill vs baseline; 0 = no better'],
                      ['Test strategy*', 'Simulated strategy return after fees in the test period; not a promise'],
                      ['Hold*', 'Buy-and-hold return in the test period'],
                      ['n', 'Test calls', 'Test calls'],
                      ['Indep.', 'Independent (non-overlapping) test windows', 'Independent windows'],
                    ].map(([h, t, sr]) => (
                      <th key={h} scope="col" title={t} abbr={sr} className="small-caps text-[10px] tracking-[0.1em] font-medium text-right first:text-left first:sticky first:left-0 first:bg-canvas px-2 sm:px-2.5 py-2 whitespace-nowrap">
                        {sr ? (
                          <>
                            <span aria-hidden>{h}</span>
                            <span className="sr-only">{sr}</span>
                          </>
                        ) : (
                          h
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/10">
                  {rows.map((x) => (
                    <tr key={x.horizon} className={isBest(x.horizon) ? 'bg-ink/[0.05]' : ''}>
                      <th scope="row" className={`text-left px-2 sm:px-2.5 py-1.5 text-ink font-medium sticky left-0 ${isBest(x.horizon) ? 'bg-[rgb(30,30,29)]' : 'bg-canvas'}`}>{x.horizon}</th>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-ink">{fmtAuc(x.model_auc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtAuc(x.price_only_auc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtAuc(x.naive_auc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-ink">{fmtRate(x.model_acc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtRate(x.price_only_acc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtRate(x.naive_acc)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-ink">{fmtRate(x.band_coverage, 0)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{x.brier_skill == null ? '—' : x.brier_skill.toFixed(3).replace('-', '−')}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtPct(x.ret_after_fees, 1)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtPct(x.ret_buy_hold, 1)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtNum(x.test_n)}</td>
                      <td className="text-right px-2 sm:px-2.5 py-1.5 text-muted">{fmtNum(x.n_eff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="px-3 sm:px-4 py-2.5 border-t border-ink/10 text-[11px] text-muted leading-relaxed">
              *Simulated on past data{bt?.fee_bps != null ? ` after ${bt.fee_bps} bps fees per trade` : ''}. Not a promise of returns and not advice.
            </p>
          </details>
          <p className="px-3 sm:px-4 py-2.5 border-t border-ink/10 text-[11px] text-muted leading-relaxed">
            {variants != null
              ? `${fmtNum(variants)} model variants were tried before this one was picked, and the best of many tries tends to look better on paper than it does live. The live track record above is the fairer check. `
              : 'The live track record above is the fairer check. '}
            {probGroup
              ? '"Beats baselines" on the minutes is fixed by the one-time read of this test, never by the live track record. It marks every minutes horizon that passed that test, so several can carry it and none is singled out as most accurate.'
              : bestRaw
              ? `"Most accurate" marks the highest skill score among horizons that beat both baselines on that score, with a log-loss edge whose 95% interval clears zero where one is published, at least ${fmtNum(MIN_N_EFF)} independent test windows, and, where a multiple-testing correction is published, still significant after it.${best ? '' : ` ${bestRaw} met that bar in the test, but its live call is the base rate right now, so it isn't marked.`}`
              : holmFails > 0 && holmFails === beatsCount
                ? `None is marked most accurate: the horizons that beat both baselines are ${holmNote(holmN)}.`
                : `No horizon beats both baselines with a log-loss edge clear of zero and at least ${fmtNum(MIN_N_EFF)} independent test windows in this window, so none is marked most accurate.`}
          </p>
        </>
      )}
    </section>
  );
}

// ── Coin switcher ────────────────────────────────────────────────────────────
/** Compact links to every coin's page plus the index; the current coin is marked. */
function CoinSwitcher({ current }: { current: CoinId }) {
  const { search } = useLocation();
  // Keep a ?mock preview across coins so layout review can hop between them.
  const keep = new URLSearchParams(search).get('mock');
  const q = keep ? `?mock=${encodeURIComponent(keep)}` : '';
  return (
    <nav aria-label="Coins" className="flex flex-wrap items-center gap-2">
      <Link to="/predict" className="small-caps text-[10px] tracking-[0.18em] text-muted hover:text-ink underline-offset-4 hover:underline min-h-[44px] sm:min-h-[30px] inline-flex items-center pr-1">
        All coins
      </Link>
      <ul className="flex border border-ink/25">
        {COIN_IDS.map((id, i) => (
          <li key={id} className={i ? 'border-l border-ink/25' : ''}>
            <Link
              to={`${coinPath(id)}${q}`}
              aria-current={id === current ? 'page' : undefined}
              title={COINS[id].name}
              className={`font-mono text-[11px] px-2.5 min-w-[44px] min-h-[44px] sm:min-h-[30px] inline-flex items-center justify-center whitespace-nowrap transition-colors ${
                id === current ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
              }`}
            >
              {COINS[id].ticker}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Thin-market warning (SafeMoon). Always on screen for that coin, whatever the data mode. */
function LiquidityNote({ coin, calls }: { coin: CoinConfig; calls: boolean }) {
  if (!coin.lowLiquidity) return null;
  return (
    <div className="px-3 sm:px-4 py-2 border-b border-dashed border-ink/40 text-[12px] text-ink" role="note">
      <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Low liquidity</span>
      {coin.lowLiquidity}. A few trades can move it a long way, so its price{calls ? ' and any call on it are' : ' is'} much less reliable than for a liquid coin.
    </div>
  );
}

/** No predict routes for this coin yet (API 404), or the API says it has no model. */
function ComingSoon({ coin, price, change24h, source }: { coin: CoinConfig; price: number | null; change24h: number | null | undefined; source: string }) {
  return (
    <div className="p-2 sm:p-3">
      <section className={`${PANEL} min-w-0`} aria-labelledby="pd-soon">
        <PanelHead title={`${coin.ticker} · model`} sample={false} />
        <div className="grid sm:grid-cols-2">
          <div className="p-4 sm:p-6 sm:border-r border-ink/10 min-w-0">
            <div className={LABEL}>Actual · last trade</div>
            <div className="mt-2 font-mono font-bold text-[40px] sm:text-[48px] leading-none tracking-tight text-ink">
              <Px value={price} sig={coin.sig} />
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[12px] text-muted">
              {change24h != null && <span>24h <Delta v={change24h} /></span>}
              <span>{price == null ? 'No live price yet' : source}</span>
            </div>
          </div>
          <div className="p-4 sm:p-6 min-w-0 border-t sm:border-t-0 border-ink/10">
            <h2 id="pd-soon" className="font-display font-bold text-[22px] sm:text-[26px] leading-tight text-ink">Model coming soon</h2>
            <p className="mt-2 text-[13px] text-muted leading-relaxed max-w-[52ch]">
              The {coin.name} model isn't serving calls yet, so there are no predictions, track record or held-out test to show. When it starts, this page fills in the same way as the others.
            </p>
            <p className="mt-3 text-[13px]">
              <Link to="/predict" className="text-ink underline underline-offset-4 decoration-ink/40 hover:decoration-ink">See every coin</Link>
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Research-only coin (failed the liquidity gate, no model planned): price, why there is no
 *  model, and X attention only when the API provides it (no placeholder otherwise). */
function ResearchOnly({ coin, d, price, change24h, source, sample }: { coin: CoinConfig; d: PredictData; price: number | null; change24h: number | null | undefined; source: string; sample: boolean }) {
  const r = coin.research;
  const s = d.mode === 'live' ? d.live?.sentiment : null;
  const has = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const attention = s && xTracked(d.live) && (has(s.posts_24h) || has(s.mentions_last_hour)) ? s : null;
  return (
    <div className="p-2 sm:p-3 grid gap-2 sm:gap-3">
      <section className={`${PANEL} min-w-0`} aria-label={`${coin.name}: price, research only`}>
        <PanelHead title={`${coin.ticker} · research only`} sample={sample} />
        <div className="grid sm:grid-cols-2">
          <div className="p-4 sm:p-6 sm:border-r border-ink/10 min-w-0">
            <div className={LABEL}>Actual · last trade</div>
            <div className="mt-2 font-mono font-bold text-[40px] sm:text-[48px] leading-none tracking-tight text-ink">
              <Px value={price} sig={coin.sig} />
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[12px] text-muted">
              {change24h != null && <span>24h <Delta v={change24h} /></span>}
              <span>{price == null ? 'No live price yet' : source}</span>
            </div>
          </div>
          <div className="p-4 sm:p-6 min-w-0 border-t sm:border-t-0 border-ink/10">
            <h2 id="pd-research" className="font-display font-bold text-[22px] sm:text-[26px] leading-tight text-ink">Why no model</h2>
            <p className="mt-2 text-[13px] text-muted leading-relaxed max-w-[52ch]">
              {coin.name} failed the liquidity gate: too few trades for a model to learn from, so none is planned.
            </p>
            {r && (
              <dl className="mt-4 grid grid-cols-2 gap-px bg-ink/10 border border-ink/10 max-w-[420px]">
                <div className="bg-paper p-3">
                  <dt className={LABEL}>Zero-volume bars</dt>
                  <dd className="mt-1 font-mono font-bold text-[20px] text-ink tabular-nums">~{Math.round(r.zeroVolumeShare * 100)}%</dd>
                  <dd className="text-[11px] text-muted leading-snug">of 30-minute bars</dd>
                </div>
                <div className="bg-paper p-3">
                  <dt className={LABEL}>Median volume</dt>
                  <dd className="mt-1 font-mono font-bold text-[20px] text-ink tabular-nums">~${fmtNum(r.medianDailyVolumeUsd)}</dd>
                  <dd className="text-[11px] text-muted leading-snug">a day</dd>
                </div>
              </dl>
            )}
            <p className="mt-4 text-[13px]">
              <Link to="/predict" className="text-ink underline underline-offset-4 decoration-ink/40 hover:decoration-ink">See every coin</Link>
            </p>
          </div>
        </div>
      </section>
      {attention && (
        <section className={`${PANEL} min-w-0`} aria-label={`X attention for ${coin.name}`}>
          <PanelHead title="X attention" sample={false} />
          <div className="grid grid-cols-3 divide-x divide-ink/10 text-center">
            <div className="p-3">
              <div className={LABEL}>Posts 24h</div>
              <div className="mt-1 font-mono font-bold text-[16px] text-ink tabular-nums">{fmtNum(attention.posts_24h)}</div>
            </div>
            <div className="p-3">
              <div className={LABEL}>Last hour</div>
              <div className="mt-1 font-mono font-bold text-[16px] text-ink tabular-nums">{fmtNum(attention.mentions_last_hour)}</div>
            </div>
            <div className="p-3">
              <div className={LABEL}>Velocity</div>
              <div className="mt-1 font-mono font-bold text-[16px] text-ink tabular-nums">{has(attention.mention_velocity_pct) ? `${attention.mention_velocity_pct > 0 ? '+' : attention.mention_velocity_pct < 0 ? '−' : ''}${Math.abs(Math.round(attention.mention_velocity_pct))}%` : '—'}</div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
/** /predict/:coin. Unknown coins go to the index; the page is keyed by coin so nothing
 *  (data, caches, charts, the replay toggle) carries over from one coin to the next. */
export default function PredictPage() {
  const { coin: param } = useParams();
  const { search, hash } = useLocation();
  // Status, name and liquidity flag from GET /v1/predict/coins when it answers; COINS otherwise.
  const meta = useCoinsMeta();
  const route = resolvePredictRoute(param ?? '', search, hash);
  const coin = useMemo(() => (route.kind === 'coin' ? resolveCoin(COINS[route.coin], meta?.[route.coin]) : null), [route.kind === 'coin' ? route.coin : null, meta]);
  if (route.kind === 'redirect') return <Navigate to={route.to} replace />;
  if (route.kind !== 'coin' || !coin) return <Navigate to="/predict" replace />;
  return (
    <CoinCtx.Provider value={coin}>
      <CoinPredictPage key={route.coin} coin={coin} />
    </CoinCtx.Provider>
  );
}

function CoinPredictPage({ coin }: { coin: CoinConfig }) {
  const location = useLocation();
  const { search } = location;
  const navigate = useNavigate();
  const forced = mockForced(search);
  // Horizons and their groups come only from GET /coins (static config until it answers).
  const groups = useMemo(() => groupHorizons(coin.horizons, coin.horizonMeta), [coin.horizons, coin.horizonMeta]);
  const [hPick, setHPick] = useState<Horizon>(() => defaultHorizon(coin.horizons) ?? '6h');
  // A pick the coin no longer lists (the /coins list changed) falls back to the default.
  const horizon = coin.horizons.includes(hPick) ? hPick : defaultHorizon(coin.horizons) ?? hPick;
  // Each group remembers its last horizon, so Hours → Days → Hours returns to the same one.
  const lastInGroup = useRef<Partial<Record<HorizonGroup, Horizon>>>({});
  const setHorizon = (h: Horizon) => {
    const g = groupOf(h, coin.horizonMeta);
    if (g) lastInGroup.current[g] = h;
    setHPick(h);
  };
  const group = groups.find((g) => g.horizons.includes(horizon)) ?? groups[0] ?? ONE_GROUP;
  const selectGroup = (g: HorizonGroup) => {
    const view = groups.find((x) => x.group === g);
    if (!view) return;
    const remembered = lastInGroup.current[g];
    setHorizon(remembered && view.horizons.includes(remembered) ? remembered : g === 'hours' ? defaultHorizon(view.horizons) ?? view.horizons[0] : view.horizons[0]);
  };
  const nav: HorizonNav = { groups: groups.length ? groups : [ONE_GROUP], group, selectGroup };
  // Track record: Live by default, Replayed only while the live scorecard is pending,
  // unless the visitor picks one. The replay is fetched only while it is shown.
  const [userSrc, setUserSrc] = useState<TrackSource | null>(null);
  const [replayOn, setReplayOn] = useState(false);
  const d = usePredictData(forced, { xPaused: mockXPaused(search), stub: mockStub(search), fallback: mockFallback(search), gbmError: mockGbmError(search), replay: replayOn ? horizon : null, coin: coin.id, horizons: coin.horizons, horizonMeta: coin.horizonMeta, noModel: !forced && (coin.status === 'research' || coin.status === 'pending') });
  const trackSrc = userSrc ?? defaultTrackSource(d.scorecard);
  useEffect(() => setReplayOn(trackSrc === 'replay'), [trackSrc]);
  const sample = d.mode === 'sample';
  const reduced = usePrefersReducedMotion();
  const now = useNow(1000);
  // "Coming soon" still shows the Binance price where the coin has a market.
  const tick = useLivePrice(d.mode === 'live' || d.mode === 'soon' ? 'live' : d.mode === 'sample' ? 'sample' : 'off', sample ? d.live?.price.last ?? null : null, coin.binance);
  // Research coins have no model by design; pending ones, or a /live 404 / model_status none,
  // read coming soon. Neither shows any model output.
  // ?mock previews the model layout for a pending coin; research coins never get one.
  const treatment = coinTreatment(viewStatus(coin.status, forced), d.mode === 'soon' || d.live?.model_status === 'none');
  const research = treatment === 'research';
  const soon = treatment !== 'model';
  // Sample data is labelled and keeps the gauge; live data hides it on price-only coins.
  const showSentiment = d.mode !== 'live' || xTracked(d.live);
  const noModel = research ? 'research' : soon ? 'soon' : null;
  const feed = useMemo(() => toFeed(d.posts, d.news), [d.posts, d.news]);
  // Same rule for the post and news panel beside the chart: on a price-only coin with nothing in
  // it, the chart takes the full width instead of sitting next to an empty "feed pending" box.
  // A failed load keeps the panel, so the outage shows instead of reading as an empty feed.
  const showFeed = showSentiment || feed.length > 0 || d.failed.posts || d.failed.news;
  const [winPick, setWin] = useState<string | null>(null);
  const windows = d.backtest?.windows ?? [];
  // Only the test windows that cover the active group (days have their own, read-once window).
  const inGroup = (h: Horizon) => group.horizons.includes(h);
  const shownWindows = windowsForHorizons(d.backtest, group.horizons);
  const win = shownWindows.find((w) => w.id === winPick)?.id ?? shownWindows[0]?.id ?? null;
  const btRows = rowsForWindow(d.backtest, win).filter((r) => inGroup(r.horizon));
  const features = featureSentence(d.backtest?.extras, coin.horizons);
  const xPause = d.live?.x_feed || (d.postsStatus && d.postsStatus !== 'ok' ? d.postsStatus : null);
  const price = tick.price ?? d.live?.price.last ?? null;
  const predictions = d.live?.predictions ?? [];
  const sel = predictions.find((p) => p.horizon === horizon);
  // A horizon served by the climatology fallback never gets the badge, whatever the backtest says.
  const hm = coin.horizonMeta;
  const predOf = (h: Horizon) => predictions.find((p) => p.horizon === h);
  const bestRaw = bestHorizon(btRows, d.backtest?.extras, d.backtest?.windows);
  const best = bestRaw && !isServedBaseRate(bestRaw, hm, predOf(bestRaw)) ? bestRaw : null;
  // Badges: /coins horizon_meta where it decides, else the held-out rule above. Never the live scorecard.
  const badges = badgedHorizons(group.horizons, hm, bestRaw, predOf);
  const baseNote = sel && isServedBaseRate(horizon, hm, sel) ? `The ${horizonLabel(horizon)} call showing now is the historical base rate, not this model: it showed no edge at this horizon, so the base rate is served instead.` : null;
  const span = horizonSpanText(coin.horizons) ?? 'the next 1, 3, 6, 12 and 24 hours';
  const baseOf = (h: Horizon) => isServedBaseRate(h, hm, predOf(h));
  // Placeholder provenance is per call: a stub snapshot, or rows the whole serve chain
  // failed for (is_stub / gbm_error). `stub` is the selected call's; `anyStub` any call's.
  const stubOf = (p: Prediction | undefined) => isPlaceholderCall(p, d.live);
  const stub = stubOf(sel) || (!sel && d.live?.model_status === 'stub');
  const stubCalls = predictions.filter((p) => stubOf(p));
  const anyStub = d.live?.model_status === 'stub' || stubCalls.length > 0;
  const allStub = d.live?.model_status === 'stub' || (predictions.length > 0 && stubCalls.length === predictions.length);
  // The inline forward path draws every call up to the selected horizon.
  const drawn = drawnHorizons(predictions, horizon);
  const drawnBackup = drawn.map((h) => backupTitleFor(predictions.find((p) => p.horizon === h), d.live)).find((t) => t != null) ?? null;
  const heroRef = useRef<HTMLElement>(null);
  const heroOut = useOutOfView(heroRef);
  const [hover, setHover] = useState<Readout | null>(null);
  // Full-screen chart lives in the URL (#chart): shared links open it, browser back closes it.
  const full = isChartHash(location.hash);
  const fullBtn = useRef<HTMLButtonElement>(null);
  const wasFull = useRef(full);
  const openFull = () => navigate({ pathname: location.pathname, search, hash: CHART_HASH }, { state: { pdChart: true } });
  // One close per open: a double-click or repeated Esc before the history update renders
  // must not step back twice and leave /predict.
  const closing = useRef(false);
  const closeFull = () => {
    if (closing.current) return;
    closing.current = true;
    // Opened from this page: step back so Back doesn't reopen it. Opened from a link: drop the hash.
    if ((location.state as { pdChart?: boolean } | null)?.pdChart) navigate(-1);
    else navigate({ pathname: location.pathname, search, hash: '' }, { replace: true });
  };
  useEffect(() => {
    if (wasFull.current && !full) fullBtn.current?.focus();
    wasFull.current = full;
    closing.current = false;
  }, [full]);

  useEffect(() => {
    const prev = document.title;
    document.title = research ? `${coin.ticker} price and attention · Contextive` : `${coin.ticker} live predictions · Contextive`;
    return () => {
      document.title = prev;
    };
  }, [coin.ticker, research]);

  return (
    <HorizonNavCtx.Provider value={nav}>
    <BaseRateCtx.Provider value={baseOf}>
    <main className="pb-16">
      <header className="max-w-screen-xl mx-auto px-6 lg:px-12 pt-8 pb-6 lg:pt-12">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="small-caps text-muted">// Predict · experimental research</div>
          <CoinSwitcher current={coin.id} />
        </div>
        <h1 className="display font-bold text-[34px] sm:text-[48px] leading-[1.02] mt-3 text-ink text-balance">
          {coin.name === coin.ticker ? coin.ticker : `${coin.name} (${coin.ticker})`}
          {soon ? '' : ', predicted live.'}
        </h1>
        {research ? (
          <p className="mt-3 max-w-2xl text-[15px] text-muted leading-relaxed">
            Research only: {coin.name} trades too thinly for a meaningful model. This page tracks its price and X attention.
          </p>
        ) : soon ? (
          <p className="mt-3 max-w-2xl text-[15px] text-muted leading-relaxed">
            Its model isn't live yet. Once it is, this page shows its call for {span}, each
            scored when its time comes.
          </p>
        ) : (
          <p className="mt-3 max-w-2xl text-[15px] text-muted leading-relaxed">
            Our model's price call for {span}, next to the live price. Each call is scored
            when its time comes, so you can see which horizon holds up best.
          </p>
        )}
      </header>

      <div className="max-w-screen-xl mx-auto px-3 sm:px-6 lg:px-12">
        {/* The terminal always renders on the dark tokens, whatever the site theme. */}
        <div className="dark bg-paper text-ink border border-ink/20 dossier-shadow-deep">
          <StatusBar d={d} tick={tick} now={now} compact={heroOut} sel={soon ? undefined : sel} stub={stub} noModel={noModel} />
          <LiquidityNote coin={coin} calls={!soon} />
          {sample && (
            <div className="px-3 sm:px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted bg-ink/[0.03]" role="note">
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Sample data</span>
              {d.sampleReason === 'forced'
                ? 'Mock mode is on (?mock in the URL). Every number below is generated for layout review, not measured.'
                : 'The prediction API is not answering yet, so every number below is generated sample data, not a measurement.'}
            </div>
          )}
          {anyStub && !soon && (
            <div className="pd-stub px-3 sm:px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted" role="note">
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink mr-2">Placeholder{d.live?.model_status === 'stub' ? ' model' : ''}</span>
              {d.live?.model_status === 'stub'
                ? 'The service is running a stand-in, not the trained model. Its calls are not forecasts; read them as layout only.'
                : allStub
                  ? 'Prediction models are unavailable, so every call below is a placeholder value, not a forecast.'
                  : `Prediction models are unavailable for the ${stubCalls.map((p) => p.horizon).join(', ')} call${stubCalls.length === 1 ? '' : 's'}; ${stubCalls.length === 1 ? 'it shows a placeholder value' : 'they show placeholder values'}, not a forecast.`}
            </div>
          )}
          {research ? (
            <ResearchOnly coin={coin} d={d} price={price} change24h={d.live?.price.change_24h} source={priceSourceLabel(tick.source, 'live', coin.binance != null)} sample={sample} />
          ) : soon ? (
            <ComingSoon coin={coin} price={price} change24h={d.live?.price.change_24h} source={priceSourceLabel(tick.source, 'live', coin.binance != null)} />
          ) : (
          <>
          <TickerTape items={feed} reduced={reduced} now={now} />

          <div className="p-2 sm:p-3 grid gap-2 sm:gap-3 lg:grid-cols-12">
            {/* Phones read price → forecast → sentiment; from lg the gauge sits beside the price. */}
            {/* Price-only coins (no X ingest, no posts) get no empty gauge; the price takes the row. */}
            <PriceHero d={d} tick={tick} reduced={reduced} sample={sample} now={now} heroRef={heroRef} wide={!showSentiment} />
            <ForecastStrip d={d} horizon={horizon} setHorizon={setHorizon} price={price} badges={badges} now={now} sample={sample} />
            {showSentiment && <SentimentGauge d={d} sample={sample} />}

            <section className={`${PANEL} ${showFeed ? 'lg:col-span-8' : 'lg:col-span-12'} min-w-0`} aria-labelledby="pd-chart">
              <PanelHead
                title={chartTitle(group.horizons.length > 0 && group.horizons.every((h) => isProbabilityOnly(h, hm)))}
                sample={sample}
                right={
                  // Wraps on the narrowest phones so the full-screen button is never clipped.
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <HorizonToggle value={horizon} onChange={setHorizon} id="pd-chart-toggle" bare />
                    <button
                      ref={fullBtn}
                      type="button"
                      onClick={openFull}
                      aria-label="Open chart full screen"
                      title="Full screen"
                      className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[30px] border border-ink/25 hover:border-ink text-ink inline-flex items-center justify-center"
                    >
                      <svg aria-hidden viewBox="0 0 12 12" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="1.4">
                        <path d="M1 4.5V1h3.5M7.5 1H11v3.5M11 7.5V11H7.5M4.5 11H1V7.5" />
                      </svg>
                    </button>
                  </div>
                }
              />
              <h2 id="pd-chart" className="sr-only">Actual price for the last 72 hours with {isProbabilityOnly(horizon, hm, sel) ? `past ${horizon} calls` : `the ${horizon} prediction band and forward path`}</h2>
              <ChartLegend horizon={horizon} sel={sel} stub={stub} backup={drawnBackup} drawn={drawn} backupOf={(h) => !!backupTitleFor(predictions.find((p) => p.horizon === h), d.live)} stubOf={(h) => stubOf(predictions.find((p) => p.horizon === h))} hover={hover} readout className="px-4 pt-2.5" />
              <div className="h-[300px] sm:h-[380px] lg:h-[440px] p-1">
                {d.bars && d.bars.length ? (
                  <MainChart bars={d.bars} history={d.history?.[horizon] ?? null} predictions={predictions} horizon={horizon} livePrice={tick.price} reducedMotion={reduced} onHover={setHover} />
                ) : (
                  <div className="p-4"><Pending>{d.failed.bars ? 'Price bars unavailable' : 'Loading price bars'}</Pending></div>
                )}
              </div>
            </section>

            {showFeed && <Broadcast items={feed} reduced={reduced} sample={sample} now={now} xPause={xPause} postsFailed={d.failed.posts} newsFailed={d.failed.news} />}

            <TrackRecord rows={d.history?.[horizon] ?? null} history={d.history} scorecard={d.scorecard} failed={!!d.historyFailed[horizon]} replay={d.replay} src={trackSrc} setSrc={setUserSrc} horizon={horizon} setHorizon={setHorizon} sample={sample} now={now} bt={btRows} firstAt={sel?.target_time ?? null} />
            <ModelQuality
              d={d}
              rows={btRows}
              windows={btRows.length ? shownWindows : []}
              badges={badges}
              best={best}
              bestRaw={bestRaw}
              win={win}
              setWin={setWin}
              sample={sample}
              horizon={horizon}
              setHorizon={setHorizon}
              callNote={baseNote ?? qualityCallNote(
                horizon,
                predictions.map((p) => ({ horizon: p.horizon, source: stubOf(p) ? 'placeholder' : backupTitleFor(p, d.live) ? 'backup' : 'model' })),
                allStub,
              )}
            />
          </div>

          </>
          )}
          {full && !soon && (
            <ChartOverlay d={d} horizon={horizon} setHorizon={setHorizon} predictions={predictions} tick={tick} reduced={reduced} stub={stub} sample={sample} onClose={closeFull} />
          )}
          <footer className="border-t border-ink/15 px-3 sm:px-4 py-4 grid gap-4 md:grid-cols-2 text-[12px] leading-relaxed text-muted">
            <p>
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Not financial advice</span>
              {research
                ? 'Research tracking only. Nothing on this page is a forecast or a recommendation.'
                : 'Experimental research model. Predictions can be wrong, and a past hit rate does not promise a future one.'}
            </p>
            {research ? (
              <p>
                <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Price</span>
                Live price from {coin.priceFeed}. {coin.name} is tracked for research only; no model is planned, so no model output is shown.
              </p>
            ) : soon ? (
              <p>
                <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Price</span>
                Live price from {coin.priceFeed}. No model output is shown for this coin until its model is serving calls.
              </p>
            ) : (
            <p>
              <span className="small-caps text-[10px] tracking-[0.2em] text-ink block mb-1">Methodology</span>
              {features
                ? `${features.text} The feature set for each horizon was frozen before the test.${features.sentiment ? ' Sentiment uses only posts first seen before the bar being predicted.' : ''}`
                : 'The model can draw on X mention volume, X post sentiment and price history; X data uses only posts first seen before the bar being predicted.'}{' '}
              Prices use the latest closed 30m bar. The no-LLM model is
              tested on held-out data from 2026-01-01; any variant with an LLM in the loop is tested only after every
              model's release date. The live track record above is the forward test. Live price from {coin.priceFeed}. Posts are shown as paraphrases, without usernames.
            </p>
            )}
          </footer>
        </div>

        <p className="mt-4 small-caps text-[9px] tracking-[0.2em] text-muted">
          Charts by <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">TradingView Lightweight Charts</a>
          <span className="mx-2">·</span>
          <Link to="/how-it-works" className="underline underline-offset-2 hover:text-ink">How Contextive measures</Link>
        </p>
      </div>
    </main>
    </BaseRateCtx.Provider>
    </HorizonNavCtx.Provider>
  );
}
