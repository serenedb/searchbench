"""Load SearchBench parquet parts into the Solr core `otel_logs`, one process per row group."""
import json, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import pyarrow as pa, pyarrow.parquet as pq, requests

PROCESSES = int(os.environ.get("SOLR_LOAD_PROCESSES", max(1, (os.cpu_count() or 2) // 2)))


def post(url, **kwargs):
    for attempt in range(5):
        try:
            requests.post(url, timeout=900, **kwargs).raise_for_status()
            return
        except requests.RequestException:
            if attempt == 4:
                raise
            time.sleep(2 ** attempt)


def send(task):
    url, path, group = task
    sent = 0
    for batch in pq.ParquetFile(path).read_row_group(group).to_batches(max_chunksize=5000):
        nanos = batch.column("Timestamp").cast(pa.int64()).to_pylist()
        docs = []
        for n, row in zip(nanos, batch.drop_columns(["Timestamp", "TimestampTime"]).to_pylist()):
            d = {k: (json.dumps(dict(v)) if isinstance(v, list) else v)
                 for k, v in row.items() if v is not None and not (k == "TraceId" and v == "")}
            d["Timestamp"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(n // 10**9)) + ".%03dZ" % (n // 10**6 % 1000)
            docs.append(d)
        post(url + "/update", json=docs)
        sent += len(docs)
    return sent


if __name__ == "__main__":
    url = sys.argv[1] + "/otel_logs"
    post(url + "/update", json={"delete": {"query": "*:*"}})
    tasks = [(url, p, g) for p in sys.argv[2:] for g in range(pq.ParquetFile(p).num_row_groups)]
    with ProcessPoolExecutor(PROCESSES) as pool:
        sent = sum(pool.map(send, tasks))
    requests.get(url + "/update", params={"commit": "true", "waitSearcher": "true"}, timeout=900).raise_for_status()
    found = requests.get(url + "/query", params={"q": "*:*", "rows": 0}, timeout=60).json()["response"]["numFound"]
    print(f"[load] sent {sent}, searchable {found}")
    sys.exit(0 if found == sent else 1)
