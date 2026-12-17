import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('assembler includes query text and provenance, and preserves output on failure', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'searchbench-results-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'frontend'));
  mkdirSync(join(root, 'engine/results'), { recursive: true });
  const script = join(root, 'frontend/build_results');
  copyFileSync(new URL('../build_results', import.meta.url), script);
  writeFileSync(join(root, 'engine/queries.sql'), '-- comment\nSELECT default_query;\n');
  writeFileSync(join(root, 'engine/results/engine_sql_otel_logs_1m.json'), JSON.stringify({
    dataset: 'otel_logs_1m', result: [[1, 2, 3]], load_time: 999, data_size: 999,
  }));
  execFileSync('bash', [script], { cwd: tmpdir() });
  const output = join(root, 'frontend/results.json');
  const before = readFileSync(output, 'utf8');
  const rows = JSON.parse(before);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].queries, ['SELECT default_query;']);
  assert.equal(rows[0].load_time, 999);
  assert.equal(rows[0].data_size, 999);
  assert.equal(rows[0]._source, 'engine/results/engine_sql_otel_logs_1m.json');
  writeFileSync(join(root, 'engine/results/broken.json'), '{');
  assert.notEqual(spawnSync('bash', [script]).status, 0);
  assert.equal(readFileSync(output, 'utf8'), before);
});

test('a named build gets a name of its own beside the default build, and two rows of one name fail', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'searchbench-results-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'frontend'));
  mkdirSync(join(root, 'engine/results'), { recursive: true });
  const script = join(root, 'frontend/build_results');
  copyFileSync(new URL('../build_results', import.meta.url), script);
  writeFileSync(join(root, 'engine/queries.sql'), 'SELECT 1;\n');
  const row = (system, storage, build) => JSON.stringify({
    system, dataset: 'otel_logs_1m', build, storage, result: [[1, 1, 1]], load_time: 0, data_size: 0,
  });
  writeFileSync(join(root, 'engine/results/engine_otel_logs_1m.json'), row('Engine', 'local', ''));
  writeFileSync(join(root, 'engine/results/engine_otel_logs_1m.main-1.json'), row('Engine', 'local', 'main-1'));
  writeFileSync(join(root, 'engine/results/engine_s3-local_otel_logs_1m.json'),
    row('Engine (s3 local)', 's3-local', ''));
  writeFileSync(join(root, 'engine/results/engine_s3-local_otel_logs_1m.main-1.json'),
    row('Engine (s3 local)', 's3-local', 'main-1'));
  execFileSync('bash', [script], { cwd: tmpdir() });
  const output = join(root, 'frontend/results.json');
  const before = readFileSync(output, 'utf8');
  assert.deepEqual(JSON.parse(before).map((r) => r.system).sort(),
    ['Engine', 'Engine (s3 local)', 'Engine main-1', 'Engine main-1 (s3 local)']);
  writeFileSync(join(root, 'engine/results/engine_again_otel_logs_1m.json'), row('Engine', 'local', ''));
  const again = spawnSync('bash', [script], { encoding: 'utf8' });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /otel_logs_1m Engine: engine\/results\/engine_again_otel_logs_1m\.json, engine\/results\/engine_otel_logs_1m\.json/);
  assert.equal(readFileSync(output, 'utf8'), before);
});

test('a row takes the load record of its own build and storage, never the other storage', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'searchbench-results-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'frontend'));
  mkdirSync(join(root, 'engine/results/load'), { recursive: true });
  const script = join(root, 'frontend/build_results');
  copyFileSync(new URL('../build_results', import.meta.url), script);
  writeFileSync(join(root, 'engine/queries.sql'), 'SELECT 1;\n');
  const row = (storage, build) => JSON.stringify({
    dataset: 'otel_logs_1m', build, storage, result: [[1, 1, 1]], load_time: 0, data_size: 0,
  });
  writeFileSync(join(root, 'engine/results/engine_otel_logs_1m.json'), row('local', ''));
  writeFileSync(join(root, 'engine/results/engine_s3-local_otel_logs_1m.json'), row('s3-local', ''));
  writeFileSync(join(root, 'engine/results/engine_v2_s3-local_otel_logs_1m.json'), row('s3-local', 'v2'));
  writeFileSync(join(root, 'engine/results/engine_s3-remote_otel_logs_1m.json'), row('s3-remote', ''));
  writeFileSync(join(root, 'engine/results/load/otel_logs_1m.json'), JSON.stringify({
    load_time: 10, data_size: 100, settle_time: 1, size_rule: 'du', resources_load: { cpu_ms: 4 },
  }));
  writeFileSync(join(root, 'engine/results/load/otel_logs_1m.s3-local.json'), JSON.stringify({
    load_time: 20, data_size: 5, settle_time: 2, size_rule: 'du', s3_provider: 'minio', object_size: 95,
    object_count: 3, s3_load: { requests: { put: 7 } }, s3_settle: { requests: { post: 1 } }, engine_version: 'x',
  }));
  execFileSync('bash', [script], { cwd: tmpdir() });
  const rows = Object.fromEntries(JSON.parse(readFileSync(join(root, 'frontend/results.json'), 'utf8'))
    .map((r) => [r._source.split('/').pop(), r]));
  const local = rows['engine_otel_logs_1m.json'];
  assert.deepEqual([local.load_time, local.data_size, local.object_size, local.resources_load],
    [10, 100, undefined, { cpu_ms: 4 }]);
  const s3 = rows['engine_s3-local_otel_logs_1m.json'];
  assert.deepEqual([s3.load_time, s3.data_size, s3.object_size, s3.object_count, s3.s3_provider],
    [20, 5, 95, 3, 'minio']);
  assert.deepEqual([s3.s3_load, s3.s3_settle, s3.engine_version], [{ requests: { put: 7 } }, { requests: { post: 1 } }, undefined]);
  assert.equal(rows['engine_v2_s3-local_otel_logs_1m.json'].load_time, 20);
  const remote = rows['engine_s3-remote_otel_logs_1m.json'];
  assert.deepEqual([remote.load_time, remote.data_size, remote.object_size], [0, 0, undefined]);
  rmSync(join(root, 'engine/results/load/otel_logs_1m.s3-local.json'));
  execFileSync('bash', [script], { cwd: tmpdir() });
  const unloaded = JSON.parse(readFileSync(join(root, 'frontend/results.json'), 'utf8'))
    .find((r) => r._source.endsWith('engine_s3-local_otel_logs_1m.json'));
  assert.deepEqual([unloaded.load_time, unloaded.data_size], [0, 0]);
});
