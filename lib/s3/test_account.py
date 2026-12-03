#!/usr/bin/env python3
"""python3 -m unittest lib/s3/test_account.py"""
import datetime
import json
import os
import subprocess
import sys
import tempfile
import unittest

ACCOUNT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'account.py')
T0 = datetime.datetime(2026, 12, 2, 12, 0, 0, tzinfo=datetime.timezone.utc).timestamp()


def stamp(t):
    whole = datetime.datetime.fromtimestamp(int(t), datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
    return f'{whole}.{round((t - int(t)) * 1e9):09d}Z'


def entry(t, name, bucket='bench', agent='engine', trigger='incoming', rx=0, tx=0, status=200):
    return {'time': stamp(T0 + t), 'trigger': trigger, 'userAgent': agent,
            'api': {'name': name, 'bucket': bucket, 'rx': rx, 'tx': tx, 'statusCode': status}}


class AccountTest(unittest.TestCase):
    def run_account(self, events, entries):
        with tempfile.TemporaryDirectory() as d:
            timeline = os.path.join(d, 'timeline.jsonl')
            with open(timeline, 'w') as f:
                for t, ev, *extra in events:
                    f.write(json.dumps({'t': T0 + t, 'ev': ev, **(extra[0] if extra else {})}) + '\n')
            with open(os.path.join(d, 'audit-20261202.jsonl'), 'w') as f:
                for e in entries:
                    f.write(json.dumps(e) + '\n')
            out = subprocess.run([sys.executable, ACCOUNT, timeline, d, 'bench'],
                                 check=True, capture_output=True, text=True).stdout
            return json.loads(out)

    def test_windows(self):
        events = [(0, 'run_start'), (1, 'load_start'), (10, 'load_end'), (11, 'settle_start'), (20, 'settle_end'),
                  (21, 'cycle_start', {'q': 1}), (22, 'stopped', {'q': 1}), (23, 'ready', {'q': 1}),
                  (24, 'try_start', {'q': 1, 'i': 1}), (26, 'try_end', {'q': 1, 'i': 1}),
                  (27, 'try_start', {'q': 1, 'i': 2}), (28, 'try_end', {'q': 1, 'i': 2}),
                  (30, 'cycle_start', {'q': 2}), (31, 'stopped', {'q': 2}), (32, 'ready', {'q': 2}),
                  (33, 'try_start', {'q': 2, 'i': 1}), (34, 'try_end', {'q': 2, 'i': 1}),
                  (35, 'final_stop_start'), (36, 'final_stopped'), (37, 'run_end')]
        entries = [
            entry(0.5, 'ListObjectsV2', agent='searchbench-driver'),
            entry(2, 'PutObjectPart', rx=100), entry(3, 'CompleteMultipartUpload'),
            entry(12, 'DeleteMultipleObjects'), entry(12.5, 'PutObject', rx=7),
            entry(20.5, 'GetObject', tx=3),
            entry(22.5, 'HeadBucket'),
            entry(25, 'GetObject', tx=50), entry(25.5, 'HeadObject'), entry(25.7, 'GetObject', status=503),
            entry(27.5, 'GetObject', tx=5),
            entry(29, 'GetObject', tx=9), entry(30.5, 'GetObject', tx=1),
            entry(33.5, 'GetBucketLocation'),
            entry(25, 'GetObject', bucket='other'),
            entry(25, 'GetObject', trigger='internal'),
            entry(40, 'GetObject'),
        ]
        r = self.run_account(events, entries)
        self.assertEqual(r['driver_requests'], 1)
        self.assertEqual(r['audit_entries'], 15)
        self.assertEqual(r['load']['requests']['put'], 1)
        self.assertEqual(r['load']['requests']['post'], 1)
        self.assertEqual(r['load']['bytes_in'], 100)
        self.assertEqual(r['load']['by_api'], {'PutObjectPart': 1, 'CompleteMultipartUpload': 1})
        self.assertEqual((r['settle']['requests']['post'], r['settle']['requests']['put'], r['settle']['bytes_in']),
                         (1, 1, 7))
        self.assertEqual(r['between']['requests']['get'], 1)
        q1, q2 = r['queries']
        self.assertEqual(q1['start']['requests']['head'], 1)
        self.assertEqual(len(q1['tries']), 2)
        self.assertEqual((q1['tries'][0]['requests']['get'], q1['tries'][0]['requests']['head']), (2, 1))
        self.assertEqual((q1['tries'][0]['bytes_out'], q1['tries'][0]['errors']), (50, 1))
        self.assertEqual(q1['tries'][1]['bytes_out'], 5)
        self.assertEqual((q1['after']['requests']['get'], q1['after']['bytes_out']), (2, 10))
        self.assertEqual(q2['start']['requests'], dict.fromkeys(('get', 'put', 'post', 'delete', 'list', 'head', 'other'), 0))
        self.assertEqual(q2['tries'][0]['requests']['other'], 1)
        self.assertEqual(r['total']['requests']['get'], 6)


if __name__ == '__main__':
    unittest.main()
