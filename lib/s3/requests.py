#!/usr/bin/env python3
"""The object-store requests of one window of a run, one per line, from the
request log the driver keeps next to the results (<results>.s3-audit.jsonl.gz)
and the run's timeline (<results>.timeline.jsonl).

  requests.py <results.json> load|settle
  requests.py <results.json> <query> start|try<i>|after

Per request: its start in ms from the window's start, operation, status, bytes
from and to the store, time to first byte and to response (ms), range, object.
Then the window's requests per operation. The driver's own requests are left
out, as in the results.
"""
import collections
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
from account import DRIVER_AGENT, gcs_request, minio_request  # noqa: E402
from windows import read_events, windows  # noqa: E402


def entries(archive):
    with gzip.open(archive, 'rt') as f:
        for line in f:
            raw = json.loads(line)
            if 'time_micros' in raw:
                r, rng = gcs_request(raw), ''
            else:
                r, rng = minio_request(line), (raw.get('requestHeader') or {}).get('Range', '')
            if r is not None and DRIVER_AGENT not in r['agent']:
                yield r, rng


def spans(events, args):
    wins, _ = windows(events)
    if args[0] in ('load', 'settle'):
        want = lambda k: k == (args[0],)  # noqa: E731
    else:
        q, w = int(args[0]), args[1]
        if w.startswith('try'):
            want = lambda k: k == ('q', q, 'try', int(w[3:]))  # noqa: E731
        else:
            want = lambda k: k[:3] == ('q', q, w)  # noqa: E731
    return [(t0, t1) for t0, t1, k in wins if want(k)]


def main(results, *args):
    stem = results[:-len('.json')] if results.endswith('.json') else results
    found = spans(read_events(stem + '.timeline.jsonl'), args)
    if not found:
        sys.exit(f'no such window: {" ".join(args)}')
    origin = found[0][0]
    rows = sorted(((r['start'], r, rng) for r, rng in entries(stem + '.s3-audit.jsonl.gz')
                   if any(t0 <= r['start'] < t1 for t0, t1 in found)), key=lambda t: t[0])
    ms = lambda ns: '' if ns is None else f'{ns / 1e6:.1f}'  # noqa: E731
    print(f'{"+ms":>9} {"operation":<24} {"status":>6} {"out":>10} {"in":>10} {"ttfb":>7} {"ttr":>7}  range / object')
    per_op = collections.Counter()
    out_by_op = collections.Counter()
    for start, r, rng in rows:
        per_op[r['api']] += 1
        out_by_op[r['api']] += r['tx']
        print(f'{(start - origin) * 1000:9.1f} {r["api"]:<24} {r["status"]:>6} {r["tx"]:>10} {r["rx"]:>10} '
              f'{ms(r["ttfb"]):>7} {ms(r["ttr"]):>7}  {rng or "-"} {r["object"]}')
    print(f'\n{len(rows)} requests in {sum(t1 - t0 for t0, t1 in found):.3f} s')
    for op, n in per_op.most_common():
        print(f'  {op:<24} {n:>7}  {out_by_op[op]:>12} bytes out')


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
