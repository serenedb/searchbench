#!/usr/bin/env python3
"""Build the `trace_lookup` dimension index for ES|QL LOOKUP JOIN.

One doc per TraceId (auto-generated _id, no stored _source) with boolean flags
for the B-side services used by the join queries (Q84-Q92): payment, frontend,
cart. ES|QL LOOKUP JOIN matches otel_logs rows to this index on TraceId (equality)
and enriches them with the flags; the join query then filters on a single-valued
boolean (e.g. has_payment == true) -- ES|QL can't compare a multivalued field
with ==, hence flags rather than a `services` array.

Built directly from the parquet corpus in ONE streamed pass (row group by row
group) rather than paginating a composite aggregation over the just-loaded ES
index. The old aggregation approach was the 100m load bottleneck: ~6250
sequential search+bulk round-trips over ~12.5M unique traces (~4.4h). Reading
two columns (TraceId, ServiceName) straight from parquet is I/O-bound and
finishes in minutes.

Correctness note: every join query filters `has_<B> == true`, so a trace that
touches NONE of the flag services can never survive the join -- we therefore
emit a doc ONLY for traces containing at least one flag service. A missing
TraceId in a lookup index yields null flags (== true is false), which is the
same drop. This shrinks the index from every trace to just the relevant ones.
"""
import os, sys, glob, queue, threading, time, requests
import orjson
import pyarrow.parquet as pq
import pyarrow.compute as pc

ES  = os.environ.get("ES_URL", "http://127.0.0.1:9201")
DST = os.environ.get("LOOKUP_INDEX", "trace_lookup")
DATA_DIR = os.environ.get("SEARCHBENCH_DATA_DIR")
FLAG_SERVICES = ["payment", "frontend", "cart"]   # B-side join services
# Auto-generated _ids and no _source (LOOKUP JOIN reads neither). A failed bulk
# is therefore not retried: a resend could index a document twice. The build
# fails instead, and the final count checks for the right number of documents.
THREADS = max(1, int(os.environ.get("LOOKUP_THREADS", "8")))
BULK = int(os.environ.get("LOOKUP_BULK", "20000"))

if not DATA_DIR or not os.path.isdir(DATA_DIR):
    sys.exit(f"SEARCHBENCH_DATA_DIR not set or not a dir: {DATA_DIR!r}")
files = sorted(glob.glob(os.path.join(DATA_DIR, "part_*.parquet")))
if not files:
    sys.exit(f"no part_*.parquet in {DATA_DIR}")

S = requests.Session()
S.delete(f"{ES}/{DST}")
props = {"TraceId": {"type": "keyword"}}
for s in FLAG_SERVICES:
    props[f"has_{s}"] = {"type": "boolean"}
r = S.put(f"{ES}/{DST}", json={
    "settings": {"index": {"mode": "lookup"}},
    "mappings": {"_source": {"enabled": False}, "properties": props},
})
r.raise_for_status()

T0 = time.time()                       # after the index exists: scan and build times start here

# tid -> bitmask over FLAG_SERVICES (bit i == service i present).
# Streamed per batch: only flag-service rows materialise to Python, so work
# scales with the relevant subset, not the whole corpus.
BIT = {s: 1 << i for i, s in enumerate(FLAG_SERVICES)}
flags = {}
for path in files:
    pf = pq.ParquetFile(path)
    for batch in pf.iter_batches(columns=["TraceId", "ServiceName"], batch_size=1_000_000):
        svc = batch.column("ServiceName")
        tid = batch.column("TraceId")
        for s, bit in BIT.items():
            sel = pc.equal(svc, s)
            if not pc.any(sel).as_py():
                continue
            for t in pc.unique(pc.filter(tid, sel)).to_pylist():
                if t:                       # skip empty
                    flags[t] = flags.get(t, 0) | bit

SCAN_S = time.time() - T0
# Bulk-index one doc per relevant trace: LOOKUP_THREADS senders each build their bulk body and post it.
q = queue.Queue(maxsize=THREADS * 2)
errors = []


# Each document is {"TraceId": ..., "has_<service>": bool, ...}. The flags only have 2**len(FLAG_SERVICES) values, so the
# text after the TraceId is built once per bitmask and the body is a bytes join with orjson used for the TraceId alone.
ACTION = b'{"index":{}}\n'
SUFFIX = [b"," + orjson.dumps({f"has_{svc}": bool(mask & (1 << i)) for i, svc in enumerate(FLAG_SERVICES)})[1:] + b"\n"
          for mask in range(1 << len(FLAG_SERVICES))]


def body_of(items):
    dumps = orjson.dumps
    return b"".join([ACTION + b'{"TraceId":' + dumps(tid) + SUFFIX[mask] for tid, mask in items])


def sender():
    sess = requests.Session()
    while True:
        items = q.get()
        if items is None:
            return
        if errors:
            # a bulk already failed: drain, send nothing more
            continue
        try:
            br = sess.post(f"{ES}/{DST}/_bulk", headers={"Content-Type": "application/x-ndjson"},
                           params={"filter_path": "errors,items.*.error"}, data=body_of(items))
            br.raise_for_status()
            resp = br.json()
            if resp.get("errors"):
                first = next((it[op]["error"] for it in resp.get("items", []) for op in it if "error" in it[op]), None)
                raise RuntimeError(f"bulk item errors, first: {first}")
        except Exception as e:
            errors.append(repr(e))


workers = [threading.Thread(target=sender) for _ in range(THREADS)]
for w in workers:
    w.start()
batch = []
for item in flags.items():
    batch.append(item)
    if len(batch) >= BULK:
        q.put(batch)
        batch = []
        if errors:
            break
if batch and not errors:
    q.put(batch)
for _ in workers:
    q.put(None)
for w in workers:
    w.join()
if errors:
    sys.exit(f"bulk failed building {DST}: {errors[0]}")

S.post(f"{ES}/{DST}/_refresh").raise_for_status()
# Every trace exactly once: a count above or below the unique trace count means lost or duplicated documents.
count = S.get(f"{ES}/{DST}/_count").json()["count"]
if count != len(flags):
    sys.exit(f"{DST}: expected {len(flags)} documents, index has {count}")
BUILD_S = time.time() - T0

# Recommended: merge to one segment. The index is derived and read-only from here on.
t1 = time.time()
S.post(f"{ES}/{DST}/_forcemerge", params={"max_num_segments": 1}).raise_for_status()   # blocks until the merge is done
S.post(f"{ES}/{DST}/_flush").raise_for_status()
nseg = len(S.get(f"{ES}/_cat/segments/{DST}", params={"format": "json"}).json())
if nseg != 1:
    sys.exit(f"{DST}: expected 1 segment after the merge, found {nseg}")
print(f"{DST}: {count} traces ({THREADS} sender threads), scan {SCAN_S:.0f} s, build {BUILD_S:.0f} s, "
      f"merge to 1 segment {time.time() - t1:.0f} s", file=sys.stderr)
