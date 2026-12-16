// XML Prikaz, the fourth app (key "xmlviewer"): feedback, diagnostics, update feed, dashboard and landing.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, githubMock, batch } from './helpers.js';
import { normalizeReleases, parseTag, ASSET_PREFIXES } from '../src/updates.js';
import { APPS } from '../src/feedback.js';
import { ACCENTS } from '../src/html.js';
import { hashPassword } from '../src/auth.js';

const REPO = 'omnitaskba/dokumenti';
const DL = `https://github.com/${REPO}/releases/download`;
const HEX = 'c'.repeat(64);

const rel = (tag, names, over = {}) => ({
  tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-20T10:00:00Z',
  html_url: `https://github.com/${REPO}/releases/tag/${tag}`, body: '',
  assets: names.map((name) => ({ name, state: 'uploaded', size: 2000, download_count: 4, browser_download_url: `${DL}/${tag}/${name}` })),
  ...over,
});

const XV_BODY = [
  '## English',
  '',
  '- [mac] Mac only: faster opening',
  '- [win] Windows only: the scroll bar lines up',
  '- Search counts attributes',
  '',
  '## Bosanski',
  '',
  '- [mac] Samo Mac: brže otvaranje',
  '- [win] Samo Windows: traka za pomicanje je poravnata',
  '- Pretraga broji atribute',
  '',
  '## Checksums',
  '',
  `sha256(XMLPrikaz-1.0.1-win-x64-setup.exe)= ${HEX}`,
].join('\n');

const xv101 = () => rel('xmlviewer-v1.0.1', [
  'XMLPrikaz-1.0.1-universal.dmg', 'XMLPrikaz-1.0.1-universal.zip', 'XMLPrikaz-1.0.1-win-x64-setup.exe',
  'XMLPrikaz-1.0.1-win-x64.zip', 'XMLPrikaz-1.0.1-win-x64-setup.exe.blockmap',
], { body: XV_BODY });
// the other apps' releases, newer than anything XML Prikaz has
const others = () => [
  rel('tabele-v1.0.9', ['Tabele-1.0.9-universal.dmg', 'Tabele-1.0.9-universal.zip', 'Tabele-1.0.9-win-x64-setup.exe']),
  rel('skripta-v1.0.5', ['Skripta-1.0.5-universal.dmg', 'Skripta-1.0.5-universal.zip', 'Skripta-1.0.5-win-x64-setup.exe']),
];
const listFetch = (list) => async () => new Response(JSON.stringify(list), { status: 200, headers: { 'content-type': 'application/json' } });

test('xmlviewer is a known app: display name "XML Prikaz", accent #0369a1, tags xmlviewer-v…', () => {
  assert.equal(APPS.xmlviewer, 'XML Prikaz');
  assert.equal(ACCENTS.xmlviewer, '#0369a1');
  assert.equal(parseTag('xmlviewer-v1.0.1').app, 'xmlviewer');
  assert.equal(parseTag('xmlprikaz-v1.0.1'), null, 'the display name is not a tag prefix');
  assert.equal(ASSET_PREFIXES.xmlviewer, 'XMLPrikaz-');
});

test('feedback from XML Prikaz is accepted: title [XML Prikaz], label xmlviewer; unknown apps still refused', async () => {
  const gh = githubMock({ number: 12 });
  const s = await start({ fetch: gh });
  try {
    const r = await s.post('/api/feedback', {
      app: 'xmlviewer', type: 'problem', title: 'Scroll flickers', description: 'Scrolling a large schema flickers.',
      appVersion: '1.0.0', os: 'Windows 11 (build 26300)', locale: 'bs', website: '',
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).number, 12);
    assert.equal(gh.calls[0].body.title, '[XML Prikaz] Scroll flickers');
    assert.deepEqual(gh.calls[0].body.labels, ['problem', 'xmlviewer', 'from-app']);
    assert.match(gh.calls[0].body.body, /\*\*App:\*\* XML Prikaz {2}\n/);
    for (const app of ['xmlprikaz', 'XMLViewer', 'xml', 'XML Prikaz']) {
      const bad = await s.post('/api/feedback', { app, type: 'problem', title: 'abc', description: 'long enough text', appVersion: '1', os: 'x', locale: 'en', website: '' });
      assert.equal(bad.status, 400, app);
      assert.equal((await bad.json()).field, 'app', app);
    }
    assert.equal(gh.calls.length, 1);
  } finally { await s.close(); }
});

test('update check for xmlviewer with no xmlviewer-v… release: no update, never another app\'s release', async () => {
  const s = await start({ fetch: listFetch(others()) });
  try {
    for (const q of ['version=1.0.0&platform=darwin&arch=arm64', 'version=1.0.0&platform=win32&arch=x64', 'version=0.0.1&platform=darwin&arch=x64']) {
      const r = await s.req(`/api/updates/xmlviewer?${q}&lang=en&first=1&daily=1`);
      assert.equal(r.status, 200, q);
      assert.deepEqual(await r.json(), { ok: true, update: false }, q);
    }
    const sq = await s.req('/api/updates/xmlviewer/squirrel?version=1.0.0&arch=arm64');
    assert.equal(sq.status, 204);
    // the other apps are unaffected
    assert.equal((await (await s.req('/api/updates/tabele?version=1.0.0&platform=darwin&arch=arm64')).json()).latest, '1.0.9');
  } finally { await s.close(); }
});

test('update check for xmlviewer with xmlviewer-v1.0.1: XMLPrikaz-… assets, sha256, [mac] / [win] notes, squirrel', async () => {
  const s = await start({ fetch: listFetch([...others(), xv101()]) });
  try {
    const mac = await (await s.req('/api/updates/xmlviewer?version=1.0.0&platform=darwin&arch=arm64')).json();
    assert.equal(mac.update, true);
    assert.equal(mac.latest, '1.0.1');
    assert.equal(mac.download, `${DL}/xmlviewer-v1.0.1/XMLPrikaz-1.0.1-universal.dmg`);
    assert.equal(mac.auto.kind, 'squirrel-mac');
    assert.equal(mac.auto.feed, 'https://dokumenti.omnitask.ba/api/updates/xmlviewer/squirrel?version=1.0.0&arch=arm64');
    assert.equal(mac.notes, '• Mac only: faster opening\n• Search counts attributes');

    const win = await (await s.req('/api/updates/xmlviewer?version=1.0.0&platform=win32&arch=x64&lang=bs')).json();
    assert.equal(win.update, true);
    assert.equal(win.download, `${DL}/xmlviewer-v1.0.1/XMLPrikaz-1.0.1-win-x64-setup.exe`);
    assert.deepEqual(win.auto, { kind: 'installer', url: `${DL}/xmlviewer-v1.0.1/XMLPrikaz-1.0.1-win-x64-setup.exe`, sha256: HEX, size: 2000 });
    assert.equal(win.notes, '• Samo Windows: traka za pomicanje je poravnata\n• Pretraga broji atribute');

    const sq = await s.req('/api/updates/xmlviewer/squirrel?version=1.0.0&arch=x64');
    assert.equal(sq.status, 200);
    assert.equal((await sq.json()).url, `${DL}/xmlviewer-v1.0.1/XMLPrikaz-1.0.1-universal.zip`);

    const same = await (await s.req('/api/updates/xmlviewer?version=1.0.1&platform=win32&arch=x64')).json();
    assert.deepEqual(same, { ok: true, update: false, latest: '1.0.1' });
  } finally { await s.close(); }
});

test('xmlviewer reads only XMLPrikaz-… assets (the portable Windows zip and other names are ignored)', () => {
  const r = normalizeReleases([rel('xmlviewer-v1.0.2', [
    'XMLPrikaz-1.0.2-universal.dmg', 'XMLPrikaz-1.0.2-win-x64.zip', 'XML.Viewer-1.0.2-universal.zip', 'Tabele-1.0.2-win-x64-setup.exe',
  ])], REPO);
  assert.deepEqual(r.xmlviewer[0].assets.map((a) => a.name), ['XMLPrikaz-1.0.2-universal.dmg']);
  // the prefix rule is for xmlviewer only: the other apps keep reading every classified asset
  const t = normalizeReleases([rel('tabele-v1.0.2', ['Tabele-1.0.2-universal.dmg', 'Other-1.0.2-win-x64-setup.exe'])], REPO);
  assert.equal(t.tabele[0].assets.length, 2);
});

test('diagnostics accept app xmlviewer', async () => {
  const s = await start();
  try {
    const r = await s.post('/api/diagnostics', batch({ app: 'xmlviewer' }));
    assert.equal(r.status, 200, await r.text());
    const row = s.db.prepare('SELECT app FROM active').get();
    assert.equal(row.app, 'xmlviewer');
  } finally { await s.close(); }
});

test('admin dashboard lists XML Prikaz with its release', async () => {
  const hash = await hashPassword('correct horse battery');
  const s = await start({ env: { ADMIN_PASSWORD_HASH: hash, SESSION_SECRET: 'test-secret' }, fetch: listFetch([xv101()]) });
  try {
    const form = await s.req('/admin/login');
    const token = (await form.text()).match(/name="csrf" value="([^"]+)"/)[1];
    const csrf = form.headers.getSetCookie().find((c) => c.startsWith('__Host-dk_csrf=')).split(';')[0];
    const login = await s.req('/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf, origin: s.base },
      body: new URLSearchParams({ csrf: token, password: 'correct horse battery' }).toString(),
    });
    const session = login.headers.getSetCookie().find((c) => c.startsWith('__Host-dk_session=')).split(';')[0];
    const dash = await (await s.req('/admin', { headers: { cookie: session } })).text();
    const releases = dash.slice(dash.indexOf('<h2>Releases</h2>'), dash.indexOf('Recent feedback'));
    assert.match(releases, /<td>XML Prikaz<\/td><td><a href="[^"]+xmlviewer-v1\.0\.1">1\.0\.1<\/a><\/td>/);
  } finally { await s.close(); }
});

// The first GitHub release (xmlviewer-v1.0.0) has only the Mac files: Windows copies come from the Microsoft Store.
const xv100mac = () => rel('xmlviewer-v1.0.0', ['XMLPrikaz-1.0.0-universal.dmg', 'XMLPrikaz-1.0.0-universal.zip'], {
  body: '## English\n\n- First release\n\n## Bosanski\n\n- Prvo izdanje\n',
});

test('a Mac-only xmlviewer release: Macs get it, Windows copies are never offered a download', async () => {
  const s = await start({ fetch: listFetch([xv100mac(), ...others()]) });
  try {
    const older = await (await s.req('/api/updates/xmlviewer?version=0.9.0&platform=darwin&arch=arm64')).json();
    assert.equal(older.update, true);
    assert.equal(older.download, `${DL}/xmlviewer-v1.0.0/XMLPrikaz-1.0.0-universal.dmg`);
    assert.equal(older.auto.kind, 'squirrel-mac');
    const sq = await s.req('/api/updates/xmlviewer/squirrel?version=0.9.0&arch=x64');
    assert.equal((await sq.json()).url, `${DL}/xmlviewer-v1.0.0/XMLPrikaz-1.0.0-universal.zip`);
    assert.deepEqual(await (await s.req('/api/updates/xmlviewer?version=1.0.0&platform=darwin&arch=arm64')).json(), { ok: true, update: false, latest: '1.0.0' });
    for (const version of ['1.0.0', '0.9.0']) {
      const win = await (await s.req(`/api/updates/xmlviewer?version=${version}&platform=win32&arch=x64`)).json();
      assert.deepEqual(win, { ok: true, update: false, latest: '1.0.0' }, version);
    }
  } finally { await s.close(); }
});

test('landing: XML Prikaz for Mac from the release, for Windows from the Microsoft Store', async () => {
  const s = await start({ fetch: listFetch([xv100mac()]) });
  try {
    const card = (h) => h.slice(h.indexOf('app-xmlviewer'), h.indexOf('</article>', h.indexOf('app-xmlviewer')));
    const en = card(await (await s.req('/')).text());
    assert.match(en, /XML Prikaz/);
    assert.match(en, /href="https:\/\/github\.com\/omnitaskba\/dokumenti\/releases\/download\/xmlviewer-v1\.0\.0\/XMLPrikaz-1\.0\.0-universal\.dmg">Download XML Prikaz for Mac</);
    assert.match(en, /href="https:\/\/apps\.microsoft\.com\/detail\/9PDWGCZ4VXXW">Get XML Prikaz for Windows \(Microsoft Store\)</);
    assert.doesNotMatch(en, /Not available yet|certification/);
    const bs = card(await (await s.req('/?lang=bs')).text());
    assert.match(bs, /Preglednik XML datoteka/);
    assert.match(bs, />Preuzmi XML Prikaz za Mac</);
    assert.match(bs, /9PDWGCZ4VXXW">Preuzmi XML Prikaz za Windows \(Microsoft Store\)</);
  } finally { await s.close(); }
  // without a release (or with the feed down): the releases page, and still the Store for Windows
  const s2 = await start({ fetch: listFetch([]) });
  try {
    const h = await (await s2.req('/')).text();
    const c = h.slice(h.indexOf('app-xmlviewer'), h.indexOf('</article>', h.indexOf('app-xmlviewer')));
    assert.match(c, /href="https:\/\/github\.com\/omnitaskba\/dokumenti\/releases">Download XML Prikaz</);
    assert.match(c, /9PDWGCZ4VXXW">Get XML Prikaz for Windows/);
  } finally { await s2.close(); }
});
