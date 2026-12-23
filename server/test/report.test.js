import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, batch, uuid } from './helpers.js';
import { hashPassword } from '../src/auth.js';
import { runRetention } from '../src/diagnostics.js';
import { sanitiseDeep, REPORT_MAX_BYTES } from '../src/report.js';

const T = '2026-12-01T11:00:00Z';
const STACK = 'TypeError: x is undefined\n    at parse (src/main/book.js:10:5)\n    at open (src/main/main.js:20:3)';
const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

function report(over = {}, error = {}) {
  return {
    schema: 1, app: 'tabele', appVersion: '1.1.0', build: '20261130.1', os: 'macOS 15.1', arch: 'arm64', locale: 'bs',
    error: { t: T, process: 'main', name: 'TypeError', message: 'x is undefined', stack: STACK, source: 'file', ...error },
    ...over,
  };
}

test('a report without installId is stored with the fingerprint of the matching diagnostics error group', async () => {
  const s = await start();
  try {
    const r = await s.post('/api/report', report({ note: 'I opened the file.', extra: { skeleton: { parts: [{ path: 'xl/workbook.xml', size: 1200 }] } } }));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    await s.post('/api/diagnostics', batch({}, [{ kind: 'error', t: T, process: 'main', name: 'TypeError', message: 'x is undefined', stack: STACK }]));
    const g = s.db.prepare('SELECT fingerprint FROM error_groups').get();
    const row = s.db.prepare('SELECT * FROM error_reports').get();
    assert.equal(row.fingerprint, g.fingerprint);
    assert.equal(row.install_id, null);
    assert.equal(row.note, 'I opened the file.');
    assert.equal(row.source, 'file');
    assert.equal(row.at, '2026-12-01T12:00:00.000Z'); // server receive time
    assert.deepEqual(JSON.parse(row.extra), { skeleton: { parts: [{ path: 'xl/workbook.xml', size: 1200 }] } });
    // a report never changes the group's counters
    assert.equal(s.db.prepare('SELECT count FROM error_groups').get().count, 1);
  } finally { await s.close(); }
});

test('a report with installId keeps it; reports do not create error groups', async () => {
  const s = await start();
  try {
    const id = uuid();
    assert.equal((await s.post('/api/report', report({ installId: id }))).status, 200);
    assert.equal(s.db.prepare('SELECT install_id FROM error_reports').get().install_id, id);
    assert.equal(count(s.db, 'error_groups'), 0);
  } finally { await s.close(); }
});

test('crumbs: up to 150 accepted, 151 drop the crumbs (the report still counts)', async () => {
  const s = await start();
  try {
    const crumbs = (n) => Array.from({ length: n }, (_, i) => ({ a: 'key.enter', ms: i }));
    await s.post('/api/report', report({}, { crumbs: crumbs(150) }));
    await s.post('/api/report', report({}, { crumbs: crumbs(151) }));
    const rows = s.db.prepare('SELECT crumbs FROM error_reports ORDER BY id').all();
    assert.equal(JSON.parse(rows[0].crumbs).length, 150);
    assert.equal(rows[1].crumbs, null);
  } finally { await s.close(); }
});

test('invalid fields -> 400 with the field; body, content type', async () => {
  const s = await start({ env: { REPORTS_PER_IP: '100' } });
  try {
    const cases = [
      ['schema', report({ schema: 2 })], ['installId', report({ installId: 'nope' })], ['app', report({ app: 'word' })],
      ['appVersion', report({ appVersion: '1 0' })], ['build', report({ build: 'a b' })], ['os', report({ os: '' })],
      ['arch', report({ arch: 'ia32' })], ['locale', report({ locale: 'English' })], ['error', report({ error: 'x' })],
      ['error', report({}, { process: 'gpu' })], ['error', report({}, { message: 5 })], ['error', report({}, { stack: 1 })],
      ['note', report({ note: 7 })], ['body', [1, 2]],
    ];
    for (const [field, body] of cases) {
      const r = await s.post('/api/report', body);
      assert.equal(r.status, 400, field);
      assert.deepEqual(await r.json(), { ok: false, error: 'invalid', field });
    }
    assert.equal((await s.post('/api/report', '{x')).status, 400);
    assert.equal((await s.post('/api/report', JSON.stringify(report()), { 'content-type': 'text/plain' })).status, 400);
    assert.equal((await s.req('/api/report')).status, 405);
    assert.equal(count(s.db, 'error_reports'), 0);
  } finally { await s.close(); }
});

test('over 128 KiB -> 413', async () => {
  const s = await start();
  try {
    const big = report({ extra: { pad: 'x'.repeat(REPORT_MAX_BYTES) } });
    const r = await s.post('/api/report', big);
    assert.equal(r.status, 413);
    assert.equal(count(s.db, 'error_reports'), 0);
  } finally { await s.close(); }
});

test('rate limit: REPORTS_PER_IP per hour (default 10)', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 10; i++) assert.equal((await s.post('/api/report', report())).status, 200);
    const r = await s.post('/api/report', report());
    assert.equal(r.status, 429);
    assert.deepEqual(await r.json(), { ok: false, error: 'rate_limited' });
    s.clock.t += 60 * 60_000;
    assert.equal((await s.post('/api/report', report())).status, 200);
  } finally { await s.close(); }
});

test('extra: deep sanitiser cuts depth, drops bad keys and values, cuts and scrubs strings; too big -> dropped', async () => {
  let deep = { v: 1 };
  for (let i = 0; i < 15; i++) deep = { d: deep };
  const out = sanitiseDeep({
    deep, 'bad key': 1, ok: 'see ivan@example.com in /Users/ivan/Documents', long: 'y'.repeat(500),
    arr: [1, [2, [3]], { a: 'b' }, () => 1], fn: () => 1, nan: NaN, big: Array.from({ length: 400 }, (_, i) => i),
  });
  assert.ok(!('bad key' in out) && !('fn' in out) && !('nan' in out));
  assert.equal(out.ok, 'see <email> in /Users/<user>/Documents');
  assert.equal([...out.long].length, 300);
  assert.deepEqual(out.arr, [1, [2, [3]], { a: 'b' }]);
  assert.equal(out.big.length, 300);
  let depth = 0;
  for (let x = out.deep; x && typeof x === 'object'; x = x.d) depth++;
  assert.ok(depth <= 9, 'depth ' + depth);
  assert.equal(sanitiseDeep({ a: 'z'.repeat(300), b: Array.from({ length: 300 }, () => 'q'.repeat(300)) }, 1000), null);
  assert.equal(sanitiseDeep('x'), null);
  const s = await start();
  try {
    await s.post('/api/report', report({ extra: 'not an object' }));
    assert.equal(s.db.prepare('SELECT extra FROM error_reports').get().extra, null);
  } finally { await s.close(); }
});

test('note: cleaned, scrubbed, cut to 1000; empty -> NULL', async () => {
  const s = await start({ env: { REPORTS_PER_IP: '100' } });
  try {
    await s.post('/api/report', report({ note: '  Saved to /Users/ivan/Plata.xlsx\r\nmail ivan@example.com‮ ' }));
    await s.post('/api/report', report({ note: 'n'.repeat(1500) }));
    await s.post('/api/report', report({ note: '   ' }));
    const rows = s.db.prepare('SELECT note FROM error_reports ORDER BY id').all();
    assert.equal(rows[0].note, 'Saved to /Users/<user>/Plata.xlsx\nmail <email>');
    assert.equal(rows[1].note.length, 1000);
    assert.equal(rows[2].note, null);
  } finally { await s.close(); }
});

test('only the latest 10 reports are kept per fingerprint', async () => {
  const s = await start({ env: { REPORTS_PER_IP: '100' } });
  try {
    for (let i = 0; i < 12; i++) { await s.post('/api/report', report({ note: 'n' + i })); s.clock.t += 1000; }
    await s.post('/api/report', report({}, { name: 'RangeError' }));
    assert.equal(count(s.db, 'error_reports'), 11);
    const notes = s.db.prepare("SELECT note FROM error_reports WHERE name = 'TypeError' ORDER BY at").all().map((r) => r.note);
    assert.deepEqual(notes, Array.from({ length: 10 }, (_, i) => 'n' + (i + 2)));
  } finally { await s.close(); }
});

test('retention removes old reports', async () => {
  const s = await start({ now: new Date('2026-08-01T12:00:00Z') });
  try {
    await s.post('/api/report', report({}, { t: '2026-08-01T11:00:00Z' }));
    s.clock.t = Date.parse('2026-12-01T12:00:00Z');
    await s.post('/api/report', report());
    const r = runRetention(s.db, new Date(s.clock.t), 90);
    assert.equal(r.deleted.error_reports, 1);
    assert.equal(count(s.db, 'error_reports'), 1);
  } finally { await s.close(); }
});

test('DELETE /api/diagnostics/<id> removes that install\'s reports and keeps reports without an ID', async () => {
  const s = await start();
  try {
    const id = uuid();
    await s.post('/api/report', report({ installId: id }));
    await s.post('/api/report', report({ installId: uuid() }));
    await s.post('/api/report', report());
    assert.equal((await s.req('/api/diagnostics/' + id, { method: 'DELETE' })).status, 200);
    assert.equal(count(s.db, 'error_reports'), 2);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM error_reports WHERE install_id = ?').get(id).n, 0);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM error_reports WHERE install_id IS NULL').get().n, 1);
  } finally { await s.close(); }
});

// ---------- admin ----------

const PASSWORD = 'correct horse battery';
let HASH;
before(async () => { HASH = await hashPassword(PASSWORD); });
async function session(s) {
  const r = await s.req('/admin/login');
  const token = (await r.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const csrf = r.headers.getSetCookie().find((c) => c.startsWith('__Host-dk_csrf=')).split(';')[0];
  const ok = await s.req('/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf, origin: s.base },
    body: new URLSearchParams({ csrf: token, password: PASSWORD }).toString(),
  });
  return ok.headers.getSetCookie().find((c) => c.startsWith('__Host-dk_session=')).split(';')[0];
}

test('admin: error page shows sent reports (note escaped), report-only fingerprints render, dashboard lists reports', async () => {
  const s = await start({ env: { ADMIN_PASSWORD_HASH: HASH, SESSION_SECRET: 'test-secret' } });
  try {
    await s.post('/api/diagnostics', batch({}, [{ kind: 'error', t: T, process: 'main', name: 'TypeError', message: 'x is undefined', stack: STACK }]));
    await s.post('/api/report', report({ note: 'clicked <script>alert(1)</script>', extra: { gpu: { gpuCompositing: 'enabled' } } }));
    await s.post('/api/report', report({}, { name: 'RangeError', message: 'only reported' }));
    const cookie = await session(s);
    const fp = s.db.prepare('SELECT fingerprint FROM error_groups').get().fingerprint;
    const page = await (await s.req('/admin/errors/' + fp, { headers: { cookie } })).text();
    assert.match(page, /Sent reports/);
    assert.match(page, /User's note \(their own words\)|User&#39;s note \(their own words\)/);
    assert.match(page, /clicked &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.ok(!page.includes('<script>alert(1)'));
    assert.match(page, /gpuCompositing/);
    assert.match(page, /no ID/);
    const only = s.db.prepare("SELECT fingerprint FROM error_reports WHERE name = 'RangeError'").get().fingerprint;
    const r2 = await s.req('/admin/errors/' + only, { headers: { cookie } });
    assert.equal(r2.status, 200);
    const p2 = await r2.text();
    assert.match(p2, /No diagnostics group \(sent with diagnostics off\)/);
    assert.match(p2, /only reported/);
    assert.equal((await s.req('/admin/errors/' + '0'.repeat(32), { headers: { cookie } })).status, 404);
    const dash = await (await s.req('/admin', { headers: { cookie } })).text();
    assert.match(dash, /<h2>Sent reports<\/h2>/);
    assert.ok(dash.includes(`/admin/errors/${only}`));
    assert.match(dash, /· 1 report/);
  } finally { await s.close(); }
});

test('privacy page explains sent reports in en and bs', async () => {
  const s = await start();
  try {
    const en = await (await s.req('/privacy')).text();
    assert.match(en, /When something goes wrong/);
    assert.match(en, /Nothing is sent unless you press Send report/);
    assert.match(en, /no file is ever uploaded/);
    assert.match(en, /at most the latest 10 per error/);
    const bs = await (await s.req('/privacy?lang=bs')).text();
    assert.match(bs, /Kada nešto pođe po zlu/);
    assert.match(bs, /nijedna datoteka se nikada ne šalje/);
    assert.match(bs, /Posljednja izmjena: 23\. 12\. 2026\./);
    assert.match(en, /Last updated: 23 December 2026\./);
  } finally { await s.close(); }
});
