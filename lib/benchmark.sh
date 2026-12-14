#!/usr/bin/env bash
# SearchBench shared engine-agnostic driver.
#
# A per-engine ./benchmark.sh sets env vars and exec's this from the engine
# dir, so relative paths (./query, ./start, ...) resolve engine-local.
#
# Adapter contract — scripts next to ./benchmark.sh:
#   ./install      one-time setup (build/install). May no-op.
#   ./start        start daemon (no-op for embedded engines).
#   ./stop         stop daemon.
#   ./check        exit 0 when engine answers queries.
#   ./load         ingest corpus from $SEARCHBENCH_DATA_DIR.
#   ./data-dirs    print the host directories holding ALL of the engine's state,
#                  one per line; the driver measures them, nothing excluded.
#   ./data-size    print "<bytes>": the older, per-adapter measure, used only by
#                  adapters without ./data-dirs.
#   ./query        SQL query on stdin; result on stdout; elapsed seconds on
#                  LAST stderr line; exit 0 on success.
#   ./settle       optional: stop the merging or compaction the engine would
#                  keep doing after ./load (unless ./load did) and return once
#                  the work already running (uploads, cleanup) is over; timed as
#                  settle_time, apart from load_time. Sizes are taken after it.
#   ./drop-local-copies  required for s3 storage: delete the engine's local
#                  copies of object-store data while it is stopped, so a cold
#                  try reads the store.
#   ./container    optional: print the name of the docker container the engine
#                  runs in; the driver then records its CPU time, disk I/O and
#                  memory per load, settle and query try (lib/resources.py).
#
# s3 storage: an adapter whose benchmark.sh exports SEARCHBENCH_S3_SUPPORTED=yes
# keeps its data in the bucket and prefix the driver passes in SEARCHBENCH_S3_*
# (ENDPOINT, REGION, BUCKET, PREFIX, ACCESS_KEY_ID, SECRET_ACCESS_KEY, URL_STYLE)
# and caps its local cache of that data at SEARCHBENCH_S3_CACHE_GIB.
#
# Per-engine env (set before exec):
#   ENGINE_NAME       e.g. "SereneDB"
#   ENGINE_TAGS       JSON array string, e.g. '["C++","SereneDB"]'
#
# Runtime env (operator-supplied):
#   SEARCHBENCH_DATA_DIR     download/load dir (REQUIRED, no default).
#   SEARCHBENCH_DATASET      otel_logs_1b|10b|50b (default 1b)
#   SEARCHBENCH_TRIES        runs per query (default 3: cold, hot, hot)
#   SEARCHBENCH_QUERIES      queries file (default queries.sql; one per line)
#   SEARCHBENCH_RESTART      yes|no — stop+drop_caches+start between queries
#                            (default yes)
#   SEARCHBENCH_SKIP_DOWNLOAD  yes|no — skip corpus fetch (default no; fetch is
#                              idempotent, only skip if data mounted externally).
#   SEARCHBENCH_RESULTS      output JSON path
#                            (default results/<engine>_<dataset>.json).
#   SEARCHBENCH_STORAGE      local|s3 (default local). s3: the engine keeps its
#                            data in an object store, its own column; requests
#                            and traffic are counted per load, settle and query
#                            try. Without SEARCHBENCH_S3_ENDPOINT the store is the
#                            box's MinIO, "<Engine> (s3 local)"; with it, that
#                            external store, "<Engine> (s3 remote)".
#   SEARCHBENCH_S3_CACHE_GIB local cache an s3 engine may keep (default 64).

set -euo pipefail

# ${var,,} lowercasing below needs bash 4+.
(( BASH_VERSINFO[0] >= 4 )) || { echo "ERROR: bash 4+ required" >&2; exit 1; }

: "${ENGINE_NAME:?ENGINE_NAME must be set by the per-engine benchmark.sh}"
: "${ENGINE_TAGS:=[\"$ENGINE_NAME\"]}"
: "${SEARCHBENCH_DATASET:=otel_logs_1b}"
# Required root dir, no $HOME fallback. Each scale gets its own subdir
# (.../<dataset>) so a smoke slice never clobbers a full part_000.parquet and
# scales never share files. Download writes part_*.parquet here; ./load reads it.
: "${SEARCHBENCH_DATA_DIR:?SEARCHBENCH_DATA_DIR must be set to a root data directory (no default)}"
SEARCHBENCH_DATA_DIR="${SEARCHBENCH_DATA_DIR%/}/${SEARCHBENCH_DATASET}"
: "${SEARCHBENCH_TRIES:=3}"
: "${SEARCHBENCH_QUERIES:=queries.sql}"
# Per-try wall-clock ceiling (seconds). A ./query launch running longer is
# killed and its latency rounded up to the ceiling, so one pathological query
# can't stall the run for minutes. Capped value is a real number so the UI shows
# it as the (slowest) latency. 0 disables; default 60. Once a try hits the cap,
# run_one_query skips remaining tries (a timed-out try won't get faster) — see
# below. Both ceilings go into the results file, so the frontend flags exactly
# the tries that hit the ceiling they ran under.
: "${SEARCHBENCH_QUERY_TIMEOUT:=60}"
: "${SEARCHBENCH_COLD_TIMEOUT:=$SEARCHBENCH_QUERY_TIMEOUT}"
# Smoke scales (100k/1m/100m) validate plumbing, not cold-vs-hot perf: download
# slices a bounded corpus prefix to a small part_000.parquet (lib/download-otel-logs).
case "$SEARCHBENCH_DATASET" in
    otel_logs_100k|otel_logs_1m|otel_logs_10m|otel_logs_100m) is_smoke=yes ;;
    *)                                          is_smoke=no  ;;
esac

# Smoke skips the stop+flush+start cycle by default; real datasets keep it.
if [[ "$is_smoke" == "yes" ]]; then
    : "${SEARCHBENCH_RESTART:=no}"
else
    : "${SEARCHBENCH_RESTART:=yes}"
fi
: "${SEARCHBENCH_STORAGE:=local}"
case "$SEARCHBENCH_STORAGE" in
    local|s3) ;;
    *) echo "ERROR: SEARCHBENCH_STORAGE must be local or s3, got: $SEARCHBENCH_STORAGE" >&2; exit 1 ;;
esac
# An s3 engine keeps what a query fetched in its own memory and local copies,
# which dropping the page cache does not touch: only a restart makes the next
# try cold, at every scale.
if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
    SEARCHBENCH_RESTART=yes
fi
# The storage a column is identified by: local, s3-local (the box's MinIO) or
# s3-remote (an external store). Adapters keep a server and data directory per
# id, so a run never reads what another store's run built.
STORAGE_ID=local
if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
    STORAGE_ID=s3-local
    [[ -n "${SEARCHBENCH_S3_ENDPOINT:-}" ]] && STORAGE_ID=s3-remote
fi
SEARCHBENCH_STORAGE_ID="$STORAGE_ID"
: "${SEARCHBENCH_S3_CACHE_GIB:=64}"
[[ "$SEARCHBENCH_S3_CACHE_GIB" =~ ^[0-9]+$ ]] \
    || { echo "SEARCHBENCH_S3_CACHE_GIB must be whole GiB, not ${SEARCHBENCH_S3_CACHE_GIB}" >&2; exit 1; }
: "${SEARCHBENCH_PYTHON:=python3}"
export SEARCHBENCH_STORAGE SEARCHBENCH_STORAGE_ID SEARCHBENCH_S3_CACHE_GIB SEARCHBENCH_PYTHON
: "${SEARCHBENCH_SKIP_DOWNLOAD:=no}"
# Min bytes on disk for a successful load: 5 GB for real (1B+) scales, ~0 for
# smoke. Override explicitly; 0 disables the guard.
if [[ "$is_smoke" == "yes" ]]; then
    : "${SEARCHBENCH_MIN_DATA_SIZE:=0}"
else
    : "${SEARCHBENCH_MIN_DATA_SIZE:=5000000000}"
fi
# --- CLI options from "$@" (forwarded by each engine's benchmark.sh) ---------
#   --index            full load + index build (else query-only). Env: SEARCHBENCH_INDEX.
#   --version <label>  named version: folded into `system` -> "<Engine>
#                      (<label>)" (own UI column) and into the results filename
#                      so versions don't overwrite. Env: SEARCHBENCH_VERSION.
#                      Supports "--version L" and "--version=L".
#   --explain          capture EXPLAIN plans (adapters with ./explain, currently
#                      SereneDB) into results `explains[]`, shown in UI panel.
#   --explain-analyze  same via ./explain-analyze into `explain_analyzes[]` (real
#                      per-operator timings, extra run per query); UI prefers it.
#                      Env: SEARCHBENCH_EXPLAIN, SEARCHBENCH_EXPLAIN_ANALYZE.
DO_INDEX=no
[[ "${SEARCHBENCH_INDEX:-}" =~ ^(1|yes|true|on)$ ]] && DO_INDEX=yes
DO_EXPLAIN=no
[[ "${SEARCHBENCH_EXPLAIN:-}" =~ ^(1|yes|true|on)$ ]] && DO_EXPLAIN=yes
DO_EXPLAIN_ANALYZE=no
[[ "${SEARCHBENCH_EXPLAIN_ANALYZE:-}" =~ ^(1|yes|true|on)$ ]] && DO_EXPLAIN_ANALYZE=yes
: "${SEARCHBENCH_VERSION:=}"
# Did the operator NAME a version, or is one about to be derived from the query
# dialect below? The distinction matters for load records: "9.3.2" or a SereneDB
# branch is a different index build, whereas "dsl" vs "esql" is two dialects over
# ONE build. Only an operator-supplied version implies a separate build.
_version_explicit=no
[[ -n "$SEARCHBENCH_VERSION" ]] && _version_explicit=yes
_bargs=("$@")
for (( _bi=0; _bi<${#_bargs[@]}; _bi++ )); do
    case "${_bargs[_bi]}" in
        --index)           DO_INDEX=yes ;;
        --explain)         DO_EXPLAIN=yes ;;
        --explain-analyze) DO_EXPLAIN_ANALYZE=yes ;;
        --version)         SEARCHBENCH_VERSION="${_bargs[_bi+1]:-}"; _bi=$((_bi+1)); _version_explicit=yes ;;
        --version=*)       SEARCHBENCH_VERSION="${_bargs[_bi]#--version=}"; _version_explicit=yes ;;
    esac
done

# Multi-dialect adapters: when an engine ships more than one queries.* file, the
# extension of the one actually being run IS the variant slug. That way each
# column states which dialect produced it ("Elasticsearch (dsl)" vs
# "Elasticsearch (esql)") and each variant lands in its own results file instead
# of silently overwriting the other. Single-dialect engines stay unlabelled --
# "Postgres" needs no "(sql)" because there is nothing to disambiguate.
# ui/build maps a results filename back to its query file by this same
# convention, so the two stay in step. An explicit --version always wins.
if [[ -z "$SEARCHBENCH_VERSION" ]]; then
    _qfiles=()
    for _q in queries.*; do
        [[ -f "$_q" && "$_q" != *.bak* ]] && _qfiles+=("$_q")
    done
    if (( ${#_qfiles[@]} > 1 )); then
        SEARCHBENCH_VERSION="${SEARCHBENCH_QUERIES##*.}"
    fi
fi

# Column identity + results path. --version label -> distinct UI column and
# distinct results file (so old/new coexist). s3 storage is a column of its own
# too: "<Engine> (s3 local)", "<Engine> (<version>, s3 remote)",
# results/<engine>[_<version>]_s3-local_<dataset>.json.
_label="$SEARCHBENCH_VERSION"
_fslug=""
[[ -n "$SEARCHBENCH_VERSION" ]] && _fslug="_$(printf '%s' "$SEARCHBENCH_VERSION" | tr -c 'A-Za-z0-9._-' '_')"
if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
    _label="${_label:+$_label, }${STORAGE_ID/-/ }"
    _fslug+="_${STORAGE_ID}"
fi
if [[ -n "$_label" ]]; then
    DISPLAY_SYSTEM="${ENGINE_NAME} (${_label})"
else
    DISPLAY_SYSTEM="$ENGINE_NAME"
fi
: "${SEARCHBENCH_RESULTS:=results/${ENGINE_NAME,,}${_fslug}_${SEARCHBENCH_DATASET}.json}"

# --- index-build identity: where load_time/data_size live --------------------
# Those two numbers describe an INDEX BUILD, not a query run, so they get their
# own file rather than being copied into every variant's results JSON. One
# writer (a --index run), many readers -- so adding a query variant can neither
# lose the number nor silently duplicate it against a different build.
#
#   results/load/<dataset>.json            the engine's default build
#   results/load/<dataset>.<build>.json    a named build, for side-by-side runs
#   results/load/<dataset>[.<build>].s3-local.json   the same with s3 storage
#   results/load/<dataset>[.<build>].s3-remote.json  (MinIO, an external store);
#                                          never a fallback to another storage's
#
# SEARCHBENCH_BUILD names the build. It defaults to an operator-supplied
# --version (ES image tag, SereneDB branch, a tuning label -- all genuinely
# different indexes) but NOT to an auto-derived query dialect, because dsl and
# esql share one index and must therefore share one load record.
: "${SEARCHBENCH_BUILD:=}"
if [[ -z "$SEARCHBENCH_BUILD" && "$_version_explicit" == yes ]]; then
    SEARCHBENCH_BUILD="$SEARCHBENCH_VERSION"
fi
LOAD_DIR="results/load"
_ssuf=""
[[ "$SEARCHBENCH_STORAGE" == s3 ]] && _ssuf=".${STORAGE_ID}"
LOAD_DEFAULT="${LOAD_DIR}/${SEARCHBENCH_DATASET}${_ssuf}.json"
_bslug=""
if [[ -n "$SEARCHBENCH_BUILD" ]]; then
    _bslug=$(printf '%s' "$SEARCHBENCH_BUILD" | tr -c 'A-Za-z0-9._-' '_')
    LOAD_RECORD="${LOAD_DIR}/${SEARCHBENCH_DATASET}.${_bslug}${_ssuf}.json"
else
    LOAD_RECORD="$LOAD_DEFAULT"
fi

export SEARCHBENCH_DATA_DIR SEARCHBENCH_DATASET

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ts()   { date '+%Y-%m-%d %H:%M:%S'; }
log()  { printf '[%s] [INFO]  %s\n' "$(ts)" "$*" >&2; }
warn() { printf '[%s] [WARN]  %s\n' "$(ts)" "$*" >&2; }
die()  { printf '[%s] [ERROR] %s\n' "$(ts)" "$*" >&2; exit 1; }

require() { command -v "$1" >/dev/null 2>&1 || die "missing required binary: $1"; }
require jq
[[ "$SEARCHBENCH_QUERY_TIMEOUT" =~ ^[0-9]+$ && "$SEARCHBENCH_COLD_TIMEOUT" =~ ^[0-9]+$ ]] \
    || die "SEARCHBENCH_QUERY_TIMEOUT and SEARCHBENCH_COLD_TIMEOUT must be whole seconds"

# The run's timeline, one event per line: the windows lib/windows.py builds, which
# lib/s3/account.py splits the store's requests into and lib/resources.py the
# engine container's counters. tl <event> [<extra JSON fields>]
TIMELINE=""
tl() {
    [[ -n "$TIMELINE" ]] || return 0
    local now cg
    now=$(date +%s.%N)
    cg=$(cg_fields)
    printf '{"t":%s,"ev":"%s"%s%s}\n' "$now" "$1" "${2:+,$2}" "${cg:+,$cg}" >> "$TIMELINE"
}

# The cgroup counters of the container ./container names, as a JSON field of a
# timeline event: CPU time (us), bytes and I/Os read and written, peak memory.
# Nothing while the container is not running.
CG_NAME=""
CG_DIR=""
cg_fields() {
    [[ -n "$CG_NAME" ]] || return 0
    if [[ -z "$CG_DIR" || ! -r "$CG_DIR/cpu.stat" ]]; then
        CG_DIR=""
        local pid rel
        pid=$(docker inspect -f '{{if .State.Running}}{{.State.Pid}}{{end}}' "$CG_NAME" 2>/dev/null) || return 0
        [[ -n "$pid" && "$pid" != 0 ]] || return 0
        rel=$(awk -F: '$1 == "0" { print $3 }' "/proc/${pid}/cgroup" 2>/dev/null) || return 0
        [[ -n "$rel" && -r "/sys/fs/cgroup${rel}/cpu.stat" ]] || return 0
        CG_DIR="/sys/fs/cgroup${rel}"
    fi
    awk 'FILENAME ~ /cpu\.stat$/ && $1 == "usage_usec" { cpu = $2 }
         FILENAME ~ /io\.stat$/ { for (i = 2; i <= NF; i++) { split($i, kv, "=")
             if (kv[1] == "rbytes") rd += kv[2]; else if (kv[1] == "wbytes") wr += kv[2]
             else if (kv[1] == "rios") rio += kv[2]; else if (kv[1] == "wios") wio += kv[2] } }
         FILENAME ~ /memory\.peak$/ { peak = $1 }
         END { if (cpu != "") printf "\"cg\":{\"cpu_us\":%.0f,\"rd\":%.0f,\"wr\":%.0f,\"rio\":%.0f,\"wio\":%.0f,\"mem_peak\":%.0f}",
                                    cpu, rd, wr, rio, wio, peak }' \
        "$CG_DIR/cpu.stat" "$CG_DIR/io.stat" "$CG_DIR/memory.peak" 2>/dev/null || true
}

# Polled every 0.1 s: the engine's start time is taken from it.
check_loop() {
    local i
    for i in $(seq 1 600); do
        ./check >/dev/null 2>&1 && return 0
        sleep 0.1
    done
    die "./check did not succeed within 60s"
}

# Wait until ./check fails — daemon really gone, not just told to stop.
# mmap-backed engines pin pagecache until the process exits, so drop_caches
# has no effect before that.
wait_stopped() {
    local i
    for i in $(seq 1 60); do
        ./check >/dev/null 2>&1 || return 0
        sleep 1
    done
    warn "engine did not stop within 60s; proceeding anyway"
    return 0
}

flush_caches() {
    sync
    if [[ -w /proc/sys/vm/drop_caches ]]; then
        echo 3 > /proc/sys/vm/drop_caches
    elif echo 3 | sudo -n tee /proc/sys/vm/drop_caches >/dev/null 2>&1; then
        :
    else
        # Can't flush — cold tries run hot, but smoke/dev still work without sudo.
        warn "cannot drop /proc/sys/vm/drop_caches (no root, no NOPASSWD sudo) — cold tries will run hot"
    fi
}

cold_cycle() {
    local q="\"q\":$1"
    if [[ "$SEARCHBENCH_RESTART" != "yes" ]]; then
        flush_caches
        return 0
    fi
    tl cycle_start "$q"
    ./stop >/dev/null 2>&1 || true
    wait_stopped
    tl stopped "$q"
    if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
        [[ -x ./drop-local-copies ]] || die "$ENGINE_NAME has no ./drop-local-copies: its cold tries would read its local copies"
        ./drop-local-copies || die "./drop-local-copies failed: the cold try would read the engine's local copies"
    fi
    flush_caches
    tl starting "$q"
    ./start >/dev/null 2>&1 || true
    check_loop
    tl ready "$q"
}

# Last bare-numeric line from ./query's stderr -- the client-reported latency
# (psql \timing / curl %{time_total}). `|| true` keeps it safe under pipefail
# when no numeric line exists (caller substitutes `null` on empty).
parse_timing() {
    printf '%s\n' "$1" \
        | tr '\r' '\n' \
        | grep -E '^[[:space:]]*[0-9]+(\.[0-9]+)?[[:space:]]*$' \
        | tail -n1 \
        | tr -d '[:space:]' || true
}

run_one_query() {
    local query="$1" qnum="$2"
    local i raw timing rows="-" err_out=""
    local results=()
    local stdout_file
    stdout_file=$(mktemp)

    cold_cycle "$qnum"

    for i in $(seq 1 "$SEARCHBENCH_TRIES"); do
        # Result rows (stdout) -> file; stderr -> $raw (timing + row-count tag).
        # Tries are identical so $stdout_file holds the last try's result.
        # Latency = client-reported time on ./query's last stderr line
        # (psql \timing / curl %{time_total}), extracted by parse_timing.
        # Cap each launch: `timeout` sends SIGTERM at the ceiling (psql/curl
        # exit, server cancels), SIGKILL 10s later. Try 1 runs against dropped
        # caches, so at large scales it is I/O bound in a way the warm tries are
        # not -- SEARCHBENCH_COLD_TIMEOUT gives it its own ceiling, defaulting
        # to the warm one so nothing changes unless it is set.
        local cap="$SEARCHBENCH_QUERY_TIMEOUT"
        [[ $i -eq 1 ]] && cap="$SEARCHBENCH_COLD_TIMEOUT"
        local runner=(./query)
        if [[ "${cap:-0}" -gt 0 ]] && command -v timeout >/dev/null 2>&1; then
            runner=(timeout -k 10 "${cap}s" ./query)
        fi
        local rc=0
        tl try_start "\"q\":$qnum,\"i\":$i"
        raw=$(printf '%s\n' "$query" | "${runner[@]}" 2>&1 1>"$stdout_file") || rc=$?
        tl try_end "\"q\":$qnum,\"i\":$i"
        if (( rc == 0 )); then
            timing=$(parse_timing "$raw")
            [[ -z "$timing" ]] && timing="null"
            # Prefer exact row count from ./query's SEARCHBENCH_ROWS=<n> stderr
            # tag; else count output lines (approx if a field has newlines).
            rows=$(printf '%s\n' "$raw" \
                | grep -oE 'SEARCHBENCH_ROWS=[0-9]+' | tail -n1 | cut -d= -f2)
            # grep -c prints 0 but exits 1 on empty; `|| rows=0` normalizes the
            # exit, doesn't append a second number.
            if [[ -z "$rows" ]]; then
                rows=$(grep -c '' "$stdout_file" 2>/dev/null) || rows=0
            fi
        elif [[ "${cap:-0}" -gt 0 && ( $rc -eq 124 || $rc -eq 137 ) ]]; then
            # timeout(1): 124 = SIGTERM at ceiling, 137 = escalated to SIGKILL;
            # either way over the cap. Record the ceiling as latency, not null.
            timing="$cap"
            rows="timeout"
            warn "Q${qnum} try ${i}: exceeded ${cap}s — killed; recording ${cap}s (capped)"
        else
            timing="null"
            rows="err"
            err_out="$raw"
            printf '%s\n' "$raw" >&2
        fi
        results+=("$timing")

        # A capped try won't get faster on retry; don't burn TRIES * cap. Pad
        # remaining tries with the warm cap (keeps SEARCHBENCH_TRIES entries,
        # renders as timed-out) and stop. Triggered by any try. Uncapped warm
        # tries are padded with null: there is no cap they hit, and a 0 would
        # read as an answer.
        if [[ "$rows" == "timeout" ]]; then
            local pad="$SEARCHBENCH_QUERY_TIMEOUT"
            [[ "${pad:-0}" -gt 0 ]] || pad=null
            while (( ${#results[@]} < SEARCHBENCH_TRIES )); do
                results+=("$pad")
            done
            warn "Q${qnum}: cap hit on try ${i} — skipping the remaining tries"
            break
        fi
    done

    # Append full result (or error) to the query-output log.
    if [[ -n "${QUERY_LOG:-}" ]]; then
        {
            printf '===== Q%s (rows: %s) =====\n%s\n----- result -----\n' \
                "$qnum" "$rows" "$query"
            if [[ "$rows" == "err" ]]; then
                printf '%s\n' "$err_out"
            else
                cat "$stdout_file"
            fi
            printf '\n'
        } >> "$QUERY_LOG"
    fi
    rm -f "$stdout_file"
    log "    Q${qnum}: rows=${rows} (full result -> ${QUERY_LOG##*/})"

    local out="[" j
    for j in "${!results[@]}"; do
        out+="${results[$j]}"
        [[ "$j" -lt $((${#results[@]} - 1)) ]] && out+=","
    done
    out+="]"
    printf '%s' "$out"
}

get_version() {
    [[ -x ./version ]] && (./version 2>/dev/null || echo unknown) || echo unknown
}

get_os_name() {
    if [[ -r /etc/os-release ]]; then
        awk -F= '$1=="PRETTY_NAME" { gsub(/"/, "", $2); print $2 }' /etc/os-release
    else
        uname -sr
    fi
}

# Assemble results JSON to $1 from main()'s (possibly partial) accumulators.
# Called after load and after EVERY query so a mid-run crash leaves valid JSON
# (main writes .partial.json, copies to final only at the end). Reads main()'s
# locals via dynamic scoping. `explains` only when --explain is on.
# Persist an index build's cost to its own file (see LOAD_RECORD above), with
# enough provenance to tell two builds apart after the fact. Deliberately no
# absolute paths: these records are committed to a public repo, and the corpus
# root is operator-specific noise -- `dataset` already says which corpus it was.
write_load_record() {
    local secs="$1" size="$2" ver="$3" os="$4" day="$5"
    mkdir -p "$LOAD_DIR"
    jq -n --arg engine   "$ENGINE_NAME"           --arg dataset "$SEARCHBENCH_DATASET" \
          --arg build    "${SEARCHBENCH_BUILD:-}" --arg ev      "$ver" \
          --arg os       "$os"                    --arg date    "$day" \
          --arg loaded_by "$SEARCHBENCH_QUERIES" --arg storage "$STORAGE_ID" \
          --argjson load_time "$secs"             --argjson data_size "$size" \
          --argjson settle_time "$settle_secs"   --arg size_rule "$size_rule" \
          --argjson object_size "$object_size"   --argjson object_count "$object_count" \
          --arg provider "${S3_PROVIDER:-}" --argjson cache_gib "$SEARCHBENCH_S3_CACHE_GIB" \
          '{engine:$engine, dataset:$dataset, build:$build, storage:$storage, engine_version:$ev,
            load_time:$load_time, settle_time:$settle_time, data_size:$data_size, size_rule:$size_rule,
            os:$os, date:$date, loaded_by:$loaded_by}
           + (if $storage != "local" then {s3_provider:$provider, s3_cache_gib:$cache_gib,
                                           object_size:$object_size, object_count:$object_count} else {} end)' \
        > "$LOAD_RECORD"
    log "load record -> $LOAD_RECORD"
}

# Read back a build's cost. Prefer this build's own record; fall back to the
# engine's default build of the same storage, which is the case that matters
# for a query-only variant (esql over the index dsl built). Echoes
# "<load_time> <data_size>".
read_load_record() {
    local f
    for f in "$LOAD_RECORD" "$LOAD_DEFAULT"; do
        [[ -f "$f" ]] || continue
        local lt ds
        lt=$(jq -c '.load_time // null' "$f" 2>/dev/null || echo null)
        ds=$(jq -c '.data_size // null' "$f" 2>/dev/null || echo null)
        [[ "$lt" == "null" ]] && continue
        log "load record: inherited load_time=${lt}s data_size=${ds} bytes from ${f#results/}"
        printf '%s %s' "$lt" "$ds"
        return 0
    done
    return 1
}

# The engine's whole local footprint: `du` of every directory ./data-dirs names,
# allocated bytes, nothing left out. Adapters without ./data-dirs still report
# through their own ./data-size. Sets data_size and size_rule.
measure_data_size() {
    if [[ ! -x ./data-dirs ]]; then
        data_size=$(./data-size)
        size_rule=adapter
        return 0
    fi
    local dirs=() d out
    mapfile -t dirs < <(./data-dirs)
    (( ${#dirs[@]} )) || die "./data-dirs printed no directory"
    for d in "${dirs[@]}"; do
        [[ -d "$d" ]] || die "./data-dirs: not a directory: $d"
    done
    if out=$(du -s -B1 -c "${dirs[@]}" 2>&1); then
        data_size=$(tail -n1 <<< "$out" | cut -f1)
    else
        data_size=$(du_as_root "${dirs[@]}") \
            || die "du could not read all of the engine's state, as this user or in a container: $(grep -m1 -v total <<< "$out")"
    fi
    size_rule=du
}

# A containerized engine keeps its state as the container's user, unreadable to
# this one: `du` of the directories as root in a throwaway container, allocated
# bytes, hard links counted once.
: "${SEARCHBENCH_DU_IMAGE:=alpine:latest}"
du_as_root() {
    local args=() i=0 d kib
    for d in "$@"; do
        args+=(-v "${d}:/m/${i}:ro")
        i=$((i + 1))
    done
    kib=$(docker run --rm --network none "${args[@]}" "$SEARCHBENCH_DU_IMAGE" \
          sh -c 'du -s -k -c /m/* | tail -n1 | cut -f1') || return 1
    [[ "$kib" =~ ^[0-9]+$ ]] || return 1
    echo $(( kib * 1024 ))
}

# s3 storage: the store, its prefix and keys for the adapter. Without an
# external SEARCHBENCH_S3_ENDPOINT, the box's MinIO.
s3_setup() {
    [[ "${SEARCHBENCH_S3_SUPPORTED:-no}" == yes ]] \
        || die "$ENGINE_NAME has no s3 storage (its benchmark.sh does not export SEARCHBENCH_S3_SUPPORTED=yes)"
    S3_LOCAL=no
    if [[ -z "${SEARCHBENCH_S3_ENDPOINT:-}" ]]; then
        "${LIB_DIR}/s3/minio" ensure
        eval "$("${LIB_DIR}/s3/minio" env)"
        S3_LOCAL=yes
    fi
    SEARCHBENCH_S3_ENDPOINT="${SEARCHBENCH_S3_ENDPOINT%/}"
    [[ "$SEARCHBENCH_S3_ENDPOINT" =~ ^https?://[^/]+$ ]] \
        || die "SEARCHBENCH_S3_ENDPOINT must be scheme://host[:port], not ${SEARCHBENCH_S3_ENDPOINT}"
    case "$SEARCHBENCH_S3_ENDPOINT" in
        *://storage.googleapis.com*) S3_PROVIDER=gcs ;;
        *.amazonaws.com*)            S3_PROVIDER=aws ;;
        *) if [[ "$S3_LOCAL" == yes ]]; then S3_PROVIDER=minio; else S3_PROVIDER=other; fi ;;
    esac
    : "${SEARCHBENCH_S3_REGION:=us-east-1}" "${SEARCHBENCH_S3_URL_STYLE:=path}"
    # The driver's own client and ClickHouse's disk address the bucket in the path.
    [[ "$SEARCHBENCH_S3_URL_STYLE" == path ]] \
        || die "SEARCHBENCH_S3_URL_STYLE=${SEARCHBENCH_S3_URL_STYLE}: only path-style addressing is supported"
    : "${SEARCHBENCH_S3_BUCKET:?SEARCHBENCH_S3_BUCKET must be set with SEARCHBENCH_S3_ENDPOINT}"
    : "${SEARCHBENCH_S3_ACCESS_KEY_ID:?SEARCHBENCH_S3_ACCESS_KEY_ID must be set with SEARCHBENCH_S3_ENDPOINT}"
    : "${SEARCHBENCH_S3_SECRET_ACCESS_KEY:?SEARCHBENCH_S3_SECRET_ACCESS_KEY must be set with SEARCHBENCH_S3_ENDPOINT}"
    # Every build has a leaf of its own, the default one too, so no build's
    # prefix holds another's and wiping or sizing one never touches the rest.
    : "${SEARCHBENCH_S3_PREFIX:=searchbench/$(printf '%s' "${ENGINE_NAME,,}" | tr -c 'a-z0-9._-' '_')/${SEARCHBENCH_DATASET}/${_bslug:-default}}"
    export SEARCHBENCH_S3_ENDPOINT SEARCHBENCH_S3_REGION SEARCHBENCH_S3_BUCKET SEARCHBENCH_S3_PREFIX \
           SEARCHBENCH_S3_ACCESS_KEY_ID SEARCHBENCH_S3_SECRET_ACCESS_KEY SEARCHBENCH_S3_URL_STYLE
    log "object store      : ${SEARCHBENCH_S3_ENDPOINT} s3://${SEARCHBENCH_S3_BUCKET}/${SEARCHBENCH_S3_PREFIX}$([[ $S3_LOCAL == yes ]] && echo ' (local MinIO)')"
}

# s3 storage: split the store's requests of this run into its windows, check
# them against the store's own count, and keep them: per query in the results,
# load and settle in the load record of an --index run. Requests MinIO counted
# but did not log (seen only as GETs, from clients that cancel reads) are kept as
# s3_unlogged; more than 1% of the run's requests means the log is broken.
s3_account() {
    if [[ "$S3_LOCAL" != yes ]]; then
        warn "requests are counted from the local MinIO's log only; this run's counts stay empty"
        return 0
    fi
    # A failure here costs the run its request counts, never its results.
    local out served logged api1
    if ! "${LIB_DIR}/s3/minio" drain \
        || ! out=$("$SEARCHBENCH_PYTHON" "${LIB_DIR}/s3/account.py" "$TIMELINE" "$SEARCHBENCH_S3_AUDIT_DIR" \
                   "$SEARCHBENCH_S3_BUCKET" "$SEARCHBENCH_S3_PREFIX" "${SEARCHBENCH_RESULTS%.json}.s3-audit.jsonl.gz") \
        || ! api1=$("${LIB_DIR}/s3/minio" requests-by-api); then
        warn "the store's log could not be split into windows: this run's request counts stay empty"
        return 0
    fi
    served=$(( $(jq '[.[]] | add // 0' <<< "$api1") - s3_served0 ))
    logged=$(jq '.audit_entries' <<< "$out")
    s3_unlogged=$(( served - logged ))
    s3_unlogged_by_api=$(jq -n -c --argjson a "$s3_api0" --argjson b "$api1" \
        --argjson l "$(jq -c '.logged_by_api' <<< "$out")" \
        '[$b | to_entries[] | {key, value: (.value - ($a[.key] // 0) - ($l[.key] // 0))} | select(.value != 0)]
         | from_entries')
    if (( s3_unlogged < 0 || s3_unlogged * 100 > served )); then
        warn "MinIO served ${served} requests in this run but logged ${logged}: the counts are incomplete"
    elif (( s3_unlogged > 0 )); then
        warn "MinIO served ${served} requests in this run, ${s3_unlogged} of them not in its log ${s3_unlogged_by_api}: kept as s3_unlogged"
    fi
    s3_json=$(jq -c '[.queries[] | {start, tries, after}]' <<< "$out")
    s3_between_json=$(jq -c '.between' <<< "$out")
    log "s3 requests: $(jq -c '.total.requests' <<< "$out"), in $(jq '.total.bytes_in' <<< "$out") B, out $(jq '.total.bytes_out' <<< "$out") B"
    if [[ "$do_index" == yes ]]; then
        jq --argjson a "$(jq -c '.load' <<< "$out")" --argjson b "$(jq -c '.settle' <<< "$out")" \
            '. + {s3_load: $a, s3_settle: $b}' "$LOAD_RECORD" > "${LOAD_RECORD}.tmp"
        mv "${LOAD_RECORD}.tmp" "$LOAD_RECORD"
    fi
}

# The engine container's CPU time, disk I/O and memory per window, when the
# adapter names its container: per query in the results, load and settle in the
# load record of an --index run.
res_account() {
    [[ -n "$CG_NAME" ]] || return 0
    local out
    if ! out=$("$SEARCHBENCH_PYTHON" "${LIB_DIR}/resources.py" "$TIMELINE"); then
        warn "the container's counters could not be split into windows"
        return 0
    fi
    res_json=$(jq -c '[.queries[] | {start, tries, after, mem_peak}]' <<< "$out")
    if [[ "$do_index" == yes ]]; then
        jq --argjson r "$out" \
            '. + {resources_load: $r.load, resources_settle: $r.settle, load_mem_peak: $r.load_mem_peak}' \
            "$LOAD_RECORD" > "${LOAD_RECORD}.tmp"
        mv "${LOAD_RECORD}.tmp" "$LOAD_RECORD"
    fi
}

# A run that dies after its build loses its queries' accounting, not the build's:
# the load record still gets the load and settle windows.
on_exit() {
    local rc=$?
    trap - EXIT
    if (( rc != 0 )) && [[ "$BUILD_RECORDED" == yes ]]; then
        warn "the run failed after its build: accounting the load and settle into $LOAD_RECORD"
        local do_index=yes
        tl run_end
        if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
            s3_account
        fi
        res_account
    fi
    exit "$rc"
}

write_json() {
    local target="$1"
    local rj="${result_json}"$'\n    ]'
    local qj="${qtags_json}"$'\n    ]'
    # Encode only small scalars with jq (tiny argv). Big prebuilt arrays
    # (result/query_tags/explains) go via printf (builtin, no ARG_MAX limit) --
    # `jq --argjson` on 92 multiline EXPLAIN plans overflowed the command line.
    local sys ver os dt dset build
    sys=$(jq -n --arg s "$DISPLAY_SYSTEM"       '$s')
    ver=$(jq -n --arg s "$version"              '$s')
    os=$(jq  -n --arg s "$os_name"              '$s')
    dt=$(jq  -n --arg s "$date_str"             '$s')
    dset=$(jq -n --arg s "$SEARCHBENCH_DATASET" '$s')
    build=$(jq -n --arg s "$SEARCHBENCH_BUILD"  '$s')
    {
        printf '{\n'
        printf '  "system": %s,\n'    "$sys"
        printf '  "version": %s,\n'   "$ver"
        printf '  "os": %s,\n'        "$os"
        printf '  "date": %s,\n'      "$dt"
        printf '  "dataset": %s,\n'   "$dset"
        printf '  "build": %s,\n'     "$build"
        printf '  "storage": "%s",\n' "$STORAGE_ID"
        if [[ -n "${S3_PROVIDER:-}" ]]; then
            printf '  "s3_provider": "%s",\n' "$S3_PROVIDER"
            printf '  "s3_cache_gib": %s,\n' "$SEARCHBENCH_S3_CACHE_GIB"
        fi
        printf '  "tags": %s,\n'      "$ENGINE_TAGS"
        printf '  "load_time": %s,\n' "$load_secs"
        printf '  "data_size": %s,\n' "$data_size"
        printf '  "query_timeout": %s,\n' "$SEARCHBENCH_QUERY_TIMEOUT"
        printf '  "cold_timeout": %s,\n'  "$SEARCHBENCH_COLD_TIMEOUT"
        printf '  "result": %s,\n'    "$rj"
        printf '  "query_tags": %s'   "$qj"      # no trailing comma; optionals prepend ",\n"
        [[ "$DO_EXPLAIN" == yes ]] && \
            printf ',\n  "explains": %s'         "${explains_json}"$'\n    ]'
        [[ "$DO_EXPLAIN_ANALYZE" == yes ]] && \
            printf ',\n  "explain_analyzes": %s' "${explain_analyzes_json}"$'\n    ]'
        [[ -n "${s3_json:-}" ]] && \
            printf ',\n  "s3": %s,\n  "s3_between": %s,\n  "s3_unlogged": %s,\n  "s3_unlogged_by_api": %s' \
                "$s3_json" "$s3_between_json" "$s3_unlogged" "$s3_unlogged_by_api"
        [[ -n "${start_json:-}" ]] && \
            printf ',\n  "start_time": %s' "$start_json"
        [[ -n "${res_json:-}" ]] && \
            printf ',\n  "resources": %s' "$res_json"
        printf '\n}\n'
    } > "$target"
}

main() {
    log "engine            : $ENGINE_NAME"
    [[ -n "$SEARCHBENCH_VERSION" ]] && log "version (--version): $SEARCHBENCH_VERSION  -> column '$DISPLAY_SYSTEM'"
    log "dataset           : $SEARCHBENCH_DATASET"
    log "data dir          : $SEARCHBENCH_DATA_DIR"
    log "queries           : $SEARCHBENCH_QUERIES"
    log "tries/query       : $SEARCHBENCH_TRIES"
    log "query cap         : ${SEARCHBENCH_COLD_TIMEOUT}s cold / ${SEARCHBENCH_QUERY_TIMEOUT}s warm"
    log "timing            : client round-trip (psql \\timing / curl %{time_total})"
    log "restart between qs: $SEARCHBENCH_RESTART"
    log "storage           : $SEARCHBENCH_STORAGE"
    log "results file      : $SEARCHBENCH_RESULTS"

    [[ -f "$SEARCHBENCH_QUERIES" ]] || die "queries file not found: $SEARCHBENCH_QUERIES"

    # Global: on_exit reads them after a failure in this body, when its locals are gone.
    S3_LOCAL=no S3_PROVIDER="" s3_served0=0 s3_api0="{}" BUILD_RECORDED=no
    local s3_json="" s3_between_json="" s3_unlogged=0
    local s3_unlogged_by_api="{}" res_json="" start_json=""
    mkdir -p "$(dirname "$SEARCHBENCH_RESULTS")"
    TIMELINE="${SEARCHBENCH_RESULTS%.json}.timeline.jsonl"
    : > "$TIMELINE"
    [[ -x ./container ]] && CG_NAME=$(./container 2>/dev/null || true)
    log "container         : ${CG_NAME:-none (no CPU, disk I/O or memory per window)}"
    if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
        s3_setup
        if [[ "$S3_LOCAL" == yes ]]; then
            s3_api0=$("${LIB_DIR}/s3/minio" requests-by-api)
            s3_served0=$(jq '[.[]] | add // 0' <<< "$s3_api0")
        fi
    fi
    tl run_start
    trap on_exit EXIT

    # ---- load + index build: gated by --index (or SEARCHBENCH_INDEX=1) ---------
    # ON  -> full pipeline: install, (re)start, download, load, measure
    #        load_time + data_size, partial guard.
    # OFF -> query-only: (re)start the loaded engine and carry over
    #        load_time/data_size from the existing results file (don't clobber).
    # ./install runs BEFORE ./start (some adapters wipe+recreate the container in
    # install); skipping it in query-only mode preserves the data.
    local do_index="$DO_INDEX"   # from --index / SEARCHBENCH_INDEX
    log "mode              : $([[ $do_index == yes ]] && echo 'LOAD + INDEX (--index)' || echo 'query-only (read already-indexed)')"

    if [[ "$do_index" == yes ]]; then
        log "==> install"
        ./install
        # After install: an engine a broken run left behind is gone, and can no
        # longer write under the prefix once it is empty.
        if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
            "$SEARCHBENCH_PYTHON" "${LIB_DIR}/s3/s3tool.py" wipe "${SEARCHBENCH_S3_PREFIX}/"
        fi
    fi

    log "==> start"
    ./start >/dev/null 2>&1 || true
    check_loop

    # Determined before the load so the load record can carry it: which engine
    # build actually produced these numbers.
    local version os_name date_str
    version=$(get_version)
    os_name=$(get_os_name)
    date_str=$(date +%F)
    log "version: $version  os: $os_name  date: $date_str"
    [[ -n "$SEARCHBENCH_BUILD" ]] && log "build label       : $SEARCHBENCH_BUILD"

    local load_secs data_size settle_secs=null size_rule="" object_size=null object_count=null
    if [[ "$do_index" == yes ]]; then
        if [[ "$SEARCHBENCH_SKIP_DOWNLOAD" != "yes" ]]; then
            log "==> download corpus"
            "${LIB_DIR}/download-otel-logs"
        fi

        log "==> load"
        local load_start load_end
        tl load_start
        load_start=$(date +%s.%N)
        ./load
        sync
        load_end=$(date +%s.%N)
        tl load_end
        load_secs=$(awk -v s="$load_start" -v e="$load_end" 'BEGIN{printf "%.3f", e-s}')
        log "load time: ${load_secs}s"

        if [[ -x ./settle ]]; then
            log "==> settle"
            local settle_start settle_end
            tl settle_start
            settle_start=$(date +%s.%N)
            ./settle
            sync
            settle_end=$(date +%s.%N)
            tl settle_end
            settle_secs=$(awk -v s="$settle_start" -v e="$settle_end" 'BEGIN{printf "%.3f", e-s}')
            log "settle time: ${settle_secs}s"
        fi

        measure_data_size
        log "data size: ${data_size} bytes (${size_rule})"
        local footprint="$data_size"
        if [[ "$SEARCHBENCH_STORAGE" == s3 ]]; then
            read -r object_size object_count < <("$SEARCHBENCH_PYTHON" "${LIB_DIR}/s3/s3tool.py" usage "${SEARCHBENCH_S3_PREFIX}/")
            log "object store: ${object_size} bytes in ${object_count} objects"
            footprint=$(( data_size + object_size ))
        fi

        # Guard silent partial loads (OOM-killed COPY, broken glob). 1B+ rows
        # are well above 5 GB on disk.
        if [[ "$SEARCHBENCH_MIN_DATA_SIZE" -gt 0 && "$footprint" -lt "$SEARCHBENCH_MIN_DATA_SIZE" ]]; then
            die "data size ${footprint} bytes < min ${SEARCHBENCH_MIN_DATA_SIZE}; treating as partial load"
        fi

        # This run built the index, so it owns the record.
        write_load_record "$load_secs" "$data_size" "$version" "$os_name" "$date_str"
        BUILD_RECORDED=yes
    else
        # Query-only: this run built nothing, so it inherits the build's cost from
        # the load record rather than scavenging another variant's results file.
        local _lr
        if _lr=$(read_load_record); then
            load_secs="${_lr%% *}"
            data_size="${_lr##* }"
        else
            load_secs=null; data_size=null
            warn "no load record under ${LOAD_DIR}/ for ${SEARCHBENCH_DATASET}${SEARCHBENCH_BUILD:+ (build $SEARCHBENCH_BUILD)}; writing null load_time/data_size"
        fi
    fi

    mkdir -p "$(dirname "$SEARCHBENCH_RESULTS")"

    # Full per-query rows dumped here (one section each). Global so run_one_query
    # sees it. Override with SEARCHBENCH_QUERY_LOG.
    QUERY_LOG="${SEARCHBENCH_QUERY_LOG:-${SEARCHBENCH_RESULTS%.json}.results.log}"
    : > "$QUERY_LOG"
    log "query results -> $QUERY_LOG"

    # query_tags[] parallels result[]: {id,task,filter,freq} parsed from each
    # query's preceding `-- QNN task=... ...` tag (empty if none). The id lets
    # the UI align rows across engines that omit queries (e.g. OpenSearch joins).
    local result_json="[" first=1 qnum=1
    local qtags_json="[" qtfirst=1
    local explains_json="[" exfirst=1
    local explain_analyzes_json="[" exafirst=1
    local tg_id="" tg_task="" tg_filter="" tg_freq=""

    # Crash-safety: build JSON in .partial.json, rewrite after load and every
    # query, copy to final only at the end. A mid-run death leaves the partial.
    local partial="${SEARCHBENCH_RESULTS%.json}.partial.json"
    [[ "$DO_EXPLAIN" == yes ]] && [[ ! -x ./explain ]] && \
        warn "--explain set but no ./explain in this adapter; skipping explains"
    [[ "$DO_EXPLAIN_ANALYZE" == yes ]] && [[ ! -x ./explain-analyze ]] && \
        warn "--explain-analyze set but no ./explain-analyze in this adapter; skipping"
    write_json "$partial"        # post-load snapshot (no results yet)

    while IFS= read -r query; do
        # Tag line "-- Q42 task=join filter=term freq=hi": stash for the next
        # query, skip. Non-tag `--` lines fall through to the plain skip below.
        if [[ "$query" =~ ^[[:space:]]*--.*task= ]]; then
            # `|| true`: a tag may omit a field (e.g. Q56 has no freq=); a
            # failing grep under set -e/pipefail would otherwise abort.
            tg_id=$(printf '%s' "$query"     | grep -oE 'Q[0-9]+'         | head -1 || true)
            tg_task=$(printf '%s' "$query"   | grep -oE 'task=[a-z_]+'    | cut -d= -f2 || true)
            tg_filter=$(printf '%s' "$query" | grep -oE 'filter=[a-z,_]+' | cut -d= -f2 || true)
            tg_freq=$(printf '%s' "$query"   | grep -oE 'freq=[a-z]+'     | cut -d= -f2 || true)
            continue
        fi
        [[ -z "${query// }" ]] && continue
        [[ "$query" =~ ^[[:space:]]*-- ]] && continue
        log "==> Q${qnum}: ${query:0:80}..."
        local row
        row=$(run_one_query "$query" "$qnum")
        log "    Q${qnum} runs: $row"
        [[ $first -eq 0 ]] && result_json+=","
        first=0
        result_json+=$'\n        '"$row"
        [[ $qtfirst -eq 0 ]] && qtags_json+=","
        qtfirst=0
        qtags_json+=$'\n        '"$(jq -nc --arg id "$tg_id" --arg task "$tg_task" --arg filter "$tg_filter" --arg freq "$tg_freq" '{id:$id,task:$task,filter:$filter,freq:$freq}')"
        tg_id=""; tg_task=""; tg_filter=""; tg_freq=""

        # --explain: capture plan via ./explain (if present). Parallel to
        # result[]; separate call, doesn't affect recorded timing.
        if [[ "$DO_EXPLAIN" == yes ]]; then
            local exq=""
            [[ -x ./explain ]] && exq=$(printf '%s\n' "$query" | ./explain 2>&1 || true)
            [[ $exfirst -eq 0 ]] && explains_json+=","
            exfirst=0
            explains_json+=$'\n        '"$(jq -n --arg s "$exq" '$s')"
        fi
        # --explain-analyze: same but EXPLAIN ANALYZE (re-runs query). Stored
        # separately; UI prefers it over the plain plan.
        if [[ "$DO_EXPLAIN_ANALYZE" == yes ]]; then
            local exaq=""
            [[ -x ./explain-analyze ]] && exaq=$(printf '%s\n' "$query" | ./explain-analyze 2>&1 || true)
            [[ $exafirst -eq 0 ]] && explain_analyzes_json+=","
            exafirst=0
            explain_analyzes_json+=$'\n        '"$(jq -n --arg s "$exaq" '$s')"
        fi

        qnum=$((qnum + 1))
        write_json "$partial"    # flush after each query (crash-safe)
    done < "$SEARCHBENCH_QUERIES"

    # Optional adapter hook: runs once after all queries while the engine is
    # still up (a restart would reset in-memory stats). SereneDB uses it to
    # dump `select * from sdb_metrics` into sdb_metrics.txt.
    if [[ -x ./post-queries ]]; then
        log "==> post-queries"
        ./post-queries || warn "post-queries failed (ignored)"
    fi

    log "==> stop"
    tl final_stop_start
    ./stop >/dev/null 2>&1 || true
    wait_stopped
    tl final_stopped
    tl run_end
    [[ "$SEARCHBENCH_STORAGE" == s3 ]] && s3_account
    res_account
    # Per query, the seconds from starting the engine (caches already dropped) to
    # its first answer; null for a query run without a restart.
    start_json=$(jq -s -c --argjson n "$((qnum - 1))" '
        [.[] | select(.q != null and (.ev == "starting" or .ev == "ready"))] | group_by(.q)
        | map(select(any(.[]; .ev == "starting") and any(.[]; .ev == "ready"))
              | {key: (.[0].q | tostring),
                 value: ((map(select(.ev == "ready"))[0].t - map(select(.ev == "starting"))[0].t) * 1000 | round / 1000)})
        | from_entries as $d | [range(1; $n + 1) | $d[tostring]]' "$TIMELINE")

    # Final assembly -> partial, then promote to the real file. Copy-last means
    # an interrupted run never leaves a truncated results file.
    write_json "$partial"
    cp "$partial" "$SEARCHBENCH_RESULTS"
    rm -f "$partial"
    log "wrote $SEARCHBENCH_RESULTS"
}

main "$@"
