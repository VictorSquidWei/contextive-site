// /predict — live PEPE price predictions in a broadcast / trading-terminal frame.
//
// Honesty rules (CLAUDE.md "measure, don't estimate"):
//   * every number on screen comes from the predict API, Binance's public feed, or is
//     derived from those rows (e.g. a hit rate over the returned history);
//   * when the API is unavailable or ?mock=1 is set, seeded fixtures stand in and the
//     page says "Sample data" in the status bar, a banner, and on each panel;
//   * posts show a paraphrase and a "view on X" link only; never a username.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { mockForced } from './config';
import { usePredictData, type PredictData } from './usePredictData';
import { useLivePrice, useNow, usePrefersReducedMotion, type LiveTick } from './useLivePrice';
import { MainChart, TrackRecordChart } from './charts';
import { fmtAgo, fmtClock, fmtCountdown, fmtDay, fmtNum, fmtPct, fmtPrice, fmtRate, priceParts } from './format';
import {
  HORIZONS,
  type BacktestHorizon,
  type Horizon,
  type HistoryRow,
  type NewsItem,
  type Post,
  type Prediction,
} from './types';

// ── Small parts ───────────────────────────────────────────────────────────────
const LABEL = 'small-caps text-[9px] tracking-[0.2em] text-muted';
const PANEL = 'border border-ink/15 bg-canvas';

function Px({ value, sig = 4, className = '' }: { value: number | null | undefined; sig?: number; className?: string }) {
  if (value == null || !Number.isFinite(value)) return <span className={className}>—</span>;
  const p = priceParts(value, sig);
  return (
    <span className={`tabular-nums ${className}`}>
      <span aria-hidden>
        {p.lead}
        {p.zeros != null && (
          <>
            <sub className="text-[0.55em] align-[-0.18em] mx-[0.04em] leading-none">{p.zeros}</sub>
            {p.digits}
          </>
        )}
      </span>
      <span className="sr-only">{`${Number(value.toPrecision(sig))} US dollars`}</span>
    </span>
  );
}

function Delta({ v, children, className = '' }: { v: number | null | undefined; children?: ReactNode; className?: string }) {
  const dir = v == null || !Number.isFinite(v) || v === 0 ? 0 : v > 0 ? 1 : -1;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${dir < 0 ? 'text-muted' : 'text-ink'} ${className}`}>
      <span aria-hidden className="text-[0.8em]">{dir > 0 ? '▲' : dir < 0 ? '▼' : '■'}</span>
      <span className="sr-only">{dir > 0 ? 'up' : dir < 0 ? 'down' : 'flat'}</span>
      {children ?? fmtPct(v)}
    </span>
  );
}

function SampleTag({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="small-caps text-[8px] tracking-[0.2em] px-1.5 py-0.5 border border-dashed border-ink/40 text-muted whitespace-nowrap">
      Sample data
    </span>
  );
}

function PanelHead({ title, right, sample }: { title: string; right?: ReactNode; sample: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-4 py-2.5 border-b border-ink/10">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
        <span aria-hidden className="inline-block w-1.5 h-1.5 rotate-45 bg-ink shrink-0" />
        <h2 className="small-caps text-[10px] tracking-[0.22em] text-ink leading-snug">{title}</h2>
        <SampleTag on={sample} />
      </div>
      {right && <div className="ml-auto">{right}</div>}
    </div>
  );
}

function Pending({ children = 'Pending' }: { children?: ReactNode }) {
  return <div className="small-caps text-[9px] tracking-[0.2em] text-muted border border-dashed border-ink/25 px-3 py-6 text-center">{children}</div>;
}

// ── Status bar ────────────────────────────────────────────────────────────────
function StatusBar({ d, tick, now }: { d: PredictData; tick: LiveTick; now: number }) {
  let badge: ReactNode;
  if (d.mode === 'sample') {
    badge = (
      <span className="inline-flex items-center gap-2 px-2 py-1 border border-dashed border-ink/50 text-ink">
        <span aria-hidden className="w-1.5 h-1.5 border border-ink" />
        Sample data
      </span>
    );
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
  const src =
    tick.source === 'websocket'
      ? 'Binance · stream'
      : tick.source === 'rest'
        ? 'Binance · 5s poll'
        : tick.source === 'sample'
          ? 'Simulated ticks'
          : 'Price feed pending';
  return (
    <div className="flex items-center gap-x-5 gap-y-2 flex-wrap px-3 sm:px-4 py-2 border-b border-ink/15 small-caps text-[9px] tracking-[0.2em] text-muted">
      <span className="font-bold text-ink text-[10px]" role="status">{badge}</span>
      <span className="font-display font-bold text-[12px] tracking-[0.14em] text-ink normal-case">PEPE / USDT</span>
      <span>{src}</span>
      {d.liveUpdatedAt != null && <span className="tabular-nums">Model {fmtAgo(new Date(d.liveUpdatedAt).toISOString(), now)}</span>}
      <span className="ml-auto tabular-nums hidden sm:inline">
        {new Date(now).toLocaleTimeString('en-US', { hour12: false, timeZoneName: 'short' })}
      </span>
    </div>
  );
}

// ── Ticker tape ───────────────────────────────────────────────────────────────
type FeedItem = { kind: 'x' | 'news'; at: string; text: string; meta: string; url: string | null; tone: number | null };

function toFeed(posts: Post[] | null, news: NewsItem[] | null): FeedItem[] {
  const a: FeedItem[] = (posts ?? []).map((p) => ({
    kind: 'x',
    at: p.created_at,
    text: p.paraphrase,
    meta: [p.role, p.topic].filter(Boolean).join(' · '),
    url: p.url,
    tone: typeof p.sentiment === 'number' ? p.sentiment : null,
  }));
  const b: FeedItem[] = (news ?? []).map((n) => ({
    kind: 'news',
    at: n.published_at,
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
        <span className="small-caps text-[8px] tracking-[0.2em] px-1 border border-ink/30 text-muted">{it.kind === 'x' ? 'X' : 'NEWS'}</span>
        <span className="text-[12px] text-ink">{it.text}</span>
        <span className="small-caps text-[8px] tracking-[0.16em] text-muted tabular-nums">{fmtAgo(it.at, now)}</span>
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
    <div className="border-b border-ink/15 overflow-hidden py-2 relative" aria-label="Latest posts and headlines">
      <div className="flex w-max pd-tape" style={{ ['--pd-tape-s' as string]: `${Math.max(60, items.length * 7)}s` }}>
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}

// ── Price hero ────────────────────────────────────────────────────────────────
function PriceHero({ d, tick, reduced, sample }: { d: PredictData; tick: LiveTick; reduced: boolean; sample: boolean }) {
  const price = tick.price ?? d.live?.price.last ?? null;
  const p1 = d.live?.predictions.find((p) => p.horizon === '1h') ?? null;
  const gap = price != null && p1 ? p1.pred_price / price - 1 : null;
  const lastCall = useMemo(() => {
    const rows = (d.history?.['1h'] ?? []).filter((r) => r.actual_price != null);
    return rows.sort((a, b) => Date.parse(b.target_time) - Date.parse(a.target_time))[0] ?? null;
  }, [d.history]);
  const flash = reduced || tick.seq === 0 ? '' : tick.dir > 0 ? 'pd-flash-up' : tick.dir < 0 ? 'pd-flash-down' : '';

  return (
    <section className={`${PANEL} lg:col-span-8`} aria-labelledby="pd-price">
      <PanelHead title="Price vs model" sample={sample} />
      <div className="grid sm:grid-cols-2">
        <div className="p-4 sm:p-5 sm:border-r border-ink/10 min-w-0">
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
        <div className="p-4 sm:p-5 border-t sm:border-t-0 border-ink/10 min-w-0">
          <div className={LABEL}>Model · next hour</div>
          <div className="mt-2 font-mono font-bold text-[40px] sm:text-[48px] leading-none tracking-tight text-ink/80">
            <Px value={p1?.pred_price} />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[12px] text-muted">
            <span>vs now <Delta v={gap} /></span>
            {p1 && <span className="tabular-nums">P(up) {fmtRate(p1.p_up, 0)}</span>}
          </div>
        </div>
      </div>
      <div className="px-4 sm:px-5 py-2.5 border-t border-ink/10 font-mono text-[11px] text-muted flex flex-wrap gap-x-4 gap-y-1">
        <span className={LABEL}>Last resolved 1h call</span>
        {lastCall ? (
          <>
            <span>called <Px value={lastCall.pred_price} className="text-ink" /></span>
            <span>actual <Px value={lastCall.actual_price} className="text-ink" /></span>
            <span className="text-ink">{lastCall.hit == null ? '—' : lastCall.hit ? '✓ direction hit' : '✕ direction miss'}</span>
          </>
        ) : (
          <span>pending</span>
        )}
      </div>
    </section>
  );
}

// ── Sentiment gauge ──────────────────────────────────────────────────────────
function SentimentGauge({ d, sample }: { d: PredictData; sample: boolean }) {
  const s = d.live?.sentiment;
  const score = s ? Math.max(-1, Math.min(1, s.score)) : null;
  const R = 70;
  const cx = 90;
  const cy = 86;
  const ang = score == null ? null : Math.PI * (1 - (score + 1) / 2); // -1 → left, +1 → right
  const pt = (a: number, r: number) => [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  const ticks = [-1, -0.5, 0, 0.5, 1];
  return (
    <section className={`${PANEL} lg:col-span-4`} aria-labelledby="pd-sent">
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
        <div className="mt-1 small-caps text-[9px] tracking-[0.2em] text-ink">{s?.label ?? 'Pending'}</div>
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
            <dt className="small-caps text-[8px] tracking-[0.18em] text-muted">{k}</dt>
            <dd className="font-mono text-[13px] text-ink tabular-nums mt-1">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ── Horizon cards ────────────────────────────────────────────────────────────
function HorizonCard({
  p,
  bt,
  best,
  now,
  selected,
  onSelect,
  livePrice,
}: {
  p: Prediction | undefined;
  bt: BacktestHorizon | undefined;
  best: boolean;
  now: number;
  selected: boolean;
  onSelect: () => void;
  livePrice: number | null;
  h: Horizon;
}) {
  const vsNow = p && livePrice ? p.pred_price / livePrice - 1 : null;
  const left = p ? Date.parse(p.target_time) - now : NaN;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`text-left p-3 sm:p-4 border transition-colors min-w-0 last:col-span-2 sm:last:col-span-1 ${
        selected ? 'border-ink bg-ink/[0.06]' : 'border-ink/15 hover:border-ink/50 bg-canvas'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-display font-bold text-[20px] leading-none text-ink">{p?.horizon ?? '—'}</span>
        {best && (
          <span className="small-caps text-[8px] tracking-[0.16em] px-1.5 py-0.5 bg-ink text-paper whitespace-nowrap" title="Most accurate on the held-out test">
            <span className="xl:hidden">Best</span>
            <span className="hidden xl:inline">Most accurate</span>
          </span>
        )}
      </div>
      <div className="mt-3 font-mono font-bold text-[20px] sm:text-[22px] leading-none text-ink">
        <Px value={p?.pred_price} />
      </div>
      <div className="mt-1.5 font-mono text-[11px] text-muted"><Delta v={vsNow} /> vs now</div>
      <div className="mt-2 font-mono text-[10px] text-muted tabular-nums leading-snug">
        <Px value={p?.band_lo} sig={3} /> – <Px value={p?.band_hi} sig={3} />
      </div>
      <div className="mt-3 h-1 bg-ink/10 relative" aria-hidden>
        <div className="absolute inset-y-0 left-0 bg-ink" style={{ width: `${(p?.p_up ?? 0) * 100}%` }} />
        <div className="absolute -top-0.5 -bottom-0.5 left-1/2 w-px bg-ink/50" />
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10px]">
        <span className="text-muted">P(up)</span>
        <span className="text-ink tabular-nums">{fmtRate(p?.p_up, 0)}</span>
      </div>
      <div className="mt-2.5 pt-2.5 border-t border-ink/10 grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <div className="small-caps text-[8px] tracking-[0.14em] text-muted whitespace-nowrap">Ends in</div>
          <div className="font-mono text-[12px] text-ink tabular-nums mt-0.5">{p ? fmtCountdown(left) : '—'}</div>
        </div>
        <div className="min-w-0">
          <div className="small-caps text-[8px] tracking-[0.14em] text-muted whitespace-nowrap">Test acc</div>
          <div className="font-mono text-[12px] text-ink tabular-nums mt-0.5">{bt ? fmtRate(bt.model_acc) : 'pending'}</div>
        </div>
      </div>
    </button>
  );
}

function bestHorizon(rows: BacktestHorizon[] | undefined): Horizon | null {
  if (!rows?.length) return null;
  const sorted = [...rows].sort((a, b) => b.model_acc - a.model_acc || (b.model_auc ?? 0) - (a.model_auc ?? 0));
  return sorted[0].horizon;
}

function HorizonToggle({ value, onChange, id }: { value: Horizon; onChange: (h: Horizon) => void; id: string }) {
  return (
    <div role="group" aria-label="Prediction horizon" id={id} className="flex border border-ink/25">
      {HORIZONS.map((h) => (
        <button
          key={h}
          type="button"
          aria-pressed={value === h}
          onClick={() => onChange(h)}
          className={`font-mono text-[11px] min-w-[40px] px-2 py-1.5 tabular-nums transition-colors ${
            value === h ? 'bg-ink text-paper' : 'text-muted hover:text-ink'
          } ${h !== '1h' ? 'border-l border-ink/25' : ''}`}
        >
          {h}
        </button>
      ))}
    </div>
  );
}

// ── Broadcast (TV) window ────────────────────────────────────────────────────
function Broadcast({ items, reduced, sample, now }: { items: FeedItem[]; reduced: boolean; sample: boolean; now: number }) {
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
          <span className="small-caps text-[8px] tracking-[0.2em] text-muted tabular-nums">
            {n ? `${(idx % n) + 1}/${n}` : ''}
          </span>
        }
      />
      <h2 id="pd-tv" className="sr-only">Newest posts and headlines</h2>
      <div className="relative pd-scan border-b border-ink/10 min-h-[176px] flex flex-col">
        {cur ? (
          <div key={`${idx}-${cur.at}`} className="pd-in p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center gap-2 small-caps text-[8px] tracking-[0.2em]">
              <span className="px-1.5 py-0.5 bg-ink text-paper">{cur.kind === 'x' ? 'On X' : 'Wire'}</span>
              <span className="text-muted truncate">{cur.meta}</span>
              <span className="text-muted ml-auto tabular-nums whitespace-nowrap">{fmtAgo(cur.at, now)}</span>
            </div>
            <p className="mt-3 font-display text-[18px] sm:text-[20px] leading-snug text-ink text-balance">{cur.text}</p>
            <div className="mt-auto pt-3 flex items-center justify-between gap-3">
              {cur.url ? (
                <a href={cur.url} target="_blank" rel="noopener noreferrer" className="small-caps text-[9px] tracking-[0.2em] text-ink underline underline-offset-4 py-2 -my-2">
                  {cur.kind === 'x' ? 'View on X ↗' : `Read on ${cur.meta} ↗`}
                </a>
              ) : (
                <span className="small-caps text-[9px] tracking-[0.2em] text-muted">{sample ? 'Sample item · no link' : 'No link'}</span>
              )}
              <div className="flex gap-1">
                <button type="button" aria-label="Previous item" onClick={() => setIdx((i) => (i - 1 + n) % n)} className="w-9 h-9 border border-ink/25 hover:border-ink text-ink font-mono text-[12px]">‹</button>
                <button type="button" aria-label="Next item" onClick={() => setIdx((i) => (i + 1) % n)} className="w-9 h-9 border border-ink/25 hover:border-ink text-ink font-mono text-[12px]">›</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4"><Pending>Feed pending</Pending></div>
        )}
      </div>
      <ul className="divide-y divide-ink/10 flex-1">
        {rest.map((it, i) => (
          <li key={`${it.at}-${i}`} className="px-4 py-2.5 flex gap-3 items-baseline min-w-0">
            <span className="small-caps text-[8px] tracking-[0.16em] text-muted w-8 shrink-0">{it.kind === 'x' ? 'X' : 'News'}</span>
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
function TrackRecord({ rows, horizon, setHorizon, sample, failed }: { rows: HistoryRow[] | null; horizon: Horizon; setHorizon: (h: Horizon) => void; sample: boolean; failed: boolean }) {
  const resolved = (rows ?? []).filter((r) => r.hit != null);
  const hits = resolved.filter((r) => r.hit).length;
  const inBand = resolved.filter((r) => r.actual_price != null && r.actual_price >= r.band_lo && r.actual_price <= r.band_hi).length;
  return (
    <section className={`${PANEL} lg:col-span-7 min-w-0`} aria-labelledby="pd-track">
      <PanelHead title={`Track record · ${horizon} · last 7 days`} sample={sample} right={<HorizonToggle value={horizon} onChange={setHorizon} id="pd-track-toggle" />} />
      <h2 id="pd-track" className="sr-only">Past predictions versus realized prices, {horizon} horizon</h2>
      <dl className="grid grid-cols-3 border-b border-ink/10">
        {[
          ['Direction hit rate', resolved.length ? fmtRate(hits / resolved.length) : '—'],
          ['Inside band', resolved.length ? fmtRate(inBand / resolved.length) : '—'],
          ['Resolved calls', fmtNum(resolved.length)],
        ].map(([k, v], i) => (
          <div key={k} className={`px-3 sm:px-4 py-2.5 ${i ? 'border-l border-ink/10' : ''}`}>
            <dt className="small-caps text-[8px] tracking-[0.16em] text-muted">{k}</dt>
            <dd className="font-mono font-bold text-[18px] text-ink tabular-nums mt-1">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="h-[240px] sm:h-[280px] p-1">
        {rows && resolved.length ? <TrackRecordChart rows={rows} /> : <div className="p-4"><Pending>{failed ? 'History unavailable' : 'No resolved calls yet'}</Pending></div>}
      </div>
      <div className="px-4 py-2 border-t border-ink/10 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[10px] text-muted">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-0.5 bg-ink" />Realized</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dashed border-ink/60" />Predicted</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 rounded-full bg-ink" />Hit</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-2 h-2 bg-ink/40" />Miss</span>
      </div>
    </section>
  );
}

// ── Accuracy by horizon ──────────────────────────────────────────────────────
function Accuracy({ d, best, sample }: { d: PredictData; best: Horizon | null; sample: boolean }) {
  const rows = d.backtest?.horizons ?? [];
  const lo = 0.45;
  const hi = Math.max(0.6, ...rows.map((r) => Math.max(r.model_acc, r.baseline_acc) + 0.01));
  const w = (v: number) => `${Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 100}%`;
  const range = rows[0] ? `${fmtDay(rows[0].test_start)} – ${fmtDay(rows[0].test_end)}` : null;
  return (
    <section className={`${PANEL} lg:col-span-5 min-w-0`} aria-labelledby="pd-acc">
      <PanelHead title="Accuracy by horizon · held-out test" sample={sample} />
      <h2 id="pd-acc" className="sr-only">Backtest accuracy by horizon, model versus market baseline</h2>
      {!rows.length ? (
        <div className="p-4"><Pending>{d.failed.backtest ? 'Backtest unavailable' : 'Backtest pending'}</Pending></div>
      ) : (
        <>
          <div className="px-4 pt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[10px] text-muted">
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-3 h-2 bg-ink" />Model</span>
            <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-3 h-2 border border-ink/60" />Market baseline</span>
            <span>Direction accuracy</span>
          </div>
          <ul className="px-4 py-3 space-y-3">
            {rows.map((r) => (
              <li key={r.horizon} className="grid grid-cols-[36px_1fr_auto] items-center gap-3">
                <span className="font-display font-bold text-[14px] text-ink">{r.horizon}</span>
                <div className="space-y-1" aria-hidden>
                  <div className="h-2.5 bg-ink/[0.06] relative"><div className="absolute inset-y-0 left-0 bg-ink" style={{ width: w(r.model_acc) }} /></div>
                  <div className="h-2.5 bg-ink/[0.06] relative"><div className="absolute inset-y-0 left-0 border border-ink/60" style={{ width: w(r.baseline_acc) }} /></div>
                </div>
                <div className="font-mono text-[11px] tabular-nums text-right leading-tight w-[92px]">
                  <div className="text-ink">{fmtRate(r.model_acc)} {best === r.horizon && <span className="small-caps text-[7px] tracking-[0.14em] px-1 bg-ink text-paper align-middle">Best</span>}</div>
                  <div className="text-muted">{fmtRate(r.baseline_acc)}</div>
                </div>
              </li>
            ))}
          </ul>
          <div className="overflow-x-auto overscroll-x-contain border-t border-ink/10">
            <table className="w-full font-mono text-[11px] tabular-nums">
              <caption className="sr-only">Backtest metrics by horizon</caption>
              <thead>
                <tr className="text-muted">
                  {['H', 'AUC', 'Base AUC', 'Brier skill', 'MAE', 'Test n'].map((h) => (
                    <th key={h} scope="col" className={`small-caps text-[8px] tracking-[0.1em] font-medium text-right first:text-left px-2 sm:px-3 py-2 whitespace-nowrap ${h === 'Base AUC' ? 'hidden sm:table-cell' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {rows.map((r) => (
                  <tr key={r.horizon} className={best === r.horizon ? 'bg-ink/[0.05]' : ''}>
                    <th scope="row" className="text-left px-2 sm:px-3 py-1.5 text-ink font-medium">{r.horizon}</th>
                    <td className="text-right px-2 sm:px-3 py-1.5 text-ink">{r.model_auc?.toFixed(3) ?? '—'}</td>
                    <td className="text-right px-2 sm:px-3 py-1.5 text-muted hidden sm:table-cell">{r.baseline_auc?.toFixed(3) ?? '—'}</td>
                    <td className="text-right px-2 sm:px-3 py-1.5 text-ink">{r.brier_skill == null ? '—' : `${r.brier_skill > 0 ? '+' : ''}${r.brier_skill.toFixed(3)}`}</td>
                    <td className="text-right px-2 sm:px-3 py-1.5 text-ink">{fmtRate(r.mae_pct, 2)}</td>
                    <td className="text-right px-2 sm:px-3 py-1.5 text-muted">{fmtNum(r.test_n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2.5 border-t border-ink/10 text-[11px] text-muted leading-relaxed">
            {range ? `Test window ${range}. ` : ''}"Best" is the highest direction accuracy on the held-out test.
          </p>
        </>
      )}
    </section>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function PredictPage() {
  const { search } = useLocation();
  const forced = mockForced(search);
  const d = usePredictData(forced);
  const sample = d.mode === 'sample';
  const reduced = usePrefersReducedMotion();
  const now = useNow(1000);
  const tick = useLivePrice(d.mode === 'live' ? 'live' : d.mode === 'sample' ? 'sample' : 'off', sample ? d.live?.price.last ?? null : null);
  const [horizon, setHorizon] = useState<Horizon>('6h');
  const feed = useMemo(() => toFeed(d.posts, d.news), [d.posts, d.news]);
  const best = bestHorizon(d.backtest?.horizons);
  const price = tick.price ?? d.live?.price.last ?? null;
  const predictions = d.live?.predictions ?? [];
  const sel = predictions.find((p) => p.horizon === horizon);

  useEffect(() => {
    const prev = document.title;
    document.title = 'PEPE live predictions · Contextive';
    return () => {
      document.title = prev;
    };
  }, []);

  return (
    <main className="pb-16">
      <header className="max-w-screen-xl mx-auto px-6 lg:px-12 pt-8 pb-6 lg:pt-12">
        <div className="small-caps text-muted">// Predict · experimental research</div>
        <h1 className="display font-bold text-[34px] sm:text-[48px] leading-[1.02] mt-3 text-ink text-balance">
          PEPE, predicted live.
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] text-muted leading-relaxed">
          Our model's price call for the next 1, 3, 6, 12 and 24 hours, next to the live price. Each call is scored
          when its time comes, so you can see which horizon holds up best.
        </p>
      </header>

      <div className="max-w-screen-xl mx-auto px-3 sm:px-6 lg:px-12">
        {/* The terminal always renders on the dark tokens, whatever the site theme. */}
        <div className="dark bg-paper text-ink border border-ink/20 dossier-shadow-deep">
          <StatusBar d={d} tick={tick} now={now} />
          {sample && (
            <div className="px-3 sm:px-4 py-2 border-b border-dashed border-ink/30 text-[12px] text-muted bg-ink/[0.03]" role="note">
              <span className="small-caps text-[9px] tracking-[0.2em] text-ink mr-2">Sample data</span>
              {d.sampleReason === 'forced'
                ? 'Mock mode is on (?mock=1). Every number below is generated for layout review, not measured.'
                : 'The prediction API is not answering yet, so every number below is generated sample data, not a measurement.'}
            </div>
          )}
          <TickerTape items={feed} reduced={reduced} now={now} />

          <div className="p-2 sm:p-3 grid gap-2 sm:gap-3 lg:grid-cols-12">
            <PriceHero d={d} tick={tick} reduced={reduced} sample={sample} />
            <SentimentGauge d={d} sample={sample} />

            <section className="lg:col-span-12" aria-labelledby="pd-horizons">
              <h2 id="pd-horizons" className="sr-only">Predictions by horizon</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-3">
                {HORIZONS.map((h) => (
                  <HorizonCard
                    key={h}
                    h={h}
                    p={predictions.find((p) => p.horizon === h)}
                    bt={d.backtest?.horizons.find((b) => b.horizon === h)}
                    best={best === h}
                    now={now}
                    selected={horizon === h}
                    onSelect={() => setHorizon(h)}
                    livePrice={price}
                  />
                ))}
              </div>
            </section>

            <section className={`${PANEL} lg:col-span-8 min-w-0`} aria-labelledby="pd-chart">
              <PanelHead title="Actual vs predicted · 30m bars" sample={sample} right={<HorizonToggle value={horizon} onChange={setHorizon} id="pd-chart-toggle" />} />
              <h2 id="pd-chart" className="sr-only">Actual price for the last 72 hours with the {horizon} prediction band and forward path</h2>
              <div className="px-4 pt-2.5 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[10px] text-muted">
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-0.5 bg-ink" />Actual (30m + live)</span>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t border-dashed border-ink/60" />Past {horizon} calls</span>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 border-t-2 border-dotted border-ink" />Forward path</span>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="w-4 h-2 bg-ink/20" />Band</span>
                {sel && (
                  <span className="ml-auto text-ink tabular-nums">
                    {horizon} → <Px value={sel.pred_price} /> at {fmtClock(sel.target_time)}
                  </span>
                )}
              </div>
              <div className="h-[300px] sm:h-[380px] lg:h-[440px] p-1">
                {d.bars && d.bars.length ? (
                  <MainChart bars={d.bars} history={d.history?.[horizon] ?? null} predictions={predictions} horizon={horizon} livePrice={tick.price} reducedMotion={reduced} />
                ) : (
                  <div className="p-4"><Pending>{d.failed.bars ? 'Price bars unavailable' : 'Loading price bars'}</Pending></div>
                )}
              </div>
            </section>

            <Broadcast items={feed} reduced={reduced} sample={sample} now={now} />

            <TrackRecord rows={d.history?.[horizon] ?? null} horizon={horizon} setHorizon={setHorizon} sample={sample} failed={d.failed.history} />
            <Accuracy d={d} best={best} sample={sample} />
          </div>

          <footer className="border-t border-ink/15 px-3 sm:px-4 py-4 grid gap-4 md:grid-cols-2 text-[12px] leading-relaxed text-muted">
            <p>
              <span className="small-caps text-[9px] tracking-[0.2em] text-ink block mb-1">Not financial advice</span>
              Experimental research model. Predictions can be wrong, and a past hit rate does not promise a future one.
            </p>
            <p>
              <span className="small-caps text-[9px] tracking-[0.2em] text-ink block mb-1">Methodology</span>
              The model is trained on X mention volume, X post sentiment and price history. Accuracy is measured on a
              held-out test from 2026-01-01, against a market baseline. Live price from Binance's public PEPE/USDT feed.
              Posts are shown as paraphrases, without usernames.
            </p>
          </footer>
        </div>

        <p className="mt-4 small-caps text-[9px] tracking-[0.2em] text-muted">
          Charts by <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">TradingView Lightweight Charts</a>
          <span className="mx-2">·</span>
          <Link to="/how-it-works" className="underline underline-offset-2 hover:text-ink">How Contextive measures</Link>
        </p>
      </div>
    </main>
  );
}
