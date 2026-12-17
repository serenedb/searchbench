#!/usr/bin/env python3
"""The engine container's CPU time, disk I/O and memory per window of one run
(lib/windows.py), from the cgroup counters the driver reads at each timeline
event (`cg`: cpu_us, rd, wr, rio, wio, mem_peak).

  resources.py <timeline.jsonl>

The counters are cumulative over one container's life and restart with it: a
query's `start` counts from zero, and a counter going down inside any other
window means the engine restarted there, so the window counts from that restart.
A window without a reading after it opened is null. `mem_peak` is the most
memory the query's container held, start, tries and the rest of its span
together; `load_mem_peak` the same over the load and the settle. Prints one JSON
object.
"""
import bisect
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from windows import read_events, tries_of, windows  # noqa: E402

COUNTERS = ('cpu_us', 'rd', 'wr', 'rio', 'wio')


def window(readings, times, t0, t1, fresh):
    k1 = bisect.bisect_right(times, t1) - 1
    k0 = bisect.bisect_right(times, t0) - 1
    if k1 < 0 or k1 == k0:
        return None
    b = readings[k1]
    a = None if fresh or k0 < 0 else readings[k0]
    if a is None or any(b[c] < a[c] for c in COUNTERS):
        a = dict.fromkeys(COUNTERS, 0)
    return {c: b[c] - a[c] for c in COUNTERS}


def fmt(d):
    if d is None:
        return None
    return {'cpu_ms': round(d['cpu_us'] / 1000, 3), 'read_bytes': d['rd'], 'write_bytes': d['wr'],
            'read_ios': d['rio'], 'write_ios': d['wio']}


def peak(readings, times, t0, t1):
    lo, hi = bisect.bisect_left(times, t0), bisect.bisect_right(times, t1)
    vals = [r['mem_peak'] for r in readings[lo:hi]]
    return max(vals) if vals else None


def main(timeline):
    events = read_events(timeline)
    marked = sorted((e['t'], e['cg']) for e in events if e.get('cg'))
    times = [t for t, _ in marked]
    readings = [cg for _, cg in marked]
    wins, queries = windows(events)
    out = {'load': None, 'settle': None, 'load_mem_peak': None}
    spans = {}
    per_query = {q: {'start': None, 'tries': {}, 'after': None} for q in queries}
    for t0, t1, key in wins:
        w = window(readings, times, t0, t1, key[-1] == 'start')
        if key[0] in ('load', 'settle'):
            out[key[0]] = fmt(w)
            continue
        q = key[1]
        lo, hi = spans.get(q, (t0, t1))
        spans[q] = (min(lo, t0), max(hi, t1))
        if key[2] == 'try':
            per_query[q]['tries'][key[3]] = w
        elif key[2] == 'start':
            per_query[q]['start'] = w
        elif w:
            cur = per_query[q]['after']
            per_query[q]['after'] = w if cur is None else {c: cur[c] + w[c] for c in COUNTERS}
    build = [(t0, t1) for t0, t1, k in wins if k[0] in ('load', 'settle')]
    if build:
        out['load_mem_peak'] = peak(readings, times, min(a for a, _ in build), max(b for _, b in build))
    tries = tries_of(events)
    out['queries'] = [{'q': q, 'start': fmt(v['start']),
                       'tries': [fmt(v['tries'].get(i)) for i in tries.get(q, [])],
                       'after': fmt(v['after']),
                       'mem_peak': peak(readings, times, *spans[q]) if q in spans else None}
                      for q, v in sorted(per_query.items())]
    json.dump(out, sys.stdout, separators=(',', ':'))
    print()


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
