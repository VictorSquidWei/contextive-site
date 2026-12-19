// Formatting for very small prices (PEPE trades well below a cent).
// 0.00000346 renders as "0.0₅346": the subscript is the count of zeros after the
// decimal point, the trading-terminal convention.

const SUB = '₀₁₂₃₄₅₆₇₈₉';
const toSub = (n: number) => String(n).split('').map((d) => SUB[Number(d)]).join('');

export interface PriceParts {
  /** "0.0" when compressed, else the whole formatted string */
  lead: string;
  /** zero count to show as subscript, or null */
  zeros: number | null;
  /** significant digits after the zeros */
  digits: string;
}

/** Split a price into parts for subscript-zero rendering. `sig` significant digits. */
export function priceParts(p: number, sig = 4): PriceParts {
  if (!Number.isFinite(p)) return { lead: '—', zeros: null, digits: '' };
  const a = Math.abs(p);
  const sign = p < 0 ? '−' : '';
  if (a === 0) return { lead: '0', zeros: null, digits: '' };
  // Exactly `sig` significant digits with trailing zeros kept, so a price never shortens when
  // it lands on a round value (0.05000, not 0.05) and reads the same at every breakpoint.
  if (a >= 0.01) {
    const n = Math.max(sig, 1);
    return { lead: sign + a.toLocaleString('en-US', { minimumSignificantDigits: n, maximumSignificantDigits: n }), zeros: null, digits: '' };
  }
  // Round first, then read the exponent: toExponential carries 9.9996e-7 to 1.000e-6 and
  // keeps exact powers of ten exact, so the zero count always matches the digits.
  const [mant, expStr] = a.toExponential(Math.max(sig, 1) - 1).split('e');
  const exp = Number(expStr);
  if (exp >= -2) {
    // Rounded up to a cent or more (e.g. 0.0099996): format the rounded value plainly.
    const r = Number(mant) * 10 ** exp;
    return priceParts(p < 0 ? -r : r, sig);
  }
  const zeros = -exp - 1; // 3.460e-6 -> 5 zeros after "0."
  const digits = mant.replace('.', '');
  if (zeros < 3) return { lead: sign + '0.' + '0'.repeat(zeros) + digits, zeros: null, digits: '' };
  return { lead: sign + '0.0', zeros, digits };
}

/** Spoken price for screen readers: plain decimal digits, never exponent notation
 *  (1.452e-7 reads as "0.0000001452"). */
export function srPrice(p: number, sig = 4): string {
  const n = Number(p.toPrecision(Math.max(sig, 1)));
  const s = String(n);
  if (!/e/i.test(s)) return s;
  const dp = Math.min(20, Math.max(0, sig - 1 - Math.floor(Math.log10(Math.abs(n)))));
  return n.toFixed(dp).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** Plain-text version with unicode subscript digits (for chart axes and titles). */
export function fmtPrice(p: number | null | undefined, sig = 4): string {
  if (p == null || !Number.isFinite(p)) return '—';
  const x = priceParts(p, sig);
  return x.zeros == null ? x.lead : `${x.lead}${toSub(x.zeros)}${x.digits}`;
}

/** Signed percent from a fraction (0.0123 -> "+1.23%") */
export function fmtPct(f: number | null | undefined, dp = 2): string {
  if (f == null || !Number.isFinite(f)) return '—';
  const v = f * 100;
  const s = v > 0 ? '+' : v < 0 ? '−' : '±';
  return `${s}${Math.abs(v).toFixed(dp)}%`;
}

/** Unsigned percent from a fraction (0.537 -> "53.7%") */
export function fmtRate(f: number | null | undefined, dp = 1): string {
  if (f == null || !Number.isFinite(f)) return '—';
  return `${(f * 100).toFixed(dp)}%`;
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

export function toSec(t: number | string): number {
  if (typeof t === 'number') return t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
  return Math.floor(Date.parse(t) / 1000);
}

export function fmtClock(iso: string | number): string {
  const d = new Date(typeof iso === 'number' ? iso * 1000 : iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function fmtAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '—';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function fmtCountdown(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms <= 0) return 'resolving';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h > 0 ? `${h}:` : ''}${pad(m)}:${pad(ss)}`;
}

/** "Dec 21, 21:30 UTC" for an epoch-ms time. */
export function fmtDateTimeUtc(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const t = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
  return `${day}, ${t} UTC`;
}

/** A countdown that stays readable for days-long horizons: "1d 23h" past a day, else the
 *  clock countdown ("47:12", "3:05:09"). */
export function fmtLeft(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 24 * 3600_000) return fmtCountdown(ms);
  const h = Math.floor(ms / 3600_000);
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** A low–high price range with the shared "0.0₅" prefix written once: 0.0₅336–342.
 *  Falls back to two full prices when the zero counts differ. */
/** `sig` applies to sub-cent ends (PEPE bands, 3 digits after the zeros); cent-and-up ends
 *  (SOL, DOGE, ADA) keep the page's 4 significant digits so close band edges stay distinct. */
export function fmtPriceRange(lo: number | null | undefined, hi: number | null | undefined, sig = 3): string {
  if (lo == null || hi == null || !Number.isFinite(lo) || !Number.isFinite(hi)) return '—';
  const sigFor = (v: number) => (Math.abs(v) >= 0.01 ? Math.max(sig, 4) : sig);
  const a = priceParts(lo, sigFor(lo));
  const b = priceParts(hi, sigFor(hi));
  if (a.zeros != null && a.zeros === b.zeros && a.lead === b.lead) return `${fmtPrice(lo, sigFor(lo))}–${b.digits}`;
  return `${fmtPrice(lo, sigFor(lo))}–${fmtPrice(hi, sigFor(hi))}`;
}

/** "Nov 2 – Dec 17, 2026" (UTC); the year is given once when both ends share it. */
export function fmtSpan(first: string, last: string): string {
  const a = new Date(first);
  const b = new Date(last);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return '—';
  const md = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const y = (d: Date) => d.getUTCFullYear();
  return y(a) === y(b) ? `${md(a)} – ${md(b)}, ${y(b)}` : `${md(a)}, ${y(a)} – ${md(b)}, ${y(b)}`;
}

/** "1m", "1m and 5m", "1m, 5m and 15m". */
export function fmtList(xs: readonly string[]): string {
  if (xs.length <= 1) return xs[0] ?? '';
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}
