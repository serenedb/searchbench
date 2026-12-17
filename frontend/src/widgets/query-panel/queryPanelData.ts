/* The query panel's view-model — ui/index.html:770-796, `queryPanelData(ds)`.
 *
 * One selected cell (engine × query) turned into the six strings the panel and
 * the explain overlay print, and the breakdown of the query by window for each
 * engine on screen. It is the only place in the port that reads `queries` /
 * `explains` / `explain_analyzes` off a row, and it is a plain function rather
 * than a hook because the original recomputed it on every `render()` and it
 * costs one `find` over nine rows.
 *
 * It lives in the widget slice, not in shared/lib, because it needs
 * entities/results (`rowsIn`, the query tags) — shared may not import upward.
 * Both consumers, the panel and the modal, are in this slice, and the page
 * computes it once and passes it to both exactly as `render()` did (:863, :870).
 *
 * Changes from the original, all mechanical:
 *   - `state.metric` / `state.sel` arrive as `opts` instead of off the
 *     module-global, and the engines on screen arrive as `engines` instead of
 *     being filtered here again;
 *   - `r._byId` is `r.byId` (entities/results builds it under the public name).
 *
 * Nothing else moved. In particular the `plan === ea` test that picks the
 * label is copied as-is: it reads "EXPLAIN ANALYZE" when both plans are null,
 * which is unreachable because the modal is gated on `hasPlan`.
 */

import { rowsIn, tagsForQuery, type EngineRow } from '../../entities/results';
import { priceSheet } from '../../shared/config/prices';
import {
  MEASURE_TEXT,
  fmtBytes,
  fmtBytesRead,
  fmtCount,
  fmtMeasureUnit,
  fmtRatio,
  fmtSec,
} from '../../shared/lib/format';
import {
  NA,
  capOf,
  diskRead,
  fastestForQuery,
  isTimeout,
  measureUnit,
  measureValue,
  metricValue,
  ratioOf,
  tryIndex,
} from '../../shared/lib/metrics';
import { isLocal } from '../../shared/lib/rows';
import type { ResourceWindow, StoreWindow } from '../../shared/lib/windows';
import type { BenchState } from '../../shared/model';
import type { ExtraRow, OpColumn, OpTableData } from './OperationTable';

/** The engine container's rows of a table: CPU and disk per column. */
export function containerRows(ws: readonly (ResourceWindow | null)[]): ExtraRow[] {
  return [
    { label: 'cpu ms', cells: ws.map((w) => (w ? fmtCount(Math.round(w.cpu_ms)) : null)) },
    { label: 'disk read', cells: ws.map((w) => (w ? fmtBytesRead(w.read_bytes) : null)) },
    { label: 'disk write', cells: ws.map((w) => (w ? fmtBytesRead(w.write_bytes) : null)) },
  ];
}

export interface QueryPanelData {
  /** "SereneDB — Q17 · join · term · hi" */
  title: string;
  /** The run line: metric, value, ratio-or-timeout, the measure when it is not
      time, the three runs, the cold one. */
  meta: string;
  /** The executed statement, or the stand-in for a query the engine cannot express. */
  sql: string;
  /** Whether the ▚ Explain button is drawn and the modal can open. */
  hasPlan: boolean;
  plan: string | null;
  /** "EXPLAIN ANALYZE · actual timings" when the row carried actual timings. */
  planLabel: string;
  /** Every engine on screen, window by window; empty when no row recorded windows. */
  breakdown: OpTableData[];
}

/** Everything `queryPanelData` reads off the state. `BenchState` satisfies it. */
export type QueryPanelOpts = Pick<BenchState, 'sel' | 'storage' | 'metric' | 'measure' | 'prices'>;

/**
 * The selected query for one engine, window by window as columns: the restart
 * before the cold try, each try, the rest of the query's span. The try the
 * run's cells count is marked; the restart never is — it is the Engine start
 * row's. Null when the engine recorded no windows for the query.
 */
function engineTable(
  r: EngineRow,
  id: string,
  opts: QueryPanelOpts,
  selected: boolean,
): OpTableData | null {
  const qi = r.byId ? r.byId[id] : undefined;
  if (qi == null) return null;
  const store = r.s3?.[qi];
  const res = r.resources?.[qi];
  if (!store && !res) return null;
  const local = isLocal(r);
  const times = Array.isArray(r.result[qi]) ? r.result[qi] : [];
  const k = tryIndex(r, id, opts.metric);
  const tries = Math.max(times.length, store?.tries.length ?? 0, res?.tries.length ?? 0);
  const storeOf = (w: StoreWindow | undefined) => (local ? NA : (w ?? null));
  const seconds = (t: number | null | undefined) => (typeof t === 'number' ? fmtSec(t) : null);
  const columns: OpColumn[] = [{ label: 'start', window: storeOf(store?.start), marked: false }];
  const secs = [seconds(r.start_time?.[qi])];
  const container = [res?.start ?? null];
  for (let i = 0; i < tries; i++) {
    columns.push({
      label: i === 0 ? 'try 1 · cold' : `try ${i + 1}`,
      window: storeOf(store?.tries[i]),
      marked: k === i,
    });
    secs.push(seconds(times[i]));
    container.push(res?.tries[i] ?? null);
  }
  columns.push({ label: 'after', window: storeOf(store?.after), marked: false });
  secs.push(null);
  container.push(res?.after ?? null);
  const memPeak = res?.mem_peak ?? null;
  return {
    title: `${r.system} · memory peak ${memPeak === null ? '—' : fmtBytes(memPeak)}`,
    selected,
    note: local ? 'local storage: no object-store requests' : 'store requests not recorded',
    columns,
    before: [{ label: 's', cells: secs }],
    after: res ? containerRows(container) : [],
  };
}

/** The measure's half of the run line, when the measure is not time. */
function measureMeta(r: EngineRow, id: string, engines: EngineRow[], opts: QueryPanelOpts): string {
  const text = MEASURE_TEXT[opts.measure];
  const v = measureValue(r, id, opts);
  if (v === NA) return ` · ${text.label} n/a: local storage`;
  if (v === null) return ` · ${text.label} not recorded`;
  const unit = measureUnit(opts.measure, priceSheet(opts.prices));
  const rt = ratioOf(v, fastestForQuery(engines, id, opts), unit);
  const disk = opts.measure === 'read' && !isLocal(r) ? diskRead(r, id, opts.metric) : null;
  return (
    ` · ${fmtMeasureUnit(opts.measure, v)}` +
    (rt != null ? ` (${fmtRatio(rt)} vs ${text.best})` : '') +
    (disk !== null ? `, its own disk read ${fmtBytesRead(disk)}` : '')
  );
}

/**
 * @param engines the engines on screen, in column order — `orderedVisible(...)`:
 *                the ratios are against them and the breakdown lists them
 */
export function queryPanelData(
  ds: string | null,
  engines: EngineRow[],
  opts: QueryPanelOpts,
): QueryPanelData | null {
  const sel = opts.sel;
  if (!sel) return null;
  // Looked up in the storage view, hidden engines included: an engine hidden
  // after its cell was clicked keeps its panel, one outside the view has none
  // until a view with it comes back.
  const r = rowsIn(ds, opts.storage).find((x) => x.system === sel.sys);
  // The selection survives a dataset switch only in theory — `dataset` clears
  // it — but an `?s=` link can name an engine that did not run this dataset.
  if (!r) return null;
  const id = sel.id;
  const qi = r.byId ? r.byId[id] : undefined;
  const arr = qi != null && Array.isArray(r.result[qi]) ? r.result[qi] : [];
  const v = metricValue(r, id, opts.metric);
  // "Fastest" is over the engines currently on screen, so hiding an engine
  // rewrites the ratio here the same way it rewrites the cells.
  const best = fastestForQuery(engines, id, { ...opts, measure: 'time' });
  const rt = ratioOf(v, best);
  const tg = tagsForQuery(id);
  const title = `${r.system} — ${id}${
    tg ? ' · ' + [tg.task, tg.filter, tg.freq].filter(Boolean).join(' · ') : ''
  }`;
  const cold = typeof arr[0] === 'number' ? fmtSec(arr[0]) + ' s' : '—';
  const runs = arr
    .map((x, i) =>
      typeof x !== 'number'
        ? 'null'
        : (isTimeout(x, capOf(r, i === 0 ? 'cold' : 'hot')) ? '💀' : '') + fmtSec(x),
    )
    .join(', ');
  const cap = capOf(r, opts.metric);
  const meta =
    `${opts.metric} ${v == null ? '—' : (isTimeout(v, cap) ? '💀 ' : '') + fmtSec(v) + ' s'}` +
    (isTimeout(v, cap)
      ? ` (timed out — killed at the ${cap}s cap)`
      : rt != null
        ? ` (${fmtRatio(rt)} vs fastest)`
        : '') +
    (opts.measure === 'time' ? '' : measureMeta(r, id, engines, opts)) +
    ` · runs [${runs}] · cold ${cold}`;
  const q = (qi != null && r.queries && r.queries[qi]) || null;
  let sql: string;
  if (!q) sql = '(query text unavailable — re-run ./frontend/build_results)';
  else if (q.startsWith('UNSUPPORTED:')) sql = 'Not supported by this engine.\n\n' + q;
  else sql = q;
  const ea = Array.isArray(r.explain_analyzes) && qi != null ? r.explain_analyzes[qi] : null;
  const ex = Array.isArray(r.explains) && qi != null ? r.explains[qi] : null;
  // An actual-timings plan wins over a static one; whitespace is not a plan.
  const plan = ea && String(ea).trim() ? ea : ex && String(ex).trim() ? ex : null;
  const shown = engines.some((e) => e.system === r.system) ? engines : [r, ...engines];
  const breakdown = shown.flatMap((e) => engineTable(e, id, opts, e.system === r.system) ?? []);
  return {
    title,
    meta,
    sql,
    hasPlan: !!plan,
    plan,
    planLabel: plan === ea ? 'EXPLAIN ANALYZE · actual timings' : 'EXPLAIN',
    breakdown,
  };
}
