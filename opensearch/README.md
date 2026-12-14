# SearchBench / OpenSearch engine

ES-API-compatible fork of Elasticsearch. Single-pass adapter: of the 92
queries (Q01–Q92, aligned 1:1 with `serenedb`), 83 are native DSL
`_search` bodies and the 9 join queries map to NULL (OpenSearch has no
self-join and no ES|QL).

## Run

Docker is the only supported backend:
```bash
SEARCHBENCH_DATA_DIR=/path/to/data SEARCHBENCH_DATASET=otel_logs_100k ./benchmark.sh --index
# -> results/opensearch_otel_logs_100k.json
```

`--index` triggers the corpus download + load + index build; omit it to
re-run queries only. `SEARCHBENCH_DATA_DIR` (required, no default) is the
root data directory.

Prerequisites: `python3` with `pyarrow`/`orjson`/`requests`, `jq`, `curl`,
`docker`, `sudo sysctl -w vm.max_map_count=262144`. `./start` adds `--ulimit
memlock=-1:-1` automatically.

## Env

| Var | Default | Meaning |
|---|---|---|
| `OS_PORT` | `9200` (s3: `9201`, s3 remote: `9202`; transport `9301` / `9302`) | HTTP port |
| `OS_HEAP` | `30g` | JVM heap |
| `OS_DATA_DIR` | `${PWD}/os-data` (s3: `os-data-s3`, s3 remote: `os-data-s3-remote`) | data + logs |
| `OS_UPSTREAM_IMAGE` | `opensearchproject/opensearch:3.10.1` | image |
| `OS_IMAGE` | the upstream image (s3: `searchbench-opensearch-s3:3.10.1`, which `./install` builds) | image the server runs |
| `OS_CONTAINER` | `searchbench-os` (s3: `searchbench-os-s3`, s3 remote: `searchbench-os-s3-remote`) | container |

The values in parentheses are fixed: the variables set the local server only,
so an s3 run never loads into it or wipes its data.

Index mapping in [`config/index_mapping.json`](config/index_mapping.json)
(same v3+positions shape as `elastic/`); workload in
[`queries.dsl`](queries.dsl). Ingest is the same vendored TextBench
`ingest.py`. The driver measures the size as `du` of the data directory.

## S3 storage

With `SEARCHBENCH_STORAGE=s3` (see the top-level README) the index is served
from the driver's bucket prefix as a [searchable
snapshot](https://docs.opensearch.org/latest/tuning-your-cluster/availability-and-recovery/snapshots/searchable_snapshot/),
on a server of its own: ports 9201 / 9301, `os-data-s3/`, an image with the
official `repository-s3` plugin. `./load` indexes as for local storage, then
snapshots the index to the prefix, drops the local index and mounts the
snapshot with `storage_type: remote_snapshot`; all of it counts as load time.
The node has the `warm` role, which serves such indexes through a file cache of
`SEARCHBENCH_S3_CACHE_GIB`; a restart keeps the cache, and it is emptied before
every cold try. The mounted index is read-only, and is not force-merged before
the snapshot, as the local index is not.

`repository-s3` sets a canned ACL on every object it uploads (`canned_acl`, `private`
when unset), and has no setting to leave it out. A Cloud Storage bucket with uniform
bucket-level access, the default for new buckets, refuses any object ACL with
`400 Invalid argument`, so the repository cannot even be registered there: an s3 remote
run on Cloud Storage needs a bucket with fine-grained access control.
