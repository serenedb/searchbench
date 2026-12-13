/* The one state object the page renders from — ui/index.html:182-190, minus
   `theme`.

   The standalone owned its own dark/light segmented control and kept the choice
   in `state.theme` (+ the `sb-theme` localStorage key). In the playground the
   theme is the platform's: `useTheme()` from @serenedb/ui, one toggle in the
   header for every service. Nothing else about the field survives — but the URL
   codec still reads and writes its `th` slot, because links minted by the
   standalone carry it. See url-codec.ts.

   Everything here is readonly-by-convention: the reducer replaces Sets rather
   than mutating them, so React sees a new reference. */

export type Tab = 'table' | 'charts';
export type Metric = 'cold' | 'hot';
export type ValueMode = 'relative' | 'sec' | 'ms';
export type Scale = 'log' | 'linear';
/** 1 = ascending (fastest first), -1 = descending. */
export type SortDir = 1 | -1;
/** Where an engine kept its data: its own disk, the box's MinIO, or a real bucket. */
export type Storage = 'local' | 's3-local' | 's3-remote';
/** The rows of one storage, or every storage with each engine's columns side by side. */
export type StorageView = Storage | 'all';
/** What a query cell is: seconds, object-store requests, bytes read, or dollars of requests. */
export type Measure = 'time' | 'requests' | 'read' | 'cost';

/** Panels `?hide=` / `?s=…p` can switch off. ui/index.html:190. */
export type PanelId =
  | 'header'
  | 'dataset'
  | 'config'
  | 'categories'
  | 'participants'
  | 'query'
  | 'expand';

export const HIDEABLE_PANELS: ReadonlySet<PanelId> = new Set<PanelId>([
  'header',
  'dataset',
  'config',
  'categories',
  'participants',
  'query',
  'expand',
]);

/**
 * The column order a fresh view opens in, and the one a dataset switch returns
 * to — the only `sortRow` that is not a row of the table.
 *
 * No single row ranks an engine the way a reader ranks one. The Geomean row
 * drops the queries an engine could not express and the ones it was killed on
 * (see `geomeanMap`), so sorting by it alone puts an engine that answered five
 * queries quickly above one that answered ninety-two slightly slower. The
 * default order asks the two questions the geomean cannot, in the order a
 * reader asks them: how much of the workload does it run, how much of that does
 * it finish, and only then how fast. See `orderedVisible`.
 *
 * Clicking any row label still sorts by that row and nothing else — a label
 * that says "sort engines by this row" has to mean it, which is why this is a
 * separate key rather than a redefinition of 'geomean'.
 */
export const DEFAULT_SORT_ROW = 'default';

/** The cell the query panel is showing: engine × query id. */
export interface CellSelection {
  sys: string;
  id: string;
}

/** A part of a run that is no query: the load, the settle after it, or the
    engine restarts before the cold tries. */
export type BuildPart = 'load' | 'settle' | 'start';

/** The summary cell whose requests the bottom panel is showing: engine × part. */
export interface PartSelection {
  sys: string;
  part: BuildPart;
}

export interface BenchState {
  /** null = "whatever `datasets[0]` is"; resolve with `curDataset()`. */
  dataset: string | null;
  metric: Metric;
  /** Colours, ratios, ranking and charts follow it the way they follow time. */
  measure: Measure;
  storage: StorageView;
  /** Price sheet id; null = the first sheet. Resolve with `priceSheet()`. */
  prices: string | null;
  valueMode: ValueMode;
  tab: Tab;
  scale: Scale;
  /** Row the engines are sorted by: DEFAULT_SORT_ROW | 'geomean' | a summary
      row's key (shared/lib/summary.ts) | `q:${id}` | ''. */
  sortRow: string;
  sortDir: SortDir;
  /** Engines the user switched off, by `system`. */
  hidden: ReadonlySet<string>;
  /** Preserve an explicit allowlist when sharing, including all/none selected. */
  includeOnly: boolean;
  /** Engine tag filter. Never encoded in the URL — the standalone had no UI for it. */
  activeTags: ReadonlySet<string>;
  /** Query-category filter, by `query_tags[].task`. */
  activeQTasks: ReadonlySet<string>;
  /** Set by dragging a column; overrides every sort while it is non-null. */
  manualOrder: string[] | null;
  /** Engine whose column sorts the query rows. */
  sortByEngine: string | null;
  sortByEngineDir: SortDir;
  sel: CellSelection | null;
  /** Never set together with `sel`: the bottom panel shows one of them. */
  detail: PartSelection | null;
  /** Maximised: filters and query panel hidden. */
  max: boolean;
  explainOpen: boolean;
  hiddenPanels: ReadonlySet<PanelId>;
}

export const INITIAL_STATE: BenchState = {
  dataset: null,
  metric: 'hot',
  measure: 'time',
  storage: 'local',
  prices: null,
  valueMode: 'relative',
  tab: 'table',
  scale: 'log',
  sortRow: DEFAULT_SORT_ROW,
  sortDir: 1,
  hidden: new Set(),
  includeOnly: false,
  activeTags: new Set(),
  activeQTasks: new Set(),
  manualOrder: null,
  sortByEngine: null,
  sortByEngineDir: 1,
  sel: null,
  detail: null,
  max: false,
  explainOpen: false,
  hiddenPanels: new Set(),
};

/** `state.dataset` resolved against the dataset list. ui/index.html:292-295. */
export function curDataset(dataset: string | null, datasets: readonly string[]): string | null {
  if (dataset) return dataset;
  return datasets[0] ?? null;
}

export function isPanelHidden(state: BenchState, id: PanelId): boolean {
  return state.hiddenPanels.has(id);
}
