/* The charts view behind the Charts tab. ui/index.html:678-761 (`renderCharts`).

   Same panel as the results table, same head, same ⛶ button — what changes is
   the body: the engine legend, the cold and hot rankings under the selected
   measure, the per-query column chart, and the horizontal bar lists for the
   scalars a benchmark row also carries (load time, local disk, bucket, the
   load's disk writes, request cost, engine start, storage and first-month
   cost). The
   rankings order engines the way the table's default order does: queries
   supported, then answered, then the geomean. Everything is a function of the
   engines the sidebar left visible and the queries the category filter left
   visible, so the charts and the table always describe the same selection.

   Two things this component does NOT own, and did not own in the standalone:

     - the Log/Linear switch. It is a `segRow` in the sidebar's config panel
       (ui/index.html:502), rendered only while the Charts tab is up, and it
       dispatches `{type:'scale'}`. This widget is the consumer of `state.scale`
       — both branches of it are here, and nothing else on the page reads the
       field.
     - the Table/Charts switch itself (ui/index.html:499), which is why there is
       no tab bar in this file: `BenchPage` picks the widget.

   Colours come from `engineColor`, never from the palette directly, so an
   engine is the same colour in the legend, the columns, the bars, the
   participants list and the table.  */

import { useState, type Dispatch, type ReactNode } from 'react';
import { NQ, engineColor, rowsIn, type EngineRow } from '../../entities/results';
import { priceSheet } from '../../shared/config/prices';
import { MEASURE_TEXT, fmtBytes, fmtMeasure, fmtSec, fmtUsd } from '../../shared/lib/format';
import { combinedRanking, runRanking } from '../../shared/lib/ranking';
import { isLocal } from '../../shared/lib/rows';
import { engineStart, firstMonthCost, loadWrites, queryCost, storageCost } from '../../shared/lib/summary';
import type { BenchAction, BenchState, Measure, Metric } from '../../shared/model';
import { MaxButton, Panel } from '../../shared/ui';
import { BarRows, HBars, type HBarsProps, type Hover } from './HBars';
import { QueryLatencyChart } from './QueryLatencyChart';

/** Lists side by side, as many as fit, each at least wide enough for its texts. */
const GRID = 'repeat(auto-fill, minmax(420px, 1fr))';

/** One titled bar list. */
function Titled({ title, sub, rank, children }: { title: string; sub: string; rank?: string; children: ReactNode }) {
  return (
    <div data-rank={rank}>
      <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2 }}>{title}</div>
      <div style={{ fontSize: 11, color: 'var(--mut)', marginBottom: 8 }}>{sub}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>{children}</div>
    </div>
  );
}

function BarList({ title, sub, ...bars }: { title: string; sub: string } & HBarsProps & Partial<Hover>) {
  return (
    <Titled title={title} sub={sub}>
      <HBars {...bars} />
    </Titled>
  );
}

const RUNS: readonly Metric[] = ['cold', 'hot'];

/** What one restart before a cold try is worth under each measure. */
const START_SUB: Record<Measure, string> = {
  time: 'seconds per restart before a cold try: stop, cache drop, start until the first answer',
  requests: 'store requests per restart before a cold try',
  read: 'bytes per restart before a cold try: from the bucket for s3 engines, the disk for local ones',
  cost: '$ per 1,000 restarts before cold tries',
};

export interface ChartsPanelProps {
  /** The resolved dataset — `curDataset(state.dataset, DATASETS)`. */
  ds: string;
  /** Visible engines, in column order — `orderedVisible(...)`. */
  engines: EngineRow[];
  /** Visible query ids — `visibleQIDS(state.activeQTasks)`. */
  ids: readonly string[];
  state: BenchState;
  dispatch: Dispatch<BenchAction>;
}

export function ChartsPanel({ ds, engines, ids, state, dispatch }: ChartsPanelProps): ReactNode {
  const log = state.scale === 'log';

  /* ui/index.html:734-737. The same three lines open `renderTable` (:666-668);
     they are duplicated there in the standalone too, and copying them is the
     smaller sin — the string is a caption, not a model. */
  const shown = engines.length;
  const total = rowsIn(ds, state.storage).length;
  const vqN = ids.length;
  const metaText = `${ds} · ${shown === total ? total + ' engines' : shown + ' of ' + total + ' engines'} · ${vqN === NQ ? NQ + ' queries' : vqN + ' of ' + NQ + ' queries'} × 3 runs`;
  const text = MEASURE_TEXT[state.measure];
  const timed = state.measure === 'time';
  const caption = `${metaText} · ${state.metric} run${timed ? '' : ' · ' + text.label} · ${state.scale} scale`;
  const sub = timed
    ? 'seconds · lower is better · 0.000 = sub-ms'
    : `${text.unit}${
        state.measure === 'cost' ? ` at ${priceSheet(state.prices).label} prices` : ''
      } · lower is better`;
  /* An s3 engine's data is in the bucket, and its local disk holds what it
     keeps beside it: two bars, the second only when an engine on screen has one. */
  const bucket = engines.some((e) => !isLocal(e) && typeof e.object_size === 'number');
  /* What object storage costs, when an engine on screen has its requests counted. */
  const counted = engines.some((e) => !!e.s3?.length);
  const sheet = priceSheet(state.prices);
  const startOf = (r: EngineRow) => {
    const v = engineStart(r, sheet, state.measure);
    return typeof v === 'number' ? v : null;
  };
  const started = engines.some((e) => startOf(e) !== null);
  const written = engines.some((e) => loadWrites(e) !== null);
  const [hover, setHover] = useState<string | null>(null);
  const hovering = { hover, onHover: setHover };

  return (
    <Panel grow style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      <div className="ph" style={{ padding: '6px 12px' }}>
        <span className="pr">&gt;</span>
        <span className="pt">charts</span>
        <span className="note" style={{ marginLeft: 'auto', fontSize: 11 }}>
          {caption}
        </span>
        <MaxButton state={state} dispatch={dispatch} />
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '12px 14px' }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
          {engines.map((e) => (
            <span
              key={e.system}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                color: 'var(--mut)',
              }}
            >
              <span className="swatch" style={{ background: engineColor(e.system) }} />
              {e.system}
            </span>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 24, marginBottom: 18 }}>
          {RUNS.map((metric) => (
            <Titled
              key={metric}
              rank={metric}
              title={`${metric} run`}
              sub={`geomean of per-query ${text.label} ratios to the best${
                state.measure === 'cost' ? ` at ${priceSheet(state.prices).label} prices` : ''
              } · a query not answered counts as ${state.measure === 'time' ? 'at least 600 s' : 'twice the worst'} · lower is better · answered`}
            >
              <BarRows
                log={log}
                {...hovering}
                items={runRanking(engines, ids, { metric, measure: state.measure, prices: state.prices })}
              />
            </Titled>
          ))}
          <Titled
            rank="combined"
            title="combined"
            sub="60% hot, 20% cold, 10% load time, 10% size, by time · ClickBench's weights · lower is better"
          >
            <BarRows log={log} {...hovering} items={combinedRanking(engines, ids, state.prices)} />
          </Titled>
        </div>

        <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2 }}>
          per-query {text.label}
        </div>
        <div style={{ fontSize: 11, color: 'var(--mut)', marginBottom: 8 }}>{sub}</div>
        <QueryLatencyChart engines={engines} ids={ids} opts={state} log={log} highlight={hover} />

        <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 24, marginTop: 18 }}>
          <BarList
            title="load time"
            sub="seconds to ingest + index · lower is better"
            engines={engines}
            log={log}
            {...hovering}
            valueOf={(r) => r.load_time}
            fmt={(v) => fmtSec(v) + ' s'}
          />
          <BarList
            title="local disk"
            sub="data + index on the engine's own disk · lower is better"
            engines={engines}
            log={log}
            {...hovering}
            valueOf={(r) => r.data_size}
            fmt={(v) => fmtBytes(v)}
          />
          {bucket && (
            <BarList
              title="bucket"
              sub="data + index in object storage · lower is better"
              engines={engines}
              log={log}
              {...hovering}
              valueOf={(r) => (isLocal(r) ? null : r.object_size)}
              fmt={(v) => fmtBytes(v)}
            />
          )}
          {written && (
            <BarList
              title="load disk writes"
              sub="bytes the engine wrote to its own disk while loading and settling · lower is better"
              engines={engines}
              log={log}
              {...hovering}
              valueOf={loadWrites}
              fmt={(v) => fmtBytes(v)}
            />
          )}
          {counted && (
            <BarList
              title="request cost"
              sub={`$ per 1,000 cold queries, mean over the queries answered, at ${sheet.label} prices · lower is better`}
              engines={engines}
              log={log}
              {...hovering}
              valueOf={(r) => queryCost(r, ids, sheet)}
              fmt={fmtUsd}
            />
          )}
          {started && (
            <BarList
              title="engine start"
              sub={`${START_SUB[state.measure]}${
                state.measure === 'cost' ? `, at ${sheet.label} prices` : ''
              } · lower is better`}
              engines={engines}
              log={log}
              {...hovering}
              valueOf={startOf}
              fmt={(v) => fmtMeasure(state.measure, v, 'sec')}
            />
          )}
          {counted && (
            <BarList
              title="storage $/month"
              sub={`local disk at ${sheet.local_disk.name} prices, plus the bucket for s3 engines · lower is better`}
              engines={engines}
              log={log}
              {...hovering}
              valueOf={(r) => storageCost(r, sheet)}
              fmt={fmtUsd}
            />
          )}
          {counted && (
            <BarList
              title="total, first month"
              sub={`a month of storage + the load and settle requests + one engine start + 1,000 cold queries, at ${sheet.label} prices · lower is better`}
              engines={engines}
              log={log}
              {...hovering}
              valueOf={(r) => firstMonthCost(r, sheet)}
              fmt={fmtUsd}
            />
          )}
        </div>
      </div>
    </Panel>
  );
}
