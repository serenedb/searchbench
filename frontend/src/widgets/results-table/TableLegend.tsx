/* The strip under the grid — ui/index.html:656-664.

   Four swatches off the same `ratioBg` ramp the cells are painted with (1×, 2×,
   5×, 10×+), the black timeout swatch, and one sentence of footnote naming the
   run mode, the unit the cells are in, and every gesture the table answers to.

   The swatch colours are computed, not written down: `ratioBg(2)` here is the
   same call the cell makes, so the legend cannot drift from the scale. The
   timeout swatch is the literal `#000` the cell uses; its label names no cap,
   since each run records its own and a cell's tooltip states it.

   The repeated `display:inline-flex;align-items:center;gap:4px` was written out
   five times in the template literal; here it is one object used five times,
   which serialises to the identical `style` attribute. */

import type { CSSProperties, ReactNode } from 'react';
import { priceSheet } from '../../shared/config/prices';
import { MEASURE_TEXT, ratioBg } from '../../shared/lib/format';
import { DEFAULT_SORT_ROW, type Measure, type Metric, type ValueMode } from '../../shared/model';

export interface TableLegendProps {
  metric: Metric;
  measure: Measure;
  /** `state.prices` — named when the cells are dollars. */
  prices: string | null;
  valueMode: ValueMode;
  /** `state.sortRow` — the default order is the one that needs explaining. */
  sortRow: string;
  /** Whether an engine on screen has its object-store requests counted. */
  counted: boolean;
}

/** ui/index.html:658 — repeated verbatim on each of the five swatch items. */
const item: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4 };

export function TableLegend({
  metric,
  measure,
  prices,
  valueMode,
  sortRow,
  counted,
}: TableLegendProps): ReactNode {
  /* Named only under the default order: every other order names itself, with
     the ▲ on the row label or the engine header it was clicked from, and this
     one has no row to put a mark on. Trailing separator, so it drops out of
     the sentence cleanly when a row sort is active. */
  const order =
    sortRow === DEFAULT_SORT_ROW
      ? 'engines by queries supported, then finished, then geomean · '
      : '';
  const text = MEASURE_TEXT[measure];
  const unit =
    valueMode === 'relative'
      ? `ratio to ${text.best}`
      : measure !== 'time'
        ? text.unit
        : valueMode === 'ms'
          ? 'absolute milliseconds'
          : 'absolute seconds';
  /* Requests and cost only exist on object storage; a local engine's "n/a"
     is the answer, said once here rather than in every cell. */
  const scope =
    measure === 'requests' || measure === 'cost' ? 'n/a = local storage, no requests · ' : '';
  const sheet = measure === 'cost' ? `${priceSheet(prices).label} prices · ` : '';

  return (
    <div className="legend">
      <span style={item}>
        <span className="sw" style={{ background: ratioBg(1) }} />
        {text.best}
      </span>
      <span style={item}>
        <span className="sw" style={{ background: ratioBg(2) }} />
        2×
      </span>
      <span style={item}>
        <span className="sw" style={{ background: ratioBg(5) }} />
        5×
      </span>
      <span style={item}>
        <span className="sw" style={{ background: ratioBg(10) }} />
        10×+
      </span>
      <span style={item}>
        <span className="sw" style={{ background: '#000' }} />💀 timed out (killed at its run's cap)
      </span>
      <span>
        {metric} run · {unit} · {sheet}
        {scope}
        {order}
        {counted
          ? 'click a cell for its query and its S3 requests by operation, a Load, Settle or Engine start cell for theirs'
          : 'click a cell for its query'}{' '}
        · click a row label or engine header to sort · drag a column to reorder
      </span>
    </div>
  );
}
