#!/usr/bin/env python3
"""python3 -m unittest lib/s3/test_account.py"""
import csv
import datetime
import gzip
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


def entry(t, name, bucket='bench', agent='engine', trigger='incoming', rx=0, tx=0, status=200,
          took=None, first=None, obj=None, ranged=False, query=None):
    api = {'name': name, 'bucket': bucket, 'rx': rx, 'tx': tx, 'statusCode': status}
    if took is not None:
        api['timeToResponseInNS'] = str(round(took * 1e9))
    if first is not None:
        api['timeToFirstByteInNS'] = str(round(first * 1e9))
    if obj is not None:
        api['object'] = obj
    return {'time': stamp(T0 + t), 'trigger': trigger, 'userAgent': agent, 'api': api,
            'requestHeader': {'Range': 'bytes=0-9'} if ranged else {}, 'requestQuery': query or {}}


class AccountTest(unittest.TestCase):
    def run_account(self, events, entries, archive=False):
        with tempfile.TemporaryDirectory() as d:
            timeline = os.path.join(d, 'timeline.jsonl')
            with open(timeline, 'w') as f:
                for t, ev, *extra in events:
                    f.write(json.dumps({'t': T0 + t, 'ev': ev, **(extra[0] if extra else {})}) + '\n')
            for e in entries:
                with open(os.path.join(d, f"audit-{e['time'][:10].replace('-', '')}.jsonl"), 'a') as f:
                    f.write(json.dumps(e) + '\n')
            args = [sys.executable, ACCOUNT, timeline, d, 'bench', 'k']
            if archive:
                args.append(os.path.join(d, 'audit.jsonl.gz'))
            out = subprocess.run(args, check=True, capture_output=True, text=True).stdout
            if archive:
                with gzip.open(args[-1], 'rt') as f:
                    self.archived = [json.loads(line) for line in f]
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

    def test_the_settle_window_starts_where_the_load_ended(self):
        events = [(0, 'run_start'), (1, 'load_start'), (10, 'load_end'), (11, 'settle_start'), (20, 'settle_end'),
                  (21, 'run_end')]
        r = self.run_account(events, [entry(10.5, 'PutObjectPart', rx=5)])
        self.assertEqual((r['settle']['requests']['put'], r['settle']['bytes_in']), (1, 5))
        self.assertEqual(r['between']['requests']['put'], 0)

    def test_a_run_without_a_settle_step_has_no_settle_window(self):
        events = [(0, 'run_start'), (1, 'load_start'), (10, 'load_end'), (11, 'run_end')]
        r = self.run_account(events, [entry(5, 'PutObject', obj='k/a')])
        self.assertEqual(r['load']['requests']['put'], 1)
        self.assertIsNone(r['settle'], 'not a measured zero')
        self.assertIsNone(self.run_account([(0, 'run_start'), (1, 'run_end')], [])['load'])

    def test_another_prefix_in_the_bucket_is_another_runs(self):
        events = [(0, 'run_start'), (1, 'load_start'), (10, 'load_end'), (11, 'run_end')]
        entries = [
            entry(2, 'PutObject', obj='k/a'), entry(2, 'PutObject', obj='k/'), entry(2, 'HeadObject', obj='k'),
            entry(3, 'ListObjectsV2', query={'list-type': '2', 'prefix': 'k/'}),
            entry(3, 'ListObjectsV2', query={'list-type': '2', 'prefix': ''}),
            entry(3, 'HeadBucket'),
            entry(4, 'PutObject', obj='kk/a'), entry(4, 'GetObject', obj='j/k/a'),
            entry(5, 'ListObjectsV2', query={'list-type': '2', 'prefix': 'kk/'}),
        ]
        r = self.run_account(events, entries, archive=True)
        self.assertEqual(r['load']['by_api'], {'PutObject': 2, 'HeadObject': 1, 'ListObjectsV2': 2, 'HeadBucket': 1})
        self.assertEqual(len(self.archived), 6)
        self.assertEqual(r['audit_entries'], 9, 'the store logged them all: the unlogged check counts every one')

    def test_a_run_over_several_days_reads_every_day_of_the_log(self):
        day = 86400
        events = [(0, 'run_start'), (1, 'load_start'), (2 * day, 'load_end'), (2 * day + 1, 'run_end')]
        entries = [entry(10, 'PutObject'), entry(day, 'PutObject'), entry(2 * day - 10, 'PutObject')]
        self.assertEqual(self.run_account(events, entries)['load']['requests']['put'], 3)

    def test_request_details(self):
        events = [(0, 'run_start'),
                  (1, 'cycle_start', {'q': 1}), (2, 'stopped', {'q': 1}), (3, 'ready', {'q': 1}),
                  (4, 'try_start', {'q': 1, 'i': 1}), (10, 'try_end', {'q': 1, 'i': 1}),
                  (11, 'final_stop_start'), (12, 'final_stopped'), (13, 'run_end')]
        entries = [
            entry(5, 'GetObject', tx=10, took=0.5, first=0.1, obj='k/a', ranged=True),
            entry(5.2, 'GetObject', tx=20, took=0.4, first=0.2, obj='k/a', ranged=True),
            entry(5.1, 'GetObject', tx=30, took=0.3, first=0.3, obj='k/b'),
            entry(6.5, 'HeadObject', status=404, took=0.01, obj='k/c'),
            entry(10.5, 'GetObject', tx=40, took=1.0, first=0.9, obj='k/d'),
            entry(12.5, 'ListObjectsV2', agent='searchbench-driver'),
            entry(5, 'GetObject', bucket='other'),
        ]
        r = self.run_account(events, entries, archive=True)
        t = r['queries'][0]['tries'][0]
        self.assertEqual(t['requests']['get'], 4)
        self.assertEqual(t['bytes_out'], 100)
        self.assertEqual(t['by_api'], {'GetObject': 4, 'HeadObject': 1})
        self.assertEqual((t['errors'], t['status']), (1, {'404': 1}))
        self.assertEqual((t['objects'], t['ranged']), (4, 2))
        self.assertEqual(t['ttr_ms'], {'p50': 400.0, 'p99': 1000.0, 'max': 1000.0, 'sum': 2210.0})
        self.assertEqual(t['ttfb_ms'], {'p50': 0.3 * 1000, 'p99': 900.0, 'max': 900.0})
        self.assertEqual(t['peak_inflight'], 3)
        self.assertEqual(r['queries'][0]['after']['requests']['get'], 0)
        self.assertEqual(r['driver_requests'], 1)
        self.assertEqual(r['logged_by_api'], {'getobject': 5, 'headobject': 1, 'listobjectsv2': 1})
        self.assertEqual([e['api']['name'] for e in self.archived],
                         ['GetObject', 'GetObject', 'GetObject', 'HeadObject', 'GetObject', 'ListObjectsV2'])


    def test_gcs_usage_logs(self):
        events = [(0, 'run_start'), (1, 'load_start'), (3, 'load_end'),
                  (3.5, 'cycle_start', {'q': 1}), (3.8, 'stopped', {'q': 1}), (4, 'ready', {'q': 1}),
                  (4.2, 'try_start', {'q': 1, 'i': 1}), (10, 'try_end', {'q': 1, 'i': 1}),
                  (11, 'final_stop_start'), (11.5, 'final_stopped'), (13, 'run_end')]
        header = ['time_micros', 'c_ip', 'c_ip_type', 'c_ip_region', 'cs_method', 'cs_uri', 'sc_status',
                  'cs_bytes', 'sc_bytes', 'time_taken_micros', 'cs_host', 'cs_referer', 'cs_user_agent',
                  's_request_id', 'cs_operation', 'cs_bucket', 'cs_object']

        def row(t, method, uri, status=200, rx=0, tx=0, took=0.0, agent='engine', bucket='bench', obj=''):
            return [str(round((T0 + t) * 1e6)), '10.0.0.1', '1', '', method, uri, str(status), str(rx), str(tx),
                    str(round(took * 1e6)), 'storage.googleapis.com', '', agent, 'id', 'op', bucket, obj]
        rows = [
            row(2, 'PUT', '/bench/k/a?partNumber=1&uploadId=u', rx=100, took=0.2, obj='k/a'),
            row(2.5, 'POST', '/bench/k/b?uploads', took=0.1, obj='k/b'),
            row(5, 'GET', '/bench/k/a', tx=50, took=0.5, obj='k/a'),
            row(6, 'HEAD', '/bench/k/c', status=404, took=0.01, obj='k/c'),
            row(12, 'GET', '/bench?list-type=2&prefix=k%2F', agent='searchbench-driver'),
            row(5, 'GET', '/other/x', bucket='other', obj='x'),
            row(5, 'GET', '/bench/j/x', tx=7, obj='j/x'),
            row(5, 'GET', '/bench?list-type=2&prefix=j%2F'),
        ]
        with tempfile.TemporaryDirectory() as d:
            timeline = os.path.join(d, 'timeline.jsonl')
            with open(timeline, 'w') as f:
                for t, ev, *extra in events:
                    f.write(json.dumps({'t': T0 + t, 'ev': ev, **(extra[0] if extra else {})}) + '\n')
            with open(os.path.join(d, 'logs_usage_2026_12_02_12_00_00_00000_v0'), 'w', newline='') as f:
                w = csv.writer(f, quoting=csv.QUOTE_ALL)
                w.writerow(header)
                w.writerows(rows)
            r = json.loads(subprocess.run([sys.executable, ACCOUNT, '--gcs', timeline, d, 'bench', 'k/'],
                                          check=True, capture_output=True, text=True).stdout)
        self.assertEqual(r['load']['by_api'], {'PutObjectPart': 1, 'NewMultipartUpload': 1})
        self.assertEqual((r['load']['requests']['put'], r['load']['requests']['post'], r['load']['bytes_in']),
                         (1, 1, 100))
        t = r['queries'][0]['tries'][0]
        self.assertEqual(t['by_api'], {'GetObject': 1, 'HeadObject': 1})
        self.assertEqual((t['bytes_out'], t['errors'], t['status'], t['objects']), (50, 1, {'404': 1}, 2))
        self.assertEqual((t['ranged'], t['ttfb_ms']), (None, None))
        self.assertEqual(t['ttr_ms'], {'p50': 500.0, 'p99': 500.0, 'max': 500.0, 'sum': 510.0})
        self.assertEqual((r['driver_requests'], r['audit_entries']), (1, 8))


if __name__ == '__main__':
    unittest.main()
