/* What one window of a run asked of the object store and of the engine's
   container — lib/s3/account.py and lib/resources.py, one object per window:
   the restart before a query's cold try (`start`), each try, and the rest of
   the query's span (`after`); the load and the settle once per build.

   Pure data and arithmetic: which window a cell is counted over is decided in
   ./metrics.ts, what a build cost in ./summary.ts. */

import type { PriceSheet } from '../config/prices';

/** Requests by the class lib/s3/account.py files each operation under. */
export interface StoreRequests {
  get: number;
  put: number;
  post: number;
  delete: number;
  list: number;
  head: number;
  other: number;
}

export interface StoreLatency {
  p50: number;
  p99: number;
  max: number;
  sum?: number;
}

/** Counts by name. Windows name different operations and status codes, so the
    rows of results.json type-check only if a name may be absent. */
export type Counts = Record<string, number | undefined>;

/** What the store saw in one window. Runs recorded before the store's audit
    log was read in full carry only `requests`, the bytes and `errors`. */
export interface StoreWindow {
  requests: StoreRequests;
  /** Requests by S3 operation: GetObject, PutObjectPart, … */
  by_api?: Counts;
  /** Bytes the store received: what the engine wrote. */
  bytes_in: number;
  /** Bytes the store sent: what the engine read. */
  bytes_out: number;
  errors: number;
  /** Responses with a status of 300 or more, by status code. */
  status?: Counts;
  /** Distinct objects the window touched. */
  objects?: number;
  /** GETs of a byte range. */
  ranged?: number;
  /** The store's time to response, ms. Null when nothing was timed. */
  ttr_ms?: StoreLatency | null;
  ttfb_ms?: StoreLatency | null;
  /** The most requests in flight at once. */
  peak_inflight?: number;
}

/** One query's store windows, aligned with its `result` entry: `tries[0]` is
    the cold try. A try the cap cut short pads `result` and has no window. */
export interface QueryStore {
  start: StoreWindow;
  tries: StoreWindow[];
  after: StoreWindow;
}

/** The engine container's counters over one window. A disk read is a
    page-cache miss: what a local engine actually read from its disk. */
export interface ResourceWindow {
  cpu_ms: number;
  read_bytes: number;
  write_bytes: number;
  read_ios: number;
  write_ios: number;
}

/** One query's container windows; a window with no counter reading is null,
    and so is `start` when the engine was not restarted before the query. */
export interface QueryResources {
  start: ResourceWindow | null;
  tries: (ResourceWindow | null)[];
  after: ResourceWindow | null;
  /** The most memory the container held over the query's whole span. */
  mem_peak: number | null;
}

export const REQUEST_CLASSES = ['get', 'put', 'post', 'delete', 'list', 'head', 'other'] as const;

/** How S3 and GCS both bill requests: class A is writes and listings, class B
    reads and everything else, and a delete is a price of its own (free on both). */
export const CLASS_A = ['put', 'post', 'list'] as const;
export const CLASS_B = ['get', 'head', 'other'] as const;

function count(w: StoreWindow, classes: readonly (keyof StoreRequests)[]): number {
  return classes.reduce((n, c) => n + (w.requests[c] || 0), 0);
}

/** Every request of the window, deletes included. */
export function requestCount(w: StoreWindow): number {
  return count(w, REQUEST_CLASSES);
}

export function classACount(w: StoreWindow): number {
  return count(w, CLASS_A);
}

export function classBCount(w: StoreWindow): number {
  return count(w, CLASS_B);
}

/**
 * Dollars the window's requests cost a thousand times over: the cost of a
 * thousand queries when `w` is one query's window. No transfer charge: the
 * reader is in the bucket's region.
 */
export function costPerThousand(w: StoreWindow, sheet: PriceSheet): number {
  return (
    classACount(w) * sheet.class_a.usd +
    classBCount(w) * sheet.class_b.usd +
    (w.requests.delete || 0) * sheet.delete.usd
  );
}
