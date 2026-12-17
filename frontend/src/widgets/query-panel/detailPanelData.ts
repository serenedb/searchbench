/* The bottom panel's view-model for a summary cell: the requests of a part of
 * the run that is no query — the load, the settle after it, or the engine
 * restarts before the cold tries — by operation, for every engine on screen
 * that the store recorded it for, so engines compare side by side.
 *
 * The restarts are many windows, one per query: their column adds them up and
 * a second column divides them by their number, the requests of one restart.
 * The query run's own total stands above them, with the requests the store
 * served but never logged, which no window holds.
 */

import { rowsIn, type EngineRow } from '../../entities/results';
import { fmtBytes, fmtCount, fmtSec, fmtUnlogged } from '../../shared/lib/format';
import {
  meanWindow,
  partWindows,
  runRequests,
  sumWindows,
} from '../../shared/lib/operations';
import type { ResourceWindow } from '../../shared/lib/windows';
import type { BenchState, BuildPart } from '../../shared/model';
import type { ExtraRow, OpColumn, OpTableData } from './OperationTable';
import { containerRows } from './queryPanelData';

export interface DetailPanelData {
  /** "Load", "Settle", "Engine start". */
  title: string;
  /** What the table counts. */
  meta: string;
  table: OpTableData;
}

/** Everything `detailPanelData` reads off the state. `BenchState` satisfies it. */
export type DetailPanelOpts = Pick<BenchState, 'detail' | 'storage'>;

const TITLE: Record<BuildPart, string> = { load: 'Load', settle: 'Settle', start: 'Engine start' };

const META: Record<BuildPart, string> = {
  load: 'object-store requests by operation during the load',
  settle: 'object-store requests by operation while the engine settled after the load',
  start: 'object-store requests by operation of the restarts before the cold tries',
};

function runCell(e: EngineRow): string | null {
  const n = runRequests(e);
  if (n === null) return null;
  const unlogged = fmtUnlogged(e.s3_unlogged, e.s3_unlogged_by_api);
  return fmtCount(n) + (unlogged ? ` ${unlogged}` : '');
}

/** The container's counters of the windows added up and divided by `n`. */
function addResources(ws: readonly ResourceWindow[], n: number): ResourceWindow {
  const sum = (f: (w: ResourceWindow) => number) => ws.reduce((a, w) => a + f(w), 0) / n;
  return {
    cpu_ms: sum((w) => w.cpu_ms),
    read_bytes: sum((w) => w.read_bytes),
    write_bytes: sum((w) => w.write_bytes),
    read_ios: sum((w) => w.read_ios),
    write_ios: sum((w) => w.write_ios),
  };
}

/**
 * @param engines the engines on screen, in column order — `orderedVisible(...)`
 */
export function detailPanelData(
  ds: string | null,
  engines: EngineRow[],
  opts: DetailPanelOpts,
): DetailPanelData | null {
  const d = opts.detail;
  if (!d) return null;
  const r = rowsIn(ds, opts.storage).find((x) => x.system === d.sys);
  if (!r || !partWindows(r, d.part).length) return null;
  const shown = engines.some((e) => e.system === r.system) ? engines : [r, ...engines];
  const columns: OpColumn[] = [];
  const run: (string | null)[] = [];
  const secs: (string | null)[] = [];
  const container: (ResourceWindow | null)[] = [];
  const memory: (string | null)[] = [];
  for (const e of shown) {
    const ws = partWindows(e, d.part);
    if (!ws.length) continue;
    const marked = e.system === r.system;
    if (d.part === 'start') {
      const times = (e.start_time ?? []).filter((t): t is number => typeof t === 'number');
      const total = times.reduce((a, t) => a + t, 0);
      const starts = (e.resources ?? []).flatMap((q) => (q?.start ? [q.start] : []));
      columns.push(
        { label: e.system, sub: `Σ ${ws.length} restarts`, window: sumWindows(ws), marked },
        { label: e.system, sub: 'per restart', window: meanWindow(ws), marked },
      );
      run.push(runCell(e), '');
      secs.push(
        times.length ? fmtSec(total) : null,
        times.length ? fmtSec(total / times.length) : null,
      );
      container.push(
        starts.length ? addResources(starts, 1) : null,
        starts.length ? addResources(starts, starts.length) : null,
      );
    } else {
      const seconds = d.part === 'load' ? e.load_time : e.settle_time;
      columns.push({ label: e.system, window: ws[0], marked });
      run.push(runCell(e));
      secs.push(typeof seconds === 'number' && seconds > 0 ? fmtSec(seconds) : null);
      container.push((d.part === 'load' ? e.resources_load : e.resources_settle) ?? null);
      memory.push(e.load_mem_peak ? fmtBytes(e.load_mem_peak) : null);
    }
  }
  const after: ExtraRow[] = container.some(Boolean) ? containerRows(container) : [];
  if (d.part === 'load' && memory.some(Boolean)) {
    after.push({ label: 'memory peak', cells: memory });
  }
  return {
    title: TITLE[d.part],
    meta: META[d.part],
    table: {
      title: TITLE[d.part],
      selected: false,
      note: null,
      columns,
      before: [
        { label: 'query run requests', cells: run },
        { label: 's', cells: secs },
      ],
      after,
    },
  };
}
