# Defaults every SereneDB script shares, sourced. s3 storage runs its own
# server, on its own port and data directory, so a query-only run never reads
# the index the other storage built.
SERENEDB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${PGHOST:=127.0.0.1}"
: "${PGUSER:=postgres}"
: "${PGDATABASE:=postgres}"
: "${SERENED_IMAGE:=serenedb/serenedb:26.09.0}"
if [[ "${SEARCHBENCH_STORAGE:-local}" == s3 ]]; then
    : "${PGPORT:=5498}"
    : "${SERENED_CONTAINER:=searchbench-serenedb-s3}"
    : "${SERENED_DATA_DIR:=${SERENEDB_DIR}/serened_data_s3}"
else
    : "${PGPORT:=5499}"
    : "${SERENED_CONTAINER:=searchbench-serenedb}"
    : "${SERENED_DATA_DIR:=${SERENEDB_DIR}/serened_data}"
fi
# SERENED_BIN: run this serened binary instead of the docker image.
: "${SERENED_BIN:=}"
SERENED_PID_FILE="${SERENED_DATA_DIR}.pid"
SERENED_LOG_FILE="${SERENED_DATA_DIR}.log"
