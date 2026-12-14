#!/usr/bin/env python3
"""s3tool.py against canned store answers: listings in the namespace of S3 and
MinIO and in Cloud Storage's, paging, unfinished uploads, retries and how a key
reaches the request line.

  test_s3tool.py
"""
import os
import sys
import unittest
import urllib.error

os.environ.update({
    'SEARCHBENCH_S3_ENDPOINT': 'https://storage.example', 'SEARCHBENCH_S3_BUCKET': 'bkt',
    'SEARCHBENCH_S3_ACCESS_KEY_ID': 'id', 'SEARCHBENCH_S3_SECRET_ACCESS_KEY': 'secret',
})
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import s3tool  # noqa: E402

AWS = 'http://s3.amazonaws.com/doc/2006-03-01/'
GCS = 'http://doc.s3.amazonaws.com/2006-03-01'


def page(ns, keys, token=None):
    items = ''.join(f'<Contents><Key>{k}</Key><Size>{n}</Size></Contents>' for k, n in keys)
    more = f'<IsTruncated>true</IsTruncated><NextContinuationToken>{token}</NextContinuationToken>' \
        if token else '<IsTruncated>false</IsTruncated>'
    return f"<?xml version='1.0'?><ListBucketResult xmlns='{ns}'>{more}{items}</ListBucketResult>".encode()


def upload_page(ns, pending):
    items = ''.join(f'<Upload><Key>{k}</Key><UploadId>{u}</UploadId></Upload>' for k, u in pending)
    return (f"<?xml version='1.0'?><ListMultipartUploadsResult xmlns='{ns}'><IsTruncated>false</IsTruncated>"
            f'{items}</ListMultipartUploadsResult>').encode()


class Store:
    """Answers `request` from a script of (method, query key) -> answers, and
    records every call."""

    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    def __call__(self, method, path, query=None, body=b'', headers=None):
        self.calls.append((method, path, dict(query or {})))
        key = (method, 'uploads' if 'uploads' in (query or {}) else 'delete' if 'delete' in (query or {})
               else 'list' if 'list-type' in (query or {}) else 'object')
        return self.answers[key].pop(0)


class S3ToolTest(unittest.TestCase):
    def setUp(self):
        self.real = s3tool.request

    def tearDown(self):
        s3tool.request = self.real

    def test_listing_in_either_namespace_and_paged(self):
        for ns in (AWS, GCS):
            s3tool.request = Store({('GET', 'list'): [
                (200, page(ns, [('searchbench/a', 3)], token='t2')),
                (200, page(ns, [('searchbench/b', 4)])),
            ]})
            self.assertEqual(list(s3tool.objects('searchbench/')), [('searchbench/a', 3), ('searchbench/b', 4)], ns)
            self.assertEqual(s3tool.request.calls[1][2]['continuation-token'], 't2')

    def test_an_answer_that_is_not_a_listing_stops_the_run(self):
        s3tool.request = Store({('GET', 'list'): [(200, b"<?xml version='1.0'?><Error><Code>X</Code></Error>")]})
        with self.assertRaises(SystemExit):
            list(s3tool.objects('searchbench/'))

    def test_a_truncated_page_with_nowhere_to_go_next_stops_the_run(self):
        truncated = (b"<?xml version='1.0'?><ListBucketResult xmlns='" + AWS.encode() + b"'>"
                     b"<IsTruncated>true</IsTruncated><Contents><Key>searchbench/a</Key><Size>1</Size></Contents>"
                     b"</ListBucketResult>")
        s3tool.request = Store({('GET', 'list'): [(200, truncated), (200, truncated)]})
        with self.assertRaises(SystemExit):
            list(s3tool.objects('searchbench/'))
        self.assertEqual(len(s3tool.request.calls), 1, 'not the first page again')
        pending = (b"<?xml version='1.0'?><ListMultipartUploadsResult xmlns='" + GCS.encode() + b"'>"
                   b"<IsTruncated>true</IsTruncated><Upload><Key>searchbench/p</Key><UploadId>u</UploadId></Upload>"
                   b"</ListMultipartUploadsResult>")
        s3tool.request = Store({('GET', 'uploads'): [(200, pending), (200, pending)]})
        with self.assertRaises(SystemExit):
            list(s3tool.uploads('searchbench/'))
        self.assertEqual(len(s3tool.request.calls), 1)

    def test_wipe_deletes_the_objects_and_aborts_unfinished_uploads(self):
        s3tool.request = Store({
            ('GET', 'list'): [(200, page(GCS, [('searchbench/a', 3)]))],
            ('POST', 'delete'): [(200, b"<?xml version='1.0'?><DeleteResult/>")],
            ('GET', 'uploads'): [(200, upload_page(GCS, [('searchbench/part', 'u1')]))],
            ('DELETE', 'object'): [(204, b'')],
        })
        s3tool.wipe('searchbench/')
        self.assertEqual(s3tool.request.calls[-1], ('DELETE', '/bkt/searchbench/part', {'uploadId': 'u1'}))

    def test_a_key_is_quoted_once(self):
        s3tool.request = Store({('DELETE', 'object'): [(204, b'')]})
        s3tool.delete_one('searchbench/a b%c+d')
        self.assertEqual(s3tool.request.calls[0][1], '/bkt/searchbench/a b%c+d')
        target, _ = s3tool.sign('DELETE', '/bkt/searchbench/a b%c+d')
        self.assertEqual(target, '/bkt/searchbench/a%20b%25c%2Bd')

    def test_throttling_and_dropped_connections_are_retried(self):
        answers = [(503, b'slow down'), urllib.error.URLError('reset'), (200, b'ok')]

        def send(*_):
            a = answers.pop(0)
            if isinstance(a, Exception):
                raise a
            return a
        real_send, real_sleep = s3tool.send, s3tool.time.sleep
        s3tool.send, s3tool.time.sleep = send, lambda _: None
        try:
            self.assertEqual(s3tool.request('GET', '/bkt'), (200, b'ok'))
            answers.extend([(404, b'gone')])
            self.assertEqual(s3tool.request('GET', '/bkt'), (404, b'gone'), 'a client error is the answer')
        finally:
            s3tool.send, s3tool.time.sleep = real_send, real_sleep


if __name__ == '__main__':
    unittest.main()
