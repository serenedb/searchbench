# Defaults every SereneDB script shares, sourced. Each storage (local, the
# box's MinIO, a remote store) runs its own server, on its own port and data
# directory, so a query-only run never reads the index another storage built.
# An s3 storage's are fixed: an exported PGPORT, container or data directory is
# the local server's, and an s3 run must never load into it.
SERENEDB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${PGHOST:=127.0.0.1}"
: "${PGUSER:=postgres}"
: "${PGDATABASE:=postgres}"
: "${SERENED_IMAGE:=serenedb/serenedb:26.12.1}"
if [[ "${SEARCHBENCH_STORAGE:-local}" == s3 && "${SEARCHBENCH_STORAGE_ID:-}" == s3-remote ]]; then
    PGPORT=5497
    SERENED_CONTAINER=searchbench-serenedb-s3-remote
    SERENED_DATA_DIR="${SERENEDB_DIR}/serened_data_s3_remote"
elif [[ "${SEARCHBENCH_STORAGE:-local}" == s3 ]]; then
    PGPORT=5498
    SERENED_CONTAINER=searchbench-serenedb-s3
    SERENED_DATA_DIR="${SERENEDB_DIR}/serened_data_s3"
else
    : "${PGPORT:=5499}"
    : "${SERENED_CONTAINER:=searchbench-serenedb}"
    : "${SERENED_DATA_DIR:=${SERENEDB_DIR}/serened_data}"
fi
# SERENED_BIN: run this serened binary instead of the docker image.
: "${SERENED_BIN:=}"
SERENED_PID_FILE="${SERENED_DATA_DIR}.pid"
SERENED_LOG_FILE="${SERENED_DATA_DIR}.log"
