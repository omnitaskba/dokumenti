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
// a check that only means something on macOS / POSIX: said on the test's output, never a silent pass
const WIN = process.platform === 'win32';
const skippedOnWindows = reason => console.log('     skipped on Windows: ' + reason);
// a path written with '/' in this platform's form (save-target.js joins with the platform's path rules)
const P = s => s.split('/').join(path.sep);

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
    // Windows has no textutil: Slova refuses .doc/.rtf/.odt there (platform.js formats())
    if (WIN) return skippedOnWindows('macOS textutil (the .doc/.rtf/.odt conversion is macOS only)');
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
    const existing = new Set(['/w/Report.docx', '/w/Notes.docx', '/w/Notes 2.docx', '/d/Untitled 2026-03-04 050607.docx'].map(P));
    const exists = p => existing.has(p);
    const now = new Date(2026, 2, 4, 5, 6, 7);
    const o = { documentsDir: P('/d'), now, exists };
    assert.strictEqual(untitledName(now), 'Untitled 2026-03-04 050607');
    assert.strictEqual(saveTarget({ filePath: P('/w/Report.docx'), canSaveInPlace: true }, o), P('/w/Report.docx'));
    assert.strictEqual(saveTarget({ filePath: P('/w/Letter.rtf'), canSaveInPlace: false }, o), P('/w/Letter.docx'));
    assert.strictEqual(saveTarget({ filePath: P('/w/Report.odt'), canSaveInPlace: false }, o), P('/w/Report 2.docx'));
    assert.strictEqual(saveTarget({ filePath: P('/w/Notes.DOC'), canSaveInPlace: false }, o), P('/w/Notes 3.docx'));
    assert.strictEqual(saveTarget({ filePath: null, canSaveInPlace: false }, o), P('/d/Untitled 2026-03-04 050607 2.docx'));
    assert.strictEqual(saveTarget({ filePath: null }, { ...o, now: new Date(2026, 11, 31, 23, 59, 1) }), P('/d/Untitled 2026-12-31 235901.docx'));
    // real filesystem: never returns an existing file
    fs.writeFileSync(path.join(tmp, 'Real.docx'), 'x');
    assert.strictEqual(saveTarget({ filePath: path.join(tmp, 'Real.rtf') }, { documentsDir: tmp }), path.join(tmp, 'Real 2.docx'));
  });

  await test('primary menu layout: rows per tab, balanced, groups whole, at most three rows, then More', () => {
    const { plan, greedy } = require('../src/renderer/generated/toolbar.js');
    // the Type strip's groups at their measured widths (px, English, separator included except on the last; app.js
    // HOME_GROUPS): history, style, font, B/I/U/S + sub/sup, colours, alignment, lists, table, format painter
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const groups = /const HOME_GROUPS = \[([\s\S]*?)\n\];/.exec(app)[1].split('\n').filter(l => /\{ sd:/.test(l));
    const DROP = groups.map(l => Number((/drop: (\d+)/.exec(l) || [0, 0])[1]));
    assert.deepStrictEqual(DROP, [0, 3, 0, 0, 1, 2, 2, 5, 4]);
    const SEP = 13;
    const W = [62, 39, 171, 196, 62, 111, 146, 32, 60];
    const items = W.map((w, i) => ({ w: i === W.length - 1 ? w : w + SEP, sep: i === W.length - 1 ? 0 : SEP, drop: DROP[i] }));
    const seq = items.map((it, i) => ({ i, w: i === items.length - 1 ? it.w - it.sep : it.w }));
    for (let avail = 200; avail <= 1400; avail += 10) {
      const r = plan({ items, gap: 2, available: avail, maxRows: 3, moreWidth: 76 });
      assert.ok(r.rows.length >= 1 && r.rows.length <= 3, avail + 'px: ' + r.rows.length + ' rows');
      const shown = r.rows.flat().filter(i => i !== 'more');
      assert.deepStrictEqual([...shown, ...r.hidden].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8], avail + 'px: every group once');
      assert.deepStrictEqual(shown, [...shown].sort((a, b) => a - b), avail + 'px: order kept');
      if (r.hidden.length) assert.strictEqual(r.rows.flat().pop(), 'more', avail + 'px: More ends the last row');
      else {
        assert.strictEqual(r.rows.length, greedy(seq, avail, 2).length, avail + 'px');
        if (r.width !== null) assert.deepStrictEqual(greedy(seq, r.width, 2), r.rows, avail + 'px');
      }
      // history (0), font (2) and B/I/U/S (3) leave last: never while a group with a higher drop is still shown
      for (const keep of [0, 2, 3]) if (r.hidden.includes(keep)) assert.ok([1, 4, 5, 6, 7, 8].every(i => r.hidden.includes(i)), avail + 'px: ' + keep + ' left first');
      // table (5) before the format painter (4) before the style picker (3)
      const order = [7, 8, 1];
      assert.deepStrictEqual(r.hidden.filter(i => order.includes(i)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), order.slice(0, r.hidden.filter(i => order.includes(i)).length), avail + 'px priority');
    }
    // the decision uses only the strip's width and the groups' widths: a tab's layout at one width is one answer
    assert.deepStrictEqual(plan({ items, gap: 2, available: 576 }), plan({ items, gap: 2, available: 576 }));
    // the old "same layout on every tab" rule is gone: no decide() any more
    assert.strictEqual(require('../src/renderer/generated/toolbar.js').decide, undefined);
  });

  await test('primary menu: the old file panel is gone; its actions are in the File menu; no quick access; Type adopts SuperDoc\'s controls', () => {
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'style.css'), 'utf8');
    const smoke = fs.readFileSync(path.join(root, 'src', 'main', 'smoke.js'), 'utf8');
    assert.ok(!/id="filebar"|dk-toolbar__primary|dk-toolbar__groups|home-extras/.test(html), 'no primary panel any more');
    assert.ok(/<button type="button" id="filebtn" class="dk-filebtn">/.test(html) && html.indexOf('src="generated/filemenu.js"') > 0 && html.indexOf('src="generated/filemenu.js"') < html.indexOf('src="build/app.js"'));
    // the tab row: File button, tabs (Help last), nothing else; then one strip (tabpanel) per tab
    const order = ['id="tabrow" class="dk-tabrow"', 'id="filebtn"', 'id="groups" class="dk-tabs" role="tablist"', 'id="group-home"'].map(x => html.indexOf(x));
    assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), JSON.stringify(order));
    for (const g of ['home', 'insert', 'page', 'review', 'help']) assert.match(html, new RegExp(`<div class="dk-panel dk-toolbar__options group" id="group-${g}" role="tabpanel"`));
    // no quick-access icons: the tab row ends with the tabs (file actions: File menu + shortcuts)
    assert.ok(!/id="quick"|dk-quick|data-dk-quick|data-cmd=/.test(html), 'no quick-access icons');
    assert.match(html, /<button type="button" class="dk-tab" role="tab" id="tab-help"[^\n]*\n\s*<\/div>\s*<\/div>\s*<!-- the menu strips/);
    // the file menu: every file action of the old panel plus Settings, in three groups, labels as in Tabele
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n\];/.exec(app)[1];
    assert.deepStrictEqual([...fileMenu.matchAll(/id: '(\w+)'/g)].map(m => m[1]), ['new', 'open', 'save', 'saveAs', 'print', 'exportPdf', 'settings']);
    assert.deepStrictEqual([...fileMenu.matchAll(/labelKey: '([\w.]+)'/g)].map(m => m[1]),
      ['menu.file.new', 'menu.file.open', 'menu.file.save', 'menu.file.saveAs', 'menu.file.print', 'menu.file.exportPdf', 'menu.app.settings']);
    assert.strictEqual((fileMenu.match(/separatorBefore: true/g) || []).length, 2, 'three groups');
    assert.match(app, /window\.DokumentiFileMenu\.attach\(\$\('filebtn'\)/);
    for (const id of ['save', 'saveAs', 'print', 'exportPdf', 'settings']) assert.ok(new RegExp(`case '${id}'`).test(app), 'command ' + id);
    assert.match(app, /if \(cmd === 'new' \|\| cmd === 'open'\) return api\.invoke\('file', cmd\);/);
    for (const [k, en, bs] of [['menu.file.new', 'New', 'Novo'], ['menu.file.saveAs', 'Save As…', 'Sačuvaj kao…'], ['menu.file.exportPdf', 'Export as PDF…', 'Izvezi kao PDF…'], ['menu.app.settings', 'Settings…', 'Postavke…'], ['toolbar.more', 'More', 'Više'], ['menu.file', 'File', 'Datoteka']]) {
      assert.strictEqual(i18n.DICTIONARIES.en[k], en, k);
      assert.strictEqual(i18n.DICTIONARIES.bs[k], bs, k);
    }
    // each strip: the shared layout with three rows at most and a labelled More; history first in Type
    assert.match(app, /window\.DokumentiToolbar\.attach\(strip, \{ maxRows: 3, moreLabel: \(\) => t\('toolbar\.more'\) \}\)/);
    const groups = /const HOME_GROUPS = \[([\s\S]*?)\n\];/.exec(app)[1];
    assert.match(groups.trim(), /^\{ sd: \['undo', 'redo'\] \},/);
    assert.deepStrictEqual([...groups.matchAll(/'(\w+)'/g)].map(m => m[1]).filter(n => !['subscript', 'superscript', 'spacing'].includes(n)),
      /groups: \{\s*left: \[([^\]]*)\],\s*center: \[([^\]]*)\]/.exec(app).slice(1).join(',').match(/\w+/g), 'every SuperDoc item configured is in a group, in order');
    assert.match(app, /new MutationObserver\(adoptSuperDocControls\)\.observe\(\$\('toolbar'\)/);
    assert.match(html, /<div id="toolbar" hidden><\/div>/);
    // the find bar follows the strip's height (a tab switch changes it without a window resize)
    assert.match(app, /new ResizeObserver\(\(\) => \{ if \(!findbar\.hidden\) placeFindbar\(\); \}\)\.observe\(\$\('bar'\)\);/);
    // app CSS never fights the shared strip layout
    const strip = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(r => /#bar > \.group|\.dk-toolbar__options|#group-/.test(r.split('{')[0]));
    assert.ok(!strip.some(r => /padding-right|flex-wrap|align-content/.test(r.split('{')[1] || '')), strip.join('}'));
    // the old equal-on-every-tab smoke checks are gone; the new ones are in
    assert.ok(!/MULTIROW_STABLE|usualWidthChecks|TWO_ROW_WIDTHS|measureToolbar|TEKST_MEASURE|data-multirow|data-stacked/.test(smoke));
    for (const c of ['tab-row-still', 'strip-top-still', '-rows', 'balanced', 'document-follows', 'file-menu-in-window', 'menu-arrows', 'menu-opens-by-key', 'superdoc-dropdown']) assert.ok(smoke.includes(c), c);
  });

  await test('--store-shots: sizes, made-up demo documents, runs as a smoke run (throwaway profile, no focus)', async () => {
    const { size } = require('../src/main/store-shots');
    assert.deepStrictEqual(size('1280x800', [1920, 1080]), [1280, 800]);
    assert.deepStrictEqual(size(undefined, [1920, 1080]), [1920, 1080]);
    assert.deepStrictEqual(size('1280×800', [1, 2]), [1, 2]);
    const { makeDemoFiles } = require('../scripts/make-demo-files');
    const demo = await makeDemoFiles(path.join(tmp, 'store-demo'));
    for (const [lang, want] of [['en', 'Willow Lane Community Garden'], ['bs', 'Gradska bašta Lipa']]) {
      const { read } = await readDocx(demo[lang]);
      const xml = await read('word/document.xml');
      assert.ok(plainText(xml).includes(want), lang);
      assert.match(xml, /<w:ins [^>]*w:author=/, lang + ': a tracked change');
      assert.match(await read('word/comments.xml'), /<w:comment [^>]*w:author=/, lang + ': comments');
    }
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /const SMOKE = process\.argv\.includes\('--smoke-test'\) \|\| STORE_SHOTS;/);
    assert.match(main, /if \(STORE_SHOTS\) return 'Demo';/, 'never the account name');
  });

  await test('smoke harness never takes the focus: windows shown inactive, reveal() does not focus in test mode, input to the page only', () => {
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    const reveal = /function reveal\(win\) \{([\s\S]*?)\n\}/.exec(main)[1];
    assert.ok(/if \(TEST_MODE\) \{ win\.showInactive\(\); return; \}/.test(reveal.split('\n')[1]), reveal);
    assert.ok(!/app\.focus\(|osascript|System Events/.test(main));
    for (const m of main.matchAll(/once\('ready-to-show', \(\) => ([^\n]+)/g)) assert.ok(/TEST_MODE \? \w+\.showInactive\(\)/.test(m[1]), m[1]);
    // the smoke scripts focus the page (focusOnWebView: no app activation), never the window or its web contents
    for (const f of ['smoke.js', 'smoke-features.js']) {
      const code = fs.readFileSync(path.join(root, 'src', 'main', f), 'utf8').replace(/\/\/[^\n]*/g, '');
      assert.ok(!/\bwc\.focus\(|webContents\.focus\(|\.win\.focus\(|\bwin\.focus\(|app\.focus\(|osascript|System Events|\.show\(\)|moveTop\(/.test(code), f);
    }
    assert.match(fs.readFileSync(path.join(root, 'src', 'main', 'smoke-features.js'), 'utf8'), /function focusPage\(wc\) \{[\s\S]{0,200}win\.focusOnWebView\(\);/);
    // and the smoke run checks it: no Tekst window is the focused window after the typing
    assert.match(fs.readFileSync(path.join(root, 'src', 'main', 'smoke.js'), 'utf8'), /const behind = await stayedBehind\(js\);\s*if \(!behind\.ok \|\| !behind\.pageFocus\) return fail/);
  });

  await test('Dokumenti UI: synced tokens.css/components.css/icons.js/toolbar.js match ../dokumenti-ui byte for byte', () => {
    const { sync, SOURCE, TARGET, FILES, copyName } = require('../scripts/sync-ui');
    assert.ok(FILES.includes('icons/icons.js'), 'the icon pack is synced too');
    assert.ok(FILES.includes('toolbar.js'), 'the toolbar layout script is synced too');
    assert.ok(FILES.includes('filemenu.js'), 'the file menu script is synced too');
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
    const asarPath = path.join(root, 'dist', 'Slova-darwin-arm64', 'Slova.app', 'Contents', 'Resources', 'app.asar');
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
    // no quick-access buttons (every file action is in the File menu); icon buttons carry no native title
    assert.strictEqual(html.match(/<button[^>]*data-cmd="[^"]+"[^>]*>/g), null);
    for (const b of html.match(/<button[^>]*class="dk-iconbtn"[^>]*>/g)) assert.ok(!/\btitle=/.test(b), 'native title on ' + b);
  });

  await test('Dokumenti UI: style.css uses token variables, no hard-coded colours', () => {
    const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const literal = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(white|black|gray|grey)(?![\w-])/g);
    assert.deepStrictEqual(literal, null);
  });

  await test('i18n: every key used by index.html (incl. tooltip names) exists, non-empty, in en and bs', () => {
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const keys = [...html.matchAll(/data-i18n(?:-label)?="([^"]+)"/g)].map(m => m[1]);
    for (const k of ['menu.file', 'status.zoomIn', 'find.next']) assert.ok(keys.includes(k), 'missing in html: ' + k);
    for (const k of ['toolbar.new', 'toolbar.open', 'toolbar.save', 'toolbar.print', 'toolbar.quick']) assert.ok(!(k in i18n.DICTIONARIES.en) && !(k in i18n.DICTIONARIES.bs), 'unused string left: ' + k);
    for (const k of keys) {
      for (const lang of ['en', 'bs']) assert.ok(String(i18n.DICTIONARIES[lang][k] || '').length > 0, `${lang} lacks ${k}`);
    }
    // tooltips: localised name, shortcut shown separately in <kbd>
    assert.notStrictEqual(i18n.DICTIONARIES.bs['status.zoomIn'], i18n.DICTIONARIES.en['status.zoomIn']);
    for (const k of keys.filter(x => x.startsWith('toolbar.'))) assert.ok(!/[⌘⇧]/.test(i18n.DICTIONARIES.en[k] + i18n.DICTIONARIES.bs[k]), k + ' still carries a shortcut');
    const status = html.slice(html.indexOf('<footer id="status">'), html.indexOf('</footer>'));
    assert.strictEqual((status.match(/<kbd>/g) || []).length, 3); // the zoom buttons show their shortcuts
  });

  await test('i18n: every key used by app.js, main.js and the menus exists, non-empty, in en and bs', () => {
    const src = ['src/renderer/src/app.js', 'src/main/main.js', 'src/main/menu.js', 'src/main/platform.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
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
    assert.deepStrictEqual(['group.home', 'group.insert', 'group.page', 'group.review', 'group.help'].map(k => bs[k]), ['Tekst', 'Umetni', 'Stranica', 'Pregled', 'Pomoć']);
    assert.deepStrictEqual(['group.home', 'group.help'].map(k => i18n.DICTIONARIES.en[k]), ['Type', 'Help']);
    assert.deepStrictEqual(['help.reportProblem', 'help.requestFeature', 'help.checkUpdates'].map(k => bs[k]), ['Prijavi problem', 'Zatraži funkciju', 'Provjeri ažuriranja…']);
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
    const mac = { platform: 'darwin' }; // macOS paths on every platform (the Windows rules: 'Open Recent on Windows')
    let list = [];
    for (let i = 1; i <= 12; i++) list = r.addRecent(list, `/Users/x/Documents/d${i}.docx`, mac);
    assert.strictEqual(list.length, 10);
    assert.strictEqual(list[0], '/Users/x/Documents/d12.docx');
    assert.strictEqual(list[9], '/Users/x/Documents/d3.docx');
    list = r.addRecent(list, '/Users/x/Documents/d5.docx', mac);
    assert.strictEqual(list[0], '/Users/x/Documents/d5.docx');
    assert.strictEqual(list.filter(f => f.endsWith('/d5.docx')).length, 1);
    assert.strictEqual(list.length, 10);
    const tmp = os.tmpdir();
    // this machine's temp folder, as main.js passes it
    assert.deepStrictEqual(r.addRecent(['/a.docx'], path.join(tmp, 'a.docx'), { tmpDirs: [tmp] }), ['/a.docx']);
    for (const t of ['/private/var/folders/xy/T/tekst-smoke-1/saved.docx', '/tmp/x.docx', '/Users/x/tekst-smoke-abc/saved.docx'])
      assert.deepStrictEqual(r.addRecent(['/a.docx'], t, { tmpDirs: [tmp], ...mac }), ['/a.docx'], t);
    assert.ok(r.isTempPath('/var/folders/ab/cd/T/x.docx', [], 'darwin'));
    assert.ok(!r.isTempPath('/Users/x/Documents/Report.docx', [], 'darwin'));
    assert.deepStrictEqual(r.removeRecent(['/a.docx', '/b.docx'], '/a.docx', 'darwin'), ['/b.docx']);
    assert.deepStrictEqual(r.existingRecent(['/a', '/b', '/c'], f => f !== '/b'), ['/a', '/c']);
    assert.deepStrictEqual(r.addRecent(null, '/Users/x/n.docx', mac), ['/Users/x/n.docx']);
  });

  await test('package.json: AGPL licence, Electron 45, editor bundled (devDependency)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.license, 'AGPL-3.0-only');
    assert.ok(/^\^?45\./.test(pkg.devDependencies.electron));
    assert.ok(pkg.devDependencies.superdoc);
    assert.ok(!pkg.dependencies || !pkg.dependencies.superdoc);
  });


  // ---------------------------------------------------------------- licences, About, release
  const builtApp = path.join(root, 'dist', 'Slova-darwin-arm64', 'Slova.app');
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

  // ---------------------------------------------------------------- the rename Tekst -> Slova (src/main/legacy.js)
  const readSrc = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  await test('rename: user-visible name Slova, machine identifiers kept (bundle id, package name, update key), version 1.1.2', () => {
    const pkg = require('../package.json');
    assert.strictEqual(pkg.productName, 'Slova');
    assert.strictEqual(pkg.name, 'tekst', 'Store identity key, electron-builder APP_FILENAME');
    assert.strictEqual(pkg.bundleId, 'app.omnitask.Tekst', 'Squirrel.Mac designated requirement, Windows uninstall GUID');
    assert.strictEqual(pkg.version, '1.1.2');
    const main = readSrc('src', 'main', 'main.js');
    assert.ok(!/setName\('Tekst'\)|title: 'Tekst'|appName: 'Tekst'|'Tekst';/.test(main), 'no hard-coded app name in main.js');
    assert.match(main, /const APP_NAME = require\('\.\.\/\.\.\/package\.json'\)\.productName;/);
    assert.match(main, /app\.setName\(APP_NAME\);/);
    for (const k of ["app: 'tekst'", "dataApp: 'tekst'"]) assert.ok(main.split(k).length - 1 >= 2, k + ' (update / feedback key)');
    assert.match(readSrc('src', 'renderer', 'index.html'), /<title>Slova<\/title>/);
    const appJs = readSrc('src', 'renderer', 'src', 'app.js');
    assert.strictEqual((appJs.match(/info\.userName \|\| 'Slova'/g) || []).length, 2, 'comment author fallback');
    assert.ok(!/\|\| 'Tekst'/.test(appJs));
    const build = readSrc('scripts', 'build.js');
    assert.match(build, /const NAME = pkg\.productName;/);
    assert.ok(!/name: 'Tekst'|executableName: 'Tekst'|'Tekst\.exe'|appName: 'Tekst'|zipDir\(dir, winZip\(\), 'Tekst'\)/.test(build), 'build names follow productName');
    assert.match(build, /const LEGACY_DEST = '\/Applications\/Tekst\.app';/);
  });

  await test('rename: no "Tekst" app name in en/bs (bs group.home "Tekst" is the Type tab, ins.linkText "Tekst za prikaz" is "text")', () => {
    const allowed = { 'bs:group.home': 'Tekst', 'bs:ins.linkText': 'Tekst za prikaz' };
    for (const lang of ['en', 'bs']) {
      for (const [k, v] of Object.entries(i18n.DICTIONARIES[lang])) {
        if (allowed[lang + ':' + k] !== undefined) { assert.strictEqual(v, allowed[lang + ':' + k]); continue; }
        assert.ok(!/\bTekst\b/.test(v), `${lang} ${k}: ${v}`); // ("Tekstualni okvir" is a text box)
      }
    }
    const en = i18n.DICTIONARIES.en, bs = i18n.DICTIONARIES.bs;
    assert.deepStrictEqual(['app.name', 'menu.app.about', 'menu.app.hide', 'menu.app.quit'].map(k => en[k]), ['Slova', 'About Slova', 'Hide Slova', 'Quit Slova']);
    assert.deepStrictEqual(['app.name', 'menu.app.about', 'menu.app.hide', 'menu.app.quit'].map(k => bs[k]), ['Slova', 'O aplikaciji Slova', 'Sakrij Slova', 'Zatvori Slova']);
    // "Slova" is neuter plural: the Bosnian sentences say "Aplikacija Slova …" (feminine singular)
    assert.strictEqual(bs['dialog.converted.detail'], 'Aplikacija Slova je pri otvaranju pretvorila „{name}“ u .docx. Izvorna datoteka ostaje netaknuta.');
    assert.strictEqual(bs['dialog.unsupported'], 'Aplikacija Slova ne može otvoriti .{ext} datoteke.');
    assert.strictEqual(bs['dialog.docxOnly.message'], 'Aplikacija Slova za Windows otvara samo .docx datoteke');
    assert.match(bs['dialog.docxOnly.detail'], /pa tu datoteku otvorite u aplikaciji Slova\.$/);
    for (const v of Object.values(bs)) assert.ok(!/^Slova (je|ne|za|preuzima|će|šalje)\b/.test(v), 'ungrammatical: ' + v);
    assert.strictEqual(en['dialog.converted.detail'], 'Slova converted “{name}” to .docx when opening it. The original file is left untouched.');
    assert.strictEqual(en['dialog.unsupported'], "Slova can't open .{ext} files.");
  });

  await test('rename: settings folder pinned to <appData>/Tekst before anything reads userData', () => {
    const legacy = require('../src/main/legacy');
    assert.strictEqual(legacy.USER_DATA_NAME, 'Tekst');
    assert.strictEqual(legacy.userDataDir('/Users/ana/Library/Application Support', { platform: 'darwin' }), '/Users/ana/Library/Application Support/Tekst');
    assert.strictEqual(legacy.userDataDir('C:\\Users\\Ana\\AppData\\Roaming', { platform: 'win32' }), 'C:\\Users\\Ana\\AppData\\Roaming\\Tekst');
    const main = readSrc('src', 'main', 'main.js');
    const pin = main.indexOf("app.setPath('userData', legacy.userDataDir(app.getPath('appData')));");
    assert.ok(pin > 0, 'pin present');
    // only the test-only appData override comes before it; Electron's own default (from productName) is never used
    assert.ok(pin < main.indexOf("require('./generated/support-main')"), 'before the support module (diagnostics queue in userData)');
    assert.ok(pin < main.indexOf("require('./generated/update-main')"), 'before the updater');
    assert.ok(pin < main.indexOf('requestSingleInstanceLock'), 'before the single-instance lock (Chromium keys it on userData)');
    assert.ok(pin < main.indexOf('settings.load('), 'before settings are read');
    assert.ok(pin < main.indexOf("app.setPath('userData', fs.mkdtempSync"), 'test profiles still override it');
    assert.ok(main.indexOf("app.setPath('appData', path.resolve(process.env.TEKST_APP_DATA))") < pin);
    // settings.js reads userData only when called, never at require time
    assert.match(readSrc('src', 'main', 'settings.js'), /function file\(\) \{\n\s*return path\.join\(app\.getPath\('userData'\), 'settings\.json'\);/);
  });

  await test('rename: macOS self-rename plan (renamePlan) for every case', () => {
    const { renamePlan } = require('../src/main/legacy');
    const none = () => false;
    const base = { platform: 'darwin', packaged: true, execPath: '/Applications/Tekst.app/Contents/MacOS/Slova', exists: none, pendingFiles: [] };
    const plan = o => renamePlan({ ...base, ...o });
    assert.deepStrictEqual(plan({}), { action: 'rename', from: '/Applications/Tekst.app', to: '/Applications/Slova.app', relaunch: '/Applications/Slova.app/Contents/MacOS/Slova' });
    const skip = (o, re) => { const p = plan(o); assert.strictEqual(p.action, 'skip', JSON.stringify(o)); assert.match(p.reason, re); };
    skip({ platform: 'win32', execPath: 'C:\\Users\\Ana\\AppData\\Local\\Programs\\Slova\\Slova.exe' }, /not macOS/);
    skip({ platform: 'linux' }, /not macOS/);
    skip({ packaged: false }, /not packaged/);
    skip({ execPath: '/Users/ana/dokumenti/tekst/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', packaged: false }, /not packaged/);
    skip({ execPath: '/Applications/Slova.app/Contents/MacOS/Slova' }, /not named Tekst\.app/); // already renamed
    skip({ execPath: '/Applications/Tekst.app/Contents/MacOS/Tekst' }, /not a Slova bundle/); // the 1.0.x binary
    skip({ execPath: '/Applications/Tekst copy.app/Contents/MacOS/Slova' }, /not named Tekst\.app/);
    skip({ exists: f => f === '/Applications/Slova.app' }, /already exists/);
    skip({ execPath: '/Volumes/Slova 1.1.0/Tekst.app/Contents/MacOS/Slova' }, /mounted volume/);
    skip({ execPath: '/private/var/folders/xy/abc/T/AppTranslocation/1234-5678/d/Tekst.app/Contents/MacOS/Slova' }, /translocated/);
    skip({ pendingFiles: ['/Users/ana/Documents/Izvještaj.docx'] }, /files to open/);
    // ~/Applications (and any other writable folder): renamed in place
    assert.deepStrictEqual(plan({ execPath: '/Users/ana/Applications/Tekst.app/Contents/MacOS/Slova' }),
      { action: 'rename', from: '/Users/ana/Applications/Tekst.app', to: '/Users/ana/Applications/Slova.app', relaunch: '/Users/ana/Applications/Slova.app/Contents/MacOS/Slova' });
    // main.js: only outside test runs, before any window, files from open-file / argv postpone it; the relaunch is
    // scheduled before the rename (Electron starts its relauncher from the current bundle path)
    const main = readSrc('src', 'main', 'main.js');
    assert.match(main, /if \(!TEST_MODE && selfRename\(\{ pendingFiles: \[\.\.\.pendingOpen, \.\.\.argvFiles\(process\.argv\)\] \}\)\.renamed\) return;/);
    const ready = main.indexOf('app.whenReady().then(');
    assert.ok(main.indexOf('selfRename({ pendingFiles', ready) < main.indexOf('createWindow()', ready));
    assert.ok(main.indexOf('app.relaunch({ execPath: plan.relaunch, args })') < main.indexOf('fs.renameSync(plan.from, plan.to)'));
    assert.match(main, /if \(SMOKE_RENAME && !process\.env\.TEKST_APP_DATA\)/);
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
    const menuSrc = fs.readFileSync(path.join(root, 'src', 'main', 'menu.js'), 'utf8');
    assert.ok(/about: \(\) => about\.open\(\)/.test(main) && /id: 'about'.*actions\.about\(\)/.test(menuSrc) && !/role: 'about'/.test(main + menuSrc), 'menu item replaces the default panel');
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
    assert.match(main, /report: support\.menuItem\(\),/); // Help menu (src/main/menu.js; checked per platform below)
    assert.match(fs.readFileSync(path.join(root, 'src', 'main', 'menu.js'), 'utf8'), /\{ id: 'help', role: 'help', label: t\('menu\.help'\), submenu: report \? \[report\] : \[\] \}/);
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

  await test('support: the offered report in Slova (failed open/save/print boxes carry the offer; node-type tree around the selection; a failed .docx as a skeleton; leak test)', () => {
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /else await support\.failureBox\(null, \{ type: 'error', message: t\('dialog\.openFailed'/);
    assert.match(main, /else await support\.failureBox\(doc\.win, \{ type: 'error', message: t\('dialog\.saveFailed'\)/);
    assert.match(main, /if \(!SMOKE\) await support\.failureBox\(doc\.win, \{ type: 'error', message: t\(kind === 'pdf'/);
    assert.match(main, /reportSettings: \(\) => \{/);
    // "only .docx files" is an answer, not a failure: its box stays plain
    assert.match(main, /else if \(e\.docxOnly\) await dialog\.showMessageBox\(/);
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    assert.match(app, /support\.setReportContext\(\(\) => \{[\s\S]{0,200}support\.pmTree\(editor && editor\.state, \{ attrs: REPORT_ATTRS \}\)/);
    const rc = require(path.join(root, 'src', 'main', 'generated', 'report-core.js'));
    const fx = require(path.join(root, '..', 'dokumenti-ui', 'support', 'report-fixtures.js'));
    const sk = rc.fileSkeleton(fx.markerDocx(), { format: 'docx', part: 'word/document.xml' });
    assert.ok(sk.trees[0].failing && sk.trees[0].nodes.some(n => n.n === 'w:p'));
    assert.deepStrictEqual(fx.leaks(sk), []);
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('support/report-core.js'));
  });

  await test('release: shared release.js self-test (step order, credentials, universal, build numbers)', () => {
    if (WIN) return skippedOnWindows('the signed and notarised macOS release (Apple tools, POSIX paths)');
    const out = runNode(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'), ['--self-test', ...(fs.existsSync(builtApp) ? [builtApp] : [])]);
    assert.match(out, /ok {3}release order: sign app → zip → notarise app → staple app → DMG/);
    assert.match(out, /update ZIP \(ditto --sequesterRsrc --keepParent\) of the stapled app before the DMG/);
  });

  // ------------------------------------------------------------------ Microsoft Store package (shared store-win.js)
  await test('store: npm run store:win builds the Store package via the shared store-win.js (self-test: identity, version, file types, assets)', () => {
    const script = path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-win.js');
    if (!fs.existsSync(script)) return;
    assert.match(runNode(script, ['--self-test']), /store self-test: \d+ passed/);
    const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pj.scripts['store:win'], 'node scripts/build.js --win --store');
    const build = fs.readFileSync(path.join(root, 'scripts', 'build.js'), 'utf8');
    assert.ok(build.includes("const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;"), 'identity checked before packaging');
    assert.ok(build.includes("if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }"));
    // the same "Open with" types as the setup.exe
    const types = require(script).fileTypesFromNsh(path.join(root, 'scripts', 'installer-win.nsh'), 'Slova').map(t => t.ext);
    assert.deepStrictEqual(types, ['docx']);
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
    const stub = await stubs.start({ latest: '99.0.0', assetBase: 'Slova', tag: 'slova-v' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'darwin', arch: 'arm64' }, env), undefined, { timeoutMs: 5000 }), { app: 'tekst', current: version, platform: 'darwin' }, env);
      assert.strictEqual(r.update, true);
      assert.strictEqual(r.auto.kind, 'squirrel-mac');
      assert.match(r.download, /\/Slova-99\.0\.0-universal\.dmg$/);
      stub.latest = null;
      assert.deepStrictEqual(core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'darwin', arch: 'arm64' }, env)), { app: 'tekst', current: version, platform: 'darwin' }, env),
        { ok: true, update: false, latest: version });
      for (const q of stub.requests) assert.deepStrictEqual(Object.keys(q.query).sort(), ['arch', 'platform', 'version']);
      assert.strictEqual(server.networkAllowed({ testMode: true, env: {} }), false);
    } finally { await stub.close(); }
  });

  await test('update: Tekst wiring (app menu item, save-all reuse, Settings block, smoke, sync lists, Help tab)', () => {
    const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
    const main = read('src', 'main', 'main.js');
    assert.match(main, /require\('\.\/generated\/update-main'\)\(\{\s*app: 'tekst', pkg: require\('\.\.\/\.\.\/package\.json'\), dataApp: 'tekst', testMode: TEST_MODE/);
    assert.match(main, /settings: \{ get: \(\) => settings\.load\(\)\.updates, set: u => settings\.update\(\{ updates: u \}\) \}/);
    assert.match(main, /saveAll: \(\) => saveAllDocs\(\),/);
    // an edit made after the save (also one the editor has not reported yet) is caught right before the restart
    assert.match(main, /isDirty: \(\) => anyDocDirty\(\),/);
    assert.match(main, /async function anyDocDirty\(\) \{\s*for \(const doc of \[\.\.\.docs\.values\(\)\]\) if \(!doc\.win\.isDestroyed\(\) && \(await docDirty\(doc\)\)\) return true;/);
    assert.match(main, /async function docDirty\(doc\) \{\s*if \(doc\.dirty\) return true;\s*try \{ return !!\(await withTimeout\(doc\.win\.webContents\.executeJavaScript\('window\.__tekst && window\.__tekst\.isDirty\(\)'\)/);
    assert.match(main, /async function saveAllDocs\(\) \{[\s\S]{0,200}if \(!\(await docDirty\(doc\)\)\) continue;/, 'save-all and the re-check use the same dirty test');
    assert.match(main, /prepareQuit: \(\) => \{ quitting = true; for \(const d of docs\.values\(\)\) d\.forceClose = true; \}/);
    // --save-all-and-quit and the updater share one saving routine
    assert.match(main, /async function saveAllAndQuit\(resultPath\) \{[\s\S]{0,120}const result = await saveAllDocs\(\);/);
    assert.match(main, /updates: updater\.menuItem\(\),/);
    assert.match(main, /about: \(\) => about\.open\(\),/);
    assert.match(read('src', 'main', 'menu.js'), /\{ id: 'about', label: t\('menu\.app\.about'\), click: \(\) => actions\.about\(\) \},\s*\.\.\.\(updates \? \[updates\] : \[\]\),/);
    assert.match(main, /updater\.refresh\(\)/);
    assert.ok(main.indexOf('updater.afterLaunch(docWindow)') > main.indexOf("if (SMOKE_HOST) return require('./smoke')"), 'no update checks in test runs');
    assert.match(main, /support\.afterLaunch\(docWindow\);/, 'automatic prompts open over the focused or first document window');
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
    // no report button in the file menu any more: the Help tab (last tab) has Report a problem / Request a feature
    // (the shared form, type preselected), then Check for Updates… and About, as in the native menu
    assert.ok(!/data-cmd="report"|tip-report/.test(html));
    assert.match(html, /data-i18n="group\.review">Review<\/button>\s*<button type="button" class="dk-tab" role="tab" id="tab-help" data-group="help"[^>]*>Help<\/button>\s*<\/div>/);
    assert.match(html, /<div class="dk-panel dk-toolbar__options group" id="group-help" role="tabpanel" aria-labelledby="tab-help" hidden><\/div>/);
    const help = /function buildHelp\(\) \{([\s\S]*?)\n\}/.exec(app)[1];
    const items = [...help.matchAll(/labelButton\(\{ id: '([^']+)', iconName: '([^']+)', label: '([^']+)', usage: '([^']+)', onClick: \(\) => api\.invoke\(([^)]*)\) \}\)/g)].map(m => m.slice(1));
    // the same icons, labels and usage ids as Tabele's Help tab
    assert.deepStrictEqual(items, [
      ['btn-report-problem', 'report', 'help.reportProblem', 'app.report', "'support:open-feedback', 'problem'"],
      ['btn-request-feature', 'idea', 'help.requestFeature', 'app.request-feature', "'support:open-feedback', 'request'"],
      ['btn-check-updates', 'update', 'help.checkUpdates', 'app.check-updates', "'update:check-now'"],
      ['btn-about', 'info', 'menu.app.about', 'app.about', "'app:about'"],
    ]);
    // not in a Microsoft Store copy (preload updatesInApp false, the shared update-core isStoreCopy)
    assert.match(help, /\.\.\.\(api\.updatesInApp === false \? \[\] : \[labelButton\(\{ id: 'btn-check-updates'/);
    assert.match(read('src', 'main', 'preload.js'), /updatesInApp: ipcRenderer\.sendSync\('update:in-app'\),/);
    assert.match(app, /track\(usage\);/);
    assert.strictEqual((help.match(/cluster\(/g) || []).length, 2, 'a separator between the report pair and updates/About');
    assert.match(app, /b\.className = 'dk-labelbtn';/);
    const feedbackTypes = require('../src/main/generated/feedback-core.js').TYPES;
    for (const type of ['problem', 'request']) assert.ok(feedbackTypes.includes(type), type);
    assert.match(main, /handle\('app:about', \(\) => \{ about\.open\(\); return true; \}\);/);
    assert.match(read('src', 'main', 'generated', 'support-main.js'), /ipcMain\.handle\('support:open-feedback'/);
    assert.match(read('src', 'main', 'generated', 'update-main.js'), /ipcMain\.handle\('update:check-now'/);
    assert.strictEqual(i18n.DICTIONARIES.bs['help.checkUpdates'], require('../src/main/generated/update-strings.json').bs['menu.check']);
    // the Help tab's label is sentence case (as in Tabele); the native menu item keeps "Check for Updates…"
    assert.strictEqual(i18n.DICTIONARIES.en['help.checkUpdates'], 'Check for updates…');
    for (const [k, v] of [['help.reportProblem', ['Report a problem', 'Prijavi problem']], ['help.requestFeature', ['Request a feature', 'Zatraži funkciju']], ['menu.app.about', ['About Slova', 'O aplikaciji Slova']]]) {
      assert.strictEqual(i18n.DICTIONARIES.en[k], v[0], k);
      assert.strictEqual(i18n.DICTIONARIES.bs[k], v[1], k);
    }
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


  // ---------------------------------------------------------------- Windows: platform helpers, menu, package
  const shortcuts = require('../src/shared/shortcuts');
  const platformLib = require('../src/main/platform');
  const { menuTemplate } = require('../src/main/menu');
  const winDir = path.join(root, 'dist', 'Slova-win32-x64');
  const winZip = path.join(root, 'dist', `Slova-${require('../package.json').version}-win-x64.zip`);
  const winSetup = path.join(root, 'dist', `Slova-${require('../package.json').version}-win-x64-setup.exe`);

  await test('Type strip: SuperDoc\'s English aria-labels have a name in both languages (sd-labels.js, renamed in app.js)', () => {
    const sdLabels = require('../src/shared/sd-labels');
    const sdDir = path.join(root, 'node_modules', 'superdoc', 'dist', 'chunks');
    const sdSrc = fs.readdirSync(sdDir).filter(f => /^src-.*\.es\.js$/.test(f)).map(f => fs.readFileSync(path.join(sdDir, f), 'utf8')).join('\n');
    // every English name is still one SuperDoc writes (catches a SuperDoc upgrade renaming them)
    for (const en of Object.keys(sdLabels.ARIA)) assert.ok(sdSrc.includes(`ariaLabel: "${en}"`), 'not in SuperDoc: ' + en);
    assert.ok(sdSrc.includes('"aria-label": `${unref(attributes).ariaLabel} options`') && sdSrc.includes('ariaLabel: `${item.attributes.value.ariaLabel} - ${option.label}`'));
    assert.ok(sdSrc.includes('" (disabled)"') || /createTextVNode\(toDisplayString\(item\.tooltip\) \+ " ", 1\)[^\n]*"\(disabled\)"/.test(sdSrc), '"(disabled)" tooltip note');
    // every SuperDoc control in the Type strip (HOME_GROUPS) is covered: its item's ariaLabel is in the table
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const home = /const HOME_GROUPS = \[([\s\S]*?)\n\];/.exec(app)[1];
    const names = [...home.matchAll(/sd: \[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/'(\w+)'/g)].map(x => x[1]));
    assert.strictEqual(names.length, 20);
    for (const name of names) {
      const m = new RegExp(`name: "${name}",[\\s\\S]{0,600}?ariaLabel: "([^"]+)"`).exec(sdSrc);
      assert.ok(m && sdLabels.ARIA[m[1]], `${name}: ${m && m[1]}`);
    }
    for (const lang of ['en', 'bs']) {
      const tr = (k, v) => i18n.translate(lang, k, v);
      for (const key of [...Object.values(sdLabels.ARIA), 'superdoc.aria.options', 'superdoc.aria.disabled']) {
        assert.ok(Object.prototype.hasOwnProperty.call(i18n.DICTIONARIES[lang], key), `${lang}: ${key}`);
      }
      assert.strictEqual(sdLabels.ariaLabel('Unknown thing', tr), null);
      assert.strictEqual(sdLabels.ariaLabel(null, tr), null);
    }
    const bs = (k, v) => i18n.translate('bs', k, v);
    const en = (k, v) => i18n.translate('en', k, v);
    assert.strictEqual(sdLabels.ariaLabel('Bold', bs), 'Podebljano');
    assert.strictEqual(sdLabels.ariaLabel('Font family', bs), 'Font');
    assert.strictEqual(sdLabels.ariaLabel('Text align', bs), 'Poravnanje');
    assert.strictEqual(sdLabels.ariaLabel('Align left', bs), 'Poravnaj lijevo');
    assert.strictEqual(sdLabels.ariaLabel('Font family options', bs), 'Font: opcije');
    assert.strictEqual(sdLabels.ariaLabel('Table actions - Umetni red iznad', bs), 'Opcije tabele - Umetni red iznad');
    assert.strictEqual(sdLabels.ariaLabel('Text align', en), 'Alignment'); // = its tooltip
    assert.strictEqual(sdLabels.ariaLabel('Bold', en), 'Bold');
    assert.strictEqual(sdLabels.ariaLabel('Font family options', en), 'Font family options');
    // a dropdown whose entry is a rendered panel without a label: SuperDoc writes "<name> - undefined"; that is just <name>
    for (const [sdName, bsName, enName] of [['Text align', 'Poravnanje', 'Alignment'], ['Bullet list', 'Lista s oznakama', 'Bullet list'],
      ['Numbered list', 'Numerisana lista', 'Numbered list'], ['Table actions', 'Opcije tabele', 'Table options'], ['Font family', 'Font', 'Font family']]) {
      for (const tail of ['undefined', 'null', '', ' ']) {
        assert.strictEqual(sdLabels.ariaLabel(`${sdName} - ${tail}`, bs), bsName, `${sdName} - ${tail}`);
        assert.strictEqual(sdLabels.ariaLabel(`${sdName} - ${tail}`, en), enName, `${sdName} - ${tail}`);
      }
    }
    assert.ok(sdSrc.includes('ariaLabel: `${item.attributes.value.ariaLabel} - ${option.label}`') && /type: "render"/.test(sdSrc), 'SuperDoc: render options without a label');
    // the font list (Teleport to <body>, .sd-font-combobox__listbox): "Font family" and "Font family - <any font>",
    // Tekst's fonts and a document's own (fonts.js), whatever the name
    assert.ok(sdSrc.includes('"aria-label": `${ariaLabel.value} - ${option.label}`') && sdSrc.includes('sd-font-combobox__listbox') &&
      sdSrc.includes('props.item.attributes?.value?.ariaLabel ?? "Font family"'), 'SuperDoc font combobox labels');
    const fontNames = require('../src/shared/fonts').toolbarFonts([{ logicalFamily: 'Calibri' }, { logicalFamily: 'Aptos Display' },
      { logicalFamily: 'Noto Sans - Condensed' }, { logicalFamily: 'Šrift čćž' }, { logicalFamily: 'undefinedFont' }]).map(o => o.label);
    for (const f of fontNames) {
      assert.strictEqual(sdLabels.ariaLabel(`Font family - ${f}`, bs), `Font - ${f}`);
      assert.strictEqual(sdLabels.ariaLabel(`Font family - ${f}`, en), `Font family - ${f}`);
    }
    assert.strictEqual(sdLabels.ariaLabel('Font family - Noto Sans - Condensed', bs), 'Font - Noto Sans - Condensed');
    // no name ever contains "undefined" (the font named "undefinedFont" above is a font name, kept as it is)
    for (const lang of ['en', 'bs']) {
      const tr = (k, v) => i18n.translate(lang, k, v);
      for (const en0 of Object.keys(sdLabels.ARIA)) {
        for (const form of [en0, `${en0} options`, `${en0} - undefined`, `${en0} - `, `${en0} - Arial`]) {
          const name = sdLabels.ariaLabel(form, tr);
          assert.ok(typeof name === 'string' && name.length && !/\bundefined\b/.test(name), `${lang}: ${form} -> ${name}`);
        }
      }
    }
    // app.js: renamed on the adopted controls and on SuperDoc's dropdowns / tooltips (children of <body>), and again
    // when the language changes
    assert.ok(/import sdLabels from '\.\.\/\.\.\/shared\/sd-labels\.js'/.test(app));
    assert.ok(/attributeFilter: \['aria-label'\]/.test(app) && app.includes("const SD_POPUP = '.sd-toolbar-dropdown-menu, .sd-font-combobox__listbox, .sd-tooltip-content';"));
    // popups are watched from when they arrive in <body> (the dropdown menus come back inside naive-ui's container)
    assert.ok(app.includes("n.matches(SD_POPUP) || n.matches('.v-binder-follower-container') || n.querySelector(SD_POPUP)") && app.includes('relabel.observe(n, watched);'));
    assert.ok(/function applyLabels\(\) \{[\s\S]*?localizeSuperDocLabels\(\$\('group-home'\)\)[\s\S]*?\n\}/.test(app));
  });

  await test('Type strip: font field lists Tekst\'s fonts plus the document\'s own (shared/fonts.js)', () => {
    const fonts = require('../src/shared/fonts');
    const want = ['Arial', 'Courier New', 'Georgia', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
    assert.deepStrictEqual(fonts.FAMILIES, want);
    const base = fonts.toolbarFonts();
    assert.deepStrictEqual(base.map(o => o.label), want);
    assert.deepStrictEqual(fonts.toolbarFonts([]), base);
    assert.deepStrictEqual(fonts.toolbarFonts(null), base);
    // SuperDoc's FontConfig shape: label = first family of key (its active-state tracking), preview, row marker
    for (const o of base) {
      assert.strictEqual(o.key.split(',')[0], o.label);
      assert.strictEqual(o.props.style.fontFamily, o.key);
      assert.strictEqual(o.props['data-item'], 'btn-fontFamily-option');
      assert.strictEqual(o.fontWeight, 400);
    }
    assert.strictEqual(base.find(o => o.label === 'Georgia').key, 'Georgia, serif');
    assert.strictEqual(base.find(o => o.label === 'Courier New').key, 'Courier New, monospace');
    // document fonts are added (deduped case-insensitively, previewed in their render family), sorted by name
    const withDoc = fonts.toolbarFonts([{ logicalFamily: 'Calibri', previewFamily: 'Carlito' }, { logicalFamily: 'georgia', previewFamily: 'Gelasio' },
      { logicalFamily: 'Aptos', previewFamily: '' }, { logicalFamily: 'Calibri', previewFamily: 'Carlito' }, { logicalFamily: '  ' }, null]);
    assert.deepStrictEqual(withDoc.map(o => o.label), ['Aptos', 'Arial', 'Calibri', 'Courier New', 'Georgia', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana']);
    const calibri = withDoc.find(o => o.label === 'Calibri');
    assert.strictEqual(calibri.key, 'Calibri');
    assert.strictEqual(calibri.props.style.fontFamily, 'Carlito');
    assert.strictEqual(withDoc.find(o => o.label === 'Aptos').props.style.fontFamily, 'Aptos');
    assert.strictEqual(withDoc.find(o => o.label === 'Georgia').key, 'Georgia, serif');
    assert.ok(fonts.sameFonts(base, fonts.toolbarFonts()));
    assert.ok(!fonts.sameFonts(base, withDoc));
    assert.ok(!fonts.sameFonts(null, base));
    // app.js passes the list to SuperDoc and refreshes it from the document's font report
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    assert.ok(/import fonts from '\.\.\/\.\.\/shared\/fonts\.js'/.test(app));
    assert.ok(/toolbar: \{[\s\S]*?fonts: fonts\.toolbarFonts\(\),/.test(app));
    assert.ok(/superdoc\.fonts\.onReport\(\(\) => refreshToolbarFonts\(\)\)/.test(app));
    assert.ok(/function refreshToolbarFonts\(\) \{[\s\S]*?getDocumentFontOptions\(\)[\s\S]*?tb\.config\.fonts = next;[\s\S]*?tb\.setActiveEditor\(null\);\s*tb\.setActiveEditor\(editor\);/.test(app));
    // SuperDoc 1.47.2 behaviour this relies on: a custom list replaces its own (document fonts not merged), the list is
    // read from toolbar.config.fonts on every rebuild, and setActiveEditor rebuilds the items
    const sdDir = path.join(root, 'node_modules', 'superdoc', 'dist', 'chunks');
    const sdSrc = fs.readdirSync(sdDir).filter(f => /^src-.*\.es\.js$/.test(f)).map(f => fs.readFileSync(path.join(sdDir, f), 'utf8')).join('\n');
    assert.ok(/function composeToolbarFontOptions\(documentOptions, configFonts[^)]*\) \{\s*if \(configFonts\) return configFonts;/.test(sdSrc));
    assert.ok(/#rebuildToolbarItems\(\) \{\s*this\.#makeToolbarItems\(\{[\s\S]{0,200}?fonts: this\.config\.fonts,/.test(sdSrc));
    assert.ok(/setActiveEditor\(editor\) \{[\s\S]{0,1400}?this\.#rebuildToolbarItems\(\);/.test(sdSrc));
  });

  await test('shortcut labels: macOS glyphs unchanged on darwin, Ctrl+… on Windows (no Ctrl+Alt)', () => {
    for (const k of ['⌘S', '⇧⌘S', '⇧⌘Z', '⌥⌘F', '⌘0', '⌘↩', 'esc', '⌘−', '⌘+', '⇧⌘G']) assert.strictEqual(shortcuts.label(k, 'darwin'), k);
    const win = k => shortcuts.label(k, 'win32');
    assert.strictEqual(win('⌘S'), 'Ctrl+S');
    assert.strictEqual(win('⇧⌘S'), 'Ctrl+Shift+S');
    assert.strictEqual(win('⇧⌘E'), 'Ctrl+Shift+E');
    assert.strictEqual(win('⌘,'), 'Ctrl+,');
    assert.strictEqual(win('⌘↩'), 'Ctrl+Enter');
    assert.strictEqual(win('⌘−'), 'Ctrl+-');
    assert.strictEqual(win('⌘+'), 'Ctrl++');
    assert.strictEqual(win('⌘0'), 'Ctrl+0');
    assert.strictEqual(win('⇧⌘G'), 'Ctrl+Shift+G');
    assert.strictEqual(win('esc'), 'Esc');
    assert.strictEqual(win('⇧⌘Z'), 'Ctrl+Y', 'Windows redo');
    assert.strictEqual(win('⌥⌘F'), 'Ctrl+H', 'Windows replace (Ctrl+Alt+F = AltGr+F)');
    assert.strictEqual(shortcuts.label('', 'win32'), '');
    assert.strictEqual(shortcuts.acceleratorLabel('Shift+CmdOrCtrl+S', 'darwin'), '⇧⌘S');
    assert.strictEqual(shortcuts.acceleratorLabel('Alt+CmdOrCtrl+F', 'darwin'), '⌥⌘F');
    assert.strictEqual(shortcuts.acceleratorLabel('CmdOrCtrl+Enter', 'darwin'), '⌘↩');
    assert.strictEqual(shortcuts.acceleratorLabel('CmdOrCtrl+-', 'darwin'), '⌘−');
    assert.strictEqual(shortcuts.acceleratorLabel('Shift+CmdOrCtrl+S', 'win32'), 'Ctrl+Shift+S');
    assert.strictEqual(shortcuts.acceleratorLabel('CmdOrCtrl+Enter', 'win32'), 'Ctrl+Enter');
    assert.strictEqual(shortcuts.acceleratorLabel(undefined, 'win32'), '');
  });

  await test('renderer key handling per platform: ⌘ on macOS, Ctrl on Windows, Ctrl+Alt (AltGr) never a shortcut', () => {
    const k = (key, mods = {}, code) => Object.assign({ key, code: code || (/^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : ''), metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, mods);
    const mac = e => shortcuts.commandForKey(e, 'darwin');
    const win = e => shortcuts.commandForKey(e, 'win32');
    const cmd = { metaKey: true }, ctrl = { ctrlKey: true };
    // macOS: unchanged table
    assert.strictEqual(mac(k('b', cmd)), 'bold');
    assert.strictEqual(mac(k('z', { ...cmd, shiftKey: true })), 'redo');
    assert.strictEqual(mac(k('ƒ', { ...cmd, altKey: true }, 'KeyF')), 'findReplace');
    assert.strictEqual(mac(k('Enter', cmd)), 'pageBreak');
    assert.strictEqual(mac(k('b', ctrl)), null, '⌃B is not ⌘B');
    assert.strictEqual(mac(k('y', cmd)), null);
    assert.strictEqual(mac(k('h', cmd)), null, '⌘H is Hide on macOS');
    // Windows: Ctrl
    const expect = { b: 'bold', i: 'italic', u: 'underline', z: 'undo', y: 'redo', e: 'alignCenter', l: 'alignLeft', r: 'alignRight', j: 'justify', k: 'link', f: 'find', h: 'findReplace', g: 'findNext' };
    for (const [key, c] of Object.entries(expect)) assert.strictEqual(win(k(key, ctrl)), c, 'Ctrl+' + key);
    assert.strictEqual(win(k('Z', { ...ctrl, shiftKey: true })), 'redo', 'Ctrl+Shift+Z still redoes');
    assert.strictEqual(win(k('X', { ...ctrl, shiftKey: true })), 'strikethrough');
    assert.strictEqual(win(k('G', { ...ctrl, shiftKey: true })), 'findPrevious');
    assert.strictEqual(win(k('Enter', ctrl)), 'pageBreak');
    assert.strictEqual(win(k('/', { ...ctrl, shiftKey: true }, 'Digit7')), 'numberedList', 'Bosnian layout: Shift+7 is "/"');
    assert.strictEqual(win(k('(', { ...ctrl, shiftKey: true }, 'Digit8')), 'bulletList');
    assert.strictEqual(win(k('+', ctrl, 'Equal')), 'zoomIn');
    assert.strictEqual(win(k('=', { ...ctrl, shiftKey: true }, 'Digit0')), 'zoomIn', 'Bosnian layout: Shift+0 is "="');
    assert.strictEqual(win(k('-', ctrl, 'Slash')), 'zoomOut');
    assert.strictEqual(win(k('0', ctrl, 'Digit0')), 'zoomReset');
    // AltGr = Ctrl+Alt on Windows: AltGr+F types "[", AltGr+Q "\\", AltGr+B "{", AltGr+V "@": never a command
    for (const [key, code] of [['[', 'KeyF'], ['\\', 'KeyQ'], ['{', 'KeyB'], ['@', 'KeyV'], ['f', 'KeyF']]) assert.strictEqual(win(k(key, { ...ctrl, altKey: true }, code)), null, 'AltGr ' + code);
    assert.strictEqual(win(k('b', cmd)), null, 'the Windows key is not a modifier for Slova');
    assert.strictEqual(win(k('b', { ...ctrl, metaKey: true })), null);
    assert.strictEqual(win(k('b')), null);
  });

  await test('argv files: Windows paths (Explorer "Open with", second instance), refused .doc/.rtf/.odt, macOS paths', () => {
    const exists = list => f => list.includes(f);
    const winFiles = ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx', 'D:\\data\\a.docx', 'C:\\Users\\Ana\\out.json', 'C:\\Users\\Ana\\Old.doc', 'C:\\Users\\Ana\\L.RTF', 'C:\\Users\\Ana\\x.odt', 'C:\\Users\\Ana\\t.txt'];
    const opt = cwd => ({ cwd, isFile: exists(winFiles), platform: 'win32' });
    assert.deepStrictEqual(platformLib.argvFiles(['C:\\Users\\Ana\\AppData\\Local\\Programs\\Slova\\Slova.exe', 'C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx'], opt('C:\\Windows\\System32')),
      ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx']);
    // relative to the second instance's cwd, forward slashes, switches and the --result / --smoke-out values skipped
    assert.deepStrictEqual(platformLib.argvFiles(['Slova.exe', '--allow-file-access-from-files', '../data/a.docx', '--save-all-and-quit', '--result', 'out.json', '.', 'missing.docx'], opt('D:\\work')), ['D:\\data\\a.docx']);
    assert.deepStrictEqual(platformLib.argvFiles(['Slova.exe', 'Izvještaj 2026.docx', '--result=C:\\Users\\Ana\\out.json'], opt('C:\\Users\\Ana\\Documents')), ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx']);
    // .doc/.rtf/.odt reach the app on Windows (so it can say why it does not open them); other types do not
    assert.deepStrictEqual(platformLib.argvFiles(['Slova.exe', 'Old.doc', 'L.RTF', 'x.odt', 't.txt'], opt('C:\\Users\\Ana')), ['C:\\Users\\Ana\\Old.doc', 'C:\\Users\\Ana\\L.RTF', 'C:\\Users\\Ana\\x.odt']);
    // macOS: dev run `electron . file.docx`; --smoke-out value skipped
    assert.deepStrictEqual(platformLib.argvFiles(['/x/Electron', '.', 'b.docx', '--smoke-test', 'c.rtf', '--smoke-out', 'o.docx'], { cwd: '/Users/ana', isFile: exists(['/Users/ana/b.docx', '/Users/ana/c.rtf', '/Users/ana/o.docx']), platform: 'darwin' }), ['/Users/ana/b.docx', '/Users/ana/c.rtf']);
    assert.deepStrictEqual(platformLib.argvFiles(['/x/Slova', '--result', '/tmp/r.docx'], { cwd: '/', isFile: () => true, platform: 'darwin' }), []);
    assert.strictEqual(platformLib.argValue(['a', '--result', 'x.json'], '--result'), 'x.json');
    assert.strictEqual(platformLib.argValue(['a', '--result=y.json'], '--result'), 'y.json');
    assert.strictEqual(platformLib.argValue(['a'], '--result'), null);
    assert.strictEqual(platformLib.quitWhenAllWindowsClosed('darwin'), false);
    assert.strictEqual(platformLib.quitWhenAllWindowsClosed('win32'), true);
    assert.strictEqual(platformLib.menuLabel('R&D.docx', 'win32'), 'R&&D.docx');
    assert.strictEqual(platformLib.menuLabel('R&D.docx', 'darwin'), 'R&D.docx');
    assert.ok(platformLib.sameFile('C:\\Users\\Ana\\A.DOCX', 'c:\\users\\ana\\a.docx', 'win32'));
    assert.ok(!platformLib.sameFile('/Users/ana/A.docx', '/Users/ana/a.docx', 'darwin'));
    assert.ok(platformLib.sameFile('/Users/ana/a.docx', '/Users/ana/x/../a.docx', 'darwin'));
  });

  await test('formats and Open dialog filters per platform: macOS .docx/.doc/.rtf/.odt, Windows .docx only', () => {
    const tt = k => i18n.t(k);
    assert.deepStrictEqual(platformLib.formats('darwin').openable, ['docx', 'doc', 'rtf', 'odt']);
    assert.deepStrictEqual(platformLib.formats('darwin').refused, []);
    assert.deepStrictEqual(platformLib.formats('win32').openable, ['docx']);
    assert.deepStrictEqual(platformLib.formats('win32').converted, []);
    assert.deepStrictEqual(platformLib.formats('win32').refused, ['doc', 'rtf', 'odt']);
    assert.deepStrictEqual(platformLib.openDialogFilters('darwin', tt), [{ name: 'Word Documents', extensions: ['docx', 'doc', 'rtf', 'odt'] }, { name: 'All Files', extensions: ['*'] }]);
    assert.deepStrictEqual(platformLib.openDialogFilters('win32', tt)[0], { name: 'Word Documents', extensions: ['docx'] });
    assert.strictEqual(platformLib.extOf('C:\\A\\B.DocX', 'win32'), 'docx');
    // the refusal message, localised
    i18n.setLanguage('bs');
    assert.strictEqual(i18n.t('dialog.docxOnly.message'), 'Aplikacija Slova za Windows otvara samo .docx datoteke');
    assert.match(i18n.t('dialog.docxOnly.detail', { ext: 'doc' }), /Ovo je \.doc datoteka/);
    i18n.setLanguage('en');
    assert.strictEqual(i18n.t('dialog.docxOnly.message'), 'Slova for Windows opens .docx files only');
    // main.js: refused formats are reported with that message before any conversion (textutil is macOS only)
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /if \(FORMATS\.refused\.includes\(format\)\) throw/);
    assert.match(main, /t\('dialog\.docxOnly\.message'\)/);
    assert.ok(main.indexOf('FORMATS.refused.includes(format)') < main.indexOf("throw Object.assign(new Error(t('dialog.unsupported'"));
  });

  await test('window title: macOS "Name — Edited"; Windows "Name - Slova" / "*Name - Slova" (file name from any open path)', () => {
    const title = (name, dirty, platform) => platformLib.windowTitle({ name, dirty, editedLabel: i18n.t('doc.edited'), appName: require('../package.json').productName, platform });
    assert.strictEqual(title('Izvještaj.docx', false, 'darwin'), 'Izvještaj.docx');
    assert.strictEqual(title('Izvještaj.docx', true, 'darwin'), 'Izvještaj.docx — Edited');
    assert.strictEqual(title('Izvještaj.docx', false, 'win32'), 'Izvještaj.docx - Slova');
    assert.strictEqual(title('Izvještaj.docx', true, 'win32'), '*Izvještaj.docx - Slova');
    assert.strictEqual(title('Untitled 2', true, 'win32'), '*Untitled 2 - Slova');
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    // one title function for every path; Mac-only window APIs guarded
    assert.match(main, /doc\.win\.setTitle\(platformLib\.windowTitle\(\{ name: displayName\(doc\), dirty: doc\.dirty/);
    assert.strictEqual((main.match(/\.setTitle\(/g) || []).length, 1);
    assert.match(main, /if \(IS_MAC\) \{ \/\/ the dot in the close button[^\n]*\n\s*doc\.win\.setDocumentEdited\(doc\.dirty\);\n\s*doc\.win\.setRepresentedFilename/);
    // saving (Save, Save As, save-all) and opening (argv, second instance, Open, Open Recent all go through openPath -> createWindow) update it
    assert.match(main, /doc\.dirty = false;\n\s*updateTitle\(doc\);/);
    assert.match(main, /docs\.set\(id, doc\);[\s\S]{0,900}updateTitle\(doc\);\n\s*return doc;/);
  });

  await test('main process: Windows lifecycle (AppUserModelID, quit on last window, single instance forwards files, no Mac-only binaries)', () => {
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    // not in a Microsoft Store copy (the package gives the identity there; shared update-core isStoreCopy)
    assert.match(main, /if \(process\.platform === 'win32' && !require\('\.\/generated\/update-core'\)\.isStoreCopy\(\)\) app\.setAppUserModelId\(require\('\.\.\/\.\.\/package\.json'\)\.bundleId\);/);
    assert.match(main, /app\.on\('window-all-closed', \(\) => \{ if \(!SMOKE && !SMOKE_HOST && !secondary && platformLib\.quitWhenAllWindowsClosed\(process\.platform\)\) app\.quit\(\); \}\);/);
    assert.match(main, /requestSingleInstanceLock\(SAVE_ALL \? \{ saveAllAndQuit: true, result: resultPath \} : \{ argv: process\.argv, cwd: process\.cwd\(\) \}\)/);
    assert.match(main, /const argv = data && Array\.isArray\(data\.argv\) \? data\.argv : chromiumArgv;/);
    // macOS-only binaries: textutil only through the converted formats (empty on Windows), /usr/bin/id only on macOS
    assert.match(main, /if \(!IS_MAC\) \{ userNameCache = short; return short; \}\n\s*try \{\n\s*const full = require\('child_process'\)\.execFileSync\('\/usr\/bin\/id'/);
    assert.match(main, /if \(CONVERTED\.includes\(format\)\) \{\n\s*const tmp = await textutilToDocx\(file\);/);
    for (const bin of ['pgrep', 'ditto', 'codesign', '/Applications', 'osascript']) assert.ok(!main.includes(bin), bin + ' in main.js');
    assert.ok(!/exec\w*\(\s*'open'/.test(main), '`open` command in main.js');
    const build = fs.readFileSync(path.join(root, 'scripts', 'build.js'), 'utf8');
    const winPart = build.slice(build.indexOf('async function packageWin'), build.indexOf("if (process.argv.includes('--release'))"));
    for (const bin of ['pgrep', 'ditto', 'codesign', 'sips', 'iconutil', '/Applications', "'open'"]) assert.ok(!winPart.includes(bin), bin + ' in the Windows build path');
    assert.ok(build.indexOf("if (process.argv.includes('--win'))") < build.indexOf("execFileSync('codesign'"), '--win returns before any codesign');
  });

  await test('spelling: Windows never downloads dictionaries (closed loopback URL); languages from UI/system and what Electron offers', () => {
    assert.match(platformLib.NO_DICTIONARY_DOWNLOAD_URL, /^http:\/\/127\.0\.0\.1:9\//);
    const avail = ['en-US', 'en-GB', 'hr', 'sr', 'sh', 'de', 'de-DE'];
    assert.deepStrictEqual(platformLib.spellCheckerLanguages({ ui: 'bs', system: ['bs-Latn-BA'], available: avail }), ['hr', 'en-US']);
    assert.deepStrictEqual(platformLib.spellCheckerLanguages({ ui: 'en', system: ['en-GB', 'hr-HR'], available: avail }), ['en-US', 'en-GB', 'hr']);
    assert.deepStrictEqual(platformLib.spellCheckerLanguages({ ui: 'en', system: ['de-DE'], available: avail }), ['en-US', 'de-DE']);
    assert.deepStrictEqual(platformLib.spellCheckerLanguages({ ui: 'bs', system: [], available: ['en-US', 'sh'] }), ['sh', 'en-US']);
    assert.deepStrictEqual(platformLib.spellCheckerLanguages({ ui: 'bs', system: ['fr-FR'], available: [] }), [], 'never a code Electron does not list (it would throw)');
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    const fn = main.slice(main.indexOf('function setupSpelling'), main.indexOf('// Keep the editor fully offline'));
    assert.ok(fn.indexOf('if (IS_MAC) return;') > 0 && fn.indexOf('if (IS_MAC) return;') < fn.indexOf('setSpellCheckerDictionaryDownloadURL(platformLib.NO_DICTIONARY_DOWNLOAD_URL)'));
    assert.ok(fn.indexOf('setSpellCheckerDictionaryDownloadURL') < fn.indexOf('setSpellCheckerLanguages(langs)'), 'URL set before any language could start a download');
    assert.ok(main.indexOf('blockNetwork();') < main.indexOf('setupSpelling();'));
  });

  // menu templates with stub actions; send() returns a click function that remembers its command
  const reportItem = () => ({ id: 'reportProblem', label: 'Report a problem or request a feature…', click: () => {} });
  const updatesItem = () => ({ id: 'checkForUpdates', label: 'Check for Updates…', click: () => {} });
  const menuFor = (platform, lang = 'en', { report = reportItem(), updates = updatesItem() } = {}) => {
    i18n.setLanguage(lang);
    const send = cmd => Object.assign(() => {}, { cmd });
    const tpl = menuTemplate({ platform, t: (k, v) => i18n.t(k, v), recent: [{ id: 'recent:0', label: 'R&D.docx', click: () => {} }],
      spelling: true, report, updates, actions: { send, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setSpelling() {} } });
    i18n.setLanguage('en');
    return tpl;
  };
  const walk = (items, out = []) => { for (const it of items) { out.push(it); if (Array.isArray(it.submenu)) walk(it.submenu, out); } return out; };
  const MAC_ONLY_ROLES = ['services', 'hide', 'hideOthers', 'unhide', 'front', 'zoom', 'windowMenu', 'window', 'about', 'minimize'];

  await test('menu template per platform: macOS as before; Windows: Settings/Exit in File, About + Updates + Report in Help, no Mac-only roles', () => {
    const mac = menuFor('darwin');
    assert.deepStrictEqual(mac.map(m => m.id || m.role || m.label), ['Slova', 'file', 'edit', 'insert', 'format', 'view', 'windowMenu', 'help']);
    assert.deepStrictEqual(mac[0].submenu.map(i => i.id || i.role || i.type), ['about', 'checkForUpdates', 'separator', 'settings', 'separator', 'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit']);
    assert.strictEqual(mac[7].role, 'help');
    assert.deepStrictEqual(mac[7].submenu.map(i => i.id), ['reportProblem']);
    assert.ok(!walk(mac).some(i => i.id === 'quit'));
    assert.strictEqual(walk(mac).find(i => i.id === 'recent:0').label, 'R&D.docx');
    const win = menuFor('win32');
    assert.deepStrictEqual(win.map(m => m.id), ['file', 'edit', 'insert', 'format', 'view', 'help']);
    const file = win[0].submenu;
    assert.deepStrictEqual(file.slice(-4).map(i => i.id || i.type), ['separator', 'settings', 'separator', 'quit']);
    assert.strictEqual(file[file.length - 1].role, 'quit');
    assert.strictEqual(file[file.length - 1].label, 'Exit');
    assert.strictEqual(file.find(i => i.id === 'settings').accelerator, 'Ctrl+,');
    assert.deepStrictEqual(win[5].submenu.map(i => i.id || i.type), ['about', 'checkForUpdates', 'separator', 'reportProblem']);
    assert.strictEqual(win[5].submenu[0].label, 'About Slova');
    assert.strictEqual(typeof win[5].submenu[3].click, 'function');
    assert.deepStrictEqual(menuFor('win32', 'en', { report: null, updates: null })[5].submenu.map(i => i.id), ['about']);
    const all = walk(win);
    assert.deepStrictEqual(all.filter(i => MAC_ONLY_ROLES.includes(i.role)).map(i => i.role), []);
    for (const id of ['about', 'settings', 'reportProblem', 'checkForUpdates']) assert.strictEqual(all.filter(i => i.id === id).length, 1, id);
    for (const id of ['about', 'settings', 'reportProblem', 'checkForUpdates']) assert.strictEqual(walk(mac).filter(i => i.id === id).length, 1, id);
    assert.strictEqual(all.find(i => i.id === 'recent:0').label, 'R&&D.docx', '"&" doubled on Windows');
    const bs = menuFor('win32', 'bs');
    assert.strictEqual(bs[0].submenu[bs[0].submenu.length - 1].label, 'Izlaz');
    assert.strictEqual(bs[5].label, 'Pomoć');
    assert.strictEqual(bs[5].submenu[0].label, 'O aplikaciji Slova');
    // same commands on both platforms
    const cmds = tpl => new Set(walk(tpl).filter(i => i.click && i.click.cmd).map(i => i.click.cmd));
    assert.deepStrictEqual([...cmds(win)].sort(), [...cmds(mac)].sort());
  });

  await test('menu accelerators: no duplicates per platform; Windows redo Ctrl+Y, replace Ctrl+H, no Ctrl+Alt anywhere', () => {
    for (const platform of ['darwin', 'win32']) {
      const seen = new Map();
      for (const it of walk(menuFor(platform))) {
        if (!it.accelerator) continue;
        const norm = it.accelerator.split('+').map(p => (/^(cmdorctrl|commandorcontrol)$/i.test(p) ? (platform === 'darwin' ? 'Cmd' : 'Ctrl') : p)).map(p => p.toLowerCase()).sort().join('+');
        assert.ok(!seen.has(norm), `${platform}: ${it.accelerator} used by "${seen.get(norm)}" and "${it.label}"`);
        seen.set(norm, it.label);
        if (platform === 'win32') assert.ok(!/alt/i.test(it.accelerator), 'Ctrl+Alt is AltGr: ' + it.accelerator);
      }
    }
    const win = walk(menuFor('win32'));
    assert.strictEqual(win.find(i => i.id === 'findReplace').accelerator, 'Ctrl+H');
    assert.strictEqual(win.find(i => i.click && i.click.cmd === 'redo').accelerator, 'Ctrl+Y');
    const mac = walk(menuFor('darwin'));
    assert.strictEqual(mac.find(i => i.id === 'findReplace').accelerator, 'Alt+CmdOrCtrl+F');
    assert.strictEqual(mac.find(i => i.click && i.click.cmd === 'redo').accelerator, 'Shift+CmdOrCtrl+Z');
  });

  await test('editor shortcuts: every display-only menu accelerator is handled by the renderer key table (same key on both platforms)', () => {
    // a menu item with registerAccelerator: false only shows its shortcut; commandForKey must produce its command
    const toEvent = (accel, platform) => {
      const parts = accel.split('+');
      const key = parts.pop();
      const m = new Set(parts.map(p => p.toLowerCase()));
      const primary = m.has('cmdorctrl') || m.has('ctrl');
      const e = { key: key.length === 1 ? key.toLowerCase() : key, code: /^[A-Z]$/.test(key) ? 'Key' + key : /^\d$/.test(key) ? 'Digit' + key : '',
        metaKey: platform === 'darwin' && primary, ctrlKey: platform !== 'darwin' && primary, altKey: m.has('alt'), shiftKey: m.has('shift') };
      return e;
    };
    let checked = 0;
    for (const platform of ['darwin', 'win32']) {
      for (const it of walk(menuFor(platform)).filter(i => i.registerAccelerator === false)) {
        assert.strictEqual(shortcuts.commandForKey(toEvent(it.accelerator, platform), platform), it.click.cmd, `${platform} ${it.accelerator}`);
        checked++;
      }
    }
    assert.ok(checked >= 40, 'checked ' + checked);
  });

  await test('tooltip shortcuts (index.html, app.js) match the menu accelerators on macOS and Windows', () => {
    const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const pairs = [];
    for (const m of html.matchAll(/data-cmd="(\w+)"[^>]*><\/button>\s*<span class="dk-tooltip"[^>]*><span[^>]*>[^<]*<\/span><kbd>([^<]+)<\/kbd>/g)) pairs.push([m[1], m[2]]);
    const byId = { 'find-prev': 'findPrevious', 'find-next': 'findNext', 'find-toggle-replace': 'findReplace', 'zoom-out': 'zoomOut', 'zoom-in': 'zoomIn', 'zoom-value': 'zoomReset' };
    for (const m of html.matchAll(/id="([\w-]+)"[^>]*>(?:<\/button>)?<span class="dk-tooltip"[^>]*><span[^>]*>[^<]*<\/span><kbd>([^<]+)<\/kbd>/g)) if (byId[m[1]]) pairs.push([byId[m[1]], m[2]]);
    for (const m of app.matchAll(/id: 'btn-(\w+)'[^}\n]*?kbd: '([^']+)'/g)) pairs.push([{ pagebreak: 'pageBreak' }[m[1]] || m[1], m[2]]);
    // the File menu's shortcut hints (FILE_MENU in app.js)
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n\];/.exec(app)[1];
    for (const m of fileMenu.matchAll(/id: '(\w+)'[^}\n]*?shortcut: '([^']+)'/g)) pairs.push([m[1], m[2]]);
    assert.ok(pairs.length >= 12, 'found ' + pairs.length + ' ' + JSON.stringify(pairs));
    let checked = 0;
    for (const platform of ['darwin', 'win32']) {
      const items = walk(menuFor(platform));
      for (const [cmd, kbd] of pairs) {
        const item = items.find(i => (i.click && i.click.cmd === cmd) || i.id === cmd) || (cmd === 'new' && items.find(i => i.id === 'new')) || (cmd === 'open' && items.find(i => i.id === 'open'));
        assert.ok(item, cmd);
        // zoom in: the tooltip shows ⌘+ / Ctrl++, the menu ⌘= / Ctrl+=; the key table takes both (tested above)
        const norm = l => (cmd === 'zoomIn' ? l.replace(/=$/, '+') : l);
        assert.strictEqual(norm(shortcuts.label(kbd, platform)), norm(shortcuts.acceleratorLabel(item.accelerator, platform)), `${platform} ${cmd}: tooltip ${kbd}`);
        checked++;
      }
    }
    assert.ok(checked >= 26, 'checked ' + checked);
    // the renderer relabels every <kbd> through shortcuts.label with the platform from the preload
    assert.match(app, /const PLATFORM = api\.platform \|\| 'darwin';/);
    assert.match(fs.readFileSync(path.join(root, 'src', 'main', 'preload.js'), 'utf8'), /platform: process\.platform,/);
    assert.match(app, /const shortcutFor = e => shortcuts\.commandForKey\(e, PLATFORM\);/);
  });

  await test('Open Recent on Windows: drive paths, case-insensitive, %TEMP% skipped', () => {
    const r = require('../src/main/recent');
    const win = { tmpDirs: ['C:\\Users\\Ana\\AppData\\Local\\Temp'], platform: 'win32' };
    assert.deepStrictEqual(r.addRecent([], 'C:\\Users\\Ana\\Documents\\Izvještaj.docx', win), ['C:\\Users\\Ana\\Documents\\Izvještaj.docx']);
    assert.deepStrictEqual(r.addRecent(['c:\\users\\ana\\documents\\izvještaj.docx', 'D:\\b.docx'], 'C:\\Users\\Ana\\Documents\\Izvještaj.docx', win), ['C:\\Users\\Ana\\Documents\\Izvještaj.docx', 'D:\\b.docx']);
    for (const bad of ['C:\\Users\\Ana\\AppData\\Local\\Temp\\x.docx', 'c:\\users\\ana\\appdata\\local\\temp\\Outlook\\y.docx', 'D:\\w\\tekst-smoke-1\\s.docx'])
      assert.deepStrictEqual(r.addRecent([], bad, win), [], bad);
    assert.deepStrictEqual(r.removeRecent(['C:\\A.docx', 'D:\\b.docx'], 'c:\\a.DOCX', 'win32'), ['D:\\b.docx']);
  });

  await test('Windows icon: build/icon.ico has 16…256 px entries and is what make-icon.js draws', () => {
    const ico = fs.readFileSync(path.join(root, 'build', 'icon.ico'));
    assert.strictEqual(ico.readUInt16LE(2), 1);
    const n = ico.readUInt16LE(4);
    assert.deepStrictEqual(Array.from({ length: n }, (_, i) => ico[6 + i * 16] || 256), [16, 24, 32, 48, 64, 128, 256]);
    assert.strictEqual(ico.readUInt32BE(ico.readUInt32LE(6 + 6 * 16 + 12)), 0x89504e47, '256 px entry is PNG');
    assert.ok(Buffer.compare(require('../scripts/make-icon').ico(), ico) === 0, 'npm run icon:win regenerates it byte for byte');
  });

  await test('Windows installer config: per user, Slova names, appId kept, InstallLocation, "Open with" for .docx only (never the default handler)', () => {
    const { config, WIN_FILE_TYPES } = require('../scripts/installer-win');
    const pkg = require('../package.json');
    assert.strictEqual(pkg.devDependencies['electron-builder'], '26.18.1', 'pinned');
    const c = config({ root, pkg, outDir: path.join(tmp, 'inst') });
    // appId unchanged: the uninstall GUID (UUID v5 of it), Software\<GUID> and the AppUserModelID stay Tekst 1.0.x's
    assert.strictEqual(c.appId, 'app.omnitask.Tekst');
    assert.strictEqual(c.appId, pkg.bundleId);
    assert.strictEqual(c.productName, 'Slova');
    assert.strictEqual(c.nsis.shortcutName || c.productName, 'Slova');
    assert.strictEqual(c.nsis.uninstallDisplayName || c.productName, 'Slova');
    assert.strictEqual(c.nsis.oneClick, true);
    assert.strictEqual(c.nsis.perMachine, false);
    assert.strictEqual(c.nsis.allowElevation, false);
    assert.strictEqual(c.nsis.createStartMenuShortcut, true);
    assert.strictEqual(c.nsis.deleteAppDataOnUninstall, false);
    assert.strictEqual(c.nsis.packElevateHelper, false);
    assert.strictEqual(c.win.signAndEditExecutable, false);
    assert.strictEqual(c.nsis.artifactName, 'Slova-${version}-win-x64-setup.${ext}'.replace('${version}', pkg.version));
    assert.ok(!c.fileAssociations, 'electron-builder fileAssociations would make Slova the default handler');
    assert.deepStrictEqual(WIN_FILE_TYPES.map(f => f.ext), ['docx']);
    const nsh = fs.readFileSync(c.nsis.include, 'utf8');
    const code = nsh.split('\n').filter(l => !l.trim().startsWith(';')).join('\n');
    assert.match(code, /!macro SlovaType EXT/);
    assert.match(code, /!insertmacro SlovaType "docx" /);
    assert.match(code, /!insertmacro SlovaUntype "docx"/);
    assert.ok(!/TekstType|TekstUntype/.test(code), 'macros renamed (store-win.js reads !insertmacro <productName>Type)');
    for (const ext of ['doc', 'rtf', 'odt']) assert.ok(!new RegExp(`"${ext}"|\\.${ext}\\b`).test(code), ext + ' registered');
    // the ProgID keeps its 1.0.x name (a .docx default the user chose points at it), now opening Slova.exe
    assert.match(code, /\.\$\{EXT\}\\OpenWithProgids" "Tekst\.\$\{EXT\}" ""/);
    assert.match(code, /Software\\Classes\\Tekst\.\$\{EXT\}\\shell\\open\\command" "" '"\$INSTDIR\\Slova\.exe" "%1"'/);
    assert.ok(!/\$INSTDIR\\Tekst\.exe/.test(code), 'nothing points at the old exe in the new folder');
    // "Open with" entry for the new exe, under the new name; the old Applications\Tekst.exe is removed on uninstall
    assert.match(code, /WriteRegStr SHCTX "Software\\Classes\\Applications\\Slova\.exe" "FriendlyAppName" "Slova"/);
    assert.match(code, /WriteRegStr SHCTX "Software\\OMNITASK\\Tekst\\Capabilities" "ApplicationName" "Slova"/);
    assert.match(code, /WriteRegStr SHCTX "Software\\RegisteredApplications" "Tekst" "Software\\OMNITASK\\Tekst\\Capabilities"/);
    const uninstall = (/!macro customUnInstall([\s\S]*?)!macroend/.exec(code) || [])[1] || '';
    assert.match(uninstall, /DeleteRegKey SHCTX "Software\\Classes\\Applications\\Slova\.exe"/);
    assert.match(uninstall, /DeleteRegKey SHCTX "Software\\Classes\\Applications\\Tekst\.exe"/);
    assert.ok(!/WriteRegStr[^\n]*Applications\\Tekst\.exe/.test(code), 'never writes the old Applications\\Tekst.exe');
    // a running Tekst.exe (1.0.x, old folder) is waited for: electron-builder's own check looks for Slova.exe only
    assert.match(code, /!define DOKUMENTI_LEGACY_EXE "Tekst\.exe"/);
    assert.match(code, /!ifdef DOKUMENTI_LEGACY_EXE/);
    // Slova 1.1.0's setup.exe always quit (exit code 2): `nsExec::Exec ${DOKUMENTI_FIND_LEGACY}` without backticks
    // passes the command's words as separate parameters (!define drops the backticks), nsExec runs a bare cmd.exe
    // (exit 0) and the installer counts Tekst.exe as running. Both uses must quote the define again.
    const legacyUses = code.match(/^.*\$\{DOKUMENTI_FIND_LEGACY\}.*$/gm).filter(l => !/!define DOKUMENTI_FIND_LEGACY/.test(l));
    assert.strictEqual(legacyUses.length, 2, 'the wait loop and the final check');
    for (const l of legacyUses) assert.strictEqual(l.trim(), 'nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`');
    assert.ok(!/WriteRegStr SHCTX "Software\\Classes\\\.\$\{EXT\}" ""/.test(code), 'never writes the .ext default value');
    assert.ok(!/DeleteRegKey[^\n]*Classes\\\.\$\{EXT\}/.test(code), 'never deletes a .ext key');
    assert.match(code, /WriteRegStr SHCTX "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
    // an upgrade from ...\Programs\Tekst (or electron-builder's ...\tekst) moves to ...\Programs\Slova
    assert.match(code, /!macro customInit[\s\S]*\$\{If\} \$R2 == "\$\{APP_FILENAME\}"[\s\S]*\$\{OrIf\} \$R2 == "Tekst"[\s\S]*StrCpy \$INSTDIR "\$R1\\\$\{PRODUCT_FILENAME\}"/);
  });

  await test('update module on Windows: Help > Check for Updates…, installer path wired with Slova\'s save-all', () => {
    const upd = fs.readFileSync(path.join(root, 'src', 'main', 'generated', 'update-main.js'), 'utf8');
    assert.match(upd, /res\.auto\.kind === 'installer'\) return platform === 'win32'/);
    assert.match(upd, /winInstaller\.launch\(file\)/);
    assert.match(upd, /core\.saveForRestart\(\{ saveAll: \(\) => opts\.saveAll\(\), isDirty: /, 'the installer path saves (and re-checks) like macOS');
    const wi = require('../src/main/generated/win-installer.js');
    assert.throws(() => wi.launch('C:\\x\\Slova-9.9.9-win-x64-setup.exe', { platform: 'darwin', spawn: () => { throw new Error('must not run'); } }), /only runs on Windows/);
    let spawned = null;
    wi.launch('/abs/Slova-9.9.9-win-x64-setup.exe', { platform: 'win32', spawn: (f, a, o) => { spawned = { f, a, o }; return { unref() {} }; } });
    assert.deepStrictEqual([spawned.f, spawned.a, spawned.o.detached, spawned.o.shell], ['/abs/Slova-9.9.9-win-x64-setup.exe', [], true, false]);
    // the setup.exe name the update server serves for win32 matches what installer-win.js builds
    const { config } = require('../scripts/installer-win');
    assert.match(config({ root, pkg: { ...require('../package.json'), version: '9.9.9' }, outDir: tmp }).nsis.artifactName, /^Slova-9\.9\.9-win-x64-setup\.\$\{ext\}$/);
  });

  await test('update: Windows check against the local stub (no real server): installer kind, Slova-<v>-win-x64-setup.exe', async () => {
    const gen = p => require(path.join(root, 'src', 'main', 'generated', p));
    const core = gen('update-core.js'), server = gen('support-server.js'), stubs = gen('update-stub-server.js');
    const version = require('../package.json').version;
    const stub = await stubs.start({ latest: '99.0.0', assetBase: 'Slova', tag: 'slova-v' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'win32', arch: 'x64' }, env), undefined, { timeoutMs: 5000 }), { app: 'tekst', current: version, platform: 'win32' }, env);
      assert.strictEqual(r.update, true);
      assert.strictEqual(r.auto.kind, 'installer');
      assert.match(r.download, /\/Slova-99\.0\.0-win-x64-setup\.exe$/);
    } finally { await stub.close(); }
  });

  await test('built Windows app (when present): PE x64 exe with icon + version info, app.asar with bundle + generated files, legal files, zip, setup', async () => {
    if (!fs.existsSync(path.join(winDir, 'Slova.exe'))) { console.log('     (no dist/Slova-win32-x64: run npm run build:win)'); return; }
    const exePath = path.join(winDir, 'Slova.exe');
    const head = Buffer.alloc(4096);
    const fd = fs.openSync(exePath, 'r'); fs.readSync(fd, head, 0, 4096, 0); fs.closeSync(fd);
    const pe = head.readUInt32LE(0x3c);
    assert.strictEqual(head.toString('latin1', 0, 2), 'MZ');
    assert.strictEqual(head.toString('latin1', pe, pe + 4), 'PE\0\0');
    assert.strictEqual(head.readUInt16LE(pe + 4), 0x8664, 'x64');
    assert.strictEqual(head.readUInt16LE(pe + 24), 0x20b, 'PE32+');
    assert.strictEqual(head.readUInt16LE(pe + 24 + 68), 2, 'GUI subsystem');
    const res = path.join(winDir, 'resources');
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) assert.ok(fs.statSync(path.join(res, f)).size > 500, f);
    assert.ok(!fs.existsSync(path.join(winDir, 'LICENSE')), 'Electron\'s LICENSE moved into resources');
    assert.ok(!fs.existsSync(path.join(res, 'elevate.exe')), 'the installer build did not add elevate.exe');
    const noticesText = fs.readFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    assert.match(noticesText, /"resources" folder next to Slova\.exe/);
    assert.match(noticesText, /^superdoc 1\.47\.2\nLicence: AGPL-3\.0/m);
    assert.ok(!/docx-engine/i.test(noticesText));
    assert.match(fs.readFileSync(path.join(res, 'build-number.txt'), 'utf8'), /^\d{12}\n$/);
    // app.asar: the renderer bundle, the generated shared files, the main process; no sources/tests/build files
    const asar = require('@electron/asar');
    const files = asar.listPackage(path.join(res, 'app.asar')).map(f => f.replace(/\\/g, '/'));
    for (const f of ['/package.json', '/src/main/main.js', '/src/main/menu.js', '/src/main/platform.js', '/src/shared/shortcuts.js', '/src/renderer/index.html', '/src/renderer/build/app.js', '/src/renderer/build/app.css',
      '/src/renderer/generated/tokens.css', '/src/renderer/generated/icons.js', '/src/renderer/generated/toolbar.js', '/src/renderer/generated/filemenu.js', '/src/renderer/generated/about.html', '/src/renderer/generated/support.html', '/src/renderer/generated/update.html',
      '/src/main/generated/about-main.js', '/src/main/generated/support-main.js', '/src/main/generated/update-main.js', '/src/main/generated/win-installer.js', '/src/i18n/bs.json']) assert.ok(files.includes(f), 'app.asar lacks ' + f);
    for (const f of files) assert.ok(!/^\/(src\/renderer\/src|test|scripts|build|docs|dist)\//.test(f) && f !== '/sample.docx' && f !== '/README.md', 'app.asar ships ' + f);
    for (const f of ['tokens.css', 'components.css', 'icons.js', 'toolbar.js', 'filemenu.js']) {
      assert.ok(asar.extractFile(path.join(res, 'app.asar'), 'src/renderer/generated/' + f).equals(fs.readFileSync(path.join(root, '..', 'dokumenti-ui', f === 'icons.js' ? 'icons/' + f : f))), f + ' matches dokumenti-ui');
    }
    const bundledApp = asar.extractFile(path.join(res, 'app.asar'), 'src/renderer/build/app.js').toString('utf8');
    assert.ok(bundledApp.includes('Ctrl+Y') && bundledApp.includes('Ctrl+H'), 'Windows shortcut table bundled into the renderer');
    const notices = require('../../dokumenti-ui/scripts/notices');
    const entries = [...noticesText.matchAll(/^={78}\n(\S+) (\S+)\nLicence:/gm)].map(m => ({ name: m[1], version: m[2] }));
    notices.verifyPackaged(winDir, entries, root);
    // version resource + icon, read back with resedit (what @electron/packager wrote them with)
    const R = await import(require.resolve('resedit', { paths: [require.resolve('@electron/packager', { paths: [root] })] }));
    const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
    const rsrc = R.NtExecutableResource.from(exe);
    const vi = R.Resource.VersionInfo.fromEntries(rsrc.entries)[0];
    const strings = vi.getStringValues(vi.getAllLanguagesForStringValues()[0]);
    const pkg = require('../package.json');
    assert.strictEqual(strings.ProductName, 'Slova');
    assert.strictEqual(strings.CompanyName, 'OMNITASK d.o.o. Sarajevo');
    assert.strictEqual(strings.ProductVersion, pkg.version);
    assert.strictEqual(strings.FileVersion, pkg.version + '.0');
    assert.strictEqual(strings.LegalCopyright, pkg.copyright);
    assert.strictEqual(strings.OriginalFilename, 'Slova.exe');
    const groups = R.Resource.IconGroupEntry.fromEntries(rsrc.entries);
    assert.strictEqual(groups.length, 1);
    assert.deepStrictEqual(groups[0].icons.map(i => i.width || 256), [16, 24, 32, 48, 64, 128, 256]);
    if (fs.existsSync(winZip)) {
      const JSZip = require('jszip');
      const zip = await JSZip.loadAsync(fs.readFileSync(winZip), { checkCRC32: true });
      const names = Object.values(zip.files).filter(f => !f.dir).map(f => f.name);
      const count = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : 1), 0);
      assert.strictEqual(names.length, count(winDir));
      for (const f of ['Slova/Slova.exe', 'Slova/resources/app.asar', 'Slova/resources/THIRD-PARTY-NOTICES.txt', 'Slova/resources/build-number.txt']) assert.ok(names.includes(f), f);
      const zExe = await zip.file('Slova/Slova.exe').async('nodebuffer');
      assert.ok(zExe.equals(fs.readFileSync(exePath)), 'Slova.exe in the zip is byte-identical (CRC checked)');
      const zAsar = await zip.file('Slova/resources/app.asar').async('nodebuffer');
      assert.ok(zAsar.equals(fs.readFileSync(path.join(res, 'app.asar'))));
    }
    if (fs.existsSync(winSetup)) {
      const s = Buffer.alloc(4096);
      const sfd = fs.openSync(winSetup, 'r'); fs.readSync(sfd, s, 0, 4096, 0); fs.closeSync(sfd);
      assert.strictEqual(s.toString('latin1', 0, 2), 'MZ');
      assert.strictEqual(s.toString('latin1', s.readUInt32LE(0x3c), s.readUInt32LE(0x3c) + 4), 'PE\0\0');
      assert.ok(fs.statSync(winSetup).size > 50 * 1048576, 'setup contains the app');
      assert.ok(fs.statSync(winSetup).mtimeMs >= fs.statSync(path.join(res, 'app.asar')).mtimeMs - 1000, 'setup built from the current package');
    }
  });

  await test('paper: defaultPaper(countryCode) is Letter in the Letter countries, A4 elsewhere and when unknown', () => {
    const { defaultPaper, countryOfLocale, LETTER_COUNTRIES } = require('../src/shared/paper');
    for (const cc of ['US', 'us', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'CR', 'GT', 'PA', 'DO', 'PR', ' us ']) assert.strictEqual(defaultPaper(cc), 'letter', cc);
    for (const cc of ['BA', 'ba', 'HR', 'RS', 'DE', 'GB', 'FR', 'AU', 'IN', 'BR', 'AR', 'JP', '', null, undefined, 'USA', 'en-US']) assert.strictEqual(defaultPaper(cc), 'a4', String(cc));
    assert.ok(LETTER_COUNTRIES.size < 20, 'small documented list');
    assert.strictEqual(countryOfLocale('bs-BA'), 'BA');
    assert.strictEqual(countryOfLocale('en_US'), 'US');
    assert.strictEqual(countryOfLocale('zh-Hans-CN'), 'CN');
    assert.strictEqual(countryOfLocale('sr-Latn-RS'), 'RS');
    assert.strictEqual(countryOfLocale('en'), '');
    assert.strictEqual(countryOfLocale(''), '');
  });

  await test('paper: setPageSize sets w:pgSz in every sectPr and keeps the margins', () => {
    const { setPageSize } = require('../src/shared/paper');
    const mar = '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
    const xml = `<w:document><w:body><w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/>${mar}</w:sectPr></w:pPr></w:p><w:sectPr w:rsidR="1"><w:pgSz w:w="12240" w:h="15840"/>${mar}<w:cols w:space="720"/></w:sectPr></w:body></w:document>`;
    const a4 = setPageSize(xml, 'a4');
    assert.strictEqual((a4.match(/<w:pgSz w:w="11906" w:h="16838"\/>/g) || []).length, 2);
    assert.ok(!a4.includes('12240'));
    assert.strictEqual(a4.split(mar).length - 1, 2, 'margins unchanged');
    assert.ok(a4.includes('<w:sectPr w:rsidR="1"><w:pgSz w:w="11906" w:h="16838"/>' + mar + '<w:cols w:space="720"/></w:sectPr>'));
    assert.ok(setPageSize(`<w:body><w:sectPr>${mar}</w:sectPr></w:body>`, 'letter').includes('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' + mar));
    assert.ok(setPageSize('<w:body><w:sectPr/></w:body>', 'a4').includes('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>'));
    assert.ok(setPageSize('<w:body><w:p/></w:body>', 'a4').includes('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>'));
    assert.throws(() => setPageSize(xml, 'a5'));
  });

  await test('paper: new-document .docx from SuperDoc 1.47.2\'s blank template has pgSz A4 for BA and Letter for US', async () => {
    // the same steps as sd1.js blankDocument(defaultPaper(country)), on the template SuperDoc ships (BlankDOCX)
    const JSZip = require('jszip');
    const { defaultPaper, setPageSize } = require('../src/shared/paper');
    const chunks = path.join(root, 'node_modules', 'superdoc', 'dist', 'chunks');
    const file = fs.readdirSync(chunks).find(f => /^blank-docx-.*\.es\.js$/.test(f));
    assert.ok(file, 'SuperDoc blank-docx chunk');
    const b64 = fs.readFileSync(path.join(chunks, file), 'utf8').match(/base64,([A-Za-z0-9+/=]+)/)[1];
    const tpl = await JSZip.loadAsync(Buffer.from(b64, 'base64'));
    const original = await tpl.file('word/document.xml').async('string');
    assert.ok(/<w:pgSz w:w="12240" w:h="15840"\/>/.test(original), 'SuperDoc\'s own blank is US Letter (the bug)');
    const marOf = x => (x.match(/<w:pgMar [^>]*\/>/) || [])[0];
    for (const [cc, w, h] of [['BA', 11906, 16838], ['US', 12240, 15840], ['DE', 11906, 16838], ['CA', 12240, 15840]]) {
      const zip = await JSZip.loadAsync(Buffer.from(b64, 'base64'));
      zip.file('word/document.xml', setPageSize(original, defaultPaper(cc)));
      const out = path.join(tmp, `new-${cc}.docx`);
      fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer' }));
      const { read } = await readDocx(out);
      const xml = await read('word/document.xml');
      const sz = xml.match(/<w:pgSz [^>]*\/>/g);
      assert.deepStrictEqual(sz, [`<w:pgSz w:w="${w}" w:h="${h}"/>`], cc);
      assert.strictEqual(marOf(xml), marOf(original), cc + ' margins unchanged');
    }
  });

  await test('save error: localised detail by error code, file name only, en/bs', () => {
    const { saveErrorKey, saveErrorDetail, SAVE_ERROR_KEYS } = require('../src/main/save-error');
    const err = (code, msg) => Object.assign(new Error(msg || code + ': x'), code ? { code } : {});
    const raw = err('EPERM', "EPERM: operation not permitted, rename 'C:\\Users\\a\\Documents\\.Report.docx.tekst-1.tmp' -> 'C:\\Users\\a\\Documents\\Report.docx'");
    for (const [code, key] of [['EACCES', 'permission'], ['EPERM', 'permission'], ['EROFS', 'permission'], ['EBUSY', 'busy'], ['ETXTBSY', 'busy'],
      ['ENOSPC', 'full'], ['ENOENT', 'missing'], ['EIO', 'generic'], [undefined, 'generic']]) assert.strictEqual(saveErrorKey(err(code)), 'dialog.saveError.' + key, String(code));
    assert.strictEqual(saveErrorKey(null), 'dialog.saveError.generic');
    for (const lang of ['en', 'bs']) {
      i18n.setLanguage(lang);
      for (const k of SAVE_ERROR_KEYS) assert.ok(i18n.DICTIONARIES[lang][k], lang + ' ' + k);
      const d = saveErrorDetail(raw, 'Report.docx', i18n.t);
      assert.ok(d.includes('Report.docx'), d);
      assert.ok(!/EPERM|rename|Users|\\|tekst-1\.tmp|\{name\}/.test(d), d);
      for (const c of ['EACCES', 'EBUSY', 'ENOSPC', 'ENOENT', 'EIO']) {
        const s = saveErrorDetail(err(c), 'Report.docx', i18n.t);
        assert.ok(s.length > 10 && !s.includes(c) && !s.includes('{name}'), lang + ' ' + c + ': ' + s);
      }
    }
    i18n.setLanguage('bs');
    assert.ok(saveErrorDetail(err('EBUSY'), 'a.docx', i18n.t).includes('drugom programu'));
    assert.ok(saveErrorDetail(err('ENOSPC'), 'a.docx', i18n.t).startsWith('Disk je pun'));
    i18n.setLanguage('en');
    assert.ok(saveErrorDetail(err('EROFS'), 'a.docx', i18n.t).includes('read-only'));
  });

  // src/shared/run-commands.js on SuperDoc's real (headless) editor: a rich-text editor like the comments sidebar's
  // inputs has no `run` node, where 1.47.2's backspaceNextToRun / deleteNextToRun threw (Slova 1.1.1 report)
  await test('Backspace at the start / Delete at the end of a comment input (no run node) no longer throw', async () => {
    const { Editor, getRichTextExtensions } = await import('superdoc');
    const { guardRunCommands } = require('../src/shared/run-commands');
    const make = paras => new Editor({ mode: 'text', isHeadless: true, loadFromSchema: true, extensions: getRichTextExtensions(),
      content: { type: 'doc', content: paras.map(t => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] })) } });
    const probe = make(['']);
    assert.strictEqual(guardRunCommands(probe), true);
    assert.strictEqual(guardRunCommands(probe), true, 'installing twice is harmless');
    probe.destroy();
    for (const paras of [['hello'], [''], ['first', 'second']]) {
      const ed = make(paras);
      assert.strictEqual(ed.schema.nodes.run, undefined);
      const caret = pos => ed.dispatch(ed.state.tr.setSelection(ed.state.selection.constructor.create(ed.state.doc, pos)));
      caret(1);
      assert.strictEqual(ed.commands.backspaceNextToRun(), false, 'Backspace at the start of ' + JSON.stringify(paras));
      caret(ed.state.doc.content.size - 1);
      assert.strictEqual(ed.commands.deleteNextToRun(), false, 'Delete at the end of ' + JSON.stringify(paras));
      assert.deepStrictEqual(ed.state.doc.content.content.map(p => p.textContent), paras, 'nothing deleted');
      ed.destroy();
    }
  });

  // src/shared/editing-keys.js: the keys SuperDoc 1.47.2 gets wrong (the editor side is covered by the smoke test's
  // editing group, TEKST_SMOKE_ONLY=editing npm run smoke)
  const editingKeys = require('../src/shared/editing-keys');
  const ev = (key, mods = '') => ({ key, shiftKey: mods.includes('s'), altKey: mods.includes('a'), metaKey: mods.includes('m'), ctrlKey: mods.includes('c') });

  await test('editing keys (macOS): ⌘←/⌘→ use the painted lines, ⌘↑/⌘↓ the document, ⌥↑/⌥↓ the paragraph, ⌃A no select-all', () => {
    const a = (key, mods) => editingKeys.keyAction(ev(key, mods), 'darwin');
    assert.deepStrictEqual(a('ArrowLeft', 'm'), { type: 'line', key: 'Home', shift: false });
    assert.deepStrictEqual(a('ArrowRight', 'ms'), { type: 'line', key: 'End', shift: true });
    assert.deepStrictEqual(a('ArrowDown', 'm'), { type: 'modify', steps: [['move', 'forward', 'documentboundary']] });
    assert.deepStrictEqual(a('ArrowUp', 'ms'), { type: 'modify', steps: [['extend', 'backward', 'documentboundary']] });
    assert.deepStrictEqual(a('ArrowUp', 'a'), { type: 'modify', steps: [['move', 'backward', 'character'], ['move', 'backward', 'paragraphboundary']] });
    assert.deepStrictEqual(a('ArrowDown', 'as'), { type: 'modify', steps: [['extend', 'forward', 'character'], ['extend', 'forward', 'paragraphboundary']] });
    assert.deepStrictEqual(a('a', 'c'), { type: 'modify', steps: [['move', 'backward', 'paragraphboundary']] });
    // left to SuperDoc / the browser: plain and ⇧ arrows, ⌥←/⌥→, ⌘A, ⌃E, Home/End
    for (const [k, m] of [['ArrowLeft', ''], ['ArrowUp', ''], ['ArrowDown', 's'], ['ArrowLeft', 'a'], ['ArrowRight', 'as'], ['a', 'm'], ['e', 'c'], ['Home', ''], ['End', 's'], ['Enter', ''], ['Tab', '']]) {
      assert.strictEqual(a(k, m), null, k + ' ' + m);
    }
  });

  await test('editing keys: deleting a word / to the line start / a whole character, ⇧← at a list item start', () => {
    const mac = (key, mods) => editingKeys.keyAction(ev(key, mods), 'darwin');
    const win = (key, mods) => editingKeys.keyAction(ev(key, mods), 'win32');
    assert.deepStrictEqual(mac('Backspace', 'a'), { type: 'deleteWord', dir: 'backward' });
    assert.deepStrictEqual(mac('Delete', 'a'), { type: 'deleteWord', dir: 'forward' });
    assert.deepStrictEqual(mac('Backspace', 'm'), { type: 'deleteLine' });
    assert.deepStrictEqual(win('Backspace', 'c'), { type: 'deleteWord', dir: 'backward' });
    assert.deepStrictEqual(win('Delete', 'c'), { type: 'deleteWord', dir: 'forward' });
    assert.deepStrictEqual(win('ArrowDown', 'c'), { type: 'modify', steps: [['move', 'forward', 'paragraphboundary'], ['move', 'forward', 'character']] });
    assert.deepStrictEqual(win('ArrowLeft', 'm'), null, 'no ⌘ bindings on Windows');
    for (const p of [mac, win]) {
      assert.deepStrictEqual(p('Backspace'), { type: 'deleteGrapheme', dir: 'backward' });
      assert.deepStrictEqual(p('Delete'), { type: 'deleteGrapheme', dir: 'forward' });
      assert.deepStrictEqual(p('ArrowLeft', 's'), { type: 'extendBack' });
      assert.deepStrictEqual(p('Backspace', 's'), null);
    }
    assert.deepStrictEqual(mac('ArrowLeft', 'as'), { type: 'extendBack' });
  });

  await test('editing keys: grapheme lengths (emoji, flags, combining marks, Bosnian letters)', () => {
    const g = editingKeys.graphemeLength;
    assert.strictEqual(g('abc😀', 'backward'), 2);
    assert.strictEqual(g('x🇧🇦', 'backward'), 4);
    assert.strictEqual(g('👍🏽', 'backward'), 4);
    assert.strictEqual(g('👨‍👩‍👧', 'backward'), 8);
    assert.strictEqual(g('č', 'backward'), 2, 'c + combining caron');
    assert.strictEqual(g('čćđšž', 'backward'), 1);
    assert.strictEqual(g('😀abc', 'forward'), 2);
    assert.strictEqual(g('đ😀', 'forward'), 1);
    assert.strictEqual(g('', 'backward'), 0);
  });

  await test('editing fixes are installed: the editing module is registered before Slova\'s own key handler and on every editor', () => {
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    const install = app.indexOf('\ninstallEditing(');
    const own = app.indexOf("\nwindow.addEventListener('keydown'");
    assert.ok(install > 0 && own > install, 'installEditing before the shortcut handler (capture order)');
    assert.ok(/ed = createAdapter\(superdoc\);\n\s*attachEditing\(superdoc\.activeEditor\);[^\n]*\n\s*watchSelectionLayer\(/.test(app), 'attachEditing + watchSelectionLayer on editor ready');
    // SuperDoc couplings the editing module relies on (README "ProseMirror-level couplings"): still in 1.47.2's code
    const chunks = path.join(root, 'node_modules', 'superdoc', 'dist', 'chunks');
    const src = fs.readdirSync(chunks).filter(f => f.endsWith('.es.js')).map(f => fs.readFileSync(path.join(chunks, f), 'utf8')).join('\n');
    for (const needle of ['new PluginKey("ImageRegistration")', 'presentation-editor__selection-layer--local', 'presentation-editor__selection-rect', 'presentation-editor__selection-caret', 'LINE: "superdoc-line"']) {
      assert.ok(src.includes(needle), 'SuperDoc still has ' + needle);
    }
  });

  await test('pasted images: pixel size from a data: PNG / GIF / JPEG header, null for anything else', () => {
    const size = editingKeys.dataImageSize;
    const b64 = bytes => Buffer.from(bytes).toString('base64');
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x01, 0x2c, 0, 0, 0, 0x96, 8, 6, 0, 0, 0];
    assert.deepStrictEqual(size('data:image/png;base64,' + b64(png)), { width: 300, height: 150 });
    assert.deepStrictEqual(size('data:image/gif;base64,' + b64([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00, 0, 0, 0])), { width: 320, height: 200 });
    // JPEG: SOI, an APP0 segment, then SOF0 (height 480, width 640)
    const jpg = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0xe0, 0x02, 0x80, 3, 0, 0, 0, 0, 0];
    assert.deepStrictEqual(size('data:image/jpeg;base64,' + b64(jpg)), { width: 640, height: 480 });
    for (const bad of ['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAAA', 'data:image/png;base64,!!', '']) assert.strictEqual(size(bad), null, bad);
  });

  await test('paste as plain text: clipboard text normalised, menu item under Paste with the platform\'s name and shortcut, keys', () => {
    const ek = require('../src/shared/editing-keys');
    assert.strictEqual(ek.plainPasteText('a\r\nb\rc\nd'), 'a\nb\nc\nd');
    assert.strictEqual(ek.plainPasteText('x\u0000y'), 'xy');
    assert.strictEqual(ek.plainPasteText(''), '');
    assert.strictEqual(ek.plainPasteText(null), '');
    const { menuTemplate } = require('../src/main/menu');
    for (const [platform, label, accel] of [['darwin', 'Paste and Match Style', 'Alt+Shift+CmdOrCtrl+V'], ['win32', 'Paste as Plain Text', 'Ctrl+Shift+V']]) {
      const tpl = menuTemplate({ platform, t: k => i18n.translate('en', k), actions: { send: () => () => {}, about() {}, settings() {}, setSpelling() {}, openRecent() {}, clearRecent() {} } });
      const edit = tpl.find(m => m.id === 'edit').submenu;
      const i = edit.findIndex(x => x.id === 'pastePlain');
      assert.ok(i > 0 && edit[i - 1].role === 'paste', platform);
      assert.strictEqual(edit[i].label, label);
      assert.strictEqual(edit[i].accelerator, accel);
    }
    assert.strictEqual(i18n.translate('bs', 'menu.edit.pasteMatchStyle'), 'Zalijepi kao običan tekst');
    assert.strictEqual(i18n.translate('bs', 'menu.edit.pastePlain'), 'Zalijepi kao običan tekst');
    const sc = require('../src/shared/shortcuts');
    const k = (o, p) => sc.commandForKey({ key: 'v', code: 'KeyV', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o }, p);
    assert.strictEqual(k({ metaKey: true, shiftKey: true, altKey: true, key: '◊' }, 'darwin'), 'pastePlain');
    assert.strictEqual(k({ metaKey: true, shiftKey: true }, 'darwin'), 'pastePlain');
    assert.strictEqual(k({ metaKey: true }, 'darwin'), null); // ⌘V stays the ordinary paste
    assert.strictEqual(k({ ctrlKey: true, shiftKey: true }, 'win32'), 'pastePlain');
    assert.strictEqual(k({ ctrlKey: true }, 'win32'), null);
    assert.strictEqual(k({ ctrlKey: true, shiftKey: true, altKey: true }, 'win32'), null); // AltGr
  });

  await test('spelling-split runs in a line with a tab: pieces laid side by side from the run\'s left', () => {
    const { stackLefts } = require('../src/shared/editing-keys');
    assert.deepStrictEqual(stackLefts(95.25, [40, 10, 0, 25]), [95.25, 135.25, 145.25, 145.25]);
    assert.deepStrictEqual(stackLefts('12px', [5]), [0]); // not a number: from 0 (parseFloat is done by the caller)
    assert.deepStrictEqual(stackLefts(10, [-3, 4]), [10, 10]);
  });

  // ---- Insert ▸ Page Number (src/shared/page-numbers.js, src/shared/sect-pr.js)
  const pn = require('../src/shared/page-numbers');
  const EN_T = i18n.translate('en', 'ins.pageNumber.template'), BS_T = i18n.translate('bs', 'ins.pageNumber.template');
  const TEMPLATES = [EN_T, BS_T];
  const para = text => ({ type: 'paragraph', attrs: { paragraphProperties: {} }, content: [{ type: 'run', content: [{ type: 'text', text }] }] });
  const texts = doc => doc.content.map(b => (b.content || []).map(n => n.type === 'page-number' ? '#' : n.type === 'total-page-number' ? 'N' : (n.content || []).map(c => c.text).join('')).join(''));

  await test('page numbers: the paragraph is real PAGE / NUMPAGES fields with the language\'s text around them', () => {
    assert.strictEqual(EN_T, 'Page {n} of {total}');
    assert.strictEqual(BS_T, 'Stranica {n} od {total}');
    const one = pn.buildParagraph({ format: 'page', align: 'center' });
    assert.deepStrictEqual(one, { type: 'paragraph', attrs: { paragraphProperties: { justification: 'center' } }, content: [{ type: 'page-number', attrs: { instruction: 'PAGE' } }] });
    const bs = pn.buildParagraph({ format: 'pageOfTotal', align: 'right', template: BS_T });
    assert.strictEqual(bs.attrs.paragraphProperties.justification, 'right');
    assert.deepStrictEqual(bs.content.map(n => n.type === 'run' ? n.content[0].text : n.attrs.instruction), ['Stranica ', 'PAGE', ' od ', 'NUMPAGES']);
    assert.deepStrictEqual(pn.templateParts('{n} / {total}'), ['\u0001', ' / ', '\u0002']);
    assert.strictEqual(pn.buildParagraph({ format: 'page', align: 'bogus' }).attrs.paragraphProperties.justification, 'center');
  });

  await test('page numbers: recognised again in either language, and Word\'s plain PAGE paragraph too; anything else is not', () => {
    for (const [format, align, template] of [['page', 'left'], ['page', 'right'], ['pageOfTotal', 'center', EN_T], ['pageOfTotal', 'right', BS_T]]) {
      assert.deepStrictEqual(pn.describeParagraph(pn.buildParagraph({ format, align, template }), TEMPLATES), { format, align });
    }
    // Word: a PAGE field in its own text node layout, aligned with textAlign
    assert.deepStrictEqual(pn.describeParagraph({ type: 'paragraph', attrs: { textAlign: 'right' }, content: [{ type: 'page-number' }] }, TEMPLATES), { format: 'page', align: 'right' });
    // text next to the number is the user's, not ours
    const mixed = { type: 'paragraph', content: [{ type: 'run', content: [{ type: 'text', text: 'Footer text · page ' }] }, { type: 'page-number' }] };
    assert.strictEqual(pn.describeParagraph(mixed, TEMPLATES), null);
    assert.strictEqual(pn.describeParagraph(para('Page 1 of 3'), TEMPLATES), null);
    assert.strictEqual(pn.describeParagraph(pn.buildParagraph({ format: 'pageOfTotal', template: 'Seite {n} von {total}' }), TEMPLATES), null);
    assert.strictEqual(pn.describeParagraph({ type: 'table' }, TEMPLATES), null);
  });

  await test('page numbers: planPart keeps the part\'s own text, footer at the bottom, header at the top, replaces in place, removes', () => {
    const add = { format: 'page', align: 'center' };
    const footer = { type: 'doc', content: [para('Existing footer')] };
    const f1 = pn.planPart(footer, { add, header: false, templates: TEMPLATES });
    assert.ok(f1.changed && !f1.had);
    assert.deepStrictEqual(texts(f1.doc), ['Existing footer', '#']);
    const h1 = pn.planPart({ type: 'doc', content: [para('Existing header')] }, { add, header: true, templates: TEMPLATES });
    assert.deepStrictEqual(texts(h1.doc), ['#', 'Existing header']);
    // an empty part: the number is its only paragraph
    assert.deepStrictEqual(texts(pn.planPart({ type: 'doc', content: [{ type: 'paragraph' }] }, { add, templates: TEMPLATES }).doc), ['#']);
    // again with the same settings: nothing changes (no double number)
    const again = pn.planPart(f1.doc, { add, templates: TEMPLATES });
    assert.ok(!again.changed && again.had);
    // another format replaces it where it is
    const swap = pn.planPart({ type: 'doc', content: [para('a'), pn.buildParagraph(add), para('b')] }, { add: { format: 'pageOfTotal', align: 'right', template: BS_T }, templates: TEMPLATES });
    assert.deepStrictEqual(texts(swap.doc), ['a', 'Stranica # od N', 'b']);
    assert.strictEqual(swap.doc.content[1].attrs.paragraphProperties.justification, 'right');
    // a style of the part's paragraphs is used for the new one
    const styled = { type: 'doc', content: [{ ...para('x'), attrs: { paragraphProperties: { styleId: 'Footer' } } }] };
    assert.strictEqual(pn.planPart(styled, { add, templates: TEMPLATES }).doc.content[1].attrs.paragraphProperties.styleId, 'Footer');
    // remove: only ours go, the part's text stays; an emptied part keeps one empty paragraph
    const rm = pn.planPart(swap.doc, { add: null, templates: TEMPLATES });
    assert.ok(rm.changed && rm.had);
    assert.deepStrictEqual(texts(rm.doc), ['a', 'b']);
    assert.deepStrictEqual(pn.planPart({ type: 'doc', content: [pn.buildParagraph(add)] }, { templates: TEMPLATES }).doc.content, [{ type: 'paragraph' }]);
    // a part without page numbers and nothing to add: unchanged
    assert.ok(!pn.planPart(footer, { templates: TEMPLATES }).changed);
  });

  await test('page numbers: parts in effect per section and what each one gets (first page, different first page)', () => {
    const secs = [
      { titlePage: true, headerRefs: { default: 'h1', first: 'h1f' }, footerRefs: { default: 'f1', first: 'f1f' } },
      { titlePage: false, headerRefs: {}, footerRefs: { default: 'f2' } },
    ];
    assert.deepStrictEqual(pn.effectiveRefs(secs)[1], { header: { default: 'h1', first: 'h1f', even: null }, footer: { default: 'f2', first: 'f1f', even: null } });
    const roles = s => Object.fromEntries([...pn.partRoles(secs, s)].map(([k, v]) => [k, v.kind[0] + (v.add ? '+' : '-')]));
    assert.deepStrictEqual(roles({ kind: 'footer', hideFirst: false }), { h1: 'h-', h1f: 'h-', f1: 'f+', f1f: 'f+', f2: 'f+' });
    assert.deepStrictEqual(roles({ kind: 'footer', hideFirst: true }), { h1: 'h-', h1f: 'h-', f1: 'f+', f1f: 'f-', f2: 'f+' });
    assert.deepStrictEqual(roles({ kind: 'header', hideFirst: true }), { h1: 'h+', h1f: 'h-', f1: 'f-', f1f: 'f-', f2: 'f-' });
    assert.deepStrictEqual(roles(null), { h1: 'h-', h1f: 'h-', f1: 'f-', f1f: 'f-', f2: 'f-' });
    // without a different first page the first-page part is not shown, so it gets no number
    assert.deepStrictEqual(Object.fromEntries([...pn.partRoles([{ ...secs[0], titlePage: false }], { kind: 'footer' })].map(([k, v]) => [k, v.add])), { h1: false, h1f: false, f1: true, f1f: false });
  });

  await test('page numbers: section properties are written in the schema\'s order (references first, titlePg before docGrid)', () => {
    const { orderSectPr } = require('../src/shared/sect-pr');
    const out = '<w:sectPr><w:headerReference w:type="default" r:id="rId6" /><w:pgSz w:w="11906" /><w:pgMar w:top="1440" /><w:docGrid w:linePitch="360" /><w:titlePg /><w:footerReference w:type="first" r:id="rId12" /></w:sectPr>';
    assert.strictEqual(orderSectPr(`<w:body><w:p/>${out}</w:body>`),
      '<w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId6" /><w:footerReference w:type="first" r:id="rId12" /><w:pgSz w:w="11906" /><w:pgMar w:top="1440" /><w:titlePg /><w:docGrid w:linePitch="360" /></w:sectPr></w:body>');
    // a sectPrChange's own sectPr is left alone, already ordered XML is returned as it is
    const tracked = '<w:sectPr><w:pgSz/><w:sectPrChange w:id="1"><w:sectPr><w:docGrid/><w:pgSz/></w:sectPr></w:sectPrChange><w:headerReference w:type="default" r:id="a"/></w:sectPr>';
    assert.strictEqual(orderSectPr(tracked), '<w:sectPr><w:headerReference w:type="default" r:id="a"/><w:pgSz/><w:sectPrChange w:id="1"><w:sectPr><w:docGrid/><w:pgSz/></w:sectPr></w:sectPrChange></w:sectPr>');
    const ok = '<w:sectPr><w:footerReference w:type="default" r:id="x"/><w:headerReference w:type="default" r:id="y"/><w:pgSz/></w:sectPr>';
    assert.strictEqual(orderSectPr(ok), ok);
    assert.strictEqual(orderSectPr('<w:body/>'), '<w:body/>');
  });

  await test('page numbers: Insert menu item, ribbon button with an option chooser, chooser texts in both languages', () => {
    const menu = fs.readFileSync(path.join(root, 'src/main/menu.js'), 'utf8');
    assert.ok(/id: 'pageNumber', label: t\('menu\.insert\.pageNumber'\), click: send\('pageNumber'\)/.test(menu));
    const appSrc = fs.readFileSync(path.join(root, 'src/renderer/src/app.js'), 'utf8');
    assert.ok(/id: 'btn-pagenumber'[^\n]*menu: pageNumberForm/.test(appSrc));
    assert.ok(/case 'pageNumber':/.test(appSrc));
    const bs = k => i18n.translate('bs', k);
    assert.deepStrictEqual(['ins.pageNumber', 'ins.pageNumber.header', 'ins.pageNumber.footer', 'ins.pageNumber.left', 'ins.pageNumber.center', 'ins.pageNumber.right', 'ins.pageNumber.hideFirst', 'ins.pageNumber.remove'].map(bs),
      ['Broj stranice', 'Zaglavlje', 'Podnožje', 'Lijevo', 'Sredina', 'Desno', 'Ne prikazuj na prvoj stranici', 'Ukloni brojeve stranica']);
  });

  await test('text box: EMU / px conversion (SuperDoc\'s whole px, 9525 EMU each), clamping to the page, the default place', () => {
    const tb = require('../src/shared/textbox');
    assert.strictEqual(tb.pxToEmu(96), 914400);
    assert.strictEqual(tb.emuToPx(914400), 96);
    assert.strictEqual(tb.emuToPx(3600000), 378); // 377.95 rounds like SuperDoc
    assert.strictEqual(tb.pxToEmu(tb.emuToPx(1828800)), 1828800);
    const page = { w: 794, h: 1123 }; // A4
    assert.deepStrictEqual(tb.clampBox({ x: 700, y: 1100, w: 240, h: 96 }, page), { x: 554, y: 1027, w: 240, h: 96 });
    assert.deepStrictEqual(tb.clampBox({ x: -30, y: -5, w: 5, h: 2000 }, page), { x: 0, y: 0, w: 20, h: 1123 });
    assert.deepStrictEqual(tb.clampBox({ x: 10.4, y: 20.6, w: 100.5, h: 50 }, page), { x: 10, y: 21, w: 101, h: 50 });
    assert.deepStrictEqual(tb.defaultBox({ page, caretY: 300 }), { x: 277, y: 300, w: 240, h: 96 });
    assert.deepStrictEqual(tb.defaultBox({ page, caretY: 1100 }), { x: 277, y: 1027, w: 240, h: 96 });
    assert.deepStrictEqual(tb.defaultBox({ page, margins: { left: 48, right: 48, top: 72, bottom: 72 } }), { x: 277, y: 72, w: 240, h: 96 });
  });

  await test('text box: the <w:drawing> of a new box (page-relative anchor, wrapNone, txBox, no fill, line on / off), well-formed', () => {
    const tb = require('../src/shared/textbox');
    const d = tb.drawingXml({ box: { x: 100, y: 200, w: 240, h: 96 }, id: 7 });
    const xml = tb.toXml(d);
    const ns = 'xmlns:w="w" xmlns:wp="wp" xmlns:wps="wps"';
    if (WIN) skippedOnWindows('well-formedness by macOS /usr/bin/xmllint; the markup is checked');
    else execFileSync('/usr/bin/xmllint', ['--noout', '-'], { input: `<r ${ns}>${xml}</r>` });
    assert.ok(/<wp:positionH relativeFrom="page"><wp:posOffset>952500<\/wp:posOffset><\/wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>1905000<\/wp:posOffset>/.test(xml));
    assert.ok(/<wp:extent cx="2286000" cy="914400"\/>/.test(xml) && /<a:ext cx="2286000" cy="914400"\/>/.test(xml));
    assert.ok(/<wp:wrapNone\/>/.test(xml) && /behindDoc="0"/.test(xml) && /<wp:docPr id="7" name="Text Box 7"\/>/.test(xml));
    assert.ok(/<wps:cNvSpPr txBox="1"\/>/.test(xml) && /<wps:txbx><w:txbxContent><w:p\/><\/w:txbxContent><\/wps:txbx>/.test(xml));
    assert.ok(/<\/a:prstGeom><a:noFill\/><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"\/>/.test(xml));
    assert.ok(tb.hasBorder(d));
    const off = tb.setBorder(d, false);
    assert.ok(!tb.hasBorder(off) && /<a:ln><a:noFill\/><\/a:ln>/.test(tb.toXml(off)));
    assert.ok(tb.hasBorder(d), 'setBorder returns a copy');
    assert.ok(tb.hasBorder(tb.setBorder(off, true)));
    const a = tb.nodeAttrs({ box: { x: 100, y: 200, w: 240, h: 96 }, drawing: off, border: false });
    assert.deepStrictEqual([a.container.marginOffset, a.container.width, a.container.strokeColor, a.container.isTextBox, a.container.anchorData.vRelativeFrom], [{ horizontal: 100, top: 200 }, 240, null, true, 'page']);
  });

  await test('text box: on open, a box\'s run goes to its paragraph\'s start; a paragraph of only boxes is marked; on save it goes back', () => {
    const tb = require('../src/shared/textbox');
    const { wordTextBoxRun, WORD_BOX } = require('./textbox-check');
    const box = wordTextBoxRun(WORD_BOX, 1);
    const B = '[BOX]';
    const show = x => x.split(box).join(B).replace(/<w:r><mc:AlternateContent>[\s\S]*?<\/mc:AlternateContent><\/w:r>/g, B);
    const doc = body => `<w:document><w:body>${body}<w:sectPr/></w:body></w:document>`;
    const t = x => `<w:r><w:t>${x}</w:t></w:r>`;
    // in the middle of a paragraph -> at its start (after w:pPr)
    assert.strictEqual(show(tb.boxRunsFirst(doc(`<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${t('A')}${box}${t('B')}</w:p>`))), show(doc(`<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${box}${t('A')}${t('B')}</w:p>`)));
    // already first, no box, a box positioned from a character / a line: unchanged (the same string)
    for (const x of [doc(`<w:p>${box}${t('A')}</w:p>`), doc(`<w:p>${t('A')}</w:p>`), doc(`<w:p>${t('A')}${box.replace('relativeFrom="page"><wp:posOffset>1828800', 'relativeFrom="character"><wp:posOffset>1828800')}</w:p>`)]) assert.strictEqual(tb.boxRunsFirst(x), x);
    // inside a table cell too
    assert.ok(show(tb.boxRunsFirst(doc(`<w:tbl><w:tr><w:tc><w:p>${t('C')}${box}</w:p></w:tc></w:tr></w:tbl>`))).includes(`<w:p>${B}${t('C')}</w:p>`));
    // a paragraph with nothing but the box: its anchor is marked (SuperDoc drops such a paragraph)
    const own = tb.boxRunsFirst(doc(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${box}</w:p><w:p>${t('D')}</w:p>`));
    assert.ok(own.includes(`<wp:anchor ${tb.OWN}="1" `) && own.split(tb.OWN).length === 2, 'one mark (the VML fallback has no wp:anchor)');
    // save: the paragraph SuperDoc writes for a box goes into the next paragraph (after its pPr); boxes in a row too
    const sd = r => `<w:p>${r}</w:p>`;
    assert.strictEqual(show(tb.mergeBoxParagraphs(doc(`${sd(box)}${sd(box)}<w:p><w:pPr><w:jc/></w:pPr>${t('E')}</w:p>${sd(t('F'))}`))), show(doc(`<w:p><w:pPr><w:jc/></w:pPr>${box}${box}${t('E')}</w:p>${sd(t('F'))}`)));
    assert.strictEqual(show(tb.mergeBoxParagraphs(doc(`${sd(box)}<w:p/>`))), show(doc(`<w:p>${box}</w:p>`)));
    // run properties inside a box are put in the schema's order on save (SuperDoc wrote <w:szCs/><w:b/>)
    assert.strictEqual(tb.orderRunProperties('<w:rPr><w:szCs w:val="22" /><w:b /><w:lang w:val="bs"/><w:color w:val="FF0000"/></w:rPr>'), '<w:rPr><w:b /><w:color w:val="FF0000"/><w:szCs w:val="22" /><w:lang w:val="bs"/></w:rPr>');
    const unordered = box.replace('<w:rPr><w:b/></w:rPr>', '<w:rPr><w:szCs w:val="22"/><w:b/></w:rPr>');
    assert.ok(tb.mergeBoxParagraphs(doc(`${sd(unordered)}<w:p/>`)).includes('<w:rPr><w:b/><w:szCs w:val="22"/></w:rPr>'));
    // a marked box keeps its own paragraph (the mark goes); a box before a table or at the end stays as it is
    const marked = tb.mergeBoxParagraphs(own.replace(/<w:pPr><w:jc w:val="center"\/><\/w:pPr>/, ''));
    assert.ok(!marked.includes(tb.OWN) && show(marked).includes(`<w:p>${B}</w:p><w:p>${t('D')}</w:p>`));
    assert.strictEqual(show(tb.mergeBoxParagraphs(doc(`${sd(box)}<w:tbl/>`))), show(doc(`${sd(box)}<w:tbl/>`)));
    // a box in the body round-trips: open (moved first) -> SuperDoc's split -> save (merged) = the box at the paragraph's start
    const opened = tb.boxRunsFirst(doc(`<w:p>${t('A')}${box}${t('B')}</w:p>`));
    assert.strictEqual(show(opened), show(doc(`<w:p>${box}${t('A')}${t('B')}</w:p>`)));
    assert.strictEqual(show(tb.mergeBoxParagraphs(doc(`${sd(box)}<w:p>${t('A')}${t('B')}</w:p>`))), show(opened));
  });

  await test('text box: Insert menu item, ribbon button with its chooser, texts in both languages, wired into open and save', () => {
    const menu = fs.readFileSync(path.join(root, 'src/main/menu.js'), 'utf8');
    assert.ok(/id: 'textBox', label: t\('menu\.insert\.textBox'\), click: send\('textBox'\)/.test(menu));
    const appSrc = fs.readFileSync(path.join(root, 'src/renderer/src/app.js'), 'utf8');
    assert.ok(/id: 'btn-textbox'[^\n]*menu: textBoxForm/.test(appSrc) && /case 'textBox':/.test(appSrc));
    assert.ok(/textBoxesOnSave\(bytes\)/.test(appSrc) && (appSrc.match(/textBoxesOnOpen\(/g) || []).length >= 2, 'open (editor and print view) and save fix-ups');
    const bs = k => i18n.translate('bs', k), en = k => i18n.translate('en', k);
    assert.deepStrictEqual(['menu.insert.textBox', 'ins.textBox', 'ins.textBox.border', 'ins.textBox.insert'].map(en), ['Text Box', 'Text Box', 'Border', 'Insert Text Box']);
    assert.deepStrictEqual(['menu.insert.textBox', 'ins.textBox', 'ins.textBox.border', 'ins.textBox.insert'].map(bs), ['Tekstualni okvir', 'Tekstualni okvir', 'Ivica', 'Umetni tekstualni okvir']);
  });

  await test('text box fixtures in test/fixtures are what test/textbox-check.js writes', async () => {
    const JSZip = require('jszip');
    const { makeTextboxFixtures } = require('./textbox-check');
    const made = await makeTextboxFixtures(path.join(tmp, 'tbfix'));
    for (const k of ['word', 'plain']) {
      const read = async f => (await JSZip.loadAsync(fs.readFileSync(f))).file('word/document.xml').async('string');
      assert.strictEqual(await read(path.join(root, 'test/fixtures', path.basename(made[k]))), await read(made[k]), k);
    }
  });

  await test('no TEKST_PROBE_MAIN hook in shipped code (a main-process module named by an env var) unless guarded by !app.isPackaged', () => {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const bad = [];
    for (const f of walk(path.join(root, 'src')).filter(f => /\.(js|cjs|mjs|json|html)$/.test(f))) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (!l.includes('TEKST_PROBE_MAIN')) return;
        const ctx = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
        if (!/!\s*app\.isPackaged/.test(ctx)) bad.push(path.relative(root, f) + ':' + (i + 1));
      });
    }
    assert.deepStrictEqual(bad, []);
  });

  // ------------------------------------------------------------------ Mac App Store copy (process.mas, App Sandbox)
  await test('Mac App Store copy: updater off, About names the Mac App Store, shared file-access helpers (self-test), synced', () => {
    const core = require('../src/main/generated/update-core');
    const mas = { platform: 'darwin', mas: true };
    assert.strictEqual(core.isStoreCopy(mas), true);
    assert.strictEqual(core.storeKind(mas), 'mac');
    for (const p of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }]) assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
    // the macOS app menu has no "Check for Updates…" when the updater's menuItem() is null (a store copy)
    const { menuTemplate } = require('../src/main/menu');
    const actions = new Proxy({}, { get: () => () => () => {} });
    const ids = upd => menuTemplate({ platform: 'darwin', t: k => k, actions, recent: [], updates: upd })[0].submenu.filter(i => i.id).map(i => i.id);
    assert.ok(!ids(null).includes('checkForUpdates'));
    assert.ok(ids({ id: 'checkForUpdates', label: 'u' }).includes('checkForUpdates'), 'the direct-download app keeps it');
    const Module = require('module');
    const load = Module._load;
    Module._load = function (r, ...a) { return r === 'electron' ? { app: {}, BrowserWindow: function () {}, ipcMain: { handle() {} } } : load.call(this, r, ...a); };
    let about;
    try { about = require('../src/main/generated/about-main'); } finally { Module._load = load; }
    assert.strictEqual(about.installSource('en', mas), 'Installed from the Mac App Store');
    assert.strictEqual(about.installSource('en', { platform: 'darwin' }), null);
    // the shared helpers: their own self-test, and the generated copy is in the sync list and matches its source
    assert.match(execFileSync(process.execPath, [path.join(root, '..', 'dokumenti-ui', 'mas', 'test.js')], { encoding: 'utf8' }), /mas self-test: \d+ passed, 0 failed/);
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('mas/mas-files.js'));
    assert.strictEqual(readSrc('src', 'main', 'generated', 'mas-files.js'), fs.readFileSync(path.join(root, '..', 'dokumenti-ui', 'mas', 'mas-files.js'), 'utf8'));
    // no self-rename in a store copy (the store installs Slova.app; the sandbox may not touch the bundle)
    const { renamePlan } = require('../src/main/legacy');
    const tekstApp = { platform: 'darwin', packaged: true, execPath: '/Applications/Tekst.app/Contents/MacOS/Slova', exists: () => false, pendingFiles: [] };
    assert.deepStrictEqual(renamePlan({ ...tekstApp, mas: true }), { action: 'skip', reason: 'Mac App Store copy' });
    assert.strictEqual(renamePlan(tekstApp).action, 'rename', 'the direct-download app still renames');
  });

  await test('Mac App Store copy: main.js wiring (no lock, no save-all, no rename, bookmarks in Open and Save, access held per window, in-place saves)', () => {
    const main = readSrc('src', 'main', 'main.js');
    assert.match(main, /const MAS = masFiles\.isMas\(\);/);
    assert.match(main, /const access = masFiles\.createAccess\(\{ start: MAS \? bm => app\.startAccessingSecurityScopedResource\(bm\) : null \}\);/);
    assert.match(main, /const SAVE_ALL = !MAS && process\.argv\.includes\('--save-all-and-quit'\);/);
    assert.match(main, /if \(!SMOKE && masFiles\.useSingleInstanceLock\(\{ mas: MAS \}\)\) \{/);
    assert.strictEqual((main.match(/requestSingleInstanceLock\(/g) || []).length, 1);
    assert.match(main, /legacy\.renamePlan\(\{ platform: process\.platform, packaged: app\.isPackaged, execPath: process\.execPath, exists: f => fs\.existsSync\(f\), pendingFiles, mas: MAS \}\)/);
    // bookmarks asked for in the Open dialog and the Save dialog (not in Export as PDF, which is not reopened)
    assert.strictEqual((main.match(/securityScopedBookmarks: MAS,/g) || []).length, 2);
    assert.match(main, /for \(const \[i, f\] of r\.filePaths\.entries\(\)\) await openPath\(f, \{ bookmark: \(r\.bookmarks \|\| \[\]\)\[i\] \|\| null \}\);/);
    assert.match(main, /bookmark = r\.bookmark \|\| null;/);
    // access: started on open, held by the document, released when its window closes; Save As replaces it
    assert.match(main, /const stop = MAS \? access\.acquire\(/);
    assert.match(main, /access\.hold\(doc, stop\);/);
    assert.match(main, /win\.on\('closed', \(\) => \{ docs\.delete\(id\); access\.release\(doc\); \}\);/);
    assert.match(main, /if \(MAS && bookmark\) access\.replace\(doc, access\.acquire\(bookmark\)\);/);
    assert.match(main, /app\.on\('will-quit', \(\) => access\.releaseAll\(\)\);/);
    // every save writes in place in a MAS copy; save-all never picks a new file there
    assert.match(main, /writeDocx\(target, Buffer\.from\(bytes\), \{ inPlace: MAS \}\);/);
    assert.ok(!/\.tekst-\$\{process\.pid\}\.tmp/.test(main), 'no temporary-file save of its own in main.js (save-target.js writeDocx)');
    assert.match(main, /saveTarget\(doc, \{ documentsDir: app\.getPath\('documents'\), mas: MAS \}\);\n[\s\S]{0,300}if \(!to\) throw new Error/);
    // Open Recent by bookmarks, never fs.existsSync alone, in a MAS copy
    assert.match(main, /masFiles\.recentVisible\(settings\.load\(\)\.recent, settings\.load\(\)\.bookmarks, \{ mas: true \}\)/);
    assert.match(main, /masFiles\.withAccess\(settings\.load\(\)\.bookmarks, file, \(\) => fs\.existsSync\(file\),/);
    assert.match(main, /settings\.update\(MAS \? \{ recent: \[\], bookmarks: \{\} \} : \{ recent: \[\] \}\);/);
    // pages never see or set the bookmarks
    assert.match(main, /ipcMain\.handle\('settings:get', \(\) => settings\.forPage\(\)\);/);
    assert.match(main, /ipcMain\.handle\('settings:set', \(_e, patch\) => settings\.forPage\(applySettings\(settings\.forPagePatch\(patch\)\)\)\);/);
    assert.match(main, /webContents\.send\('settings:changed', settings\.forPage\(s\)\)/);
    // untitled documents: the Save dialogs (Save, Export as PDF) never start in the container's hidden Documents folder
    assert.match(main, /return MAS \? name : path\.join\(app\.getPath\('documents'\), name\);/);
    assert.strictEqual((main.match(/defaultPath: defaultSavePath\(doc, base \+ '\.(docx|pdf)'\)/g) || []).length, 2);
    assert.ok(!/defaultPath: path\.join\(dir,/.test(main));
    // textutil: the picked file copied into the temporary folder first; /usr/bin/id falls back to the account name
    assert.match(main, /if \(MAS\) \{\n\s*src = path\.join\(dir, 'source' \+ path\.extname\(file\)\);\n\s*fs\.copyFileSync\(file, src\);/);
    assert.match(main, /\} catch \(e\) \{ userNameCache = short; \}/);
    assert.match(main, /if \(SMOKE && MAS\) \{[\s\S]{0,120}require\('\.\/smoke-mas'\)\.runMasSmoke\(/);
  });

  await test('Mac App Store copy: save-all saves in place only; untitled and converted documents need the Save dialog', () => {
    const { saveTarget } = require('../src/main/save-target');
    const o = { documentsDir: P('/Users/x/Documents'), exists: () => false, mas: true };
    assert.strictEqual(saveTarget({ filePath: P('/a/b.docx'), canSaveInPlace: true }, o), P('/a/b.docx'));
    for (const d of [{ filePath: null }, { filePath: P('/a/b.rtf'), canSaveInPlace: false }, { filePath: P('/a/b.doc'), canSaveInPlace: false }]) {
      assert.strictEqual(saveTarget(d, o), null, JSON.stringify(d));
    }
    // other copies unchanged
    assert.strictEqual(saveTarget({ filePath: P('/a/b.rtf'), canSaveInPlace: false }, { ...o, mas: false }), P('/a/b.docx'));
    assert.ok(saveTarget({ filePath: null }, { ...o, mas: false }).startsWith(P('/Users/x/Documents/Untitled ')));
  });

  await test('Mac App Store copy: writeDocx inPlace writes the same file without a temporary file next to it (works in a folder it may not write)', () => {
    const { writeDocx } = require('../src/main/save-target');
    const dir = fs.mkdtempSync(path.join(tmp, 'inplace-'));
    const file = path.join(dir, 'doc.docx');
    writeDocx(file, Buffer.from('first'));
    assert.deepStrictEqual(fs.readdirSync(dir), ['doc.docx']);
    const ino = fs.statSync(file).ino;
    // like the sandbox: the file may be written, its folder may not (a folder's mode bits mean nothing on Windows)
    if (WIN) skippedOnWindows('a read-only folder by mode 0555 (POSIX permission bits); the in-place writes are checked');
    else fs.chmodSync(dir, 0o555);
    try {
      if (!WIN) {
        assert.throws(() => writeDocx(file, Buffer.from('second')), e => ['EACCES', 'EPERM'].includes(e.code), 'the temporary-file save needs the folder');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), 'first', 'a failed save leaves the file as it was');
      }
      writeDocx(file, Buffer.from('second, longer'), { inPlace: true });
      assert.strictEqual(fs.readFileSync(file, 'utf8'), 'second, longer');
      assert.strictEqual(fs.statSync(file).ino, ino, 'same file (its bookmark stays valid)');
      writeDocx(file, Buffer.from('3rd'), { inPlace: true });
      assert.strictEqual(fs.readFileSync(file, 'utf8'), '3rd', 'a shorter file is truncated');
      assert.deepStrictEqual(fs.readdirSync(dir), ['doc.docx']);
    } finally { if (!WIN) fs.chmodSync(dir, 0o755); }
  });

  await test('Mac App Store copy: settings keep bookmarks (validated, pruned to Open Recent; only in a MAS copy), pages never see or set them', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'mas-settings-'));
    const Module = require('module');
    const load = Module._load;
    const fakeApp = { getPath: () => dir, getPreferredSystemLanguages: () => ['en-US'], getLocale: () => 'en-US' };
    Module._load = function (r, ...a) { return r === 'electron' ? { app: fakeApp } : load.call(this, r, ...a); };
    const id = require.resolve('../src/main/settings');
    delete require.cache[id];
    let settings;
    try { settings = require('../src/main/settings'); } finally { Module._load = load; }
    try {
      const bm = Buffer.from('bookmark-bytes-for-a').toString('base64');
      const stored = JSON.stringify({ language: 'en', recent: ['/x/a.docx'], bookmarks: { '/x/a.docx': bm, '/x/gone.docx': bm } });
      fs.writeFileSync(path.join(dir, 'settings.json'), stored);
      settings.setMas(false);
      assert.ok(!('bookmarks' in settings.load()), 'other copies have no bookmarks setting');
      assert.ok(!('bookmarks' in settings.update({ bookmarks: { '/x/a.docx': bm } })));
      fs.writeFileSync(path.join(dir, 'settings.json'), stored);
      settings.setMas(true);
      assert.deepStrictEqual(settings.load().bookmarks, { '/x/a.docx': bm }, 'only entries on the recent list');
      assert.ok(!('bookmarks' in settings.forPage()) && 'recent' in settings.forPage());
      assert.deepStrictEqual(settings.forPagePatch({ spelling: false, bookmarks: {} }), { spelling: false });
      assert.deepStrictEqual(settings.forPagePatch(null), {});
      assert.deepStrictEqual(settings.update({ bookmarks: { '/x/a.docx': 'not a bookmark!' } }).bookmarks, {}, 'a damaged value falls back to none');
      assert.deepStrictEqual(settings.update({ bookmarks: { '/x/a.docx': bm } }).bookmarks, { '/x/a.docx': bm });
      assert.deepStrictEqual(settings.update({ recent: [] }).bookmarks, {}, 'removed from Open Recent: the bookmark goes too');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).bookmarks, {});
    } finally {
      settings.setMas(false);
      delete require.cache[id];
    }
  });

  await test('Mac App Store build: entitlements (sandbox, user-selected, bookmarks, network client, print; helpers inherit), npm scripts, build.js --mas', () => {
    const plist = require('plist');
    const ent = plist.parse(readSrc('build', 'entitlements.mas.plist'));
    assert.deepStrictEqual(Object.keys(ent).sort(), ['com.apple.security.app-sandbox', 'com.apple.security.files.bookmarks.app-scope',
      'com.apple.security.files.user-selected.read-write', 'com.apple.security.network.client', 'com.apple.security.print']);
    assert.ok(Object.values(ent).every(v => v === true));
    assert.deepStrictEqual(plist.parse(readSrc('build', 'entitlements.mas.inherit.plist')), { 'com.apple.security.app-sandbox': true, 'com.apple.security.inherit': true });
    // the build adds the application group and (with a profile) the identifiers, for this app's bundle id (kept from Tekst)
    const sm = require('../../dokumenti-ui/scripts/store-mac');
    const pkg = require('../package.json');
    assert.strictEqual(pkg.bundleId, 'app.omnitask.Tekst');
    const full = sm.appEntitlements(ent, { teamId: '22FX9VSZ3M', bundleId: pkg.bundleId, restricted: true });
    assert.deepStrictEqual(full['com.apple.security.application-groups'], ['22FX9VSZ3M.app.omnitask.Tekst']);
    assert.strictEqual(full['com.apple.application-identifier'], '22FX9VSZ3M.app.omnitask.Tekst');
    assert.strictEqual(full['com.apple.developer.team-identifier'], '22FX9VSZ3M');
    assert.strictEqual(sm.pkgName('Slova', pkg.version, 'universal'), `Slova-${pkg.version}-mas.pkg`);
    assert.strictEqual(pkg.scripts['store:mac'], 'node scripts/build.js --mas');
    assert.strictEqual(pkg.scripts['store:mac:sandbox-test'], 'node scripts/build.js --mas --sandbox-test');
    const build = readSrc('scripts', 'build.js');
    assert.match(build, /storeMac\(\)\.run\(\{ appName: NAME, fileBase: NAME, root, pkg, packageApp \}\)/);
    assert.match(build, /async function packageApp\(\{ arch = 'arm64', publicRelease = false, platform = 'darwin', extendInfo = \{\} \} = \{\}\)/);
    assert.match(build, /\/\^\\\/build\\\/entitlements\\\.\[\\w\.\]\+\\\.plist\$\//, 'no entitlements file inside the app');
    assert.ok(build.indexOf("if (process.argv.includes('--mas'))") < build.indexOf("execFileSync('codesign'"), '--mas returns before the ad-hoc signature');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
