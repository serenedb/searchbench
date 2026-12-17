/* Every string the page prints, and the one colour it computes.
   ui/index.html:291, 349-376.

   The precision ladders are load-bearing: a cell that reads "0.003" where the
   original read "0.00" is a different screenshot, so the thresholds are copied
   rather than replaced with a formatter that "does the same thing". */

import type { Measure, ValueMode } from '../model/state';
import { REQUEST_CLASSES, type Counts, type ResourceWindow, type StoreWindow } from './windows';

/** "1,000,000,000". Non-finite → em dash. */
export function fmtItems(n: number | null | undefined): string {
  return Number.isFinite(n) ? new Intl.NumberFormat('en-US').format(n as number) : '—';
}

/** Seconds, 3 significant-ish digits: 123 / 12.3 / 1.23 / 0.123. */
export function fmtSec(s: number | null | undefined): string {
  if (typeof s !== 'number') return '—';
  if (s >= 100) return s.toFixed(0);
  if (s >= 10) return s.toFixed(1);
  if (s >= 1) return s.toFixed(2);
  return s.toFixed(3);
}

/** Binary units, 1024-based, one decimal below 100. */
export function fmtBytes(b: number | null | undefined): string {
  if (typeof b !== 'number' || b <= 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i];
}

/** Seconds in, milliseconds out. */
export function fmtMs(s: number | null | undefined): string {
  if (typeof s !== 'number') return '—';
  const ms = s * 1000;
  if (ms >= 100) return ms.toFixed(0);
  if (ms >= 1) return ms.toFixed(1);
  return ms.toFixed(2);
}

/** "1.00×", "12.3×", "∞×". */
export function fmtRatio(r: number | null | undefined): string {
  return typeof r !== 'number'
    ? '—'
    : !isFinite(r)
      ? '∞×'
      : (r >= 100 ? r.toFixed(0) : r.toFixed(2)) + '×';
}

/** Bytes a window moved: `fmtBytes`, except that zero is a reading, not a gap. */
export function fmtBytesRead(b: number | null | undefined): string {
  return b === 0 ? '0 B' : fmtBytes(b);
}

/** Counts: exact up to 9999, a mean to one decimal below 100, then 12.3k /
    456k / 1.2M / 3.4G. */
export function fmtCount(n: number | null | undefined): string {
  if (typeof n !== 'number') return '—';
  if (n < 1e4) return Number.isInteger(n) || n >= 100 ? String(Math.round(n)) : n.toFixed(1);
  const [div, suffix] = n >= 1e9 ? [1e9, 'G'] : n >= 1e6 ? [1e6, 'M'] : [1e3, 'k'];
  const v = n / div;
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + suffix;
}

/** Dollars, three significant digits below $100: $1.23, $0.0684, $0.000400. */
export function fmtUsd(v: number | null | undefined): string {
  if (typeof v !== 'number') return '—';
  if (v === 0) return '$0';
  const digits =
    v >= 100 ? 0 : v >= 10 ? 1 : v >= 1 ? 2 : Math.min(8, 2 - Math.floor(Math.log10(v)));
  return '$' + v.toFixed(digits);
}

/** How each measure reads in captions, legends and tooltips. */
export const MEASURE_TEXT: Record<
  Measure,
  { label: string; unit: string; best: string; order: readonly [string, string] }
> = {
  time: {
    label: 'latency',
    unit: 'seconds',
    best: 'fastest',
    order: ['fastest first', 'slowest first'],
  },
  requests: {
    label: 'requests',
    unit: 'object-store requests per query',
    best: 'fewest',
    order: ['fewest first', 'most first'],
  },
  read: {
    label: 'bytes read',
    unit: 'bytes read from storage per query',
    best: 'least',
    order: ['least first', 'most first'],
  },
  cost: {
    label: 'request cost',
    unit: 'request $ per 1,000 queries',
    best: 'cheapest',
    order: ['cheapest first', 'dearest first'],
  },
};

/** A cell's own number in the table's absolute views. */
export function fmtMeasure(measure: Measure, v: number, valueMode: ValueMode): string {
  switch (measure) {
    case 'time':
      return valueMode === 'ms' ? fmtMs(v) : fmtSec(v);
    case 'requests':
      return fmtCount(v);
    case 'read':
      return fmtBytesRead(v);
    case 'cost':
      return fmtUsd(v);
  }
}

/** "get 85 · head 85": the classes a window's requests fell in, most first. */
export function fmtRequestClasses(w: StoreWindow): string {
  const parts = REQUEST_CLASSES.map((c) => [c, w.requests[c] || 0] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  return parts.length ? parts.map(([c, n]) => `${c} ${fmtCount(n)}`).join(' · ') : 'none';
}

/** "GetObject 85, HeadObject 85", most first; '' when nothing was counted. */
export function fmtCounts(counts: Counts | undefined): string {
  return Object.entries(counts ?? {})
    .filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, n]) => `${name} ${fmtCount(n)}`)
    .join(', ');
}

/** "+281 unlogged: getobject 281": requests the store served and never
    logged, by its own operation names; '' when there were none. */
export function fmtUnlogged(n: number | undefined, byApi?: Counts): string {
  if (!n || n <= 0) return '';
  const ops = fmtCounts(byApi);
  return `+${fmtCount(n)} unlogged` + (ops ? `: ${ops}` : '');
}

/** "CPU 28.9 s · disk read 184 KB, written 514 MB": the container over a window. */
export function fmtResources(w: ResourceWindow): string {
  return (
    `CPU ${fmtSec(w.cpu_ms / 1000)} s · disk read ${fmtBytesRead(w.read_bytes)}, ` +
    `written ${fmtBytesRead(w.write_bytes)}`
  );
}

/** The same number with its unit, for tooltips and the query panel. */
export function fmtMeasureUnit(measure: Measure, v: number): string {
  switch (measure) {
    case 'time':
      return fmtSec(v) + ' s';
    case 'requests':
      return fmtCount(v) + (v === 1 ? ' request' : ' requests');
    case 'read':
      return fmtBytesRead(v) + ' read';
    case 'cost':
      return fmtUsd(v) + ' per 1,000 queries';
  }
}

/**
 * Cell background: green at parity, red at 8× and beyond, on a log2 ramp.
 * Returns `var(--card)` for a non-positive ratio so an empty cell blends in.
 */
export function ratioBg(ratio: number | null | undefined): string {
  if (!(typeof ratio === 'number' && ratio > 0)) return 'var(--card)';
  const t = Math.min(1, Math.log2(ratio) / Math.log2(8));
  return `hsl(${(120 * (1 - t)).toFixed(0)}, 62%, ${(78 - 16 * t).toFixed(0)}%)`;
}

/**
 * HTML entity escape.
 *
 * React escapes text and attributes on its own, so this is *not* needed for
 * ordinary JSX. It is here because the original built every string by
 * concatenation and a widget that still renders one through
 * `dangerouslySetInnerHTML` (a query plan, an SVG payload) needs the identical
 * escaping — the four replacements, in this order, and no others.
 */
export function esc(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
