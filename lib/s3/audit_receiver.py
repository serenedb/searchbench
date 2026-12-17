#!/usr/bin/env python3
"""MinIO audit webhook target: appends every request MinIO reports, one JSON
object per line, to <dir>/audit-YYYYMMDD.jsonl (UTC day of arrival).

  audit_receiver.py <dir> <port>
"""
import datetime
import http.server
import json
import os
import sys
import threading

DIR, PORT = sys.argv[1], int(sys.argv[2])
LOCK = threading.Lock()
STATE = {'day': None, 'file': None}


def append(lines):
    day = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d')
    with LOCK:
        if STATE['day'] != day:
            if STATE['file']:
                STATE['file'].close()
            STATE['file'] = open(os.path.join(DIR, f'audit-{day}.jsonl'), 'ab')
            STATE['day'] = day
        for line in lines:
            STATE['file'].write(line + b'\n')
        STATE['file'].flush()


def entries(body):
    body = body.strip()
    if not body:
        return []
    if body.startswith(b'['):
        return [json.dumps(e, separators=(',', ':')).encode() for e in json.loads(body)]
    return [json.dumps(json.loads(line), separators=(',', ':')).encode()
            for line in body.splitlines() if line.strip()]


class Handler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        try:
            append(entries(body))
        except ValueError as err:
            print(f'audit_receiver: unparsable entry: {err}: {body[:200]!r}', file=sys.stderr, flush=True)
            self.send_response(400)
            self.end_headers()
            return
        self.send_response(200)
        self.end_headers()

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    os.makedirs(DIR, exist_ok=True)
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
