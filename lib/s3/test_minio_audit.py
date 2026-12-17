#!/usr/bin/env python3
"""MinIO logs every request of a burst faster than any engine's load: starts a
MinIO of its own through lib/s3/minio (a temporary SEARCHBENCH_MINIO_DIR, free
ports, the binary of the default dir when it has one), sends signed HeadBucket
requests from several processes, drains the log the way the driver does, and
checks that every request is in the log and MinIO dropped none.

  test_minio_audit.py [requests] [processes]   (default 300000 16)
"""
import glob
import http.client
import multiprocessing
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

S3_LIB = os.path.dirname(os.path.abspath(__file__))
MINIO = os.path.join(S3_LIB, 'minio')
ROOT = os.path.dirname(os.path.dirname(S3_LIB))
USER_AGENT = 'searchbench-audit-test'


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def burst(n):
    import s3tool
    endpoint = urllib.parse.urlsplit(s3tool.ENDPOINT)
    conn = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=60)
    ok = 0
    for _ in range(n):
        target, headers = s3tool.sign('HEAD', f'/{s3tool.BUCKET}', user_agent=USER_AGENT)
        conn.request('HEAD', target, headers=headers)
        resp = conn.getresponse()
        resp.read()
        ok += resp.status == 200
    conn.close()
    return ok


def failed_messages(port):
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/minio/v2/metrics/cluster', timeout=30) as resp:
        metrics = resp.read().decode()
    return sum(float(line.rsplit(' ', 1)[1]) for line in metrics.splitlines()
               if line.startswith('minio_audit_failed_messages{') and 'audit_http' in line)


def logged(audit_dir):
    mark = f'"userAgent":"{USER_AGENT}"'.encode()
    n = 0
    for path in glob.glob(os.path.join(audit_dir, 'audit-*.jsonl')):
        with open(path, 'rb') as f:
            n += sum(mark in line for line in f)
    return n


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 300000
    procs = int(sys.argv[2]) if len(sys.argv) > 2 else 16
    tmp = tempfile.mkdtemp(prefix='.minio-test-', dir=ROOT)
    default_bin = os.path.join(os.environ.get('SEARCHBENCH_MINIO_DIR') or os.path.join(ROOT, '.minio'), 'bin')
    os.makedirs(os.path.join(tmp, 'bin'))
    for binary in glob.glob(os.path.join(default_bin, 'minio-*')):
        os.symlink(binary, os.path.join(tmp, 'bin', os.path.basename(binary)))
    port = free_port()
    env = dict(os.environ, SEARCHBENCH_MINIO_DIR=tmp, SEARCHBENCH_MINIO_PORT=str(port),
               SEARCHBENCH_MINIO_AUDIT_PORT=str(free_port()))
    try:
        subprocess.run([MINIO, 'ensure'], env=env, check=True)
        exports = subprocess.run([MINIO, 'env'], env=env, check=True, capture_output=True, text=True).stdout
        for line in exports.splitlines():
            key, value = line.removeprefix('export ').split('=', 1)
            os.environ[key] = value
        sys.path.insert(0, S3_LIB)
        t0 = time.time()
        with multiprocessing.get_context('fork').Pool(procs) as pool:
            ok = sum(pool.map(burst, [n // procs + (i < n % procs) for i in range(procs)]))
        t1 = time.time()
        subprocess.run([MINIO, 'drain'], env=env, check=True)
        t2 = time.time()
        got, failed = logged(os.path.join(tmp, 'audit')), failed_messages(port)
        print(f'{ok} of {n} requests answered in {t1 - t0:.1f}s ({ok / (t1 - t0):.0f}/s), log drained in '
              f'{t2 - t1:.1f}s: {got} logged, {failed:.0f} MinIO failed to send')
        return 0 if ok == n and got == n and failed == 0 else 1
    finally:
        subprocess.run([MINIO, 'stop'], env=env)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
