/* The shape shared/lib needs from a result row, the two tag predicates and the
   row's storage.

   Deliberately structural and deliberately *smaller* than entities/results'
   `EngineRow`: shared may not import entities, so the helpers below describe
   the fields they actually touch and `EngineRow` satisfies them by shape. Pass
   a real row anywhere a `BenchRow` is asked for. */

import type {
  Counts,
  QueryResources,
  QueryStore,
  ResourceWindow,
  StoreWindow,
} from './windows';

/** What a row records beyond its times: where the engine kept its data and
    what the build and each query asked of it. Older results files have none. */
export interface StorageFields {
  /** 'local', 's3-local' (the box's MinIO) or 's3-remote'; absent = local. */
  storage?: string;
  /** 'minio', 'gcs', 'aws' or 'other'; s3 rows. */
  s3_provider?: string;
  /** Seconds the engine worked after the load: merges, uploads. */
  settle_time?: number | null;
  /** How `data_size` was taken: 'du' = the whole local data folder,
      'adapter' = the adapter's own measure. */
  size_rule?: string;
  /** The bucket after the build, s3 rows. */
  object_size?: number | null;
  object_count?: number | null;
  s3_load?: StoreWindow | null;
  s3_settle?: StoreWindow | null;
  resources_load?: ResourceWindow | null;
  resources_settle?: ResourceWindow | null;
  load_mem_peak?: number | null;
  /** Per query, aligned with `result`. */
  s3?: QueryStore[];
  /** Requests outside every window of the run. */
  s3_between?: StoreWindow;
  /** Requests the store served in the run but did not log, so in no window. */
  s3_unlogged?: number;
  /** The same by MinIO's own lowercase operation name: `getobject`, … */
  s3_unlogged_by_api?: Counts;
  /** Per query, aligned with `result`; engines that run in a container. */
  resources?: QueryResources[];
  /** Per query, aligned with `result`: seconds from the cache drop before the
      cold try to the engine answering; null without a restart. */
  start_time?: (number | null)[];
}

export interface BenchRow extends StorageFields {
  system: string;
  /** Per-query runs, `result[qi] = [cold, hot1, hot2]`. */
  result: (number | null)[][];
  /** Query id → index into `result`; built by entities/results, never by hand. */
  byId: Record<string, number>;
  /** Engine labels ("Java", "Lucene", …). */
  tags?: string[];
  load_time?: number;
  data_size?: number;
  query_timeout?: number;
  cold_timeout?: number;
  version?: string;
  date?: string;
  /** The results file the row was built from, relative to the repository. */
  _source?: string;
}

/**
 * An engine's tags minus its own name — `["Java","Lucene","OpenSearch"]` on
 * OpenSearch is two labels and a repetition. ui/index.html:302-305.
 */
export function tagsOf(row: BenchRow): string[] {
  const name = (row.system || '').toLowerCase();
  return (row.tags || []).filter((t) => String(t).toLowerCase() !== name);
}

/** Empty filter passes everything. ui/index.html:311-313. */
export function passesTagFilter(row: BenchRow, activeTags: ReadonlySet<string>): boolean {
  return activeTags.size === 0 || tagsOf(row).some((t) => activeTags.has(t));
}

/** A row written before storage was recorded ran on local disk. */
export function storageOf(row: BenchRow): string {
  return row.storage || 'local';
}

export function isLocal(row: BenchRow): boolean {
  return storageOf(row) === 'local';
}

const STORAGE_ORDER = ['local', 's3-local', 's3-remote'];

/** Local, then the box's MinIO, then a real bucket; anything else after them. */
export function storageRank(row: BenchRow): number {
  const i = STORAGE_ORDER.indexOf(storageOf(row));
  return i < 0 ? STORAGE_ORDER.length : i;
}

/**
 * The engine a row is a storage variant of: its `system` without the storage
 * label lib/benchmark.sh appends — "SereneDB (s3 local)" → "SereneDB",
 * "SereneDB (v2, s3 remote)" → "SereneDB (v2)". The key that puts an engine's
 * storages side by side.
 */
export function engineOf(row: BenchRow): string {
  const storage = storageOf(row);
  if (storage === 'local') return row.system;
  const label = storage.replace('-', ' ');
  if (row.system.endsWith(` (${label})`)) return row.system.slice(0, -(label.length + 3));
  if (row.system.endsWith(`, ${label})`)) return row.system.slice(0, -(label.length + 3)) + ')';
  return row.system;
}
