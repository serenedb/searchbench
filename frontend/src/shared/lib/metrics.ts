/* Reading a number out of a row, and the ratios built on top of it.
   ui/index.html:178-180, 326-347, 380-401.

   Every function that used to read `state.metric` off the module-global takes it
   as an argument instead — that is the whole difference from the original.

   A cell is one try under the selected measure: its seconds, or the
   object-store requests, bytes read or request dollars of that same try. The
   try is picked by its time whatever the measure, so switching the measure
   changes what a cell counts, never which run it stands for. The engine
   restart before a cold try belongs to no query's cell: it is the Engine start
   summary row's (./summary.ts). */

import { priceSheet, type PriceSheet } from '../config/prices';
import type { BenchState, Measure, Metric } from '../model/state';
import { storageOf, type BenchRow } from './rows';
import { costPerThousand, requestCount, type ResourceWindow, type StoreWindow } from './windows';

/** A time under 1 ms counts as 1 ms in ratios. */
export const RESOLUTION = 0.001;

/** A disk reads whole pages: a read under one counts as one in ratios. */
export const PAGE = 4096;

/** lib/benchmark.sh's per-try wall-clock cap: what a results file that
    predates `query_timeout` / `cold_timeout` ran under. */
export const DEFAULT_TIMEOUT_CAP = 60;

/** The cap a run mode's try ran under; `cold` is the first try, which has its
    own. 0 means the run was uncapped. */
export function capOf(row: BenchRow, metric: Metric): number {
  const hot = row.query_timeout ?? DEFAULT_TIMEOUT_CAP;
  return metric === 'cold' ? (row.cold_timeout ?? hot) : hot;
}

/** A try that hit its cap is a kill, not a measurement. */
export function isTimeout(v: unknown, cap: number): boolean {
  return typeof v === 'number' && cap > 0 && v >= cap;
}

/** A cell that cannot exist: a local engine makes no object-store requests. */
export const NA = 'n/a';

/** A cell's number; null when it was not recorded; `NA` when it cannot exist. */
export type Measured = number | null | typeof NA;

/** What a cell reads off the state. `BenchState` satisfies it. */
export type MeasureOpts = Pick<BenchState, 'metric' | 'measure' | 'prices'>;

/**
 * The try a cell stands for: `cold` is the first, `hot` the fastest of the
 * rest (the first of equals). Null when that try has no time.
 */
export function tryIndex(row: BenchRow, id: string, metric: Metric): number | null {
  const qi = row.byId ? row.byId[id] : undefined;
  if (qi == null) return null;
  const arr = row.result[qi];
  if (!Array.isArray(arr)) return null;
  if (metric === 'cold') return typeof arr[0] === 'number' ? 0 : null;
  let best: number | null = null;
  for (let i = 1; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v === 'number' && (best === null || v < (arr[best] as number))) best = i;
  }
  return best;
}

/**
 * The engine's number for one query under one run mode: `cold` is the first
 * try, `hot` is the fastest of the rest. `null` when the engine did not run it.
 */
export function metricValue(row: BenchRow, id: string, metric: Metric): number | null {
  const k = tryIndex(row, id, metric);
  return k === null ? null : (row.result[row.byId[id]][k] as number);
}

/** Whether the try a cell stands for was killed at the cap it ran under. */
export function timedOut(row: BenchRow, id: string, metric: Metric): boolean {
  return isTimeout(metricValue(row, id, metric), capOf(row, metric));
}

/** The window of the try a cell stands for; null when it was not recorded —
    a try the cap cut short pads `result` and has no window. */
function tryWindow<W>(
  windows: { tries: (W | null)[] }[] | undefined,
  row: BenchRow,
  id: string,
  metric: Metric,
): W | null {
  const k = tryIndex(row, id, metric);
  const qi = row.byId ? row.byId[id] : undefined;
  return k === null || qi == null ? null : (windows?.[qi]?.tries?.[k] ?? null);
}

/** The store window behind a cell; null for a row without store accounting. */
export function cellStore(row: BenchRow, id: string, metric: Metric): StoreWindow | null {
  return tryWindow(row.s3, row, id, metric);
}

/** The container window behind a cell; null for a row without one. */
export function cellResources(row: BenchRow, id: string, metric: Metric): ResourceWindow | null {
  return tryWindow(row.resources, row, id, metric);
}

/**
 * The cell under `opts.measure`. Requests and cost are object-store numbers,
 * so a local row has none; read is what the engine read from its storage —
 * the store's bytes out for an s3 row, the container's disk reads for a local
 * one. Cost is dollars per 1,000 such queries.
 */
export function measureValue(row: BenchRow, id: string, opts: MeasureOpts): Measured {
  if (opts.measure === 'time') return metricValue(row, id, opts.metric);
  if (!measureApplies(row, opts.measure)) return NA;
  if (storageOf(row) === 'local') return diskRead(row, id, opts.metric);
  const w = cellStore(row, id, opts.metric);
  if (!w) return null;
  if (opts.measure === 'requests') return requestCount(w);
  if (opts.measure === 'read') return w.bytes_out;
  return costPerThousand(w, priceSheet(opts.prices));
}

/** Whether an engine can have the measure at all: requests and their cost are
    object-store numbers, and a local engine has none. */
export function measureApplies(row: BenchRow, measure: Measure): boolean {
  return measure === 'time' || measure === 'read' || storageOf(row) !== 'local';
}

/** The container's disk reads over the cell's try: an s3 engine's local
    cache reads, the number its Read cell does not show. */
export function diskRead(row: BenchRow, id: string, metric: Metric): number | null {
  const w = cellResources(row, id, metric);
  return w ? w.read_bytes : null;
}

/**
 * The least of a measure told apart from nothing: a value under it counts as
 * it in ratios, and ten of it smooth the geomean the way ClickBench's 10 ms
 * smooth a 1 ms timer. Cost's is one read request per query.
 */
export function measureUnit(measure: Measure, sheet: PriceSheet): number {
  switch (measure) {
    case 'time':
      return RESOLUTION;
    case 'requests':
      return 1;
    case 'read':
      return PAGE;
    case 'cost':
      return sheet.class_b.usd;
  }
}

/** Lowest number any engine in `list` posted for `id` under the measure, over
    the tries that answered: a killed try's requests and bytes stop short, so
    they would undercut every answer. With no answer, the lowest of the kills. */
export function fastestForQuery(list: BenchRow[], id: string, opts: MeasureOpts): number | null {
  let answered: number | null = null;
  let any: number | null = null;
  for (const r of list) {
    const v = measureValue(r, id, opts);
    if (typeof v !== 'number') continue;
    if (any === null || v < any) any = v;
    if (!timedOut(r, id, opts.metric) && (answered === null || v < answered)) answered = v;
  }
  return answered ?? any;
}

/** The lowest and the highest answer any engine in `list` gave `id` under the
    measure: tries killed at the cap left out. Nulls when none answered. */
function answerRange(list: BenchRow[], id: string, opts: MeasureOpts): [number | null, number | null] {
  let lo: number | null = null;
  let hi: number | null = null;
  for (const r of list) {
    const v = measureValue(r, id, opts);
    if (typeof v !== 'number' || timedOut(r, id, opts.metric)) continue;
    if (lo === null || v < lo) lo = v;
    if (hi === null || v > hi) hi = v;
  }
  return [lo, hi];
}

/** ClickBench's summary: a query without an answer counts at twice the larger
    of 300 s and the slowest number around it. */
export const MISSING_PENALTY = 2;
export const MISSING_FLOOR_S = 300;

/**
 * Per engine, the number ClickBench ranks by: over the visible queries some
 * engine answered, the geomean of the engine's ratio to the best answer, ten of
 * the measure's unit added to both sides (10 ms, as ClickBench). A query the
 * engine did not answer — unsupported, failed, timed out, not recorded —
 * counts at `MISSING_PENALTY` times the largest of 300 s (time only), the
 * engine's own largest number in the run, and the largest answer any engine
 * gave the query. Null where the measure does not apply to the engine.
 */
export function rankScoreMap(
  list: BenchRow[],
  ids: readonly string[],
  opts: MeasureOpts,
): Map<string, number | null> {
  const smooth = 10 * measureUnit(opts.measure, priceSheet(opts.prices));
  const ranges = ids.map((id) => answerRange(list, id, opts));
  const out = new Map<string, number | null>();
  for (const r of list) {
    if (!measureApplies(r, opts.measure)) {
      out.set(r.system, null);
      continue;
    }
    let own = opts.measure === 'time' ? MISSING_FLOOR_S : 0;
    for (const id of Object.keys(r.byId ?? {})) {
      const v = measureValue(r, id, opts);
      if (typeof v === 'number' && v > own) own = v;
    }
    let sum = 0;
    let k = 0;
    ids.forEach((id, i) => {
      const [best, worst] = ranges[i];
      if (best === null) return;
      const v = measureValue(r, id, opts);
      const x =
        typeof v === 'number' && !timedOut(r, id, opts.metric)
          ? v
          : MISSING_PENALTY * Math.max(own, worst ?? 0);
      sum += Math.log((smooth + x) / (smooth + best));
      k++;
    });
    out.set(r.system, k ? Math.exp(sum / k) : null);
  }
  return out;
}

/** A cell's ratio to the row's best, both floored to the measure's unit. */
export function ratioOf(t: number | null, best: number | null, unit = RESOLUTION): number | null {
  if (typeof t !== 'number' || typeof best !== 'number') return null;
  return Math.max(t, unit) / Math.max(best, unit);
}

/**
 * Geomean of the smoothed per-query ratios, per engine, over `ids` — one pass
 * with the fastest-per-query memoized.
 *
 * Timeouts are dropped rather than counted as the cap: at the cap the engine was
 * killed, so the number says "unsupported", and averaging it in would rank an
 * engine that answered nothing above one that answered slowly. The same holds
 * for a killed try's requests or bytes in every other measure.
 *
 * @param ids the visible query ids — the mean recomputes when categories filter
 */
export function geomeanMap(
  list: BenchRow[],
  ids: readonly string[],
  opts: MeasureOpts,
): Map<string, number | null> {
  const smooth = 10 * measureUnit(opts.measure, priceSheet(opts.prices));
  const fastest: Record<string, number | null> = {};
  for (const id of ids) fastest[id] = fastestForQuery(list, id, opts);
  const out = new Map<string, number | null>();
  for (const r of list) {
    let sum = 0;
    let k = 0;
    for (const id of ids) {
      const v = measureValue(r, id, opts);
      if (typeof v !== 'number' || timedOut(r, id, opts.metric)) continue;
      const best = fastest[id];
      if (best == null) continue;
      const ratio = (smooth + v) / (smooth + best);
      if (ratio > 0) {
        sum += Math.log(ratio);
        k++;
      }
    }
    out.set(r.system, k ? Math.exp(sum / k) : null);
  }
  return out;
}

/** How much of the workload an engine actually answered. `coverageMap`. */
export interface Coverage {
  /** Queries it has a number for. The rest it could not express at all. */
  supported: number;
  /** Of those, the ones that came back under the cap rather than being killed. */
  completed: number;
}

/**
 * Per engine: how many of `ids` it ran, and how many of those finished.
 *
 * The two counts the default column order ranks by, before the geomean breaks
 * the tie. They are deliberately counts over the *visible* ids, like the
 * geomean, so filtering the categories re-ranks on the filtered workload. A
 * query is supported when the engine has a time for it under a measure the
 * engine can have at all, so an engine with none of it — a local one under
 * requests — ranks after the rest, and switching the measure never turns a
 * timeout into an unsupported query: a killed hot try has a time but no window.
 *
 * `supported` and `completed` are nested, not disjoint: a timeout is a query
 * the engine expressed and did not answer, so it counts once in `supported`
 * and not in `completed`; so does an answer whose measure was not recorded.
 */
export function coverageMap(
  list: BenchRow[],
  ids: readonly string[],
  opts: MeasureOpts,
): Map<string, Coverage> {
  const out = new Map<string, Coverage>();
  for (const r of list) {
    let supported = 0;
    let completed = 0;
    if (!measureApplies(r, opts.measure)) {
      out.set(r.system, { supported, completed });
      continue;
    }
    for (const id of ids) {
      if (metricValue(r, id, opts.metric) === null) continue;
      supported++;
      if (!timedOut(r, id, opts.metric) && typeof measureValue(r, id, opts) === 'number') completed++;
    }
    out.set(r.system, { supported, completed });
  }
  return out;
}
