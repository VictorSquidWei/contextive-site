// lightweight-charts (TradingView, Apache-2.0) wrappers for /predict.
// Monochrome on the dark terminal tokens; bands are drawn by a small series primitive.

import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import {
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type IPrimitivePaneView,
  type IPrimitivePaneRenderer,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
  type LineData,
  type WhitespaceData,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
} from 'lightweight-charts';
import { fmtPrice, toSec } from './format';
import { type Bar, type Horizon, type HistoryRow, type Prediction } from './types';
import { ascUnique, bandAt, bandPoints, isPlaceholderCall, pastPlaceholderAt, bandExtent, buildForwardPath, forwardTime, initialFit, interpAt, pastCalls, isUserRangeChange, nextFit, rangeFrom, padLogicalRight, pickMarkLabels, readoutKind, segmentHorizon, STEP, type ChartRange, type FitState, type LogicalRange, type Readout } from './logic';

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer['draw']>[0];

const C = {
  ink: '#F5F5F3',
  muted: 'rgb(160,160,155)',
  faint: 'rgba(245,245,243,0.45)',
  grid: 'rgba(245,245,243,0.06)',
  band: 'rgba(245,245,243,0.10)',
  bandPast: 'rgba(245,245,243,0.06)',
  bandEdge: 'rgba(245,245,243,0.28)',
};

/** Minimum on-screen distance between two forward-marker labels ("12h" is ~20px wide). */
const MARK_LABEL_GAP = 26;
const FONT = '"JetBrains Mono", ui-monospace, monospace';

export interface BandPoint {
  time: number;
  lo: number;
  hi: number;
}

// ── Band fill primitive ───────────────────────────────────────────────────────
class BandRenderer implements IPrimitivePaneRenderer {
  constructor(private pts: { x: number; lo: number; hi: number }[], private fill: string, private edge: string) {}
  draw(target: CanvasRenderingTarget2D) {
    if (this.pts.length < 2) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.beginPath();
      this.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.hi) : ctx.moveTo(p.x, p.hi)));
      for (let i = this.pts.length - 1; i >= 0; i--) ctx.lineTo(this.pts[i].x, this.pts[i].lo);
      ctx.closePath();
      ctx.fillStyle = this.fill;
      ctx.fill();
      ctx.strokeStyle = this.edge;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      this.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.hi) : ctx.moveTo(p.x, p.hi)));
      ctx.stroke();
      ctx.beginPath();
      this.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.lo) : ctx.moveTo(p.x, p.lo)));
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }
}

class BandPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private data: BandPoint[] = [];
  constructor(private fill: string, private edge: string) {}
  attached(p: SeriesAttachedParameter<Time>) {
    this.param = p;
  }
  detached() {
    this.param = null;
  }
  setData(d: BandPoint[]) {
    // Time-sorted, one point per time (later wins, as for lines): drawing, bandAt and
    // bandExtent all assume that order.
    this.data = ascUnique(d);
    this.param?.requestUpdate();
  }
  points() {
    return this.data;
  }
  // Keep the band on screen: the price scale autoscales to include it.
  // Only the visible part counts (interpolated at the edges, see bandExtent), so zooming
  // to 12h or 24h rescales to what is on screen.
  autoscaleInfo() {
    if (!this.data.length) return null;
    const vr = this.param?.chart.timeScale().getVisibleRange();
    const from = vr ? (vr.from as number) : -Infinity;
    const to = vr ? (vr.to as number) : Infinity;
    const r = bandExtent(this.data, from, to);
    return r ? { priceRange: r } : null;
  }
  paneViews(): IPrimitivePaneView[] {
    const self = this;
    return [
      {
        zOrder: () => 'bottom' as const,
        renderer() {
          const p = self.param;
          if (!p) return null;
          const ts = p.chart.timeScale();
          const pts: { x: number; lo: number; hi: number }[] = [];
          for (const d of self.data) {
            const x = ts.timeToCoordinate(d.time as UTCTimestamp);
            const lo = p.series.priceToCoordinate(d.lo);
            const hi = p.series.priceToCoordinate(d.hi);
            if (x == null || lo == null || hi == null) continue;
            pts.push({ x, lo, hi });
          }
          return new BandRenderer(pts, self.fill, self.edge);
        },
      },
    ];
  }
}

// Room for the last time-axis label (about half a "08:00" label plus a margin).
const AXIS_RIGHT_PAD = 28;

function baseChart(el: HTMLElement): IChartApi {
  const chart = createChart(el, {
    autoSize: true,
    layout: {
      background: { color: 'transparent' },
      textColor: C.muted,
      fontFamily: FONT,
      fontSize: 10,
      attributionLogo: true,
    },
    grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
    rightPriceScale: { borderColor: C.grid, scaleMargins: { top: 0.12, bottom: 0.08 } },
    timeScale: { borderColor: C.grid, timeVisible: true, secondsVisible: false, rightOffset: 2, rightOffsetPixels: AXIS_RIGHT_PAD },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: C.faint, labelBackgroundColor: '#2A2A28' },
      horzLine: { color: C.faint, labelBackgroundColor: '#2A2A28' },
    },
    localization: { priceFormatter: (p: number) => fmtPrice(p, 4) },
    handleScroll: { vertTouchDrag: false },
  });
  // The library's attribution link has no text; give it an accessible name.
  el.querySelector('a[href*="tradingview"]')?.setAttribute('aria-label', 'TradingView (chart library)');
  return chart;
}

/** Series data as plain {time, value?} points (times are UTC seconds throughout). */
const pts = (d: readonly (LineData<Time> | WhitespaceData<Time>)[]) => d as unknown as { time: number; value?: number }[];

const PRICE_FORMAT = { type: 'custom' as const, formatter: (p: number) => fmtPrice(p, 4), minMove: 1e-12 };

/** Viewport tracking. The chart counts as user-adjusted only when its visible logical range
 *  really changes after a direct gesture, never because of our own fit/setVisibleRange calls
 *  (see isUserRangeChange). Returns `programmatic(fn)` for our own range changes and `sync()`
 *  to call after data updates. */
function useViewport(
  el: RefObject<HTMLDivElement>,
  api: MutableRefObject<{ chart: IChartApi } | null>,
  fit: MutableRefObject<FitState>,
  gen: number
) {
  const st = useRef<{ programmatic: number; expected: LogicalRange | null; gestureAt: number | null }>({
    programmatic: 0,
    expected: null,
    gestureAt: null,
  });

  useEffect(() => {
    const node = el.current;
    const chart = api.current?.chart;
    if (!node || !chart) return;
    const ts = chart.timeScale();
    const gesture = () => (st.current.gestureAt = Date.now());
    const drag = (e: Event) => (e as PointerEvent).buttons && gesture();
    // Capture phase: the chart library stops propagation of some pointer/mouse events.
    const evs: [string, EventListener][] = [
      ['wheel', gesture],
      ['pointerdown', gesture],
      ['mousedown', gesture],
      ['touchstart', gesture],
      ['pointermove', drag],
      ['mousemove', drag],
      ['touchmove', gesture],
      ['keydown', gesture],
    ];
    const opts = { capture: true, passive: true };
    evs.forEach(([e, f]) => node.addEventListener(e, f, opts));
    const onRange = (r: LogicalRange | null) => {
      const s = st.current;
      if (
        fit.current.key != null &&
        isUserRangeChange({ programmatic: s.programmatic > 0, expected: s.expected, next: r, gestureAt: s.gestureAt, now: Date.now() })
      ) {
        fit.current = { ...fit.current, userAdjusted: true };
      }
      s.expected = r; // follow the latest range (ours, a resize, a live bar, or the user's)
    };
    ts.subscribeVisibleLogicalRangeChange(onRange);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(onRange);
      evs.forEach(([e, f]) => node.removeEventListener(e, f, opts));
    };
  }, [el, api, fit, gen]);

  /** Re-read the visible range right after our own changes (new data or a fit), so a later
   *  range notification for that change compares equal and never counts as the user's. No
   *  time-based suppression: a real zoom or pan landing next to a data update still counts. */
  const sync = () => {
    const r = api.current?.chart.timeScale().getVisibleLogicalRange();
    st.current.expected = r ? { from: r.from, to: r.to } : null;
  };
  /** Run one of our own range changes; notifications fired during it are ignored. */
  const programmatic = (fn: () => void) => {
    const s = st.current;
    s.programmatic += 1;
    try {
      fn();
    } finally {
      s.programmatic -= 1;
      sync();
    }
  };
  return { programmatic, sync };
}

// ── Main chart: actual price + selected-horizon bands + forward path ──────────
/** One component for the inline chart and the full-screen overlay. `range` sets the visible
 *  window ('auto' = the inline default), `allPaths` draws the forward path through every
 *  horizon (the selected one stays highlighted), `onHover` receives the crosshair readout. */
export function MainChart({
  bars,
  history,
  predictions,
  horizon,
  livePrice,
  reducedMotion,
  range = 'auto',
  allPaths = false,
  pathsTo = '24h',
  onHover,
}: {
  /** where "all horizons" ends: the active group's longest horizon */
  pathsTo?: Horizon;
  bars: Bar[];
  history: HistoryRow[] | null;
  predictions: Prediction[];
  horizon: Horizon;
  livePrice: number | null;
  reducedMotion: boolean;
  range?: ChartRange;
  allPaths?: boolean;
  onHover?: (r: Readout | null) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<{
    chart: IChartApi;
    actual: ISeriesApi<'Line'>;
    past: ISeriesApi<'Line'>;
    fwd: ISeriesApi<'Line'>;
    pastBand: BandPrimitive;
    fwdBand: BandPrimitive;
    marks: ISeriesMarkersPluginApi<Time>;
  } | null>(null);
  const lastBar = useRef<{ time: number; value: number } | null>(null);
  // Bumped whenever a chart instance is (re)created, so the data effects re-run against
  // the new instance (StrictMode remounts, reduced-motion toggles).
  const [gen, setGen] = useState(0);
  // Visible range: set on a new instance or horizon, follow new data until the user
  // zooms or pans, then keep their range (see nextFit).
  const fit = useRef<FitState>(initialFit);
  const vp = useViewport(el, api, fit, gen);
  // Wide (≥640px) charts default to the full 72h; tracked so a resize across the
  // breakpoint re-applies the default window.
  const [roomy, setRoomy] = useState(false);
  const fitSrc = useRef<{ t0: number; anchorT: number; endT: number } | null>(null);
  // The chosen range (auto: phones get the last 24h plus the forward path, wider
  // screens the full 72h).
  const applyFit = () => {
    const a = api.current;
    const src = fitSrc.current;
    if (!a || !src) return;
    const wide = (el.current?.clientWidth ?? 0) >= 640;
    const fromT = rangeFrom(range, src.t0, src.anchorT, wide);
    vp.programmatic(() => {
      const ts = a.chart.timeScale();
      // Bar indices for the requested window, computed here rather than read back after
      // setVisibleRange (which applies later), then widened so the last axis label fits.
      const fi = ts.timeToIndex(fromT as UTCTimestamp, true);
      const ti = ts.timeToIndex(src.endT as UTCTimestamp, true);
      if (fi == null || ti == null) ts.setVisibleRange({ from: fromT as UTCTimestamp, to: src.endT as UTCTimestamp });
      else ts.setVisibleLogicalRange(padLogicalRight({ from: fi, to: ti }, ts.width(), AXIS_RIGHT_PAD));
    });
  };
  const markSrc = useRef<{ preds: Prediction[]; anchorT: number; horizon: Horizon } | null>(null);
  // Labels drawn last time, so a pan or zoom only rewrites the markers when they change.
  const labelKey = useRef('');
  // Horizon labels sit close together near "now" (1h is two bars out): label the selected
  // horizon always and every other one only where it clears its neighbours on screen.
  const paintMarks = (force = true) => {
    const a = api.current;
    const m = markSrc.current;
    if (!a || !m) return;
    const ts = a.chart.timeScale();
    const at = m.preds.map((p) => ({ key: p.horizon as string, time: forwardTime(p, m.anchorT) }));
    const shown = pickMarkLabels(at.map((x) => ({ key: x.key, x: ts.timeToCoordinate(x.time as UTCTimestamp) })), m.horizon, MARK_LABEL_GAP);
    const key = `${m.horizon}|${at.map((x) => `${x.key}@${x.time}:${shown.has(x.key) ? 1 : 0}`).join(',')}`;
    if (!force && key === labelKey.current) return;
    labelKey.current = key;
    a.marks.setMarkers(
      m.preds.map(
        (p): SeriesMarker<Time> => ({
          time: forwardTime(p, m.anchorT) as UTCTimestamp,
          position: 'aboveBar',
          shape: 'circle',
          color: p.horizon === m.horizon ? C.ink : C.faint,
          text: shown.has(p.horizon) ? p.horizon : '',
          size: p.horizon === m.horizon ? 1 : 0.5,
        })
      )
    );
  };
  // Pans, zooms and resizes move the markers relative to each other: re-pick the labels.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const ts = a.chart.timeScale();
    const repaint = () => paintMarks(false);
    ts.subscribeVisibleLogicalRangeChange(repaint);
    ts.subscribeSizeChange(repaint);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(repaint);
      ts.unsubscribeSizeChange(repaint);
    };
  }, [gen]);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const check = () => setRoomy(node.clientWidth >= 640);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!el.current) return;
    const chart = baseChart(el.current);
    const past = chart.addSeries(LineSeries, {
      color: C.faint,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceFormat: PRICE_FORMAT,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      title: '',
    });
    const fwd = chart.addSeries(LineSeries, {
      color: C.ink,
      lineWidth: 2,
      lineStyle: LineStyle.Dotted,
      priceFormat: PRICE_FORMAT,
      lastValueVisible: false,
      priceLineVisible: false,
      pointMarkersVisible: true,
      pointMarkersRadius: 3,
    });
    const actual = chart.addSeries(LineSeries, {
      color: C.ink,
      lineWidth: 2,
      priceFormat: PRICE_FORMAT,
      lastValueVisible: true,
      priceLineVisible: true,
      priceLineColor: C.faint,
      priceLineStyle: LineStyle.SparseDotted,
      lastPriceAnimation: reducedMotion ? 0 : 1,
    });
    const pastBand = new BandPrimitive(C.bandPast, 'rgba(245,245,243,0.14)');
    const fwdBand = new BandPrimitive(C.band, C.bandEdge);
    past.attachPrimitive(pastBand);
    fwd.attachPrimitive(fwdBand);
    const marks = createSeriesMarkers(fwd, []);
    api.current = { chart, actual, past, fwd, pastBand, fwdBand, marks };
    setGen((g) => g + 1);
    return () => {
      chart.remove();
      api.current = null;
    };
  }, [reducedMotion]);

  // Crosshair readout: actual from the hovered bar; the call and band are read the way they
  // are drawn (interpolated between points), past calls first, then the forward path.
  const hoverRef = useRef(onHover);
  hoverRef.current = onHover;
  // Time under the crosshair, so the readout can be recomputed when data, live price,
  // horizon, range or the all-horizons setting change under a stationary pointer.
  const hoverT = useRef<number | null>(null);
  // The past calls as drawn, with their provenance, for the readout's placeholder flag.
  const pastRows = useRef<(HistoryRow & { ts: number })[]>([]);
  const readAt = (t: number): Readout | null => {
    const a = api.current;
    if (!a) return null;
    const act = a.actual.data();
    const lastT = act.length ? (act[act.length - 1].time as number) : -Infinity;
    const actual = t <= lastT ? interpAt(pts(act), t) : null;
    const pastPts = pts(a.past.data());
    const past = interpAt(pastPts, t);
    const fwd = interpAt(pts(a.fwd.data()), t);
    const kind = readoutKind(t, past, fwd, pastPts.length ? pastPts[pastPts.length - 1].time : null);
    const call = kind === 'past' ? past : kind === 'forecast' ? fwd : null;
    const band = kind === 'past' ? bandAt(a.pastBand.points(), t) : kind === 'forecast' ? bandAt(a.fwdBand.points(), t) : null;
    const m = markSrc.current;
    const fwdHorizon = kind === 'forecast' && m ? segmentHorizon(m.preds.map((p) => ({ horizon: p.horizon, time: forwardTime(p, m.anchorT) })), t) : null;
    const pastStub = kind === 'past' ? pastPlaceholderAt(pastRows.current, t) : false;
    return { time: t, actual, call, band, kind, fwdHorizon, pastStub };
  };
  const refreshHover = () => {
    const cb = hoverRef.current;
    if (cb && hoverT.current != null) cb(readAt(hoverT.current));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const onMove = (param: { time?: Time; point?: { x: number; y: number } }) => {
      const cb = hoverRef.current;
      if (!cb) return;
      if (param.time == null || !param.point) {
        hoverT.current = null;
        return cb(null);
      }
      hoverT.current = param.time as number;
      cb(readAt(hoverT.current));
    };
    a.chart.subscribeCrosshairMove(onMove);
    return () => {
      a.chart.unsubscribeCrosshairMove(onMove);
    };
  }, [gen]);

  // Data (bars, history, forward path) — rebuilt when inputs or the horizon change.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const line: LineData<Time>[] = ascUnique(
      bars.map((b) => ({ time: toSec(b.t) as UTCTimestamp, value: b.c })).filter((d) => Number.isFinite(d.value))
    );
    a.actual.setData(line);
    lastBar.current = line.length ? { time: line[line.length - 1].time as number, value: line[line.length - 1].value } : null;
    const t0 = line.length ? (line[0].time as number) : 0;

    // Past calls only: a call whose target time is still ahead belongs to the forward
    // path, not here, or it draws a second band and line on top of the forecast.
    const anchorT = lastBar.current?.time ?? Math.floor(Date.now() / 1000);
    // Cutoff is "now" (or the last bar if later), so due calls still show while bars lag a poll.
    const hist = pastCalls(history ?? [], t0, Math.max(anchorT, Math.floor(Date.now() / 1000)));
    pastRows.current = hist;
    a.past.setData(ascUnique(hist.map((r) => ({ time: r.ts as UTCTimestamp, value: r.pred_price }))));
    a.pastBand.setData(bandPoints(hist));

    // Forward path: from the last bar through each horizon up to the selected one.
    const { points, band, preds } = buildForwardPath(predictions, allPaths ? pathsTo : horizon, anchorT, lastBar.current?.value);
    a.fwd.setData(points.map((p) => (p.value == null ? { time: p.time as UTCTimestamp } : { time: p.time as UTCTimestamp, value: p.value })) as (LineData<Time> | WhitespaceData<Time>)[]);
    a.fwdBand.setData(band);
    markSrc.current = { preds, anchorT, horizon };
    paintMarks();
    applyLive(); // setData dropped the live tick drawn over the polled bars; restore it
    refreshHover();
    vp.sync(); // range shifts caused by new data are ours, not the user's
    const f = nextFit(fit.current, `${gen}|${horizon}|${range}|${allPaths}|${pathsTo}`, line.length > 0);
    fit.current = f.state;
    fitSrc.current = { t0, anchorT, endT: band.length ? band[band.length - 1].time + STEP * 2 : anchorT + STEP * 2 };
    if (f.fit) applyFit();
  }, [bars, history, predictions, horizon, gen, range, allPaths]);

  // A resize across the breakpoint re-picks the marker labels and, unless the user has
  // zoomed or panned, re-applies the default window for the new width. It must not rewrite the
  // series (that would drop the live tick drawn on top of the polled bars).
  useEffect(() => {
    paintMarks();
    if (fit.current.key != null && !fit.current.userAdjusted) applyFit();
  }, [roomy, gen]);

  // Live ticks update the current 30m bar's close (or open a new bar). The latest tick is
  // kept so a data rebuild (new bars, range or all-horizons change) can put it back on top
  // of the polled bars instead of leaving the chart at a stale close until the next tick.
  const liveRef = useRef<number | null>(livePrice);
  liveRef.current = livePrice;
  const applyLive = () => {
    const a = api.current;
    const lb = lastBar.current;
    const px = liveRef.current;
    if (!a || px == null || !lb) return false;
    const nowS = Math.floor(Date.now() / 1000);
    const bucket = nowS - (nowS % STEP);
    const t = Math.max(bucket, lb.time);
    try {
      a.actual.update({ time: t as UTCTimestamp, value: px });
      lastBar.current = { time: t, value: px };
      return true;
    } catch {
      return false; /* out-of-order update; ignore */
    }
  };
  useEffect(() => {
    if (!applyLive()) return;
    refreshHover();
    vp.sync(); // a new live bar can shift the range; that's not the user
  }, [livePrice, gen]);

  return <div ref={el} className="w-full h-full" />;
}

// ── Track record: predicted vs realized at each target time ──────────────────
export function TrackRecordChart({ rows, resetKey }: { rows: HistoryRow[]; resetKey?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<{
    chart: IChartApi;
    actual: ISeriesApi<'Line'>;
    pred: ISeriesApi<'Line'>;
    band: BandPrimitive;
    marks: ISeriesMarkersPluginApi<Time>;
  } | null>(null);
  const [gen, setGen] = useState(0);
  const fit = useRef<FitState>(initialFit);
  const vp = useViewport(el, api, fit, gen);

  useEffect(() => {
    if (!el.current) return;
    const chart = baseChart(el.current);
    const pred = chart.addSeries(LineSeries, {
      color: C.faint,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceFormat: PRICE_FORMAT,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    const actual = chart.addSeries(LineSeries, {
      color: C.ink,
      lineWidth: 2,
      priceFormat: PRICE_FORMAT,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    const band = new BandPrimitive(C.bandPast, 'rgba(245,245,243,0.16)');
    pred.attachPrimitive(band);
    const marks = createSeriesMarkers(actual, []);
    api.current = { chart, actual, pred, band, marks };
    setGen((g) => g + 1);
    return () => {
      chart.remove();
      api.current = null;
    };
  }, []);

  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const done = rows
      .filter((r) => r.actual_price != null)
      .map((r) => ({ ...r, ts: toSec(r.target_time) }))
      .sort((x, y) => x.ts - y.ts);
    a.actual.setData(ascUnique(done.map((r) => ({ time: r.ts as UTCTimestamp, value: r.actual_price as number }))));
    // Placeholder rows (is_stub / gbm_error) aren't model calls: plot what happened, but no
    // predicted line, band or hit/miss marker for them.
    const real = done.filter((r) => !isPlaceholderCall(r, null));
    a.pred.setData(ascUnique(real.filter((r) => r.pred_price != null).map((r) => ({ time: r.ts as UTCTimestamp, value: r.pred_price as number }))));
    a.band.setData(bandPoints(real));
    // Thin the markers on long series so the line stays readable.
    const every = Math.max(1, Math.ceil(real.length / 40));
    a.marks.setMarkers(
      real
        .filter((r, i) => r.hit != null && i % every === 0)
        .map(
          (r): SeriesMarker<Time> => ({
            time: r.ts as UTCTimestamp,
            position: r.hit ? 'aboveBar' : 'belowBar',
            shape: r.hit ? 'circle' : 'square',
            color: r.hit ? C.ink : 'rgba(245,245,243,0.4)',
            size: 0.4,
          })
        )
    );
    // Refit after each update (so newer results stay in view) unless the user has
    // zoomed or panned since the last instance/horizon change.
    const f = nextFit(fit.current, `${gen}|${resetKey ?? ''}`, done.length > 0);
    fit.current = f.state;
    vp.sync(); // range shifts caused by new data are ours, not the user's
    // fitContent keeps rightOffsetPixels, so the last axis label has room.
    if (f.fit) vp.programmatic(() => a.chart.timeScale().fitContent());
  }, [rows, gen, resetKey]);

  return <div ref={el} className="w-full h-full" />;
}
