#!/usr/bin/env python3
"""Object-store requests and traffic of one run, from the store's own request
log, split into the run's windows (lib/windows.py).

  account.py [--gcs] <timeline.jsonl> <log dir> <bucket> <prefix> [<archive.jsonl.gz>]

The log is MinIO's audit log (audit-<day>.jsonl), or with --gcs Cloud Storage's
usage logs (the CSV objects of the bucket's log bucket), which have no ranges
and no time to first byte: those stay null. A request is the run's when it names
the bucket and an object or a listing at or under the prefix, a listing of a
folder above it, or no object at all: another run's prefix in the same bucket
stays out. A request belongs to the window it
started in. Anything outside the windows is `between`. Requests of the driver
itself (user agent searchbench-driver) are left out of the windows and counted
apart. Per window: requests by cost class and by operation, bytes to and from
the store, errors and their status codes, distinct objects, ranged reads, the
store's time to first byte and to response, and the most requests in flight at
once. A load or settle the run did not have (an adapter without ./settle) is
null, not a window of zeros. The archive keeps the run's log entries of the
bucket, so later metrics need no rerun. Prints one JSON object.
"""
import bisect
import csv
import datetime
import glob
import gzip
import json
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from windows import read_events, tries_of, windows  # noqa: E402

CLASSES = ('get', 'put', 'post', 'delete', 'list', 'head', 'other')
API_CLASS = {
    'GetObject': 'get', 'SelectObjectContent': 'get',
    'HeadObject': 'head', 'HeadBucket': 'head',
    'ListObjectsV1': 'list', 'ListObjectsV2': 'list', 'ListObjectsV2M': 'list',
    'ListObjectVersions': 'list', 'ListObjectVersionsM': 'list',
    'ListMultipartUploads': 'list', 'ListObjectParts': 'list', 'ListBuckets': 'list',
    'PutObject': 'put', 'PutObjectPart': 'put', 'CopyObject': 'put', 'CopyObjectPart': 'put',
    'NewMultipartUpload': 'post', 'CompleteMultipartUpload': 'post',
    'DeleteMultipleObjects': 'post', 'RestoreObject': 'post',
    'DeleteObject': 'delete', 'AbortMultipartUpload': 'delete', 'DeleteBucket': 'delete',
}
DRIVER_AGENT = 'searchbench-driver'


def epoch(ts):
    if ts.endswith('Z'):
        date, _, frac = ts[:-1].partition('.')
        base = datetime.datetime.strptime(date, '%Y-%m-%dT%H:%M:%S').replace(tzinfo=datetime.timezone.utc)
        return base.timestamp() + (float('0.' + frac) if frac else 0.0)
    return datetime.datetime.fromisoformat(ts).timestamp()


def nanos(v):
    if v is None or v == '':
        return None
    if isinstance(v, str):
        v = v[:-2] if v.endswith('ns') else v
    return int(v)


class Window:
    def __init__(self):
        self.requests = dict.fromkeys(CLASSES, 0)
        self.by_api = {}
        self.bytes_in = self.bytes_out = self.errors = self.ranged = 0
        self.ranged_known = True
        self.status = {}
        self.objects = set()
        self.ttr = []
        self.ttfb = []
        self.spans = []

    def add(self, r):
        self.requests[API_CLASS.get(r['api'], 'other')] += 1
        self.by_api[r['api']] = self.by_api.get(r['api'], 0) + 1
        self.bytes_in += r['rx']
        self.bytes_out += r['tx']
        if r['status'] >= 400:
            self.errors += 1
        if r['status'] >= 300:
            self.status[str(r['status'])] = self.status.get(str(r['status']), 0) + 1
        if r['object']:
            self.objects.add(r['object'])
        if r['ranged'] is None:
            self.ranged_known = False
        elif r['ranged']:
            self.ranged += 1
        if r['ttr'] is not None:
            self.ttr.append(r['ttr'])
            self.spans.append((r['start'], r['end']))
        if r['ttfb'] is not None:
            self.ttfb.append(r['ttfb'])

    @staticmethod
    def stats(ns, with_sum):
        if not ns:
            return None
        ns = sorted(ns)
        pick = lambda p: round(ns[min(len(ns) - 1, int(p * len(ns)))] / 1e6, 3)  # noqa: E731
        out = {'p50': pick(0.5), 'p99': pick(0.99), 'max': round(ns[-1] / 1e6, 3)}
        if with_sum:
            out['sum'] = round(sum(ns) / 1e6, 3)
        return out

    def peak_inflight(self):
        edges = sorted([(s, 1) for s, _ in self.spans] + [(e, -1) for _, e in self.spans],
                       key=lambda x: (x[0], x[1]))
        cur = peak = 0
        for _, d in edges:
            cur += d
            peak = max(peak, cur)
        return peak

    def out(self):
        return {'requests': self.requests, 'by_api': self.by_api,
                'bytes_in': self.bytes_in, 'bytes_out': self.bytes_out,
                'errors': self.errors, 'status': self.status,
                'objects': len(self.objects), 'ranged': self.ranged if self.ranged_known else None,
                'ttr_ms': self.stats(self.ttr, True), 'ttfb_ms': self.stats(self.ttfb, False),
                'peak_inflight': self.peak_inflight()}


def minio_lines(audit_dir, run0, run1):
    """Every day's log the run spans, and the next day's: an entry the receiver
    writes after midnight lands there."""
    day = datetime.datetime.fromtimestamp(run0, datetime.timezone.utc).date()
    last = datetime.datetime.fromtimestamp(run1, datetime.timezone.utc).date() + datetime.timedelta(days=1)
    days = []
    while day <= last:
        days.append(day.strftime('%Y%m%d'))
        day += datetime.timedelta(days=1)
    for path in (p for d in days for p in glob.glob(os.path.join(audit_dir, f'audit-{d}.jsonl'))):
        with open(path, 'rb') as f:
            yield from f


def minio_request(line):
    e = json.loads(line)
    if e.get('trigger', 'incoming') != 'incoming':
        return None
    api = e.get('api') or {}
    end = epoch(e['time'])
    ttr = nanos(api.get('timeToResponseInNS'))
    return {'end': end, 'start': end - (ttr or 0) / 1e9, 'bucket': api.get('bucket'),
            'api': api.get('name', '?'), 'rx': int(api.get('rx', 0)), 'tx': int(api.get('tx', 0)),
            'status': int(api.get('statusCode', 0)), 'ttr': ttr,
            'ttfb': nanos(api.get('timeToFirstByteInNS')), 'object': api.get('object') or '',
            'prefix': (e.get('requestQuery') or {}).get('prefix') or '',
            'ranged': 'Range' in (e.get('requestHeader') or {}), 'agent': e.get('userAgent') or ''}


def minio_source(log_dir, run0, run1):
    for line in minio_lines(log_dir, run0, run1):
        r = minio_request(line)
        if r is not None:
            yield line, r


def gcs_api(method, obj, params):
    if obj:
        if method in ('GET', 'HEAD'):
            return 'GetObject' if method == 'GET' else 'HeadObject'
        if method == 'PUT':
            return 'PutObjectPart' if 'partNumber' in params else 'PutObject'
        if method == 'POST':
            return 'NewMultipartUpload' if 'uploads' in params else 'CompleteMultipartUpload'
        if method == 'DELETE':
            return 'AbortMultipartUpload' if 'uploadId' in params else 'DeleteObject'
    elif method == 'GET':
        if 'uploads' in params:
            return 'ListMultipartUploads'
        if 'location' in params:
            return 'GetBucketLocation'
        return 'ListObjectsV2' if params.get('list-type') == ['2'] else 'ListObjectsV1'
    elif method == 'HEAD':
        return 'HeadBucket'
    elif method == 'POST' and 'delete' in params:
        return 'DeleteMultipleObjects'
    return f'{method}_{"Object" if obj else "Bucket"}'


def gcs_request(row):
    end = int(row['time_micros']) / 1e6
    took = int(row.get('time_taken_micros') or 0)
    obj = row.get('cs_object') or ''
    params = urllib.parse.parse_qs(urllib.parse.urlsplit(row.get('cs_uri') or '').query, keep_blank_values=True)
    return {'end': end, 'start': end - took / 1e6, 'bucket': row.get('cs_bucket'),
            'api': gcs_api(row.get('cs_method', '?'), obj, params),
            'rx': int(row.get('cs_bytes') or 0), 'tx': int(row.get('sc_bytes') or 0),
            'status': int(row.get('sc_status') or 0), 'ttr': took * 1000, 'ttfb': None,
            'object': obj, 'prefix': (params.get('prefix') or [''])[0],
            'ranged': None, 'agent': row.get('cs_user_agent') or ''}


def gcs_source(log_dir, run0, run1):
    for path in sorted(p for p in glob.glob(os.path.join(log_dir, '*')) if '_usage_' in os.path.basename(p)):
        with open(path, newline='') as f:
            for row in csv.DictReader(f):
                yield (json.dumps(row, separators=(',', ':')) + '\n').encode(), gcs_request(row)


def ours(key, prefix):
    return not key or key == prefix or key.startswith(prefix + '/') or prefix.startswith(key)


def main(timeline, log_dir, bucket, prefix, archive=None, source=minio_source):
    prefix = prefix.rstrip('/')
    events = read_events(timeline)
    run0 = next(e['t'] for e in events if e['ev'] == 'run_start')
    run1 = next(e['t'] for e in events if e['ev'] == 'run_end')
    wins, queries = windows(events)
    starts = [w[0] for w in wins]

    named = {k: Window() for k in ('load', 'settle', 'between', 'total')}
    per_query = {q: {'start': Window(), 'tries': {}, 'after': Window()} for q in queries}
    driver = entries = 0
    logged = {}
    sink = gzip.open(archive, 'wb') if archive else None
    for line, r in source(log_dir, run0, run1):
        if not run0 <= r['end'] <= run1:
            continue
        entries += 1
        logged[r['api'].lower()] = logged.get(r['api'].lower(), 0) + 1
        if r['bucket'] != bucket or not ours(r['object'] or r['prefix'], prefix):
            continue
        if sink:
            sink.write(line)
        if DRIVER_AGENT in r['agent']:
            driver += 1
            continue
        named['total'].add(r)
        k = bisect.bisect_right(starts, r['start']) - 1
        key = wins[k][2] if k >= 0 and r['start'] < wins[k][1] else ('between',)
        if key[0] in ('load', 'settle', 'between'):
            named[key[0]].add(r)
        elif key[2] == 'try':
            per_query[key[1]]['tries'].setdefault(key[3], Window()).add(r)
        else:
            per_query[key[1]][key[2]].add(r)
    if sink:
        sink.close()

    tries = tries_of(events)
    result = {k: w.out() for k, w in named.items()}
    present = {w[2] for w in wins}
    for k in ('load', 'settle'):
        if (k,) not in present:
            result[k] = None
    result.update(driver_requests=driver, audit_entries=entries, logged_by_api=logged)
    result['queries'] = [{'q': q,
                          'start': v['start'].out(),
                          'tries': [v['tries'].get(i, Window()).out() for i in tries.get(q, [])],
                          'after': v['after'].out()}
                         for q, v in sorted(per_query.items())]
    json.dump(result, sys.stdout, separators=(',', ':'))
    print()


if __name__ == '__main__':
    args = sys.argv[1:]
    src = minio_source
    if args and args[0] == '--gcs':
        args, src = args[1:], gcs_source
    if len(args) not in (4, 5):
        sys.exit(__doc__)
    main(*args, source=src)
