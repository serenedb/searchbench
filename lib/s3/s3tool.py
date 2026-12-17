#!/usr/bin/env python3
"""The driver's own S3 client, stdlib only: SigV4, path-style URLs, so the same
code talks to MinIO, S3 and the S3 API of other stores. Its requests carry the
user agent `searchbench-driver`, which lib/s3/account.py leaves out.

  s3tool.py mkbucket          create SEARCHBENCH_S3_BUCKET if missing
  s3tool.py usage <prefix>    print "<bytes> <objects>" under the prefix
  s3tool.py wipe <prefix>     delete every object and abort every unfinished
                              multipart upload under the prefix

Settings: SEARCHBENCH_S3_ENDPOINT (scheme://host[:port]), SEARCHBENCH_S3_REGION,
SEARCHBENCH_S3_BUCKET, SEARCHBENCH_S3_ACCESS_KEY_ID, SEARCHBENCH_S3_SECRET_ACCESS_KEY.

Stores name their XML differently (S3 and MinIO in
http://s3.amazonaws.com/doc/2006-03-01/, Cloud Storage in
http://doc.s3.amazonaws.com/2006-03-01), so elements are matched by local name.
A throttled or failed request is retried with backoff before the run gives up.
"""
import base64
import datetime
import hashlib
import hmac
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

USER_AGENT = 'searchbench-driver'
RETRY_STATUS = (429, 500, 502, 503, 504)
RETRY_DELAYS = (1, 2, 4, 8, 16, 32)

ENDPOINT = os.environ['SEARCHBENCH_S3_ENDPOINT'].rstrip('/')
REGION = os.environ.get('SEARCHBENCH_S3_REGION') or 'us-east-1'
BUCKET = os.environ['SEARCHBENCH_S3_BUCKET']
KEY_ID = os.environ['SEARCHBENCH_S3_ACCESS_KEY_ID']
SECRET = os.environ['SEARCHBENCH_S3_SECRET_ACCESS_KEY']


def _quote(s, safe='-_.~'):
    return urllib.parse.quote(s, safe=safe)


def _hmac(key, msg):
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def sign(method, path, query=None, body=b'', headers=None, user_agent=USER_AGENT):
    """The request's target (path and query string) and its signed headers."""
    host = urllib.parse.urlsplit(ENDPOINT).netloc
    canonical_query = '&'.join(f'{_quote(k)}={_quote(str(v))}' for k, v in sorted((query or {}).items()))
    canonical_uri = _quote(path, safe='/-_.~')
    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date, day = now.strftime('%Y%m%dT%H%M%SZ'), now.strftime('%Y%m%d')
    payload = hashlib.sha256(body).hexdigest()
    signed = {'host': host, 'x-amz-content-sha256': payload, 'x-amz-date': amz_date}
    signed.update({k.lower(): v for k, v in (headers or {}).items()})
    names = ';'.join(sorted(signed))
    canonical = '\n'.join([method, canonical_uri, canonical_query,
                           ''.join(f'{k}:{signed[k].strip()}\n' for k in sorted(signed)), names, payload])
    scope = f'{day}/{REGION}/s3/aws4_request'
    to_sign = '\n'.join(['AWS4-HMAC-SHA256', amz_date, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = _hmac(_hmac(_hmac(_hmac(('AWS4' + SECRET).encode(), day), REGION), 's3'), 'aws4_request')
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    signed['authorization'] = (f'AWS4-HMAC-SHA256 Credential={KEY_ID}/{scope}, '
                               f'SignedHeaders={names}, Signature={signature}')
    signed['user-agent'] = user_agent
    return canonical_uri + (f'?{canonical_query}' if canonical_query else ''), signed


def send(method, path, query=None, body=b'', headers=None):
    target, signed = sign(method, path, query, body, headers)
    req = urllib.request.Request(ENDPOINT + target, data=body if method in ('PUT', 'POST') else None,
                                 method=method, headers=signed)
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def request(method, path, query=None, body=b'', headers=None):
    """`send`, signed afresh and retried while the store throttles, fails or
    drops the connection."""
    for delay in RETRY_DELAYS + (None,):
        try:
            status, resp = send(method, path, query, body, headers)
            if status not in RETRY_STATUS or delay is None:
                return status, resp
            why = f'HTTP {status}'
        except (urllib.error.URLError, ConnectionError, TimeoutError) as err:
            if delay is None:
                raise
            why = str(err)
        print(f's3tool: {method} {path}: {why}, retrying in {delay} s', file=sys.stderr)
        time.sleep(delay)


def check(status, body, what, ok=(200,)):
    if status not in ok:
        sys.exit(f's3tool: {what} failed: HTTP {status}: {body[:500].decode(errors="replace")}')


def name(el):
    return el.tag.rsplit('}', 1)[-1]


def text(el, tag):
    c = next((c for c in el if name(c) == tag), None)
    return c.text if c is not None else None


def listing(body, root_tag, item_tag):
    """One page of a listing: its items, whether more pages follow, and its root."""
    root = ET.fromstring(body)
    if name(root) != root_tag:
        sys.exit(f's3tool: expected {root_tag}, got {name(root)}: {body[:300].decode(errors="replace")}')
    return [c for c in root if name(c) == item_tag], text(root, 'IsTruncated') == 'true', root


def objects(prefix):
    token = None
    while True:
        query = {'list-type': '2', 'prefix': prefix, 'max-keys': '1000'}
        if token:
            query['continuation-token'] = token
        status, body = request('GET', f'/{BUCKET}', query)
        check(status, body, f'list {prefix}')
        items, truncated, root = listing(body, 'ListBucketResult', 'Contents')
        for item in items:
            yield text(item, 'Key'), int(text(item, 'Size'))
        if not truncated:
            return
        token = text(root, 'NextContinuationToken')
        if not token:
            sys.exit(f's3tool: list {prefix}: a truncated page without NextContinuationToken would repeat forever')


def uploads(prefix):
    """The unfinished multipart uploads under the prefix: stores bill their
    parts, and no listing of objects shows them."""
    markers = {}
    while True:
        status, body = request('GET', f'/{BUCKET}', {'uploads': '', 'prefix': prefix, **markers})
        check(status, body, f'list uploads under {prefix}')
        items, truncated, root = listing(body, 'ListMultipartUploadsResult', 'Upload')
        for item in items:
            yield text(item, 'Key'), text(item, 'UploadId')
        if not truncated:
            return
        key = text(root, 'NextKeyMarker')
        if not key:
            sys.exit(f's3tool: list uploads under {prefix}: a truncated page without NextKeyMarker would repeat forever')
        markers = {'key-marker': key, 'upload-id-marker': text(root, 'NextUploadIdMarker') or ''}


def mkbucket():
    status, body = request('PUT', f'/{BUCKET}')
    if status == 409 and b'BucketAlreadyOwnedByYou' in body:
        return
    check(status, body, f'create bucket {BUCKET}')


def usage(prefix):
    total = count = 0
    for _, size in objects(prefix):
        total += size
        count += 1
    print(total, count)


def delete_one(key):
    status, resp = request('DELETE', f'/{BUCKET}/{key}')
    check(status, resp, f'delete {key}', ok=(200, 204, 404))


def abort_upload(key, upload_id):
    status, resp = request('DELETE', f'/{BUCKET}/{key}', {'uploadId': upload_id})
    check(status, resp, f'abort the upload of {key}', ok=(200, 204, 404))


def wipe(prefix):
    if not prefix.startswith('searchbench/'):
        sys.exit(f's3tool: refusing to wipe {prefix!r}: not under searchbench/')
    keys = [key for key, _ in objects(prefix)]
    for i in range(0, len(keys), 1000):
        batch = keys[i:i + 1000]
        body = ('<Delete><Quiet>true</Quiet>' +
                ''.join(f'<Object><Key>{escape(k)}</Key></Object>' for k in batch) +
                '</Delete>').encode()
        md5 = base64.b64encode(hashlib.md5(body).digest()).decode()
        status, resp = request('POST', f'/{BUCKET}', {'delete': ''}, body, {'content-md5': md5})
        if status in (400, 501) and (b'NotImplemented' in resp or b'InvalidArgument' in resp
                                     or b'MalformedXML' in resp):
            for key in batch:
                delete_one(key)
            continue
        check(status, resp, f'delete under {prefix}')
        if b'<Error>' in resp:
            sys.exit(f's3tool: delete under {prefix} failed: {resp[:500].decode(errors="replace")}')
    pending = list(uploads(prefix))
    for key, upload_id in pending:
        abort_upload(key, upload_id)
    print(f'wiped {len(keys)} objects and {len(pending)} unfinished uploads under s3://{BUCKET}/{prefix}',
          file=sys.stderr)


if __name__ == '__main__':
    cmd, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ('', [])
    if cmd == 'mkbucket' and not args:
        mkbucket()
    elif cmd == 'usage' and len(args) == 1:
        usage(args[0])
    elif cmd == 'wipe' and len(args) == 1:
        wipe(args[0])
    else:
        sys.exit(__doc__)
