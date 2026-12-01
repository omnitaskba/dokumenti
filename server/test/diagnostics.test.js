import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, batch, uuid } from './helpers.js';
import { scrub, topFrames, fingerprint, runRetention } from '../src/diagnostics.js';

const T = '2026-12-01T11:00:00Z';
const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

test('valid batch is stored; response counts accepted/dropped', async () => {
  const s = await start();
  try {
    const r = await s.post('/api/diagnostics', batch({}, [
      { kind: 'start', t: T },
      { kind: 'usage', t: T, counts: { 'sheet.insert-row': 3, 'file.save': 1 } },
      { kind: 'file', t: T, action: 'open', format: 'XLSX', ok: true, sizeBucket: '<1MB' },
      { kind: 'file', t: T, action: 'save', format: 'csv', ok: false, errorClass: 'EACCES', sizeBucket: '1-10MB' },
      { kind: 'error', t: T, process: 'renderer', name: 'TypeError', message: 'x is undefined', stack: 'TypeError: x\n    at f (app.js:1:2)' },
      { kind: 'teleport', t: T },
      { kind: 'start' }, // no t
    ]));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, accepted: 5, dropped: 2 });
    const a = s.db.prepare('SELECT * FROM active').get();
    assert.deepEqual({ ...a }, { day: '2026-12-01', install_id: '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b', app: 'tabele', app_version: '1.1.0', os: 'macOS 15.1', arch: 'arm64' });
    assert.equal(count(s.db, 'usage'), 2);
    const f = s.db.prepare("SELECT * FROM file_ops WHERE action = 'open'").get();
    assert.equal(f.format, 'xlsx');
    assert.equal(f.ok, 1);
    assert.equal(count(s.db, 'error_groups'), 1);
  } finally { await s.close(); }
});

test('envelope validation errors', async () => {
  const s = await start({ env: { DIAGNOSTICS_PER_IP: '100' } });
  try {
    const cases = [
      ['schema', { schema: 2 }], ['installId', { installId: 'not-a-uuid' }],
      ['installId', { installId: '3f2b8c1e-5a4d-1e6f-9b7a-1c2d3e4f5a6b' }], // v1, not v4
      ['app', { app: 'excel' }], ['appVersion', { appVersion: '1.0 beta' }], ['build', { build: 'a b' }],
      ['os', { os: '' }], ['arch', { arch: 'ia32' }], ['locale', { locale: 'English' }],
      ['events', { events: 'x' }],
      ['events', { events: Array.from({ length: 51 }, () => ({ kind: 'start', t: T })) }],
    ];
    for (const [field, patch] of cases) {
      const r = await s.post('/api/diagnostics', batch(patch));
      assert.equal(r.status, 400, field);
      assert.deepEqual(await r.json(), { ok: false, error: 'invalid', field });
    }
    assert.equal((await s.post('/api/diagnostics', '{x')).status, 400);
    assert.equal((await s.post('/api/diagnostics', JSON.stringify(batch()), { 'content-type': 'text/plain' })).status, 400);
    assert.equal(count(s.db, 'active'), 0);
  } finally { await s.close(); }
});

test('oversize batches are refused before parsing', async () => {
  const s = await start();
  try {
    const stack = 'x'.repeat(4000);
    const events = Array.from({ length: 20 }, () => ({ kind: 'error', t: T, process: 'main', name: 'E', message: 'm', stack }));
    const r = await s.post('/api/diagnostics', batch({}, events));
    assert.equal(r.status, 413);
    assert.deepEqual(await r.json(), { ok: false, error: 'too_large' });
    assert.equal(count(s.db, 'error_groups'), 0);
  } finally { await s.close(); }
});

test('server scrubs home paths and e-mail addresses', () => {
  assert.equal(scrub('at /Users/armin/Documents/x.js'), 'at /Users/<user>/Documents/x.js');
  assert.equal(scrub('/home/jane.doe/a'), '/home/<user>/a');
  assert.equal(scrub('C:\\Users\\Emina\\AppData\\x'), 'C:\\Users\\<user>\\AppData\\x');
  assert.equal(scrub('file:///C:/Users/Emina/x'), 'file:///C:/Users/<user>/x');
  assert.equal(scrub('C:\\\\Users\\\\Emina\\\\x'), 'C:\\\\Users\\\\<user>\\\\x');
  assert.equal(scrub('mail emina.h+x@example.co.ba now'), 'mail <email> now');
});

test('stored error text is scrubbed and truncated', async () => {
  const s = await start();
  try {
    await s.post('/api/diagnostics', batch({}, [{
      kind: 'error', t: T, process: 'main', name: 'Error',
      message: 'ENOENT /Users/armin/secret.xlsx for armin@omnitask.ba ' + 'm'.repeat(600),
      stack: 'Error: x\n    at open (C:\\Users\\Armin\\app\\main.js:10:3)\n' + 'y'.repeat(5000),
    }]));
    const g = s.db.prepare('SELECT * FROM error_groups').get();
    assert.ok(!g.sample_message.includes('armin'), g.sample_message);
    assert.ok(g.sample_message.includes('<email>'));
    assert.ok(!/Armin/.test(g.sample_stack));
    assert.equal([...g.sample_message].length, 500);
    assert.equal([...g.sample_stack].length, 4000);
  } finally { await s.close(); }
});

test('errors are grouped by app + name + normalised top frames', async () => {
  const s = await start({ env: { DIAGNOSTICS_PER_IP: '100' } });
  try {
    const stackA = (line, hash) => `TypeError: Cannot read properties of undefined (reading '${hash}')
    at Grid.render (file:///Applications/Tabele.app/Contents/Resources/app.asar/dist/grid-${hash}.js:${line}:17)
    at Sheet.update (/Applications/Tabele.app/Contents/Resources/app.asar/dist/sheet.js:${line + 5}:3)
    at main (app.js:1:1)
    at other (z.js:9:9)`;
    const a = uuid(), b = uuid();
    await s.post('/api/diagnostics', batch({ installId: a, appVersion: '1.0.0' }, [
      { kind: 'error', t: T, process: 'renderer', name: 'TypeError', message: "reading 'a1b2c3d4e5'", stack: stackA(10, 'a1b2c3d4e5') },
    ]));
    await s.post('/api/diagnostics', batch({ installId: b, appVersion: '1.1.0' }, [
      { kind: 'error', t: '2026-12-01T11:30:00Z', process: 'renderer', name: 'TypeError', message: "reading 'ffff0000aa'", stack: stackA(99, 'ffff0000aa') },
      { kind: 'error', t: T, process: 'renderer', name: 'RangeError', message: 'x', stack: stackA(10, 'a1b2c3d4e5') },
    ]));
    await s.post('/api/diagnostics', batch({ installId: b, app: 'tekst' }, [
      { kind: 'error', t: T, process: 'renderer', name: 'TypeError', message: 'x', stack: stackA(10, 'a1b2c3d4e5') },
    ]));
    const groups = s.db.prepare('SELECT * FROM error_groups ORDER BY count DESC').all();
    assert.equal(groups.length, 3);
    const g = groups[0];
    assert.equal(g.count, 2);
    assert.equal(g.name, 'TypeError');
    assert.equal(g.first_seen, '2026-12-01T11:00:00.000Z');
    assert.equal(g.last_seen, '2026-12-01T11:30:00.000Z');
    assert.equal(g.frames, 'Grid.render (grid.js)\nSheet.update (sheet.js)\nmain (app.js)');
    assert.equal(g.sample_install_id, a); // first sample kept
    const versions = s.db.prepare('SELECT app_version, count FROM error_versions WHERE fingerprint = ? ORDER BY app_version').all(g.fingerprint);
    assert.deepEqual(versions.map((v) => [v.app_version, v.count]), [['1.0.0', 1], ['1.1.0', 1]]);
    assert.equal(s.db.prepare('SELECT count FROM error_daily WHERE fingerprint = ?').get(g.fingerprint).count, 2);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM error_installs WHERE fingerprint = ?').get(g.fingerprint).n, 2);
  } finally { await s.close(); }
});

test('errors without frames group by message shape', () => {
  assert.deepEqual(topFrames('no frames here'), []);
  assert.equal(fingerprint('tabele', 'E', [], 'row 12 of "a"'), fingerprint('tabele', 'E', [], 'row 99 of "b"'));
  assert.notEqual(fingerprint('tabele', 'E', [], 'row 12'), fingerprint('tabele', 'E', [], 'col 12'));
});

test('usage counters aggregate per day/install/command; bad keys dropped; max 200 keys', async () => {
  const s = await start({ env: { DIAGNOSTICS_PER_IP: '100' } });
  try {
    await s.post('/api/diagnostics', batch({}, [{ kind: 'usage', t: T, counts: { 'cell.bold': 2, 'BAD KEY': 5, 'x.neg': -1, 'x.float': 1.5 } }]));
    await s.post('/api/diagnostics', batch({}, [{ kind: 'usage', t: T, counts: { 'cell.bold': 3 } }]));
    const rows = s.db.prepare('SELECT command, count FROM usage').all();
    assert.deepEqual(rows.map((r) => [r.command, r.count]), [['cell.bold', 5]]);
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`cmd.${i}`, 1]));
    await s.post('/api/diagnostics', batch({}, [{ kind: 'usage', t: T, counts: many }]));
    assert.equal(count(s.db, 'usage'), 201);
    const empty = await s.post('/api/diagnostics', batch({}, [{ kind: 'usage', t: T, counts: { 'BAD!': 1 } }]));
    assert.deepEqual(await empty.json(), { ok: true, accepted: 0, dropped: 1 });
  } finally { await s.close(); }
});

test('implausible client timestamps fall back to server time', async () => {
  const s = await start();
  try {
    await s.post('/api/diagnostics', batch({}, [{ kind: 'start', t: '1999-01-01T00:00:00Z' }]));
    assert.equal(s.db.prepare('SELECT day FROM active').get().day, '2026-12-01');
  } finally { await s.close(); }
});

test('rate limit: 30 batches per hour per IP', async () => {
  const s = await start();
  try {
    const h = { 'cf-connecting-ip': '198.51.100.7' };
    for (let i = 0; i < 30; i++) assert.equal((await s.post('/api/diagnostics', batch(), h)).status, 200);
    const r = await s.post('/api/diagnostics', batch(), h);
    assert.equal(r.status, 429);
    assert.deepEqual(await r.json(), { ok: false, error: 'rate_limited' });
    s.clock.t += 3600_000;
    assert.equal((await s.post('/api/diagnostics', batch(), h)).status, 200);
  } finally { await s.close(); }
});

test('nothing stores an IP address or a User-Agent', async () => {
  const s = await start();
  try {
    await s.post('/api/diagnostics', batch({}, [
      { kind: 'start', t: T }, { kind: 'error', t: T, process: 'main', name: 'E', message: 'm', stack: '' },
      { kind: 'usage', t: T, counts: { a: 1 } }, { kind: 'file', t: T, action: 'save', format: 'docx', ok: true },
    ]), { 'cf-connecting-ip': '192.0.2.55', 'user-agent': 'Tabele/1.1.0 UniqueAgent' });
    const tables = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    for (const t of tables) {
      const dump = JSON.stringify(s.db.prepare(`SELECT * FROM ${t}`).all());
      assert.ok(!dump.includes('192.0.2.55') && !dump.includes('UniqueAgent'), t);
      const cols = s.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      assert.ok(!cols.some((c) => /ip|agent/i.test(c)), `${t}: ${cols}`);
    }
    assert.ok(!s.logs.join('\n').includes('192.0.2.55'));
  } finally { await s.close(); }
});

test('DELETE /api/diagnostics/<installId> removes everything for that install', async () => {
  const s = await start({ env: { DIAGNOSTICS_PER_IP: '100' } });
  try {
    const mine = uuid(), other = uuid();
    const events = [
      { kind: 'start', t: T }, { kind: 'usage', t: T, counts: { a: 1 } },
      { kind: 'file', t: T, action: 'open', format: 'xlsx', ok: false, errorClass: 'Corrupt' },
      { kind: 'error', t: T, process: 'main', name: 'E', message: 'mine', stack: '' },
    ];
    await s.post('/api/diagnostics', batch({ installId: mine }, events));
    await s.post('/api/diagnostics', batch({ installId: other }, events));
    const r = await s.req(`/api/diagnostics/${mine}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    for (const t of ['active', 'usage', 'file_ops', 'error_installs']) {
      assert.equal(s.db.prepare(`SELECT count(*) AS n FROM ${t} WHERE install_id = ?`).get(mine).n, 0, t);
      assert.equal(s.db.prepare(`SELECT count(*) AS n FROM ${t} WHERE install_id = ?`).get(other).n, 1, t);
    }
    const g = s.db.prepare('SELECT * FROM error_groups').get();
    assert.equal(g.sample_message, null); // sample came from `mine`
    assert.equal(g.sample_install_id, null);
    // the next occurrence becomes the new sample
    await s.post('/api/diagnostics', batch({ installId: other }, [{ kind: 'error', t: T, process: 'main', name: 'E', message: 'mine', stack: '' }]));
    assert.equal(count(s.db, 'error_groups'), 1);
    assert.equal(s.db.prepare('SELECT sample_install_id FROM error_groups').get().sample_install_id, other);
    // unknown id: same answer; bad id: 400; wrong method: 405
    assert.equal((await s.req(`/api/diagnostics/${uuid()}`, { method: 'DELETE' })).status, 200);
    assert.equal((await s.req('/api/diagnostics/nope', { method: 'DELETE' })).status, 400);
    assert.equal((await s.req(`/api/diagnostics/${mine}`)).status, 405);
    // install id is not logged
    assert.ok(!s.logs.join('\n').includes(mine));
  } finally { await s.close(); }
});

test('retention rolls old raw rows into anonymous aggregates and deletes them', async () => {
  const s = await start({ env: { DIAGNOSTICS_PER_IP: '100' } });
  try {
    const old = '2026-08-01T10:00:00Z'; // >90 days before "now" below
    s.clock.t = Date.parse('2026-08-01T12:00:00Z');
    const events = (t) => [
      { kind: 'start', t }, { kind: 'usage', t, counts: { 'cell.bold': 4 } },
      { kind: 'file', t, action: 'save', format: 'xlsx', ok: true, sizeBucket: '<1MB' },
      { kind: 'error', t, process: 'main', name: 'E', message: 'm', stack: '' },
    ];
    await s.post('/api/diagnostics', batch({ installId: uuid() }, events(old)));
    await s.post('/api/diagnostics', batch({ installId: uuid() }, events(old)));
    s.clock.t = Date.parse('2026-12-01T12:00:00Z');
    await s.post('/api/diagnostics', batch({ installId: uuid() }, events(T)));

    const r = runRetention(s.db, new Date(s.clock.t), 90);
    assert.equal(r.cutoff, '2026-09-02');
    assert.deepEqual(r.deleted, { active: 2, usage: 2, file_ops: 2, error_installs: 2, samples: 1 });
    assert.equal(count(s.db, 'active'), 1);
    assert.equal(count(s.db, 'usage'), 1);
    const agg = s.db.prepare('SELECT * FROM active_agg').get();
    assert.equal(agg.day, '2026-08-01');
    assert.equal(agg.installs, 2);
    const u = s.db.prepare('SELECT * FROM usage_agg').get();
    assert.equal(u.count, 8);
    assert.equal(u.installs, 2);
    assert.equal(s.db.prepare('SELECT count FROM file_ops_agg').get().count, 2);
    for (const t of ['active_agg', 'usage_agg', 'file_ops_agg']) {
      const cols = s.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      assert.ok(!cols.includes('install_id'), t);
    }
    // error group counters stay; the August sample is cleared, the next occurrence refills it
    const g = s.db.prepare('SELECT * FROM error_groups').get();
    assert.equal(g.count, 3);
    assert.equal(g.sample_message, null);
    await s.post('/api/diagnostics', batch({ installId: uuid() }, [{ kind: 'error', t: T, process: 'main', name: 'E', message: 'm', stack: '' }]));
    assert.equal(s.db.prepare('SELECT sample_at FROM error_groups').get().sample_at, '2026-12-01T11:00:00.000Z');
    // run again much later: everything raw is gone
    const later = runRetention(s.db, new Date('2027-06-01T00:00:00Z'), 90);
    assert.equal(later.deleted.samples, 1);
    assert.equal(count(s.db, 'active'), 0);
    assert.equal(s.db.prepare('SELECT sum(installs) AS n FROM active_agg').get().n, 3);
  } finally { await s.close(); }
});
