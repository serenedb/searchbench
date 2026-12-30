# SearchBench / Apache Solr engine

All 92 queries (Q01-Q92, aligned with `serenedb`), as JSON Request API bodies.
The joins (Q84-Q92) are one request each: the left side as the query, a
`{!join}` filter on `TraceId` (`method=topLevelDV`), and `unique(TraceId)`.

## Run

Docker is the only supported backend:
```bash
SEARCHBENCH_DATA_DIR=/path/to/data SEARCHBENCH_DATASET=otel_logs_100k ./benchmark.sh --index
# -> results/solr_otel_logs_100k.json
```

`--index` triggers the corpus download + load + index build; omit it to
re-run queries only. `SEARCHBENCH_DATA_DIR` (required, no default) is the
root data directory.

Prerequisites: `python3` with `pyarrow`/`requests`, `jq`, `curl`, `docker`.

## Env

| Var | Default | Meaning |
|---|---|---|
| `SOLR_PORT` | `8983` | HTTP port |
| `SOLR_HEAP` | `30g` | JVM heap |
| `SOLR_IMAGE` | `solr:10.1.0` | image |
| `SOLR_CONTAINER` | `searchbench-solr` | container |
| `SOLR_SEARCH_THREADS` | `-1` (all CPUs) | threads for searching segments |
| `SOLR_LOAD_PROCESSES` | half the CPUs | loader processes |

The index lives in the container; `./install` removes it, `./stop` keeps it.

The corpus goes into one core, which holds at most 2.1 billion documents:
`otel_logs_1b` and the smaller slices are supported, 10b and above are not.

## Notes

- Schema and configuration are in [`config/`](config/). The tokenizer splits on
  whitespace, punctuation and symbols and lowercases, as in the OpenSearch
  adapter, and the index has the same sort order: `ServiceName`, `Timestamp`.
- Queries run with `multiThreaded=true` over `SOLR_SEARCH_THREADS` threads.
- `Timestamp` keeps milliseconds; the source has nanoseconds.
- Counts are exact. Top-k and recent-log queries count hits up to 10,000
  (`minExactCount`), as OpenSearch does by default.
- Filter, query result and document caches are not configured.
- `@END@` in the per-minute queries is replaced by `./query` with the end of
  the corpus for `SEARCHBENCH_DATASET`.
