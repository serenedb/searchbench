/* The numbers above the query rows: what a build cost, once per engine, what
   one engine restart costs, and what the first month costs in all.

   A value is a number, null when the run did not record it, or `NA` when it
   cannot exist for the row's storage — a local engine has no bucket and sends
   no requests. A load record that was never written leaves `load_time` and
   `data_size` at 0, so those two read 0 as missing; every other field is
   absent when unrecorded, so its 0 is a measured nothing.

   Engine start follows the measure switch, as the query rows do; the build
   rows do not. Cold and hot do not apply to any of them.

   The table draws these rows and the column sort ranks by them, both through
   `SUMMARY`, so a row label sorts by exactly the number it shows. */

import { BYTES_PER_GB, type PriceSheet } from '../config/prices';
import type { Measure } from '../model/state';
import {
  NA,
  PAGE,
  RESOLUTION,
  measureApplies,
  measureUnit,
  measureValue,
  timedOut,
  type Measured,
} from './metrics';
import { isLocal, type BenchRow } from './rows';
import { costPerThousand, requestCount, type ResourceWindow, type StoreWindow } from './windows';

export interface SummaryValue {
  get: (r: BenchRow, sheet: PriceSheet, measure: Measure) => Measured;
  /** A value under it counts as it in ratios. */
  unit: (sheet: PriceSheet, measure: Measure) => number;
}

function positive(v: number | null | undefined): number | null {
  return typeof v === 'number' && v > 0 ? v : null;
}

function recorded(v: number | null | undefined): number | null {
  return typeof v === 'number' ? v : null;
}

/** An object-store number: `NA` on a local row. */
function store(f: (r: BenchRow) => number | null): (r: BenchRow) => Measured {
  return (r) => (isLocal(r) ? NA : f(r));
}

function requests(w: StoreWindow | null | undefined): number | null {
  return w ? requestCount(w) : null;
}

/** Bytes to and from the store. */
function traffic(w: StoreWindow | null | undefined): number | null {
  return w ? w.bytes_in + w.bytes_out : null;
}

/** USD per month the build's data costs at rest: its local disk at the
    provider's block-storage price, and for an s3 row also the bucket. */
export function storageCost(r: BenchRow, sheet: PriceSheet): number | null {
  const disk = positive(r.data_size);
  if (disk === null) return null;
  const local = (disk / BYTES_PER_GB) * sheet.local_disk.usd;
  if (isLocal(r)) return local;
  const bucket = recorded(r.object_size);
  return bucket === null ? null : local + (bucket / BYTES_PER_GB) * sheet.storage.usd;
}

/** USD the load's and the settle's requests cost. */
export function loadCost(r: BenchRow, sheet: PriceSheet): number | null {
  const ws = [r.s3_load, r.s3_settle].filter((w): w is StoreWindow => !!w);
  return ws.length ? ws.reduce((n, w) => n + costPerThousand(w, sheet), 0) / 1000 : null;
}

/**
 * Every recorded restart before a cold try — stop, cache drop, engine start —
 * under the measure: its seconds, its store requests, the bytes it read (from
 * the store for an s3 engine, from the disk for a local one), or its requests'
 * dollars a thousand times over. A query without the number is left out.
 */
export function engineStarts(
  r: BenchRow,
  sheet: PriceSheet,
  measure: Measure,
): number[] | typeof NA {
  if (!measureApplies(r, measure)) return NA;
  const numbers = (vs: (number | null | undefined)[]) =>
    vs.filter((v): v is number => typeof v === 'number');
  if (measure === 'time') return numbers(r.start_time ?? []);
  if (isLocal(r)) return numbers((r.resources ?? []).map((q) => q?.start?.read_bytes));
  const starts = (r.s3 ?? []).map((q) => q?.start).filter((w): w is StoreWindow => !!w);
  if (measure === 'requests') return starts.map(requestCount);
  if (measure === 'read') return starts.map((w) => w.bytes_out);
  return starts.map((w) => costPerThousand(w, sheet));
}

/** Request dollars per 1,000 cold queries, the mean over the queries in `ids`
    the engine answered; null for an engine with no counted requests. */
export function queryCost(r: BenchRow, ids: readonly string[], sheet: PriceSheet): number | null {
  const opts = { metric: 'cold', measure: 'cost', prices: sheet.id } as const;
  const vs = ids
    .filter((id) => !timedOut(r, id, 'cold'))
    .map((id) => measureValue(r, id, opts))
    .filter((v): v is number => typeof v === 'number');
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
}

/** The mean disk read of an engine's restarts: for an s3 engine, the local
    cache reads its Read number, the bucket's, leaves out. */
export function engineStartDiskRead(r: BenchRow): number | null {
  const vs = (r.resources ?? [])
    .map((q) => q?.start?.read_bytes)
    .filter((v): v is number => typeof v === 'number');
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
}

/** The mean restart of `engineStarts`; null when none was recorded. */
export function engineStart(r: BenchRow, sheet: PriceSheet, measure: Measure): Measured {
  const vs = engineStarts(r, sheet, measure);
  if (vs === NA) return NA;
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
}

/** Bytes the engine wrote to its own disk during the load and the settle: an
    index built there before it goes to the bucket shows here, however small the
    disk it keeps afterwards. Null without the container's counters. */
export function loadWrites(r: BenchRow): number | null {
  const ws = [r.resources_load, r.resources_settle].filter((w): w is ResourceWindow => !!w);
  return ws.length ? ws.reduce((n, w) => n + w.write_bytes, 0) : null;
}

/** The parts of the first month's cost: a month of storage, the load's and the
    settle's requests once, one engine start and 1,000 cold queries at the mean
    cold try over all the run's queries. A local engine has no requests to pay. */
export function firstMonthParts(
  r: BenchRow,
  sheet: PriceSheet,
): { storage: number | null; load: number | null; start: number | null; queries: number | null } {
  const storage = storageCost(r, sheet);
  if (isLocal(r)) return { storage, load: 0, start: 0, queries: 0 };
  const start = engineStart(r, sheet, 'cost');
  return {
    storage,
    load: loadCost(r, sheet),
    start: typeof start === 'number' ? start / 1000 : null,
    queries: queryCost(r, Object.keys(r.byId ?? {}), sheet),
  };
}

/** USD for the first month, the sum of `firstMonthParts`; null when one of
    them was not recorded. */
export function firstMonthCost(r: BenchRow, sheet: PriceSheet): number | null {
  const parts = Object.values(firstMonthParts(r, sheet));
  return parts.every((p): p is number => typeof p === 'number') ? parts.reduce((a, b) => a + b, 0) : null;
}

export const SUMMARY = {
  load: { get: (r) => positive(r.load_time), unit: () => RESOLUTION },
  settle: { get: (r) => recorded(r.settle_time), unit: () => RESOLUTION },
  size: { get: (r) => positive(r.data_size), unit: () => PAGE },
  bucket: { get: store((r) => recorded(r.object_size)), unit: () => PAGE },
  'load-writes': { get: loadWrites, unit: () => PAGE },
  'load-requests': { get: store((r) => requests(r.s3_load)), unit: () => 1 },
  'load-bytes': { get: store((r) => traffic(r.s3_load)), unit: () => PAGE },
  'settle-requests': { get: store((r) => requests(r.s3_settle)), unit: () => 1 },
  'settle-bytes': { get: store((r) => traffic(r.s3_settle)), unit: () => PAGE },
  'storage-cost': {
    get: storageCost,
    unit: (sheet) => (PAGE / BYTES_PER_GB) * Math.min(sheet.storage.usd, sheet.local_disk.usd),
  },
  'load-cost': {
    get: (r, sheet) => (isLocal(r) ? NA : loadCost(r, sheet)),
    unit: (sheet) => sheet.class_b.usd / 1000,
  },
  'total-cost': {
    get: firstMonthCost,
    unit: (sheet) => (PAGE / BYTES_PER_GB) * Math.min(sheet.storage.usd, sheet.local_disk.usd),
  },
  start: { get: engineStart, unit: (sheet, measure) => measureUnit(measure, sheet) },
} satisfies Record<string, SummaryValue>;

export type SummaryKey = keyof typeof SUMMARY;

export function isSummaryKey(key: string): key is SummaryKey {
  return Object.prototype.hasOwnProperty.call(SUMMARY, key);
}
