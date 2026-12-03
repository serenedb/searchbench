#!/usr/bin/env python3
"""Object-store requests and traffic of one run, from the store's own request
log, split into the run's windows.

  account.py <timeline.jsonl> <audit dir> <bucket>

The driver's timeline marks the windows: load, settle and, per query, `start`
(from the engine stopped to the engine answering), each try, and `after` (the
rest of the query's span, until the next query's engine has stopped: work a
killed try leaves on the server lands here). Anything else in the run is
`between`. Requests of the driver itself (user agent searchbench-driver) are
left out. Prints one JSON object.
"""
import bisect
import datetime
import glob
import json
import os
import sys

CLASSES = ('get', 'put', 'post', 'delete', 'list', 'head', 'other')
API_CLASS = {
    'GetObject': 'get',
    'HeadObject': 'head', 'HeadBucket': 'head',
    'ListObjectsV1': 'list', 'ListObjectsV2': 'list', 'ListObjectsV2M': 'list',
    'ListObjectVersions': 'list', 'ListObjectVersionsM': 'list',
    'ListMultipartUploads': 'list', 'ListObjectParts': 'list', 'ListBuckets': 'list',
    'PutObject': 'put', 'PutObjectPart': 'put', 'CopyObject': 'put', 'CopyObjectPart': 'put',
    'NewMultipartUpload': 'post', 'CompleteMultipartUpload': 'post',
    'DeleteMultipleObjects': 'post', 'SelectObjectContent': 'post', 'RestoreObject': 'post',
    'DeleteObject': 'delete', 'AbortMultipartUpload': 'delete', 'DeleteBucket': 'delete',
}
DRIVER_AGENT = 'searchbench-driver'


def zero(by_api=False):
    c = {'requests': dict.fromkeys(CLASSES, 0), 'bytes_in': 0, 'bytes_out': 0, 'errors': 0}
    if by_api:
        c['by_api'] = {}
    return c


def add(c, api, rx, tx, status):
    c['requests'][API_CLASS.get(api, 'other')] += 1
    c['bytes_in'] += rx
    c['bytes_out'] += tx
    if status >= 400:
        c['errors'] += 1
    if 'by_api' in c:
        c['by_api'][api] = c['by_api'].get(api, 0) + 1


def epoch(ts):
    if ts.endswith('Z'):
        date, _, frac = ts[:-1].partition('.')
        base = datetime.datetime.strptime(date, '%Y-%m-%dT%H:%M:%S').replace(tzinfo=datetime.timezone.utc)
        return base.timestamp() + (float('0.' + frac) if frac else 0.0)
    return datetime.datetime.fromisoformat(ts).timestamp()


def windows(events):
    at = {}
    for e in events:
        at[(e['ev'], e.get('q'), e.get('i'))] = e['t']
    out = []
    if ('load_start', None, None) in at:
        out.append((at[('load_start', None, None)], at[('load_end', None, None)], ('load',)))
    if ('settle_start', None, None) in at:
        out.append((at[('settle_start', None, None)], at[('settle_end', None, None)], ('settle',)))
    queries = sorted({e['q'] for e in events if e['ev'] == 'stopped'})
    final = at.get(('final_stopped', None, None), at[('run_end', None, None)])
    for n, q in enumerate(queries):
        ready = at[('ready', q, None)]
        out.append((at[('stopped', q, None)], ready, ('q', q, 'start')))
        end = at[('stopped', queries[n + 1], None)] if n + 1 < len(queries) else final
        tries = sorted((e['i'], at[('try_start', q, e['i'])], at[('try_end', q, e['i'])])
                       for e in events if e['ev'] == 'try_start' and e['q'] == q)
        cursor = ready
        for i, t0, t1 in tries:
            out.append((cursor, t0, ('q', q, 'after')))
            out.append((t0, t1, ('q', q, 'try', i)))
            cursor = t1
        out.append((cursor, end, ('q', q, 'after')))
    return sorted(w for w in out if w[1] > w[0]), queries


def main(timeline, audit_dir, bucket):
    with open(timeline) as f:
        events = [json.loads(line) for line in f if line.strip()]
    run0 = next(e['t'] for e in events if e['ev'] == 'run_start')
    run1 = next(e['t'] for e in events if e['ev'] == 'run_end')
    wins, queries = windows(events)
    starts = [w[0] for w in wins]

    result = {'load': zero(True), 'settle': zero(True), 'between': zero(True), 'total': zero(True),
              'driver_requests': 0, 'audit_entries': 0,
              'queries': {q: {'start': zero(), 'tries': {}, 'after': zero()} for q in queries}}
    days = {datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%Y%m%d')
            for t in (run0, run1)}
    for path in sorted(p for d in days for p in glob.glob(os.path.join(audit_dir, f'audit-{d}.jsonl'))):
        with open(path, 'rb') as f:
            for line in f:
                e = json.loads(line)
                if e.get('trigger', 'incoming') != 'incoming':
                    continue
                t = epoch(e['time'])
                if not run0 <= t <= run1:
                    continue
                result['audit_entries'] += 1
                api = e.get('api') or {}
                if api.get('bucket') != bucket:
                    continue
                if DRIVER_AGENT in (e.get('userAgent') or ''):
                    result['driver_requests'] += 1
                    continue
                name, rx, tx, status = api.get('name', '?'), api.get('rx', 0), api.get('tx', 0), api.get('statusCode', 0)
                add(result['total'], name, rx, tx, status)
                k = bisect.bisect_right(starts, t) - 1
                key = wins[k][2] if k >= 0 and t < wins[k][1] else ('between',)
                if key[0] in ('load', 'settle', 'between'):
                    add(result[key[0]], name, rx, tx, status)
                elif key[2] == 'try':
                    add(result['queries'][key[1]]['tries'].setdefault(key[3], zero()), name, rx, tx, status)
                else:
                    add(result['queries'][key[1]][key[2]], name, rx, tx, status)

    tries_per_query = {q: sorted({e['i'] for e in events if e['ev'] == 'try_start' and e['q'] == q})
                       for q in queries}
    result['queries'] = [{'q': q,
                          'start': v['start'],
                          'tries': [v['tries'].get(i, zero()) for i in tries_per_query[q]],
                          'after': v['after']}
                         for q, v in sorted(result['queries'].items())]
    json.dump(result, sys.stdout, separators=(',', ':'))
    print()


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
