/* Which engines are shown and in what order. ui/index.html:402-433.

   `orderedVisible` is the one every panel wants: it applies the hidden set, the
   engine-tag filter and then either the manual column order or the current sort
   row. `universeOrder` is the same order over *all* engines including hidden
   ones — the participants list and the drag-reorder handler need that, because
   hiding an engine must not renumber the rest.

   In the All storage view the sorted engines are then grouped: each engine's
   storages side by side, so what object storage costs it reads across one
   group of columns. A hand-dragged order is the reader's own and is left as is. */

import { REPO } from '../config';
import { priceSheet } from '../config/prices';
import { DEFAULT_SORT_ROW, type BenchState } from '../model/state';
import { fmtRatio } from './format';
import {
  MISSING_FLOOR_S,
  MISSING_PENALTY,
  coverageMap,
  geomeanMap,
  measureApplies,
  measureValue,
  rankScoreMap,
  type MeasureOpts,
} from './metrics';
import { engineOf, isLocal, passesTagFilter, storageRank, type BenchRow } from './rows';
import { SUMMARY, isSummaryKey } from './summary';

/** What `sortKeyMap` reads. `BenchState` satisfies it. */
export type SortKeyOpts = Pick<BenchState, 'sortRow' | 'metric' | 'measure' | 'prices'>;
/** What `metricSorted` reads. */
export type SortOpts = Pick<BenchState, 'sortRow' | 'sortDir' | 'metric' | 'measure' | 'prices'>;
/** What `orderedVisible` / `universeOrder` read. */
export type OrderOpts = Pick<
  BenchState,
  | 'sortRow'
  | 'sortDir'
  | 'metric'
  | 'measure'
  | 'prices'
  | 'storage'
  | 'hidden'
  | 'activeTags'
  | 'manualOrder'
>;

/**
 * system → the number the current sort row ranks it by. Missing values sort
 * last (`Infinity`) — a load record never written included, which reads 0 —
 * and so do values that cannot exist for an engine's storage; an unknown row
 * key ranks everything equal, which leaves the name tiebreak in `metricSorted`
 * as the only ordering.
 *
 * `DEFAULT_SORT_ROW` is among the keys that rank everything equal here, and
 * deliberately: it is three keys, not one number, so `metricSorted` intercepts
 * it before this is called. Nothing else reads it, which is why there is no
 * fourth branch below.
 */
export function sortKeyMap(
  list: BenchRow[],
  ids: readonly string[],
  opts: SortKeyOpts,
): Map<string, number> {
  const k = opts.sortRow;
  const m = new Map<string, number>();
  if (k === 'geomean') {
    const g = geomeanMap(list, ids, opts);
    for (const r of list) {
      const v = g.get(r.system);
      m.set(r.system, v == null ? Infinity : v);
    }
  } else if (isSummaryKey(k)) {
    const sheet = priceSheet(opts.prices);
    for (const r of list) {
      const v = SUMMARY[k].get(r, sheet, opts.measure);
      m.set(r.system, typeof v === 'number' ? v : Infinity);
    }
  } else if (k && k.startsWith('q:')) {
    const id = k.slice(2);
    for (const r of list) {
      const v = measureValue(r, id, opts);
      m.set(r.system, typeof v === 'number' ? v : Infinity);
    }
  } else {
    for (const r of list) m.set(r.system, 0);
  }
  return m;
}

/**
 * The default order: most of the workload supported first, then most of it
 * finished, then fastest — `DEFAULT_SORT_ROW` spelled out.
 *
 * The two counts are descending and the geomean ascending, because "better" is
 * up for one and down for the other; `sortDir` flips all three together, so a
 * descending default is the worst engine first by the same three questions.
 * The name tiebreak stays ascending, as it is in `metricSorted`.
 *
 * A geomean of `null` — an engine that finished nothing — sorts last among
 * engines it is tied with on both counts, the same `Infinity` a missing value
 * gets in `sortKeyMap`.
 */
export function coverageSorted<R extends BenchRow>(
  list: R[],
  ids: readonly string[],
  opts: SortOpts,
): R[] {
  const cov = coverageMap(list, ids, opts);
  const geo = geomeanMap(list, ids, opts);
  const dir = opts.sortDir;
  const zero = { supported: 0, completed: 0 };
  return [...list].sort((a, b) => {
    const ca = cov.get(a.system) ?? zero;
    const cb = cov.get(b.system) ?? zero;
    if (ca.supported !== cb.supported) return (cb.supported - ca.supported) * dir;
    if (ca.completed !== cb.completed) return (cb.completed - ca.completed) * dir;
    const ga = geo.get(a.system) ?? Infinity;
    const gb = geo.get(b.system) ?? Infinity;
    if (ga !== gb) return ga < gb ? -dir : dir;
    return a.system.localeCompare(b.system);
  });
}

/** One engine of a ranking: its number, the text beside the bar, the version
    and run date after it, and the results file its name links to. */
export interface RankItem {
  name: string;
  v: number | null;
  text: string;
  title: string;
  note: string;
  href?: string;
}

function noteOf(r: BenchRow): string {
  return [r.version, r.date].filter(Boolean).join(' · ');
}

function hrefOf(r: BenchRow): string | undefined {
  return r._source ? `${REPO}/blob/main/${r._source}` : undefined;
}

function byValue(a: RankItem, b: RankItem): number {
  if (a.v !== b.v) return a.v === null ? 1 : b.v === null ? -1 : a.v - b.v;
  return a.name.localeCompare(b.name);
}

/** A run's ranking by `rankScoreMap`, best first, over the engines with a
    number under the measure: one that recorded none has nothing to rank by. */
export function runRanking(list: BenchRow[], ids: readonly string[], opts: MeasureOpts): RankItem[] {
  const rows = list.filter(
    (r) => measureApplies(r, opts.measure) && ids.some((id) => typeof measureValue(r, id, opts) === 'number'),
  );
  const cov = coverageMap(rows, ids, opts);
  const score = rankScoreMap(rows, ids, opts);
  const missing =
    opts.measure === 'time'
      ? `${MISSING_PENALTY}× the larger of ${MISSING_FLOOR_S} s and its slowest answer`
      : `${MISSING_PENALTY}× the largest answer any engine gave these queries`;
  return rows
    .map((r) => {
      const c = cov.get(r.system) ?? { supported: 0, completed: 0 };
      const v = score.get(r.system) ?? null;
      const missed = c.supported - c.completed;
      const unsupported = ids.length - c.supported;
      return {
        name: r.system,
        v,
        text: `${fmtRatio(v)} · ${c.completed}/${ids.length}`,
        title:
          `${r.system} · ${opts.metric} run: ${fmtRatio(v)}, the geomean of its per-query ratios to the best ` +
          `answer, a query it did not answer counted at ${missing} (ClickBench's rule) · ` +
          `answered ${c.completed} of ${ids.length}` +
          (missed ? `, ${missed} run but not answered` : '') +
          (unsupported ? `, ${unsupported} not supported` : ''),
        note: noteOf(r),
        href: hrefOf(r),
      };
    })
    .sort(byValue);
}

/** ClickBench's Combined weights. */
export const COMBINED_SHARES = { hot: 0.6, cold: 0.2, load: 0.1, size: 0.1 } as const;

/** What an engine keeps: its local disk, and for an s3 engine the bucket too. */
export function totalSize(r: BenchRow): number | null {
  const local = typeof r.data_size === 'number' && r.data_size > 0 ? r.data_size : 0;
  const bucket = !isLocal(r) && typeof r.object_size === 'number' ? r.object_size : 0;
  return local + bucket > 0 ? local + bucket : null;
}

/** ClickBench's Combined: the weighted geomean of the hot and cold time scores and
    the load time and size ratios, the weights of the parts an engine lacks spread
    over the rest. */
export function combinedRanking(list: BenchRow[], ids: readonly string[], prices: string | null): RankItem[] {
  const hot = rankScoreMap(list, ids, { metric: 'hot', measure: 'time', prices });
  const cold = rankScoreMap(list, ids, { metric: 'cold', measure: 'time', prices });
  const load = (r: BenchRow) => (typeof r.load_time === 'number' && r.load_time > 0 ? r.load_time : null);
  const lows = (f: (r: BenchRow) => number | null) =>
    Math.min(...list.map(f).filter((x): x is number => x !== null));
  const minLoad = lows(load);
  const minSize = lows(totalSize);
  return list
    .map((r) => {
      const ld = load(r);
      const sz = totalSize(r);
      const parts: [number, number | null | undefined][] = [
        [COMBINED_SHARES.hot, hot.get(r.system)],
        [COMBINED_SHARES.cold, cold.get(r.system)],
        [COMBINED_SHARES.load, ld === null ? null : ld / minLoad],
        [COMBINED_SHARES.size, sz === null ? null : sz / minSize],
      ];
      const have = parts.filter((p): p is [number, number] => typeof p[1] === 'number' && p[1] > 0);
      const weight = have.reduce((n, [w]) => n + w, 0);
      const v =
        hot.get(r.system) && weight > 0
          ? Math.exp(have.reduce((n, [w, x]) => n + w * Math.log(x), 0) / weight)
          : null;
      const lacks = [ld === null ? 'load time' : '', sz === null ? 'size' : ''].filter(Boolean);
      return {
        name: r.system,
        v,
        text: fmtRatio(v),
        title:
          `${r.system} · combined: ${fmtRatio(v)}, 60% hot, 20% cold, 10% load time and 10% size ` +
          `(ClickBench's weights), each as its ratio to the best` +
          (lacks.length ? `; no ${lacks.join(' or ')}, so the other parts weigh more` : ''),
        note: noteOf(r),
        href: hrefOf(r),
      };
    })
    .sort(byValue);
}

/** `list` sorted by the current row, name-tiebroken. Does not mutate `list`. */
export function metricSorted<R extends BenchRow>(
  list: R[],
  ids: readonly string[],
  opts: SortOpts,
): R[] {
  if (opts.sortRow === DEFAULT_SORT_ROW) return coverageSorted(list, ids, opts);
  const km = sortKeyMap(list, ids, opts);
  return [...list].sort((a, b) => {
    const va = km.get(a.system)!;
    const vb = km.get(b.system)!;
    return va < vb ? -opts.sortDir : va > vb ? opts.sortDir : a.system.localeCompare(b.system);
  });
}

/**
 * Each engine's storages next to each other — local, then the box's MinIO,
 * then a real bucket — in the place its best-ranked storage holds in `sorted`.
 */
export function groupedByEngine<R extends BenchRow>(sorted: R[]): R[] {
  const groups = new Map<string, R[]>();
  for (const r of sorted) {
    const key = engineOf(r);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.values()].flatMap((g) => g.sort((a, b) => storageRank(a) - storageRank(b)));
}

/** `metricSorted`, grouped by engine in the All storage view. */
function viewSorted<R extends BenchRow>(list: R[], ids: readonly string[], opts: OrderOpts): R[] {
  const sorted = metricSorted(list, ids, opts);
  return opts.storage === 'all' ? groupedByEngine(sorted) : sorted;
}

/**
 * The engines the table and the charts draw, in column order.
 *
 * With no sort of the reader's own — a fresh view, or the one a dataset switch
 * returns to — that is `coverageSorted`: coverage, completion, speed. See
 * `DEFAULT_SORT_ROW`.
 *
 * @param rows every row the storage view shows for the current dataset —
 *             `rowsIn(ds, state.storage)`
 * @param ids  the visible query ids — `visibleQIDS(state.activeQTasks)`
 */
export function orderedVisible<R extends BenchRow>(
  rows: R[],
  ids: readonly string[],
  opts: OrderOpts,
): R[] {
  const vis = rows.filter(
    (r) => !opts.hidden.has(r.system) && passesTagFilter(r, opts.activeTags),
  );
  if (opts.manualOrder) {
    const order = opts.manualOrder;
    const idx = (s: string) => {
      const i = order.indexOf(s);
      return i < 0 ? 1e9 : i;
    };
    return [...vis].sort((a, b) => idx(a.system) - idx(b.system) || a.system.localeCompare(b.system));
  }
  return viewSorted(vis, ids, opts);
}

/**
 * The same order over every engine in the view, hidden ones included —
 * systems only. Engines absent from `manualOrder` keep a stable name-sorted
 * tail, so dragging one column never reshuffles the others.
 */
export function universeOrder(
  rows: BenchRow[],
  ids: readonly string[],
  opts: OrderOpts,
): string[] {
  const all = rows.map((r) => r.system);
  if (opts.manualOrder) {
    const present = opts.manualOrder.filter((s) => all.includes(s));
    return present.concat(all.filter((s) => !present.includes(s)).sort());
  }
  return viewSorted(rows, ids, opts).map((e) => e.system);
}
