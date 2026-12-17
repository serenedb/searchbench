/* One row of the grid: the sticky label button and one cell per engine.
   ui/index.html:618-654 — the body of the `for (const row of metricRows(...))`
   loop, minus the section divider, which the parent draws above the row that
   carries it.

   The two things worth reading twice, because both are easy to "clean up" into
   something that renders differently:

   1. `best` is the row's own minimum over the numbers it shows. A query row
      takes any number (a 0.000 s answer is a real answer, and so is a hot try
      that sent the store nothing); a summary row takes what its getter returns,
      and the load time and local disk getters return nothing for 0, because a
      missing load time is recorded as 0 and would otherwise become the engine
      everything is measured against. ui/index.html:621-626.

   2. The colour is `ratioBg(ratio)` with a *hardcoded* `#06223f` on top of it —
      not `var(--fg)`. The scale is the same green→red ramp in both themes, so
      the text on it is the same near-black in both themes. A timeout replaces
      both with #000 on #fff and prefixes the value with 💀.

   A cell without a number is "—", nothing recorded, or "n/a", a number that
   cannot exist for the engine's storage — the requests of a local engine. A
   query cell opens the query panel whenever the engine has a time for it,
   whatever the measure shows, because the panel says what the try did. A
   summary cell of the load, the settle or the engine restarts opens the same
   panel with that part's requests by operation, when the store recorded them. */

import type { ReactNode } from 'react';
import type { EngineRow } from '../../entities/results';
import { priceSheet } from '../../shared/config/prices';
import {
  MEASURE_TEXT,
  fmtBytesRead,
  fmtMeasure,
  fmtMeasureUnit,
  fmtRatio,
  fmtSec,
  ratioBg,
} from '../../shared/lib/format';
import {
  NA,
  capOf,
  diskRead,
  fastestForQuery,
  isTimeout,
  measureApplies,
  measureUnit,
  measureValue,
  metricValue,
  ratioOf,
  type MeasureOpts,
  type Measured,
} from '../../shared/lib/metrics';
import { partWindows } from '../../shared/lib/operations';
import { isLocal } from '../../shared/lib/rows';
import type {
  BuildPart,
  CellSelection,
  PartSelection,
  SortDir,
  ValueMode,
} from '../../shared/model';
import type { MetricRow } from './model/metricRows';

export interface TableRowProps {
  row: MetricRow;
  /** Visible engines, in column order. */
  engines: EngineRow[];
  gridCols: string;
  /** `geomeanMap(engines, ids, opts)` — computed once for the whole table. */
  geo: Map<string, number | null>;
  /** The run, the measure and the prices a query cell is computed under. */
  opts: MeasureOpts;
  valueMode: ValueMode;
  sortRow: string;
  sortDir: SortDir;
  sel: CellSelection | null;
  detail: PartSelection | null;
  onSortRow: (key: string) => void;
  onSelect: (sys: string, id: string) => void;
  onDetail: (sys: string, part: BuildPart) => void;
}

/** The number this row shows for this engine, before any formatting. */
function valueOf(
  row: MetricRow,
  e: EngineRow,
  geo: Map<string, number | null>,
  opts: MeasureOpts,
): Measured | undefined {
  if (row.kind === 'geomean') return measureApplies(e, opts.measure) ? geo.get(e.system) : NA;
  if (row.kind === 'query') return measureValue(e, row.id, opts);
  return row.get(e);
}

/** Why a cell has no number. */
function gapTitle(
  row: MetricRow,
  raw: Measured | undefined,
  time: number | null,
  opts: MeasureOpts,
): string {
  if (row.kind !== 'query') {
    return raw === NA
      ? 'n/a: a local engine has no bucket and makes no object-store requests'
      : 'no result recorded';
  }
  if (raw === NA) return 'n/a: a local engine makes no object-store requests — click for query';
  if (time === null) return 'no result recorded';
  return `${MEASURE_TEXT[opts.measure].label} not recorded in this run — click for query`;
}

export function TableRow({
  row,
  engines,
  gridCols,
  geo,
  opts,
  valueMode,
  sortRow,
  sortDir,
  sel,
  detail,
  onSortRow,
  onSelect,
  onDetail,
}: TableRowProps): ReactNode {
  const isQuery = row.kind === 'query';

  let bestRaw = Infinity;
  if (row.kind !== 'query') {
    for (const e of engines) {
      const v = valueOf(row, e, geo, opts);
      if (typeof v === 'number' && (row.kind !== 'geomean' || v > 0)) bestRaw = Math.min(bestRaw, v);
    }
  }
  const best: number | null =
    row.kind === 'query' ? fastestForQuery(engines, row.id, opts) : isFinite(bestRaw) ? bestRaw : null;
  const unit =
    row.kind === 'query'
      ? measureUnit(opts.measure, priceSheet(opts.prices))
      : row.kind === 'summary'
        ? row.unit
        : 0;

  const mark = sortRow === row.key ? (sortDir === 1 ? '▲' : '▼') : '';
  const labColor = sortRow === row.key ? 'var(--accent)' : 'var(--fg)';
  const tagText =
    row.kind === 'query' && row.tag
      ? [row.tag.task, row.tag.filter, row.tag.freq].filter(Boolean).join(' · ')
      : '';

  return (
    <div className="trow" style={{ gridTemplateColumns: gridCols }}>
      <button
        className="rowlab"
        data-act="sortrow"
        data-key={row.key}
        title="sort engines by this row"
        style={{ color: labColor }}
        onClick={() => onSortRow(row.key)}
      >
        {row.label}
        <span className="mk">{mark}</span>
        {tagText ? <span className="tg">{tagText}</span> : null}
      </button>

      {engines.map((e) => {
        const raw = valueOf(row, e, geo, opts);
        const time = row.kind === 'query' ? metricValue(e, row.id, opts.metric) : null;
        const part =
          row.kind === 'summary' && row.part && partWindows(e, row.part).length ? row.part : null;
        const isSel =
          (row.kind === 'query' && sel !== null && sel.sys === e.system && sel.id === row.id) ||
          (part !== null && detail !== null && detail.sys === e.system && detail.part === part);
        const click =
          row.kind === 'query' && time !== null
            ? {
                'data-act': 'cell',
                'data-sys': e.system,
                'data-id': row.id,
                onClick: () => onSelect(e.system, row.id),
              }
            : part !== null
              ? {
                  'data-act': 'detail',
                  'data-sys': e.system,
                  'data-part': part,
                  onClick: () => onDetail(e.system, part),
                }
              : null;
        const ring = isSel ? { boxShadow: 'inset 0 0 0 2px var(--accent)' } : null;
        const cap = capOf(e, opts.metric);
        const timedOut = isQuery && isTimeout(time, cap);
        if (timedOut && typeof raw !== 'number' && raw !== NA) {
          return (
            <div
              key={e.system}
              className={click ? 'cell q' : 'cell'}
              {...click}
              title={`timed out — killed at the ${cap}s cap — click for query`}
              style={{ background: '#000000', color: '#ffffff', ...ring }}
            >
              💀
            </div>
          );
        }
        if (typeof raw !== 'number' || (row.kind === 'geomean' && !(raw > 0))) {
          return (
            <div
              key={e.system}
              className={click ? 'cell q' : 'cell'}
              {...click}
              style={{ background: 'var(--na)', color: 'var(--mut)', ...ring }}
              title={gapTitle(row, raw, time, opts)}
            >
              {raw === NA ? 'n/a' : '—'}
            </div>
          );
        }
        const v = raw;
        const ratio = row.kind === 'geomean' ? (best ? v / best : 1) : ratioOf(v, best, unit);
        const text =
          row.kind === 'geomean'
            ? fmtRatio(v)
            : row.kind === 'query'
              ? valueMode === 'relative'
                ? fmtRatio(ratio)
                : fmtMeasure(opts.measure, v, valueMode)
              : row.fmt(v, e);
        let tip: string;
        if (timedOut) {
          tip = `timed out — killed at the ${cap}s cap — click for query`;
        } else if (row.kind === 'query' && opts.measure === 'time') {
          tip = `${fmtSec(v)} s · ${fmtRatio(ratio)} — click for query`;
        } else if (row.kind === 'query') {
          const disk =
            opts.measure === 'read' && !isLocal(e) ? diskRead(e, row.id, opts.metric) : null;
          tip =
            `${fmtMeasureUnit(opts.measure, v)} · ${fmtRatio(ratio)} · ${fmtSec(time)} s` +
            (disk !== null ? ` · its own disk read ${fmtBytesRead(disk)}` : '') +
            ' — click for query';
        } else {
          const extra = row.kind === 'summary' ? row.tip(e) : null;
          tip =
            [best ? fmtRatio(ratio) : '', extra].filter(Boolean).join(' · ') +
            (part !== null ? ' — click for its requests' : '');
        }
        return (
          <div
            key={e.system}
            className={click ? 'cell q' : 'cell'}
            {...click}
            title={tip}
            style={{
              background: timedOut ? '#000000' : ratioBg(ratio),
              color: timedOut ? '#ffffff' : '#06223f',
              ...ring,
            }}
          >
            {timedOut ? (valueMode === 'relative' && ratio === null ? '💀' : '💀 ' + text) : text}
          </div>
        );
      })}
    </div>
  );
}
