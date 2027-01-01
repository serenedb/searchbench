# SearchBench / LynxDB

Run all 92 SQL queries against [LynxDB](https://lynxdb.org/) from the
`lynxdb/` directory. The adapter installs the standalone 27.1.1.16 release
for Linux or macOS on x86-64 or arm64 and verifies its SHA-256 checksum.

Use Bash 4+, `curl`, `jq`, `ps`, `tar`, `sha256sum` and `timeout`. The
[shared downloader](../lib/download-otel-logs) uses Python 3 with
`pyarrow` and `requests` for smoke datasets and `wget` for full datasets.

```bash
export SEARCHBENCH_DATA_DIR=/path/to/data

# Smoke test on one million rows
SEARCHBENCH_DATASET=otel_logs_1m ./benchmark.sh --index

# Load the default one billion rows, then repeat just the queries
./benchmark.sh --index
./benchmark.sh
```

Each `--index` run replaces `./lynxdb-data/`. Query-only runs require
`SEARCHBENCH_DATASET` to match the last successful load.
The driver writes timings to `results/lynxdb_<dataset>.json` and the load
record to `results/load/<dataset>.json`.

Set `LX_BINARY` to an existing LynxDB executable to copy it instead of
downloading a release. The server listens on `127.0.0.1:3100`. Set
`LX_PORT` to change the port.

## Storage and queries

`lynxdb load` reads `part_*.parquet` directly from the dataset directory.
The `otel_logs` index sorts by `ServiceName` and uses the default word
index. The loader waits for the import to finish and checks the SQL row
count against the requested scale. `data-size` reports the bytes in active
parts, including the text index.

[lynxdb.yaml](lynxdb.yaml) disables retention so the historical corpus
survives restarts and disables the query result cache. [queries.sql](queries.sql)
uses `_time` for nanosecond time filters, ordering and minute buckets,
and projects the original `Timestamp`. Q33 to Q53 rank by BM25. Q84 to Q92
use `EXISTS` to count distinct traces across services.

Each query makes one `POST /api/v1/sql` request. The driver records curl's
`time_total` in seconds. Asynchronous or truncated responses fail the try.
