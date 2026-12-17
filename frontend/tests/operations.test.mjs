import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadSource } from './support/load-ts.mjs';

const {
  API_CLASS, bytesPerGet, bytesPerWrite, costClass, meanWindow, operationRows, partWindows, runRequests,
  startWindows, sumWindows,
} = loadSource('shared/lib/operations.ts');

const sw = (requests = {}, extra = {}) => ({
  requests: { get: 0, put: 0, post: 0, delete: 0, list: 0, head: 0, other: 0, ...requests },
  bytes_in: 0, bytes_out: 0, errors: 0, ...extra,
});

test('every operation is billed in the class lib/s3/account.py files it under', () => {
  const py = readFileSync(new URL('../../lib/s3/account.py', import.meta.url), 'utf8');
  const from = py.indexOf('API_CLASS = {');
  const block = py.slice(from, py.indexOf('}', from));
  const harness = Object.fromEntries([...block.matchAll(/'(\w+)': '(\w+)'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual({ ...API_CLASS }, harness);
  assert.deepEqual(['GetObject', 'SelectObjectContent', 'HeadObject', 'ListObjectsV2', 'PutObject', 'PutObjectPart',
    'NewMultipartUpload', 'CompleteMultipartUpload', 'DeleteMultipleObjects', 'DeleteObject', 'SomethingNew'].map(costClass),
  ['B', 'B', 'B', 'A', 'A', 'A', 'A', 'A', 'A', 'free', 'B']);
});

test('operations are rows by class, the most requests first, and missing is kept apart from 0', () => {
  const reads = sw({ get: 3, head: 5 }, { by_api: { HeadObject: 5, GetObject: 3 } });
  const writes = sw({ put: 2, post: 2, delete: 1 },
    { by_api: { PutObject: 2, NewMultipartUpload: 1, CompleteMultipartUpload: 1, DeleteObject: 1 } });
  const old = sw({ get: 1 });
  assert.deepEqual(operationRows([reads, writes, old, null]).map((r) => [r.api, r.cls, r.counts]), [
    ['PutObject', 'A', [0, 2, null, null]],
    ['CompleteMultipartUpload', 'A', [0, 1, null, null]],
    ['NewMultipartUpload', 'A', [0, 1, null, null]],
    ['HeadObject', 'B', [5, 0, null, null]],
    ['GetObject', 'B', [3, 0, null, null]],
    ['DeleteObject', 'free', [0, 1, null, null]],
  ]);
  assert.deepEqual(operationRows([old, null]), [], 'a run without per-operation counts has no rows');
});

test('bytes per request: what a GET brought back, what a write sent', () => {
  const w = sw({ get: 4, head: 6, put: 2, post: 1 }, { bytes_out: 4000, bytes_in: 1000 });
  assert.deepEqual([bytesPerGet(w), bytesPerWrite(w)], [1000, 500]);
  assert.deepEqual([bytesPerGet(sw({ head: 3 })), bytesPerWrite(sw({ post: 1 }, { bytes_in: 10 }))], [null, null]);
});

test('Engine start\'s windows: every restart summed, and per restart', () => {
  const row = {
    s3: [
      {
        start: sw({ head: 1 }, { by_api: { HeadObject: 1 }, bytes_out: 100, objects: 1, ranged: 0, status: {},
          peak_inflight: 1 }),
        tries: [sw({ get: 2 })], after: sw(),
      },
      {
        start: sw({ head: 1, get: 2 }, { by_api: { HeadObject: 1, GetObject: 2 }, bytes_out: 300, objects: 3,
          ranged: 2, errors: 1, status: { 404: 1 }, peak_inflight: 3 }),
        tries: [sw()], after: sw({ put: 1 }),
      },
    ],
    s3_between: sw({ post: 4 }),
  };
  const ws = startWindows(row);
  assert.deepEqual(partWindows(row, 'start'), ws);
  const sum = sumWindows(ws);
  assert.deepEqual(sum.requests, { get: 2, put: 0, post: 0, delete: 0, list: 0, head: 2, other: 0 });
  assert.deepEqual(sum.by_api, { HeadObject: 2, GetObject: 2 });
  assert.deepEqual(sum.status, { 404: 1 });
  assert.deepEqual([sum.bytes_out, sum.errors, sum.ranged], [400, 1, 2]);
  assert.deepEqual([sum.objects, sum.peak_inflight, sum.ttr_ms], [undefined, undefined, undefined],
    'distinct objects, in flight and latency do not add up');
  const mean = meanWindow(ws);
  assert.deepEqual(mean.requests, { get: 1, put: 0, post: 0, delete: 0, list: 0, head: 1, other: 0 });
  assert.deepEqual(mean.by_api, { HeadObject: 1, GetObject: 1 });
  assert.deepEqual([mean.bytes_out, mean.errors, mean.ranged, mean.objects, mean.peak_inflight], [200, 0.5, 1, 2, 2]);
  assert.deepEqual([bytesPerGet(sum), bytesPerGet(mean)], [200, 200]);
  assert.equal(sumWindows([...ws, sw({ head: 1 })]).by_api, undefined, 'a window without operations');
  assert.equal(runRequests(row), 1 + 2 + 0 + 3 + 0 + 1 + 4, 'every window of the query run');
  assert.equal(runRequests({}), null);
});

test('the parts of the run a summary cell opens', () => {
  const load = sw({ put: 1 });
  assert.deepEqual(partWindows({ s3_load: load }, 'load'), [load]);
  assert.deepEqual(partWindows({ s3_load: load }, 'settle'), []);
  assert.deepEqual(partWindows({}, 'start'), []);
});
