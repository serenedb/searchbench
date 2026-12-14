# SearchBench / SereneDB engine

Runs the official SereneDB Docker image (`serenedb/serenedb:26.12.1`), or the
serened binary `SERENED_BIN` names. Prereqs: `psql`, `jq`, and `docker` unless
`SERENED_BIN` is set.

`create.sql` uses the table DDL of SereneDB after 5de5ec020 (no
`storage = 'search'`, `VACUUM (FLUSH_TABLE)`), and s3 storage needs tablespaces
on object stores (45b6d2f19): 26.12.1 has both.

`SEARCHBENCH_DATA_DIR` is the root data dir; the driver roots each scale
under `.../<dataset>/` and the download step materializes the parquet there
(full parts for real scales, a sliced part_000.parquet for smoke).

```bash
# Full benchmark (otel_logs_1b) — --index does download + load + index build
SEARCHBENCH_DATA_DIR=/path/to/data ./benchmark.sh --index
# -> results/serenedb_otel_logs_1b.json

# Smoke (1M rows, sliced + streamed by the download step in seconds)
SEARCHBENCH_DATA_DIR=/path/to/data SEARCHBENCH_DATASET=otel_logs_1m ./benchmark.sh --index
```

`--index` (or `SEARCHBENCH_INDEX=1`) triggers the download + load + index
build; omit it to re-run queries only against an already-loaded engine.

The container runs with `--network host` (native latency); the corpus is
identity-mounted read-only so `create.sql`'s `read_parquet` resolves inside it.

After the load, `./settle` turns background compaction off, as ClickHouse's
`./load` stops its merges, and waits until the compaction, cleanup and uploads
already running have drained: the queries run against the segments the load
left, with no compaction beside them, and the sizes are taken at rest.

With `SEARCHBENCH_STORAGE=s3` (see the top-level README) the table goes to a
tablespace on the driver's bucket prefix (`s3.sql`, the keys in a persistent
secret), on a server of its own: port 5498, `serened_data_s3/`. The server's
copies of object-store blocks, which a restart keeps
(`temp/external_file_cache/`), are capped at `SEARCHBENCH_S3_CACHE_GIB` and
deleted before every cold try.

## Version history

Measured on `otel_logs_100m` (100M rows). The load records of every scale are
in [`results/load/`](results/load): on 26.12.1, `otel_logs_1b` takes 9x the
load time and 10x the size on disk, `otel_logs_10b` 83x and 101x.

| version | measured | 92/92 hot | load | on disk |
|---|---|---:|---:|---:|
| 26.07.5 | 2026-07-29 | 3.26s | 49.8s | 11.23G |
| 26.07.5 | 2026-08-14 | 4.21s | 52.3s | 11.23G |
| 26.08.1 | 2026-08-14 | 4.09s | 54.0s | 11.22G |
| **26.09.0** | **2026-09-07** | **3.30s** | **56.6s** | **12.00G** |

The 26.09.0 row is not comparable with the rows above it: it is the first
measured on a search table (create.sql) rather than an index over a view of
read_parquet (now create_view.sql), and it ran on a different data disk
(pd-SSD rather than pd-balanced). Schema, version and hardware all move at
once, so the 4.09s -> 3.30s gap cannot be attributed to any one of them.

**Compare versions only within a measurement day.** 26.07.5 measures 3.26s in
July and 4.21s today on the same box and corpus — a 29% spread from environment
drift alone. Read against the July figure, 26.08.1 looks like a 25% regression;
read against a same-day 26.07.5 baseline it is **~4% faster**, improving in
every task category (top_k -22%, recent -10%, count -8%, join -4%, group_by
-3%). Run-to-run spread within a day is 5ms over four runs, so the same-day
comparison is the trustworthy one.

## Known intentional divergence from Elasticsearch

Q24 (`ts_levenshtein('connection', 2)` AND `ts_starts_with('conn')`) returns
1,340,425 against Elasticsearch's 1,340,428. This is a deliberate behaviour
change in SereneDB, not a defect, and it is **not** version-specific — 26.07.5
and 26.08.1 both return 1,340,425. Q22 and Q23, the same fuzzy term without the
prefix clause, match Elasticsearch exactly. Automated count comparisons will
flag this one query; it is expected.

## Env

| Var | Default | Meaning |
|---|---|---|
| `SERENED_IMAGE` | `serenedb/serenedb:26.12.1` | image |
| `SERENED_BIN` | — | run this serened binary instead of the image; its log and pid go next to the data dir |
| `SERENED_CONTAINER` | `searchbench-serenedb` (s3: `searchbench-serenedb-s3`, s3 remote: `searchbench-serenedb-s3-remote`) | container |
| `SERENED_DATA_DIR` | `serenedb/serened_data` (s3: `serened_data_s3`, s3 remote: `serened_data_s3_remote`) | data dir (docker: bind-mounted at `/var/lib/serenedb`); wiped by `./install` |
| `PGPORT` | `5499` (s3: `5498`, s3 remote: `5497`) | pg-wire host port |

The values in parentheses are fixed: the variables set the local server only,
so an s3 run never loads into it.

Schema + indexed expression in [`create.sql`](create.sql);
workload in [`queries.sql`](queries.sql).
