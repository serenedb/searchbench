# SearchBench

A benchmark for full-text search engines on log-shaped data.

The workload is 92 queries (Q01–Q92): Q01–Q83 cover search and
aggregation, Q84–Q92 cover joins. Queries derived from
[TextBench](https://github.com/ClickHouse/TextBench) (Apache-2.0) let rows
compare against TextBench's leaderboard, and the added BM25-scored top-K
queries cover a regime TextBench skips.

The runner shape follows
[ClickBench](https://github.com/ClickHouse/ClickBench): each engine
implements `./install`, `./start`, `./stop`, `./check`, `./load`,
`./query`, `./data-dirs`; the shared `lib/benchmark.sh` orchestrates.

## Results page

The React UI in `frontend/` is shared with SereneDB Playground. Engine adapters
and `lib/` remain at the repository root. Results are assembled into the committed
`frontend/results.json`; there is no separate `data/` directory.

**View without installing anything:** open `frontend/index.html` in a browser.
The committed HTML contains its JavaScript, styles, fonts and a snapshot of the
JSON, so it works offline by double-clicking the file.

**Develop or rebuild** (Node.js 22+, npm):

```bash
git clone --recurse-submodules https://github.com/serenedb/searchbench.git
cd searchbench/frontend
# In an existing checkout: git submodule update --init --recursive
npm ci
npm run dev                 # standalone SearchBench from frontend/results.json
npm run build               # regenerate the self-contained frontend/index.html
npm run typecheck
npm test
```

The dev server uses the React sources, including live changes to `results.json`.
The generated HTML is a snapshot: editing JSON alone does not change an already
built page. After new benchmark runs, use the executable script (Bash and jq):

```bash
./build_results             # engine results -> frontend/results.json
npm run build              # JSON + React UI -> frontend/index.html
```

Commit both `frontend/results.json` and `frontend/index.html` when publishing
updated results. `build_results` is a shell script, not an npm command. The
legacy `ui/` directory remains unchanged for now and can be removed separately.

See [frontend/README.md](frontend/README.md) for embedding and build details.

## Run

```bash
cd <engine>
# --index downloads the corpus, loads it, builds the index, then queries.
SEARCHBENCH_DATA_DIR=/path/to/data ./benchmark.sh --index
# -> results/<engine>_otel_logs_1b.json

# Omit --index to re-run queries only against the already-loaded engine.
SEARCHBENCH_DATA_DIR=/path/to/data ./benchmark.sh
```

`SEARCHBENCH_DATA_DIR` (required, no default) is a **root** directory for
corpus data. Each scale gets its own subdirectory under it
(`.../<dataset>/part_*.parquet`), so a smoke slice never clobbers a full
part and scales never share files. The shared download step
(`lib/download-otel-logs`) is the one place that materializes parquet on
disk; every engine's `./load` then reads `part_*.parquet` from there.
Each engine's `README.md` lists its other required env vars.

## Adding an engine

Create `<engine>/` with an executable script per verb the driver calls, plus a
`benchmark.sh` that sets the engine identity and hands off to the shared driver:

```bash
# <engine>/benchmark.sh
export ENGINE_NAME="MyEngine"
export ENGINE_TAGS='["Tag1","Tag2"]'
export SEARCHBENCH_QUERIES="${SEARCHBENCH_QUERIES:-queries.sql}"  # or queries.dsl
exec ../lib/benchmark.sh "$@"
```

Required scripts (run from the engine dir; non-zero exit = failure):

| Script | Contract |
|---|---|
| `install` | pull image / check deps; wipe stale datadir |
| `start` / `stop` | bring the engine up / down (idempotent) |
| `check` | exit 0 once the engine answers a trivial query |
| `load` | ingest `$SEARCHBENCH_DATA_DIR/part_*.parquet`, build the index |
| `query` | one query on stdin → rows on stdout; **last stderr line = elapsed seconds**; optional `SEARCHBENCH_ROWS=<n>` on stderr |
| `data-dirs` | print the host directories holding all of the engine's state, one per line (data, indexes, WAL, metadata, the caches it keeps on disk; not its log output); the driver measures them |
| `queries.sql` \| `queries.dsl` | the 92 `-- QNN task=…`-tagged queries, in result-row order |

Optional:

| Script | Contract |
|---|---|
| `version` | print the engine version, recorded in results |
| `settle` | stop the merging or compaction the engine would keep doing after `./load` (unless `./load` did) and return once the work already running (uploads, cleanup) is over, so the queries run on the layout the load left with nothing beside them; timed as `settle_time`, apart from `load_time` |
| `drop-local-copies` | required for s3 storage: with the engine stopped, delete its local copies of object-store data, so the next try reads the store |
| `container` | print the name of the docker container the engine runs in; the driver then records its CPU time, disk I/O and memory per load, settle and query try |
| `watch-load` | live load progress |
| `data-size` | print on-disk bytes; the older per-adapter measure, used only by adapters without `data-dirs` |

Easiest start: copy an existing adapter (e.g. `postgres/`) and adapt it.

## S3 storage

`SEARCHBENCH_STORAGE=s3 ./benchmark.sh --index` runs an engine with its data in
an S3 bucket, for adapters whose `benchmark.sh` exports
`SEARCHBENCH_S3_SUPPORTED=yes` (ClickHouse, OpenSearch, SereneDB). The driver
hands the adapter the store and a prefix of its own,
`searchbench/<engine>/<dataset>/<build or default>`, in
`SEARCHBENCH_S3_ENDPOINT`, `_REGION`, `_BUCKET`, `_PREFIX`, `_ACCESS_KEY_ID`,
`_SECRET_ACCESS_KEY` and `_URL_STYLE` (path style only), wipes the prefix before
an `--index` run, and lets the engine keep at most `SEARCHBENCH_S3_CACHE_GIB`
(default 64) of its data in a local cache.

Without `SEARCHBENCH_S3_ENDPOINT`, the store is the box's MinIO, which
`lib/s3/minio` installs (Pigsty's maintained fork, checksum-verified), starts
on `127.0.0.1:9310` and keeps running with its data and keys in `.minio/`, so a
query-only run finds what the `--index` run loaded: the column is
`<Engine> (s3 local)`, the results `<engine>_s3-local_<dataset>.json`. With
`SEARCHBENCH_S3_ENDPOINT` (`scheme://host[:port]`), `SEARCHBENCH_S3_BUCKET` and
the two keys in the environment, the store is that one, AWS S3, Google Cloud
Storage through its XML API with an HMAC key, or any S3-compatible store: the
column is `<Engine> (s3 remote)`. Keep the keys out of every file the repository
tracks. Each storage runs a server of the engine's own, with its own container,
ports and data directory, so the local, s3 local and s3 remote runs of an
engine never share state.

On the box's MinIO, every request the engine makes to the store is counted from
the store's own request log, by type (GET, PUT, POST, DELETE, LIST, HEAD, other)
with the bytes sent to and read from the store: for the load and the settle in
the load record (`s3_load`, `s3_settle`), and per query in the results (`s3`:
the engine's start, each try, and the rest of the query's span until the next
restart). A request counts when it is under the run's prefix, so other runs on
the same bucket stay out. A remote store's requests are not counted; the rest of
its runs is recorded as on MinIO. The bucket's bytes and objects after the
settle are `object_size` and `object_count`. An s3 engine restarts before every
query at every scale, and its local copies are dropped while it is stopped:
dropping the page cache does not touch what the engine itself keeps.

The driver checks the log against MinIO's own count of the requests it served
and warns when entries are missing; `lib/s3/test_minio_audit.py` checks that the
log keeps up with a burst of requests faster than any engine's load.

## Smoke mode

`SEARCHBENCH_DATASET=otel_logs_1m ./benchmark.sh --index` (with
`SEARCHBENCH_DATA_DIR` set) slices the first 1M rows of `part_000.parquet`
into `$SEARCHBENCH_DATA_DIR/otel_logs_1m/` and runs in seconds — the
slice/download happens only under `--index`. The slice is streamed
row-group-by-row-group over HTTPS
(`lib/slice_parquet.py`), so only ~50 MB is fetched — not the full ~40 GB
part. Smoke scales: `otel_logs_100k`, `otel_logs_1m`, `otel_logs_10m`, `otel_logs_100m`. Use
it to validate an adapter against a freshly-built engine binary before a
real run.

## Methodology

- 3 tries per query: `[cold, hot, hot]`. Real datasets restart the
  engine + `drop_caches` between queries; smoke mode keeps the engine
  warm.
- **Client round-trip timing**: each `./query` reports its own request→response
  time on its last stderr line (psql `\timing` for the Postgres-wire engines,
  curl `%{time_total}` for the HTTP engines) — the driver records that. It
  excludes the per-query client spawn/connect overhead.
- `load_time` and `data_size` are reported separately, measured by
  `lib/benchmark.sh` around each engine's `./load` (synchronous; live
  progress goes to an optional `./watch-load` sidecar in a second
  terminal). `data_size` is `du` of every directory the adapter's
  `./data-dirs` names, after `./settle`: all the engine keeps, nothing left
  out (`size_rule: "du"` in the load record; `"adapter"` for the older
  per-adapter `./data-size`).
- No cross-engine correctness validation.

## Hardware

All published results were measured on the same machine class:

| | |
|---|---|
| Instance | GCP `n2-standard-32` |
| CPU | 32 vCPUs (16 physical cores × 2 hyperthreads) |
| RAM | 128 GB |
| Disk | 3 TB `pd-ssd` |
| OS | Ubuntu 24.04 |

Each engine runs alone on the VM and may use all of its CPUs and memory.

## License

Apache-2.0. OTel-logs corpus + TextBench-derived queries (Apache-2.0);
per-engine adapter contract patterned after ClickBench. See [NOTICE](NOTICE).
