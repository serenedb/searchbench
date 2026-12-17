# Defaults every ClickHouse script shares, sourced. Each storage (local, the
# box's MinIO, a remote store) runs its own server, on its own ports and data
# directory, so a query-only run never reads the parts another storage built.
#
# Backend: docker (default, official image -- every other engine in this suite
# is containerised, so ClickHouse must be too or it skips overhead they pay) or
# binary (CH_BACKEND=binary, the clickhouse binary CLICKHOUSE_BIN names). In
# docker mode CLICKHOUSE_BIN is ch-exec (a `docker exec` shim), so the client
# runs inside the container with no changes to the scripts.
CLICKHOUSE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${CH_HOST:=127.0.0.1}"
: "${CH_BACKEND:=docker}"
: "${CH_IMAGE:=clickhouse/clickhouse-server:26.11.13.2}"
# An s3 storage's are fixed: exported ports, a container or a data directory
# are the local server's, and an s3 run must never load into it.
if [[ "${SEARCHBENCH_STORAGE:-local}" == s3 && "${SEARCHBENCH_STORAGE_ID:-}" == s3-remote ]]; then
    CH_TCP_PORT=9110
    CH_HTTP_PORT=8143
    CH_CONTAINER=searchbench-clickhouse-s3-remote
    CH_DATA_DIR="${CLICKHOUSE_DIR}/clickhouse_data_s3_remote"
    CH_CONFIG="${CLICKHOUSE_DIR}/config_s3_remote.xml"
elif [[ "${SEARCHBENCH_STORAGE:-local}" == s3 ]]; then
    CH_TCP_PORT=9100
    CH_HTTP_PORT=8133
    CH_CONTAINER=searchbench-clickhouse-s3
    CH_DATA_DIR="${CLICKHOUSE_DIR}/clickhouse_data_s3"
    CH_CONFIG="${CLICKHOUSE_DIR}/config_s3.xml"
else
    : "${CH_TCP_PORT:=9000}"
    : "${CH_HTTP_PORT:=8123}"
    : "${CH_CONTAINER:=searchbench-clickhouse}"
    : "${CH_DATA_DIR:=${CLICKHOUSE_DIR}/clickhouse_data}"
    CH_CONFIG="${CLICKHOUSE_DIR}/config.xml"
fi
if [[ "$CH_BACKEND" == docker ]]; then
    CLICKHOUSE_BIN="${CLICKHOUSE_DIR}/ch-exec"
else
    : "${CLICKHOUSE_BIN:=${CLICKHOUSE_DIR}/clickhouse}"
fi
CH_PID_FILE="${CH_DATA_DIR}.pid"
CH_LOG="${CH_DATA_DIR}.log"
