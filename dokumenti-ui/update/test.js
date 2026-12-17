'use strict';
// Self-test of the shared updater (plain Node, no Electron): `node update/test.js`.
// Versions, check URL, response parsing/validation (malformed answers ignored), URL allow-lists, settings sanitising,
// prompt policy (skip, once per version per day), the schedule (injected clock), the window state machine, the macOS
// signature check, saving before the restart (isDirty re-check), window placement (multi-monitor, fake screen), the
// Windows download (redirects, size, sha256, refusal paths), launch and the cleanup of old downloads, the
// "update was not installed" check after an attempted install, update-main.js under a fake Electron (install
// sequence, where the window opens), strings parity, and an integration run against the local update stub (127.0.0.1).
// Apps run it from their own tests too.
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
    // the Settings hint matches what is sent and kept (count flags, daily totals only); no "nothing is stored" claim
    assert.match(STRINGS.en['settings.hint'], /first check ever and its first check of the day/);
    assert.match(STRINGS.en['settings.hint'], /keeps only daily totals/);
    assert.match(STRINGS.bs['settings.hint'], /prva provjera uopšte i prva provjera tog dana/);
    assert.match(STRINGS.bs['settings.hint'], /samo dnevne zbirne brojke/);
    for (const l of ['en', 'bs']) assert.ok(!/Nothing is stored|ništa ne pohranjuje/i.test(STRINGS[l]['settings.hint']), l);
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
    // the anonymous count flags: appended only when true, value 1, nothing else
    const q = count => new URL(core.checkUrl({ app: 'tekst', version: '1.0.1', platform: 'darwin', arch: 'arm64', count }, ENV)).search;
    assert.strictEqual(q({ first: true, daily: true }), '?version=1.0.1&platform=darwin&arch=arm64&first=1&daily=1');
    assert.strictEqual(q({ first: true, daily: false }), '?version=1.0.1&platform=darwin&arch=arm64&first=1');
    assert.strictEqual(q({ first: false, daily: true }), '?version=1.0.1&platform=darwin&arch=arm64&daily=1');
    for (const c of [undefined, null, {}, { first: false, daily: false }, { first: 1, daily: 'yes' }, { first: 'true' }]) {
      assert.strictEqual(q(c), '?version=1.0.1&platform=darwin&arch=arm64', JSON.stringify(c));
    }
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
    const C0 = { first: false, day: null };
    assert.deepStrictEqual(core.sanitizeState(null), { auto: true, skipped: null, prompted: null, counted: C0 });
    assert.deepStrictEqual(core.sanitizeState({ auto: false, skipped: '1.0.2', prompted: { version: '1.0.2', at: 5 } }), { auto: false, skipped: '1.0.2', prompted: { version: '1.0.2', at: 5 }, counted: C0 },
      'a state saved before counting existed keeps its values');
    assert.deepStrictEqual(core.sanitizeState({ auto: 'no', skipped: 'v1', prompted: { version: '1.0.2', at: 'x' } }), { auto: true, skipped: null, prompted: null, counted: C0 });
    assert.deepStrictEqual(core.sanitizeState([1, 2]), { auto: true, skipped: null, prompted: null, counted: C0 });
    const s = core.sanitizeState({ auto: false, extra: 1 });
    assert.deepStrictEqual(core.sanitizeState(s), s);
    // counted: strictly { first: boolean, day: real 'YYYY-MM-DD' | null }, nothing else kept
    assert.deepStrictEqual(core.sanitizeState({ counted: { first: true, day: '2026-12-01', id: 'x' } }).counted, { first: true, day: '2026-12-01' });
    for (const bad of [null, 'x', [], { first: 'yes', day: '2026-12-1' }, { first: 1, day: '2026-02-30' }, { day: '2026-12-01T00:00:00Z' }, { day: 20261201 }, { day: ' 2026-12-01' }]) {
      const c = core.sanitizeState({ counted: bad }).counted;
      assert.strictEqual(c.first, false, JSON.stringify(bad));
      assert.strictEqual(c.day, null, JSON.stringify(bad));
    }
    assert.deepStrictEqual(core.sanitizeState({ counted: { first: true, day: '2024-02-29' } }).counted, { first: true, day: '2024-02-29' });
  });

  await test('counting: first until answered, daily once per UTC day; state only moves after a valid answer', () => {
    const t = Date.parse('2026-12-01T23:59:59.000Z');
    assert.strictEqual(core.utcDay(t), '2026-12-01');
    assert.strictEqual(core.utcDay(t + 1000), '2026-12-02');
    assert.strictEqual(core.utcDay(NaN), null);
    // a fresh install: both
    assert.deepStrictEqual(core.countFlags(null, t), { first: true, daily: true });
    const after = core.countedAfter(null, t);
    assert.deepStrictEqual(after, { first: true, day: '2026-12-01' });
    // the same UTC day: nothing
    assert.deepStrictEqual(core.countFlags({ counted: after }, t - 20 * 3600 * 1000), { first: false, daily: false });
    // the next UTC day (one second later): daily only
    assert.deepStrictEqual(core.countFlags({ counted: after }, t + 1000), { first: false, daily: true });
    assert.deepStrictEqual(core.countedAfter({ counted: after }, t + 1000), { first: true, day: '2026-12-02' });
    // clock went back a day: a different day is a different day
    assert.deepStrictEqual(core.countFlags({ counted: after }, t - 2 * 86400 * 1000), { first: false, daily: true });
    // counted on a day but first never answered (cannot happen, but sanitised states are independent)
    assert.deepStrictEqual(core.countFlags({ counted: { first: false, day: '2026-12-01' } }, t), { first: true, daily: false });
    // a broken clock: never daily, and countedAfter keeps the old day
    assert.deepStrictEqual(core.countFlags({ counted: after }, NaN), { first: false, daily: false });
    assert.deepStrictEqual(core.countedAfter({ counted: after }, NaN), { first: true, day: '2026-12-01' });
    // the flags fit checkUrl's `count`
    const u = new URL(core.checkUrl({ app: 'tabele', version: '1.0.1', platform: 'darwin', arch: 'arm64', count: core.countFlags(null, t) }, ENV));
    assert.strictEqual(u.search, '?version=1.0.1&platform=darwin&arch=arm64&first=1&daily=1');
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

  // ------------------------------------------------------------------ saving before the restart
  function saveRun({ saves = [], dirty = [], withDirty = true }) {
    const log = [];
    let si = 0, di = 0;
    const saveAll = async () => { log.push('save'); const r = saves[si++]; if (r instanceof Error) throw r; return r === undefined ? { errors: [] } : r; };
    const isDirty = () => { log.push('dirty'); const d = dirty[di++]; if (d instanceof Error) throw d; return d; };
    return core.saveForRestart({ saveAll, isDirty: withDirty ? isDirty : undefined }).then(r => ({ r, log }));
  }

  await test('save before restart: without isDirty one save as before; clean after the save -> restart', async () => {
    let x = await saveRun({ withDirty: false });
    assert.deepStrictEqual([x.r, x.log], [{ ok: true }, ['save']]);
    x = await saveRun({ withDirty: false, saves: [{ errors: ['a.xlsx: disk full'] }] });
    assert.deepStrictEqual(x.r, { ok: false, errors: ['a.xlsx: disk full'], edited: false });
    x = await saveRun({ dirty: [false] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: true }, ['save', 'dirty']]);
    x = await saveRun({ dirty: [Promise.resolve(false)] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: true }, ['save', 'dirty']], 'isDirty may return a promise');
  });

  await test('save before restart: edited during the save -> saved again; still edited or a save fails -> no restart', async () => {
    let x = await saveRun({ dirty: [true, false] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: true }, ['save', 'dirty', 'save', 'dirty']]);
    x = await saveRun({ dirty: [true, Promise.resolve(true)] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: false, errors: [], edited: true }, ['save', 'dirty', 'save', 'dirty']]);
    x = await saveRun({ dirty: [true], saves: [undefined, { errors: ['b.docx: locked'] }] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: false, errors: ['b.docx: locked'], edited: false }, ['save', 'dirty', 'save']]);
    x = await saveRun({ saves: [{ errors: ['x'] }], dirty: [false] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: false, errors: ['x'], edited: false }, ['save']], 'a failed first save never asks isDirty');
    x = await saveRun({ saves: [new Error('boom')] });
    assert.deepStrictEqual(x.r, { ok: false, errors: ['boom'], edited: false });
    x = await saveRun({ saves: [null] });
    assert.deepStrictEqual(x.r, { ok: false, errors: ['save failed'], edited: false });
    // a check that throws counts as dirty
    x = await saveRun({ dirty: [new Error('renderer gone'), false] });
    assert.deepStrictEqual([x.r, x.log], [{ ok: true }, ['save', 'dirty', 'save', 'dirty']]);
    x = await saveRun({ dirty: [new Error('a'), Promise.reject(new Error('b'))] });
    assert.deepStrictEqual(x.r, { ok: false, errors: [], edited: true });
  });

  // ------------------------------------------------------------------ window placement
  // primary 1920x1080 (menu bar 25), a 2560x1440 monitor to its left and above (negative coordinates, taskbar 40)
  const PRIMARY = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 } };
  const LEFT = { id: 2, bounds: { x: -2560, y: -200, width: 2560, height: 1440 }, workArea: { x: -2560, y: -200, width: 2560, height: 1400 } };
  const SIZE = { width: 480, height: 300 };
  function fakeScreen(displays = [PRIMARY, LEFT], cursor = { x: 10, y: 10 }) {
    const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const dist = (d, p) => Math.hypot(d.bounds.x + d.bounds.width / 2 - p.x, d.bounds.y + d.bounds.height / 2 - p.y);
    return {
      getPrimaryDisplay: () => displays[0],
      getCursorScreenPoint: () => cursor,
      getDisplayNearestPoint: p => displays.find(d => overlap(d.bounds, { x: p.x, y: p.y, width: 1, height: 1 })) || [...displays].sort((a, b) => dist(a, p) - dist(b, p))[0],
      getDisplayMatching: r => [...displays].sort((a, b) => overlap(b.bounds, r) - overlap(a.bounds, r) || dist(a, { x: r.x + r.width / 2, y: r.y + r.height / 2 }) - dist(b, { x: r.x + r.width / 2, y: r.y + r.height / 2 }))[0],
    };
  }
  function fakeWin(bounds, { minimized = false, normal = null } = {}) {
    const w = { b: { ...bounds }, moves: [], destroyed: false };
    w.getBounds = () => ({ ...w.b });
    w.getNormalBounds = () => ({ ...(normal || w.b) });
    w.isMinimized = () => minimized;
    w.isDestroyed = () => w.destroyed;
    w.setPosition = (x, y) => { w.moves.push([x, y]); w.b.x = x; w.b.y = y; };
    return w;
  }

  await test('placement: centred over the anchor on its display, multi-monitor and negative coordinates', () => {
    const P = core.placeWindow;
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: 100, y: 100, width: 1200, height: 800 }, workArea: PRIMARY.workArea }), { x: 460, y: 350 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: -2000, y: 100, width: 1200, height: 800 }, workArea: LEFT.workArea }), { x: -1640, y: 350 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: -2500, y: -150, width: 900, height: 500 }, workArea: LEFT.workArea }), { x: -2290, y: -50 });
  });

  await test('placement: anchor partly off-screen -> kept inside the work area; too large -> top-left on screen', () => {
    const P = core.placeWindow;
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: -3000, y: -500, width: 800, height: 600 }, workArea: LEFT.workArea }), { x: -2560, y: -200 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: 1700, y: 900, width: 600, height: 400 }, workArea: PRIMARY.workArea }), { x: 1440, y: 780 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: 300, y: -40, width: 400, height: 100 }, workArea: PRIMARY.workArea }), { x: 260, y: 25 }, 'never under the menu bar');
    assert.deepStrictEqual(P({ size: { width: 3000, height: 2000 }, anchorBounds: { x: 0, y: 0, width: 100, height: 100 }, workArea: PRIMARY.workArea }), { x: 0, y: 25 });
  });

  await test('placement: no (or a broken) anchor -> centred in the work area', () => {
    const P = core.placeWindow;
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: null, workArea: PRIMARY.workArea }), { x: 720, y: 403 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: 5, y: 5, width: 0, height: 10 }, workArea: PRIMARY.workArea }), { x: 720, y: 403 });
    assert.deepStrictEqual(P({ size: SIZE, anchorBounds: { x: NaN, y: 0, width: 10, height: 10 }, workArea: LEFT.workArea }), { x: -1520, y: 350 });
    for (const v of Object.values(P({ size: { width: 481, height: 301 }, anchorBounds: { x: 0.5, y: 0.5, width: 101, height: 33 }, workArea: PRIMARY.workArea }))) assert.ok(Number.isInteger(v));
  });

  await test('placement (Electron side, fake screen): anchor window, minimised anchor, no anchor, re-open, resize', () => {
    const scr = fakeScreen();
    // a new window (Electron put it on the primary display) over a document window on the left monitor
    let w = fakeWin({ x: 720, y: 390, width: 480, height: 300 });
    core.positionWindow(w, fakeWin({ x: -2000, y: 100, width: 1200, height: 800 }), scr);
    assert.deepStrictEqual(w.moves, [[-1640, 350]]);
    // minimised anchor: its normal bounds, not Windows' -32000 parking position
    w = fakeWin({ x: 0, y: 0, width: 480, height: 300 });
    core.positionWindow(w, fakeWin({ x: -32000, y: -32000, width: 160, height: 28 }, { minimized: true, normal: { x: -2000, y: 100, width: 1200, height: 800 } }), scr);
    assert.deepStrictEqual(w.moves, [[-1640, 350]]);
    // no app window: the display under the cursor
    w = fakeWin({ x: 0, y: 0, width: 480, height: 300 });
    core.positionWindow(w, null, fakeScreen(undefined, { x: -100, y: 500 }));
    assert.deepStrictEqual(w.moves, [[-1520, 350]]);
    w = fakeWin({ x: 0, y: 0, width: 480, height: 300 });
    core.positionWindow(w, null, scr);
    assert.deepStrictEqual(w.b, { x: 720, y: 403, width: 480, height: 300 });
    // a destroyed anchor counts as none
    const dead = fakeWin({ x: -2000, y: 100, width: 1200, height: 800 });
    dead.destroyed = true;
    w = fakeWin({ x: 0, y: 0, width: 480, height: 300 });
    core.positionWindow(w, dead, scr);
    assert.deepStrictEqual([w.b.x, w.b.y], [720, 403]);
    // already open: moved to the anchor's display; on the same display it stays where the user put it
    w = fakeWin({ x: 100, y: 600, width: 480, height: 300 });
    core.bringToAnchor(w, fakeWin({ x: -2000, y: 100, width: 1200, height: 800 }), scr);
    assert.deepStrictEqual(w.moves, [[-1640, 350]]);
    w = fakeWin({ x: 100, y: 600, width: 480, height: 300 });
    core.bringToAnchor(w, fakeWin({ x: 1000, y: 100, width: 800, height: 600 }), scr);
    assert.deepStrictEqual(w.moves, [], 'same display: not moved');
    w = fakeWin({ x: 1800, y: 600, width: 480, height: 300 });
    core.bringToAnchor(w, null, scr);
    assert.deepStrictEqual(w.moves, [[1440, 600]], 'same display: only pulled back on screen');
    // grows around its centre, stays on its display
    w = fakeWin({ x: 720, y: 403, width: 480, height: 500 });
    core.resizeKeepingCentre(w, { x: 720, y: 403, width: 480, height: 300 }, scr);
    assert.deepStrictEqual(w.moves, [[720, 303]]);
    w = fakeWin({ x: 720, y: 900, width: 480, height: 500 });
    core.resizeKeepingCentre(w, { x: 720, y: 900, width: 480, height: 150 }, scr);
    assert.deepStrictEqual(w.moves, [[720, 580]]);
    // a broken screen never throws
    assert.strictEqual(core.positionWindow(fakeWin({ x: 0, y: 0, width: 1, height: 1 }), null, {}), null);
  });

  // ------------------------------------------------------------------ update-main.js with a fake Electron
  // The main-process module loaded the way the apps load it (generated/: update-main.js next to update-core.js,
  // win-installer.js, update-strings.json and support-server.js), Electron, the server request and the installer faked.
  function loadMain() {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'gen-'));
    for (const f of ['update-main.js', 'update-core.js', 'win-installer.js', 'update-strings.json']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
    fs.copyFileSync(path.join(__dirname, '..', 'support', 'support-server.js'), path.join(dir, 'support-server.js'));
    const log = [];
    const handlers = {};
    const quitHandlers = [];
    let focused = null;
    const all = [];
    class FakeBrowserWindow {
      constructor(o) {
        this.o = o; this.destroyed = false; this.shown = null; this.ev = {}; this.moves = [];
        this.b = { x: 720, y: 390, width: o.width, height: o.height + 28 };
        this.webContents = { send: () => {}, isLoading: () => false };
        all.push(this);
        log.push('window');
      }
      getBounds() { return { ...this.b }; }
      setPosition(x, y) { this.moves.push([x, y]); this.b.x = x; this.b.y = y; }
      isDestroyed() { return this.destroyed; }
      isMinimized() { return false; }
      isVisible() { return true; }
      removeMenu() {}
      loadFile() {}
      once(ev, fn) { this.ev[ev] = fn; }
      on(ev, fn) { this.ev[ev] = fn; }
      show() { this.shown = 'show'; }
      showInactive() { this.shown = 'inactive'; }
      focus() { this.shown = 'focus'; }
      setTitle() {}
      close() { this.destroyed = true; if (this.ev.closed) this.ev.closed(); }
      static getFocusedWindow() { return focused; }
      static getAllWindows() { return all.filter(w => !w.destroyed); }
      static fromWebContents(wc) { return all.find(w => w.webContents === wc) || null; }
    }
    const docWin = fakeWin({ x: -2000, y: 100, width: 1200, height: 800 });
    docWin.isVisible = () => true;
    const electron = {
      app: { getName: () => 'Tabele', getVersion: () => '1.0.1', isPackaged: true, once: (ev, fn) => { if (ev === 'will-quit') quitHandlers.push(fn); },
        quit: () => { log.push('quit'); quitHandlers.splice(0).forEach(f => f()); } },
      autoUpdater: { on() {}, setFeedURL() {}, checkForUpdates() {}, quitAndInstall() { log.push('quitAndInstall'); } },
      BrowserWindow: FakeBrowserWindow,
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: (ch, fn) => { handlers[ch] = fn; } },
      shell: { openExternal() {} },
      screen: fakeScreen(),
    };
    const Module = require('module');
    const origLoad = Module._load;
    Module._load = function (req, ...rest) { return req === 'electron' ? electron : origLoad.call(this, req, ...rest); };
    let createUpdater, srv, wi;
    try {
      createUpdater = require(path.join(dir, 'update-main.js'));
      srv = require(path.join(dir, 'support-server.js'));
      wi = require(path.join(dir, 'win-installer.js'));
    } finally { Module._load = origLoad; }
    const exe = REL + 'Tabele-1.0.2-win-x64-setup.exe';
    srv.request = async () => ({ status: 200, json: { ok: true, update: true, latest: '1.0.2', notes: '', page: null, download: exe,
      auto: { kind: 'installer', url: exe, sha256: 'ab'.repeat(32), size: 1000 } } });
    wi.download = async () => { log.push('download'); return { file: '/tmp/x/Tabele-1.0.2-win-x64-setup.exe' }; };
    wi.launch = () => log.push('launch');
    return { createUpdater, log, handlers, electron, docWin, all, srv, wi, setFocused: w => { focused = w; } };
  }
  async function installRun({ saves = [], dirty, platform = 'win32' } = {}) {
    const h = loadMain();
    let si = 0, di = 0;
    let store = null;
    const opts = {
      app: 'tabele', pkg: { productName: 'Tabele' }, platform, env: { DOKUMENTI_SERVER: '' },
      settings: { get: () => store, set: s => { store = s; } },
      saveAll: async () => { h.log.push('save'); return saves[si++] || { errors: [] }; },
      prepareQuit: () => h.log.push('prepareQuit'),
    };
    if (dirty) opts.isDirty = () => { h.log.push('dirty'); return dirty[di++]; };
    const u = h.createUpdater(opts);
    h.setFocused(h.docWin);
    await u.checkNow();
    assert.strictEqual(u.state().view, 'available');
    assert.ok(u.state().canAuto);
    h.log.length = 0;
    await u.install();
    return { h, u };
  }

  await test('update-main: Install and Restart (Windows) re-checks isDirty right before the quit; edited again -> later', async () => {
    let { h, u } = await installRun();
    assert.deepStrictEqual(h.log, ['download', 'save', 'prepareQuit', 'quit', 'launch'], 'without isDirty: as before');
    ({ h, u } = await installRun({ dirty: [false] }));
    assert.deepStrictEqual(h.log, ['download', 'save', 'dirty', 'prepareQuit', 'quit', 'launch']);
    ({ h, u } = await installRun({ dirty: [true, false] }));
    assert.deepStrictEqual(h.log, ['download', 'save', 'dirty', 'save', 'dirty', 'prepareQuit', 'quit', 'launch']);
    ({ h, u } = await installRun({ dirty: [true, true] }));
    assert.deepStrictEqual(h.log, ['download', 'save', 'dirty', 'save', 'dirty'], 'still edited: no prepareQuit, no quit, no installer');
    assert.deepStrictEqual([u.state().view, u.state().errors], ['deferred', [u.t('deferred.edited')]]);
    assert.ok(u.windows.update && !u.windows.update.isDestroyed(), 'the "installed later" window is shown');
    ({ h, u } = await installRun({ dirty: [true], saves: [null, { errors: ['a.xlsx: disk full'] }] }));
    assert.deepStrictEqual(h.log, ['download', 'save', 'dirty', 'save']);
    assert.deepStrictEqual([u.state().view, u.state().errors], ['deferred', ['a.xlsx: disk full']]);
  });

  await test('update-main: the window opens over the app window on its display (manual, menu, Settings, automatic)', async () => {
    const h = loadMain();
    let store = null;
    const u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' },
      settings: { get: () => store, set: s => { store = s; } }, saveAll: async () => ({ errors: [] }) });
    // menu item: Electron passes the focused window
    await u.menuItem().click({}, h.docWin);
    let w = u.windows.update;
    assert.deepStrictEqual(w.moves, [[-1640, 376]], 'centred over the document window on the left monitor');
    w.ev['ready-to-show']();
    assert.strictEqual(w.shown, 'show', 'a manual check comes to the front');
    // asked again from a window on the primary display: the open window moves there, no second window
    const other = fakeWin({ x: 200, y: 200, width: 1000, height: 700 });
    other.isVisible = () => true;
    await u.checkNow(other);
    assert.strictEqual(u.windows.update, w);
    assert.strictEqual(h.all.length, 1);
    assert.deepStrictEqual(w.moves[w.moves.length - 1], [460, 426]);
    assert.strictEqual(w.shown, 'focus');
    // fit: grows around its centre
    const before = w.getBounds();
    w.setContentSize = (cw, ch) => { w.b.height = ch + 28; };
    h.handlers['update:fit']({ sender: w.webContents }, before.height - 28 + 100);
    assert.deepStrictEqual([w.b.x, w.b.y], [460, 376]);
    w.close();
    // Settings "Check Now": over the Settings window that asked
    const settingsWin = new h.electron.BrowserWindow({ width: 600, height: 400 });
    settingsWin.setPosition(-1200, 300);
    h.handlers['update:check-now']({ sender: settingsWin.webContents });
    await new Promise(r => setImmediate(r));
    w = u.windows.update;
    assert.notStrictEqual(w, settingsWin);
    assert.deepStrictEqual(w.moves, [[-1140, 390]]);
    w.close();
    // automatic prompt: over the document window (afterLaunch's getter), never focused
    u.afterLaunch(() => h.docWin);
    u.scheduler.stop();
    u.setSettings({ auto: true, skipped: null, prompted: null });
    h.setFocused(null);
    const r = await u.autoCheck({ now: 1e12 });
    assert.ok(r.shown, JSON.stringify(r));
    w = u.windows.update;
    assert.deepStrictEqual(w.moves, [[-1640, 376]]);
    w.ev['ready-to-show']();
    assert.strictEqual(w.shown, 'inactive', 'an automatic prompt never takes the focus');
    w.close();
  });

  await test('update-main: count flags on automatic and manual checks, marked as sent only after a valid answer', async () => {
    const h = loadMain();
    let store = null, now = Date.parse('2026-12-01T10:00:00Z');
    const urls = [];
    const UPTODATE = { status: 200, json: { ok: true, update: false, latest: '1.0.1' } };
    let answer = UPTODATE;
    h.srv.request = async (method, url) => { urls.push(url); return answer; };
    const u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' }, clock: () => now,
      settings: { get: () => store, set: s => { store = s; } }, saveAll: async () => ({ errors: [] }) });
    const sent = () => { const q = new URL(urls[urls.length - 1]).searchParams; assert.strictEqual(q.get('lang'), 'en', 'the UI language goes with every check'); return [...q.keys()].filter(k => !['version', 'platform', 'arch', 'lang'].includes(k)).map(k => k + '=' + q.get(k)).join('&'); };
    const C0 = { first: false, day: null };
    // failed checks (network, 503, 429, malformed, HTML) change nothing: the flags go again next time
    for (const bad of [{ status: 0 }, { status: 503 }, { status: 429 }, { status: 200, json: { ok: true, update: 'yes' } }, { status: 200, json: null }]) {
      answer = bad;
      await u.autoCheck();
      assert.strictEqual(sent(), 'first=1&daily=1', JSON.stringify(bad));
      assert.deepStrictEqual(u.settingsState().counted, C0, JSON.stringify(bad));
    }
    answer = { status: 503 };
    await u.checkNow();
    assert.strictEqual(sent(), 'first=1&daily=1');
    assert.deepStrictEqual(u.settingsState().counted, C0, 'a failed manual check changes nothing either');
    u.windows.update.close();
    // a valid answer (up to date): counted
    answer = UPTODATE;
    await u.autoCheck();
    assert.strictEqual(sent(), 'first=1&daily=1');
    assert.deepStrictEqual(u.settingsState().counted, { first: true, day: '2026-12-01' });
    // later the same UTC day, automatic or manual: nothing
    now += 6 * 3600 * 1000;
    await u.autoCheck();
    assert.strictEqual(sent(), '');
    await u.checkNow();
    assert.strictEqual(sent(), '');
    u.windows.update.close();
    // the next UTC day, a manual check with an update: daily only, then marked
    now = Date.parse('2026-12-02T00:00:01Z');
    answer = { status: 200, json: { ok: true, update: true, latest: '1.0.2', notes: '', page: null, download: REL + 'Tabele-1.0.2-win-x64-setup.exe', auto: null } };
    await u.checkNow();
    assert.strictEqual(u.state().view, 'available');
    assert.strictEqual(sent(), 'daily=1');
    assert.deepStrictEqual(u.settingsState().counted, { first: true, day: '2026-12-02' });
    u.windows.update.close();
    // the other settings are untouched by counting
    assert.strictEqual(u.settingsState().auto, true);
    // switched off: no request at all, so nothing counted
    u.setSettings({ auto: false });
    const n = urls.length;
    now = Date.parse('2026-12-03T08:00:00Z');
    await u.autoCheck();
    assert.strictEqual(urls.length, n);
    assert.deepStrictEqual(u.settingsState().counted, { first: true, day: '2026-12-02' });
    // every URL: only version/platform/arch/lang and the two flags with value 1
    for (const url of urls) {
      const q = new URL(url).searchParams;
      assert.ok([...q.keys()].every(k => ['version', 'platform', 'arch', 'lang', 'first', 'daily'].includes(k)), url);
      assert.ok(['first', 'daily'].every(k => !q.has(k) || q.get(k) === '1'), url);
    }
  });

  await test('store: isStoreCopy for process.windowsStore === true on Windows and process.mas === true on macOS only', () => {
    assert.strictEqual(core.isStoreCopy({ platform: 'win32', windowsStore: true }), true);
    assert.strictEqual(core.storeKind({ platform: 'win32', windowsStore: true }), 'microsoft');
    // the Mac App Store build of Electron (the MAS variant) sets process.mas = true
    assert.strictEqual(core.isStoreCopy({ platform: 'darwin', mas: true }), true);
    assert.strictEqual(core.storeKind({ platform: 'darwin', mas: true }), 'mac');
    for (const p of [{ platform: 'win32' }, { platform: 'win32', windowsStore: false }, { platform: 'win32', windowsStore: 'true' },
      { platform: 'win32', windowsStore: 1 }, { platform: 'darwin', windowsStore: true }, { platform: 'win32', mas: true },
      { platform: 'darwin' }, { platform: 'darwin', mas: false }, { platform: 'darwin', mas: 'true' }, { platform: 'darwin', mas: 1 },
      { platform: 'linux', mas: true }, {}, null, undefined]) {
      assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
      assert.strictEqual(core.storeKind(p), null, JSON.stringify(p));
    }
    // this test run itself (plain Node on the Mac or Windows): never a Store copy
    assert.strictEqual(core.isStoreCopy(), false);
  });

  for (const [platform, proc] of [['win32', { platform: 'win32', windowsStore: true }], ['darwin', { platform: 'darwin', mas: true }]]) await test(`update-main: a Store copy (${JSON.stringify(proc)}) has no updater (no request, no count flags, no window, no menu item, nothing after launch)`, async () => {
    const h = loadMain();
    let store = { auto: true, skipped: null, prompted: null, counted: { first: false, day: null },
      pending: { from: '1.0.1', to: '1.0.2', at: Date.parse('2026-12-02T10:00:00Z') } };
    const before = JSON.stringify(store);
    const urls = [];
    h.srv.request = async (method, url) => { urls.push(url); return { status: 200, json: { ok: true, update: false, latest: '1.0.1' } }; };
    let cleaned = 0;
    h.wi.cleanupDownloads = () => { cleaned++; return []; };
    const timers = [];
    const origSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms) => { timers.push(ms); return { unref() {} }; };
    let u;
    try {
      u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform, proc,
        env: { DOKUMENTI_SERVER: '' }, clock: () => Date.parse('2026-12-02T11:00:00Z'),
        settings: { get: () => store, set: s => { store = s; } }, saveAll: async () => ({ errors: [] }) });
      h.setFocused(h.docWin);
      assert.strictEqual(u.store, true);
      assert.strictEqual(u.menuItem(), null);
      u.afterLaunch(() => h.docWin);
    } finally { global.setTimeout = origSetTimeout; }
    assert.deepStrictEqual(timers, [], 'no first check, no cleanup timer');
    assert.strictEqual(u.scheduler.active(), false, 'the schedule never starts');
    assert.deepStrictEqual(await u.autoCheck(), { shown: false, reason: 'store' });
    await u.checkNow(h.docWin);
    assert.strictEqual(await u.install(), false);
    assert.strictEqual(u.reportInstallOutcome(), 'none', 'no "update was not installed" check');
    assert.deepStrictEqual(u.cleanupDownloads(), []);
    // the renderer's channels: Check Now does nothing, the switch changes nothing, Settings learns it is a Store copy
    assert.strictEqual(await h.handlers['update:check-now']({ sender: {} }), false);
    const info = h.handlers['update:settings:get']();
    assert.strictEqual(info.store, true);
    h.handlers['update:settings:set']({}, false);
    const ev = {};
    h.handlers['update:in-app'](ev);
    assert.strictEqual(ev.returnValue, false);
    assert.deepStrictEqual(urls, [], 'no request at all');
    assert.strictEqual(cleaned, 0, 'no cleanup of installer downloads');
    assert.strictEqual(u.windows.update, null, 'no update window');
    assert.strictEqual(h.all.length, 0);
    assert.strictEqual(JSON.stringify(store), before, 'settings untouched (no count flags, pending kept as is)');
  });

  await test('update-main: outside the Store (Mac, setup.exe, zip) the updater is as before', async () => {
    for (const proc of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }, { platform: 'win32' }, { platform: 'win32', windowsStore: false }]) {
      const h = loadMain();
      let store = null;
      const urls = [];
      h.srv.request = async (method, url) => { urls.push(url); return { status: 200, json: { ok: true, update: false, latest: '1.0.1' } }; };
      const u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: proc.platform, proc, env: { DOKUMENTI_SERVER: '' },
        settings: { get: () => store, set: s => { store = s; } }, saveAll: async () => ({ errors: [] }) });
      h.setFocused(h.docWin);
      assert.strictEqual(u.store, false);
      assert.strictEqual(u.menuItem().id, 'checkForUpdates');
      assert.strictEqual(h.handlers['update:settings:get']().store, false);
      const ev = {};
      h.handlers['update:in-app'](ev);
      assert.strictEqual(ev.returnValue, true);
      await u.checkNow(h.docWin);
      assert.strictEqual(urls.length, 1, JSON.stringify(proc));
      assert.ok(u.windows.update, 'the window shows the result');
      u.windows.update.close();
    }
  });

  await test('check URL: the UI language (lang=en|bs) only when given', () => {
    const q = lang => new URL(core.checkUrl({ app: 'tabele', version: '1.0.1', platform: 'win32', arch: 'x64', lang }, ENV)).searchParams;
    assert.strictEqual(q(undefined).has('lang'), false);
    assert.strictEqual(q('bs').get('lang'), 'bs');
    assert.strictEqual(q('en').get('lang'), 'en');
    assert.strictEqual(q('de').get('lang'), 'en');
    assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams('version=1.0.1&platform=win32&arch=x64&lang=bs')), null);
    assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams('version=1.0.1&platform=win32&arch=x64&lang=de')), 'lang');
    assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams('version=1.0.1&arch=x64&lang=bs'), { squirrel: true }), 'lang');
  });

  await test('installOutcome: failed only when still exactly the old version, once, within a week', () => {
    const at = Date.parse('2026-12-02T10:00:00Z');
    const st = { pending: { from: '1.0.3', to: '1.0.4', at } };
    assert.strictEqual(core.installOutcome(null, '1.0.3', at), 'none');
    assert.strictEqual(core.installOutcome({ auto: true }, '1.0.3', at), 'none', 'never attempted (e.g. "Later", or the save failed)');
    assert.strictEqual(core.installOutcome(st, '1.0.4', at + 5000), 'installed');
    assert.strictEqual(core.installOutcome(st, '1.0.5', at + 5000), 'installed');
    assert.strictEqual(core.installOutcome(st, '1.0.3', at + 5000), 'failed');
    assert.strictEqual(core.installOutcome(st, '1.0.3', at + core.PENDING_MAX_MS + 1), 'clear', 'too old');
    assert.strictEqual(core.installOutcome(st, '1.0.3', at - 1), 'clear', 'clock went back');
    assert.strictEqual(core.installOutcome(st, '1.0.2', at + 5000), 'clear', 'another version');
    for (const bad of [{ from: '1.0.3', to: 'x', at }, { from: '1.0.3', to: '1.0.4' }, { from: 3, to: '1.0.4', at }, 'x', []]) {
      assert.ok(!('pending' in core.sanitizeState({ pending: bad })), JSON.stringify(bad));
      assert.strictEqual(core.installOutcome({ pending: bad }, '1.0.3', at), 'none', JSON.stringify(bad));
    }
    assert.deepStrictEqual(core.sanitizeState({ pending: { from: '1.0.3', to: '1.0.4', at, x: 1 } }).pending, { from: '1.0.3', to: '1.0.4', at });
  });

  await test('state machine: "not installed" view with Later and Try Again', () => {
    const st = core.transition({ view: 'idle' }, { type: 'notInstalled', current: '1.0.3', latest: '1.0.4' });
    assert.deepStrictEqual(st, { view: 'notinstalled', current: '1.0.3', latest: '1.0.4' });
    assert.deepStrictEqual(core.buttons(st), ['later', 'retry']);
    assert.strictEqual(core.transition(st, { type: 'check' }).view, 'checking');
    const busy = { view: 'downloading', percent: 5 };
    assert.strictEqual(core.transition(busy, { type: 'notInstalled', current: '1.0.3', latest: '1.0.4' }), busy);
    assert.deepStrictEqual(core.transition({ view: 'idle' }, { type: 'notInstalled', current: 'x', latest: '1.0.4' }), { view: 'idle' });
    for (const l of ['en', 'bs']) for (const k of ['notinstalled.title', 'notinstalled.text', 'button.retry']) assert.ok(STRINGS[l][k], l + ' ' + k);
  });

  await test('update-main: an attempted Windows install is remembered; next start: not installed -> message once, installed -> nothing', async () => {
    const h = loadMain();
    let store = null, now = Date.parse('2026-12-02T10:00:00Z');
    const mk = () => h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' }, clock: () => now,
      settings: { get: () => store, set: v => { store = v; } }, saveAll: async () => ({ errors: [] }), prepareQuit: () => {} });
    // "Later": nothing remembered
    let u = mk();
    h.setFocused(h.docWin);
    await u.checkNow();
    h.handlers['update:action']({ sender: u.windows.update.webContents }, 'later');
    assert.strictEqual(u.settingsState().pending, undefined);
    assert.strictEqual(u.reportInstallOutcome(), 'none');
    // Install and Restart: remembered right before the quit, the installer is started in will-quit
    await u.checkNow();
    assert.strictEqual(await u.install(), true);
    assert.deepStrictEqual(store.pending, { from: '1.0.1', to: '1.0.2', at: now });
    assert.deepStrictEqual(h.log.slice(-3), ['download', 'quit', 'launch']);
    // the next start, still 1.0.1 (the installer gave up): the message, once, without taking the focus
    now += 60 * 1000;
    u = mk();
    h.setFocused(h.docWin);
    assert.strictEqual(u.reportInstallOutcome(), 'failed');
    assert.ok(!('pending' in store), 'cleared: shown only once');
    assert.deepStrictEqual(u.state(), { view: 'notinstalled', current: '1.0.1', latest: '1.0.2' });
    const w = u.windows.update;
    assert.ok(w && !w.isDestroyed());
    w.ev['ready-to-show']();
    assert.strictEqual(w.shown, 'inactive');
    const info = h.handlers['update:info']({ sender: w.webContents });
    assert.strictEqual(info.s['notinstalled.title'], 'The update was not installed');
    assert.deepStrictEqual(info.buttons, ['later', 'retry']);
    // Try Again: a manual check in the same window, which offers the update again
    await h.handlers['update:action']({ sender: w.webContents }, 'retry');
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(u.state().view, 'available');
    assert.strictEqual(u.windows.update, w);
    w.close();
    // the start after that: nothing
    u = mk();
    assert.strictEqual(u.reportInstallOutcome(), 'none');
    assert.strictEqual(u.windows.update, null);
    // a successful update: the new version runs -> no message, cleared
    store = { ...store, pending: { from: '1.0.0', to: '1.0.1', at: now } };
    u = mk();
    assert.strictEqual(u.reportInstallOutcome(), 'installed');
    assert.ok(!('pending' in store));
    assert.strictEqual(u.windows.update, null);
  });

  await test('update-main: a failed save (postponed install) remembers nothing', async () => {
    const h = loadMain();
    let store = null;
    const u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' },
      settings: { get: () => store, set: v => { store = v; } }, saveAll: async () => ({ errors: ['a.xlsx: disk full'] }) });
    h.setFocused(h.docWin);
    await u.checkNow();
    await u.install();
    assert.strictEqual(u.state().view, 'deferred');
    assert.strictEqual(u.settingsState().pending, undefined);
    assert.ok(!h.log.includes('launch'));
  });

  await test('old downloads: only stale dokumenti-update-XXXXXX folders of plain files directly in the temp folder', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    const old = now - win.STALE_MS - 1;
    const f = (name, mtimeMs = old, file = true) => ({ name, file, mtimeMs });
    const d = (name, files, extra) => ({ name, dir: true, files, mtimeMs: old, ...extra });
    assert.deepStrictEqual(win.staleDownloads([
      d('dokumenti-update-AbC123', [f('Tabele-1.0.4-win-x64-setup.exe')]),
      d('dokumenti-update-empty1', []),
      d('dokumenti-update-fresh1', [f('Tekst-1.0.4-win-x64-setup.exe', now - 1000)]), // another app downloading now
      d('dokumenti-update-new123', [], { mtimeMs: now - 5 }),
      d('dokumenti-update-sub123', [f('x', old, false)]), // a sub-folder or link inside: left alone
      d('dokumenti-update-link12', [f('a.exe')], { dir: false }), // the folder itself is a link
      d('dokumenti-update-toolong7', [f('a.exe')]),
      d('dokumenti-update-', [f('a.exe')]),
      d('dokumenti-updates-abc123', [f('a.exe')]),
      d('other-AbC123', [f('a.exe')]),
      d('dokumenti-update-keep12', [f('a.exe')]),
      d('dokumenti-update-dots12', [f('..')]),
      null, { name: 5 },
    ], now, { keep: ['dokumenti-update-keep12'] }), ['dokumenti-update-AbC123', 'dokumenti-update-empty1']);
    assert.deepStrictEqual(win.staleDownloads('x', now), []);
    assert.deepStrictEqual(win.staleDownloads([d('dokumenti-update-AbC123', [f('a')])], NaN), []);

    // on disk, in a stand-in temp folder
    const tmp = fs.mkdtempSync(path.join(tmpRoot, 'tmp-'));
    const mk = (rel, content) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); if (content != null) fs.writeFileSync(p, content); return p; };
    mk('dokumenti-update-Old111/Tabele-1.0.4-win-x64-setup.exe', 'MZ');
    fs.mkdirSync(path.join(tmp, 'dokumenti-update-Old222'));
    mk('dokumenti-update-Fresh1/Tekst-1.0.4-win-x64-setup.exe', 'MZ');
    mk('dokumenti-update-Nest11/sub/a.exe', 'MZ');
    mk('dokumenti-update-other/a.exe', 'MZ'); // 5 characters: not mkdtemp's pattern
    mk('outside/keep.txt', 'keep');
    mk('dokumenti-update-Lnk111/a.exe', 'MZ');
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(tmp, 'dokumenti-update-Link11'));
    fs.symlinkSync(path.join(tmp, 'outside', 'keep.txt'), path.join(tmp, 'dokumenti-update-Lnk111', 'link.txt'));
    const age = p => { const t = new Date(now - win.STALE_MS - 60000); fs.utimesSync(p, t, t); };
    for (const rel of ['dokumenti-update-Old111/Tabele-1.0.4-win-x64-setup.exe', 'dokumenti-update-Old111', 'dokumenti-update-Old222',
      'dokumenti-update-Nest11/sub/a.exe', 'dokumenti-update-Nest11/sub', 'dokumenti-update-Nest11', 'dokumenti-update-other/a.exe', 'dokumenti-update-other',
      'dokumenti-update-Lnk111/a.exe', 'dokumenti-update-Lnk111', 'outside/keep.txt', 'outside']) age(path.join(tmp, rel));
    const removed = win.cleanupDownloads({ tmpdir: tmp, now });
    assert.deepStrictEqual(removed.sort(), ['dokumenti-update-Old111', 'dokumenti-update-Old222']);
    assert.deepStrictEqual(fs.readdirSync(tmp).sort(), ['dokumenti-update-Fresh1', 'dokumenti-update-Link11', 'dokumenti-update-Lnk111', 'dokumenti-update-Nest11', 'dokumenti-update-other', 'outside']);
    assert.strictEqual(fs.readFileSync(path.join(tmp, 'outside', 'keep.txt'), 'utf8'), 'keep');
    assert.ok(fs.existsSync(path.join(tmp, 'dokumenti-update-Nest11', 'sub', 'a.exe')));
    assert.deepStrictEqual(win.cleanupDownloads({ tmpdir: path.join(tmp, 'missing'), now }), [], 'no temp folder: nothing, no throw');
    // a file that cannot be removed (in use): that folder stays, the others go, no throw
    mk('dokumenti-update-Busy11/a.exe', 'MZ');
    mk('dokumenti-update-Old333/a.exe', 'MZ');
    for (const rel of ['dokumenti-update-Busy11/a.exe', 'dokumenti-update-Busy11', 'dokumenti-update-Old333/a.exe', 'dokumenti-update-Old333']) age(path.join(tmp, rel));
    const fakeFs = { ...fs, unlinkSync: p => { if (p.includes('Busy11')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return fs.unlinkSync(p); } };
    assert.deepStrictEqual(win.cleanupDownloads({ fs: fakeFs, tmpdir: tmp, now }), ['dokumenti-update-Old333']);
    assert.ok(fs.existsSync(path.join(tmp, 'dokumenti-update-Busy11', 'a.exe')));
  });

  await test('update-main: download cleanup is skipped while an update runs', async () => {
    const h = loadMain();
    let store = null;
    const u = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' },
      settings: { get: () => store, set: v => { store = v; } }, saveAll: async () => ({ errors: [] }) });
    const tmp = fs.mkdtempSync(path.join(tmpRoot, 'tmp-'));
    fs.mkdirSync(path.join(tmp, 'dokumenti-update-Old999'));
    const t = new Date(Date.now() - win.STALE_MS - 60000);
    fs.utimesSync(path.join(tmp, 'dokumenti-update-Old999'), t, t);
    // win-installer.js of the copy under test is the one update-main loaded
    h.setFocused(h.docWin);
    await u.checkNow();
    let release;
    h.wi.download = () => new Promise(r => { release = r; });
    const p = u.install();
    await new Promise(r => setImmediate(r));
    assert.strictEqual(u.state().view, 'downloading');
    assert.deepStrictEqual(u.cleanupDownloads({ tmpdir: tmp }), [], 'busy: nothing removed');
    assert.ok(fs.existsSync(path.join(tmp, 'dokumenti-update-Old999')));
    release({ file: '/tmp/x/a.exe' });
    await p;
    assert.deepStrictEqual(u.cleanupDownloads({ tmpdir: tmp }), [], 'installing (quitting): still nothing');
    // the next start
    const u2 = h.createUpdater({ app: 'tabele', pkg: { productName: 'Tabele' }, platform: 'win32', env: { DOKUMENTI_SERVER: '' },
      settings: { get: () => store, set: v => { store = v; } }, saveAll: async () => ({ errors: [] }) });
    assert.deepStrictEqual(u2.cleanupDownloads({ tmpdir: tmp }), ['dokumenti-update-Old999']);
  });

  await test('installers: every app waits for the running app before installing (identical customCheckAppRunning block)', () => {
    const blocks = [];
    for (const app of ['tabele', 'tekst', 'skripta']) {
      const root = path.join(__dirname, '..', '..', app);
      const file = path.join(root, 'scripts', 'installer-win.nsh');
      if (!fs.existsSync(file)) continue; // dokumenti-ui on its own
      const nsh = fs.readFileSync(file, 'utf8');
      const i = nsh.indexOf('; The app may still be running when this installer starts');
      assert.ok(i >= 0, app + ': no wait block');
      const block = nsh.slice(i);
      assert.match(block, /!macro customCheckAppRunning\n/);
      // bounded by the clock, not by a count of (slow) process checks
      assert.match(block, /System::Call 'kernel32::GetTickCount\(\) i \.R9'\n/);
      assert.match(block, /IntOp \$R7 \$R7 - \$R9\n    \$\{If\} \$R0 == 0\n    \$\{AndIf\} \$R7 < 30000\n/);
      assert.ok(!/\$R9 < 30\n/.test(block), app + ': no count-based limit');
      assert.match(block, /Sleep 1000\n/);
      // the one-click installer's banner (the visible text; DetailPrint is hidden) says what it is waiting for, and
      // gets electron-builder's "$(installing)" back afterwards
      assert.match(block, /GetDlgItem \$R8 \$R8 1000\n\s*SendMessage \$R8 \$\{WM_SETTEXT\} 0 `STR:Waiting for \$\{PRODUCT_NAME\} to close\.\.\.`\n/);
      assert.match(block, /SendMessage \$R8 \$\{WM_SETTEXT\} 0 "STR:\$\(installing\)"\n/);
      assert.ok(block.indexOf('!ifndef BUILD_UNINSTALLER') > 0, app + ': the banner is touched only by the installer');
      assert.match(block, /!insertmacro _CHECK_APP_RUNNING\n!macroend\n$/, app + ': electron-builder\'s own check (with its messages) runs after the wait');
      // a renamed app (Slova, formerly Tekst) defines DOKUMENTI_LEGACY_EXE before the block: the same clock-bounded
      // wait also counts the old exe (tasklist, current user, exact name), and afterwards a still running old exe is
      // asked to be closed (Retry / Cancel) before electron-builder's check; installer only, not the uninstaller
      const legacy = block.slice(block.indexOf('    !ifdef DOKUMENTI_LEGACY_EXE\n'), block.indexOf('    System::Call \'kernel32::GetTickCount() i .R7\''));
      assert.match(legacy, /^    !ifdef DOKUMENTI_LEGACY_EXE\n    !ifndef BUILD_UNINSTALLER\n      \$\{If\} \$R0 != 0\n        nsExec::Exec `\$\{DOKUMENTI_FIND_LEGACY\}`\n        Pop \$R0\n/, app + ': the wait loop checks the old exe');
      assert.ok(block.indexOf('dokumentiWaitForApp:') < block.indexOf('nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`') &&
        block.indexOf('nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`') < block.indexOf('Goto dokumentiWaitForApp'), app + ': inside the same wait loop');
      // Regression (Slova 1.1.0 setup.exe): !define drops the backticks around its value, so a use without them hands
      // nsExec the command's words as separate parameters; it then runs a bare cmd.exe (exit 0 = "running") and the
      // installer always waits 30 s and quits (exit code 2). Every nsExec::Exec of a !define'd command is backtick-quoted.
      const code = nsh.split('\n').filter(l => !l.trim().startsWith(';')).join('\n');
      const execs = code.match(/nsExec::Exec(?:ToLog|ToStack)?\s+\S.*$/gm) || [];
      for (const line of execs) assert.match(line, /nsExec::Exec(?:ToLog|ToStack)?\s+(`[^`]*`|"[^"]*"|'[^']*')\s*$/, app + ': nsExec command not quoted as one parameter: ' + line.trim());
      if (app === 'tekst') assert.strictEqual(execs.filter(l => l.includes('`${DOKUMENTI_FIND_LEGACY}`')).length, 2, app + ': both legacy checks quoted');
      assert.ok(block.includes('!define DOKUMENTI_FIND_LEGACY `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${DOKUMENTI_LEGACY_EXE}" /FO CSV /NH | "$SYSDIR\\findstr.exe" /B /I /C:"\\"${DOKUMENTI_LEGACY_EXE}\\""`'), app + ': tasklist like electron-builder\'s per-user FIND_PROCESS');
      assert.ok(block.includes('!searchreplace DOKUMENTI_LEGACY_NAME "${DOKUMENTI_LEGACY_EXE}" ".exe" ""'));
      assert.match(block, /dokumentiCheckLegacy:\n      nsExec::Exec `\$\{DOKUMENTI_FIND_LEGACY\}`\n      Pop \$R0\n      \$\{If\} \$R0 == 0\n        MessageBox MB_RETRYCANCEL\|MB_ICONEXCLAMATION `\$\{DOKUMENTI_LEGACY_NAME\} is still running\.[^`]*` \/SD IDCANCEL IDRETRY dokumentiCheckLegacy\n        Quit\n/);
      assert.ok(block.indexOf('dokumentiCheckLegacy:') < block.indexOf('!insertmacro _CHECK_APP_RUNNING'));
      for (const at of [block.indexOf('nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`'), block.indexOf('dokumentiCheckLegacy:')]) {
        const before = block.slice(0, at);
        assert.ok(before.lastIndexOf('!ifndef BUILD_UNINSTALLER') > before.lastIndexOf('!endif'), app + ': legacy check only in the installer');
      }
      // only Slova (tekst/) defines it, above the shared block
      const head = nsh.slice(0, i).split('\n').filter(l => !l.trim().startsWith(';')).join('\n');
      if (app === 'tekst') assert.match(head, /^!define DOKUMENTI_LEGACY_EXE "Tekst\.exe"$/m);
      else assert.ok(!head.includes('DOKUMENTI_LEGACY_EXE'), app + ': no legacy exe');
      blocks.push(block);
      // the electron-builder template this relies on (when installed)
      const tpl = path.join(root, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'include', 'allowOnlyOneInstallerInstance.nsh');
      if (fs.existsSync(tpl)) {
        const t = fs.readFileSync(tpl, 'utf8');
        for (const m of ['!ifmacrodef customCheckAppRunning', '!macro _CHECK_APP_RUNNING', '!macro FIND_PROCESS', '!macro IS_POWERSHELL_AVAILABLE', '$(appRunning)', '$(appCannotBeClosed)']) assert.ok(t.includes(m), app + ': template lacks ' + m);
        // the banner text control the wait writes to: the one electron-builder writes "$(installing)" to
        const sec = fs.readFileSync(path.join(path.dirname(tpl), '..', 'installSection.nsh'), 'utf8');
        assert.ok(sec.includes('FindWindow $0 "#32770" "" $hwndparent $0\n    GetDlgItem $0 $0 1000\n    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installing)"'), app + ': installSection.nsh banner text changed');
        assert.ok(sec.indexOf('SetDetailsPrint none') < sec.indexOf('!insertmacro CHECK_APP_RUNNING'));
      }
    }
    for (const b of blocks) assert.strictEqual(b, blocks[0]);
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
      // the count flags: accepted on the check (value 1, once), never on the Squirrel feed
      assert.deepStrictEqual(stub.counts, { first: 0, daily: 0 });
      const counted = await server.request('GET', core.checkUrl({ app: 'tabele', version: '1.0.1', platform: 'darwin', arch: 'arm64', count: { first: true, daily: true } }, env), undefined, { timeoutMs: 5000 });
      assert.strictEqual(counted.status, 200);
      assert.deepStrictEqual(stub.counts, { first: 1, daily: 1 });
      assert.ok(!/first|daily/.test(counted.json.auto.feed), 'the feed URL carries no count flag');
      const B = 'version=1.0.1&platform=darwin&arch=arm64';
      assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams(B + '&first=1&daily=1')), null);
      assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams(B + '&first=true')), 'first');
      assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams(B + '&daily=1&daily=1')), 'daily');
      assert.strictEqual(stubServer.checkQuery('tabele', new URLSearchParams('version=1.0.1&arch=arm64&first=1'), { squirrel: true }), 'first');
      // nothing listens: network error
      await stub.close();
      assert.deepStrictEqual(await ask(), { ok: false, reason: 'network' });
    } finally { await stub.close(); }
  });

  await test('stub for upgrade tests: assetBase / tag / zipUrl / exeUrl, local files, the command (renamed app: Slova, key tekst)', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'stubfiles-'));
    const zip = path.join(dir, 'Slova-1.1.0-universal.zip'), exeFile = path.join(dir, 'Slova-1.1.0-win-x64-setup.exe');
    fs.writeFileSync(zip, Buffer.from('PK fake update zip ' + 'z'.repeat(3000)));
    fs.writeFileSync(exeFile, Buffer.from('MZ fake setup ' + 'e'.repeat(4000)));
    const exeUrl = 'https://github.com/omnitaskba/dokumenti/releases/download/slova-v1.1.0-test1/Slova-1.1.0-win-x64-setup.exe';
    const stub = await stubServer.start({ latest: '1.1.0', assetBase: 'Slova', tag: 'slova-v', exeUrl, sha256: 'cd'.repeat(32), size: 4014, files: [zip] });
    try {
      stub.zipUrl = stub.fileUrl('Slova-1.1.0-universal.zip');
      const env = { DOKUMENTI_SERVER: stub.base };
      const ask = async (platform, arch) => core.parseResponse(
        await server.request('GET', core.checkUrl({ app: 'tekst', version: '1.0.6', platform, arch }, env), undefined, { timeoutMs: 5000 }),
        { app: 'tekst', current: '1.0.6', platform }, env);
      const mac = await ask('darwin', 'arm64');
      assert.strictEqual(mac.download, 'https://github.com/omnitaskba/dokumenti/releases/download/slova-v1.1.0/Slova-1.1.0-universal.dmg');
      assert.strictEqual(mac.page, 'https://github.com/omnitaskba/dokumenti/releases/tag/slova-v1.1.0');
      assert.ok(core.isAllowedFeed(mac.auto.feed, 'tekst', env), 'the old key tekst: feed /api/updates/tekst/squirrel');
      const feed = await server.request('GET', mac.auto.feed, undefined, { timeoutMs: 5000 });
      assert.strictEqual(feed.json.url, stub.base + '/files/Slova-1.1.0-universal.zip');
      const got = await fetch(feed.json.url);
      assert.strictEqual(got.status, 200);
      assert.strictEqual(got.headers.get('content-type'), 'application/zip');
      assert.ok(Buffer.from(await got.arrayBuffer()).equals(fs.readFileSync(zip)), 'the zip, byte for byte');
      const head = await fetch(feed.json.url, { method: 'HEAD' });
      assert.strictEqual(head.headers.get('content-length'), String(fs.statSync(zip).size));
      for (const bad of ['/files/nope.zip', '/files/..%2f..%2fetc%2fpasswd', '/files/%E0%A4%A', '/files/']) assert.strictEqual((await fetch(stub.base + bad)).status, 404, bad);
      const w = await ask('win32', 'x64');
      assert.deepStrictEqual(w.auto, { kind: 'installer', url: exeUrl, sha256: 'cd'.repeat(32), size: 4014 }, 'a prerelease asset passes the app\'s release-URL check');
      assert.strictEqual(w.download, exeUrl);
      // without the options: the app's own names (unchanged behaviour)
      stub.assetBase = stub.tag = stub.zipUrl = stub.exeUrl = null;
      assert.match((await ask('win32', 'x64')).auto.url, /\/download\/tekst-v1\.1\.0\/Tekst-1\.1\.0-win-x64-setup\.exe$/);
      assert.match((await server.request('GET', (await ask('darwin', 'arm64')).auto.feed, undefined, { timeoutMs: 5000 })).json.url, /\/download\/tekst-v1\.1\.0\/Tekst-1\.1\.0-universal\.zip$/);
    } finally { await stub.close(); }
    // the command: --exe computes sha256 and size of the uploaded setup.exe; --zip serves the zip as the feed url
    const log = console.log;
    console.log = () => {};
    let cli;
    try {
      cli = await stubServer.main(['--latest', '1.1.0', '--port', '0', '--asset-base', 'Slova', '--tag', 'slova-v', '--zip', zip, '--exe', exeFile, '--exe-url', exeUrl]);
    } finally { console.log = log; }
    try {
      cli.logRequests = false;
      assert.strictEqual(cli.sha256, require('crypto').createHash('sha256').update(fs.readFileSync(exeFile)).digest('hex'));
      assert.strictEqual(cli.size, fs.statSync(exeFile).size);
      assert.strictEqual(cli.zipUrl, cli.base + '/files/Slova-1.1.0-universal.zip');
      assert.strictEqual((await fetch(cli.fileUrl('Slova-1.1.0-win-x64-setup.exe'))).status, 200);
    } finally { await cli.close(); }
    await assert.rejects(stubServer.main(['--port', '0']), /--latest x\.y\.z is required/);
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  for (const r of results) console.log(r);
  console.log(`\nupdate self-test: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
