import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/shared/lib/metrics.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const m = {};
vm.runInNewContext(outputText, { exports: m });

const row = (system, result, caps = {}) => ({
  system,
  result,
  byId: Object.fromEntries(result.map((_, i) => [`Q${i + 1}`, i])),
  ...caps,
});

test('a cold try is a timeout only at the cold cap its run used', () => {
  const r = row('A', [[98.9, 1, 1], [180, 60, 60]], { query_timeout: 60, cold_timeout: 180 });
  assert.equal(m.capOf(r, 'cold'), 180);
  assert.equal(m.capOf(r, 'hot'), 60);
  assert.equal(m.isTimeout(m.metricValue(r, 'Q1', 'cold'), m.capOf(r, 'cold')), false);
  assert.equal(m.isTimeout(m.metricValue(r, 'Q2', 'cold'), m.capOf(r, 'cold')), true);
  assert.equal(m.isTimeout(m.metricValue(r, 'Q2', 'hot'), m.capOf(r, 'hot')), true);
});

test('a results file without caps ran under the 60 s default; 0 is uncapped', () => {
  const old = row('B', [[60.5, 1, 1]]);
  assert.equal(m.capOf(old, 'cold'), m.DEFAULT_TIMEOUT_CAP);
  assert.equal(m.isTimeout(60.5, m.capOf(old, 'cold')), true);
  assert.equal(m.capOf(row('C', [[1]], { query_timeout: 90 }), 'cold'), 90);
  assert.equal(m.isTimeout(1e6, 0), false);
});

test('cold tries under a longer cold cap count in the geomean and as completed', () => {
  const ids = ['Q1', 'Q2'];
  const slow = row('slow', [[98.9, 1, 1], [180, 60, 60]], { query_timeout: 60, cold_timeout: 180 });
  const fast = row('fast', [[9.89, 1, 1], [1, 1, 1]]);
  const geo = m.geomeanMap([slow, fast], ids, 'cold');
  assert.ok(Math.abs(geo.get('slow') - (m.SMOOTH + 98.9) / (m.SMOOTH + 9.89)) < 1e-9);
  assert.deepEqual({ ...m.coverageMap([slow], ids, 'cold').get('slow') }, { supported: 2, completed: 1 });
});
