// Small display atoms shared by the coin pages and the /predict index.

import type { ReactNode } from 'react';
import { fmtPct, priceParts } from './format';

export const LABEL = 'small-caps text-[10px] tracking-[0.2em] text-muted';
export const PANEL = 'border border-ink/15 bg-canvas';

export function Px({ value, sig = 4, className = '' }: { value: number | null | undefined; sig?: number; className?: string }) {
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

/** Signed move with an arrow. `plain` drops the up/down tint (placeholder calls: a gap
 *  between a stand-in's price and the live price is not a call). */
export function Delta({ v, children, className = '', plain = false }: { v: number | null | undefined; children?: ReactNode; className?: string; plain?: boolean }) {
  const dir = v == null || !Number.isFinite(v) || v === 0 ? 0 : v > 0 ? 1 : -1;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${plain || !dir ? 'text-muted' : dir > 0 ? 'pd-up' : 'pd-down'} ${className}`}>
      <span aria-hidden className="text-[0.8em]">{dir > 0 ? '▲' : dir < 0 ? '▼' : '■'}</span>
      <span className="sr-only">{dir > 0 ? 'up' : dir < 0 ? 'down' : 'flat'}</span>
      {children ?? fmtPct(v)}
    </span>
  );
}

export function SampleTag({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="small-caps text-[9px] tracking-[0.2em] px-1.5 py-0.5 border border-dashed border-ink/40 text-muted whitespace-nowrap">
      Sample data
    </span>
  );
}

export function PanelHead({ title, right, sample, tag }: { title: string; right?: ReactNode; sample: boolean; tag?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-4 py-2.5 border-b border-ink/10">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
        <span aria-hidden className="inline-block w-1.5 h-1.5 rotate-45 bg-ink shrink-0" />
        <h2 className="small-caps text-[10px] tracking-[0.22em] text-ink leading-snug">{title}</h2>
        <SampleTag on={sample} />
        {tag}
      </div>
      {right && <div className="ml-auto max-w-full">{right}</div>}
    </div>
  );
}

