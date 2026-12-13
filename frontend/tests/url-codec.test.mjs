import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { loadSource } from './support/load-ts.mjs';

// Exercise the source codec without requiring a browser or a frontend build.
const { INITIAL_STATE } = loadSource('shared/model/state.ts');
const { restoreUrlState, shortState, base64UrlEncode } = loadSource('shared/model/url-codec.ts');
const { benchReducer } = loadSource('shared/model/reducer.ts');
const env = {
  datasets: ['otel_logs_100m'], systems: ['SereneDB', 'ArangoDB', 'NewEngine'], qTasks: [],
  priceSheets: ['aws', 'gcs'],
};
const restore = (search, environment = env) => ({
  ...INITIAL_STATE, ...restoreUrlState(search, environment, INITIAL_STATE).patch,
});
const shown = (state, environment = env) => environment.systems.filter((s) => !state.hidden.has(s));
const packedUrl = (packed) => `?s=${base64UrlEncode(packed)}`;

test('include selects exact system names and overrides legacy exclusions', () => {
  assert.deepEqual(shown(restore('?include=SereneDB,ArangoDB&hidden=SereneDB')), ['SereneDB', 'ArangoDB']);
  assert.deepEqual(shown(restore('?include=SereneDB,Unknown')), ['SereneDB']);
  assert.deepEqual(shown(restore('?include=Serene')), []);
  assert.deepEqual(shown(restore(packedUrl({ v: 1, i: 'ArangoDB', h: 'ArangoDB' }))), ['ArangoDB']);
});

test('allowlist survives sharing and excludes results added later', () => {
  const state = restore('?include=SereneDB,ArangoDB');
  const packed = shortState(state, env, 'dark');
  assert.equal(packed.i, 'ArangoDB,SereneDB');
  assert.equal(packed.h, undefined);
  const expanded = { ...env, systems: [...env.systems, 'AnotherEngine'] };
  assert.deepEqual(shown(restore(packedUrl(packed), expanded), expanded), ['SereneDB', 'ArangoDB']);
});

test('all, empty and unknown-only allowlists remain explicit after sharing', () => {
  for (const include of [env.systems.join(','), '', 'Unknown']) {
    const state = restore(`?include=${include}`);
    const packed = shortState(state, env, 'light');
    assert.equal(typeof packed.i, 'string');
    const expanded = { ...env, systems: [...env.systems, 'AnotherEngine'] };
    assert.deepEqual(shown(restore(packedUrl(packed), expanded), expanded), shown(state));
  }
});

test('participant controls update the shared allowlist', () => {
  let state = restore('?include=SereneDB');
  state = benchReducer(state, { type: 'part', sys: 'ArangoDB', visibleCount: 1 });
  assert.equal(shortState(state, env, 'light').i, 'ArangoDB,SereneDB');
  state = benchReducer(state, { type: 'toggle-all', present: env.systems });
  state = benchReducer(state, { type: 'toggle-all', present: env.systems });
  assert.equal(shortState(state, env, 'light').i, '');
});

test('old links and explicit themes retain their behavior', () => {
  assert.deepEqual(shown(restore('?hidden=ArangoDB')), ['SereneDB', 'NewEngine']);
  assert.deepEqual(shown(restore(packedUrl({ v: 1, h: 'ArangoDB' }))), ['SereneDB', 'NewEngine']);
  assert.equal(JSON.stringify(shortState(INITIAL_STATE, env, 'dark')), '{"v":1}');
  for (const theme of ['dark', 'light']) {
    assert.equal(restoreUrlState(`?theme=${theme}`, env, INITIAL_STATE).theme, theme);
  }
  const url = `${packedUrl({ v: 1, i: 'NewEngine', th: 'light' })}&include=SereneDB&theme=dark`;
  assert.deepEqual(shown(restore(url)), ['SereneDB']);
  assert.equal(restoreUrlState(url, env, INITIAL_STATE).theme, 'dark');
});

const views = (state) => [state.storage, state.measure, state.prices];

test('storage, measure and price sheet survive sharing and yield to readable overrides', () => {
  const state = restore('?storage=all&measure=cost&prices=gcs');
  assert.deepEqual(views(state), ['all', 'cost', 'gcs']);
  const packed = shortState(state, env, 'dark');
  assert.deepEqual([packed.st, packed.m, packed.pr], ['all', 'cost', 'gcs']);
  assert.deepEqual(views(restore(packedUrl(packed))), ['all', 'cost', 'gcs']);
  assert.deepEqual(views(restore(`${packedUrl(packed)}&measure=read&storage=s3-remote`)),
    ['s3-remote', 'read', 'gcs']);
});

test('links minted before storage and measures keep their bytes and open the local time view', () => {
  for (const url of ['', '?s=eyJ2IjoxfQ', packedUrl({ v: 1, t: 'charts', r: 'cold', s: 'load' })]) {
    assert.deepEqual(views(restore(url)), ['local', 'time', null]);
  }
  assert.equal(JSON.stringify(shortState(restore('?prices=aws&storage=local&measure=time'), env, 'dark')),
    '{"v":1}');
  const packed = shortState({ ...restore('?measure=requests'), metric: 'cold' }, env, 'light');
  assert.deepEqual(Object.keys(packed), ['v', 'r', 'th', 'm']);
});

test('unknown storage, measure and price sheet values open the defaults', () => {
  assert.deepEqual(views(restore('?storage=s3&measure=latency&prices=azure')), ['local', 'time', null]);
  assert.deepEqual(views(restore(packedUrl({ v: 1, st: 1, m: null, pr: 'unknown' }))), ['local', 'time', null]);
});

test('a query cell and a summary cell share the bottom panel, one at a time, and no link', () => {
  let state = restore('');
  state = benchReducer(state, { type: 'cell', sys: 'SereneDB', id: 'Q01' });
  state = benchReducer(state, { type: 'detail', sys: 'SereneDB', part: 'load' });
  assert.deepEqual([state.sel, state.detail], [null, { sys: 'SereneDB', part: 'load' }]);
  state = benchReducer(state, { type: 'cell', sys: 'ArangoDB', id: 'Q02' });
  assert.deepEqual([state.sel, state.detail], [{ sys: 'ArangoDB', id: 'Q02' }, null]);
  state = benchReducer(state, { type: 'detail', sys: 'SereneDB', part: 'start' });
  assert.equal(JSON.stringify(shortState(state, env, 'dark')), '{"v":1}');
  state = benchReducer(state, { type: 'qp-close' });
  assert.deepEqual([state.sel, state.detail], [null, null]);
});

test('the storage, measure and price switches update the shared state', () => {
  let state = restore('');
  state = benchReducer(state, { type: 'storage', value: 's3-local' });
  state = benchReducer(state, { type: 'measure', value: 'read' });
  state = benchReducer(state, { type: 'prices', value: 'gcs' });
  assert.deepEqual(shortState(state, env, 'dark'), { v: 1, st: 's3-local', m: 'read', pr: 'gcs' });
});

test('legacy UI uses the same allowlist wire format', () => {
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  const source = html.slice(html.indexOf('const state = {'), html.indexOf('// ---- data helpers'));
  const context = vm.createContext({
    DATA: env.systems.map(system => ({ system })), datasets: env.datasets,
    TextEncoder, TextDecoder, URLSearchParams, btoa, atob,
    qTasksFor: () => [], curDataset: () => env.datasets[0],
    window: { location: { search: '?include=SereneDB,ArangoDB&theme=dark' } },
  });
  vm.runInContext(source + '\nrestoreUrlState();', context);
  assert.equal(vm.runInContext('shortState().i', context), 'ArangoDB,SereneDB');
  assert.equal(vm.runInContext('state.hidden.has("NewEngine")', context), true);
});
