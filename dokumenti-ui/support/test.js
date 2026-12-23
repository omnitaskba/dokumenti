'use strict';
// Self-test of the shared support module (plain Node, no Electron): `node support/test.js`.
// Feedback validation and fallback URL, link allow-list, scrubbing, the diagnostics queue and batches (checked against
// the stub's copy of the server rules), opt-out inertness, delete flow, strings parity, and one integration run of
// both endpoints against the local stub server (127.0.0.1), and the placement of the two windows (fake Electron). Apps
// run it from their own tests too.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const server = require('./support-server');
const fb = require('./feedback-core');
const diag = require('./diagnostics-core');
const stubServer = require('./stub-server');
const STRINGS = require('./support-strings.json');

let passed = 0, failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push('ok   ' + name); } catch (e) { failed++; results.push('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dk-support-test-'));
let dirN = 0;
function makeClient(extra = {}) {
  const dir = path.join(tmpRoot, 'p' + (++dirN));
  let st = extra.state || {};
  const writes = [];
  let clock = extra.now || Date.parse('2026-12-01T10:00:00Z');
  const client = diag.createClient({
    app: 'tekst', dir,
    getState: () => st, setState: s => { st = s; writes.push(s); },
    info: () => ({ appVersion: '1.0.1', build: '202612011000', os: 'macOS 15.1', arch: 'arm64', locale: 'bs' }),
    allowNetwork: extra.allowNetwork !== undefined ? extra.allowNetwork : true,
    env: extra.env || { DOKUMENTI_SERVER: 'http://127.0.0.1:9' },
    fetchImpl: extra.fetchImpl,
    now: () => clock,
    scrub: { home: '/Users/jane', user: 'jane', appPaths: ['/Applications/Tekst.app/Contents/Resources/app.asar'] },
  });
  return { client, dir, state: () => st, writes, tick: ms => { clock += ms; } };
}
const fakeFetch = (answers, calls = []) => async (url, init) => {
  calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
  const a = answers.length > 1 ? answers.shift() : answers[0];
  if (a === 'network') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  return { status: a.status, json: async () => a.body || { ok: a.status === 200 } };
};

(async () => {
  // ------------------------------------------------------------------ strings
  await test('strings: en and bs have identical key sets, non-empty values, same placeholders', () => {
    assert.deepStrictEqual(Object.keys(STRINGS.bs).sort(), Object.keys(STRINGS.en).sort());
    const ph = s => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const k of Object.keys(STRINGS.en)) {
      assert.ok(STRINGS.en[k] && STRINGS.bs[k], 'empty ' + k);
      assert.strictEqual(ph(STRINGS.bs[k]), ph(STRINGS.en[k]), k);
    }
    assert.strictEqual(STRINGS.en['menu.report'], 'Report a problem or request a feature…');
    assert.match(STRINGS.bs['feedback.public'], /javna/);
    assert.match(STRINGS.en['feedback.public'], /public issue on GitHub/);
  });

  // Bosnian: {app} is Tabele (pl. f.), Slova (pl. n.) or Skripta (sg. f.), so no verb or adjective can agree with it.
  // Every sentence that makes the app its subject or object says "aplikacija {app}" (sg. f.) instead. Covers the
  // update strings too (they share the rule; update/test.js does not check it).
  const BS_APP_RULE = /(^|[^\p{L}])(?<![Aa]plikacij[aueiom]{1,2} )\{app\}(?! \{)(?=\s+\p{Ll}|[.,;:!?]|$)/u;
  await test('strings: no Bosnian sentence uses {app} on its own as subject or object ("aplikacija {app}")', () => {
    const UPDATE = require('../update/update-strings.json');
    // the rule itself: the old forms are caught, the new ones and "{app} {version}" pass
    for (const bad of ['{app} preuzima ažuriranje.', 'pa se {app} nije ponovo pokrenuo.', 'zatvorite {app}.', 'odgovor koji {app} ne razumije.', 'da {app} bude bolji?', 'Ako pristanete, {app} šalje']) {
      assert.ok(BS_APP_RULE.test(bad), 'not caught: ' + bad);
    }
    for (const ok of ['Aplikacija {app} preuzima ažuriranje.', 'zatvorite aplikaciju {app}.', '{app} {version} je najnovija verzija.', '{app} {current} → {latest}', 'O aplikaciji {app}']) {
      assert.ok(!BS_APP_RULE.test(ok), 'flagged: ' + ok);
    }
    const offenders = [];
    for (const [file, strings] of [['support-strings.json', STRINGS], ['update-strings.json', UPDATE]]) {
      for (const [k, v] of Object.entries(strings.bs)) if (BS_APP_RULE.test(v)) offenders.push(`${file} ${k}: ${v}`);
    }
    assert.deepStrictEqual(offenders, []);
    assert.strictEqual(STRINGS.bs['consent.title'], 'Želite li pomoći da aplikacija {app} bude bolja?');
    assert.strictEqual(UPDATE.bs['available.auto'], 'Aplikacija {app} preuzima ažuriranje, čuva vaše otvorene dokumente i ponovo se pokreće.');
  });

  // ------------------------------------------------------------------ feedback
  await test('feedback: validation counts code points after the server normalisation', () => {
    assert.ok(fb.validate({ type: 'problem', title: 'Abc', description: '0123456789' }).ok);
    assert.deepStrictEqual(fb.validate({ type: 'problem', title: '  a\n\t b', description: '0123456789' }).ok, true); // "a b" = 3
    assert.deepStrictEqual(fb.validate({ type: 'problem', title: ' a\u0000 ', description: '0123456789' }).errors.title, { code: 'short', min: 3 });
    assert.ok(fb.validate({ type: 'request', title: '😀😀😀', description: 'čćžšđ'.repeat(2) }).ok); // 3 and 10 code points
    assert.deepStrictEqual(fb.validate({ type: 'problem', title: 'x'.repeat(121), description: 'y'.repeat(10) }).errors.title, { code: 'long', max: 120 });
    assert.deepStrictEqual(fb.validate({ type: 'problem', title: 'Abc', description: '  short  ' }).errors.description, { code: 'short', min: 10 });
    assert.deepStrictEqual(fb.validate({ type: 'problem', title: 'Abc', description: 'y'.repeat(5001) }).errors.description, { code: 'long', max: 5000 });
    assert.ok(fb.validate({ type: 'bug', title: 'Abc', description: 'y'.repeat(10) }).errors.type);
  });

  await test('feedback: payload per API.md, honeypot always empty, accepted by the server rules', () => {
    const p = fb.buildPayload({ app: 'tekst', type: 'problem', title: ' Crash\u0007 when  saving ', description: '\r\nLine 1\r\nLine 2 long enough\n', appVersion: '1.0.1', os: 'macOS 15.1', locale: 'bs' });
    assert.deepStrictEqual(Object.keys(p).sort(), ['app', 'appVersion', 'description', 'locale', 'os', 'title', 'type', 'website']);
    assert.strictEqual(p.website, '');
    assert.strictEqual(p.title, 'Crash when saving');
    assert.strictEqual(p.description, 'Line 1\nLine 2 long enough');
    assert.strictEqual(stubServer.checkFeedback(p), null);
    assert.strictEqual(fb.buildPayload({ app: 'tabele', type: 'request', title: 'abc', description: 'x'.repeat(10), os: 'o'.repeat(200), locale: 'de' }).os.length, 80);
    assert.throws(() => fb.buildPayload({ app: 'word', type: 'problem', title: 'abc', description: 'x'.repeat(10) }));
    // every Dokumenti app is known, Skripta included
    for (const app of ['tabele', 'tekst', 'prezentacije', 'skripta']) assert.ok(fb.APPS.includes(app), app);
    assert.strictEqual(fb.buildPayload({ app: 'skripta', type: 'problem', title: 'abc', description: 'x'.repeat(10), appVersion: '1.0.0', os: 'macOS 15.1', locale: 'bs' }).app, 'skripta');
    assert.ok(fb.fallbackUrl({ ...fb.buildPayload({ app: 'skripta', type: 'request', title: 'abc', description: 'x'.repeat(10) }), appName: 'Skripta' }).includes('Skripta'));
  });

  await test('feedback: outcome of the server answers', () => {
    assert.deepStrictEqual(fb.outcome({ status: 200, json: { ok: true, number: 12, url: 'https://github.com/omnitaskba/dokumenti/issues/12' } }), { kind: 'ok', number: 12, url: 'https://github.com/omnitaskba/dokumenti/issues/12' });
    assert.strictEqual(fb.outcome({ status: 200, json: { ok: true, number: 1, url: 'https://evil.example/x' } }).url, null);
    assert.deepStrictEqual(fb.outcome({ status: 400, json: { ok: false, error: 'invalid', field: 'title' } }), { kind: 'invalid', field: 'title' });
    assert.strictEqual(fb.outcome({ status: 429, json: null }).kind, 'rate_limited');
    assert.strictEqual(fb.outcome({ status: 413, json: null }).kind, 'too_large');
    for (const s of [0, 500, 502, 503]) assert.strictEqual(fb.outcome({ status: s, json: null }).kind, 'unavailable');
  });

  await test('feedback: browser fallback URL (encoding, labels, footer, length cap)', () => {
    const p = { app: 'tekst', appName: 'Slova', type: 'problem', title: 'Save & close #1 fails?', description: 'Ćevapi čćžšđ\nline 2 with = and & and 😀', appVersion: '1.0.1', os: 'macOS 15.1', locale: 'bs' };
    const url = fb.fallbackUrl(p);
    assert.ok(url.startsWith('https://github.com/omnitaskba/dokumenti/issues/new?title='));
    const u = new URL(url);
    assert.strictEqual(u.searchParams.get('title'), '[Slova] Save & close #1 fails?');
    assert.strictEqual(u.searchParams.get('labels'), 'problem,tekst'); // the label is the app key, not the display name
    const body = u.searchParams.get('body');
    assert.ok(body.startsWith('Ćevapi čćžšđ\nline 2 with = and & and 😀'));
    assert.match(body, /App: Slova 1\.0\.1\nOS: macOS 15\.1\nLanguage: bs/);
    assert.ok(!/[#&= ]/.test(url.split('?')[1].replace(/(^|&)(title|body|labels)=/g, '')), 'query values encoded');
    const long = fb.fallbackUrl({ ...p, description: 'ž😀 '.repeat(1700) }); // ~5100 code points, much longer encoded
    assert.ok(long.length <= 6000 && long.length > 5000, 'length ' + long.length);
    const lb = new URL(long).searchParams.get('body'); // decodes: no broken surrogate pairs or escapes
    assert.match(lb, /\[…shortened\]/);
    assert.ok(!/\uFFFD/.test(lb));
    assert.match(lb, /Language: bs/);
  });

  await test('feedback: OS description', () => {
    assert.strictEqual(fb.osDescription('darwin', '15.1', '24.1.0'), 'macOS 15.1');
    assert.strictEqual(fb.osDescription('win32', '10.0.22631', '10.0.22631'), 'Windows 11 (build 22631)');
    assert.strictEqual(fb.osDescription('win32', '10.0.19045', '10.0.19045'), 'Windows 10 (build 19045)');
    assert.strictEqual(fb.osDescription('linux', '', '6.8.0'), 'Linux 6.8.0');
  });

  // ------------------------------------------------------------------ links
  await test('openExternal allow-list: https://github.com/ and the server privacy page only', () => {
    const env = { DOKUMENTI_SERVER: '' };
    const ok = ['https://github.com/omnitaskba/dokumenti/issues/12', 'https://github.com/omnitaskba/dokumenti/issues/new?title=a', 'https://dokumenti.omnitask.ba/privacy?lang=bs'];
    const bad = ['http://github.com/x', 'https://github.com.evil.com/x', 'https://evil.com/https://github.com/', 'https://user@github.com/x', 'https://github.com:444/x',
      'javascript:alert(1)', 'file:///etc/passwd', 'https://gist.github.com/x', 'https://dokumenti.omnitask.ba/admin', 'not a url', '', null];
    for (const u of ok) assert.ok(server.isAllowedExternal(u, env), u);
    for (const u of bad) assert.ok(!server.isAllowedExternal(u, env), String(u));
    assert.ok(server.isAllowedExternal('http://127.0.0.1:8123/privacy?lang=en', { DOKUMENTI_SERVER: 'http://127.0.0.1:8123' }));
    assert.strictEqual(server.privacyUrl('bs', env), 'https://dokumenti.omnitask.ba/privacy?lang=bs');
    assert.strictEqual(server.privacyUrl('de', env), 'https://dokumenti.omnitask.ba/privacy?lang=en');
    assert.strictEqual(server.serverBase({ DOKUMENTI_SERVER: 'http://127.0.0.1:8123/' }), 'http://127.0.0.1:8123');
    assert.strictEqual(server.serverBase({ DOKUMENTI_SERVER: 'garbage' }), 'https://dokumenti.omnitask.ba');
    assert.strictEqual(server.networkAllowed({ testMode: true, env: {} }), false);
    assert.strictEqual(server.networkAllowed({ testMode: true, env: { DOKUMENTI_SERVER: 'http://127.0.0.1:1' } }), true);
    assert.strictEqual(server.networkAllowed({ testMode: false, env: {} }), true);
  });

  // ------------------------------------------------------------------ scrubbing
  await test('scrub: macOS and Windows paths, e-mails, user names, document names; code frames kept', () => {
    const ctx = { home: '/Users/jane', user: 'jane', fullName: 'Jane Doe', appPaths: ['/Applications/Tekst.app/Contents/Resources/app.asar', 'C:\\Program Files\\Tabele\\resources\\app.asar'] };
    const s = m => diag.scrub(m, ctx);
    assert.strictEqual(s("ENOENT: no such file or directory, open '/Users/jane/Documents/Tajni plan.docx'"), "ENOENT: no such file or directory, open '<path>'");
    assert.strictEqual(s('EACCES: permission denied, open /Users/jane/Desktop/report.xlsx'), 'EACCES: permission denied, open <path>');
    assert.strictEqual(s('failed for /Volumes/Data/Klijenti/ugovor.pdf now'), 'failed for <path> now');
    assert.strictEqual(s('open "C:\\Users\\Jane\\My Documents\\Budget 2026.xlsx" failed'), 'open "<path>" failed');
    assert.strictEqual(s('open C:/Users/jane/Desktop/a.csv failed'), 'open <path> failed');
    assert.strictEqual(s('at D:\\Work\\x.docx'), 'at <path>');
    assert.strictEqual(s('mail jane.doe@example.com or x+y@firma.ba'), 'mail <email> or <email>');
    assert.strictEqual(s('Cannot parse Ponuda.docx (line 3)'), 'Cannot parse <file> (line 3)');
    assert.strictEqual(s('user jane cannot write; owner Jane Doe'), 'user <user> cannot write; owner <user>');
    assert.ok(!/jane/i.test(s('/home/jane/x and /Users/bob/y and C:\\Users\\bob\\z')));
    const stack = 'TypeError: Cannot read properties of undefined (reading \'cells\')\n' +
      '    at Grid.render (/Applications/Tekst.app/Contents/Resources/app.asar/src/renderer/build/app.js:120:17)\n' +
      '    at file:///Applications/Tekst.app/Contents/Resources/app.asar/src/main/main.js:44:3\n' +
      '    at C:\\Program Files\\Tabele\\resources\\app.asar\\src\\main\\menu.js:9:1\n' +
      '    at load (/Users/jane/dev/tekst/src/main/main.js:1:1)\n' +
      '    at node:internal/process/task_queues:95:5';
    const out = s(stack);
    assert.strictEqual(out.split('\n')[0], "TypeError: Cannot read properties of undefined (reading 'cells')");
    assert.match(out, /at Grid\.render \(src\/renderer\/build\/app\.js:120:17\)/);
    assert.match(out, /at src\/main\/main\.js:44:3/);
    assert.match(out, /at src\\main\\menu\.js:9:1/);
    assert.match(out, /at load \(~\/dev\/tekst\/src\/main\/main\.js:1:1\)/);
    assert.match(out, /node:internal\/process\/task_queues:95:5/);
    assert.ok(!/jane|Applications|Program Files/i.test(out));
  });

  await test('scrub: error events are capped (name 100, message 500, stack 4000)', () => {
    const e = diag.errorEvent('renderer', { name: 'N'.repeat(300), message: 'm'.repeat(2000), stack: 'x\n'.repeat(5000) }, {}, '2026-12-01T10:00:00.000Z');
    assert.strictEqual(e.name.length, 100);
    assert.strictEqual(e.message.length, 500);
    assert.strictEqual(e.stack.length, 4000);
    assert.strictEqual(e.process, 'renderer');
    assert.ok(stubServer.eventOk(e));
  });

  await test('helpers: size buckets, error classes, formats, settings entry', () => {
    assert.strictEqual(diag.sizeBucket(10), '<1MB');
    assert.strictEqual(diag.sizeBucket(5 * 1024 * 1024), '1-10MB');
    assert.strictEqual(diag.sizeBucket(11 * 1024 * 1024), '>10MB');
    assert.strictEqual(diag.sizeBucket(undefined), undefined);
    assert.strictEqual(diag.errorClassOf(Object.assign(new Error('open /Users/jane/a.docx'), { code: 'EACCES' })), 'EACCES');
    assert.strictEqual(diag.errorClassOf(new TypeError('x')), 'TypeError');
    assert.strictEqual(diag.errorClassOf('CorruptFile'), 'CorruptFile');
    assert.strictEqual(diag.errorClassOf('has spaces and /paths'), 'Error');
    assert.strictEqual(diag.formatOf('/Users/jane/Plan.DOCX'), 'docx');
    assert.strictEqual(diag.formatOf('rtf'), 'rtf');
    assert.strictEqual(diag.formatOf('.xlsx'), 'xlsx');
    assert.strictEqual(diag.formatOf('.XLSX'), 'xlsx');
    assert.strictEqual(diag.formatOf('xlsx'), 'xlsx');
    assert.strictEqual(diag.formatOf('C:\\Users\\jane\\Budget.xlsx'), 'xlsx');
    assert.strictEqual(diag.formatOf('.'), 'none');
    assert.strictEqual(diag.formatOf(''), 'none');
    assert.strictEqual(diag.formatOf('/x/noext'), 'none');
    assert.deepStrictEqual(diag.sanitizeState(undefined), { asked: false, enabled: false, installId: null });
    assert.deepStrictEqual(diag.sanitizeState({ asked: true, enabled: false, installId: '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b' }), { asked: true, enabled: false, installId: null });
    for (let i = 0; i < 20; i++) assert.match(diag.newInstallId(), diag.UUID_RE);
  });

  // ------------------------------------------------------------------ the client
  await test('diagnostics off: inert (no installId, no file, no queue, no network)', async () => {
    const calls = [];
    const { client, dir, state, writes } = makeClient({ fetchImpl: fakeFetch([{ status: 200 }], calls) });
    client.start();
    client.error('main', new Error('boom /Users/jane/a.docx'));
    client.track('file.save');
    client.file({ action: 'save', format: 'docx', ok: true, size: 10 });
    client.persistNow();
    assert.strictEqual(client.enabled(), false);
    assert.deepStrictEqual(client.batches(), []);
    assert.strictEqual(client.pending(), null);
    assert.deepStrictEqual(await client.flush(), { skipped: 'off' });
    assert.deepStrictEqual(await client.deleteData(), { ok: false, reason: 'off' });
    assert.strictEqual(client._queue(), null);
    assert.ok(!fs.existsSync(dir), 'nothing written');
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(writes.length, 0);
    assert.strictEqual(state().installId, undefined);
  });

  await test('diagnostics: init() repairs a hand-edited entry and removes a stale queue', () => {
    const c = makeClient({ state: { asked: true, enabled: true } });
    c.client.init();
    assert.match(c.state().installId, diag.UUID_RE);
    const d = makeClient({ state: { asked: true, enabled: false } });
    fs.mkdirSync(d.dir, { recursive: true });
    fs.writeFileSync(path.join(d.dir, diag.QUEUE_FILE), '{}');
    d.client.init();
    assert.ok(!fs.existsSync(path.join(d.dir, diag.QUEUE_FILE)));
  });

  await test('diagnostics: opt-in creates a UUID v4; batches conform to API.md; usage summed into one event', async () => {
    const { client, state } = makeClient();
    client.optIn();
    assert.match(state().installId, diag.UUID_RE);
    assert.deepStrictEqual({ asked: state().asked, enabled: state().enabled }, { asked: true, enabled: true });
    for (let i = 0; i < 3; i++) client.track('file.save');
    client.track('format.bold');
    client.track('Not Valid!');
    client.track('x'.repeat(61));
    client.file({ action: 'open', format: '/Users/jane/Ugovor.DOCX', ok: true, size: 2 * 1024 * 1024 });
    client.file({ action: 'save', format: 'docx', ok: false, error: Object.assign(new Error('EACCES: /Users/jane/a.docx'), { code: 'EACCES' }), size: 100 });
    client.error('renderer', { name: 'TypeError', message: 'x of /Users/jane/Plan.docx', stack: 'TypeError: x\n    at f (src/a.js:1:2)' });
    const b = client.batches();
    assert.strictEqual(b.length, 1);
    const env = b[0].body;
    assert.deepStrictEqual(Object.keys(env), ['schema', 'installId', 'app', 'appVersion', 'build', 'os', 'arch', 'locale', 'events']);
    assert.deepStrictEqual([env.schema, env.app, env.appVersion, env.os, env.arch, env.locale], [1, 'tekst', '1.0.1', 'macOS 15.1', 'arm64', 'bs']);
    const r = stubServer.checkDiagnostics(env);
    assert.deepStrictEqual(r, { accepted: 5, dropped: 0 });
    assert.deepStrictEqual(env.events.map(e => e.kind), ['usage', 'start', 'file', 'file', 'error']);
    assert.deepStrictEqual(env.events[0].counts, { 'file.save': 3, 'format.bold': 1 });
    assert.deepStrictEqual(env.events[2], { kind: 'file', t: '2026-12-01T10:00:00.000Z', action: 'open', format: 'docx', ok: true, sizeBucket: '1-10MB' });
    assert.deepStrictEqual(env.events[3], { kind: 'file', t: '2026-12-01T10:00:00.000Z', action: 'save', format: 'docx', ok: false, errorClass: 'EACCES', sizeBucket: '<1MB' });
    assert.strictEqual(env.events[4].message, 'x of <path>');
    for (const e of env.events) assert.ok(!('_q' in e));
    assert.ok(!/jane|Ugovor|Plan/.test(JSON.stringify(env)));
    const p = client.pending();
    assert.deepStrictEqual(p.batch, env);
  });

  await test('diagnostics: errors deduplicated and at most 20 per session; batches ≤ 50 events and ≤ 64 KB', () => {
    const { client } = makeClient();
    client.optIn();
    for (let i = 0; i < 3; i++) client.error('main', { name: 'E', message: 'same', stack: 'E: same\n    at a (src/x.js:1:1)' });
    for (let i = 0; i < 40; i++) client.error('main', { name: 'E', message: 'different ' + i, stack: ('E\n' + '    at f (src/very/long/path.js:1:1)\n'.repeat(200)) });
    assert.strictEqual(client._queue().events.filter(e => e.kind === 'error').length, 20);
    for (let i = 0; i < 120; i++) client.file({ action: 'open', format: 'docx', ok: true });
    const bs = client.batches();
    let total = 0;
    for (const b of bs) {
      assert.ok(b.body.events.length <= 50);
      assert.ok(Buffer.byteLength(JSON.stringify(b.body)) <= 64 * 1024, 'bytes');
      assert.ok(!stubServer.checkDiagnostics(b.body).field);
      total += b.body.events.length;
    }
    assert.strictEqual(total, 141); // start + 20 errors + 120 file
  });

  await test('diagnostics: queue bounded (200 events, 256 KB, 30 days), persisted and reloaded', () => {
    const { client, dir, tick } = makeClient();
    client.optIn();
    for (let i = 0; i < 250; i++) client.file({ action: 'save', format: 'docx', ok: true });
    assert.strictEqual(client._queue().events.length, 200);
    client.persistNow();
    const file = path.join(dir, diag.QUEUE_FILE);
    assert.ok(fs.statSync(file).size <= 256 * 1024);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(saved.events.length, 200);
    assert.ok(saved.events.every(e => !('_q' in e)));
    // bytes: 20 large errors (≈4.6 KB each) cannot exceed 256 KB with the rest; oldest dropped first
    const big = makeClient();
    big.client.optIn();
    for (let i = 0; i < 200; i++) big.client.file({ action: 'save', format: 'docx', ok: true });
    for (let i = 0; i < 20; i++) big.client.error('main', { name: 'E' + i, message: 'm'.repeat(500), stack: 's'.repeat(4000) });
    big.client.persistNow();
    assert.ok(fs.statSync(path.join(big.dir, diag.QUEUE_FILE)).size <= 256 * 1024);
    assert.strictEqual(big.client._queue().events.filter(e => e.kind === 'error').length, 20, 'newest kept');
    tick(31 * 24 * 3600 * 1000);
    assert.strictEqual(client.batches().length, 0, 'older than 30 days dropped');
  });

  await test('diagnostics: flush — 200 removes, 429/5xx/network keep with backoff, 413 splits, 400 drops', async () => {
    const calls = [];
    const answers = [{ status: 503 }];
    const c = makeClient({ fetchImpl: fakeFetch(answers, calls) });
    c.client.optIn();
    for (let i = 0; i < 60; i++) c.client.file({ action: 'open', format: 'docx', ok: true });
    let r = await c.client.flush();
    assert.strictEqual(r.sent, 0);
    assert.strictEqual(c.client._queue().events.length, 61);
    assert.deepStrictEqual(await c.client.flush(), { skipped: 'backoff' });
    assert.strictEqual(calls.length, 1);
    c.tick(10 * 60 * 1000 + 1);
    answers.splice(0, answers.length, 'network');
    await c.client.flush();
    assert.strictEqual(c.client._backoff().failures, 2);
    assert.ok(c.client._backoff().backoffUntil - Date.parse('2026-12-01T10:10:00.001Z') === 20 * 60 * 1000);
    c.tick(20 * 60 * 1000 + 1);
    answers.splice(0, answers.length, { status: 413 }, { status: 200 });
    r = await c.client.flush({ maxBatches: 3 });
    assert.strictEqual(calls[3].body.events.length, 25, 'split after 413'); // 50 -> 25
    assert.ok(r.sent >= 2);
    answers.splice(0, answers.length, { status: 400, body: { ok: false, error: 'invalid', field: 'os' } });
    await c.client.flush({ maxBatches: 10 });
    assert.strictEqual(c.client.batches().length, 0, 'queue empty');
    assert.strictEqual(c.client._backoff().failures, 0);
    assert.ok(calls.every(x => x.url === 'http://127.0.0.1:9/api/diagnostics' && x.method === 'POST'));
  });

  await test('diagnostics: opt-out stops everything and deletes the queue; delete flow regenerates the id', async () => {
    const calls = [];
    const answers = [{ status: 503 }];
    const c = makeClient({ fetchImpl: fakeFetch(answers, calls) });
    c.client.optIn();
    const id1 = c.state().installId;
    c.client.track('file.save');
    c.client.persistNow();
    const file = path.join(c.dir, diag.QUEUE_FILE);
    assert.ok(fs.existsSync(file));
    let r = await c.client.deleteData();
    assert.deepStrictEqual(r, { ok: false, reason: 'unavailable', status: 503 });
    assert.strictEqual(c.state().installId, id1, 'kept on failure');
    answers.splice(0, answers.length, { status: 200 });
    r = await c.client.deleteData();
    assert.deepStrictEqual(r, { ok: true });
    assert.strictEqual(calls[1].method, 'DELETE');
    assert.strictEqual(calls[1].url, 'http://127.0.0.1:9/api/diagnostics/' + id1);
    assert.match(c.state().installId, diag.UUID_RE);
    assert.notStrictEqual(c.state().installId, id1);
    assert.ok(!fs.existsSync(file), 'queue cleared');
    assert.strictEqual(c.client.batches().length, 0);
    c.client.track('file.save');
    c.client.persistNow();
    c.client.optOut();
    assert.deepStrictEqual(c.state(), { asked: true, enabled: false, installId: null });
    assert.ok(!fs.existsSync(file));
    c.client.track('file.save');
    c.client.persistNow();
    assert.ok(!fs.existsSync(file), 'nothing written after opt-out');
    // no network allowed (test mode without DOKUMENTI_SERVER): nothing sent
    const n = makeClient({ allowNetwork: false, fetchImpl: fakeFetch([{ status: 200 }], calls) });
    n.client.optIn();
    assert.deepStrictEqual(await n.client.flush(), { skipped: 'network' });
    assert.deepStrictEqual(await n.client.deleteData(), { ok: false, reason: 'network' });
  });

  // ------------------------------------------------------------------ integration: real fetch against the stub
  await test('integration: feedback and diagnostics against the local stub server', async () => {
    const stub = await stubServer.start();
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const base = server.serverBase(env);
      const payload = fb.buildPayload({ app: 'tekst', type: 'request', title: 'Dark mode', description: 'Please add a dark mode, čćž.', appVersion: '1.0.1', os: 'macOS 15.1', locale: 'bs' });
      let o = fb.outcome(await server.request('POST', base + '/api/feedback', payload));
      assert.deepStrictEqual(o, { kind: 'ok', number: 101, url: 'https://github.com/omnitaskba/dokumenti/issues/101' });
      assert.strictEqual(stub.requests[0].contentType, 'application/json');
      assert.deepStrictEqual(stub.requests[0].body, payload);
      stub.next.feedback = 429;
      assert.strictEqual(fb.outcome(await server.request('POST', base + '/api/feedback', payload)).kind, 'rate_limited');
      stub.next.feedback = 502;
      assert.strictEqual(fb.outcome(await server.request('POST', base + '/api/feedback', payload)).kind, 'unavailable');
      assert.strictEqual(fb.outcome(await server.request('POST', base + '/api/feedback', { ...payload, title: 'x' })).field, 'title');
      // the stub (like the server) accepts Skripta and still rejects an unknown app
      assert.strictEqual(fb.outcome(await server.request('POST', base + '/api/feedback', { ...payload, app: 'skripta' })).kind, 'ok');
      assert.strictEqual(fb.outcome(await server.request('POST', base + '/api/feedback', { ...payload, app: 'word' })).kind, 'invalid');
      // timeout and refused connection
      o = fb.outcome(await server.request('POST', 'http://127.0.0.1:9/api/feedback', payload, { timeoutMs: 2000 }));
      assert.strictEqual(o.kind, 'unavailable');

      const c = makeClient({ env, fetchImpl: undefined });
      c.client.optIn();
      c.client.track('file.save');
      c.client.file({ action: 'save', format: 'docx', ok: true, size: 5 });
      c.client.error('main', new RangeError('bad /Users/jane/x.docx'));
      const before = stub.requests.length;
      const r = await c.client.flush();
      assert.deepStrictEqual(r, { sent: 1 });
      const req = stub.requests[before];
      assert.strictEqual(req.path, '/api/diagnostics');
      assert.deepStrictEqual(stubServer.checkDiagnostics(req.body), { accepted: 4, dropped: 0 });
      assert.ok(!/jane/.test(JSON.stringify(req.body)));
      assert.strictEqual(c.client.batches().length, 0);
      const id = c.state().installId;
      assert.deepStrictEqual(await c.client.deleteData(), { ok: true });
      assert.strictEqual(stub.requests[stub.requests.length - 1].path, '/api/diagnostics/' + id);
      assert.strictEqual(stub.requests[stub.requests.length - 1].method, 'DELETE');
      assert.notStrictEqual(c.state().installId, id);
    } finally { await stub.close(); }
  });

  // ------------------------------------------------------------------ reproduction data: scrubber, breadcrumbs, context, fingerprint
  await test('scrub: messages lose quoted user content but keep code identifiers; URLs, IPs, UUIDs, long numbers', () => {
    const ctx = { home: '/Users/jane', user: 'jane', fullName: 'Jane Doe', allow: ['tableCell', 'Plate'] };
    const m = x => diag.scrubMessage(x, ctx);
    const cases = [
      [`Unexpected token 'I', "Ivan Horvat" is not valid JSON`, `Unexpected token '<str>', "<str>" is not valid JSON`],
      [`cannot find sheet 'Plate 2026'`, `cannot find sheet '<str>'`],
      [`Worksheet name "Plaće – siječanj" exceeds 31 chars`, `Worksheet name "<str>" exceeds 31 chars`],
      [`Cannot read properties of null (reading 'content')`, `Cannot read properties of null (reading 'content')`],
      [`Cannot read properties of undefined (reading 'Ivan')`, `Cannot read properties of undefined (reading '<str>')`],
      [`Cannot destructure property 'attrs' of 'node' as it is undefined.`, `Cannot destructure property 'attrs' of 'node' as it is undefined.`],
      [`Failed to execute 'insertBefore' on 'Node': The node is not a child`, `Failed to execute 'insertBefore' on 'Node': The node is not a child`],
      [`Error invoking remote method 'doc:save': Error: EACCES`, `Error invoking remote method 'doc:save': Error: EACCES`],
      [`Unexpected token '}'`, `Unexpected token '}'`],
      [`Invalid content for node 'tableCell'`, `Invalid content for node 'tableCell'`],
      [`Can't open 'Tajno.docx' today`, `Can't open '<file>' today`],
      ['„Marko Marković“ nije pronađen u «Imenik»', '„<str>“ nije pronađen u «<str>»'],
      [`template \`Hello ${'x'}\` failed`, 'template `<str>` failed'],
      ['ENOENT: no such file, open \'/Users/jane/Documents/Ugovor Ivan.docx\'', "ENOENT: no such file, open '<path>'"],
      ['fetch https://api.example.com/v1/users?email=x&token=abc failed', 'fetch <url> failed'],
      ['connect ECONNREFUSED 192.168.1.20:8080 and fe80::1ff:fe23:4567:890a', 'connect ECONNREFUSED <ip>:8080 and <ip>'],
      ['id 3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b row 4111111111111111 IBAN BA391290079401028494', 'id <uuid> row <n> IBAN BA391290079401028494'],
      ['phone 0038761123456 total 12345', 'phone <n> total 12345'],
      ['mail jane.doe@example.com', 'mail <email>'],
      [`reading 'Plate'`, `reading 'Plate'`],
      ['The file ends before <Imenik> (opened on line 3) is closed', 'The file ends before <tag> (opened on line 3) is closed'],
      ['Mismatched </Ivan_Horvat> after <osoba id="7" ime="Ana">', 'Mismatched <tag> after <tag>'],
      ['keep <path> and <anonymous>', 'keep <path> and <anonymous>'],
    ];
    for (const [input, want] of cases) assert.strictEqual(m(input), want, input);
    // the stack header is a message; frames are code (positions such as :107:25145 and big minified columns stay)
    const st = diag.scrubStack(`TypeError: Cannot read properties of null (reading 'content') near "Ivan"\n    at backspaceNextToRun (src/renderer/build/app.js:107:25145)\n    at src/renderer/build/chunk-ABC12345.js:1:1234567`, ctx);
    assert.strictEqual(st, `TypeError: Cannot read properties of null (reading 'content') near "<str>"\n    at backspaceNextToRun (src/renderer/build/app.js:107:25145)\n    at src/renderer/build/chunk-ABC12345.js:1:1234567`);
    const ev = diag.errorEvent('renderer', { name: 'SyntaxError', message: `Unexpected token 'J', "Jane's budget" is not valid JSON`, stack: `SyntaxError: Unexpected token 'J', "Jane's budget" is not valid JSON\n    at JSON.parse (<anonymous>)` }, ctx, '2026-12-23T10:00:00.000Z');
    assert.ok(!/Jane|budget/.test(JSON.stringify(ev)), JSON.stringify(ev));
  });

  await test('structural context: only safe keys and short identifier-like values survive; size and depth capped', () => {
    const out = diag.sanitizeShape({
      app: { channel: 'github', windows: 2, ok: true, none: null, inf: Infinity },
      'bad key': 1, __proto__x: 2,
      doc: { format: 'docx', text: 'Dear Ivan, "hello"', path: '/Users/jane/a.docx', mail: 'a@b.ba', counts: { paragraph: 12, table: 1 } },
      list: ['paragraph', 'tableCell', 'x y', 'it\'s'],
      deep: { a: { b: { c: { d: 1 } } } },
      fn: () => 1, sym: Symbol('x'),
    }, 8192, { home: '/Users/jane' });
    assert.deepStrictEqual(out, {
      app: { channel: 'github', windows: 2, ok: true, none: null },
      doc: { format: 'docx', counts: { paragraph: 12, table: 1 } },
      list: ['paragraph', 'tableCell', 'x y'],
      deep: { a: { b: {} } },
    });
    assert.strictEqual(diag.sanitizeShape({ big: Array.from({ length: 30 }, (_, i) => 'x'.repeat(70) + i) }, 1000), null);
    assert.strictEqual(diag.sanitizeShape('text', 1000), null);
    assert.strictEqual(diag.countBucket(0), '0');
    assert.strictEqual(diag.countBucket(3), '2-5');
    assert.strictEqual(diag.countBucket(50000), '>10000');
    assert.strictEqual(diag.fineSizeBucket(5), '0-10KB');
    assert.strictEqual(diag.fineSizeBucket(200 * 1024 * 1024), '100MB+');
  });

  await test('breadcrumbs: ring of 30 in memory, repeats counted, ms before the error, none while off, cleared on opt-out', () => {
    const c = makeClient();
    c.client.crumb('key.backspace'); // off: ignored
    c.client.optIn();
    for (let i = 0; i < 40; i++) { c.client.crumb('step.' + i); c.tick(10); }
    for (let i = 0; i < 3; i++) { c.client.crumb('key.backspace'); c.tick(100); }
    c.client.crumb('Not Valid!');
    c.client.track('edit.paste-plain');
    c.tick(50);
    assert.ok(c.client.error('renderer', new TypeError('boom'), { source: 'uncaught', context: { editor: { selection: 'text' } } }));
    const ev = c.client.batches()[0].body.events.find(e => e.kind === 'error');
    assert.strictEqual(ev.crumbs.length, 30);
    assert.deepStrictEqual(ev.crumbs.slice(-2), [{ a: 'key.backspace', ms: 150, n: 3 }, { a: 'edit.paste-plain', ms: 50 }]);
    assert.strictEqual(ev.crumbs[0].a, 'step.12');
    assert.strictEqual(ev.source, 'uncaught');
    assert.deepStrictEqual(ev.context, { editor: { selection: 'text' } });
    assert.strictEqual(stubServer.errorExtrasProblem(ev), null);
    c.client.optOut();
    c.client.optIn();
    c.client.error('main', new Error('after'));
    const ev2 = c.client.batches()[0].body.events.find(e => e.kind === 'error');
    assert.strictEqual(ev2.crumbs, undefined, 'ring cleared by opt-out');
  });

  await test('error events: file part (fine size bucket, stage, fingerprint), 32 KB cap drops context first, one report per error object', () => {
    const c = makeClient();
    c.client.optIn();
    const err = new TypeError('x');
    assert.ok(c.client.error('main', err, { source: 'file', file: { action: 'open', format: '/Users/jane/Plan.XLSX', stage: 'parse.worksheet', size: 300 * 1024, fp: { container: 'zip', parts: { worksheets: 3 }, producer: 'Microsoft Excel' } } }));
    assert.strictEqual(c.client.error('main', err, { source: 'ipc' }), false, 'same error object once');
    const ev = c.client.batches()[0].body.events.find(e => e.kind === 'error');
    assert.deepStrictEqual(ev.file, { action: 'open', format: 'xlsx', stage: 'parse.worksheet', sizeBucket: '100KB-1MB', fp: { container: 'zip', parts: { worksheets: 3 }, producer: 'Microsoft Excel' } });
    const big = {};
    for (let i = 0; i < 40; i++) big['k' + i] = Array.from({ length: 30 }, () => 'y'.repeat(60));
    c.client.error('main', new Error('big'), { context: { a: big } });
    const ev2 = c.client.batches()[0].body.events.filter(e => e.kind === 'error')[1];
    assert.strictEqual(ev2.context, undefined); // over 8 KB: dropped by the shape rule
    assert.ok(Buffer.byteLength(JSON.stringify(ev2)) <= 32768);
  });

  // a tiny zip writer for the fingerprint tests (stored and deflated entries)
  function makeZip(entries) {
    const zlib = require('zlib');
    const locals = [], central = [];
    let off = 0;
    for (const [name, text, deflate] of entries) {
      const data = Buffer.from(text);
      const comp = deflate ? zlib.deflateRawSync(data) : data;
      const n = Buffer.from(name);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8);
      lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10);
      ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
      locals.push(lh, n, comp);
      central.push(ch, n);
      off += 30 + n.length + comp.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cd, end]);
  }

  await test('file fingerprint: xlsx part types, producer, strict, 1904, hidden sheets; never core.xml, names or values', () => {
    const ff = require('./file-fingerprint');
    const xlsx = makeZip([
      ['[Content_Types].xml', '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>', true],
      ['_rels/.rels', '<Relationships><Relationship Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>', true],
      ['docProps/app.xml', '<Properties><Application>Microsoft Excel</Application><AppVersion>16.0300</AppVersion><Company>Ivanova firma d.o.o.</Company></Properties>', true],
      ['docProps/core.xml', '<cp:coreProperties><dc:creator>Ivan Horvat</dc:creator><dc:title>Plate 2026</dc:title></cp:coreProperties>', true],
      ['xl/workbook.xml', '<workbook><workbookPr date1904="1"/><sheets><sheet name="Plate 2026" sheetId="1"/><sheet name="Tajno" state="hidden" sheetId="2"/><sheet name="Graf" sheetId="3"/></sheets><definedNames><definedName name="Ivan">Plate!A1</definedName></definedNames></workbook>', true],
      ['xl/worksheets/sheet1.xml', '<worksheet><c><v>123456789</v></c></worksheet>', true],
      ['xl/worksheets/sheet2.xml', '<worksheet/>', false],
      ['xl/chartsheets/sheet1.xml', '<chartsheet/>', false],
      ['xl/pivotTables/pivotTable1.xml', '<p/>', false],
      ['xl/tables/table1.xml', '<t/>', false],
      ['xl/externalLinks/externalLink1.xml', '<e/>', false],
      ['xl/vbaProject.bin', 'VBA', false],
      ['customXml/item1.xml', '<x>Ivan</x>', false],
      ['xl/media/Ivan Horvat photo.png', 'png', false],
    ]);
    const fp = ff.fingerprint(xlsx, { format: 'xlsm' });
    assert.strictEqual(fp.container, 'zip');
    assert.deepStrictEqual(fp.parts, { worksheets: 2, chartsheets: 1, pivotTables: 1, tables: 1, externalLinks: 1, customXml: 1, media: 1 });
    assert.ok(fp.has.includes('vbaProject') && fp.has.includes('appProps'));
    assert.strictEqual(fp.ooxml, 'strict');
    assert.strictEqual(fp.date1904, true);
    assert.strictEqual(fp.sheets, 3);
    assert.strictEqual(fp.hiddenSheets, 1);
    assert.strictEqual(fp.definedNames, 1);
    assert.strictEqual(fp.producer, 'Microsoft Excel');
    assert.strictEqual(fp.producerVersion, '16.0300');
    assert.strictEqual(fp.mainType, 'ms-excel.sheet.macroEnabled.main+xml');
    const json = JSON.stringify(fp);
    assert.ok(!/Ivan|Plate|Tajno|Graf|firma|123456789|photo/.test(json), json);
    assert.deepStrictEqual(diag.sanitizeShape(fp, 4096), fp, 'a fingerprint passes the shape rule unchanged');
    // the same from a file on disk, and LibreOffice's long Application string is cut at '$'
    const file = path.join(tmpRoot, 'x.xlsx');
    fs.writeFileSync(file, makeZip([['docProps/app.xml', '<Properties><Application>LibreOffice/7.6.4.1$MacOSX_AARCH64 LibreOffice_project/e19e</Application></Properties>', true]]));
    assert.strictEqual(ff.fingerprint(file).producer, 'LibreOffice/7.6.4.1');
  });

  await test('file fingerprint: never throws; text encodings, BOM, line endings, csv delimiter; cfb, pdf, broken zips', () => {
    const ff = require('./file-fingerprint');
    assert.deepStrictEqual(ff.fingerprint(path.join(tmpRoot, 'missing.xlsx')), { container: 'unknown', fingerprintError: 'ENOENT' });
    assert.deepStrictEqual(ff.fingerprint(Buffer.alloc(0)), { sizeBucket: '0-10KB', container: 'empty' });
    let fp = ff.fingerprint(Buffer.from('﻿Ime;Prezime;Plata\r\nIvan;Horvat;1200\r\n'), { format: 'csv' });
    assert.deepStrictEqual(fp, { sizeBucket: '0-10KB', container: 'text', encoding: 'utf-8', bom: true, lineEndings: 'crlf', delimiter: 'semicolon', quotes: false });
    fp = ff.fingerprint(Buffer.from([0x49, 0x76, 0x61, 0x6e, 0x20, 0xe8, 0x0a, 0x41, 0x0d, 0x0a]), { format: 'txt' });
    assert.strictEqual(fp.encoding, '8bit');
    assert.strictEqual(fp.lineEndings, 'mixed');
    fp = ff.fingerprint(Buffer.from('<?xml version="1.0" encoding="windows-1250"?>\n<FinalDraft><Content><Paragraph><Text>Ivan</Text></Paragraph></Content></FinalDraft>'), { format: 'fdx' });
    assert.deepStrictEqual(fp, { sizeBucket: '0-10KB', container: 'text', bom: false, encoding: 'ascii', lineEndings: 'lf', xmlDeclaration: true, declaredEncoding: 'windows-1250' });
    const cfb = Buffer.alloc(4096);
    Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(cfb, 0);
    Buffer.from('EncryptedPackage', 'utf16le').copy(cfb, 1024);
    assert.deepStrictEqual(ff.fingerprint(cfb), { sizeBucket: '0-10KB', container: 'cfb', encrypted: true, kind: 'encrypted-ooxml' });
    fp = ff.fingerprint(Buffer.from('%PDF-1.7\n1 0 obj<</Linearized 1>>\ntrailer<</Encrypt 5 0 R>>\n%%EOF\n'));
    assert.deepStrictEqual(fp, { sizeBucket: '0-10KB', container: 'pdf', pdfVersion: '1.7', encrypted: true, linearized: true, eofMarker: true });
    assert.deepStrictEqual(ff.fingerprint(Buffer.from('PK\u0003\u0004 truncated')), { sizeBucket: '0-10KB', container: 'zip', zip: 'no-end-record' });
    const z = makeZip([['a.xml', '<a/>', true]]);
    z.writeUInt32LE(9999999, z.length - 6); // central directory offset beyond the end
    assert.strictEqual(ff.fingerprint(z).zip, 'truncated');
    for (let i = 0; i < 200; i++) { const junk = require('crypto').randomBytes(64 + i); junk.write('PK\u0003\u0004', 0, 'latin1'); ff.fingerprint(junk); } // never throws
  });

  await test('end to end: a thrown error reaches the local stub with breadcrumbs, context and scrubbed fields; with diagnostics off nothing is sent', async () => {
    const stub = await stubServer.start();
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const off = makeClient({ env, fetchImpl: undefined });
      off.client.crumb('key.enter');
      off.client.error('renderer', new TypeError("Cannot read properties of null (reading 'content') in 'Ivan Horvat'"), { source: 'uncaught' });
      off.client.file({ action: 'open', format: 'xlsx', ok: false, error: new TypeError('x') });
      assert.deepStrictEqual(await off.client.flush(), { skipped: 'off' });
      assert.strictEqual(stub.requests.length, 0, 'nothing sent while off');
      assert.ok(!fs.existsSync(off.client.queueFile));

      const c = makeClient({ env, fetchImpl: undefined });
      c.client.optIn();
      c.client.track('insert.image');
      c.client.crumb('key.backspace'); c.client.crumb('key.backspace');
      c.tick(120);
      let thrown;
      try { null.content; } catch (e) { thrown = e; } // a real TypeError with a real stack
      thrown.message += " near 'Ivan Horvat' in /Users/jane/Documents/Plan 2026.docx";
      c.client.error('renderer', thrown, { source: 'uncaught', context: { editor: { selection: { kind: 'text', empty: true, ancestors: ['doc', 'table', 'tableRow', 'tableCell', 'paragraph'] } }, text: 'Ivan Horvat' } });
      assert.deepStrictEqual(await c.client.flush(), { sent: 1 });
      const body = stub.requests[stub.requests.length - 1].body;
      assert.deepStrictEqual(stubServer.checkDiagnostics(body), { accepted: 3, dropped: 0 });
      const ev = body.events.find(e => e.kind === 'error');
      assert.deepStrictEqual(ev.crumbs, [{ a: 'insert.image', ms: 120 }, { a: 'key.backspace', ms: 120, n: 2 }]);
      assert.deepStrictEqual(ev.context.editor.selection.ancestors, ['doc', 'table', 'tableRow', 'tableCell', 'paragraph']);
      assert.strictEqual(ev.context.text, 'Ivan Horvat'); // a safe-looking string passes the shape rule: providers must never put text there
      assert.match(ev.message, /^Cannot read properties of null \(reading 'content'\) near '<str>' in '?<path>/);
      assert.ok(!/jane|Plan 2026/.test(JSON.stringify(body)));
    } finally { await stub.close(); }
  });

  await test('support-main: file failures become full reports with a fingerprint (only while on); crashes and failing IPC handlers are reported', async () => {
    const h = loadSupportMain();
    const sup = h.support;
    // off: nothing, and no fingerprint is computed
    assert.strictEqual(await sup.fileFailure({ action: 'open', format: 'xlsx', error: new TypeError('x'), path: path.join(tmpRoot, 'nope.xlsx') }), false);
    sup.client.optIn();
    const file = path.join(tmpRoot, 'Plate Ivan.xlsx');
    fs.writeFileSync(file, makeZip([['xl/worksheets/sheet1.xml', '<w/>', true], ['docProps/core.xml', '<dc:creator>Ivan</dc:creator>', true]]));
    const err = new TypeError("Cannot read properties of undefined (reading 'sheets')");
    err.diagStage = 'parse.workbook';
    sup.fileEvent({ action: 'open', format: file, ok: false, error: err, size: 200, path: file });
    await new Promise(r => setTimeout(r, 50));
    // a failing IPC handler (registered after support-main) is reported with its channel, then rethrown
    const events = () => sup.client.batches().flatMap(b => b.body.events);
    let ev = events().find(e => e.kind === 'error' && e.source === 'file');
    assert.ok(ev, JSON.stringify(events()));
    assert.deepStrictEqual(ev.file, { action: 'open', format: 'xlsx', stage: 'parse.workbook', sizeBucket: '0-10KB', fp: { sizeBucket: '0-10KB', container: 'zip', entries: 2, parts: { worksheets: 1 }, methods: ['deflate'] } });
    assert.ok(ev.crumbs.some(c => c.a === 'file.open.fail'));
    assert.strictEqual(ev.context.app.channel, 'dev');
    assert.ok(!/Ivan|Plate/.test(JSON.stringify(ev)));
    // render-process-gone / child-process-gone
    h.appEvents['render-process-gone']({}, {}, { reason: 'oom', exitCode: 9 });
    h.appEvents['child-process-gone']({}, { type: 'GPU', reason: 'crashed', exitCode: 1 });
    h.appEvents['render-process-gone']({}, {}, { reason: 'clean-exit', exitCode: 0 });
    ev = events().filter(e => e.source === 'render-gone' || e.source === 'child-gone');
    assert.deepStrictEqual(ev.map(e => [e.name, e.message]), [['RenderProcessGone', 'renderer oom, exit code 9'], ['ChildProcessGone', 'GPU crashed, exit code 1']]);
    h.ipcHandle('doc:save', async () => { throw new RangeError('disk says no'); });
    await assert.rejects(() => h.handlers['doc:save']({ sender: {} }), /disk says no/);
    await new Promise(r => setTimeout(r, 20));
    ev = events().find(e => e.source === 'ipc');
    assert.strictEqual(ev.context.ipc, 'doc:save');
    assert.strictEqual(ev.name, 'RangeError');
    // the renderer's error IPC carries its context; the test hook's main error is marked 'test'
    await h.handlers['support:error']({}, { name: 'TypeError', message: 'x', stack: 'TypeError: x\n    at f (app.js:1:2)', source: 'uncaught', context: { editor: { pages: 3 } } });
    ev = events().find(e => e.process === 'renderer');
    assert.deepStrictEqual([ev.source, ev.context.editor.pages, ev.context.app.uiLang], ['uncaught', 3, 'en']);
    sup.client.optOut();
  });

  await test('support-main: opts.docContext adds what main knows about the window (Tabele workbook); the page\'s cellRef never leaves', async () => {
    const seen = [];
    const h = loadSupportMain({ extraOpts: { docContext: (wc, page) => { seen.push(page.cellRef); return { book: { sheets: 2, activeCell: page.cellRef ? 'formula' : null, functions: ['SUM', 'VLOOKUP'] } }; } } });
    h.support.client.optIn();
    await h.handlers['support:error']({ sender: {} }, { name: 'TypeError', message: 'x', stack: 'TypeError: x\n    at f (app.js:1:2)', source: 'caught', context: { cellRef: { sheet: 0, row: 41, col: 3 }, grid: { selection: 'range' } } });
    const ev = h.support.client.batches()[0].body.events.find(e => e.kind === 'error');
    assert.deepStrictEqual(seen, [{ sheet: 0, row: 41, col: 3 }]);
    assert.deepStrictEqual(ev.context.book, { sheets: 2, activeCell: 'formula', functions: ['SUM', 'VLOOKUP'] });
    assert.strictEqual(ev.context.cellRef, undefined);
    assert.strictEqual(ev.source, 'caught');
    h.support.client.optOut();
  });

  // ------------------------------------------------------------------ window placement (support-main.js, fake Electron)
  // Loaded the way the apps load it (generated/: next to the updater's update-core.js, which holds placeWindow).
  function loadSupportMain({ withPlacement = true, extraOpts = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'gen-'));
    for (const f of ['support-main.js', 'support-server.js', 'feedback-core.js', 'diagnostics-core.js', 'file-fingerprint.js', 'support-strings.json']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
    if (withPlacement) fs.copyFileSync(path.join(__dirname, '..', 'update', 'update-core.js'), path.join(dir, 'update-core.js'));
    const all = [];
    const handlers = {};
    const appEvents = {};
    let diagState = { asked: true, enabled: false, installId: null };
    let focused = null;
    const rect = b => ({ ...b });
    class FakeBrowserWindow {
      constructor(o) {
        this.o = o; this.destroyed = false; this.moves = []; this.ev = {};
        this.b = { x: 700, y: 300, width: o.width, height: o.height + 28 };
        this.webContents = { send() {} };
        all.push(this);
      }
      getBounds() { return rect(this.b); }
      setPosition(x, y) { this.moves.push([x, y]); this.b.x = x; this.b.y = y; }
      isDestroyed() { return this.destroyed; }
      isMinimized() { return false; }
      removeMenu() {} loadFile() {} show() {} showInactive() {} focus() {} setTitle() {}
      once(ev, fn) { this.ev[ev] = fn; }
      on(ev, fn) { this.ev[ev] = fn; }
      close() { this.destroyed = true; if (this.ev.closed) this.ev.closed(); }
      static getFocusedWindow() { return focused; }
      static fromWebContents(wc) { return all.find(w => w.webContents === wc) || null; }
    }
    const PRIMARY = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 } };
    const LEFT = { id: 2, bounds: { x: -2560, y: -200, width: 2560, height: 1440 }, workArea: { x: -2560, y: -200, width: 2560, height: 1400 } };
    const screen = {
      getPrimaryDisplay: () => PRIMARY,
      getCursorScreenPoint: () => ({ x: 10, y: 10 }),
      getDisplayNearestPoint: p => (p.x < 0 ? LEFT : PRIMARY),
      getDisplayMatching: r => (r.x + r.width / 2 < 0 ? LEFT : PRIMARY),
    };
    const electron = {
      app: { getName: () => 'Tekst', getVersion: () => '1.0.1', isPackaged: false, getPath: () => path.join(dir, 'userData'), getAppPath: () => dir, getLocale: () => 'bs-BA', on: (ev, fn) => { appEvents[ev] = fn; }, quit() {} },
      BrowserWindow: FakeBrowserWindow, ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, shell: { openExternal() {} }, screen,
    };
    const Module = require('module');
    const origLoad = Module._load;
    Module._load = function (req, ...rest) { return req === 'electron' ? electron : origLoad.call(this, req, ...rest); };
    const listeners = ['uncaughtExceptionMonitor', 'unhandledRejection'].map(e => process.listeners(e).slice());
    let support;
    try {
      support = require(path.join(dir, 'support-main.js'))({ app: 'tekst', pkg: { productName: 'Tekst' }, testMode: true, env: { DOKUMENTI_SERVER: '' },
        settings: { get: () => diagState, set: v => { diagState = v; } }, ...extraOpts });
    } finally {
      Module._load = origLoad;
      // the module hooks process errors for diagnostics; not in this test process
      ['uncaughtExceptionMonitor', 'unhandledRejection'].forEach((e, i) => process.listeners(e).filter(l => !listeners[i].includes(l)).forEach(l => process.removeListener(e, l)));
    }
    const docWin = new FakeBrowserWindow({ width: 1200, height: 772 });
    docWin.b = { x: -2000, y: 100, width: 1200, height: 800 };
    return { support, handlers, appEvents, ipcHandle: (ch, fn) => electron.ipcMain.handle(ch, fn), docWin, all, setFocused: w => { focused = w; } };
  }

  await test('windows: report window and first-run prompt open over the app window on its display, not on the primary', () => {
    let h = loadSupportMain();
    h.support.menuItem().click({}, h.docWin); // Electron passes the focused window
    const fbw = h.support.windows.feedback;
    assert.deepStrictEqual(fbw.moves, [[-1660, 206]], 'report window (520 wide) centred over the document window');
    // asked again from a window on the primary display: moved there, no second window
    const other = { getBounds: () => ({ x: 100, y: 100, width: 800, height: 600 }), isDestroyed: () => false, isMinimized: () => false };
    h.support.openFeedback(other);
    assert.strictEqual(h.support.windows.feedback, fbw);
    assert.deepStrictEqual(fbw.moves[fbw.moves.length - 1], [240, 106]);
    fbw.close();
    // the toolbar button: over the window that asked
    h.handlers['support:open-feedback']({ sender: h.docWin.webContents });
    assert.deepStrictEqual(h.support.windows.feedback.moves, [[-1660, 206]], 'toolbar button: over the window that asked');
    h.support.windows.feedback.close();
    h.setFocused(h.docWin);
    h.support.openFeedback();
    assert.deepStrictEqual(h.support.windows.feedback.moves, [[-1660, 206]], 'no window given: the focused one');
    h.support.windows.feedback.close();
    // first-run prompt over the window afterLaunch's getter returned (its parent)
    h.setFocused(null);
    h.support.openConsent(h.docWin);
    assert.deepStrictEqual(h.support.windows.consent.moves, [[-1620, 356]]);
    assert.strictEqual(h.support.windows.consent.o.parent, h.docWin, 'still a child of the document window');
    // fit: grows around its centre
    const cw = h.support.windows.consent;
    cw.setContentSize = (w, ht) => { cw.b.height = ht + 28; };
    h.handlers['support:fit']({ sender: cw.webContents }, 388);
    assert.deepStrictEqual([cw.b.x, cw.b.y], [-1620, 292]);
    // without the updater's update-core.js next to it: opens where Electron puts it, nothing breaks
    h = loadSupportMain({ withPlacement: false });
    h.support.openFeedback(h.docWin);
    assert.deepStrictEqual(h.support.windows.feedback.moves, []);
  });

  await test('feedback type: openFeedback(…, { type }) and the IPC preselect it once; unknown types and the menu item do not', () => {
    const h = loadSupportMain();
    const infoOf = w => h.handlers['support:info']({ sender: w.webContents });
    h.handlers['support:open-feedback']({ sender: h.docWin.webContents }, 'request');
    const w = h.support.windows.feedback;
    assert.strictEqual(infoOf(w).type, 'request', 'the form is told the asked type');
    assert.strictEqual(infoOf(w).type, null, 'only once: a later re-render (language switch) keeps what the user chose');
    // asked again while open: the open form is told to re-render with the new type
    const sent = [];
    w.webContents.send = ch => sent.push(ch);
    h.support.openFeedback(h.docWin, { type: 'problem' });
    assert.strictEqual(h.support.windows.feedback, w, 'no second window');
    assert.deepStrictEqual(sent, ['support:changed']);
    assert.strictEqual(infoOf(w).type, 'problem');
    // no type (Help menu, About, the old toolbar call) or an unknown one: nothing preselected, no re-render
    h.support.menuItem().click({}, h.docWin);
    h.handlers['support:open-feedback']({ sender: h.docWin.webContents });
    h.handlers['support:open-feedback']({ sender: h.docWin.webContents }, 'feature');
    h.support.openFeedback(null, { type: 'bogus' });
    assert.deepStrictEqual(sent, ['support:changed']);
    assert.strictEqual(infoOf(w).type, null);
    w.close();
    h.support.openFeedback(h.docWin, { type: 'request' });
    assert.strictEqual(infoOf(h.support.windows.feedback).type, 'request', 'a new window gets it too');
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(results.join('\n'));
  console.log(`support self-test: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  module.exports.result = { passed, failed };
})();
