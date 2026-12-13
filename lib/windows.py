"""The windows of one run, from the driver's timeline (one JSON event per line).

load and settle, the settle from the end of the load, so nothing the build sends
between the two steps falls outside both; then, per query: `start` (from the engine stopped to the engine
answering, with restarts), each try, and `after` (the rest of the query's span,
until the next query's engine has stopped, or its first try without restarts:
work a killed try leaves on the server lands here).
"""
import json


def read_events(path):
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


def windows(events):
    """[(t0, t1, key)] sorted by t0, and the query numbers. key: ('load',),
    ('settle',), ('q', q, 'start'), ('q', q, 'try', i) or ('q', q, 'after')."""
    at = {(e['ev'], e.get('q'), e.get('i')): e['t'] for e in events}
    out = []
    load_end = at.get(('load_end', None, None))
    for name in ('load', 'settle'):
        t0, t1 = at.get((f'{name}_start', None, None)), at.get((f'{name}_end', None, None))
        if name == 'settle' and t0 is not None and load_end is not None and load_end < t0:
            t0 = load_end
        if t0 is not None and t1 is not None:
            out.append((t0, t1, (name,)))
    tries = {}
    for e in events:
        if e['ev'] == 'try_start' and ('try_end', e['q'], e['i']) in at:
            tries.setdefault(e['q'], []).append((e['i'], e['t'], at[('try_end', e['q'], e['i'])]))
    queries = sorted(tries)
    final = next((at[(k, None, None)] for k in ('final_stopped', 'final_stop_start', 'run_end')
                  if (k, None, None) in at), None)
    for n, q in enumerate(queries):
        qtries = sorted(tries[q])
        if ('stopped', q, None) in at and ('ready', q, None) in at:
            out.append((at[('stopped', q, None)], at[('ready', q, None)], ('q', q, 'start')))
            cursor = at[('ready', q, None)]
        else:
            cursor = qtries[0][1]
        if n + 1 < len(queries):
            nq = queries[n + 1]
            end = at.get(('stopped', nq, None), min(t0 for _, t0, _ in tries[nq]))
        else:
            end = final if final is not None else qtries[-1][2]
        for i, t0, t1 in qtries:
            out.append((cursor, t0, ('q', q, 'after')))
            out.append((t0, t1, ('q', q, 'try', i)))
            cursor = t1
        out.append((cursor, end, ('q', q, 'after')))
    return sorted(w for w in out if w[1] > w[0]), queries


def tries_of(events):
    """{q: [try numbers]} of the tries that finished."""
    ends = {(e['q'], e['i']) for e in events if e['ev'] == 'try_end'}
    out = {}
    for e in events:
        if e['ev'] == 'try_start' and (e['q'], e['i']) in ends:
            out.setdefault(e['q'], []).append(e['i'])
    return {q: sorted(v) for q, v in out.items()}
