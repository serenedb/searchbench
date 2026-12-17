# Defaults every Quickwit script shares, sourced. Each storage (local, the box's
# MinIO, a remote store) runs its own node, on its own port and data directory,
# so a query-only run never reads the index another storage built. An s3
# storage's are fixed: an exported port, container or data directory is the
# local node's, and an s3 run must never load into it. The gRPC port is the REST
# port + 1, gossip (UDP) the REST port, Quickwit's defaults.
QW_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${QW_IMAGE:=quickwit/quickwit:0.9.3}"
: "${QW_INDEX:=otel_logs}"
if [[ "${SEARCHBENCH_STORAGE:-local}" == s3 && "${SEARCHBENCH_STORAGE_ID:-}" == s3-remote ]]; then
    QW_PORT=7300
    QW_CONTAINER=searchbench-quickwit-s3-remote
    QW_DATA_DIR="${QW_DIR}/qw-data-s3-remote"
elif [[ "${SEARCHBENCH_STORAGE:-local}" == s3 ]]; then
    QW_PORT=7290
    QW_CONTAINER=searchbench-quickwit-s3
    QW_DATA_DIR="${QW_DIR}/qw-data-s3"
else
    : "${QW_PORT:=7280}"
    : "${QW_CONTAINER:=searchbench-quickwit}"
    : "${QW_DATA_DIR:=${QW_DIR}/qw-data}"
fi
