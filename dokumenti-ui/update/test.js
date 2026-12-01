'use strict';
// Self-test of the shared updater (plain Node, no Electron): `node update/test.js`.
// Versions, check URL, response parsing/validation (malformed answers ignored), URL allow-lists, settings sanitising,
// prompt policy (skip, once per version per day), the schedule (injected clock), the window state machine, the macOS
// signature check, the Windows download (redirects, size, sha256, refusal paths) and launch, strings parity, and an
// integration run against the local update stub (127.0.0.1). Apps run it from their own tests too.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./update-core');
const win = require('./win-installer');
const stubServer = require('./update-stub-server');
const STRINGS = require('./update-strings.json');
const server = require('../support/support-server');

let passed = 0, failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push('ok   ' + name); } catch (e) { failed++; results.push('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
const REL = 'https://github.com/omnitaskba/dokumenti/releases/download/tabele-v1.0.2/';
const ENV = { DOKUMENTI_SERVER: '' };
const FEED = 'https://dokumenti.omnitask.ba/api/updates/tabele/squirrel?version=1.0.1&arch=arm64';
const good = extra => ({ status: 200, json: { ok: true, update: true, latest: '1.0.2', notes: 'Faster.\nFixes printing.', published: '2026-11-25T09:30:00.000Z',
  page: 'https://github.com/omnitaskba/dokumenti/releases/tag/tabele-v1.0.2', download: REL + 'Tabele-1.0.2-universal.dmg',
  auto: { kind: 'squirrel-mac', feed: FEED }, ...extra } });
const parse = (r, platform = 'darwin', current = '1.0.1') => core.parseResponse(r, { app: 'tabele', current, platform }, ENV);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dk-update-test-'));

(async () => {
  await test('strings: en and bs have identical key sets, non-empty values, same placeholders', () => {
    assert.deepStrictEqual(Object.keys(STRINGS.bs).sort(), Object.keys(STRINGS.en).sort());
    const ph = s => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const k of Object.keys(STRINGS.en)) {
      assert.ok(STRINGS.en[k] && STRINGS.bs[k], 'empty ' + k);
      assert.strictEqual(ph(STRINGS.bs[k]), ph(STRINGS.en[k]), k);
    }
    assert.strictEqual(STRINGS.en['menu.check'], 'Check for Updates…');
    for (const b of ['install', 'download', 'later', 'skip', 'ok', 'close', 'hide']) assert.ok(STRINGS.en['button.' + b], b);
    for (const r of ['network', 'rate_limited', 'server', 'invalid', 'unavailable']) assert.ok(STRINGS.en['error.' + r], r);
    assert.strictEqual(STRINGS.en['button.install'], 'Install and Restart');
    assert.strictEqual(STRINGS.en['button.skip'], 'Skip This Version');
  });

  await test('semver: parse and compare by precedence', () => {
    assert.strictEqual(core.compareSemver('1.0.10', '1.0.9'), 1);
    assert.strictEqual(core.compareSemver('1.0.2-beta.1', '1.0.2'), -1);
    assert.strictEqual(core.compareSemver('1.0.2-beta.2', '1.0.2-beta.10'), -1);
    assert.strictEqual(core.compareSemver('1.0.2-alpha', '1.0.2-1'), 1);
    assert.strictEqual(core.compareSemver('1.0.2+build.5', '1.0.2'), 0);
    assert.strictEqual(core.compareSemver('2.0.0', '10.0.0'), -1);
    for (const bad of ['v1.0.0', '1.0', '01.0.0x', '', null, '1.0.0 ', '1.0.0-']) assert.strictEqual(core.parseSemver(bad), null, String(bad));
  });

  await test('check URL: only app, version, platform, arch; configured server', () => {
    const u = new URL(core.checkUrl({ app: 'tekst', version: '1.0.1', platform: 'darwin', arch: 'arm64' }, ENV));
    assert.strictEqual(u.origin + u.pathname, 'https://dokumenti.omnitask.ba/api/updates/tekst');
    assert.deepStrictEqual([...u.searchParams.keys()], ['version', 'platform', 'arch']);
    assert.strictEqual(new URL(core.checkUrl({ app: 'tabele', version: '1.0.1', platform: 'win32', arch: 'x64' }, { DOKUMENTI_SERVER: 'http://127.0.0.1:9' })).href,
      'http://127.0.0.1:9/api/updates/tabele?version=1.0.1&platform=win32&arch=x64');
    assert.ok(new URL(core.checkUrl({ app: 'skripta', version: '0.1.0', platform: 'linux', arch: 'ia32' }, ENV)).search.endsWith('platform=darwin&arch=arm64'));
    assert.throws(() => core.checkUrl({ app: 'word', version: '1.0.0', platform: 'darwin', arch: 'arm64' }, ENV));
    assert.throws(() => core.checkUrl({ app: 'tabele', version: '1.0', platform: 'darwin', arch: 'arm64' }, ENV));
  });

  await test('URL allow-lists: release pages/downloads, the Squirrel feed of the configured server only', () => {
    const okDl = [REL + 'Tabele-1.0.2-universal.dmg', REL + 'Tabele-1.0.2-win-x64-setup.exe'];
    const badDl = ['http://github.com/omnitaskba/dokumenti/releases/download/x/y.dmg', 'https://github.com.evil.com/omnitaskba/dokumenti/releases/download/x/y.dmg',
      'https://evil.com/https://github.com/omnitaskba/dokumenti/releases/download/x', 'https://user@github.com/omnitaskba/dokumenti/releases/download/x/y',
      'https://github.com:444/omnitaskba/dokumenti/releases/download/x/y', 'https://github.com/omnitaskba/other/releases/download/x/y',
      'https://github.com/omnitaskba/dokumenti/releases/download/../../../evil/y', 'https://github.com/omnitaskba/dokumenti/releases/download/a%2F..%2F..%2Fb',
      'https://github.com/omnitaskba/dokumenti/issues/1', 'javascript:alert(1)', 'file:///etc/passwd', '', null, 42, 'https://github.com/omnitaskba/dokumenti/releases/download/'];
    for (const u of okDl) assert.ok(server.isReleaseUrl(u, 'download'), u);
    for (const u of badDl) assert.ok(!server.isReleaseUrl(u, 'download'), String(u));
    assert.ok(server.isReleaseUrl('https://github.com/omnitaskba/dokumenti/releases/tag/tabele-v1.0.2', 'page'));
    assert.ok(!server.isReleaseUrl('https://github.com/omnitaskba/dokumenti/releases/tag/tabele-v1.0.2', 'download'));
    for (const u of okDl) assert.ok(server.isAllowedExternal(u, ENV), 'release URLs also pass the browser allow-list');
    assert.ok(core.isAllowedFeed(FEED, 'tabele', ENV));
    assert.ok(!core.isAllowedFeed(FEED, 'tekst', ENV));
    assert.ok(!core.isAllowedFeed('https://evil.example/api/updates/tabele/squirrel', 'tabele', ENV));
    assert.ok(!core.isAllowedFeed('http://dokumenti.omnitask.ba/api/updates/tabele/squirrel', 'tabele', ENV));
    assert.ok(core.isAllowedFeed('http://127.0.0.1:8123/api/updates/tabele/squirrel?version=1.0.1&arch=arm64', 'tabele', { DOKUMENTI_SERVER: 'http://127.0.0.1:8123' }));
    assert.ok(!core.isAllowedFeed('http://127.0.0.1:9999/api/updates/tabele/squirrel', 'tabele', { DOKUMENTI_SERVER: 'http://127.0.0.1:8123' }));
  });

  await test('parse: update available (macOS, Windows), up to date, latest missing', () => {
    const r = parse(good());
    assert.deepStrictEqual(r, { ok: true, update: true, latest: '1.0.2', notes: 'Faster.\nFixes printing.', published: '2026-11-25T09:30:00.000Z',
      page: 'https://github.com/omnitaskba/dokumenti/releases/tag/tabele-v1.0.2', download: REL + 'Tabele-1.0.2-universal.dmg', auto: { kind: 'squirrel-mac', feed: FEED } });
    const w = parse(good({ download: REL + 'Tabele-1.0.2-win-x64-setup.exe', auto: { kind: 'installer', url: REL + 'Tabele-1.0.2-win-x64-setup.exe', sha256: 'ab'.repeat(32), size: 90000000 } }), 'win32');
    assert.deepStrictEqual(w.auto, { kind: 'installer', url: REL + 'Tabele-1.0.2-win-x64-setup.exe', sha256: 'ab'.repeat(32), size: 90000000 });
    const w2 = parse(good({ auto: { kind: 'installer', url: REL + 'T.exe', sha256: null, size: null } }), 'win32');
    assert.deepStrictEqual(w2.auto, { kind: 'installer', url: REL + 'T.exe', sha256: null, size: null });
    assert.deepStrictEqual(parse({ status: 200, json: { ok: true, update: false, latest: '1.0.1' } }), { ok: true, update: false, latest: '1.0.1' });
    assert.deepStrictEqual(parse({ status: 200, json: { ok: true, update: false } }), { ok: true, update: false, latest: null });
    assert.strictEqual(parse(good({ auto: null })).auto, null);
  });

  await test('parse: malformed or hostile answers are ignored safely', () => {
    const invalid = [null, {}, { status: 200, json: null }, { status: 200, json: [] }, { status: 200, json: 'x' }, { status: 200, json: { ok: false } },
      { status: 200, json: { ok: true, update: 'yes' } }, { status: 200, json: { ok: true, update: true } }, { status: 200, json: { ok: true, update: true, latest: 42 } },
      { status: 200, json: { ok: true, update: true, latest: 'v1.0.2', download: REL + 'a.dmg' } }, { status: 404, json: { ok: false } }, { status: 400, json: { ok: false, error: 'invalid' } },
      good({ download: 'https://evil.example/Tabele.dmg', page: 'javascript:alert(1)', auto: { kind: 'squirrel-mac', feed: 'https://evil.example/feed' } })];
    for (const r of invalid) assert.deepStrictEqual(parse(r), { ok: false, reason: 'invalid' }, JSON.stringify(r));
    assert.deepStrictEqual(parse({ status: 0, networkError: 'timeout' }), { ok: false, reason: 'network' });
    assert.deepStrictEqual(parse({ status: 429, json: null }), { ok: false, reason: 'rate_limited' });
    for (const s of [500, 502, 503]) assert.deepStrictEqual(parse({ status: s, json: null }), { ok: false, reason: 'server' });
    // bad links dropped one by one; what is left still works
    const r = parse(good({ download: 'https://evil.example/x.dmg', auto: { kind: 'squirrel-mac', feed: 'https://evil.example/feed' } }));
    assert.strictEqual(r.download, null);
    assert.strictEqual(r.auto, null);
    assert.ok(r.page);
    // the wrong kind for the platform, or an installer that is not an .exe, is no auto-update
    assert.strictEqual(parse(good(), 'win32').auto, null);
    assert.strictEqual(parse(good({ auto: { kind: 'installer', url: REL + 'T.exe', sha256: 'ab'.repeat(32), size: 1 } }), 'darwin').auto, null);
    assert.strictEqual(parse(good({ auto: { kind: 'installer', url: REL + 'T.msi', sha256: 'ab'.repeat(32), size: 1 } }), 'win32').auto, null);
    const sloppy = parse(good({ auto: { kind: 'installer', url: REL + 'T.exe', sha256: 'XYZ', size: -5 } }), 'win32').auto;
    assert.deepStrictEqual([sloppy.sha256, sloppy.size], [null, null]);
    // an "update" that is not newer than the running version is no update (a downgrade is never offered)
    assert.deepStrictEqual(parse(good({ latest: '1.0.1' })), { ok: true, update: false, latest: '1.0.1' });
    assert.deepStrictEqual(parse(good({ latest: '0.9.0' })), { ok: true, update: false, latest: '0.9.0' });
    assert.strictEqual(parse(good({ latest: '1.0.2-beta.1' }), 'darwin', '1.0.1').update, true);
    // notes: plain text, control characters removed, capped
    const n = parse(good({ notes: 'a\u0000b\r\nc\u0007<b>x</b>' })).notes;
    assert.strictEqual(n, 'ab\nc<b>x</b>');
    assert.strictEqual([...parse(good({ notes: 'ž'.repeat(5000) })).notes].length, core.NOTES_MAX);
    assert.strictEqual(parse(good({ notes: 7 })).notes, '');
    assert.strictEqual(parse(good({ published: 'yesterday' })).published, null);
  });

  await test('settings: sanitising', () => {
    assert.deepStrictEqual(core.sanitizeState(null), { auto: true, skipped: null, prompted: null });
    assert.deepStrictEqual(core.sanitizeState({ auto: false, skipped: '1.0.2', prompted: { version: '1.0.2', at: 5 } }), { auto: false, skipped: '1.0.2', prompted: { version: '1.0.2', at: 5 } });
    assert.deepStrictEqual(core.sanitizeState({ auto: 'no', skipped: 'v1', prompted: { version: '1.0.2', at: 'x' } }), { auto: true, skipped: null, prompted: null });
    assert.deepStrictEqual(core.sanitizeState([1, 2]), { auto: true, skipped: null, prompted: null });
    const s = core.sanitizeState({ auto: false, extra: 1 });
    assert.deepStrictEqual(core.sanitizeState(s), s);
  });

  await test('prompt policy: skipped version, once per version per day', () => {
    const day = core.PROMPT_AGAIN_MS;
    assert.ok(core.shouldPrompt(null, '1.0.2', 1000));
    assert.ok(!core.shouldPrompt({ skipped: '1.0.2' }, '1.0.2', 1000));
    assert.ok(core.shouldPrompt({ skipped: '1.0.2' }, '1.0.3', 1000));
    const p = { prompted: { version: '1.0.2', at: 1000 } };
    assert.ok(!core.shouldPrompt(p, '1.0.2', 1000 + day - 1));
    assert.ok(core.shouldPrompt(p, '1.0.2', 1000 + day));
    assert.ok(core.shouldPrompt(p, '1.0.3', 2000));
    assert.ok(core.shouldPrompt(p, '1.0.2', 500), 'clock went back: prompt rather than stay silent forever');
  });

  await test('schedule: first check after 20 s, then every 6 h, honours the switch, stop()', async () => {
    let clock = 0;
    const timers = [];
    const setTimer = (fn, ms) => { const t = { at: clock + ms, fn }; timers.push(t); return t; };
    const clearTimer = t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
    const advance = async ms => {
      const end = clock + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        if (!timers.length || timers[0].at > end) break;
        const t = timers.shift();
        clock = t.at;
        await t.fn();
      }
      clock = end;
    };
    const checks = [];
    let on = true;
    const s = core.createScheduler({ check: async () => checks.push(clock), enabled: () => on, setTimer, clearTimer });
    s.start();
    s.start(); // idempotent
    await advance(19999);
    assert.deepStrictEqual(checks, []);
    await advance(1);
    assert.deepStrictEqual(checks, [20000]);
    await advance(core.CHECK_EVERY_MS * 2);
    assert.deepStrictEqual(checks, [20000, 20000 + core.CHECK_EVERY_MS, 20000 + 2 * core.CHECK_EVERY_MS]);
    on = false;
    await advance(core.CHECK_EVERY_MS * 3);
    assert.strictEqual(checks.length, 3, 'switched off: no checks');
    on = true;
    await advance(core.CHECK_EVERY_MS);
    assert.strictEqual(checks.length, 4, 'switched on again: the next tick checks');
    s.stop();
    await advance(core.CHECK_EVERY_MS * 5);
    assert.strictEqual(checks.length, 4);
    assert.strictEqual(timers.length, 0);
    // a failing check does not stop the schedule
    let n = 0;
    const s2 = core.createScheduler({ check: async () => { n++; throw new Error('x'); }, enabled: () => true, setTimer, clearTimer });
    s2.start();
    await advance(20000 + core.CHECK_EVERY_MS);
    assert.strictEqual(n, 2);
    s2.stop();
  });

  await test('macOS signature: Developer ID of the team only; ad-hoc and others fall back to Download…', () => {
    const devId = 'Executable=/Applications/Tabele.app/Contents/MacOS/Tabele\nIdentifier=app.omnitask.Tabele\nFormat=app bundle with Mach-O thin (arm64)\n' +
      'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded\nSignature size=9000\n' +
      'Authority=Developer ID Application: OMNITASK d.o.o. Sarajevo (22FX9VSZ3M)\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\n' +
      'Timestamp=1 Dec 2026\nNotarization Ticket=stapled\nTeamIdentifier=22FX9VSZ3M\n';
    assert.strictEqual(core.signatureKind(devId, '22FX9VSZ3M'), 'developer-id');
    assert.strictEqual(core.signatureKind(devId, 'ZZZZZZZZZZ'), 'other');
    assert.strictEqual(core.signatureKind('Executable=/x\nCodeDirectory v=20400 size=1 flags=0x2(adhoc) hashes=1\nSignature=adhoc\nTeamIdentifier=not set\n'), 'adhoc');
    assert.strictEqual(core.signatureKind('/x: code object is not signed at all'), 'unsigned');
    assert.strictEqual(core.signatureKind('Authority=Apple Development: X (ABCDE12345)\nTeamIdentifier=ABCDE12345\n'), 'other');
    assert.strictEqual(core.signatureKind(''), 'other');
  });

  await test('window state machine and buttons', () => {
    const T = core.transition;
    let s = T(null, { type: 'check' });
    assert.deepStrictEqual(s, { view: 'checking' });
    assert.deepStrictEqual(core.buttons(s), ['close']);
    assert.deepStrictEqual(T(s, { type: 'result', res: { ok: false, reason: 'network' }, current: '1.0.1' }), { view: 'error', reason: 'network' });
    assert.deepStrictEqual(core.buttons(T(s, { type: 'result', res: { ok: false } })), ['ok']);
    assert.deepStrictEqual(T(s, { type: 'result', res: { ok: true, update: false, latest: '1.0.1' }, current: '1.0.1' }), { view: 'uptodate', current: '1.0.1', latest: '1.0.1' });
    const res = parse(good());
    const avail = T(s, { type: 'result', res, current: '1.0.1', canAuto: true });
    assert.strictEqual(avail.view, 'available');
    assert.deepStrictEqual(core.buttons(avail), ['install', 'download', 'later', 'skip']);
    const manual = T(s, { type: 'result', res, current: '1.0.1', canAuto: false });
    assert.deepStrictEqual(core.buttons(manual), ['download', 'later', 'skip']);
    assert.strictEqual(T(manual, { type: 'install' }), manual, 'no install without canAuto');
    const noDl = T(s, { type: 'result', res: { ...res, download: null, page: null }, current: '1.0.1', canAuto: false });
    assert.deepStrictEqual(core.buttons(noDl), ['later', 'skip']);
    assert.strictEqual(T(s, { type: 'result', res: { ...res, download: null }, current: '1.0.1' }).download, res.page, 'page when there is no installer link');
    let d = T(avail, { type: 'install' });
    assert.strictEqual(d.view, 'downloading');
    assert.deepStrictEqual(core.buttons(d), ['hide']);
    d = T(d, { type: 'progress', percent: 42.6 });
    assert.strictEqual(d.percent, 43);
    assert.strictEqual(T(d, { type: 'progress', percent: 500 }).percent, 100);
    assert.strictEqual(T(d, { type: 'check' }), d, 'a check does not interrupt a download');
    assert.strictEqual(T(d, { type: 'result', res: { ok: true, update: false } }), d);
    const ready = T(d, { type: 'downloaded' });
    assert.strictEqual(ready.view, 'ready');
    assert.deepStrictEqual(core.buttons(ready), []);
    const inst = T(ready, { type: 'saving' });
    assert.strictEqual(inst.view, 'installing');
    const def = T(inst, { type: 'saveFailed', errors: ['a.xlsx: disk full'] });
    assert.deepStrictEqual([def.view, def.errors], ['deferred', ['a.xlsx: disk full']]);
    assert.deepStrictEqual(core.buttons(def), ['ok']);
    const f = T(d, { type: 'failed', message: 'Code signature did not pass' });
    assert.strictEqual(f.view, 'failed');
    assert.deepStrictEqual(core.buttons(f), ['download', 'close'], 'failed install offers Download…');
    assert.strictEqual(T(manual, { type: 'downloaded' }), manual);
    assert.strictEqual(T({ view: 'uptodate' }, { type: 'failed' }).view, 'uptodate');
    assert.strictEqual(T(avail, { type: 'nonsense' }), avail);
  });

  // ------------------------------------------------------------------ Windows download
  const payload = Buffer.from('MZ fake installer ' + 'x'.repeat(5000));
  const sha = crypto.createHash('sha256').update(payload).digest('hex');
  const EXE = REL + 'Tabele-1.0.2-win-x64-setup.exe';
  function fakeFetch({ redirects = ['https://objects.githubusercontent.com/github-production-release-asset/1?sig=x'], body = payload, status = 200, length } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, redirect: init.redirect });
      const i = calls.length - 1;
      if (i < redirects.length) return { status: 302, headers: { get: h => (h === 'location' ? redirects[i] : null) } };
      const chunks = [body.subarray(0, 1000), body.subarray(1000)];
      return { status, headers: { get: h => (h === 'content-length' ? String(length !== undefined ? length : body.length) : null) },
        body: (async function* () { for (const c of chunks) yield c; })() };
    };
    return { fetchImpl, calls };
  }
  const leftovers = () => fs.readdirSync(tmpRoot).filter(n => n.startsWith('dokumenti-update-'));

  await test('windows: download follows redirects, reports progress, checks size + sha256', async () => {
    const { fetchImpl, calls } = fakeFetch();
    const progress = [];
    const r = await win.download(EXE, { size: payload.length, sha256: sha }, { fetchImpl, tmpdir: tmpRoot, onProgress: p => progress.push(Math.round(p)) });
    assert.strictEqual(r.sha256, sha);
    assert.strictEqual(r.size, payload.length);
    assert.ok(fs.readFileSync(r.file).equals(payload));
    assert.strictEqual(path.basename(r.file), 'Tabele-1.0.2-win-x64-setup.exe');
    assert.strictEqual(calls[0].url, EXE);
    assert.ok(calls.every(c => c.redirect === 'manual'), 'every hop is checked');
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(progress, [Math.round(1000 / payload.length * 100), 100]);
    fs.rmSync(path.dirname(r.file), { recursive: true, force: true });
  });

  await test('windows: refuses on checksum mismatch, wrong size, missing checksum, bad URLs and redirects; leaves nothing behind', async () => {
    const refuse = async (code, url, exp, f, extra) => {
      await assert.rejects(win.download(url, exp, { fetchImpl: f.fetchImpl, tmpdir: tmpRoot, ...extra }), e => e instanceof win.InstallerError && e.code === code, code);
    };
    await refuse('sha256', EXE, { size: payload.length, sha256: 'f'.repeat(64) }, fakeFetch());
    await refuse('size', EXE, { size: payload.length + 1, sha256: sha }, fakeFetch());
    await refuse('size', EXE, { size: payload.length - 10, sha256: sha }, fakeFetch({ length: 0 }));
    await refuse('sha256', EXE, { size: payload.length, sha256: null }, fakeFetch()); // null sha256 -> Download… only
    await refuse('url', 'https://evil.example/Tabele-setup.exe', { sha256: sha }, fakeFetch());
    await refuse('url', REL + 'Tabele.dmg', { sha256: sha }, fakeFetch());
    await refuse('redirect', EXE, { sha256: sha }, fakeFetch({ redirects: ['http://objects.githubusercontent.com/x'] }));
    await refuse('redirect', EXE, { sha256: sha }, fakeFetch({ redirects: Array(win.MAX_REDIRECTS + 1).fill('https://objects.githubusercontent.com/x') }));
    await refuse('http', EXE, { sha256: sha }, fakeFetch({ status: 404 }));
    const ctrl = new AbortController();
    ctrl.abort();
    await refuse('aborted', EXE, { size: payload.length, sha256: sha }, fakeFetch(), { signal: ctrl.signal });
    assert.deepStrictEqual(leftovers(), [], 'temp folders removed after a refusal');
    // allowUnverified exists for completeness only; the updater never uses it
    const r = await win.download(EXE, { size: null, sha256: null }, { fetchImpl: fakeFetch().fetchImpl, tmpdir: tmpRoot, allowUnverified: true });
    assert.strictEqual(r.sha256, sha);
    fs.rmSync(path.dirname(r.file), { recursive: true, force: true });
  });

  await test('windows: launch detached without a shell, Windows only', () => {
    const calls = [];
    let unref = 0;
    const spawn = (file, args, o) => { calls.push({ file, args, o }); return { unref: () => unref++ }; };
    win.launch('C:\\Users\\a\\AppData\\Local\\Temp\\dokumenti-update-1\\Tabele-1.0.2-win-x64-setup.exe'.replace(/\\/g, '/').replace(/^C:/, ''), { spawn, platform: 'win32' });
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].args, []);
    assert.strictEqual(calls[0].o.detached, true);
    assert.strictEqual(calls[0].o.shell, false);
    assert.strictEqual(calls[0].o.stdio, 'ignore');
    assert.strictEqual(unref, 1);
    assert.throws(() => win.launch('/tmp/x.exe', { spawn, platform: 'darwin' }), /Windows/);
    assert.throws(() => win.launch('relative.exe', { spawn, platform: 'win32' }));
    assert.throws(() => win.launch('/tmp/x.bat', { spawn, platform: 'win32' }));
  });

  // ------------------------------------------------------------------ integration against the local stub
  await test('integration: check URL -> stub -> parse (update, up to date, Windows, 429/503/garbage, squirrel feed)', async () => {
    const stub = await stubServer.start({ latest: '1.0.2' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const ask = async (platform = 'darwin', arch = 'arm64', current = '1.0.1') => core.parseResponse(
        await server.request('GET', core.checkUrl({ app: 'tabele', version: current, platform, arch }, env), undefined, { timeoutMs: 5000 }),
        { app: 'tabele', current, platform }, env);
      const mac = await ask();
      assert.strictEqual(mac.update, true);
      assert.strictEqual(mac.auto.kind, 'squirrel-mac');
      assert.ok(core.isAllowedFeed(mac.auto.feed, 'tabele', env));
      assert.match(mac.download, /Tabele-1\.0\.2-universal\.dmg$/);
      const feed = await server.request('GET', mac.auto.feed, undefined, { timeoutMs: 5000 });
      assert.strictEqual(feed.status, 200);
      assert.match(feed.json.url, /Tabele-1\.0\.2-universal\.zip$/);
      assert.ok(server.isReleaseUrl(feed.json.url));
      const w = await ask('win32', 'x64');
      assert.deepStrictEqual(Object.keys(w.auto), ['kind', 'url', 'sha256', 'size']);
      assert.match(w.download, /-win-x64-setup\.exe$/);
      assert.deepStrictEqual(await ask('darwin', 'arm64', '1.0.2'), { ok: true, update: false, latest: '1.0.2' });
      const noFeed = await server.request('GET', `${stub.base}/api/updates/tabele/squirrel?version=1.0.2&arch=arm64`, undefined, { timeoutMs: 5000 });
      assert.strictEqual(noFeed.status, 204);
      stub.next.updates = 429;
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'rate_limited' });
      stub.next.updates = 503;
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'server' });
      stub.next.updates = 'garbage';
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'invalid' });
      stub.next.updates = 'html';
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'invalid' });
      for (const q of stub.requests.filter(r => r.path === '/api/updates/tabele')) assert.deepStrictEqual(Object.keys(q.query).sort(), ['arch', 'platform', 'version']);
      assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams('version=1.0.1&platform=darwin&arch=arm64&installId=x')), 'installId');
      // nothing listens: network error
      await stub.close();
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'network' });
    } finally { await stub.close(); }
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  for (const r of results) console.log(r);
  console.log(`\nupdate self-test: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
