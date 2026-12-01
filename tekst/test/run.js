'use strict';
// npm test: everything that can be checked in plain Node (no Electron).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { makeSample, MARKER_TEXT } = require('../scripts/make-sample');
const { checkDocx, readDocx, plainText } = require('./docx-check');
const i18n = require('../src/i18n');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-test-'));
let failed = 0;
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.message || e));
  }
}

(async () => {
  const sample = path.join(root, 'sample.docx');

  await test('sample.docx is (re)generated with the docx package', async () => {
    await makeSample(sample);
    assert.ok(fs.statSync(sample).size > 5000);
  });

  await test('sample.docx contains every feature the smoke test relies on', async () => {
    const checks = await checkDocx(sample, { mustContain: [MARKER_TEXT.title, MARKER_TEXT.intro, 'čćžšđ ČĆŽŠĐ', 'Sarajevo', 'First bullet point', 'Step three'] });
    const bad = checks.filter(c => !c.ok);
    assert.deepStrictEqual(bad.map(c => c.name), [], JSON.stringify(bad));
  });

  await test('docx checker rejects a document without the marker', async () => {
    const checks = await checkDocx(sample, { mustContain: ['definitely not in the file'] });
    assert.ok(checks.some(c => !c.ok));
  });

  await test('textutil converts .rtf → .docx (conversion path used for .doc/.rtf/.odt)', async () => {
    const txt = path.join(tmp, 'in.txt');
    fs.writeFileSync(txt, 'RTF probe čćžšđ ČĆŽŠĐ\nSecond line\n');
    const rtf = path.join(tmp, 'in.rtf');
    execFileSync('/usr/bin/textutil', ['-convert', 'rtf', '-output', rtf, txt]);
    const docx = path.join(tmp, 'in.docx');
    execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', docx, rtf]);
    const { read } = await readDocx(docx);
    assert.ok(plainText(await read('word/document.xml')).includes('RTF probe čćžšđ ČĆŽŠĐ'));
  });

  await test('i18n: en.json and bs.json have identical key sets', () => {
    const en = Object.keys(i18n.DICTIONARIES.en).sort();
    const bs = Object.keys(i18n.DICTIONARIES.bs).sort();
    assert.deepStrictEqual(bs.filter(k => !en.includes(k)), [], 'only in bs');
    assert.deepStrictEqual(en.filter(k => !bs.includes(k)), [], 'only in en');
    for (const k of bs) assert.ok(String(i18n.DICTIONARIES.bs[k]).length > 0, 'empty bs value ' + k);
  });

  await test('i18n: t() translates, interpolates and falls back to English', () => {
    i18n.setLanguage('bs');
    assert.strictEqual(i18n.t('menu.file'), 'Datoteka');
    assert.strictEqual(i18n.t('menu.file.saveAs'), 'Sačuvaj kao…');
    assert.strictEqual(i18n.t('doc.untitledN', { n: 3 }), 'Bez naslova 3');
    assert.ok(i18n.t('dialog.savePrompt.message', { name: 'a.docx' }).startsWith('Želite li sačuvati izmjene'));
    // missing Bosnian key → English
    delete i18n.DICTIONARIES.bs['menu.edit'];
    assert.strictEqual(i18n.t('menu.edit'), 'Edit');
    i18n.DICTIONARIES.bs['menu.edit'] = 'Uredi';
    assert.strictEqual(i18n.t('no.such.key'), 'no.such.key');
    i18n.setLanguage('xx');
    assert.strictEqual(i18n.getLanguage(), 'en');
    assert.strictEqual(i18n.t('menu.file'), 'File');
  });

  await test('i18n: first-run default language from the system locale', () => {
    assert.strictEqual(i18n.defaultLanguageFor(['bs-BA']), 'bs');
    assert.strictEqual(i18n.defaultLanguageFor(['hr']), 'bs');
    assert.strictEqual(i18n.defaultLanguageFor(['sr-Latn-RS', 'en']), 'bs');
    assert.strictEqual(i18n.defaultLanguageFor(['en-US', 'bs']), 'en');
    assert.strictEqual(i18n.defaultLanguageFor(['de-DE']), 'en');
    assert.strictEqual(i18n.defaultLanguageFor([]), 'en');
  });

  await test('i18n: SuperDoc toolbar strings are handed over without prefix', () => {
    const bs = i18n.withPrefix('superdoc.toolbar.', 'bs');
    assert.strictEqual(bs.bold, 'Podebljano');
    assert.strictEqual(i18n.withPrefix('superdoc.toolbar.', 'en').bold, 'Bold');
  });

  await test('save-all: a stalled save names its stage', () => {
    const { stalledSaveMessage } = require('../src/main/save-target');
    assert.match(stalledSaveMessage('renderer', 60000), /did not respond within 60 s \(renderer not responding\)/);
    assert.match(stalledSaveMessage('export', 60000), /exporting the document within 60 s \(stage: export\)/);
    assert.match(stalledSaveMessage('write', 5000), /writing the file did not finish within 5 s \(stage: write\)/);
    assert.match(stalledSaveMessage(undefined, 1000), /stage: unknown/);
  });

  await test('every DOCX export keeps its window awake (export stalls in hidden/minimised/covered windows otherwise)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'app.js'), 'utf8');
    assert.strictEqual((src.match(/superdoc\.export\(/g) || []).length, 1, 'superdoc.export() is called only from exportBytes()');
    const fn = src.slice(src.indexOf('async function exportBytes()'), src.indexOf('async function save('));
    assert.ok(fn.indexOf("api.invoke('doc:keepAwake', true)") >= 0 && fn.indexOf("api.invoke('doc:keepAwake', true)") < fn.indexOf('superdoc.export('), 'keepAwake before the export');
    assert.match(fn, /finally \{\s*api\.invoke\('doc:keepAwake', false\)/, 'released in finally');
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /handle\('doc:keepAwake'/);
    assert.match(main, /setBackgroundThrottling\(doc\.awake > 0 \? false : doc\.throttling\)/);
  });

  await test('save-all targets: .docx in place, converted/untitled get a new non-overwriting .docx', () => {
    const { saveTarget, untitledName } = require('../src/main/save-target');
    const existing = new Set(['/w/Report.docx', '/w/Notes.docx', '/w/Notes 2.docx', '/d/Untitled 2026-03-04 050607.docx']);
    const exists = p => existing.has(p);
    const now = new Date(2026, 2, 4, 5, 6, 7);
    const o = { documentsDir: '/d', now, exists };
    assert.strictEqual(untitledName(now), 'Untitled 2026-03-04 050607');
    assert.strictEqual(saveTarget({ filePath: '/w/Report.docx', canSaveInPlace: true }, o), '/w/Report.docx');
    assert.strictEqual(saveTarget({ filePath: '/w/Letter.rtf', canSaveInPlace: false }, o), '/w/Letter.docx');
    assert.strictEqual(saveTarget({ filePath: '/w/Report.odt', canSaveInPlace: false }, o), '/w/Report 2.docx');
    assert.strictEqual(saveTarget({ filePath: '/w/Notes.DOC', canSaveInPlace: false }, o), '/w/Notes 3.docx');
    assert.strictEqual(saveTarget({ filePath: null, canSaveInPlace: false }, o), '/d/Untitled 2026-03-04 050607 2.docx');
    assert.strictEqual(saveTarget({ filePath: null }, { ...o, now: new Date(2026, 11, 31, 23, 59, 1) }), '/d/Untitled 2026-12-31 235901.docx');
    // real filesystem: never returns an existing file
    fs.writeFileSync(path.join(tmp, 'Real.docx'), 'x');
    assert.strictEqual(saveTarget({ filePath: path.join(tmp, 'Real.rtf') }, { documentsDir: tmp }), path.join(tmp, 'Real 2.docx'));
  });

  await test('toolbar layout: the mode is decided from ALL groups, so every tab gets the same one', () => {
    const { decide } = require('../src/renderer/generated/toolbar.js');
    const N = { home: 871, insert: 712, page: 465, review: 932 }; // the groups' one-row widths (English)
    const at = (w, naturals) => decide({ inner: w - 24, gap: 8, primaryOneLine: 292, groupsMin: 560, inset: 0, naturals });
    for (const w of [700, 1000, 1130, 1204, 1300, 1440, 1600]) {
      const all = at(w, Object.values(N));
      // the same answer whichever group is shown first (the input order does not matter)
      for (const g of Object.keys(N)) assert.deepStrictEqual(at(w, [N[g], ...Object.values(N).filter(v => v !== N[g])]), all, w + 'px ' + g);
      // two-line as soon as ANY group needs it; one row only when every group fits
      const besides = w - 24 - 292 - 8;
      assert.strictEqual(all.multirow, !all.stacked && Object.values(N).some(n => n > besides + 0.5), w + 'px');
      if (all.stacked) assert.strictEqual(all.multirow, false);
    }
    // a narrow group alone would stay on one row; the widest one decides for all
    const w = Math.round(24 + 292 + 8 + (Math.min(...Object.values(N).filter(v => v > 560)) + Math.max(...Object.values(N))) / 2);
    assert.strictEqual(at(w, [Math.min(...Object.values(N))]).multirow, false);
    assert.strictEqual(at(w, Object.values(N)).multirow, true);
    // stacked depends only on the primary panel and the groups' basis, never on a group
    assert.strictEqual(at(700, []).stacked, true);
    assert.strictEqual(at(1600, Object.values(N)).multirow, false);
    // the boundary does not oscillate: just above / below the widest group's width
    const edge = 24 + 292 + 8 + Math.max(...Object.values(N));
    assert.strictEqual(at(edge + 1, Object.values(N)).multirow, false);
    assert.strictEqual(at(edge - 1, Object.values(N)).multirow, true);
  });

  await test('Dokumenti UI: synced tokens.css/components.css/icons.js/toolbar.js match ../dokumenti-ui byte for byte', () => {
    const { sync, SOURCE, TARGET, FILES, copyName } = require('../scripts/sync-ui');
    assert.ok(FILES.includes('icons/icons.js'), 'the icon pack is synced too');
    assert.ok(FILES.includes('toolbar.js'), 'the toolbar layout script is synced too');
    if (!FILES.every(f => fs.existsSync(path.join(TARGET, copyName(f))))) sync({ quiet: true });
    for (const f of FILES) {
      const copy = fs.readFileSync(path.join(TARGET, copyName(f)));
      if (fs.existsSync(SOURCE)) assert.ok(copy.equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs from ' + SOURCE + ' (run node scripts/sync-ui.js)');
      assert.ok(copy.length > 500, f + ' looks empty');
    }
    const { MAIN_TARGET, MAIN_FILES } = require('../scripts/sync-ui');
    for (const f of MAIN_FILES) {
      assert.ok(fs.readFileSync(path.join(MAIN_TARGET, copyName(f))).equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs (run node scripts/sync-ui.js)');
    }
    // and inside the packaged app, when one has been built
    const asarPath = path.join(root, 'dist', 'Tekst-darwin-arm64', 'Tekst.app', 'Contents', 'Resources', 'app.asar');
    if (fs.existsSync(asarPath)) {
      const asar = require('@electron/asar');
      for (const f of FILES) {
        const packed = asar.extractFile(asarPath, path.join('src', 'renderer', 'generated', copyName(f)));
        assert.ok(Buffer.from(packed).equals(fs.readFileSync(path.join(SOURCE, f))), 'packaged ' + f + ' differs from the shared source');
      }
    }
  });

  await test('Dokumenti UI: index.html loads the shared CSS before style.css and the icon pack before the app; root is dk-root dk-window data-app=tekst', () => {
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const at = href => html.indexOf(`href="${href}"`);
    assert.ok(at('generated/tokens.css') > 0 && at('generated/tokens.css') < at('generated/components.css') && at('generated/components.css') < at('style.css'));
    assert.ok(html.indexOf('src="generated/icons.js"') > 0 && html.indexOf('src="generated/icons.js"') < html.indexOf('src="build/app.js"'));
    assert.ok(html.indexOf('src="generated/toolbar.js"') > 0 && html.indexOf('src="generated/toolbar.js"') < html.indexOf('src="build/app.js"'));
    assert.ok(/<html[^>]*class="dk-root dk-window"[^>]*data-app="tekst"/.test(html));
    const buttons = html.match(/<button[^>]*data-cmd="[^"]+"[^>]*>/g);
    assert.strictEqual(buttons.length, 8); // New Open Save Save As | Print Export | Settings, Report a problem
    for (const b of buttons) {
      assert.ok(/class="dk-iconbtn"/.test(b), b);
      assert.ok(!/\btitle=/.test(b), 'native title on ' + b);
    }
  });

  await test('Dokumenti UI: style.css uses token variables, no hard-coded colours', () => {
    const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const literal = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(white|black|gray|grey)(?![\w-])/g);
    assert.deepStrictEqual(literal, null);
  });

  await test('i18n: every key used by index.html (incl. tooltip names) exists, non-empty, in en and bs', () => {
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const keys = [...html.matchAll(/data-i18n(?:-label)?="([^"]+)"/g)].map(m => m[1]);
    for (const k of ['toolbar.new', 'toolbar.open', 'toolbar.save', 'toolbar.saveAs', 'toolbar.print', 'toolbar.exportPdf', 'toolbar.settings']) assert.ok(keys.includes(k), 'missing in html: ' + k);
    for (const k of keys) {
      for (const lang of ['en', 'bs']) assert.ok(String(i18n.DICTIONARIES[lang][k] || '').length > 0, `${lang} lacks ${k}`);
    }
    // tooltips: localised name, shortcut shown separately in <kbd>
    assert.notStrictEqual(i18n.DICTIONARIES.bs['toolbar.save'], i18n.DICTIONARIES.en['toolbar.save']);
    for (const k of keys.filter(x => x.startsWith('toolbar.'))) assert.ok(!/[⌘⇧]/.test(i18n.DICTIONARIES.en[k] + i18n.DICTIONARIES.bs[k]), k + ' still carries a shortcut');
    const primary = html.slice(html.indexOf('id="filebar"'), html.indexOf('id="groups"'));
    assert.strictEqual((primary.match(/<kbd>/g) || []).length, 7); // every button but Report a problem (no shortcut)
  });

  await test('i18n: every key used by app.js, main.js and the menus exists, non-empty, in en and bs', () => {
    const src = ['src/renderer/src/app.js', 'src/main/main.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
    const keys = new Set([
      ...[...src.matchAll(/\bt\('([a-zA-Z][\w.]*)'(?!\s*\+)/g)].map(m => m[1]),
      ...[...src.matchAll(/\b(?:label|tip): '([a-z][\w]*\.[\w.]+)'/g)].map(m => m[1]),
      // keys built from a prefix in app.js
      ...['a4', 'letter'].flatMap(k => ['page.paper.' + k, 'page.paper.' + k + '.size']),
      ...['normal', 'narrow', 'wide'].flatMap(k => ['page.margins.' + k, 'page.margins.' + k + '.desc']),
    ]);
    assert.ok(keys.size > 100, 'found only ' + keys.size + ' keys');
    const missing = [...keys].filter(k => !['en', 'bs'].every(l => String(i18n.DICTIONARIES[l][k] || '').length > 0));
    assert.deepStrictEqual(missing, []);
    // the agreed Bosnian wording
    const bs = i18n.DICTIONARIES.bs;
    assert.deepStrictEqual(['group.home', 'group.insert', 'group.page', 'group.review'].map(k => bs[k]), ['Početna', 'Umetni', 'Stranica', 'Pregled']);
    assert.deepStrictEqual(['ins.pageBreak', 'ins.table', 'ins.image', 'ins.link', 'page.size', 'page.portrait', 'page.landscape', 'page.margins', 'review.spelling', 'review.wordCount', 'review.comments', 'review.suggesting', 'review.accept', 'review.reject', 'menu.edit.findReplace', 'menu.file.print', 'menu.file.exportPdf', 'menu.file.openRecent'].map(k => bs[k]),
      ['Prijelom stranice', 'Tabela', 'Slika', 'Veza', 'Veličina papira', 'Uspravno', 'Položeno', 'Margine', 'Pravopis', 'Broj riječi', 'Komentari', 'Praćenje izmjena', 'Prihvati', 'Odbaci', 'Pronađi i zamijeni…', 'Štampaj…', 'Izvezi kao PDF…', 'Otvori nedavno']);
    i18n.setLanguage('bs');
    assert.strictEqual(i18n.t('status.page', { page: 1, pages: 3 }), 'Stranica 1 od 3');
    i18n.setLanguage('en');
  });

  await test('icons: no icon markup in Tekst\'s own renderer sources; every name used exists in the pack', () => {
    const files = ['src/renderer/index.html', 'src/renderer/style.css', ...fs.readdirSync(path.join(root, 'src/renderer/src')).map(f => 'src/renderer/src/' + f)];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), 'utf8');
      assert.ok(!/<path\b|<svg\b|<circle\b|<rect\b|<polyline\b|<line\b/i.test(text), 'icon markup in ' + f);
    }
    const Icons = require('../src/renderer/generated/icons.js');
    const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'src/renderer/src/app.js'), 'utf8');
    const reg = fs.readFileSync(path.join(root, 'src/renderer/src/icons.js'), 'utf8');
    const names = new Set([
      ...[...html.matchAll(/data-dk-icon="([^"]+)"/g)].map(m => m[1]),
      ...[...app.matchAll(/iconName: '([^']+)'/g)].map(m => m[1]),
      ...[...app.matchAll(/dkIcon = '([^']+)'/g)].map(m => m[1]),
      ...[...reg.slice(reg.indexOf('const SUPERDOC_ICONS')).matchAll(/: '([a-z-]+)'/g)].map(m => m[1]),
    ]);
    assert.ok(names.size > 40, 'only ' + names.size + ' icon names found');
    assert.deepStrictEqual([...names].filter(n => !Icons.has(n)), []);
  });

  await test('word and character counts (incl. Bosnian diacritics)', () => {
    const { countWords, countChars } = require('../src/shared/text-stats');
    assert.strictEqual(countWords(''), 0);
    assert.strictEqual(countWords('   '), 0);
    assert.strictEqual(countWords('Čađava šuma, žuti ćilim, đački dnevnik.'), 6);
    assert.strictEqual(countWords('čćžšđ ČĆŽŠĐ — Džemal-beg'), 3);
    assert.strictEqual(countWords("don't stop e-mail 275,524 3.5"), 5);
    assert.strictEqual(countWords('one\ntwo\n\nthree'), 3);
    assert.strictEqual(countWords('— – … , .'), 0);
    assert.strictEqual(countWords('naïve café'), 2);
    assert.strictEqual(countWords('cafe\u0301 bar'), 2); // combining accent stays in the word
    assert.deepStrictEqual(countChars('Đak ide'), { all: 7, noSpaces: 6 });
    assert.deepStrictEqual(countChars('ab\ncd'), { all: 4, noSpaces: 4 });
    assert.deepStrictEqual(countChars('cafe\u0301'), { all: 4, noSpaces: 4 });
  });

  await test('Open Recent: newest first, unique, max 10, no temporary files', () => {
    const r = require('../src/main/recent');
    let list = [];
    for (let i = 1; i <= 12; i++) list = r.addRecent(list, `/Users/x/Documents/d${i}.docx`);
    assert.strictEqual(list.length, 10);
    assert.strictEqual(list[0], '/Users/x/Documents/d12.docx');
    assert.strictEqual(list[9], '/Users/x/Documents/d3.docx');
    list = r.addRecent(list, '/Users/x/Documents/d5.docx');
    assert.strictEqual(list[0], '/Users/x/Documents/d5.docx');
    assert.strictEqual(list.filter(f => f.endsWith('/d5.docx')).length, 1);
    assert.strictEqual(list.length, 10);
    const tmp = os.tmpdir();
    for (const t of [path.join(tmp, 'a.docx'), '/private/var/folders/xy/T/tekst-smoke-1/saved.docx', '/tmp/x.docx', '/Users/x/tekst-smoke-abc/saved.docx'])
      assert.deepStrictEqual(r.addRecent(['/a.docx'], t, { tmpDirs: [tmp] }), ['/a.docx'], t);
    assert.ok(r.isTempPath('/var/folders/ab/cd/T/x.docx'));
    assert.ok(!r.isTempPath('/Users/x/Documents/Report.docx'));
    assert.deepStrictEqual(r.removeRecent(['/a.docx', '/b.docx'], '/a.docx'), ['/b.docx']);
    assert.deepStrictEqual(r.existingRecent(['/a', '/b', '/c'], f => f !== '/b'), ['/a', '/c']);
    assert.deepStrictEqual(r.addRecent(null, '/Users/x/n.docx'), ['/Users/x/n.docx']);
  });

  await test('package.json: AGPL licence, Electron 45, editor bundled (devDependency)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.license, 'AGPL-3.0-only');
    assert.ok(/^\^?45\./.test(pkg.devDependencies.electron));
    assert.ok(pkg.devDependencies.superdoc);
    assert.ok(!pkg.dependencies || !pkg.dependencies.superdoc);
  });


  // ---------------------------------------------------------------- licences, About, release
  const builtApp = path.join(root, 'dist', 'Tekst-darwin-arm64', 'Tekst.app');
  const runNode = (script, args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  await test('licence: LICENSE is the official AGPL-3.0 text; package.json licence, author, copyright, bundle id', () => {
    const lic = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
    assert.strictEqual(require('crypto').createHash('sha256').update(lic).digest('hex'), '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0', 'gnu.org agpl-3.0.txt');
    const pkg = require('../package.json');
    assert.strictEqual(pkg.license, 'AGPL-3.0-only');
    assert.strictEqual(pkg.author, 'OMNITASK d.o.o. Sarajevo');
    assert.strictEqual(pkg.copyright, 'Copyright © 2026 OMNITASK d.o.o. Sarajevo');
    assert.strictEqual(pkg.bundleId, 'app.omnitask.Tekst');
    assert.strictEqual(typeof pkg.repository.url, 'string');
    assert.ok(!/app\.tekst\.Tekst/.test(fs.readFileSync(path.join(root, 'scripts', 'build.js'), 'utf8')), 'bundle id only in package.json');
  });

  let bundleInfo = null;
  await test('third-party notices: every package in the renderer bundle (esbuild metafile) with its licence text', async () => {
    bundleInfo = await require('../scripts/bundle').analyse();
    const n = require('../scripts/notices').build({ bundle: bundleInfo });
    const listed = new Set(n.entries.map(e => e.name));
    const inputs = Object.keys(bundleInfo.metafile.inputs).filter(f => f.includes('node_modules/'));
    assert.ok(inputs.length > 50, 'metafile inputs ' + inputs.length);
    for (const f of inputs) {
      const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f.slice(f.lastIndexOf('node_modules/')));
      assert.ok(listed.has(m[1]), 'bundled but not in the notices: ' + m[1] + ' (' + f + ')');
    }
    for (const k of ['superdoc', 'vue', '@hocuspocus/provider', 'Electron']) assert.ok(listed.has(k), k);
    assert.ok(!listed.has('esbuild') && !listed.has('docx') && !listed.has('electron'), 'build tools are not listed');
    for (const e of n.entries) assert.ok(e.text.length > 100, `${e.name}: licence text too short`);
    assert.ok(!listed.has('@superdoc/docx-engine') && !/DOCX-ENGINE-LICENSE|docx-engine/i.test(n.text), 'no proprietary SuperDoc engine in the notices');
    assert.deepStrictEqual(n.warnings, [], 'no licence warnings (nothing outside the allow-list, nothing assumed)');
    // the two packages without a licence file carry their repository's LICENSE.md, with the source recorded
    for (const k of ['@hocuspocus/common', '@hocuspocus/provider']) {
      const e = n.entries.find(x => x.name === k);
      assert.ok(e && e.licence === 'MIT' && /Copyright \(c\) 2021, überdosis GbR/.test(e.text), k);
    }
    assert.match(n.text, /Licence comments found in the bundled code/);
  });

  await test('third-party notices: a fake disallowed licence fails; a public-release notices build passes with no exceptions', () => {
    const notices = require('../scripts/notices');
    const dir = fs.mkdtempSync(path.join(tmp, 'fakepkg-'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-nc', version: '0.0.1', license: 'CC-BY-NC-4.0' }));
    fs.writeFileSync(path.join(dir, 'LICENSE'), 'Attribution-NonCommercial 4.0 International');
    assert.throws(() => notices.build({ bundle: { legal: [] }, packages: [{ name: 'fake-nc', version: '0.0.1', dir }] }), /fake-nc@0\.0\.1: licence "CC-BY-NC-4\.0" is not on the allow-list/);
    const review = require('../scripts/licence-review.json');
    assert.deepStrictEqual(review.exceptions, {}, 'licence-review.json has no exceptions (no proprietary or non-allow-listed code)');
    const saved = process.env.DOKUMENTI_ALLOW_BLOCKED_LICENCES;
    delete process.env.DOKUMENTI_ALLOW_BLOCKED_LICENCES; // a real release never sets it; nothing may need it
    try {
      const pub = notices.build({ bundle: bundleInfo, publicRelease: true });
      assert.deepStrictEqual(pub.warnings, []);
      assert.ok(pub.entries.every(e => !e.exception), 'no entry accepted by an exception');
    } finally { if (saved !== undefined) process.env.DOKUMENTI_ALLOW_BLOCKED_LICENCES = saved; }
    runNode(path.join(root, '..', 'dokumenti-ui', 'scripts', 'notices.js'), ['--self-test']);
  });

  await test('open source only: superdoc pinned to 1.47.2; no @superdoc/docx-engine in package.json, the lockfile, node_modules or the bundle', () => {
    const pkg = require('../package.json');
    assert.strictEqual(pkg.devDependencies.superdoc, '1.47.2', 'superdoc is pinned exactly (2.x needs the proprietary @superdoc/docx-engine)');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'superdoc', 'package.json'), 'utf8')).version, '1.47.2', 'installed superdoc');
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    assert.ok(!Object.keys(deps).some(k => /docx-engine/.test(k)), 'package.json');
    const lock = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    assert.ok(!/@superdoc\/docx-engine/.test(lock), 'package-lock.json mentions @superdoc/docx-engine');
    const found = [];
    const walk = (dir, depth) => {
      if (depth > 6 || !fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const p = path.join(dir, e.name);
        if (/docx-engine/.test(e.name) && /@superdoc/.test(p)) found.push(p);
        if (e.name === 'node_modules' || e.name.startsWith('@') || dir.endsWith('node_modules') || /node_modules\/@[^/]+$/.test(dir)) walk(p, depth + 1);
      }
    };
    walk(path.join(root, 'node_modules'), 0);
    assert.deepStrictEqual(found, [], 'installed');
    const inputs = Object.keys(bundleInfo.metafile.inputs).concat(...Object.values(bundleInfo.metafile.outputs).map(o => Object.keys(o.inputs || {})));
    assert.ok(!inputs.some(f => /docx-engine/.test(f)), 'bundle metafile');
    const built = path.join(root, 'src', 'renderer', 'build');
    if (fs.existsSync(built)) assert.ok(!fs.readdirSync(built, { recursive: true }).some(f => /docx-engine/.test(String(f))), 'src/renderer/build');
  });

  await test('About: en and bs have identical key sets; About strings present, non-empty, same placeholders', () => {
    const en = require('../src/i18n/en.json'), bs = require('../src/i18n/bs.json');
    assert.deepStrictEqual(Object.keys(bs).sort(), Object.keys(en).sort());
    const keys = ['about.title', 'about.version', 'about.version.dev', 'about.licence', 'about.source.url', 'about.source.offer',
      'about.button.licence', 'about.button.notices', 'about.viewer.licence', 'about.viewer.notices', 'about.viewer.missing'];
    const ph = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join();
    for (const k of keys) {
      assert.ok(en[k] && bs[k], k);
      assert.strictEqual(ph(bs[k]), ph(en[k]), k + ' placeholders');
    }
    assert.strictEqual(en['about.licence'], 'Free software under the GNU Affero General Public License v3');
    assert.strictEqual(en['about.source.offer'], 'Source code: available on request from OMNITASK d.o.o. Sarajevo');
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.ok(/id: 'about'.*about\.open\(\)/.test(main) && !/role: 'about'/.test(main), 'menu item replaces the default panel');
  });

  // ------------------------------------------------------------------ report form + opt-in diagnostics (shared support module)
  await test('support: shared self-test (validation, fallback URL, allow-list, scrubbing, queue, batches, opt-out, delete, stub integration)', () => {
    const script = fs.existsSync(path.join(root, '..', 'dokumenti-ui', 'support', 'test.js')) ? path.join(root, '..', 'dokumenti-ui', 'support', 'test.js') : null;
    if (!script) return;
    const out = runNode(script, []);
    assert.match(out, /support self-test: \d+ passed, 0 failed/);
  });

  await test('support: integration of the generated copies against a local stub (feedback + diagnostics, no real server)', async () => {
    const gen = p => require(path.join(root, 'src', 'main', 'generated', p));
    const server = gen('support-server.js'), fbc = gen('feedback-core.js'), dc = gen('diagnostics-core.js'), stubs = gen('stub-server.js');
    const stub = await stubs.start();
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const payload = fbc.buildPayload({ app: 'tekst', type: 'problem', title: 'Crash on save', description: 'Saving a file with a table closes the app.', appVersion: require('../package.json').version, os: 'macOS 15.1', locale: 'en' });
      const o = fbc.outcome(await server.request('POST', server.serverBase(env) + '/api/feedback', payload));
      assert.strictEqual(o.kind, 'ok');
      assert.ok(server.isAllowedExternal(o.url, env));
      let st = {};
      const client = dc.createClient({ app: 'tekst', dir: path.join(tmp, 'diag'), getState: () => st, setState: s => { st = s; },
        info: () => ({ appVersion: require('../package.json').version, build: '', os: 'macOS 15.1', arch: 'arm64', locale: 'bs' }), env, allowNetwork: () => true });
      client.track('file.save');
      assert.ok(!fs.existsSync(path.join(tmp, 'diag')), 'off: nothing written');
      client.optIn();
      client.track('format.bold');
      client.file({ action: 'open', format: 'rtf', ok: false, errorClass: 'Unsupported', size: 100 });
      assert.deepStrictEqual(await client.flush(), { sent: 1 });
      const body = stub.requests.find(r => r.path === '/api/diagnostics').body;
      assert.deepStrictEqual(stubs.checkDiagnostics(body), { accepted: 3, dropped: 0 });
      assert.deepStrictEqual(await client.deleteData(), { ok: true });
    } finally { await stub.close(); }
  });

  await test('support: Tekst wiring (Help menu, About button, usage ids, file events, settings entry, Settings section)', () => {
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /id: 'help',\s*role: 'help',\s*label: t\('menu\.help'\),\s*submenu: \[support\.menuItem\(\)\]/);
    assert.match(main, /report: support\.aboutReport\(\)/);
    assert.match(main, /support\.afterLaunch\(/);
    assert.strictEqual((main.match(/support\.fileEvent\(\{ action: 'open'/g) || []).length, 2);
    assert.strictEqual((main.match(/support\.fileEvent\(\{ action: 'save'/g) || []).length, 2);
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const area = Function('return ' + /const COMMAND_AREA = (\{[\s\S]*?\});/.exec(app)[1])();
    const ids = Object.entries(area).map(([cmd, a]) => `${a}.${cmd.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`);
    const { COMMAND_RE } = require('../src/main/generated/diagnostics-core.js');
    for (const id of ids) assert.match(id, COMMAND_RE);
    assert.ok(ids.includes('file.save') && ids.includes('format.bold') && ids.includes('file.save-as') && ids.includes('insert.page-break'));
    assert.match(app, /if \(usageId\(cmd\)\) track\(usageId\(cmd\)\);/);
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    assert.ok(html.indexOf('generated/support-settings.js') > 0 && html.indexOf('generated/support-settings.js') < html.indexOf('build/app.js'));
    assert.match(html, /id="settings-diagnostics"/);
    const settingsSrc = fs.readFileSync(path.join(root, 'src', 'main', 'settings.js'), 'utf8');
    assert.match(settingsSrc, /diagnostics: sanitizeDiagnostics\(s && s\.diagnostics\)/);
    assert.strictEqual(i18n.DICTIONARIES.bs['menu.help'], 'Pomoć');
    const smoke = fs.readFileSync(path.join(root, 'src', 'main', 'smoke.js'), 'utf8');
    assert.match(smoke, /generated\/support-smoke/);
  });

  await test('release: shared release.js self-test (step order, credentials, universal, build numbers)', () => {
    const out = runNode(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'), ['--self-test', ...(fs.existsSync(builtApp) ? [builtApp] : [])]);
    assert.match(out, /ok {3}release order: sign app → zip → notarise app → staple app → DMG/);
    assert.match(out, /update ZIP \(ditto --sequesterRsrc --keepParent\) of the stapled app before the DMG/);
  });

  // ------------------------------------------------------------------ in-app updater (shared update module)
  await test('update: shared self-test (versions, parsing, allow-lists, schedule, prompt policy, state machine, Windows download, stub)', () => {
    const script = path.join(root, '..', 'dokumenti-ui', 'update', 'test.js');
    if (!fs.existsSync(script)) return;
    assert.match(runNode(script, []), /update self-test: \d+ passed, 0 failed/);
  });

  await test('update: generated copies against the local update stub (no real server); only app/version/platform/arch sent', async () => {
    const gen = p => require(path.join(root, 'src', 'main', 'generated', p));
    const core = gen('update-core.js'), server = gen('support-server.js'), stubs = gen('update-stub-server.js');
    const version = require('../package.json').version;
    const stub = await stubs.start({ latest: '99.0.0' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'darwin', arch: 'arm64' }, env), undefined, { timeoutMs: 5000 }), { app: 'tekst', current: version, platform: 'darwin' }, env);
      assert.strictEqual(r.update, true);
      assert.strictEqual(r.auto.kind, 'squirrel-mac');
      assert.match(r.download, /Tekst-99\.0\.0-universal\.dmg$/);
      stub.latest = null;
      assert.deepStrictEqual(core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'darwin', arch: 'arm64' }, env)), { app: 'tekst', current: version, platform: 'darwin' }, env),
        { ok: true, update: false, latest: version });
      for (const q of stub.requests) assert.deepStrictEqual(Object.keys(q.query).sort(), ['arch', 'platform', 'version']);
      assert.strictEqual(server.networkAllowed({ testMode: true, env: {} }), false);
    } finally { await stub.close(); }
  });

  await test('update: Tekst wiring (app menu item, save-all reuse, Settings block, smoke, sync lists, toolbar report button)', () => {
    const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
    const main = read('src', 'main', 'main.js');
    assert.match(main, /require\('\.\/generated\/update-main'\)\(\{\s*app: 'tekst', pkg: require\('\.\.\/\.\.\/package\.json'\), dataApp: 'tekst', testMode: TEST_MODE/);
    assert.match(main, /settings: \{ get: \(\) => settings\.load\(\)\.updates, set: u => settings\.update\(\{ updates: u \}\) \}/);
    assert.match(main, /saveAll: \(\) => saveAllDocs\(\),/);
    assert.match(main, /prepareQuit: \(\) => \{ quitting = true; for \(const d of docs\.values\(\)\) d\.forceClose = true; \}/);
    // --save-all-and-quit and the updater share one saving routine
    assert.match(main, /async function saveAllAndQuit\(resultPath\) \{[\s\S]{0,120}const result = await saveAllDocs\(\);/);
    assert.match(main, /\{ id: 'about', label: t\('menu\.app\.about'\), click: \(\) => about\.open\(\) \},\s*updater\.menuItem\(\),/);
    assert.match(main, /updater\.refresh\(\)/);
    assert.ok(main.indexOf('updater.afterLaunch()') > main.indexOf("if (SMOKE_HOST) return require('./smoke')"), 'no update checks in test runs');
    const smoke = read('src', 'main', 'smoke.js');
    assert.match(smoke, /require\('\.\/generated\/update-smoke'\)\(updater/);
    assert.match(smoke, /async function updateSettingsCheck\(/);
    assert.match(read('src', 'main', 'settings.js'), /updates: sanitizeUpdates\(s && s\.updates\)/);
    const html = read('src', 'renderer', 'index.html');
    assert.match(html, /<div id="settings-updates"><\/div>/);
    assert.ok(html.indexOf('generated/update-settings.js') > 0 && html.indexOf('generated/update-settings.js') < html.indexOf('build/app.js'));
    const app = read('src', 'renderer', 'src', 'app.js');
    assert.equal((app.match(/mountUpdates\(/g) || []).length, 1);
    const { FILES, MAIN_FILES } = require('../scripts/sync-ui');
    for (const f of ['update.html', 'update.js', 'update-settings.js']) assert.ok(FILES.includes('update/' + f), f);
    for (const f of ['update-main.js', 'update-preload.js', 'update-core.js', 'win-installer.js', 'update-strings.json', 'update-stub-server.js', 'update-smoke.js']) assert.ok(MAIN_FILES.includes('update/' + f), f);
    assert.ok(MAIN_FILES.includes('support/support-server.js'));
    // toolbar: the report button next to Settings in the last cluster, tooltip = the Help item's text, usage app.report
    assert.match(html, /data-cmd="settings"[\s\S]*?<\/span>\s*<span class="dk-tip">\s*<button type="button" class="dk-iconbtn" data-cmd="report" data-dk-icon="report" data-i18n-label="toolbar\.report"/);
    assert.ok(require('../src/renderer/generated/icons.js').has('report'));
    const sup = require('../src/main/generated/support-strings.json');
    assert.strictEqual(i18n.DICTIONARIES.en['toolbar.report'], sup.en['menu.report']);
    assert.strictEqual(i18n.DICTIONARIES.bs['toolbar.report'], sup.bs['menu.report']);
    assert.match(app, /case 'report': return api\.invoke\('support:open-feedback'\);/);
    assert.strictEqual(Function('return ' + /const COMMAND_AREA = (\{[\s\S]*?\});/.exec(app)[1])().report, 'app');
    assert.match(read('src', 'main', 'generated', 'support-main.js'), /ipcMain\.handle\('support:open-feedback'/);
    assert.strictEqual(require('../src/main/generated/update-strings.json').bs['menu.check'], 'Provjeri ažuriranja…');
  });

  await test('built app (when present): legal files in Resources, Info.plist metadata', () => {
    if (!fs.existsSync(builtApp)) return;
    const res = path.join(builtApp, 'Contents', 'Resources');
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) assert.ok(fs.statSync(path.join(res, f)).size > 500, f);
    assert.match(fs.readFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), 'utf8'), /^superdoc 1\.47\.2\nLicence: AGPL-3\.0/m);
    assert.ok(!/docx-engine/i.test(fs.readFileSync(path.join(res, "THIRD-PARTY-NOTICES.txt"), "utf8")), "no proprietary engine in the shipped notices");
    const plist = fs.readFileSync(path.join(builtApp, 'Contents', 'Info.plist'), 'utf8');
    const key = k => (new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(plist) || [])[1];
    assert.strictEqual(key('CFBundleIdentifier'), 'app.omnitask.Tekst');
    assert.strictEqual(key('CFBundleShortVersionString'), require('../package.json').version);
    assert.match(key('CFBundleVersion'), /^\d{12}$/);
    assert.strictEqual(key('NSHumanReadableCopyright'), 'Copyright © 2026 OMNITASK d.o.o. Sarajevo');
    assert.strictEqual(key('LSApplicationCategoryType'), 'public.app-category.productivity');
    assert.ok(key('LSMinimumSystemVersion'));
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
