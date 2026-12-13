/* The view switches — ui/index.html:497-506, plus storage, measure and prices.
 *
 * Five rows are always there (view, run, storage, measure, prices) and the
 * last depends on the first: "cells" only means something for a table of
 * numbers, "scale" only for a chart's axis. The original branched on `isTable`
 * / `isCharts` and so does this; the row count changing with the tab is why
 * the panel has no fixed height.
 *
 * "Cold" is offered on every dataset: the harness now records an honest cold run
 * at 1B too, so there is nothing left to disable.
 *
 * A storage with no rows in the dataset is disabled rather than hidden: a
 * view of it is a table of nothing, and the button still says the mode exists.
 * Measures are never disabled — a local engine under requests shows "n/a",
 * which is the answer, not a gap. Seconds and millis are units of time, so
 * the other measures offer one absolute view in their own unit.
 */

import type { Dispatch } from 'react';
import { rowsFor } from '../../entities/results';
import { PRICE_SHEETS } from '../../shared/config/prices';
import { storageOf } from '../../shared/lib/rows';
import type {
  BenchAction,
  BenchState,
  Measure,
  Metric,
  Scale,
  StorageView,
  Tab,
  ValueMode,
} from '../../shared/model';
import { Panel } from '../../shared/ui/Panel';
import { SegRow, type SegOption } from '../../shared/ui/Segmented';
import { SelectRow } from '../../shared/ui/Select';

const VIEW: readonly SegOption<Tab>[] = [
  { label: 'Table', v: 'table' },
  { label: 'Charts', v: 'charts' },
];
const RUN: readonly SegOption<Metric>[] = [
  { label: 'Cold', v: 'cold' },
  { label: 'Hot', v: 'hot' },
];
export const STORAGE_VIEWS: readonly SegOption<StorageView>[] = [
  { label: 'Local', v: 'local', title: 'engines on their own disk' },
  { label: 'S3 local', v: 's3-local', title: "engines on the benchmark box's MinIO" },
  { label: 'S3 remote', v: 's3-remote', title: 'engines on a cloud bucket' },
  { label: 'All', v: 'all', title: "every storage, each engine's columns side by side" },
];
const MEASURE: readonly SegOption<Measure>[] = [
  { label: 'Time', v: 'time', title: 'seconds per query' },
  {
    label: 'Requests',
    v: 'requests',
    title: 'object-store requests of the cold try or the hot try',
  },
  {
    label: 'Read',
    v: 'read',
    title: 'bytes read from storage: the bucket for s3 engines, the disk for local ones',
  },
  { label: 'Cost', v: 'cost', title: 'request dollars per 1,000 queries at the selected prices' },
];
const PRICES: readonly SegOption<string>[] = PRICE_SHEETS.map((s) => ({
  label: s.short,
  v: s.id,
  title:
    `${s.label}: $${s.storage.usd}/GB-month, class A $${s.class_a.usd} and class B ` +
    `$${s.class_b.usd} per 1,000 requests; ${s.local_disk.name} $${s.local_disk.usd}/GB-month ` +
    `(as of ${s.storage.as_of})`,
}));
const CELLS: readonly SegOption<ValueMode>[] = [
  { label: 'Relative', v: 'relative' },
  { label: 'Seconds', v: 'sec' },
  { label: 'Millis', v: 'ms' },
];
const SCALE: readonly SegOption<Scale>[] = [
  { label: 'Log', v: 'log' },
  { label: 'Linear', v: 'linear' },
];

export function ConfigPanel({
  ds,
  state,
  dispatch,
}: {
  /** The resolved current dataset — which storages have rows in it. */
  ds: string | null;
  state: BenchState;
  dispatch: Dispatch<BenchAction>;
}) {
  const isTable = state.tab === 'table';
  const isCharts = state.tab === 'charts';

  const present = new Set(rowsFor(ds).map(storageOf));
  const storage = STORAGE_VIEWS.map((o) =>
    o.v === 'all' || o.v === state.storage || present.has(o.v)
      ? o
      : { ...o, disabled: true, title: `no ${o.label} results for this dataset` },
  );
  /* An absolute view of another measure keeps whichever of the two time units
     was picked, so coming back to time restores it. */
  const absolute: ValueMode = state.valueMode === 'ms' ? 'ms' : 'sec';
  const cells: readonly SegOption<ValueMode>[] =
    state.measure === 'time'
      ? CELLS
      : [
          { label: 'Relative', v: 'relative' },
          { label: 'Absolute', v: absolute },
        ];

  return (
    <Panel>
      <div className="ph">
        <span className="pr">&gt;</span>
        <span className="pt">config</span>
        <span className="note" style={{ marginLeft: 'auto' }}>
          cold = after cache drop
        </span>
      </div>
      <div style={{ padding: 9, display: 'flex', flexDirection: 'column', gap: 9 }}>
        <SegRow
          label="view"
          act="tab"
          opts={VIEW}
          cur={state.tab}
          flex
          onPick={(value) => dispatch({ type: 'tab', value })}
        />
        <SegRow
          label="run"
          act="metric"
          opts={RUN}
          cur={state.metric}
          flex
          onPick={(value) => dispatch({ type: 'metric', value })}
        />
        <SegRow
          label="storage"
          act="storage"
          opts={storage}
          cur={state.storage}
          fit
          pad="4px 2px"
          fs="10.5px"
          onPick={(value) => dispatch({ type: 'storage', value })}
        />
        <SegRow
          label="measure"
          act="measure"
          opts={MEASURE}
          cur={state.measure}
          flex
          pad="4px 2px"
          fs="10.5px"
          onPick={(value) => dispatch({ type: 'measure', value })}
        />
        <SelectRow
          label="prices"
          act="prices"
          opts={PRICES}
          cur={state.prices ?? PRICE_SHEETS[0].id}
          onPick={(value) => dispatch({ type: 'prices', value })}
        />
        {/* Three labels in a 300px column, hence the tighter padding and the
            half-pixel-smaller face — the original's own numbers. */}
        {isTable && (
          <SegRow
            label="cells"
            act="cells"
            opts={cells}
            cur={state.valueMode}
            flex
            pad="4px 2px"
            fs="10.5px"
            onPick={(value) => dispatch({ type: 'cells', value })}
          />
        )}
        {isCharts && (
          <SegRow
            label="scale"
            act="scale"
            opts={SCALE}
            cur={state.scale}
            flex
            onPick={(value) => dispatch({ type: 'scale', value })}
          />
        )}
      </div>
    </Panel>
  );
}
