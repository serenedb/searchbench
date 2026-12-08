# Shared settings for the SearchBench Pinot adapter.
# Everything here is overridable from the environment so the same adapter runs
# on a laptop and on a benchmark box without edits.

# --- backend -----------------------------------------------------------------
# docker (default) runs the four components as four containers from the official
# image, like every other adapter here. native runs them as four JVMs from an
# unpacked distribution, which is what PINOT_DIST / provision-*.sh are for.
: "${PINOT_BACKEND:=docker}"
# Pinned to a dated master snapshot rather than a release: the adapter needs
# AlphanumericAnalyzer (apache/pinot#20292, merged 2026-11-23), which is not in
# 1.6.0. apachepinot/pinot publishes one of these per day; the tag is
# <version>-<commit>-<date>.
: "${PINOT_IMAGE:=apachepinot/pinot:1.7.0-SNAPSHOT-8e04f6e460-20261207}"
: "${PINOT_CONTAINER_PREFIX:=searchbench-pinot}"
: "${PINOT_IMAGE_HOME:=/opt/pinot}"

# --- where Pinot lives (native backend only) ---------------------------------
if [[ "$PINOT_BACKEND" == native ]]; then
    # PINOT_DIST must point at an unpacked distribution (the dir containing bin/).
    if [[ -z "${PINOT_DIST:-}" ]]; then
        for _c in /data/pinot-dist \
                  "$HOME/pinot-dist" \
                  /opt/pinot \
                  "$HOME/Documents/GitHub/pinot/pinot-distribution/target/apache-pinot-"*-bin/apache-pinot-*-bin; do
            [[ -x "$_c/bin/pinot-admin.sh" ]] && { PINOT_DIST="$_c"; break; }
        done
    fi
    : "${PINOT_DIST:?set PINOT_DIST to an unpacked Pinot distribution (the dir containing bin/)}"

    # JDK: explicit override wins, else a JDK already on PATH, else macOS java_home.
    if [[ -z "${PINOT_JAVA_HOME:-}" ]]; then
        if [[ -n "${JAVA_HOME:-}" && -x "${JAVA_HOME}/bin/java" ]]; then
            PINOT_JAVA_HOME="$JAVA_HOME"
        elif command -v java >/dev/null 2>&1; then
            PINOT_JAVA_HOME="$(dirname "$(dirname "$(command -v java)")")"
        elif [[ -x /usr/libexec/java_home ]]; then
            PINOT_JAVA_HOME="$(/usr/libexec/java_home 2>/dev/null)"
        fi
    fi
    JAVA_HOME="${PINOT_JAVA_HOME:?no JDK found; set PINOT_JAVA_HOME}"
    export JAVA_HOME

    # pinot-admin.sh selects the JVM from JAVA_HOME but detects the version with a bare `java`, and
    # only adds the --add-opens flags when that detection yields >11. With a JDK that is not on PATH
    # (e.g. unpacked from a tarball) detection returns empty, the flags are dropped, and the service
    # dies in Jersey with InaccessibleObjectException. Keep the chosen JDK first on PATH.
    export PATH="$JAVA_HOME/bin:$PATH"

    # Fail fast on a JDK older than the one the distribution was built with. Otherwise every component
    # dies with an UnsupportedClassVersionError buried in its own log and the driver just reports a
    # 60s timeout.
    _java_major=$("$JAVA_HOME/bin/java" -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+).*/\1/')
    if [[ "${_java_major:-0}" -lt "${PINOT_MIN_JAVA:-21}" ]]; then
        echo "JDK ${_java_major} at $JAVA_HOME is older than the required ${PINOT_MIN_JAVA:-21}." >&2
        echo "Set PINOT_JAVA_HOME to a matching JDK (the distribution's class files decide this)." >&2
        exit 1
    fi
    ADMIN="$PINOT_DIST/bin/pinot-admin.sh"
fi

# --- where data lives --------------------------------------------------------
# On a benchmark box point PINOT_WORK at the big disk; it holds segments,
# the deep store and the sharded corpus, and ./install wipes it.
: "${PINOT_WORK:=$HOME/sb-pinot-work}"
# Segment build scratch. Amazon Linux 2023 mounts /tmp as a tmpfs sized at 50%
# of RAM, so Pinot's default scratch is RAM: 16 concurrent builds then compete
# with the JVM heaps for the same memory and the job dies in
# BaseSegmentCreator.close(). Keep scratch on the data disk.
: "${PINOT_TMPDIR:=$PINOT_WORK/tmp}"
: "${PINOT_TABLE:=otel_logs}"

# --- ports / cluster ---------------------------------------------------------
: "${ZK_PORT:=2191}"
: "${CONTROLLER_PORT:=9000}"
: "${BROKER_PORT:=8099}"
: "${SERVER_PORT:=8098}"
: "${SERVER_ADMIN_PORT:=8097}"
: "${PINOT_CLUSTER:=searchbench}"

# --- machine sizing ----------------------------------------------------------
# Heap and parallelism are derived from the machine, never fixed: this adapter
# has to be right on a 20GB laptop VM and on a 128GB benchmark box without edits.
#
# Under the docker backend the numbers come from `docker info`, not from the
# host, because that is what the containers will actually see. The two agree on
# Linux, where containers share the host kernel; they do NOT agree on macOS,
# where docker runs inside a Linux VM with its own CPU and memory allotment.
_sb_cpus=""
_sb_ram_kb=""
if [[ "$PINOT_BACKEND" == docker ]] && command -v docker >/dev/null 2>&1; then
    _sb_info=$(docker info --format '{{.NCPU}} {{.MemTotal}}' 2>/dev/null || true)
    if [[ "$_sb_info" =~ ^[0-9]+\ [0-9]+$ ]]; then
        _sb_cpus=${_sb_info% *}
        _sb_ram_kb=$(( ${_sb_info#* } / 1024 ))
    fi
fi
if [[ -z "$_sb_cpus" ]]; then
    _sb_cpus=$( (command -v nproc >/dev/null && nproc) || sysctl -n hw.ncpu 2>/dev/null || echo 8 )
fi
# Test for the file rather than relying on the exit status of a pipe: `grep
# /proc/meminfo | awk` exits 0 even when grep found nothing, so the `||` branch
# never fires and the whole detection silently yields an empty string. That
# floors every heap at its minimum, which looks like a deliberate setting.
if [[ -z "$_sb_ram_kb" ]]; then
    if [[ -r /proc/meminfo ]]; then
        _sb_ram_kb=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
    elif _sb_bytes=$(sysctl -n hw.memsize 2>/dev/null); then
        _sb_ram_kb=$(( _sb_bytes / 1024 ))
    fi
fi
[[ "$_sb_ram_kb" =~ ^[0-9]+$ ]] || { echo "could not determine machine RAM; set SERVER_XMX and INGEST_XMX explicitly" >&2; exit 1; }
_sb_ram_gb=$(( _sb_ram_kb / 1024 / 1024 ))
(( _sb_ram_gb < 1 )) && _sb_ram_gb=1

# clamp <value> <min> <max>
_clamp() { local v=$1 lo=$2 hi=$3; (( v < lo )) && v=$lo; (( v > hi )) && v=$hi; echo "$v"; }

# --- segment sizing ----------------------------------------------------------
# A segment is Pinot's unit of query parallelism AND of Lucene index build, so
# it must scale with the corpus: one 1B-row segment would serialise the whole
# scan onto a single thread and build one enormous Lucene index. Target rows per
# segment, floored at the core count so a small corpus still parallelises.
: "${PINOT_ROWS_PER_SEGMENT:=4000000}"
: "${PINOT_SEGMENTS:=}"                      # explicit override; else derived in ./load
: "${PINOT_MIN_SEGMENTS:=$_sb_cpus}"

# --- heap --------------------------------------------------------------------
# Fractions of machine RAM, not fixed figures. Pinot leans on the page cache for
# mmap'd segments, so the server deliberately does NOT take most of RAM.
#
# SEARCHBENCH_HEAP is the cross-engine knob the Elasticsearch, OpenSearch and
# CrateDB adapters already honour, so that a run comparing JVM engines is not
# accidentally comparing heaps. Honour it here too, and fall back to a fraction
# of RAM when it is unset.
if [[ -z "${SERVER_XMX:-}" ]]; then
    if [[ -n "${SEARCHBENCH_HEAP:-}" ]]; then
        SERVER_XMX="$SEARCHBENCH_HEAP"
    else
        SERVER_XMX="$(_clamp $(( _sb_ram_gb * 25 / 100 )) 2 64)G"
    fi
fi
: "${CONTROLLER_XMX:=$(_clamp $(( _sb_ram_gb * 5 / 100 )) 1 2)G}"
: "${BROKER_XMX:=$(_clamp $(( _sb_ram_gb * 10 / 100 )) 1 4)G}"
# Segment generation runs every build concurrently, each holding a Lucene
# buffer, so this is the one heap that scales with the work rather than sitting
# idle. It used to default to a flat 32G, which was the 128GB box's number and
# nothing else's.
: "${INGEST_XMX:=$(_clamp $(( _sb_ram_gb * 25 / 100 )) 2 32)G}"

# --- query parallelism -------------------------------------------------------
# Derived from the box, not fixed, for the same reason as the heap above.
#
# The single-stage engine fans segment scans across threads, but its per-query ceiling is
# max(1, min(10, availableProcessors() / 2)) -- i.e. 10 on anything with 20+ cores, NOT the core
# count. The per-query `maxExecutionThreads` option overrides it as long as the server-level
# max.execution.threads is left at its -1 default. Measured on a 32-core box at 1B: 1.51x geomean
# over the non-join queries, and 64 bought nothing over 32, so track the core count.
: "${SEARCHBENCH_MAX_EXEC_THREADS:=$_sb_cpus}"

# Workers per intermediate (join) stage. WorkerManager defaults this to 1, so on a single server
# the whole join stage runs on ONE worker. 8 measured fastest at 1B on 32 cores; 4 and 16 were
# close, 32 slower and 64 clearly worse, so this plateaus rather than tracking the core count.
: "${SEARCHBENCH_STAGE_PARALLELISM:=8}"
export SEARCHBENCH_MAX_EXEC_THREADS SEARCHBENCH_STAGE_PARALLELISM

# --- docker wiring -----------------------------------------------------------
# host networking keeps the measured path identical to the native backend: the
# broker binds the host port directly, with no bridge NAT between the driver and
# the query. It only exists on a Linux host, which is what the benchmark box is.
# Elsewhere (macOS, where docker runs in a VM) fall back to a user-defined
# bridge, publish the ports, and let the containers address each other by name.
: "${PINOT_DOCKER_NET:=auto}"
if [[ "$PINOT_DOCKER_NET" == auto ]]; then
    if [[ "$(uname -s)" == Linux ]]; then PINOT_DOCKER_NET=host; else PINOT_DOCKER_NET=bridge; fi
fi
PINOT_NETWORK="${PINOT_CONTAINER_PREFIX}-net"

# Where the components find each other. Under host networking that is plain
# localhost; under bridge it is the container name, which docker's embedded DNS
# resolves inside the user-defined network.
if [[ "$PINOT_BACKEND" == docker && "$PINOT_DOCKER_NET" == bridge ]]; then
    ZK_ADDRESS="${PINOT_CONTAINER_PREFIX}-zookeeper:${ZK_PORT}"
    CONTROLLER_INTERNAL="http://${PINOT_CONTAINER_PREFIX}-controller:${CONTROLLER_PORT}"
else
    ZK_ADDRESS="localhost:${ZK_PORT}"
    CONTROLLER_INTERNAL="http://localhost:${CONTROLLER_PORT}"
fi

# Run as the invoking user so everything under $PINOT_WORK stays host-owned:
# ./install has to be able to rm -rf it, and a root-owned work dir would need a
# throwaway root container to clear (ClickHouse's adapter does exactly that).
#
# A bare --user is not enough. The uid then has no passwd entry inside the
# container, and segment generation reads Parquet through Hadoop, whose
# UserGroupInformation resolves the effective user via getpwuid before it will
# open a FileSystem. Without an entry every segment build dies with
# "Invalid UID, could not determine effective user". So synthesise /etc/passwd
# and /etc/group from the image's own, with our uid appended, and mount them.
# Running as root needs none of this: uid 0 is already in the image's passwd,
# and anything it writes is removable by the same root that wrote it.
pinot_running_as_root() { [[ "$(id -u)" -eq 0 ]]; }

pinot_identity_dir() { echo "${PINOT_WORK}/etc"; }

pinot_ensure_identity() {
    pinot_running_as_root && return 0
    local dir; dir="$(pinot_identity_dir)"
    [[ -s "$dir/passwd" && -s "$dir/group" ]] && return 0
    mkdir -p "$dir"
    docker run --rm --entrypoint cat "$PINOT_IMAGE" /etc/passwd > "$dir/passwd"
    docker run --rm --entrypoint cat "$PINOT_IMAGE" /etc/group  > "$dir/group"
    # Drop any entry that already claims our uid/gid, then add ours.
    local uid gid
    uid="$(id -u)"; gid="$(id -g)"
    awk -F: -v u="$uid" '$3 != u' "$dir/passwd" > "$dir/passwd.tmp"
    printf 'searchbench:x:%s:%s::%s:/sbin/nologin\n' "$uid" "$gid" "$PINOT_WORK" >> "$dir/passwd.tmp"
    mv "$dir/passwd.tmp" "$dir/passwd"
    awk -F: -v g="$gid" '$3 != g' "$dir/group" > "$dir/group.tmp"
    printf 'searchbench:x:%s:\n' "$gid" >> "$dir/group.tmp"
    mv "$dir/group.tmp" "$dir/group"
}

# The identity + data mounts every container needs, component or ingestion job.
pinot_docker_identity() {
    printf '%s\n' -v "${PINOT_WORK}:${PINOT_WORK}" -e "HOME=${PINOT_WORK}"
    pinot_running_as_root && return 0
    local dir; dir="$(pinot_identity_dir)"
    printf '%s\n' --user "$(id -u):$(id -g)" \
        -v "${dir}/passwd:/etc/passwd:ro" \
        -v "${dir}/group:/etc/group:ro"
}

# docker args shared by every component container.
#
# Deliberately absent: --cpus and -m. Neither is a safety net here, both are
# measurement bugs. --cpus would make Runtime.availableProcessors() inside the
# JVM report the cgroup quota, silently shrinking every thread pool Pinot sizes
# from it. -m counts page cache against the cgroup, and Pinot serves mmap'd
# segments out of page cache, so a limit would have the kernel reclaim the very
# pages the benchmark is measuring. No other adapter here constrains either.
pinot_docker_common() {
    local name="$1" cname="${PINOT_CONTAINER_PREFIX}-$1"
    printf '%s\n' -d --name "$cname" \
        --ulimit nofile=262144:262144 \
        -e "LOG_ROOT=${PINOT_WORK}/logs" \
        -e "PINOT_COMPONENT=${name}"
    pinot_docker_identity
    if [[ "$PINOT_DOCKER_NET" == host ]]; then
        # No --hostname here: it buys nothing when the container shares the
        # host's network namespace, and older docker rejects the combination
        # outright ("conflicting options: hostname and the network mode").
        printf '%s\n' --network host
    else
        # Pinot registers in Helix under the hostname it sees, and the broker
        # then dials the server by that name, so it has to be one docker's
        # embedded DNS resolves. The container name is already an alias; make
        # the hostname match it.
        printf '%s\n' --hostname "$cname" --network "$PINOT_NETWORK" --network-alias "$cname"
        # Only the ports the host side talks to: ./check and ./query curl the
        # controller, broker and server admin, and ./start pokes ZK directly.
        case "$name" in
            zookeeper)  printf '%s\n' -p "${ZK_PORT}:${ZK_PORT}" ;;
            controller) printf '%s\n' -p "${CONTROLLER_PORT}:${CONTROLLER_PORT}" ;;
            broker)     printf '%s\n' -p "${BROKER_PORT}:${BROKER_PORT}" ;;
            server)     printf '%s\n' -p "${SERVER_ADMIN_PORT}:${SERVER_ADMIN_PORT}" ;;
        esac
    fi
}

# The image presets JAVA_OPTS to a 4G heap (see its Dockerfile). Passing our own
# is not optional: forget it and the server runs on 4G instead of its share of
# the machine, which looks like a Pinot result rather than a configuration
# mistake. -Dpinot.admin.system.exit=true is kept from the image so a component
# that fails to start exits non-zero and the container dies, instead of hanging.
pinot_java_opts() {  # pinot_java_opts <xmx>
    local conf="${PINOT_IMAGE_HOME}/conf/log4j2.xml"
    [[ "$PINOT_BACKEND" == native ]] && conf="${PINOT_DIST}/conf/log4j2.xml"
    echo "-Xms1G -Xmx$1 -Dpinot.admin.system.exit=true -Djava.io.tmpdir=${PINOT_TMPDIR} -Dlog4j2.configurationFile=${conf}"
}

CONTROLLER="http://localhost:${CONTROLLER_PORT}"
BROKER="http://localhost:${BROKER_PORT}"
