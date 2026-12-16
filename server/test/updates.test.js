import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import {
  parseVersion, compareVersions, parseTag, classifyAsset, allowedAssetUrl, extractSha256,
  normalizeReleases, findUpdate, findSquirrel, cleanNotes, UpdateFeed, releaseNotes, plainInline, itemPlatform,
} from '../src/updates.js';
import { loadConfig } from '../src/config.js';

const REPO = 'omnitaskba/dokumenti';
const DL = `https://github.com/${REPO}/releases/download`;
const HEX_EXE = 'a'.repeat(64);
const HEX_ZIP = 'b'.repeat(64);

function asset(tag, name, size = 1000) {
  return { name, state: 'uploaded', size, browser_download_url: `${DL}/${tag}/${name}` };
}

function release(tag, names, over = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    published_at: '2026-11-20T10:00:00Z',
    body: 'Fixes.',
    assets: names.map((n) => asset(tag, n)),
    ...over,
  };
}

/** A realistic list: old arm64-only Tabele, current universal Tabele with zip + exe, a draft and a prerelease. */
function fixture() {
  return [
    release('tabele-v1.0.3', ['Tabele-1.0.3-universal.dmg'], { draft: true }),
    release('tabele-v1.1.0-beta.1', ['Tabele-1.1.0-beta.1-universal.dmg'], { prerelease: true }),
    release('tabele-v1.0.2', ['Tabele-1.0.2-universal.dmg', 'Tabele-1.0.2-universal.zip', 'Tabele-1.0.2-win-x64-setup.exe', 'latest-mac.yml'], {
      body: `Better charts.\r\n\nsha256(Tabele-1.0.2-win-x64-setup.exe)= ${HEX_EXE}\nsha256(Tabele-1.0.2-universal.zip)= ${HEX_ZIP}`,
      published_at: '2026-11-25T09:30:00Z',
    }),
    release('tabele-v1.0.1', ['Tabele-1.0.1-universal.dmg']),
    release('tabele-v1.0.0', ['Tabele-1.0.0-arm64.dmg']),
    release('tekst-v1.0.0', ['Tekst-1.0.0-arm64.dmg']),
    release('nonsense', ['X.dmg']),
    release('tekst-vbanana', ['Tekst.dmg']),
  ];
}

const v = (s) => parseVersion(s);

// ---------- pure functions ----------

test('version parsing and numeric comparison', () => {
  assert.equal(parseVersion('1.0'), null);
  assert.equal(parseVersion('v1.0.0'), null);
  assert.equal(parseVersion('1.0.0.0'), null);
  assert.equal(parseVersion('01x.0.0'), null);
  assert.equal(parseVersion(''), null);
  assert.equal(parseVersion('1.0.0-'), null);
  assert.deepEqual(parseVersion('1.2.3-beta.1+b7').pre, ['beta', '1']);
  const cmp = (a, b) => Math.sign(compareVersions(v(a), v(b)));
  assert.equal(cmp('1.0.10', '1.0.9'), 1); // numeric, not lexicographic
  assert.equal(cmp('1.10.0', '1.9.9'), 1);
  assert.equal(cmp('2.0.0', '10.0.0'), -1);
  assert.equal(cmp('1.0.1', '1.0.1'), 0);
  assert.equal(cmp('1.0.1+abc', '1.0.1'), 0);
  assert.equal(cmp('1.0.1-beta', '1.0.1'), -1);
  assert.equal(cmp('1.0.1-beta.2', '1.0.1-beta.10'), -1);
  assert.equal(cmp('1.0.1-alpha', '1.0.1-beta'), -1);
  assert.equal(cmp('1.0.1-1', '1.0.1-alpha'), -1);
  assert.equal(cmp('1.0.1-alpha', '1.0.1-alpha.1'), -1);
});

test('tag parsing', () => {
  assert.deepEqual(
    { app: parseTag('tabele-v1.0.1').app, v: parseTag('tabele-v1.0.1').version.text },
    { app: 'tabele', v: '1.0.1' },
  );
  assert.equal(parseTag('tekst-v2.3.4').app, 'tekst');
  assert.equal(parseTag('prezentacije-v0.1.0').app, 'prezentacije');
  for (const bad of ['v1.0.1', 'tabele-1.0.1', 'tabele-v1.0', 'other-v1.0.0', 'Tabele-v1.0.0', 'tabele-vx', null, undefined]) {
    assert.equal(parseTag(bad), null, String(bad));
  }
});

test('asset classification', () => {
  assert.deepEqual(classifyAsset('Tabele-1.0.1-universal.dmg'), { kind: 'dmg', platform: 'darwin', arch: 'universal' });
  assert.deepEqual(classifyAsset('Tabele-1.0.0-arm64.dmg'), { kind: 'dmg', platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(classifyAsset('Tabele-1.0.2-universal.zip'), { kind: 'zip', platform: 'darwin', arch: 'universal' });
  assert.deepEqual(classifyAsset('Tabele-1.0.2-win-x64-setup.exe'), { kind: 'exe', platform: 'win32', arch: 'x64' });
  assert.deepEqual(classifyAsset('Tabele-1.0.2.dmg'), { kind: 'dmg', platform: 'darwin', arch: null });
  assert.equal(classifyAsset('Tabele-1.0.2-win-x64.zip'), null);
  assert.equal(classifyAsset('Tabele-1.0.2-universal.dmg.blockmap'), null);
  assert.equal(classifyAsset('latest-mac.yml'), null);
  assert.equal(classifyAsset('Tabele-1.0.2-x64ish.dmg').arch, null);
});

test('asset URL allow-list', () => {
  assert.ok(allowedAssetUrl(`${DL}/tabele-v1.0.1/Tabele-1.0.1-universal.dmg`, REPO));
  assert.ok(allowedAssetUrl(`https://github.com/OmnitaskBA/Dokumenti/releases/download/t/a.dmg`, REPO));
  for (const bad of [
    `http://github.com/${REPO}/releases/download/t/a.dmg`,
    `https://github.com/evil/dokumenti/releases/download/t/a.dmg`,
    `https://github.com/${REPO}-evil/releases/download/t/a.dmg`,
    `https://objects.githubusercontent.com/${REPO}/releases/download/t/a.dmg`,
    `https://github.com.evil.com/${REPO}/releases/download/t/a.dmg`,
    `https://user@github.com/${REPO}/releases/download/t/a.dmg`,
    `https://github.com/${REPO}/releases/download/../../../evil/x/releases/download/t/a.dmg`,
    `https://github.com/${REPO}/releases/download/t/%2e%2e/a.dmg`,
    `https://github.com/${REPO}/releases/download/t/a.dmg?x=1`,
    `https://github.com/${REPO}/archive/a.zip`,
    'javascript:alert(1)',
    42,
  ]) assert.ok(!allowedAssetUrl(bad, REPO), String(bad));
});

test('sha256 extraction', () => {
  const exe = { name: 'T-win-x64-setup.exe', kind: 'exe' };
  const exe2 = { name: 'T-win-arm64-setup.exe', kind: 'exe' };
  const dmg = { name: 'T.dmg', kind: 'dmg' };
  assert.equal(extractSha256(`sha256(T-win-x64-setup.exe)= ${'A'.repeat(64)}`, exe, [exe, dmg]), 'a'.repeat(64));
  assert.equal(extractSha256(`SHA256(T-win-x64-setup.exe)=${HEX_EXE}`, exe, [exe]), HEX_EXE);
  assert.equal(extractSha256(`SHA2-256(T-win-x64-setup.exe)= ${HEX_EXE}`, exe, [exe, exe2]), HEX_EXE); // OpenSSL 3
  assert.equal(extractSha256(`SHA-256: ${HEX_EXE}`, exe, [exe, dmg]), HEX_EXE); // only one exe
  assert.equal(extractSha256(`SHA-256: ${HEX_EXE}`, exe, [exe, exe2]), null); // ambiguous
  assert.equal(extractSha256(`SHA-256: ${HEX_EXE}\nSHA-256: ${HEX_ZIP}`, exe, [exe]), null);
  assert.equal(extractSha256(`sha256(other.exe)= ${HEX_EXE}`, exe, [exe, exe2]), null);
  assert.equal(extractSha256(`sha256(T-win-x64-setup.exe)= ${HEX_EXE}\nsha256(T-win-x64-setup.exe)= ${HEX_ZIP}`, exe, [exe]), null);
  assert.equal(extractSha256(`sha256(T-win-x64-setup.exe)= abc`, exe, [exe]), null);
  assert.equal(extractSha256('', exe, [exe]), null);
  assert.equal(extractSha256(null, exe, [exe]), null);
});

test('notes become plain text of at most 4000 characters', () => {
  assert.equal(cleanNotes('a\r\nb\u0007c<!-- hidden -->'), 'a\nbc');
  const long = cleanNotes('ž'.repeat(5000));
  assert.equal([...long].length, 4000);
  assert.ok(long.endsWith('…'));
  assert.equal(cleanNotes(null), '');
});

// The body of tabele-v1.0.4 as published on GitHub (shortened checksums): the app must see only the change list.
const BODY_104 = `**Tabele 1.0.4** for macOS 13 or later (Apple Silicon and Intel) and Windows 10 or 11 (64-bit).

- A new toolbar: a File button for the file menu, with the tools grouped in tabs
- A Help tab with Report a problem, Request a feature, Check for updates and About
- The floating format bar has a close button

If you have an earlier version, the app offers this update by itself (or use Check for updates in the Help tab). Otherwise download \`Tabele-1.0.4-universal.dmg\`, open it and drag Tabele onto Applications. The \`.zip\` file is used by the in-app updater. Signed by OMNITASK d.o.o. Sarajevo and notarised by Apple.

**Windows:** download \`Tabele-1.0.4-win-x64-setup.exe\` (or the portable \`Tabele-1.0.4-win-x64.zip\`). Step-by-step instructions are in the README: https://github.com/omnitaskba/dokumenti#windows

sha256(Tabele-1.0.4-universal.dmg)= ${'0'.repeat(64)}
sha256(Tabele-1.0.4-win-x64-setup.exe)= ${HEX_EXE}
`;

test('release notes: only the change list, as plain text with "• " bullets', () => {
  const n = releaseNotes(BODY_104);
  assert.equal(n.en, [
    '• A new toolbar: a File button for the file menu, with the tools grouped in tabs',
    '• A Help tab with Report a problem, Request a feature, Check for updates and About',
    '• The floating format bar has a close button',
  ].join('\n'));
  assert.equal(n.bs, n.en, 'no Bosnian section: English');
  for (const bad of [/\*\*/, /^- /m, /sha256/i, /\.dmg/, /Windows/, /`/]) assert.doesNotMatch(n.en, bad);
  // continuation lines, nested and numbered items, inline Markdown
  assert.equal(releaseNotes('Intro text.\n\n* **Faster** [opening](https://x.example/a) of `big` files\n  and _quicker_ saving\n    - nested ~~old~~ item\n1. First\n2) Second\n\nOutro.').en,
    '• Faster opening of big files and quicker saving\n  • nested old item\n1. First\n2. Second');
  // no list: the paragraphs, without checksum lines
  assert.equal(releaseNotes(`Better charts.\r\n\nFixes **printing**.\nsha256(a.exe)= ${HEX_EXE}`).en, 'Better charts.\n\nFixes printing.');
  assert.equal(releaseNotes('').en, '');
  assert.equal(releaseNotes(null).bs, '');
  // code blocks and horizontal rules are not list items
  assert.equal(releaseNotes('- one\n\n```\n- not an item\nsha256: x\n```\n\n***\n- two').en, '• one\n• two');
});

test('release notes: "## English" / "## Bosanski" sections, Install and Checksums sections left out', () => {
  const body = [
    '**Tabele 1.0.5** for macOS and Windows.',
    '',
    '## English',
    '- Faster opening of large files',
    '- Fixes printing',
    '',
    '## Bosanski',
    '- Brže otvaranje velikih datoteka',
    '- Ispravljeno štampanje',
    '',
    '## Install',
    '- Download `Tabele-1.0.5-universal.dmg` and drag it to Applications',
    '### Windows',
    '- Run the setup',
    '',
    '## Checksums',
    `sha256(Tabele-1.0.5-win-x64-setup.exe)= ${HEX_EXE}`,
  ].join('\n');
  assert.deepEqual(releaseNotes(body), {
    en: '• Faster opening of large files\n• Fixes printing',
    bs: '• Brže otvaranje velikih datoteka\n• Ispravljeno štampanje',
  });
  // only a Bosnian section: the rest of the body is the English text
  assert.deepEqual(releaseNotes('- Faster\n\nDownload it.\n\n### Bosanski:\n- Brže\n\n## SHA-256\n- x.exe: abc'), { en: '• Faster', bs: '• Brže' });
  // an empty Bosnian section falls back to English
  assert.deepEqual(releaseNotes('## English\n- Faster\n## Bosanski\n\n## Preuzimanje\n- x'), { en: '• Faster', bs: '• Faster' });
  // the sha256 lines are still found in the full body (the Windows installer needs them)
  const list = [release('tabele-v1.0.5', ['Tabele-1.0.5-win-x64-setup.exe'], { body })];
  const r = normalizeReleases(list, REPO);
  assert.equal(r.tabele[0].assets[0].sha256, HEX_EXE);
  const base = { version: v('1.0.4'), platform: 'win32', arch: 'x64', feedBase: 'x', app: 'tabele' };
  assert.equal(findUpdate(r.tabele, { ...base, lang: 'bs' }).notes, '• Brže otvaranje velikih datoteka\n• Ispravljeno štampanje');
  assert.equal(findUpdate(r.tabele, { ...base, lang: 'en' }).notes, '• Faster opening of large files\n• Fixes printing');
  assert.equal(findUpdate(r.tabele, base).notes, '• Faster opening of large files\n• Fixes printing', 'no lang: English');
  assert.equal(findUpdate(r.tabele, { ...base, lang: 'de' }).notes, '• Faster opening of large files\n• Fixes printing');
});

test('release notes per platform: [mac] / [win] tags and "macOS:" / "Mac:" / "Windows:" items', () => {
  // the shape of tabele-v1.0.5's body, with its shortcut item split by platform
  const body = [
    '**Tabele 1.0.5** for macOS 13 or later (Apple Silicon and Intel) and Windows 10 or 11 (64-bit).',
    '',
    '## English',
    '',
    '- [mac] Export as PDF… has a shortcut: ⇧⌘E',
    '- [win] Export as PDF… has a shortcut: Ctrl+Shift+E',
    '- Old update downloads are removed',
    '- Windows: the installer waits until the app has closed',
    '- **macOS:** a Mac-only fix',
    '- Mac: another one',
    '',
    '## Bosanski',
    '',
    '- [mac] Izvezi kao PDF… ima prečicu: ⇧⌘E',
    '- [WIN] Izvezi kao PDF… ima prečicu: Ctrl+Shift+E',
    '- Stara preuzeta ažuriranja se brišu',
    '- Windows: instalacija čeka da se program zatvori',
    '',
    '## Install',
    '',
    '**Windows:** download `Tabele-1.0.5-win-x64-setup.exe`.',
    '',
    '## Checksums',
    '',
    `sha256(Tabele-1.0.5-win-x64-setup.exe)= ${HEX_EXE}`,
  ].join('\n');
  assert.deepEqual(releaseNotes(body, 'darwin'), {
    en: '• Export as PDF… has a shortcut: ⇧⌘E\n• Old update downloads are removed\n• macOS: a Mac-only fix\n• Mac: another one',
    bs: '• Izvezi kao PDF… ima prečicu: ⇧⌘E\n• Stara preuzeta ažuriranja se brišu',
  });
  assert.deepEqual(releaseNotes(body, 'win32'), {
    en: '• Export as PDF… has a shortcut: Ctrl+Shift+E\n• Old update downloads are removed\n• Windows: the installer waits until the app has closed',
    bs: '• Izvezi kao PDF… ima prečicu: Ctrl+Shift+E\n• Stara preuzeta ažuriranja se brišu\n• Windows: instalacija čeka da se program zatvori',
  });
  // no platform: every item, tags removed
  const all = releaseNotes(body);
  assert.match(all.en, /^• Export as PDF… has a shortcut: ⇧⌘E\n• Export as PDF… has a shortcut: Ctrl\+Shift\+E\n/);
  assert.doesNotMatch(all.en + all.bs, /\[(mac|win)\]/i);
  assert.equal(releaseNotes(body, 'linux').en, all.en, 'an unknown platform: everything');
  // what the update endpoint answers per platform and language; the Squirrel feed (macOS) has the Mac items
  const list = [release('tabele-v1.0.5', ['Tabele-1.0.5-universal.dmg', 'Tabele-1.0.5-universal.zip', 'Tabele-1.0.5-win-x64-setup.exe'], { body })];
  const r = normalizeReleases(list, REPO);
  const base = { version: v('1.0.4'), feedBase: 'x', app: 'tabele' };
  assert.equal(findUpdate(r.tabele, { ...base, platform: 'win32', arch: 'x64', lang: 'en' }).notes, releaseNotes(body, 'win32').en);
  assert.equal(findUpdate(r.tabele, { ...base, platform: 'win32', arch: 'x64', lang: 'bs' }).notes, releaseNotes(body, 'win32').bs);
  assert.doesNotMatch(findUpdate(r.tabele, { ...base, platform: 'win32', arch: 'x64', lang: 'bs' }).notes, /⌘/);
  assert.equal(findUpdate(r.tabele, { ...base, platform: 'darwin', arch: 'arm64', lang: 'bs' }).notes, releaseNotes(body, 'darwin').bs);
  assert.doesNotMatch(findUpdate(r.tabele, { ...base, platform: 'darwin', arch: 'arm64' }).notes, /Ctrl|Windows/);
  assert.equal(findSquirrel(r.tabele, { version: v('1.0.4'), arch: 'arm64' }).notes, releaseNotes(body, 'darwin').en);
  assert.equal(r.tabele[0].assets.find((a) => a.kind === 'exe').sha256, HEX_EXE);
  // a tagged item's sub-items and continuation lines go with it; numbered items and untagged sub-items stay
  const nested = '- [win] Windows only\n  continued\n    - its sub-item\n- For everyone\n    - [mac] a Mac sub-item\n    - a sub-item\n1. [mac] first\n2. second';
  assert.equal(releaseNotes(nested, 'darwin').en, '• For everyone\n  • a Mac sub-item\n  • a sub-item\n1. first\n2. second');
  assert.equal(releaseNotes(nested, 'win32').en, '• Windows only continued\n  • its sub-item\n• For everyone\n  • a sub-item\n2. second');
  // the words only count at the very start, followed by a colon
  assert.deepEqual(itemPlatform('Windows: x'), { platform: 'win32', text: 'Windows: x' });
  assert.deepEqual(itemPlatform('**Windows**: x'), { platform: 'win32', text: '**Windows**: x' });
  assert.deepEqual(itemPlatform('macOS : x'), { platform: 'darwin', text: 'macOS : x' });
  assert.deepEqual(itemPlatform('[mac]x'), { platform: 'darwin', text: 'x' });
  assert.deepEqual(itemPlatform('[Win]  x'), { platform: 'win32', text: 'x' });
  for (const t of ['Windows warns when …', 'On Windows: x', 'Machine: x', 'Mackintosh: x', '[linux] x', 'x [mac]']) assert.equal(itemPlatform(t).platform, null, t);
  // paragraphs (no list) are not filtered
  assert.equal(releaseNotes('Windows: better.', 'darwin').en, 'Windows: better.');
});

test('release notes: inline Markdown to plain text', () => {
  assert.equal(plainInline('**bold** __b__ *it* _it_ `code` ~~gone~~'), 'bold b it it code gone');
  assert.equal(plainInline('see [the page](https://x.example/a_(b)) and ![logo](i.png) <https://x.example>'), 'see the page and logo https://x.example');
  assert.equal(plainInline('<b>x</b> &amp; y &lt;3 \\*literal\\*'), 'x & y <3 *literal*');
  assert.equal(plainInline('snake_case_name and 2*3*4 stay'), 'snake_case_name and 2*3*4 stay');
});

test('normalizing drops drafts, prereleases, bad tags and foreign asset URLs', () => {
  const list = fixture();
  list.push(release('tekst-v9.0.0', ['Tekst-9.0.0-universal.dmg'], {
    assets: [{ name: 'Tekst-9.0.0-universal.dmg', state: 'uploaded', size: 1, browser_download_url: 'https://evil.example/Tekst.dmg' }],
    html_url: 'https://evil.example/release',
  }));
  const r = normalizeReleases(list, REPO);
  assert.deepEqual(r.tabele.map((x) => x.version.text), ['1.0.2', '1.0.1', '1.0.0']);
  assert.deepEqual(r.tekst.map((x) => x.version.text), ['9.0.0', '1.0.0']);
  assert.deepEqual(r.tekst[0].assets, []);
  assert.equal(r.tekst[0].page, `https://github.com/${REPO}/releases`);
  assert.deepEqual(r.prezentacije, []);
  assert.equal(r.tabele[0].assets.find((a) => a.kind === 'exe').sha256, HEX_EXE);
  assert.equal(r.tabele[0].notes.en.includes('\r'), false);
  assert.deepEqual(normalizeReleases({ message: 'Not Found' }, REPO).tabele, []);
});

test('asset selection per platform and architecture', () => {
  const r = normalizeReleases(fixture(), REPO);
  const base = { feedBase: 'https://dokumenti.omnitask.ba', app: 'tabele' };

  // universal dmg serves both arches; the zip enables Squirrel.Mac
  for (const arch of ['arm64', 'x64']) {
    const u = findUpdate(r.tabele, { ...base, version: v('1.0.1'), platform: 'darwin', arch });
    assert.equal(u.update, true);
    assert.equal(u.latest, '1.0.2');
    assert.equal(u.download, `${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.dmg`);
    assert.deepEqual(u.auto, { kind: 'squirrel-mac', feed: `https://dokumenti.omnitask.ba/api/updates/tabele/squirrel?version=1.0.1&arch=${arch}` });
    assert.equal(u.published, '2026-11-25T09:30:00.000Z');
    assert.equal(u.page, `https://github.com/${REPO}/releases/tag/tabele-v1.0.2`);
    assert.match(u.notes, /^Better charts\./);
  }
  // Windows x64 gets the installer with sha256 and size; arm64 Windows has no asset
  const w = findUpdate(r.tabele, { ...base, version: v('1.0.0'), platform: 'win32', arch: 'x64' });
  assert.equal(w.download, `${DL}/tabele-v1.0.2/Tabele-1.0.2-win-x64-setup.exe`);
  assert.deepEqual(w.auto, { kind: 'installer', url: w.download, sha256: HEX_EXE, size: 1000 });
  assert.deepEqual(findUpdate(r.tabele, { ...base, version: v('1.0.0'), platform: 'win32', arch: 'arm64' }), { ok: true, update: false, latest: '1.0.2' });

  // up to date, newer than published, prerelease client
  assert.deepEqual(findUpdate(r.tabele, { ...base, version: v('1.0.2'), platform: 'darwin', arch: 'arm64' }), { ok: true, update: false, latest: '1.0.2' });
  assert.equal(findUpdate(r.tabele, { ...base, version: v('1.1.0'), platform: 'darwin', arch: 'arm64' }).update, false);
  assert.equal(findUpdate(r.tabele, { ...base, version: v('1.0.2-beta.1'), platform: 'darwin', arch: 'arm64' }).update, true);

  // Tekst: only an arm64 dmg. arm64 client on 0.9.0 gets it; x64 client gets no update; no zip → auto null
  const t = findUpdate(r.tekst, { ...base, app: 'tekst', version: v('0.9.0'), platform: 'darwin', arch: 'arm64' });
  assert.equal(t.update, true);
  assert.equal(t.auto, null);
  assert.deepEqual(findUpdate(r.tekst, { ...base, app: 'tekst', version: v('0.9.0'), platform: 'darwin', arch: 'x64' }), { ok: true, update: false, latest: '1.0.0' });

  // no releases at all
  assert.deepEqual(findUpdate([], { ...base, version: v('1.0.0'), platform: 'darwin', arch: 'x64' }), { ok: true, update: false });
});

test('a newer release without a suitable asset falls back to the newest one that has it', () => {
  const list = [
    release('tabele-v1.0.3', ['Tabele-1.0.3-arm64.dmg']),
    release('tabele-v1.0.2', ['Tabele-1.0.2-universal.dmg']),
  ];
  const r = normalizeReleases(list, REPO);
  const u = findUpdate(r.tabele, { version: v('1.0.1'), platform: 'darwin', arch: 'x64', feedBase: 'x', app: 'tabele' });
  assert.equal(u.latest, '1.0.2');
  assert.equal(u.download, `${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.dmg`);
});

test('squirrel selection', () => {
  const r = normalizeReleases(fixture(), REPO);
  assert.deepEqual(findSquirrel(r.tabele, { version: v('1.0.1'), arch: 'arm64' }), {
    url: `${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.zip`,
    name: '1.0.2',
    notes: r.tabele[0].notes.en,
    pub_date: '2026-11-25T09:30:00.000Z',
  });
  assert.equal(findSquirrel(r.tabele, { version: v('1.0.2'), arch: 'arm64' }), null);
  assert.equal(findSquirrel(r.tekst, { version: v('0.1.0'), arch: 'arm64' }), null); // no zip
  assert.equal(findSquirrel(null, { version: v('0.1.0'), arch: 'arm64' }), null);
});

// ---------- cache ----------

function releasesFetch(list = fixture()) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (fn.fail) throw new Error('network down');
    if (fn.status) return new Response('{"message":"x"}', { status: fn.status });
    if (fn.delay) await fn.delay;
    return new Response(JSON.stringify(list), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

function feedWith(fetch, env = {}) {
  const clock = { t: 1_000_000 };
  const logs = [];
  const feed = new UpdateFeed({ config: loadConfig({ GITHUB_TOKEN: 'tok', ...env }), fetch, clock: () => clock.t, log: (l) => logs.push(l) });
  return { feed, clock, logs };
}

test('feed: request shape, caching, one in-flight refresh', async () => {
  const f = releasesFetch();
  let release;
  f.delay = new Promise((r) => { release = r; });
  const { feed, clock } = feedWith(f);
  const p = Promise.all([feed.get(), feed.get(), feed.get()]);
  release();
  const [a, b, c] = await p;
  assert.equal(f.calls.length, 1);
  assert.ok(a === b && b === c && a.apps.tabele.length === 3);
  assert.equal(f.calls[0].url, `https://api.github.com/repos/${REPO}/releases?per_page=100`);
  assert.equal(f.calls[0].init.headers['user-agent'], 'dokumenti-updates');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer tok');
  assert.equal(f.calls[0].init.method, undefined); // GET

  clock.t += 599_000;
  await feed.get();
  assert.equal(f.calls.length, 1);
  clock.t += 2_000;
  await feed.get();
  assert.equal(f.calls.length, 2);
});

test('feed: cache lifetime from UPDATES_CACHE_SECONDS', async () => {
  const f = releasesFetch();
  const { feed, clock } = feedWith(f, { UPDATES_CACHE_SECONDS: '30' });
  await feed.get();
  clock.t += 31_000;
  await feed.get();
  assert.equal(f.calls.length, 2);
});

test('feed: stale-while-error and no-data fallback', async () => {
  const f = releasesFetch();
  const { feed, clock, logs } = feedWith(f);
  const good = await feed.get();
  f.fail = true;
  clock.t += 601_000;
  assert.equal(await feed.get(), good); // stale data served
  assert.equal(f.calls.length, 2);
  assert.match(logs.join('\n'), /github failed: network down/);
  assert.equal(await feed.get(), good); // no hammering right after a failure
  assert.equal(f.calls.length, 2);
  clock.t += 61_000;
  f.fail = false;
  assert.notEqual(await feed.get(), good); // recovered
  assert.equal(f.calls.length, 3);

  const g = releasesFetch();
  g.status = 500;
  const empty = feedWith(g);
  assert.equal(await empty.feed.get(), null);
  assert.equal(empty.feed.lastError, 'status 500');
});

test('feed: retries without the token when it is refused', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(init.headers.authorization);
    if (init.headers.authorization) return new Response('{}', { status: 403 });
    return new Response(JSON.stringify(fixture()), { status: 200 });
  };
  const { feed } = feedWith(fetch);
  assert.equal((await feed.get()).apps.tabele.length, 3);
  assert.deepEqual(calls, ['Bearer tok', undefined]);
});

// ---------- endpoints ----------

test('GET /api/updates/<app>: update, no update, headers', async () => {
  const f = releasesFetch();
  const s = await start({ fetch: f });
  try {
    const r = await s.req('/api/updates/tabele?version=1.0.1&platform=darwin&arch=arm64');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.equal(r.headers.get('set-cookie'), null);
    const body = await r.json();
    assert.deepEqual(Object.keys(body), ['ok', 'update', 'latest', 'notes', 'published', 'page', 'download', 'auto']);
    assert.equal(body.update, true);
    assert.equal(body.auto.kind, 'squirrel-mac');
    assert.equal(body.auto.feed, 'https://dokumenti.omnitask.ba/api/updates/tabele/squirrel?version=1.0.1&arch=arm64');

    const w = await (await s.req('/api/updates/tabele?version=1.0.1&platform=win32&arch=x64')).json();
    assert.deepEqual(w.auto, { kind: 'installer', url: `${DL}/tabele-v1.0.2/Tabele-1.0.2-win-x64-setup.exe`, sha256: HEX_EXE, size: 1000 });

    // lang: optional, picks the notes' language; an unknown value is no error (English)
    for (const lang of ['bs', 'en', 'xx', '']) {
      const l = await s.req(`/api/updates/tabele?version=1.0.1&platform=darwin&arch=arm64&lang=${lang}`);
      assert.equal(l.status, 200, lang);
      assert.equal((await l.json()).notes, 'Better charts.', lang);
    }

    const same = await s.req('/api/updates/tabele?version=1.0.2&platform=darwin&arch=x64');
    assert.deepEqual(await same.json(), { ok: true, update: false, latest: '1.0.2' });
    assert.equal(same.headers.get('cache-control'), 'public, max-age=300');

    const head = await s.req('/api/updates/tabele?version=1.0.2&platform=darwin&arch=x64', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(f.calls.length, 1); // cached

    // nothing stored, query string not logged
    assert.ok(!s.logs.some((l) => l.includes('version=') || l.includes('1.0.1')));
    const tables = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    for (const t of tables) {
      if (t.startsWith('sqlite_')) continue;
      assert.equal(s.db.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n, 0, t);
    }
  } finally { await s.close(); }
});

test('GET /api/updates/<app>/squirrel: 200 and 204', async () => {
  const s = await start({ fetch: releasesFetch() });
  try {
    const r = await s.req('/api/updates/tabele/squirrel?version=1.0.1&arch=x64');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    const body = await r.json();
    assert.deepEqual(Object.keys(body), ['url', 'name', 'notes', 'pub_date']);
    assert.equal(body.url, `${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.zip`);
    assert.equal(body.name, '1.0.2');
    assert.equal(body.pub_date, '2026-11-25T09:30:00.000Z');

    for (const q of ['/api/updates/tabele/squirrel?version=1.0.2&arch=x64', '/api/updates/tekst/squirrel?version=0.1.0&arch=arm64']) {
      const n = await s.req(q);
      assert.equal(n.status, 204, q);
      assert.equal(n.headers.get('cache-control'), 'public, max-age=300');
      assert.equal(await n.text(), '');
    }
  } finally { await s.close(); }
});

test('update endpoints never fail when GitHub is down and there is no data', async () => {
  const s = await start(); // default fetch throws
  try {
    const r = await s.req('/api/updates/tabele?version=1.0.1&platform=darwin&arch=arm64');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, update: false });
    assert.equal((await s.req('/api/updates/tabele/squirrel?version=1.0.1&arch=arm64')).status, 204);
    assert.equal((await s.req('/api/updates/prezentacije?version=0.0.1&platform=win32&arch=x64')).status, 200);
  } finally { await s.close(); }
});

test('update endpoints validate app, version, platform and arch', async () => {
  const s = await start({ fetch: releasesFetch() });
  try {
    const cases = [
      ['/api/updates/word?version=1.0.0&platform=darwin&arch=x64', 'app'],
      ['/api/updates/Tabele?version=1.0.0&platform=darwin&arch=x64', 'app'],
      ['/api/updates/tabele?platform=darwin&arch=x64', 'version'],
      ['/api/updates/tabele?version=1.0&platform=darwin&arch=x64', 'version'],
      ['/api/updates/tabele?version=1.0.0&platform=linux&arch=x64', 'platform'],
      ['/api/updates/tabele?version=1.0.0&arch=x64', 'platform'],
      ['/api/updates/tabele?version=1.0.0&platform=darwin&arch=ia32', 'arch'],
      ['/api/updates/tabele?version=1.0.0&platform=darwin', 'arch'],
      ['/api/updates/word/squirrel?version=1.0.0&arch=x64', 'app'],
      ['/api/updates/tabele/squirrel?version=x&arch=x64', 'version'],
      ['/api/updates/tabele/squirrel?version=1.0.0&arch=universal', 'arch'],
    ];
    for (const [path, field] of cases) {
      const r = await s.req(path);
      assert.equal(r.status, 400, path);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await r.json(), { ok: false, error: 'invalid', field }, path);
    }
    const post = await s.req('/api/updates/tabele?version=1.0.0&platform=darwin&arch=x64', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    assert.equal((await s.req('/api/updates/tabele/other')).status, 404);
  } finally { await s.close(); }
});

test('update endpoints have a generous per-client limit', async () => {
  const s = await start({ fetch: releasesFetch(), env: { UPDATES_PER_IP: '3' } });
  try {
    const q = '/api/updates/tabele?version=1.0.1&platform=darwin&arch=x64';
    const h = (ip) => ({ headers: { 'cf-connecting-ip': ip } });
    for (let i = 0; i < 3; i++) assert.equal((await s.req(q, h('1.1.1.1'))).status, 200);
    const limited = await s.req('/api/updates/tabele/squirrel?version=1.0.1&arch=x64', h('1.1.1.1'));
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { ok: false, error: 'rate_limited' });
    assert.equal((await s.req(q, h('2.2.2.2'))).status, 200);
    s.clock.t += 3600_000;
    assert.equal((await s.req(q, h('1.1.1.1'))).status, 200);
  } finally { await s.close(); }
  assert.equal(loadConfig({}).updatesPerIp, 120);
  assert.equal(loadConfig({}).updatesCacheSeconds, 600);
});

// ---------- anonymous install counting ----------

const countRows = (s) => s.db.prepare('SELECT day, app, version, platform, arch, first, daily FROM install_counts ORDER BY day, app, version, platform, arch').all().map((r) => ({ ...r }));

test('update check counts first=1 / daily=1 into anonymous daily totals', async () => {
  const s = await start({ fetch: releasesFetch() });
  try {
    const q = (extra, base = 'version=1.0.1&platform=darwin&arch=arm64') => s.req(`/api/updates/tabele?${base}${extra}`);
    const r = await q('&first=1&daily=1');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store', 'a counted check is never answered from a shared cache');
    const body = await r.json();
    assert.equal(body.update, true);
    assert.ok(!/first|daily/.test(body.auto.feed), 'the Squirrel feed URL carries no flag');
    await q('&daily=1');
    await q('&daily=1');
    await q('&first=1');
    await q('&daily=1', 'version=1.0.2&platform=win32&arch=x64');
    const plain = await q('');
    assert.equal(plain.headers.get('cache-control'), 'public, max-age=300', 'an uncounted check stays cacheable');
    assert.deepEqual(countRows(s), [
      { day: '2026-12-01', app: 'tabele', version: '1.0.1', platform: 'darwin', arch: 'arm64', first: 2, daily: 3 },
      { day: '2026-12-01', app: 'tabele', version: '1.0.2', platform: 'win32', arch: 'x64', first: 0, daily: 1 },
    ]);
    // the day is the server's UTC date
    s.clock.t = Date.parse('2026-12-02T00:00:05Z');
    await q('&daily=1');
    assert.deepEqual(countRows(s).filter((x) => x.day === '2026-12-02'),
      [{ day: '2026-12-02', app: 'tabele', version: '1.0.1', platform: 'darwin', arch: 'arm64', first: 0, daily: 1 }]);
    // nothing else is stored: no IP, user agent or time, no other table touched
    const cols = s.db.prepare("SELECT name FROM pragma_table_info('install_counts')").all().map((c) => c.name);
    assert.deepEqual(cols, ['day', 'app', 'version', 'platform', 'arch', 'first', 'daily']);
    for (const t of s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((x) => x.name)) {
      if (t.startsWith('sqlite_') || t === 'install_counts') continue;
      assert.equal(s.db.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n, 0, t);
    }
    assert.ok(!s.logs.some((l) => /first|daily|version=/.test(l)), 'the query string is not logged');
  } finally { await s.close(); }
});

test('count flags other than exactly 1, on invalid requests, on HEAD and on the Squirrel feed are ignored', async () => {
  const s = await start({ fetch: releasesFetch() });
  try {
    const B = '/api/updates/tabele?version=1.0.1&platform=darwin&arch=arm64';
    for (const extra of ['&first=true', '&first=2', '&first=', '&daily=01', '&daily=1.0', '&daily= 1', '&first', '&First=1', '&DAILY=1', '&first=yes&daily=on']) {
      const r = await s.req(B + extra);
      assert.equal(r.status, 200, extra);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=300', extra);
    }
    for (const path of [
      '/api/updates/tabele?version=1.0&platform=darwin&arch=arm64&first=1&daily=1',
      '/api/updates/tabele?version=1.0.1&platform=linux&arch=arm64&first=1&daily=1',
      '/api/updates/tabele?version=1.0.1&platform=darwin&first=1&daily=1',
      '/api/updates/word?version=1.0.1&platform=darwin&arch=arm64&first=1&daily=1',
    ]) assert.equal((await s.req(path)).status, 400, path);
    assert.equal((await s.req('/api/updates/tabele/squirrel?version=1.0.1&arch=arm64&first=1&daily=1')).status, 200);
    assert.equal((await s.req(B + '&first=1&daily=1', { method: 'HEAD' })).status, 200);
    assert.equal((await s.req(B + '&first=1&daily=1', { method: 'POST' })).status, 405);
    assert.deepEqual(countRows(s), []);
  } finally { await s.close(); }
});

test('a rate-limited check is not counted', async () => {
  const s = await start({ fetch: releasesFetch(), env: { UPDATES_PER_IP: '2' } });
  try {
    const h = { headers: { 'cf-connecting-ip': '1.1.1.1' } };
    const B = '/api/updates/tekst?version=1.0.0&platform=darwin&arch=x64&first=1&daily=1';
    assert.equal((await s.req(B, h)).status, 200);
    assert.equal((await s.req(B, h)).status, 200);
    const limited = await s.req(B, h);
    assert.equal(limited.status, 429);
    assert.deepEqual(countRows(s), [{ day: '2026-12-01', app: 'tekst', version: '1.0.0', platform: 'darwin', arch: 'x64', first: 2, daily: 2 }]);
  } finally { await s.close(); }
});

test('counting never fails the answer', async () => {
  const s = await start({ fetch: releasesFetch() });
  try {
    s.db.exec('DROP TABLE install_counts');
    const r = await s.req('/api/updates/tabele?version=1.0.1&platform=darwin&arch=arm64&first=1&daily=1');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).update, true);
    assert.ok(s.logs.some((l) => l.startsWith('updates: counting failed')));
    assert.ok(!s.logs.some((l) => / 500 /.test(l)));
  } finally { await s.close(); }
});

test('release assets keep GitHub download counts (admin only, never in an answer)', async () => {
  const list = fixture();
  list[2].assets[0].download_count = 7;
  list[2].assets[1].download_count = 3;
  list[2].assets[2].download_count = -1;
  const r = normalizeReleases(list, REPO);
  assert.deepEqual(r.tabele[0].assets.map((a) => [a.kind, a.downloads]), [['dmg', 7], ['zip', 3], ['exe', 0]]);
  const out = findUpdate(r.tabele, { version: v('1.0.1'), platform: 'win32', arch: 'x64', feedBase: 'https://x', app: 'tabele' });
  assert.ok(!JSON.stringify(out).includes('downloads'));
  assert.ok(!JSON.stringify(findSquirrel(r.tabele, { version: v('1.0.1'), arch: 'arm64' })).includes('downloads'));
});

// ---------- pages ----------

test('landing links straight to the newest universal DMG and Windows installer per app', async () => {
  const list = fixture();
  const s = await start({ fetch: releasesFetch(list) });
  try {
    const html = await (await s.req('/')).text();
    assert.match(html, new RegExp(`class="button" href="${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.dmg">Download Tabele`));
    // Tekst only has an arm64 DMG: link to its release page instead
    assert.match(html, new RegExp(`class="button" href="https://github.com/${REPO}/releases/tag/tekst-v1.0.0">Download Slova`));
    const bs = await (await s.req('/?lang=bs')).text();
    assert.match(bs, /Tabele-1\.0\.2-universal\.dmg">Preuzmi Tabele za Mac/);
    // Windows: the newest release's x64 installer, next to the Mac button
    assert.match(html, new RegExp(`class="button" href="${DL}/tabele-v1.0.2/Tabele-1.0.2-win-x64-setup.exe">Download Tabele for Windows`));
    assert.match(bs, /Tabele-1\.0\.2-win-x64-setup\.exe">Preuzmi Tabele za Windows/);
    // Tekst has no Windows installer: Mac only
    assert.doesNotMatch(html, /Download Slova for Windows/);
    assert.match(html, /Download Slova for Mac/);
  } finally { await s.close(); }
});

test('landing falls back to the releases page without data', async () => {
  const s = await start();
  try {
    const html = await (await s.req('/')).text();
    assert.match(html, new RegExp(`class="button" href="https://github.com/${REPO}/releases">Download Tabele`));
    assert.match(html, new RegExp(`class="button" href="https://github.com/${REPO}/releases">Download Slova`));
    assert.doesNotMatch(html, /Download [^<]* for Windows/);
    // the only Windows button without data is XML Prikaz's, to its Microsoft Store page
    assert.deepEqual(html.match(/>[^<]* for Windows[^<]*</g), ['>Get XML Prikaz for Windows (Microsoft Store)<']);
  } finally { await s.close(); }
});

test('privacy page explains update checks in both languages', async () => {
  const s = await start();
  try {
    const en = await (await s.req('/privacy')).text();
    assert.match(en, /Checking for new versions/);
    assert.match(en, /They send only the app name, its version and the system type/);
    assert.match(en, /turn this off in the app’s settings/);
    assert.match(en, /whether this is the app’s first check ever and its first check of the day/);
    assert.match(en, /The server keeps only daily totals: how many apps checked, by app, version and system type, and how many of them were checking for the first time\./);
    assert.match(en, /No identifier, IP address or time is stored with them, only the date\./);
    assert.doesNotMatch(en, /Nothing of this is stored/);
    const bs = await (await s.req('/privacy?lang=bs')).text();
    assert.match(bs, /Provjera novih verzija/);
    assert.match(bs, /šalju samo naziv aplikacije, njenu verziju i vrstu sistema/);
    assert.match(bs, /isključiti u postavkama aplikacije/);
    assert.match(bs, /prva provjera te aplikacije uopšte i njena prva provjera tog dana/);
    assert.match(bs, /Server čuva samo dnevne zbirne brojke: koliko je aplikacija provjeravalo, po aplikaciji, verziji i vrsti sistema, i koliko ih je provjeravalo prvi put\./);
    assert.match(bs, /Uz te brojke se ne čuva nijedan identifikator, IP adresa ni vrijeme, samo datum\./);
    assert.doesNotMatch(bs, /Ništa od toga se ne sprema/);
  } finally { await s.close(); }
});

// ---------- Tekst renamed Slova (1.1.0): tag prefix "slova" is an alias of the app key "tekst" ----------

const HEX_SLOVA = 'c'.repeat(64);
const HEX_TEKST = 'd'.repeat(64);

const TEKST_106 = () => release('tekst-v1.0.6',
  ['Tekst-1.0.6-universal.dmg', 'Tekst-1.0.6-universal.zip', 'Tekst-1.0.6-win-x64-setup.exe', 'Tekst-1.0.6-win-x64.zip'], {
    body: `## English\n\n- Fixes.\n\n## Checksums\n\nsha256(Tekst-1.0.6-win-x64-setup.exe)= ${HEX_TEKST}`,
    published_at: '2026-11-30T10:00:00Z',
  });
const SLOVA_110 = () => release('slova-v1.1.0',
  ['Slova-1.1.0-universal.dmg', 'Slova-1.1.0-universal.zip', 'Slova-1.1.0-win-x64-setup.exe', 'Slova-1.1.0-win-x64.zip'], {
    body: [
      '**Slova 1.1.0** (formerly Tekst).',
      '',
      '## English',
      '',
      '- Tekst is now called Slova',
      '- [mac] The app is renamed in Applications',
      '- [win] The installer moves the app to the Slova folder',
      '',
      '## Bosanski',
      '',
      '- Tekst se sada zove Slova',
      '- [mac] Aplikacija je preimenovana u folderu Applications',
      '- [win] Instalacija premješta aplikaciju u folder Slova',
      '',
      '## Checksums',
      '',
      `sha256(Slova-1.1.0-win-x64-setup.exe)= ${HEX_SLOVA}`,
    ].join('\n'),
    published_at: '2026-12-10T10:00:00Z',
  });

test('slova: tag prefix "slova" maps to the app key "tekst"; unknown prefixes are rejected', () => {
  const t = parseTag('slova-v1.1.0');
  assert.equal(t.app, 'tekst');
  assert.equal(t.version.text, '1.1.0');
  assert.equal(parseTag('tekst-v1.0.6').app, 'tekst'); // old tags keep working
  for (const bad of ['slovo-v1.1.0', 'Slova-v1.1.0', 'slova-1.1.0', 'slova-v1.1', 'slovatekst-v1.0.0', 'slova', 'constructor-v1.0.0', '__proto__-v1.0.0']) {
    assert.equal(parseTag(bad), null, bad);
  }
});

test('slova: tekst-v… and slova-v… releases form one list under "tekst", newest first', () => {
  // GitHub's order does not matter; an alias release of another app's prefix never lands elsewhere
  const r = normalizeReleases([TEKST_106(), release('tekst-v1.0.5', ['Tekst-1.0.5-universal.dmg']), SLOVA_110(), ...fixture()], REPO);
  assert.deepEqual(r.tekst.map((x) => x.tag), ['slova-v1.1.0', 'tekst-v1.0.6', 'tekst-v1.0.5', 'tekst-v1.0.0']);
  assert.ok(!Object.hasOwn(r, 'slova'));
  assert.deepEqual(r.tekst[0].assets.map((a) => [a.name, a.kind]), [
    ['Slova-1.1.0-universal.dmg', 'dmg'], ['Slova-1.1.0-universal.zip', 'zip'], ['Slova-1.1.0-win-x64-setup.exe', 'exe'],
  ]);
  assert.equal(r.tekst[0].assets[2].sha256, HEX_SLOVA);
  assert.equal(r.tekst[1].assets.find((a) => a.kind === 'exe').sha256, HEX_TEKST);
});

test('slova: a Tekst 1.0.6 client is offered Slova 1.1.0 on macOS and Windows, with per-platform and per-language notes', () => {
  const r = normalizeReleases([TEKST_106(), SLOVA_110()], REPO).tekst;
  const base = { version: v('1.0.6'), feedBase: 'https://dokumenti.omnitask.ba', app: 'tekst' };

  const mac = findUpdate(r, { ...base, platform: 'darwin', arch: 'arm64' });
  assert.equal(mac.update, true);
  assert.equal(mac.latest, '1.1.0');
  assert.equal(mac.download, `${DL}/slova-v1.1.0/Slova-1.1.0-universal.dmg`);
  assert.deepEqual(mac.auto, { kind: 'squirrel-mac', feed: 'https://dokumenti.omnitask.ba/api/updates/tekst/squirrel?version=1.0.6&arch=arm64' });
  assert.equal(mac.notes, '• Tekst is now called Slova\n• The app is renamed in Applications');
  assert.equal(findUpdate(r, { ...base, platform: 'darwin', arch: 'x64', lang: 'bs' }).notes,
    '• Tekst se sada zove Slova\n• Aplikacija je preimenovana u folderu Applications');

  const win = findUpdate(r, { ...base, platform: 'win32', arch: 'x64', lang: 'bs' });
  assert.equal(win.update, true);
  assert.deepEqual(win.auto, { kind: 'installer', url: `${DL}/slova-v1.1.0/Slova-1.1.0-win-x64-setup.exe`, sha256: HEX_SLOVA, size: 1000 });
  assert.equal(win.notes, '• Tekst se sada zove Slova\n• Instalacija premješta aplikaciju u folder Slova');
  assert.equal(findUpdate(r, { ...base, platform: 'win32', arch: 'x64' }).notes,
    '• Tekst is now called Slova\n• The installer moves the app to the Slova folder');

  // Squirrel.Mac gets the Slova zip
  assert.equal(findSquirrel(r, { version: v('1.0.6'), arch: 'x64' }).url, `${DL}/slova-v1.1.0/Slova-1.1.0-universal.zip`);
  // Slova 1.1.0 itself (still sending app=tekst): no update
  assert.deepEqual(findUpdate(r, { ...base, version: v('1.1.0'), platform: 'win32', arch: 'x64' }), { ok: true, update: false, latest: '1.1.0' });
  assert.equal(findSquirrel(r, { version: v('1.1.0'), arch: 'arm64' }), null);
});

test('slova: the sha256 line must name the new asset; a line with the old Tekst name does not count', () => {
  const rel = SLOVA_110();
  rel.body = `- Fixes\n\nsha256(Tekst-1.1.0-win-x64-setup.exe)= ${HEX_SLOVA}`;
  const r = normalizeReleases([rel], REPO).tekst;
  const win = findUpdate(r, { version: v('1.0.6'), platform: 'win32', arch: 'x64', feedBase: 'https://x', app: 'tekst' });
  assert.equal(win.update, true);
  assert.equal(win.auto.sha256, null); // the app then offers "Download…" only
});

test('slova: GET /api/updates/tekst and its Squirrel feed serve the slova-v release to old Tekst clients', async () => {
  const s = await start({ fetch: releasesFetch([TEKST_106(), SLOVA_110()]) });
  try {
    const mac = await (await s.req('/api/updates/tekst?version=1.0.6&platform=darwin&arch=arm64&lang=bs')).json();
    assert.equal(mac.latest, '1.1.0');
    assert.equal(mac.auto.feed, 'https://dokumenti.omnitask.ba/api/updates/tekst/squirrel?version=1.0.6&arch=arm64');
    assert.equal(mac.page, `https://github.com/${REPO}/releases/tag/slova-v1.1.0`);
    const sq = await s.req('/api/updates/tekst/squirrel?version=1.0.6&arch=arm64');
    assert.equal(sq.status, 200);
    assert.deepEqual(await sq.json(), {
      url: `${DL}/slova-v1.1.0/Slova-1.1.0-universal.zip`, name: '1.1.0',
      notes: '• Tekst is now called Slova\n• The app is renamed in Applications', pub_date: '2026-12-10T10:00:00.000Z',
    });
    const win = await (await s.req('/api/updates/tekst?version=1.0.6&platform=win32&arch=x64')).json();
    assert.equal(win.auto.url, `${DL}/slova-v1.1.0/Slova-1.1.0-win-x64-setup.exe`);
    assert.equal(win.auto.sha256, HEX_SLOVA);
    // there is no separate "slova" key
    const none = await s.req('/api/updates/slova?version=1.0.6&platform=darwin&arch=arm64');
    assert.equal(none.status, 400);
    assert.deepEqual(await none.json(), { ok: false, error: 'invalid', field: 'app' });
  } finally { await s.close(); }
});

test('slova: landing shows "Slova" with the Tekst 1.0.6 files before the first Slova release, the Slova files after', async () => {
  const before = await start({ fetch: releasesFetch([TEKST_106(), ...fixture().slice(0, 5)]) });
  try {
    const en = await (await before.req('/')).text();
    const bs = await (await before.req('/?lang=bs')).text();
    assert.match(en, /<article class="card app app-tekst">\s*<h2><span class="dot" aria-hidden="true"><\/span>Slova<\/h2>/);
    assert.match(en, /Imports \.doc\. <span class="muted">\(formerly Tekst\)<\/span>/);
    assert.match(bs, /Uvozi \.doc\. <span class="muted">\(ranije Tekst\)<\/span>/);
    assert.match(en, new RegExp(`href="${DL}/tekst-v1.0.6/Tekst-1.0.6-universal.dmg">Download Slova for Mac<`));
    assert.match(en, new RegExp(`href="${DL}/tekst-v1.0.6/Tekst-1.0.6-win-x64-setup.exe">Download Slova for Windows<`));
    assert.match(bs, new RegExp(`href="${DL}/tekst-v1.0.6/Tekst-1.0.6-universal.dmg">Preuzmi Slova za Mac<`));
    assert.match(bs, new RegExp(`href="${DL}/tekst-v1.0.6/Tekst-1.0.6-win-x64-setup.exe">Preuzmi Slova za Windows<`));
    assert.doesNotMatch(en, />Tekst<\/h2>|Download Tekst/);
    assert.doesNotMatch(bs, />Tekst<\/h2>|Preuzmi Tekst/);
  } finally { await before.close(); }

  const after = await start({ fetch: releasesFetch([TEKST_106(), SLOVA_110(), ...fixture().slice(0, 5)]) });
  try {
    for (const [q, mac, win] of [['/', 'Download Slova for Mac', 'Download Slova for Windows'], ['/?lang=bs', 'Preuzmi Slova za Mac', 'Preuzmi Slova za Windows']]) {
      const page = await (await after.req(q)).text();
      assert.match(page, new RegExp(`href="${DL}/slova-v1.1.0/Slova-1.1.0-universal.dmg">${mac}<`), q);
      assert.match(page, new RegExp(`href="${DL}/slova-v1.1.0/Slova-1.1.0-win-x64-setup.exe">${win}<`), q);
      assert.doesNotMatch(page, /Tekst-1\.0\.6/, q);
      // Tabele is untouched
      assert.match(page, new RegExp(`href="${DL}/tabele-v1.0.2/Tabele-1.0.2-universal.dmg">`), q);
    }
  } finally { await after.close(); }
});
