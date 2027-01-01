#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# The same store serves every scale. Never label a smoke run as a full run.
dataset=${SEARCHBENCH_DATASET:-otel_logs_1b}
index=${SEARCHBENCH_INDEX:-no}
for arg in "$@"; do
    if [[ "$arg" == --index ]]; then index=yes; fi
done
if [[ ! "$index" =~ ^(1|yes|true|on)$ ]] &&
   [[ ! -f lynxdb-data/dataset || $(<lynxdb-data/dataset) != "$dataset" ]]; then
    echo "Load $dataset with ./benchmark.sh --index before running queries" >&2
    exit 1
fi

export ENGINE_NAME="LynxDB"
export ENGINE_TAGS='["Go","LynxDB","SQL","REST","column-oriented"]'
export SEARCHBENCH_QUERIES="${SEARCHBENCH_QUERIES:-queries.sql}"
exec ../lib/benchmark.sh "$@"
