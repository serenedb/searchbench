#!/usr/bin/env bash
# Apache Solr entrypoint: JSON Request API bodies POSTed to /query
set -e
cd "$(dirname "$0")"

export ENGINE_NAME="Solr"
export ENGINE_TAGS='["Java","Lucene","Solr","REST"]'

export SEARCHBENCH_QUERIES="${SEARCHBENCH_QUERIES:-queries.dsl}"
exec ../lib/benchmark.sh "$@"
