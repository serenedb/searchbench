/* The horizontal bar lists of the charts view: the cold and hot rankings over
   the query chart, load time, local disk and bucket under it.
   ui/index.html:719-732, the `hBars` closure of `renderCharts`.

   One list per scale, best first, so the ranking is the order and not
   something the reader has to compute; each bar's text carries its ratio to the
   best. It shares the query chart's log/linear switch but not its axis: each
   list is scaled to its own range, because seconds and bytes have nothing to
   say to each other.

   Rendered without the wrapping column so the caller keeps the original's
   `display:flex;flex-direction:column;gap:5px` container (:748, :753). */

import type { ReactNode } from 'react';
import { engineColor, type EngineRow } from '../../entities/results';
import { fmtRatio } from '../../shared/lib/format';
import { niceLin, niceLog } from '../../shared/lib/scale';

/** One bar: no bar at all when `v` is not a positive number. */
export interface BarItem {
  name: string;
  v: number | null;
  text: string;
  title?: string;
  /** Dimmed after the text: the engine's version and run date. */
  note?: string;
  /** Where the engine's name links to: its results file. */
  href?: string;
}

/** The engine the pointer is on, shared by every chart of the view. */
export interface Hover {
  hover: string | null;
  onHover: (name: string | null) => void;
}

/** Bars in the order given, scaled to the list's own range. */
export function BarRows({
  items,
  log,
  hover = null,
  onHover,
}: { items: BarItem[]; log: boolean } & Partial<Hover>): ReactNode {
  const vs = items.map((it) => it.v).filter((v): v is number => typeof v === 'number' && v > 0);
  if (!vs.length) return <div style={{ fontSize: 11, color: 'var(--mut)' }}>No data.</div>;

  const mn = Math.min(...vs);
  const mx = Math.max(...vs);
  const sc = log ? niceLog(mn, mx) : niceLin(mx);
  // No clamp to the floor here, unlike the query chart: these values are always
  // inside the range they were scaled from.
  const pos = (v: number) =>
    log
      ? (Math.log10(v) - Math.log10(sc.lo)) / (Math.log10(sc.hi) - Math.log10(sc.lo))
      : v / sc.hi;

  return (
    <>
      {items.map((it) => (
        <div
          key={it.name}
          title={it.title}
          data-sys={it.name}
          onMouseEnter={onHover ? () => onHover(it.name) : undefined}
          onMouseLeave={onHover ? () => onHover(null) : undefined}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            opacity: hover !== null && hover !== it.name ? 0.35 : 1,
          }}
        >
          {it.href ? (
            <a className="barlab" href={it.href} target="_blank" rel="noopener">
              {it.name}
            </a>
          ) : (
            <span className="barlab">{it.name}</span>
          )}
          <div style={{ flex: 1, position: 'relative', height: 13, background: 'var(--inset)' }}>
            {typeof it.v === 'number' && it.v > 0 && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  // 0.6% keeps the smallest bar visible rather than a hairline.
                  width: Math.max(0.6, pos(it.v) * 100).toFixed(2) + '%',
                  background: engineColor(it.name),
                }}
              />
            )}
          </div>
          <span className="bartxt">{it.text}</span>
          {it.note !== undefined && (
            <span className="barnote" title={it.note}>
              {it.note}
            </span>
          )}
        </div>
      ))}
    </>
  );
}

export interface HBarsProps {
  /** Visible engines — the same list the query chart draws. */
  engines: EngineRow[];
  /** The scalar to rank by. Non-numbers and non-positives drop out. */
  valueOf: (row: EngineRow) => number | null | undefined;
  /** How the number reads at the end of the bar, before its ratio to the best. */
  fmt: (v: number) => string;
  /** `state.scale === 'log'`. */
  log: boolean;
}

/** A scalar per engine, smallest first. */
export function HBars({ engines, valueOf, fmt, log, ...hover }: HBarsProps & Partial<Hover>): ReactNode {
  const items = engines
    .map((r) => ({ name: r.system, v: valueOf(r) }))
    .filter((x): x is { name: string; v: number } => typeof x.v === 'number' && x.v > 0)
    .sort((a, b) => a.v - b.v);
  const best = items.length ? items[0].v : 1;
  return (
    <BarRows
      log={log}
      {...hover}
      items={items.map((it) => ({ ...it, text: `${fmt(it.v)} · ${fmtRatio(it.v / best)}` }))}
    />
  );
}
