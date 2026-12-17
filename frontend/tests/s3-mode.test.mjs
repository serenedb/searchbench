import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { buildStandalone } from '../scripts/standalone.mjs';

const MiB = 2 ** 20;
const GiB = 2 ** 30;
const base = {
  version: '1', os: 'test', date: '2026-12-07', dataset: 'otel_logs_1m', tags: [],
  query_tags: [{ id: 'Q01', task: 'count', filter: 'term', freq: 'hi' }, { id: 'Q02', task: 'top_k', filter: 'phrase', freq: 'lo' }],
  queries: ['SELECT 1;', 'SELECT 2;'],
};
const sw = (requests = {}, extra = {}) => ({
  requests: { get: 0, put: 0, post: 0, delete: 0, list: 0, head: 0, other: 0, ...requests },
  by_api: {}, bytes_in: 0, bytes_out: 0, errors: 0, status: {}, objects: 0, ranged: 0,
  ttr_ms: null, ttfb_ms: null, peak_inflight: 0, ...extra,
});
const rw = (read, cpu = 0) => ({ cpu_ms: cpu, read_bytes: read, write_bytes: 0, read_ios: 0, write_ios: 0 });

// Alpha ran on its disk and on the box's MinIO, restarting before Q01's cold
// try; Beta on its disk without a load record and on a remote bucket whose
// requests were not counted.
const ROWS = [
  {
    ...base, system: 'Alpha', storage: 'local', load_time: 10, data_size: GiB, settle_time: 2, size_rule: 'du',
    result: [[0.05, 0.01, 0.02], [0.2, 0.1, 0.1]],
    resources: [
      { start: rw(64 * MiB), tries: [rw(8 * MiB), rw(0), rw(0)], after: rw(0), mem_peak: 512 * MiB },
      { start: null, tries: [rw(MiB), rw(0), rw(0)], after: rw(0), mem_peak: 512 * MiB },
    ],
  },
  {
    ...base, system: 'Alpha (s3 local)', storage: 's3-local', s3_provider: 'minio', load_time: 12,
    data_size: 64 * MiB, settle_time: 3, size_rule: 'adapter', object_size: 2 * GiB, object_count: 10,
    s3_load: sw({ put: 100, post: 10, head: 1 }, {
      by_api: { PutObject: 60, PutObjectPart: 40, NewMultipartUpload: 5, CompleteMultipartUpload: 5, HeadObject: 1 },
      bytes_in: 2 * GiB,
    }),
    s3_settle: sw(), s3_unlogged: 3, s3_unlogged_by_api: { headobject: 1, getobject: 2 },
    resources_load: { cpu_ms: 1000, read_bytes: 0, write_bytes: 3 * GiB, read_ios: 0, write_ios: 0 },
    result: [[0.08, 0.01, 0.01], [0.3, 0.2, 0.2]], start_time: [1.5, null],
    s3: [
      {
        start: sw({ head: 1 }, { by_api: { HeadObject: 1 }, bytes_out: 2048, objects: 1 }),
        tries: [
          sw({ get: 85, head: 85 }, {
            by_api: { GetObject: 85, HeadObject: 85 }, bytes_out: 40 * MiB, errors: 2, status: { 404: 2 },
            objects: 85, ranged: 85, ttr_ms: { p50: 1.5, p99: 9, max: 12, sum: 300 }, peak_inflight: 4,
          }),
          sw({ get: 2 }, { by_api: { GetObject: 2 }, bytes_out: 8192 }),
          sw(),
        ],
        after: { requests: sw().requests, bytes_in: 0, bytes_out: 0, errors: 0 },
      },
      { start: sw(), tries: [sw({ get: 10, list: 1 }), sw(), sw()], after: sw() },
    ],
    resources: [
      { start: rw(240 * MiB, 400), tries: [rw(4096, 9), rw(0), rw(0)], after: rw(0), mem_peak: 600 * MiB },
      { start: null, tries: [rw(0), rw(0), rw(0)], after: null, mem_peak: null },
    ],
  },
  { ...base, system: 'Beta', load_time: 0, data_size: 0, result: [[0.02, 0.005, 0.005], [null, null, null]] },
  {
    ...base, system: 'Beta (s3 remote)', storage: 's3-remote', s3_provider: 'gcs', load_time: 30,
    data_size: 10 * MiB, object_size: 3 * GiB, object_count: 30, result: [[0.5, 0.3, 0.3], [0.9, 180, 180]],
    start_time: [2, 4], query_timeout: 180, cold_timeout: 180,
  },
  { ...base, dataset: 'otel_logs_100k', system: 'Alpha', storage: 'local', result: [[0.01, 0.01, 0.01], [0.02, 0.01, 0.01]] },
];

const stub = (name) => fileURLToPath(new URL(`./support/${name}`, import.meta.url));

test('storage views, measures, prices and the query breakdown render from their rows', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'searchbench-s3-mode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const html = await buildStandalone({
    results: JSON.stringify(ROWS),
    vite: {
      logLevel: 'error',
      resolve: {
        alias: [
          { find: /^@serenedb\/ui$/, replacement: stub('ui-stub.jsx') },
          { find: /^@serenedb\/ui\/styles\.css$/, replacement: stub('empty.css') },
        ],
      },
    },
  });
  const file = join(dir, 'index.html');
  writeFileSync(file, html);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`file://${file}`);
  await page.locator('.sb-app').waitFor();

  const pick = (act, v) => page.locator(`[data-act="${act}"][data-v="${v}"]`).click();
  const columns = () => page.locator('.thead .engcol').evaluateAll((els) => els.map((e) => e.dataset.sys));
  const rowKeys = () => page.locator('.rowlab').evaluateAll((els) => els.map((e) => e.dataset.key));
  const cells = (key) => page.locator(`.trow:has([data-key="${key}"]) .cell`).allInnerTexts();
  const cell = (sys, id) => page.locator(`[data-act="cell"][data-sys="${sys}"][data-id="${id}"]`);

  assert.deepEqual(await columns(), ['Alpha', 'Beta'], 'the default view is local storage');
  assert.deepEqual(await rowKeys(),
    ['load', 'settle', 'size', 'storage-cost', 'total-cost', 'start', 'geomean', 'q:Q01', 'q:Q02']);

  await pick('storage', 'all');
  assert.deepEqual(await columns(), ['Alpha', 'Alpha (s3 local)', 'Beta', 'Beta (s3 remote)']);
  assert.deepEqual((await rowKeys()).slice(0, 14), ['load', 'settle', 'size', 'bucket', 'load-writes', 'load-requests',
    'load-bytes', 'settle-requests', 'settle-bytes', 'storage-cost', 'load-cost', 'total-cost', 'start', 'geomean']);
  const writes = await cells('load-writes');
  assert.match(writes[1], /^3\.\d GB$/, 'what the load wrote to its own disk');
  assert.deepEqual([writes[0], writes[2], writes[3]], ['—', '—', '—'], 'no container counters');
  const total = await cells('total-cost');
  assert.equal(total[0], '$0.0800', 'a local engine pays for its disk');
  assert.match(total[1], /^\$0\.090\d$/, 'a month of storage, the load, one start and 1,000 cold queries');
  assert.deepEqual(total.slice(2), ['—', '—'], 'no size; a remote store whose requests were not counted');
  assert.deepEqual(await cells('size'), ['1.0 GB', '64.0 MB*', '—', '10.0 MB']);
  assert.deepEqual(await cells('bucket'), ['n/a', '2.0 GB · 10 obj', 'n/a', '3.0 GB · 30 obj']);
  assert.deepEqual(await cells('start'), ['—', '1.50', '—', '3.00'], 'seconds per restart, missing without start_time');
  assert.deepEqual(await cells('q:Q02'), ['1.00×', '2.00×', '—', '💀 1800×'], 'killed at its run\'s 180 s cap');
  assert.equal(await cell('Beta (s3 remote)', 'Q02').getAttribute('title'),
    'timed out — killed at the 180s cap — click for query');

  await pick('measure', 'requests');
  assert.deepEqual(await cells('q:Q01'), ['n/a', '1.00×', 'n/a', '—']);
  await pick('metric', 'cold');
  await pick('cells', 'sec');
  assert.deepEqual(await cells('q:Q01'), ['n/a', '170', 'n/a', '—'], 'the restart is not the cold try\'s');
  assert.deepEqual(await cells('q:Q02'), ['n/a', '11', 'n/a', '—']);
  assert.deepEqual(await cells('geomean'), ['n/a', '1.00×', 'n/a', '—']);
  assert.deepEqual(await cells('start'), ['n/a', '0.5', 'n/a', '—']);

  await pick('measure', 'cost');
  assert.deepEqual(await cells('q:Q01'), ['n/a', '$0.0680', 'n/a', '—']);
  assert.deepEqual(await cells('q:Q02'), ['n/a', '$0.00900', 'n/a', '—']);
  assert.deepEqual(await cells('start'), ['n/a', '$0.000200', 'n/a', '—']);
  assert.deepEqual(await cells('storage-cost'), ['$0.0800', '$0.0510', '—', '$0.0698']);
  assert.deepEqual(await cells('load-cost'), ['n/a', '$0.000550', 'n/a', '—']);
  const prices = page.locator('select[data-act="prices"]');
  assert.deepEqual(await prices.locator('option').evaluateAll((os) => os.map((o) => o.value)), ['aws', 'gcs']);
  await prices.selectOption('gcs');
  assert.deepEqual(await cells('storage-cost'), ['$0.170', '$0.0506', '—', '$0.0617']);

  await pick('measure', 'read');
  assert.deepEqual(await cells('q:Q01'), ['8.0 MB', '40.0 MB', '—', '—']);
  assert.deepEqual(await cells('start'), ['64.0 MB', '1.0 KB', '—', '—']);
  assert.match(await cell('Alpha (s3 local)', 'Q01').getAttribute('title'), /its own disk read 4\.0 KB/);

  await cell('Alpha (s3 local)', 'Q01').click();
  assert.match(await page.locator('body').innerText(), /40\.0 MB read \(5\.00× vs least\), its own disk read 4\.0 KB/);
  const tables = page.locator('.optables .ops');
  assert.equal(await tables.count(), 2, 'engines without windows are left out');
  const head = (t) => tables.nth(t).locator('thead th').allInnerTexts();
  const row = async (t, label) => {
    for (const cells of await tables.nth(t).locator('tbody tr').evaluateAll((trs) =>
      trs.map((tr) => [...tr.children].map((td) => td.innerText)))) {
      if (cells[0] === label) return cells;
    }
    return null;
  };
  assert.deepEqual(await head(0), ['Alpha · memory peak 512 MB', 'start', '▸ try 1 · cold', 'try 2', 'try 3', 'after']);
  assert.deepEqual(await row(0, 's'), ['s', '', '—', '0.050', '0.010', '0.020', '—']);
  assert.deepEqual(await row(0, 'local storage: no object-store requests'), ['local storage: no object-store requests']);
  assert.deepEqual(await row(0, 'disk read'), ['disk read', '', '64.0 MB', '8.0 MB', '0 B', '0 B', '0 B']);
  assert.equal(await row(0, 'GetObject'), null, 'a local engine has no operations');
  assert.deepEqual(await head(1), ['Alpha (s3 local) · memory peak 600 MB', 'start', '▸ try 1 · cold', 'try 2',
    'try 3', 'after']);
  assert.deepEqual(await row(1, 's'), ['s', '', '1.50', '0.080', '0.010', '0.010', '—']);
  assert.deepEqual(await row(1, 'GetObject'), ['GetObject', 'B', '0', '85', '2', '0', '—']);
  assert.deepEqual(await row(1, 'HeadObject'), ['HeadObject', 'B', '1', '85', '0', '0', '—']);
  assert.deepEqual(await row(1, 'requests'), ['requests', '', '1', '170', '2', '0', '0']);
  assert.deepEqual(await row(1, 'bytes out'), ['bytes out', '', '2.0 KB', '40.0 MB', '8.0 KB', '0 B', '0 B']);
  assert.deepEqual(await row(1, 'out per GET'), ['out per GET', '', '—', '482 KB', '4.0 KB', '—', '—']);
  assert.deepEqual(await row(1, 'errors'), ['errors', '', '0', '2 (404 ×2)', '0', '0', '0']);
  assert.deepEqual(await row(1, 'objects'), ['objects', '', '1', '85', '0', '0', '—']);
  assert.deepEqual(await row(1, 'store ms p50/p99/max'), ['store ms p50/p99/max', '', '—', '1.5/9.0/12.0', '—', '—', '—']);
  assert.deepEqual(await row(1, 'cpu ms'), ['cpu ms', '', '400', '9', '0', '0', '0']);

  assert.equal(await page.locator('[data-act="detail"][data-sys="Alpha"]').count(), 0, 'nothing extra without s3');
  await page.locator('[data-act="detail"][data-sys="Alpha (s3 local)"][data-part="load"]').first().click();
  assert.equal(await tables.count(), 1);
  assert.deepEqual(await head(0), ['Load', '▸ Alpha (s3 local)']);
  assert.deepEqual(await row(0, 'query run requests'), ['query run requests', '', '184 +3 unlogged: getobject 2, headobject 1']);
  assert.deepEqual(await row(0, 's'), ['s', '', '12.0']);
  assert.deepEqual(await row(0, 'PutObject'), ['PutObject', 'A', '60']);
  assert.deepEqual(await row(0, 'NewMultipartUpload'), ['NewMultipartUpload', 'A', '5']);
  assert.deepEqual(await row(0, 'HeadObject'), ['HeadObject', 'B', '1']);
  assert.deepEqual(await row(0, 'in per write'), ['in per write', '', '20.5 MB']);

  await page.locator('[data-act="detail"][data-sys="Alpha (s3 local)"][data-part="start"]').click();
  assert.deepEqual(await head(0), ['Engine start', '▸ Alpha (s3 local)\nΣ 2 restarts', '▸ Alpha (s3 local)\nper restart']);
  assert.deepEqual(await row(0, 'HeadObject'), ['HeadObject', 'B', '1', '0.5']);
  assert.deepEqual(await row(0, 'bytes out'), ['bytes out', '', '2.0 KB', '1.0 KB']);
  assert.deepEqual(await row(0, 's'), ['s', '', '1.50', '1.50']);
  assert.deepEqual(await row(0, 'query run requests'), ['query run requests', '', '184 +3 unlogged: getobject 2, headobject 1', '']);
  await page.locator('[data-act="qp-close"]').click();
  assert.equal(await tables.count(), 0);

  await page.reload();
  await page.locator('.sb-app').waitFor();
  for (const [act, v] of [['storage', 'all'], ['measure', 'read'], ['metric', 'cold'], ['cells', 'sec']]) {
    assert.equal(await page.locator(`[data-act="${act}"][data-v="${v}"]`).getAttribute('class'), 'on', `${act} kept`);
  }
  assert.equal(await page.locator('select[data-act="prices"]').inputValue(), 'gcs', 'prices kept');
  await pick('storage', 's3-remote');
  assert.deepEqual(await columns(), ['Beta (s3 remote)']);
  await pick('metric', 'hot');
  await pick('measure', 'requests');
  assert.deepEqual(await cells('q:Q02'), ['💀'], 'a killed hot try is a timeout under every measure');
  assert.deepEqual(await cells('q:Q01'), ['—'], 'an answer whose requests were not counted');
  assert.match(await page.locator('.legend').innerText(), /click a cell for its query · click a row label/);

  await pick('storage', 's3-local');
  await pick('measure', 'requests');
  await pick('metric', 'hot');
  assert.match(await page.locator('.legend').innerText(), /click a cell for its query and its S3 requests by operation/);
  await page.getByText('select a query cell for its query and its S3 requests by operation', { exact: false }).waitFor();
  await page.locator('[data-act="max"]').click();
  assert.equal(await page.getByText('select a query cell', { exact: false }).count(), 0, 'max drops the empty panel');
  await cell('Alpha (s3 local)', 'Q01').click();
  await tables.first().waitFor();
  await page.locator('[data-act="qp-close"]').click();
  assert.equal(await tables.count(), 0);
  await page.locator('[data-act="max"]').click();
  await pick('tab', 'charts');
  await page.getByText('per-query requests', { exact: true }).waitFor();
  assert.equal(await page.locator('[title="Alpha (s3 local) · Q01: 2 requests"]').count(), 1);
  for (const run of ['cold', 'hot']) {
    assert.deepEqual(await page.locator(`[data-rank="${run}"] .barlab`).allInnerTexts(), ['Alpha (s3 local)']);
    assert.deepEqual(await page.locator(`[data-rank="${run}"] .bartxt`).allInnerTexts(), ['1.00× · 2/2']);
    assert.deepEqual(await page.locator(`[data-rank="${run}"] .barnote`).allInnerTexts(), ['1 · 2026-12-07']);
  }
  assert.deepEqual(await page.locator('[data-rank="combined"] .bartxt').allInnerTexts(), ['1.00×']);
  await page.getByText('request cost', { exact: true }).waitFor();
  await page.getByText('storage $/month', { exact: true }).waitFor();
  for (const list of ['load disk writes', 'engine start', 'total, first month']) {
    await page.getByText(list, { exact: true }).waitFor();
  }
  assert.ok((await page.getByText('0.5 · 1.00×', { exact: true }).count()) >= 1, 'requests per restart, the mean of 1 and 0');

  await pick('storage', 'all');
  const bar = page.locator('[title="Alpha (s3 local) · Q01: 2 requests"]');
  const opacity = (loc) => loc.evaluate((e) => getComputedStyle(e).opacity);
  await page.locator('[data-rank="combined"] [data-sys="Alpha"]').hover();
  assert.equal(await opacity(page.locator('[data-rank="combined"] [data-sys="Beta"]')), '0.35');
  assert.equal(await opacity(bar), '0.2', 'the other engines\' bars fade in the per-query chart');
  await page.mouse.move(0, 0);
  assert.equal(await opacity(bar), '1');
  await pick('storage', 's3-local');
  await page.locator('[data-act="qtask"][data-task="top_k"]').click();
  await page.getByText('Every requests value of the selected engines is 0.').waitFor();

  await pick('storage', 's3-remote');
  await page.locator('[data-act="dataset"][data-name="otel_logs_100k"]').click();
  assert.equal(await page.locator('[data-empty="storage"]').innerText(),
    'No S3 remote results for otel_logs_100k: pick another storage or dataset.');
  assert.equal(await page.locator('.legend').count(), 0, 'no table, legend or query panel around nothing');
  await pick('storage', 'local');
  await pick('tab', 'table');
  assert.deepEqual(await columns(), ['Alpha']);
  assert.deepEqual(errors, []);
  await context.close();
});
