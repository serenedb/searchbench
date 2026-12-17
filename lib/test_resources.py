#!/usr/bin/env python3
"""python3 -m unittest lib/test_resources.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

RESOURCES = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'resources.py')


def cg(cpu, rd=0, wr=0, peak=0):
    return {'cg': {'cpu_us': cpu, 'rd': rd, 'wr': wr, 'rio': rd // 10, 'wio': wr // 10, 'mem_peak': peak}}


class ResourcesTest(unittest.TestCase):
    def run_resources(self, events):
        with tempfile.TemporaryDirectory() as d:
            timeline = os.path.join(d, 'timeline.jsonl')
            with open(timeline, 'w') as f:
                for t, ev, *extra in events:
                    fields = {}
                    for x in extra:
                        fields.update(x)
                    f.write(json.dumps({'t': t, 'ev': ev, **fields}) + '\n')
            out = subprocess.run([sys.executable, RESOURCES, timeline],
                                 check=True, capture_output=True, text=True).stdout
            return json.loads(out)

    def test_windows(self):
        events = [(0, 'run_start', cg(1000, 10, 0, 50)),
                  (1, 'load_start', cg(2000, 20, 0, 60)), (5, 'load_end', cg(9000, 520, 4000, 900)),
                  (6, 'settle_start', cg(9100, 520, 4000, 900)), (8, 'settle_end', cg(9600, 600, 4100, 950)),
                  (10, 'cycle_start', {'q': 1}, cg(9700, 600, 4100, 950)), (11, 'stopped', {'q': 1}),
                  (12, 'ready', {'q': 1}, cg(300, 70, 5, 40)),
                  (13, 'try_start', {'q': 1, 'i': 1}, cg(310, 70, 5, 40)),
                  (15, 'try_end', {'q': 1, 'i': 1}, cg(2310, 1070, 5, 300)),
                  (16, 'try_start', {'q': 1, 'i': 2}, cg(2320, 1070, 5, 300)),
                  (17, 'try_end', {'q': 1, 'i': 2}, cg(2820, 1070, 5, 310)),
                  (20, 'cycle_start', {'q': 2}, cg(2900, 1080, 9, 320)), (21, 'stopped', {'q': 2}),
                  (22, 'ready', {'q': 2}, cg(250, 60, 0, 30)),
                  (23, 'try_start', {'q': 2, 'i': 1}, cg(260, 60, 0, 30)),
                  (24, 'try_end', {'q': 2, 'i': 1}),
                  (25, 'final_stop_start', cg(900, 90, 0, 70)), (26, 'final_stopped'), (27, 'run_end')]
        r = self.run_resources(events)
        self.assertEqual(r['load'], {'cpu_ms': 7.0, 'read_bytes': 500, 'write_bytes': 4000,
                                     'read_ios': 50, 'write_ios': 400})
        self.assertEqual((r['settle']['cpu_ms'], r['settle']['read_bytes']), (0.6, 80),
                         'the settle counts from the end of the load')
        self.assertEqual(r['load_mem_peak'], 950)
        q1, q2 = r['queries']
        self.assertEqual((q1['start']['cpu_ms'], q1['start']['read_bytes']), (0.3, 70))
        self.assertEqual([(t['cpu_ms'], t['read_bytes']) for t in q1['tries']], [(2.0, 1000), (0.5, 0)])
        self.assertEqual((q1['after']['cpu_ms'], q1['after']['write_bytes']), (0.1, 4))
        self.assertEqual(q1['mem_peak'], 320)
        self.assertEqual((q2['start']['cpu_ms'], q2['tries']), (0.25, [None]))
        self.assertEqual((q2['after']['cpu_ms'], q2['after']['read_bytes']), (0.65, 30))
        self.assertEqual(q2['mem_peak'], 70)

    def test_restart_inside_a_window(self):
        events = [(0, 'run_start'),
                  (1, 'load_start', cg(5000, 100)), (5, 'load_end', cg(700, 30)),
                  (6, 'final_stop_start'), (7, 'final_stopped'), (8, 'run_end')]
        r = self.run_resources(events)
        self.assertEqual((r['load']['cpu_ms'], r['load']['read_bytes']), (0.7, 30))
        self.assertEqual(r['queries'], [])


if __name__ == '__main__':
    unittest.main()
