// Horizon keys, groups and labels. Pure: no React, no fetches.
// A coin's horizons come from GET /v1/predict/coins; nothing here hard-codes which exist.
import type { Horizon } from './types';

export type HorizonGroup = 'minutes' | 'hours' | 'days';
export const HORIZON_GROUPS: HorizonGroup[] = ['minutes', 'hours', 'days'];
export const GROUP_LABEL: Record<HorizonGroup, string> = { minutes: 'Minutes', hours: 'Hours', days: 'Days' };

const KEY = /^(\d+)([mhd])$/;
const UNIT: Record<string, { group: HorizonGroup; hours: number; one: string; many: string }> = {
  m: { group: 'minutes', hours: 1 / 60, one: 'min', many: 'min' },
  h: { group: 'hours', hours: 1, one: 'hour', many: 'hours' },
  d: { group: 'days', hours: 24, one: 'day', many: 'days' },
};

/** A well-formed horizon key with a positive count ("1m", "24h", "10d"). */
export function isHorizon(v: unknown): v is Horizon {
  if (typeof v !== 'string') return false;
  const m = KEY.exec(v);
  return m != null && Number(m[1]) > 0;
}

function parse(h: string): { n: number; u: (typeof UNIT)[string] } | null {
  const m = KEY.exec(h);
  return m ? { n: Number(m[1]), u: UNIT[m[2]] } : null;
}

/** Length in hours (5m → 1/12, 2d → 48). NaN for a malformed key. */
export function horizonHours(h: string): number {
  const p = parse(h);
  return p ? p.n * p.u.hours : NaN;
}

/** Group by suffix: m → minutes, h → hours, d → days. */
export function horizonGroup(h: string): HorizonGroup | null {
  return parse(h)?.u.group ?? null;
}

/** "1 min", "5 min", "1 hour", "3 hours", "2 days", "10 days". */
export function horizonLabel(h: string): string {
  const p = parse(h);
  if (!p) return h;
  return `${p.n} ${p.n === 1 ? p.u.one : p.u.many}`;
}

/** Valid, de-duplicated, shortest first. */
export function sortHorizons(list: readonly string[] | null | undefined): Horizon[] {
  const seen = new Set<string>();
  const out: Horizon[] = [];
  for (const h of list ?? []) {
    if (isHorizon(h) && !seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out.sort((a, b) => horizonHours(a) - horizonHours(b));
}

export interface HorizonGroupView {
  group: HorizonGroup;
  label: string;
  horizons: Horizon[];
}

/** The groups that have at least one horizon, in Minutes · Hours · Days order. */
export function groupHorizons(list: readonly string[] | null | undefined): HorizonGroupView[] {
  const hs = sortHorizons(list);
  return HORIZON_GROUPS.map((g) => ({ group: g, label: GROUP_LABEL[g], horizons: hs.filter((h) => horizonGroup(h) === g) })).filter((g) => g.horizons.length > 0);
}

/** The horizon to show by default: `pref` when the coin serves it, else the first hours
 *  horizon, else the first of any. Null when the coin serves none. */
export function defaultHorizon(list: readonly Horizon[], pref: Horizon = '6h'): Horizon | null {
  if (list.includes(pref)) return pref;
  return list.find((h) => horizonGroup(h) === 'hours') ?? list[0] ?? null;
}

/** Served by the climatology fallback (model id like "sol-climatology@1.0.0"): no edge, just
 *  the base rate. Such a horizon never gets a quality badge. */
export function isBaseRateModel(model: string | null | undefined): boolean {
  return typeof model === 'string' && /-climatology(?:$|[@:\-_.\s])/i.test(model);
}

/** A horizon's caveat, e.g. "probability quality only; not tradeable after costs". First
 *  non-blank string wins: the /live call's `caveat`, the backtest row's `caveat` (next to the
 *  badge), extras[h].caveat, then extras.caveat_by_h[h]. Anything else (null, blank, wrong
 *  type, missing object) is skipped, so a partial API never breaks the page. */
export function caveatFor(
  h: Horizon,
  p: { caveat?: unknown } | null | undefined,
  extras: unknown,
  row?: { caveat?: unknown } | null
): string | null {
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);
  const ex = obj(extras);
  return clean(p?.caveat) ?? clean(row?.caveat) ?? clean(obj(ex?.[h])?.caveat) ?? clean(obj(ex?.caveat_by_h)?.[h]);
}

/** Holm footnote for the days group, with the corrected count. */
export function daysFootnote(nDays: number): string {
  return `Days horizons: single 2026 test read; significance corrected across ${nDays} horizon${nDays === 1 ? '' : 's'} (Holm).`;
}

/** "the next 1, 3, 6, 12 and 24 hours" for one unit; "the next 1 hour out to 10 days" across
 *  units. Empty list → null (the page then names no horizons). */
export function horizonSpanText(list: readonly string[] | null | undefined): string | null {
  const hs = sortHorizons(list);
  if (!hs.length) return null;
  const ps = hs.map((h) => parse(h)!);
  const sameUnit = ps.every((p) => p.u === ps[0].u);
  if (hs.length === 1) return `the next ${horizonLabel(hs[0])}`;
  if (!sameUnit) return `the next ${horizonLabel(hs[0])} out to ${horizonLabel(hs[hs.length - 1])}`;
  const ns = ps.map((p) => String(p.n));
  return `the next ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]} ${ps[0].u.many}`;
}

/** The index lede's range, from the union of every coin's /coins horizons. One unit keeps the
 *  hour list ("for the next 1, 3, 6, 12 and 24 hours"); across units it is a range in words
 *  ("from 1 hour to 10 days ahead", "from 1 minute to 10 days ahead"). `varies` is set when
 *  the coins don't all list the same horizons. Null when no coin lists any. */
export function horizonRangeText(lists: readonly (readonly string[] | null | undefined)[]): { text: string; varies: boolean } | null {
  const sets = lists.map((l) => sortHorizons(l)).filter((l) => l.length);
  const all = sortHorizons(sets.flat());
  if (!all.length) return null;
  const varies = sets.some((l) => l.join(',') !== all.join(','));
  const first = parse(all[0])!;
  const last = parse(all[all.length - 1])!;
  if (first.u === last.u) return { text: `for ${horizonSpanText(all)}`, varies };
  const word = (p: { n: number; u: (typeof UNIT)[string] }) => {
    const one = p.u === UNIT.m ? 'minute' : p.u.one;
    const many = p.u === UNIT.m ? 'minutes' : p.u.many;
    return `${p.n} ${p.n === 1 ? one : many}`;
  };
  return { text: `from ${word(first)} to ${word(last)} ahead`, varies };
}
