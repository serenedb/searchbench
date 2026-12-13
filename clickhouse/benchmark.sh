#!/usr/bin/env bash
# ClickHouse engine entrypoint. Sets engine identity and hands off to the
# shared driver in ../lib/benchmark.sh. Backend and ports: _env.sh.
set -e

export ENGINE_NAME="ClickHouse"
export ENGINE_TAGS='["C++","column-oriented","ClickHouse"]'
export SEARCHBENCH_QUERIES="${SEARCHBENCH_QUERIES:-queries.sql}"
export SEARCHBENCH_S3_SUPPORTED=yes

exec ../lib/benchmark.sh "$@"
