/* Which requests a window made: one row per S3 operation with the class it is
   billed in, and what one read or one write moved on average.

   A window's `by_api` holds every operation it made, so an operation a window
   with `by_api` does not list was made 0 times; a window without `by_api` (a
   run recorded before the store's log was read in full) has no per-operation
   counts at all, and its cells are missing rather than 0. */

import type { BuildPart } from '../model/state';
import type { BenchRow } from './rows';
import {
  CLASS_A,
  REQUEST_CLASSES,
  requestCount,
  type Counts,
  type StoreRequests,
  type StoreWindow,
} from './windows';

/** The request class lib/s3/account.py files each operation under; any other
    operation is 'other'. tests/operations.test.mjs holds the two equal. */
export const API_CLASS: Readonly<Record<string, keyof StoreRequests>> = {
  GetObject: 'get',
  SelectObjectContent: 'get',
  HeadObject: 'head',
  HeadBucket: 'head',
  ListObjectsV1: 'list',
  ListObjectsV2: 'list',
  ListObjectsV2M: 'list',
  ListObjectVersions: 'list',
  ListObjectVersionsM: 'list',
  ListMultipartUploads: 'list',
  ListObjectParts: 'list',
  ListBuckets: 'list',
  PutObject: 'put',
  PutObjectPart: 'put',
  CopyObject: 'put',
  CopyObjectPart: 'put',
  NewMultipartUpload: 'post',
  CompleteMultipartUpload: 'post',
  DeleteMultipleObjects: 'post',
  RestoreObject: 'post',
  DeleteObject: 'delete',
  AbortMultipartUpload: 'delete',
  DeleteBucket: 'delete',
};

/** What a request is billed as: class A, class B, or nothing. */
export type CostClass = 'A' | 'B' | 'free';

const CLASS_ORDER: readonly CostClass[] = ['A', 'B', 'free'];

export function costClass(api: string): CostClass {
  const cls = API_CLASS[api] ?? 'other';
  if (cls === 'delete') return 'free';
  return (CLASS_A as readonly string[]).includes(cls) ? 'A' : 'B';
}

/** One operation across the columns of a table. */
export interface OperationRow {
  api: string;
  cls: CostClass;
  /** Per column; null where the column has no per-operation counts. */
  counts: (number | null)[];
}

/**
 * One row per operation any column made: class A first, then B, then the free
 * ones, and within a class the most requests first.
 */
export function operationRows(
  columns: readonly (StoreWindow | null | undefined)[],
): OperationRow[] {
  const apis = new Map<string, number>();
  for (const w of columns) {
    for (const [api, n] of Object.entries(w?.by_api ?? {})) {
      if (typeof n === 'number') apis.set(api, (apis.get(api) ?? 0) + n);
    }
  }
  return [...apis.entries()]
    .map(([api, total]) => ({
      api,
      total,
      cls: costClass(api),
      counts: columns.map((w) => (w?.by_api ? (w.by_api[api] ?? 0) : null)),
    }))
    .sort(
      (a, b) =>
        CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls) ||
        b.total - a.total ||
        a.api.localeCompare(b.api),
    )
    .map(({ api, cls, counts }) => ({ api, cls, counts }));
}

/** What one GET brought back, on average; null without a GET. */
export function bytesPerGet(w: StoreWindow): number | null {
  return w.requests.get ? w.bytes_out / w.requests.get : null;
}

/** What one write — a put-class request — sent, on average; null without one. */
export function bytesPerWrite(w: StoreWindow): number | null {
  return w.requests.put ? w.bytes_in / w.requests.put : null;
}

function addCounts(ws: readonly StoreWindow[], pick: (w: StoreWindow) => Counts | undefined) {
  if (!ws.every((w) => pick(w))) return undefined;
  const out: Counts = {};
  for (const w of ws) {
    for (const [k, n] of Object.entries(pick(w) ?? {})) out[k] = (out[k] ?? 0) + (n ?? 0);
  }
  return out;
}

function addNumbers(ws: readonly StoreWindow[], pick: (w: StoreWindow) => number | undefined) {
  const vs = ws.map(pick);
  if (!vs.every((v) => typeof v === 'number')) return undefined;
  return (vs as number[]).reduce((a, b) => a + b, 0);
}

/**
 * The windows added up. Distinct objects, latency and requests in flight do
 * not add up across windows and are left out; per-operation counts, status
 * codes and ranged reads only when every window recorded them.
 */
export function sumWindows(ws: readonly StoreWindow[]): StoreWindow {
  const requests = Object.fromEntries(
    REQUEST_CLASSES.map((c) => [c, ws.reduce((n, w) => n + (w.requests[c] || 0), 0)]),
  ) as unknown as StoreRequests;
  return {
    requests,
    by_api: addCounts(ws, (w) => w.by_api),
    bytes_in: ws.reduce((n, w) => n + w.bytes_in, 0),
    bytes_out: ws.reduce((n, w) => n + w.bytes_out, 0),
    errors: ws.reduce((n, w) => n + w.errors, 0),
    status: addCounts(ws, (w) => w.status),
    ranged: addNumbers(ws, (w) => w.ranged),
  };
}

/**
 * The mean of the windows: every count and byte of `sumWindows` divided by
 * their number, and the distinct objects and requests in flight of one window
 * on average.
 */
export function meanWindow(ws: readonly StoreWindow[]): StoreWindow {
  const n = ws.length || 1;
  const sum = sumWindows(ws);
  const per = (c: Counts | undefined) =>
    c && Object.fromEntries(Object.entries(c).map(([k, v]) => [k, (v ?? 0) / n]));
  const objects = addNumbers(ws, (w) => w.objects);
  const inflight = addNumbers(ws, (w) => w.peak_inflight);
  return {
    requests: Object.fromEntries(
      REQUEST_CLASSES.map((c) => [c, sum.requests[c] / n]),
    ) as unknown as StoreRequests,
    by_api: per(sum.by_api),
    bytes_in: sum.bytes_in / n,
    bytes_out: sum.bytes_out / n,
    errors: sum.errors / n,
    status: per(sum.status),
    ranged: sum.ranged === undefined ? undefined : sum.ranged / n,
    objects: objects === undefined ? undefined : objects / n,
    peak_inflight: inflight === undefined ? undefined : inflight / n,
  };
}

/** The restart window before every query's cold try; [] without store accounting. */
export function startWindows(r: BenchRow): StoreWindow[] {
  return (r.s3 ?? []).map((q) => q?.start).filter((w): w is StoreWindow => !!w);
}

/** The store windows of a part of the run: the load's, the settle's, or every
    restart's; [] without them. */
export function partWindows(r: BenchRow, part: BuildPart): StoreWindow[] {
  if (part === 'start') return startWindows(r);
  const w = part === 'load' ? r.s3_load : r.s3_settle;
  return w ? [w] : [];
}

/** Every request the run's windows hold — each query's restart, tries and the
    rest of its span, and the requests between them; null without them. */
export function runRequests(r: BenchRow): number | null {
  if (!r.s3) return null;
  const windows = r.s3.flatMap((q) => [q.start, ...q.tries, q.after]);
  return [...windows, r.s3_between].reduce((n, w) => n + (w ? requestCount(w) : 0), 0);
}
