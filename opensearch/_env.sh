# Defaults shared by the adapter's scripts. Each s3 store (the box's MinIO, a
# remote store) runs a server of its own: its own container, ports and data
# directory, from an image with the S3 repository plugin. An s3 store's are
# fixed: exported ports, a container, a data directory or an image are the
# local server's, and an s3 install wipes its data directory.
OS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${OS_UPSTREAM_IMAGE:=opensearchproject/opensearch:3.10.1}"
# JVM heap; SEARCHBENCH_HEAP keeps ES/OS equal (both), OS_HEAP overrides one
: "${OS_HEAP:=${SEARCHBENCH_HEAP:-30g}}"
if [[ "${SEARCHBENCH_STORAGE:-local}" == s3 && "${SEARCHBENCH_STORAGE_ID:-}" == s3-remote ]]; then
    OS_PORT=9202
    OS_TRANSPORT_PORT=9302
    OS_CONTAINER=searchbench-os-s3-remote
    OS_DATA_DIR="${OS_DIR}/os-data-s3-remote"
    OS_IMAGE="searchbench-opensearch-s3:${OS_UPSTREAM_IMAGE##*:}"
elif [[ "${SEARCHBENCH_STORAGE:-local}" == s3 ]]; then
    OS_PORT=9201
    OS_TRANSPORT_PORT=9301
    OS_CONTAINER=searchbench-os-s3
    OS_DATA_DIR="${OS_DIR}/os-data-s3"
    OS_IMAGE="searchbench-opensearch-s3:${OS_UPSTREAM_IMAGE##*:}"
else
    : "${OS_PORT:=9200}"
    : "${OS_CONTAINER:=searchbench-os}"
    : "${OS_DATA_DIR:=${OS_DIR}/os-data}"
    : "${OS_IMAGE:=$OS_UPSTREAM_IMAGE}"
fi
OS_URL="http://127.0.0.1:${OS_PORT}"
