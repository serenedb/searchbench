import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './support/load-ts.mjs';

const {
  DEFAULT_TIMEOUT_CAP, NA, capOf, cellStore, coverageMap, diskRead, fastestForQuery, geomeanMap, isTimeout,
  measureUnit, measureValue, metricValue, rankScoreMap, ratioOf, timedOut, tryIndex,
} = loadSource('shared/lib/metrics.ts');
const {
  SUMMARY, engineStart, engineStartDiskRead, engineStarts, firstMonthCost, firstMonthParts, loadCost, loadWrites, queryCost,
  storageCost,
} = loadSource('shared/lib/summary.ts');
const { classACount, classBCount, costPerThousand, requestCount } = loadSource('shared/lib/windows.ts');
const { BYTES_PER_GB, PRICE_SHEETS, priceSheet } = loadSource('shared/config/prices.ts');
const { engineOf, storageOf } = loadSource('shared/lib/rows.ts');
const { combinedRanking, groupedByEngine, orderedVisible, runRanking, totalSize } = loadSource('shared/lib/ranking.ts');
const { fmtCount, fmtUnlogged, fmtUsd } = loadSource('shared/lib/format.ts');

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-12 * Math.max(1, Math.abs(expected)), `${actual} ≉ ${expected}`);

/** A store window: requests by class, then any other fields. */
const sw = (requests = {}, extra = {}) => ({
  requests: { get: 0, put: 0, post: 0, delete: 0, list: 0, head: 0, other: 0, ...requests },
  bytes_in: 0, bytes_out: 0, errors: 0, ...extra,
});
/** A container window reading `read` bytes. */
const rw = (read) => ({ cpu_ms: 1, read_bytes: read, write_bytes: 0, read_ios: 0, write_ios: 0 });

// Q1 ran clean; Q2 hit the cap on its cold try, so `result` is padded and only
// one try has a window; Q3's cold try failed; Q4's hot tries tie.
const s3 = {
  system: 'Engine (s3 local)', storage: 's3-local',
  result: [[0.5, 0.2, 0.1], [60, 60, 60], [null, 0.3, 0.3], [0.4, 0.05, 0.05]],
  byId: { Q1: 0, Q2: 1, Q3: 2, Q4: 3 },
  s3: [
    { start: sw({ head: 1 }, { bytes_out: 400 }), tries: [sw({ get: 85, head: 85 }, { bytes_out: 1000 }),
      sw({ get: 2 }, { bytes_out: 20 }), sw({ get: 1 }, { bytes_out: 5 })], after: sw({ put: 3 }) },
    { start: sw({ head: 1 }), tries: [sw({ get: 10 }, { bytes_out: 64 })], after: sw() },
    { start: sw(), tries: [sw({ get: 4 }), sw({ get: 3 }), sw({ get: 7 })], after: sw() },
    { start: sw(), tries: [sw({ list: 2, post: 1, delete: 5, other: 1 }), sw({ get: 1 }), sw({ get: 2 })], after: sw() },
  ],
  resources: [
    { start: rw(8192), tries: [rw(4096), rw(0), rw(0)], after: rw(0), mem_peak: 7 },
    { start: null, tries: [null], after: null, mem_peak: null },
    { start: null, tries: [rw(0), rw(0), rw(0)], after: null, mem_peak: 1 },
    { start: null, tries: [rw(0), rw(0), rw(0)], after: null, mem_peak: 1 },
  ],
};
// Restarted before its cold try; its hot try has no counter reading.
const local = {
  system: 'Engine', result: [[0.4, 0.1, 0.2]], byId: { Q1: 0 },
  resources: [{ start: rw(251772928), tries: [rw(4096), rw(0), null], after: null, mem_peak: 5 }],
};
const remote = {
  system: 'Engine (s3 remote)', storage: 's3-remote', result: [[0.9, 0.3, 0.3]], byId: { Q1: 0 },
};
const at = (metric, measure, prices = null) => ({ metric, measure, prices });

test('a cell stands for the cold try or the fastest hot try, whatever the measure', () => {
  assert.deepEqual([tryIndex(s3, 'Q1', 'cold'), tryIndex(s3, 'Q1', 'hot')], [0, 2]);
  assert.equal(tryIndex(s3, 'Q4', 'hot'), 1);
  assert.equal(tryIndex(s3, 'Q3', 'cold'), null);
  assert.equal(tryIndex(s3, 'Q9', 'hot'), null);
  assert.deepEqual([metricValue(s3, 'Q1', 'cold'), metricValue(s3, 'Q1', 'hot')], [0.5, 0.1]);
  assert.equal(measureValue(s3, 'Q1', at('hot', 'time')), 0.1);
});

test('requests: a cell counts its try alone, the restart before the cold try left out', () => {
  assert.equal(measureValue(s3, 'Q1', at('cold', 'requests')), 170, 'the restart is Engine start\'s');
  assert.equal(measureValue(s3, 'Q1', at('hot', 'requests')), 1);
  assert.equal(measureValue(s3, 'Q4', at('cold', 'requests')), 9, 'deletes and other requests count');
  assert.equal(measureValue(s3, 'Q4', at('hot', 'requests')), 1, 'the first of equal hot tries');
  assert.equal(measureValue(s3, 'Q2', at('cold', 'requests')), 10);
  assert.equal(measureValue(s3, 'Q2', at('hot', 'requests')), null, 'a capped try has no window');
  assert.equal(measureValue(s3, 'Q3', at('cold', 'requests')), null, 'a failed try has no number');
  assert.equal(measureValue(local, 'Q1', at('cold', 'requests')), NA);
  assert.equal(measureValue(remote, 'Q1', at('cold', 'requests')), null, 'not recorded is not zero');
  assert.equal(requestCount(cellStore(s3, 'Q1', 'cold')), 170);
});

test('read: the store sent it to an s3 engine, the disk to a local one, the restart left out', () => {
  assert.equal(measureValue(s3, 'Q1', at('cold', 'read')), 1000, 'not the restart\'s 400');
  assert.equal(measureValue(s3, 'Q1', at('hot', 'read')), 5);
  assert.equal(diskRead(s3, 'Q1', 'cold'), 4096, 'the other number, from its container');
  assert.equal(measureValue(local, 'Q1', at('cold', 'read')), 4096);
  assert.equal(measureValue(local, 'Q1', at('hot', 'read')), 0);
  assert.equal(measureValue({ ...local, result: [[0.4, 0.2, 0.1]] }, 'Q1', at('hot', 'read')), null);
  assert.equal(measureValue({ ...local, resources: undefined }, 'Q1', at('cold', 'read')), null);
  assert.equal(measureValue(remote, 'Q1', at('cold', 'read')), null);
});

test('cost: class A and B requests at the sheet, deletes free, per 1,000 queries', () => {
  const aws = priceSheet('aws');
  assert.equal(priceSheet(null), PRICE_SHEETS[0]);
  assert.equal(priceSheet('unknown'), PRICE_SHEETS[0]);
  near(measureValue(s3, 'Q1', at('cold', 'cost', 'aws')), 170 * aws.class_b.usd);
  near(measureValue(s3, 'Q4', at('cold', 'cost', 'aws')), 3 * aws.class_a.usd + 1 * aws.class_b.usd);
  near(measureValue(s3, 'Q4', at('cold', 'cost', 'gcs')), 3 * priceSheet('gcs').class_a.usd + priceSheet('gcs').class_b.usd);
  assert.equal(measureValue(local, 'Q1', at('cold', 'cost')), NA);
  assert.equal(measureValue(remote, 'Q1', at('cold', 'cost')), null);
  const sheet = { class_a: { usd: 10 }, class_b: { usd: 1 }, delete: { usd: 100 } };
  const w = sw({ put: 1, post: 2, list: 3, get: 4, head: 5, other: 6, delete: 7 });
  assert.deepEqual([classACount(w), classBCount(w), requestCount(w)], [6, 15, 28]);
  assert.equal(costPerThousand(w, sheet), 6 * 10 + 15 * 1 + 7 * 100);
});

test('a try is a timeout at the cap it ran under: the cold cap for the first, the warm one after', () => {
  const capped = {
    system: 'A', result: [[98.9, 1, 1], [180, 60, 60]], byId: { Q1: 0, Q2: 1 }, query_timeout: 60, cold_timeout: 180,
  };
  assert.deepEqual([capOf(capped, 'cold'), capOf(capped, 'hot')], [180, 60]);
  assert.deepEqual([timedOut(capped, 'Q1', 'cold'), timedOut(capped, 'Q2', 'cold'), timedOut(capped, 'Q2', 'hot')],
    [false, true, true]);
  const old = { system: 'B', result: [[60.5, 1, 1]], byId: { Q1: 0 } };
  assert.equal(capOf(old, 'cold'), DEFAULT_TIMEOUT_CAP, 'a file without caps ran under 60 s');
  assert.equal(timedOut(old, 'Q1', 'cold'), true);
  assert.equal(capOf({ ...old, query_timeout: 90 }, 'cold'), 90, 'without a cold cap, the warm one');
  assert.equal(timedOut({ ...old, result: [[100, 1, 1]], query_timeout: 180, cold_timeout: 180 }, 'Q1', 'cold'), false,
    '100 s under a 180 s cap is an answer');
  assert.equal(isTimeout(1e6, 0), false, '0 is uncapped');
});

test('cold tries under a longer cold cap count in the geomean and as completed', () => {
  const ids = ['Q1', 'Q2'];
  const slow = {
    system: 'slow', result: [[98.9, 1, 1], [180, 60, 60]], byId: { Q1: 0, Q2: 1 }, query_timeout: 60, cold_timeout: 180,
  };
  const fast = { system: 'fast', result: [[9.89, 1, 1], [1, 1, 1]], byId: { Q1: 0, Q2: 1 } };
  near(geomeanMap([slow, fast], ids, at('cold', 'time')).get('slow'), (0.01 + 98.9) / (0.01 + 9.89));
  assert.deepEqual(coverageMap([slow], ids, at('cold', 'time')).get('slow'), { supported: 2, completed: 1 });
});

test('a try killed at the cap is never a row\'s best, and a padded hot try is supported but not completed', () => {
  const cold = at('cold', 'read');
  const killed = {
    system: 'killed', storage: 's3-local', result: [[60, 60, 60]], byId: { Q1: 0 },
    s3: [{ start: sw(), tries: [sw({ get: 3 }, { bytes_out: 10 })], after: sw() }],
  };
  const answered = {
    system: 'answered', storage: 's3-local', result: [[0.5, 0.1, 0.1]], byId: { Q1: 0 },
    s3: [{ start: sw(), tries: [sw({ get: 80 }, { bytes_out: 1000 }), sw(), sw()], after: sw() }],
  };
  assert.equal(fastestForQuery([killed, answered], 'Q1', cold), 1000, 'the kill read less because it stopped early');
  assert.equal(geomeanMap([killed, answered], ['Q1'], cold).get('answered'), 1);
  assert.equal(fastestForQuery([killed], 'Q1', cold), null, 'a kill is no answer, so no engine has the best one');
  const hot = at('hot', 'requests');
  assert.equal(measureValue(killed, 'Q1', hot), null, 'a padded hot try has no window');
  const cov = coverageMap([killed, answered], ['Q1'], hot);
  assert.deepEqual(cov.get('killed'), { supported: 1, completed: 0 });
  assert.deepEqual(cov.get('answered'), { supported: 1, completed: 1 });
});

test('rankings sort by ClickBench\'s score: a query not answered counts at twice the larger of 300 s and the slowest', () => {
  const ids = ['Q1', 'Q2'];
  const a = {
    system: 'A', result: [[0.05, 0.01, 0.02], [0.2, 0.1, 0.1]], byId: { Q1: 0, Q2: 1 }, load_time: 100, data_size: 2e9,
    version: '1.0', date: '2026-12-01', _source: 'a/results/a.json',
  };
  const b = { system: 'B', result: [[0.02, 0.005, 0.005], [null, null, null]], byId: { Q1: 0, Q2: 1 }, load_time: 50, data_size: 4e9 };
  const c = {
    system: 'C', result: [[0.5, 0.3, 0.3], [0.9, 180, 180]], byId: { Q1: 0, Q2: 1 }, query_timeout: 180, cold_timeout: 180,
    load_time: 400,
  };
  // Cold: B skips Q2, which counts at 2 × 300 s against A's 0.2 s, so B ranks last despite the fastest Q1.
  near(rankScoreMap([b, c, a], ids, at('cold', 'time')).get('B'), Math.sqrt(1 * (0.01 + 600) / (0.01 + 0.2)));
  const rank = (metric) => runRanking([b, c, a], ids, at(metric, 'time')).map((x) => [x.name, x.text]);
  assert.deepEqual(rank('cold'), [['A', '1.41× · 2/2'], ['C', '8.58× · 2/2'], ['B', '53.45× · 1/2']]);
  assert.deepEqual(rank('hot'), [['A', '1.15× · 2/2'], ['B', '73.86× · 1/2'], ['C', '336× · 1/2']],
    'a hot try killed at the 180 s cap counts as a query not answered');
  const [first, , last] = runRanking([b, c, a], ids, at('hot', 'time'));
  assert.deepEqual([first.note, first.href], ['1.0 · 2026-12-01', 'https://github.com/serenedb/searchbench/blob/main/a/results/a.json']);
  assert.equal(last.href, undefined);
  assert.match(last.title, /counted at 2× the larger of 300 s and its slowest answer .* answered 1 of 2, 1 run but not answered$/);
  assert.deepEqual(runRanking([a, s3], ['Q1'], at('cold', 'requests')).map((x) => x.name), ['Engine (s3 local)'],
    'a local engine has no requests to rank');
  assert.deepEqual(runRanking([s3, remote, local, a], ['Q1'], at('cold', 'read')).map((x) => x.name),
    ['Engine (s3 local)', 'Engine'], 'an engine with no number under the measure has nothing to rank by');

  // ClickBench's rule: twice the larger of 300 s and the engine's own slowest answer.
  const capped = (system, result) => ({
    system, result, byId: { Q1: 0, Q2: 1 }, query_timeout: 600, cold_timeout: 600,
  });
  const killedOnQ1 = capped('killed', [[600, null, null], [1, 1, 1]]);
  const slowOnQ1 = capped('slow', [[10, 1, 1], [1, 1, 1]]);
  near(rankScoreMap([killedOnQ1, slowOnQ1], ids, at('cold', 'time')).get('killed'),
    Math.sqrt((0.01 + 600) / (0.01 + 10)), 'a try killed at the 600 s cap is no answer to raise the floor with');
  const longOnQ1 = capped('long', [[400, 1, 1], [1, 1, 1]]);
  const skipsQ1 = capped('skips', [[null, null, null], [1, 1, 1]]);
  near(rankScoreMap([longOnQ1, skipsQ1], ids, at('cold', 'time')).get('skips'),
    Math.sqrt((0.01 + 600) / (0.01 + 400)), 'another engine\'s slow answer does not raise it either');

  // Without 300 s: twice the largest answer, at least ten of the unit, so a missing query costs something.
  const zeroHot = (system, q2) => ({
    system, storage: 's3-local', result: [[0.5, 0.1, 0.1], q2 ? [0.5, 0.1, 0.1] : [null, null, null]],
    byId: { Q1: 0, Q2: 1 },
    s3: [{ start: sw(), tries: [sw({ get: 4 }), sw(), sw()], after: sw() },
      { start: sw(), tries: [sw({ get: 4 }), sw(), sw()], after: sw() }],
  });
  const both = zeroHot('both', true);
  const one = zeroHot('one', false);
  near(rankScoreMap([both, one], ids, at('hot', 'requests')).get('one'), Math.sqrt((10 + 2 * 10) / (10 + 0)));
  assert.deepEqual(runRanking([one, both], ids, at('hot', 'requests')).map((x) => x.name), ['both', 'one']);
  near(rankScoreMap([both, one], ids, at('cold', 'requests')).get('one'), Math.sqrt((10 + 2 * 10) / (10 + 4)),
    'the largest answer, 4 requests, is under the floor of 10');

  const combined = combinedRanking([b, c, a], ids, null);
  assert.deepEqual(combined.map((x) => [x.name, x.text]), [['A', '1.25×'], ['B', '31.39×'], ['C', '98.14×']]);
  near(combined[0].v, Math.exp(0.6 * Math.log(Math.sqrt(4 / 3)) + 0.2 * Math.log(Math.SQRT2) + 0.1 * Math.log(2)));
  assert.match(combined[2].title, /no size, so the other parts weigh more$/);
  assert.equal(totalSize({ ...s3, data_size: 10, object_size: 90 }), 100, 'an s3 engine keeps its bucket too');
  assert.equal(totalSize({ ...local, data_size: 10, object_size: 90 }), 10);
});

test('request cost: the mean cold try\'s dollars per 1,000 over the answered queries', () => {
  const aws = priceSheet('aws');
  near(queryCost(s3, ['Q1', 'Q2', 'Q3'], aws), measureValue(s3, 'Q1', at('cold', 'cost', 'aws')),
    'Q2 timed out and Q3 has no cold try');
  assert.equal(queryCost(local, ['Q1'], aws), null);
});

test('the first month: a month of storage, the load once, one engine start and 1,000 cold queries', () => {
  const aws = priceSheet('aws');
  const GiB = 2 ** 30;
  const built = { ...s3, data_size: 2 * GiB, object_size: 8 * GiB, s3_load: sw({ put: 100, get: 10 }), s3_settle: sw({ put: 20 }) };
  const p = firstMonthParts(built, aws);
  near(p.storage, storageCost(built, aws));
  near(p.load, loadCost(built, aws));
  near(p.start, engineStart(built, aws, 'cost') / 1000, 'one restart, not a thousand');
  near(p.queries, queryCost(built, Object.keys(built.byId), aws), 'every query of the run, whatever is on screen');
  near(firstMonthCost(built, aws), p.storage + p.load + p.start + p.queries);
  const disk = { ...local, data_size: GiB };
  near(firstMonthCost(disk, aws), storageCost(disk, aws), 'a local engine pays for its disk only');
  assert.equal(firstMonthCost({ ...remote, data_size: GiB, object_size: GiB }, aws), null, 'requests not counted, no total');
  assert.equal(firstMonthCost({ ...built, data_size: 0 }, aws), null, 'no size, no total');
});

test('load disk writes: what the load and the settle wrote to the engine\'s own disk', () => {
  const ww = (write) => ({ cpu_ms: 1, read_bytes: 0, write_bytes: write, read_ios: 0, write_ios: 0 });
  assert.equal(loadWrites({ ...local, resources_load: ww(7), resources_settle: ww(3) }), 10);
  assert.equal(loadWrites({ ...local, resources_load: ww(7) }), 7, 'no settle step');
  assert.equal(loadWrites(local), null, 'no container counters');
});

test('every price carries its source and the day it was read', () => {
  assert.equal(BYTES_PER_GB, 2 ** 30);
  assert.deepEqual(PRICE_SHEETS.map((s) => s.id), ['aws', 'gcs']);
  for (const s of PRICE_SHEETS) {
    for (const p of [s.storage, s.class_a, s.class_b, s.delete, s.local_disk]) {
      assert.equal(typeof p.usd, 'number');
      assert.match(p.source, /^https:\/\//);
      assert.match(p.as_of, /^\d{4}-\d\d-\d\d$/);
    }
  }
});

test('ratios floor at the measure unit, and the geomean drops timeouts and n/a', () => {
  const aws = priceSheet('aws');
  assert.deepEqual(['time', 'requests', 'read'].map((m) => measureUnit(m, aws)), [0.001, 1, 4096]);
  assert.equal(measureUnit('cost', aws), aws.class_b.usd);
  assert.equal(ratioOf(0, 0, 1), 1);
  assert.equal(ratioOf(5, 0, 1), 5);
  assert.equal(ratioOf(0.0005, 0.002), 0.5);
  const opts = at('cold', 'requests');
  const list = [s3, local, remote];
  assert.equal(fastestForQuery(list, 'Q1', opts), 170);
  const geo = geomeanMap(list, ['Q1', 'Q2', 'Q4'], opts);
  assert.equal(geo.get('Engine (s3 local)'), 1, 'Q2 timed out, Q1 and Q4 are the best');
  assert.equal(geo.get('Engine'), null);
  const cov = coverageMap(list, ['Q1', 'Q2', 'Q3', 'Q4'], opts);
  assert.deepEqual(cov.get('Engine (s3 local)'), { supported: 3, completed: 2 });
  assert.deepEqual(cov.get('Engine'), { supported: 0, completed: 0 });
  assert.deepEqual(coverageMap(list, ['Q1'], at('cold', 'time')).get('Engine'), { supported: 1, completed: 1 });
});

test('summary rows: storage cost, load cost, sizes, and old rows without the new fields', () => {
  const aws = priceSheet('aws');
  const s3Build = {
    ...s3, object_size: 539480921, object_count: 88, data_size: 16822272, settle_time: 0.039, load_time: 3.2,
    s3_load: sw({ put: 163, post: 64, head: 1 }, { bytes_in: 539497678, bytes_out: 27776 }),
    s3_settle: sw(),
  };
  const localBuild = { ...local, data_size: 544284672, load_time: 2.1, settle_time: 51, size_rule: 'du' };
  near(storageCost(s3Build, aws),
    (539480921 / 2 ** 30) * aws.storage.usd + (16822272 / 2 ** 30) * aws.local_disk.usd);
  assert.equal(storageCost({ ...s3Build, object_size: undefined }, aws), null);
  near(storageCost(localBuild, aws), (544284672 / 2 ** 30) * aws.local_disk.usd);
  near(loadCost(s3Build, aws), (227 * aws.class_a.usd + 1 * aws.class_b.usd) / 1000);
  const get = (key, r) => SUMMARY[key].get(r, aws);
  assert.deepEqual(['bucket', 'load-requests', 'load-bytes', 'settle-requests', 'settle-bytes'].map((k) => get(k, s3Build)),
    [539480921, 228, 539497678 + 27776, 0, 0]);
  assert.deepEqual(['bucket', 'load-requests', 'load-cost'].map((k) => get(k, localBuild)), [NA, NA, NA]);
  assert.deepEqual(['load', 'settle', 'size'].map((k) => get(k, localBuild)), [2.1, 51, 544284672]);
  const old = { system: 'Old', result: [[1, 1, 1]], byId: { Q1: 0 }, load_time: 0, data_size: 0 };
  assert.deepEqual(['load', 'settle', 'size', 'storage-cost'].map((k) => get(k, old)), [null, null, null, null]);
  assert.deepEqual(['load-cost', 'storage-cost', 'load-requests'].map((k) => get(k, remote)), [null, null, null]);
});

test('Engine start: the mean restart under each measure, n/a and missing kept apart', () => {
  const aws = priceSheet('aws');
  assert.equal(engineStart(s3, aws, 'time'), null, 'a run without start_time: missing, never zero');
  assert.equal(engineStart({ ...s3, start_time: [1.5, null, 2.5, null] }, aws, 'time'), 2,
    'a query without a restart is left out of the mean');
  assert.deepEqual(engineStarts(s3, aws, 'requests'), [1, 1, 0, 0]);
  assert.equal(engineStart(s3, aws, 'requests'), 0.5);
  assert.equal(engineStart(s3, aws, 'read'), 100, 'the store\'s bytes out');
  assert.equal(engineStartDiskRead(s3), 8192, 'its own disk, apart: only the first restart has a reading');
  assert.equal(engineStartDiskRead(remote), null);
  near(engineStart(s3, aws, 'cost'), 0.5 * aws.class_b.usd);
  assert.deepEqual(['requests', 'cost'].map((m) => engineStart(local, aws, m)), [NA, NA]);
  assert.equal(engineStart(local, aws, 'read'), 251772928, 'the disk the container read at start');
  assert.equal(engineStart({ ...local, resources: [{ start: null, tries: [], after: null, mem_peak: null }] },
    aws, 'read'), null, 'no restart recorded');
  assert.deepEqual(['time', 'requests', 'read', 'cost'].map((m) => engineStart(remote, aws, m)),
    [null, null, null, null]);
  assert.equal(SUMMARY.start.get(s3, aws, 'requests'), 0.5);
  assert.deepEqual(['time', 'requests', 'read'].map((m) => SUMMARY.start.unit(aws, m)), [0.001, 1, 4096]);
  const otherS3 = {
    system: 'Other (s3 local)', storage: 's3-local', result: [[1, 1, 1]], byId: { Q1: 0 },
    s3: [{ start: sw(), tries: [sw()], after: sw() }],
  };
  const state = {
    sortRow: 'start', sortDir: 1, metric: 'cold', measure: 'requests', prices: null, storage: 'local',
    hidden: new Set(), activeTags: new Set(), manualOrder: null,
  };
  assert.deepEqual(orderedVisible([s3, local, remote, otherS3], [], state).map((r) => r.system),
    ['Other (s3 local)', 'Engine (s3 local)', 'Engine', 'Engine (s3 remote)']);
});

test('the All view puts each engine\'s storages side by side, local first', () => {
  assert.deepEqual([local, s3, remote].map(storageOf), ['local', 's3-local', 's3-remote']);
  assert.deepEqual([local, s3, remote].map(engineOf), ['Engine', 'Engine', 'Engine']);
  assert.equal(engineOf({ system: 'X (v2, s3 remote)', storage: 's3-remote' }), 'X (v2)');
  const other = { system: 'Other', result: [[0.1, 0.01, 0.01]], byId: { Q1: 0 } };
  const otherS3 = {
    system: 'Other (s3 local)', storage: 's3-local', result: [[2, 1, 1]], byId: { Q1: 0 },
    s3: [{ start: sw(), tries: [sw(), sw(), sw()], after: sw() }],
  };
  assert.deepEqual(groupedByEngine([remote, other, s3, otherS3, local]).map((r) => r.system),
    ['Engine', 'Engine (s3 local)', 'Engine (s3 remote)', 'Other', 'Other (s3 local)']);
  const state = {
    sortRow: 'default', sortDir: 1, metric: 'cold', measure: 'time', prices: null, storage: 'all',
    hidden: new Set(), activeTags: new Set(), manualOrder: null,
  };
  const rows = [local, s3, remote, other, otherS3];
  assert.deepEqual(orderedVisible(rows, ['Q1'], state).map((r) => r.system),
    ['Other', 'Other (s3 local)', 'Engine', 'Engine (s3 local)', 'Engine (s3 remote)']);
  assert.deepEqual(orderedVisible(rows, ['Q1'], { ...state, storage: 's3-local' }).map((r) => r.system),
    ['Other', 'Engine', 'Engine (s3 local)', 'Engine (s3 remote)', 'Other (s3 local)'],
    'only the All view groups; the caller filters the storage');
  assert.deepEqual(orderedVisible(rows, ['Q1'], { ...state, manualOrder: ['Engine (s3 remote)', 'Other'] })
    .map((r) => r.system).slice(0, 2), ['Engine (s3 remote)', 'Other'], 'a dragged order is kept');
  assert.deepEqual(orderedVisible(rows, ['Q1'], { ...state, sortRow: 'q:Q1', measure: 'requests' }).map((r) => r.system),
    ['Other', 'Other (s3 local)', 'Engine', 'Engine (s3 local)', 'Engine (s3 remote)']);
});

test('a summary row sorts by the number it shows, missing and n/a as the query rows do', () => {
  const rows = [
    { system: 'A', result: [], byId: {}, load_time: 0 },
    { system: 'B', result: [], byId: {}, load_time: 5 },
    { system: 'C (s3 local)', storage: 's3-local', result: [], byId: {}, load_time: 2, object_size: 10 },
  ];
  const state = {
    sortRow: 'load', sortDir: 1, metric: 'hot', measure: 'time', prices: null, storage: 'all',
    hidden: new Set(), activeTags: new Set(), manualOrder: null,
  };
  const order = (s) => orderedVisible(rows, [], { ...state, ...s }).map((r) => r.system);
  assert.deepEqual(order({ storage: 'local' }), ['C (s3 local)', 'B', 'A'], 'a load record never written reads 0');
  assert.deepEqual(order({ sortRow: 'bucket', storage: 'local' }), ['C (s3 local)', 'A', 'B']);
  assert.deepEqual(order({ sortDir: -1, storage: 'local' }), ['A', 'B', 'C (s3 local)']);
});

test('counts and dollars read at a glance', () => {
  assert.deepEqual([0, 171, 9999, 12345, 456789, 1.2e6].map(fmtCount), ['0', '171', '9999', '12.3k', '457k', '1.2M']);
  assert.deepEqual([0.5, 99.5, 150.4].map(fmtCount), ['0.5', '99.5', '150'], 'a mean of counts');
  assert.equal(fmtUnlogged(281, { getobject: 281 }), '+281 unlogged: getobject 281');
  assert.equal(fmtUnlogged(3, { headobject: 1, getobject: 2 }), '+3 unlogged: getobject 2, headobject 1');
  assert.deepEqual([fmtUnlogged(5), fmtUnlogged(0, { getobject: 0 }), fmtUnlogged(undefined)], ['+5 unlogged', '', '']);
  assert.deepEqual([0, 0.0684, 0.0004, 1.1354, 12.34, 123.4].map(fmtUsd),
    ['$0', '$0.0684', '$0.000400', '$1.14', '$12.3', '$123']);
});
