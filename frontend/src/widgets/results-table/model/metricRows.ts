/* The rows of the results grid, in the order they are drawn.
   ui/index.html:565-595 (`metricRows`).

   Summary rows and then one row per visible query. The per-query block is
   re-sorted when an engine column is the sort key, and the row that ends up
   first carries the section caption — which is why the caption is a field on a
   row rather than a separate list: the original wrote it onto `q[0]` after
   sorting (ui/index.html:585-589) and the divider is drawn from there.

   The original tagged rows with two booleans, `query` and `geomean`, and left
   `get`/`fmt` undefined on the ones that did not need them. Here that is a
   discriminated union, so `row.get` cannot be called on the geomean row and
   `row.id` cannot be read off a summary row. The mapping is exact:

       row.query    ↔ row.kind === 'query'
       row.geomean  ↔ row.kind === 'geomean'
       row.get/fmt  ↔ row.kind === 'summary'

   The original's two summary rows, load time and on-disk size (now "Local
   disk"), are always drawn, as they were for results files that carry nothing
   else. The rows object storage added — settle, bucket, the load's disk writes,
   the requests and bytes of the load and the settle, what storage and loading
   cost, the first month's total — are drawn when an engine on screen has the
   number, so a view of local engines does not carry rows of "n/a". Engine start is drawn when an engine on screen
   recorded a restart under any measure, so switching the measure does not
   move the rows under the reader. */

import { qnumOf, rowFor, tagsForQuery, type EngineRow, type QueryTag } from '../../../entities/results';
import { priceSheet, type PriceSheet } from '../../../shared/config/prices';
import {
  MEASURE_TEXT,
  fmtBytes,
  fmtBytesRead,
  fmtCount,
  fmtCounts,
  fmtMeasure,
  fmtRequestClasses,
  fmtResources,
  fmtSec,
  fmtUsd,
} from '../../../shared/lib/format';
import {
  NA,
  fastestForQuery,
  measureUnit,
  measureValue,
  ratioOf,
  type Measured,
} from '../../../shared/lib/metrics';
import { isLocal } from '../../../shared/lib/rows';
import {
  SUMMARY,
  engineStart,
  engineStartDiskRead,
  engineStarts,
  firstMonthParts,
  loadCost,
  type SummaryKey,
} from '../../../shared/lib/summary';
import {
  classACount,
  classBCount,
  type ResourceWindow,
  type StoreWindow,
} from '../../../shared/lib/windows';
import type { BenchState, BuildPart, Measure } from '../../../shared/model';

/** What a row needs to draw its divider, if it is the first of a block. */
interface RowBase {
  /** Sort key, and React key: a `SUMMARY` key | 'geomean' | `q:${id}`. */
  key: string;
  /** Text of the row label button. */
  label: string;
  /** Caption of the section divider drawn *above* this row, or null. */
  section: string | null;
}

/** One number per engine, printed with its own formatter. */
export interface SummaryRow extends RowBase {
  kind: 'summary';
  get: (r: EngineRow) => Measured;
  fmt: (v: number, r: EngineRow) => string;
  /** A value under it counts as it in the cell's ratio. */
  unit: number;
  /** What the cell's tooltip adds to its ratio, or null. */
  tip: (r: EngineRow) => string | null;
  /** The part of the run whose requests a click on the cell shows, if any. */
  part?: BuildPart;
}

/** Geomean of the per-query ratios; its value comes from `geomeanMap`. */
export interface GeomeanRow extends RowBase {
  kind: 'geomean';
}

/** One benchmark query. */
export interface QueryRow extends RowBase {
  kind: 'query';
  /** Query id — 'Q42'. */
  id: string;
  /** task · filter · freq, printed next to the label. */
  tag: QueryTag | null;
}

export type MetricRow = SummaryRow | GeomeanRow | QueryRow;

/** What `metricRows` reads off the state object. `BenchState` satisfies it. */
export type MetricRowOpts = Pick<
  BenchState,
  'valueMode' | 'metric' | 'measure' | 'prices' | 'sortByEngine' | 'sortByEngineDir'
>;

/** The original's two summary rows, drawn whatever the data. */
const ALWAYS: ReadonlySet<string> = new Set(['load', 'size']);

const MEASURES: readonly Measure[] = ['time', 'requests', 'read', 'cost'];

/** The rows whose cells open the requests of their part of the run. */
const PART_OF: Partial<Record<SummaryKey, BuildPart>> = {
  load: 'load',
  'load-requests': 'load',
  'load-bytes': 'load',
  'load-cost': 'load',
  settle: 'settle',
  'settle-requests': 'settle',
  'settle-bytes': 'settle',
  start: 'start',
};

function resourcesTip(
  w: ResourceWindow | null | undefined,
  memPeak?: number | null,
): string | null {
  const parts = [w ? fmtResources(w) : null, memPeak ? `memory peak ${fmtBytes(memPeak)}` : null];
  return parts.filter(Boolean).join(' · ') || null;
}

function requestsTip(w: StoreWindow | null | undefined): string | null {
  if (!w) return null;
  const apis = fmtCounts(w.by_api);
  return fmtRequestClasses(w) + (apis ? ` (${apis})` : '');
}

function bytesTip(w: StoreWindow | null | undefined): string | null {
  return w ? `${fmtBytesRead(w.bytes_in)} written, ${fmtBytesRead(w.bytes_out)} read` : null;
}

function storageCostTip(r: EngineRow, sheet: PriceSheet): string {
  const disk = `local disk at ${sheet.local_disk.name} $${sheet.local_disk.usd}/GB-month`;
  const bucket = isLocal(r) ? '' : ` + bucket $${sheet.storage.usd}/GB-month`;
  return `${disk}${bucket}, ${sheet.label}, as of ${sheet.local_disk.as_of}`;
}

function engineStartTip(r: EngineRow, sheet: PriceSheet, measure: Measure): string | null {
  const starts = engineStarts(r, sheet, measure);
  if (starts === NA || !starts.length) return null;
  const per = measure === 'cost' ? `per 1,000 restarts, ${sheet.label}` : 'per restart';
  const disk = measure === 'read' && !isLocal(r) ? engineStartDiskRead(r) : null;
  return (
    `${per}: stop, cache drop and engine start before a cold try · mean of ${starts.length}` +
    (disk !== null ? ` · its own disk read ${fmtBytesRead(disk)}` : '')
  );
}

function loadCostTip(r: EngineRow, sheet: PriceSheet): string | null {
  const ws = [r.s3_load, r.s3_settle].filter((w): w is StoreWindow => !!w);
  if (!ws.length) return null;
  const a = ws.reduce((n, w) => n + classACount(w), 0);
  const b = ws.reduce((n, w) => n + classBCount(w), 0);
  return (
    `${fmtCount(a)} class A × $${sheet.class_a.usd} + ${fmtCount(b)} class B × ` +
    `$${sheet.class_b.usd} per 1,000 = ${fmtUsd(loadCost(r, sheet))}, ${sheet.label}`
  );
}

function loadWritesTip(r: EngineRow): string | null {
  const parts = [
    ['load', r.resources_load],
    ['settle', r.resources_settle],
  ] as const;
  const known = parts.filter(([, w]) => !!w).map(([name, w]) => `${name} ${fmtBytesRead(w!.write_bytes)}`);
  return known.length ? `written to its own disk: ${known.join(', ')}` : null;
}

function firstMonthTip(r: EngineRow, sheet: PriceSheet): string {
  const p = firstMonthParts(r, sheet);
  const usd = (v: number | null) => (v === null ? 'not recorded' : fmtUsd(v));
  if (isLocal(r)) return `a month of its local disk ${usd(p.storage)}, no requests · ${sheet.label}`;
  return (
    `a month of storage ${usd(p.storage)} + the load's and settle's requests ${usd(p.load)} + ` +
    `one engine start ${usd(p.start)} + 1,000 cold queries ${usd(p.queries)} · ${sheet.label}`
  );
}

function summaryRows(engines: EngineRow[], sheet: PriceSheet, measure: Measure): SummaryRow[] {
  const row = (
    key: SummaryKey,
    label: string,
    fmt: SummaryRow['fmt'],
    tip: SummaryRow['tip'] = () => null,
  ): SummaryRow => ({
    kind: 'summary',
    key,
    label,
    section: null,
    get: (r) => SUMMARY[key].get(r, sheet, measure),
    fmt,
    unit: SUMMARY[key].unit(sheet, measure),
    tip,
    part: PART_OF[key],
  });
  const started = engines.some((e) =>
    MEASURES.some((m) => typeof engineStart(e, sheet, m) === 'number'),
  );
  const rows = [
    row('load', 'Load time', fmtSec, (r) => resourcesTip(r.resources_load, r.load_mem_peak)),
    row('settle', 'Settle time', fmtSec, (r) => resourcesTip(r.resources_settle)),
    row(
      'size',
      'Local disk',
      (v, r) => fmtBytes(v) + (r.size_rule === 'adapter' ? '*' : ''),
      (r) =>
        r.size_rule === 'adapter'
          ? "* the adapter's own measure, not the whole data folder"
          : null,
    ),
    row(
      'bucket',
      'Bucket',
      (v, r) =>
        fmtBytesRead(v) +
        (typeof r.object_count === 'number' ? ` · ${fmtCount(r.object_count)} obj` : ''),
      (r) => (r.s3_provider ? `store: ${r.s3_provider}` : null),
    ),
    row('load-writes', 'Load disk writes', fmtBytesRead, loadWritesTip),
    row('load-requests', 'Load requests', fmtCount, (r) => requestsTip(r.s3_load)),
    row('load-bytes', 'Load bytes', fmtBytesRead, (r) => bytesTip(r.s3_load)),
    row('settle-requests', 'Settle requests', fmtCount, (r) => requestsTip(r.s3_settle)),
    row('settle-bytes', 'Settle bytes', fmtBytesRead, (r) => bytesTip(r.s3_settle)),
    row('storage-cost', 'Storage $/month', fmtUsd, (r) => storageCostTip(r, sheet)),
    row('load-cost', 'Load + settle cost', fmtUsd, (r) => loadCostTip(r, sheet)),
    row('total-cost', 'Total, first month', fmtUsd, (r) => firstMonthTip(r, sheet)),
    row(
      'start',
      measure === 'cost' ? 'Engine start $/1k' : 'Engine start',
      (v) => fmtMeasure(measure, v, 'sec'),
      (r) => engineStartTip(r, sheet, measure),
    ),
  ].filter((s) =>
    s.key === 'start'
      ? started
      : ALWAYS.has(s.key) || engines.some((e) => typeof s.get(e) === 'number'),
  );
  rows[0].section = 'summary';
  return rows;
}

/**
 * @param ds      the resolved dataset — the original called `curDataset()` here
 *                (`state.dataset || curDataset()`, ui/index.html:572, which is
 *                the same value)
 * @param engines the visible engines, in column order — the denominator of the
 *                relative sort, so hiding an engine re-sorts the query rows
 * @param ids     the visible query ids, `visibleQIDS(state.activeQTasks)`
 */
export function metricRows(
  ds: string | null,
  engines: EngineRow[],
  ids: readonly string[],
  state: MetricRowOpts,
): MetricRow[] {
  const relative = state.valueMode === 'relative';
  const sheet = priceSheet(state.prices);
  const text = MEASURE_TEXT[state.measure];
  const q: QueryRow[] = ids.map((id) => ({
    kind: 'query',
    key: 'q:' + id,
    id,
    label: id,
    tag: tagsForQuery(id),
    section: null,
  }));

  let sortedBy: string | null = null;
  if (state.sortByEngine) {
    // Deliberately every row of the dataset, not just the visible ones: an
    // engine can sort the table and then be hidden, and the order it produced
    // survives that.
    const eng = rowFor(ds, state.sortByEngine);
    if (eng) {
      sortedBy = state.sortByEngine;
      const unit = measureUnit(state.measure, sheet);
      const key = (id: string) => {
        const v = measureValue(eng, id, state);
        if (typeof v !== 'number') return Infinity;
        if (!relative) return v;
        const r = ratioOf(v, fastestForQuery(engines, id, state), unit);
        return typeof r === 'number' ? r : Infinity;
      };
      // Ties — and two queries neither engine ran are a tie at Infinity — fall
      // back to query order, so the block never shuffles arbitrarily.
      q.sort((a, b) => {
        const na = key(a.id);
        const nb = key(b.id);
        return na === nb ? qnumOf(a.id) - qnumOf(b.id) : (na - nb) * state.sortByEngineDir;
      });
    }
  }

  if (q.length) {
    q[0].section = sortedBy
      ? `per-query · sorted by ${sortedBy} ${relative ? 'relative coef' : text.label} (${
          state.sortByEngineDir === 1 ? text.order[0] : text.order[1]
        })`
      : `per-query · ${
          relative
            ? `relative to ${text.best} engine`
            : state.measure !== 'time'
              ? text.unit
              : state.valueMode === 'ms'
                ? 'absolute milliseconds'
                : 'absolute seconds'
        }`;
  }

  return [
    ...summaryRows(engines, sheet, state.measure),
    // The original also carried `fmt: fmtRatio` here; the cell branch for a
    // geomean row formats with fmtRatio directly and never reads it.
    { kind: 'geomean', key: 'geomean', label: 'Geomean', section: null },
    ...q,
  ];
}
