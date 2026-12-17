/* Requests by operation: one row per S3 operation the columns' windows made,
 * with the class it is billed in, then each window's bytes, what one read and
 * one write moved on average, ranged reads, distinct objects, errors, the
 * store's latency and requests in flight. Every number is in a cell: none is
 * only a tooltip.
 *
 * Columns are the windows of one query in the query panel, and engines in the
 * panel of a load, a settle or the engine restarts. A column of a local engine
 * reads "n/a" and a number the run did not record reads "—", never 0.
 */

import type { ReactNode } from 'react';
import { fmtBytesRead, fmtCount, fmtMs } from '../../shared/lib/format';
import { NA } from '../../shared/lib/metrics';
import { bytesPerGet, bytesPerWrite, operationRows } from '../../shared/lib/operations';
import { requestCount, type StoreLatency, type StoreWindow } from '../../shared/lib/windows';

export interface OpColumn {
  label: string;
  /** A second line under the label: "Σ 92 restarts", "per restart". */
  sub?: string;
  /** `NA` for a local engine; null when the store recorded nothing. */
  window: StoreWindow | typeof NA | null;
  /** The column the selected cell counts, or the selected engine's. */
  marked: boolean;
}

/** A row of numbers beside the store's: seconds, container counters. */
export interface ExtraRow {
  label: string;
  /** Null reads "—". */
  cells: (string | null)[];
}

export interface OpTableData {
  /** The line above the table: an engine and its memory peak, or a part. */
  title: string;
  /** Highlights the title: the selected engine's table. */
  selected: boolean;
  /** Said instead of the store's rows when no column has a window. */
  note: string | null;
  columns: OpColumn[];
  before: ExtraRow[];
  after: ExtraRow[];
}

const GAP = '—';

function latency(l: StoreLatency | null | undefined): string | null {
  return l ? [l.p50, l.p99, l.max].map((ms) => fmtMs(ms / 1000)).join('/') : null;
}

function errors(w: StoreWindow): string {
  const codes = Object.entries(w.status ?? {})
    .filter(([code, n]) => Number(code) >= 400 && typeof n === 'number')
    .map(([code, n]) => `${code} ×${fmtCount(n)}`);
  return fmtCount(w.errors) + (codes.length ? ` (${codes.join(', ')})` : '');
}

function bytes(v: number | null | undefined): string | null {
  return typeof v === 'number' ? fmtBytesRead(v) : null;
}

function count(v: number | null | undefined): string | null {
  return typeof v === 'number' ? fmtCount(v) : null;
}

/** The store's rows, after the operations'. */
const STORE_ROWS: { label: string; cell: (w: StoreWindow) => string | null }[] = [
  { label: 'requests', cell: (w) => fmtCount(requestCount(w)) },
  { label: 'bytes in', cell: (w) => fmtBytesRead(w.bytes_in) },
  { label: 'bytes out', cell: (w) => fmtBytesRead(w.bytes_out) },
  { label: 'out per GET', cell: (w) => bytes(bytesPerGet(w)) },
  { label: 'in per write', cell: (w) => bytes(bytesPerWrite(w)) },
  { label: 'ranged GETs', cell: (w) => count(w.ranged) },
  { label: 'objects', cell: (w) => count(w.objects) },
  { label: 'errors', cell: errors },
  { label: 'store ms p50/p99/max', cell: (w) => latency(w.ttr_ms) },
  { label: 'in flight', cell: (w) => count(w.peak_inflight) },
];

function Row({
  label,
  cls,
  cells,
  marks,
}: {
  label: string;
  cls?: string;
  cells: (string | null)[];
  marks: readonly boolean[];
}) {
  return (
    <tr>
      <td>{label}</td>
      <td className={cls ? 'cls' : undefined}>{cls ?? ''}</td>
      {cells.map((c, i) => {
        const gap = c === null || c === GAP || c === 'n/a';
        const className = [marks[i] ? 'marked' : '', gap ? 'gap' : ''].filter(Boolean).join(' ');
        return (
          <td key={i} className={className || undefined}>
            {c ?? GAP}
          </td>
        );
      })}
    </tr>
  );
}

export function OperationTable({ table }: { table: OpTableData }): ReactNode {
  const { columns } = table;
  const windows = columns.map((c) => (c.window === NA ? null : c.window));
  const stored = windows.some(Boolean);
  const marks = columns.map((c) => c.marked);
  const perColumn = (f: (w: StoreWindow) => string | null) =>
    columns.map((c) => (c.window === NA ? 'n/a' : c.window ? f(c.window) : null));
  return (
    <table className="ops">
      <thead>
        <tr>
          <th colSpan={2} className={table.selected ? 'title sel' : 'title'}>
            {table.title}
          </th>
          {columns.map((c, i) => (
            <th key={i} className={c.marked ? 'marked' : undefined}>
              {c.marked ? '▸ ' : ''}
              {c.label}
              {c.sub ? <div className="sub">{c.sub}</div> : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.before.map((r) => (
          <Row key={r.label} label={r.label} cells={r.cells} marks={marks} />
        ))}
        {stored ? (
          <>
            {operationRows(windows).map((op) => (
              <Row
                key={op.api}
                label={op.api}
                cls={op.cls}
                cells={op.counts.map((n, i) =>
                  columns[i].window === NA ? 'n/a' : n === null ? null : fmtCount(n),
                )}
                marks={marks}
              />
            ))}
            {STORE_ROWS.map((r) => (
              <Row key={r.label} label={r.label} cells={perColumn(r.cell)} marks={marks} />
            ))}
          </>
        ) : table.note ? (
          <tr>
            <td colSpan={columns.length + 2} className="gap">
              {table.note}
            </td>
          </tr>
        ) : null}
        {table.after.map((r) => (
          <Row key={r.label} label={r.label} cells={r.cells} marks={marks} />
        ))}
      </tbody>
    </table>
  );
}
