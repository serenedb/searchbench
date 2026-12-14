# SearchBench frontend

The React UI exports `ProductApp` through `@searchbench/frontend`. It has two
entry points and one set of components:

- `src/standalone.tsx` supplies `results.json`, mounts React and owns the theme.
- `src/index.ts` exports the product for a host such as SereneDB Playground.
  It does not import the standalone JSON or mount a second React root.

All npm configuration, dependencies and commands live in `frontend/`. The
design-kit submodule is pinned at `frontend/deps/serene-design`.

```bash
git submodule update --init --recursive
cd frontend
npm ci
npm run dev
npm run build
```

`dev.html` is Vite's development entry. The dev server also serves it at `/`
and `/index.html`, so development never displays an old committed build.

`npm run build` creates **one self-contained `frontend/index.html`**, including
JS, CSS, fonts and the current `frontend/results.json`. Commit the HTML. It can
be opened with a double click, copied by itself, or hosted as a static page.
No CDN, module fetch or JSON fetch is needed to render it. URL filters and the
theme toggle work in both modes.

## Stable embed links

Use `?dataset=otel_logs_100m&include=SereneDB,ArangoDB&theme=dark` to pin the
engines in an embed. `include` matches exact `system` names, takes precedence
over legacy `hidden` exclusions, and stays an allowlist when the URL is
canonicalized to `?s=` (packed key `i`). New engines are excluded automatically.
An empty or unknown-only list shows no engines. Legacy `hidden` / packed `h`
links still work. Pin `theme=light` or `theme=dark` explicitly in each themed
iframe; an omitted theme uses the visitor's saved preference.

## Storage, measures and prices

An engine run on object storage is a column of its own (`storage` in its
results: `s3-local` for the benchmark box's MinIO, `s3-remote` for a cloud
bucket; rows without it are `local`). The config panel's **storage** switch
shows one storage, or all of them with each engine's storages side by side.
**measure** turns the cells, their colours and ratios, the ranking and the
charts from seconds into object-store requests, bytes read from storage, or
request dollars per 1,000 queries. A cell counts its try alone: the engine
restart before a cold try is the **Engine start** row's, the mean restart under
the same measure (its seconds come from the results' optional `start_time`).
**Load disk writes** is what the load and the settle wrote to the engine's own
disk, from its container's counters: an engine that builds its index locally
before it uploads it shows it there, however small the disk it keeps. **Total,
first month** adds a month of storage (local disk and bucket), the load's and
the settle's requests, one engine start and 1,000 cold queries at the run's mean
cold try, at the selected prices; a local engine pays for its disk only, and an
engine whose requests were not counted has no total.
The query panel breaks the selected query down by window and by S3 operation,
each with its billing class, for every engine on screen; a Load, Settle or
Engine start cell of an s3 engine opens the same table for that part of the
run, beside the query run's total and the requests the store served but never
logged (`s3_unlogged`). **prices** is a dropdown of the sheets in
`src/shared/config/prices.json`, every number with the page it was read from and
the date; a sheet added there is a new option. Dollars are computed with the
selected sheet, a MinIO run's too.

Links carry all three: `?storage=all&measure=cost&prices=gcs` (storage `local`,
`s3-local`, `s3-remote`, `all`; measure `time`, `requests`, `read`, `cost`;
prices `aws`, `gcs`). A link without them opens the local time view.

## Charts

The charts view opens with three rankings, best first, scored the way
ClickBench's summary is:

- **cold run** and **hot run**, under the selected measure: the geomean of an
  engine's per-query ratios to the best answer, 10 ms (ten of the measure's
  unit) added to both sides, over the visible queries some engine answered. A
  query the engine did not answer (unsupported, failed, killed at the cap, not
  recorded) counts at twice the larger of 300 s and the engine's slowest answer
  in the run, ClickBench's rule; the other measures have no 300 s, so there it
  counts at twice the largest answer any engine gave the visible queries, and at
  least ten of the measure's unit. An engine with no number under the measure
  is left out. The bar reads the score and the visible queries answered; the
  tooltip names the ones run but not answered and the ones not supported. The
  table's Geomean row keeps leaving unanswered queries out.
- **combined**, by time: 60% hot, 20% cold, 10% load time and 10% size (local
  disk plus bucket), each as its ratio to the best; the weight of a part an
  engine lacks goes to the rest.

Each ranking row names the engine's version and run date, and its name links
to the results file it was built from. The per-query chart follows, then load
time, local disk, bucket and the load's disk writes, smallest first, each value
with its ratio to the best; the engine start, one restart before a cold try
under the selected measure; and with an s3 engine on screen also the request
cost (dollars per 1,000 cold queries, the mean over the queries answered),
storage per month (local disk, plus the bucket for s3 engines) and the first
month's total. Pointing at an engine in any list fades the others in every list
and in the per-query chart.

## Refresh results

With Bash and jq installed, run `./frontend/build_results` from the repository
root (or `./build_results` from this directory). It reads `../<engine>/results/`
and writes `results.json` atomically, using the same query selection as the
original assembler on main. Then run `npm run build` in
`frontend/` and commit the JSON and HTML together. The script does not run benchmarks.

## Playground integration

The host provides results before dynamically importing the product:

```ts
const { provideResults } = await import('@searchbench/frontend/results');
provideResults(rows);
const { ProductApp } = await import('@searchbench/frontend');
```

The host supplies `ThemeProvider` and its React Router context. Inside that
context, header links use the host router; standalone links use ordinary anchors
and absolute service URLs. There is no dependency on `@playground/web-kit`.

After this PR is approved, `products/searchbench` can become a submodule. The
playground's data-copy plugin and Docker/ignore rules must then read
`products/searchbench/frontend/results.json` instead of `data/results.json`.
Its `web` build continues importing the frontend's source export. Keep any
private benchmark variants in the host, separate from this public snapshot.

## Checks

From `frontend/`:

```bash
npm run typecheck
npx playwright install chromium   # once, for browser checks
npm test
```

Tests exercise result assembly, failure handling, the URL codec, the measure
arithmetic, the committed HTML opened over `file://` with the network disabled,
and a page built in memory from synthetic storage rows (with the design kit
stubbed, so it runs without the submodule). Rebuild before running the committed
HTML's test after changing source or results.
