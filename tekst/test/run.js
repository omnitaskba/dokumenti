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
    for (const [k, v] of [['help.reportProblem', ['Report a problem', 'Prijavi problem']], ['help.requestFeature', ['Request a feature', 'Zatraži funkciju']], ['menu.app.about', ['About Tekst', 'O aplikaciji Tekst']]]) {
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
  const winDir = path.join(root, 'dist', 'Tekst-win32-x64');
  const winZip = path.join(root, 'dist', `Tekst-${require('../package.json').version}-win-x64.zip`);
  const winSetup = path.join(root, 'dist', `Tekst-${require('../package.json').version}-win-x64-setup.exe`);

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
    assert.strictEqual(win(k('b', cmd)), null, 'the Windows key is not a modifier for Tekst');
    assert.strictEqual(win(k('b', { ...ctrl, metaKey: true })), null);
    assert.strictEqual(win(k('b')), null);
  });

  await test('argv files: Windows paths (Explorer "Open with", second instance), refused .doc/.rtf/.odt, macOS paths', () => {
    const exists = list => f => list.includes(f);
    const winFiles = ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx', 'D:\\data\\a.docx', 'C:\\Users\\Ana\\out.json', 'C:\\Users\\Ana\\Old.doc', 'C:\\Users\\Ana\\L.RTF', 'C:\\Users\\Ana\\x.odt', 'C:\\Users\\Ana\\t.txt'];
    const opt = cwd => ({ cwd, isFile: exists(winFiles), platform: 'win32' });
    assert.deepStrictEqual(platformLib.argvFiles(['C:\\Users\\Ana\\AppData\\Local\\Programs\\Tekst\\Tekst.exe', 'C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx'], opt('C:\\Windows\\System32')),
      ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx']);
    // relative to the second instance's cwd, forward slashes, switches and the --result / --smoke-out values skipped
    assert.deepStrictEqual(platformLib.argvFiles(['Tekst.exe', '--allow-file-access-from-files', '../data/a.docx', '--save-all-and-quit', '--result', 'out.json', '.', 'missing.docx'], opt('D:\\work')), ['D:\\data\\a.docx']);
    assert.deepStrictEqual(platformLib.argvFiles(['Tekst.exe', 'Izvještaj 2026.docx', '--result=C:\\Users\\Ana\\out.json'], opt('C:\\Users\\Ana\\Documents')), ['C:\\Users\\Ana\\Documents\\Izvještaj 2026.docx']);
    // .doc/.rtf/.odt reach the app on Windows (so it can say why it does not open them); other types do not
    assert.deepStrictEqual(platformLib.argvFiles(['Tekst.exe', 'Old.doc', 'L.RTF', 'x.odt', 't.txt'], opt('C:\\Users\\Ana')), ['C:\\Users\\Ana\\Old.doc', 'C:\\Users\\Ana\\L.RTF', 'C:\\Users\\Ana\\x.odt']);
    // macOS: dev run `electron . file.docx`; --smoke-out value skipped
    assert.deepStrictEqual(platformLib.argvFiles(['/x/Electron', '.', 'b.docx', '--smoke-test', 'c.rtf', '--smoke-out', 'o.docx'], { cwd: '/Users/ana', isFile: exists(['/Users/ana/b.docx', '/Users/ana/c.rtf', '/Users/ana/o.docx']), platform: 'darwin' }), ['/Users/ana/b.docx', '/Users/ana/c.rtf']);
    assert.deepStrictEqual(platformLib.argvFiles(['/x/Tekst', '--result', '/tmp/r.docx'], { cwd: '/', isFile: () => true, platform: 'darwin' }), []);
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
    assert.strictEqual(i18n.t('dialog.docxOnly.message'), 'Tekst za Windows otvara samo .docx datoteke');
    assert.match(i18n.t('dialog.docxOnly.detail', { ext: 'doc' }), /Ovo je \.doc datoteka/);
    i18n.setLanguage('en');
    assert.strictEqual(i18n.t('dialog.docxOnly.message'), 'Tekst for Windows opens .docx files only');
    // main.js: refused formats are reported with that message before any conversion (textutil is macOS only)
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /if \(FORMATS\.refused\.includes\(format\)\) throw/);
    assert.match(main, /t\('dialog\.docxOnly\.message'\)/);
    assert.ok(main.indexOf('FORMATS.refused.includes(format)') < main.indexOf("throw Object.assign(new Error(t('dialog.unsupported'"));
  });

  await test('window title: macOS "Name — Edited"; Windows "Name - Tekst" / "*Name - Tekst" (file name from any open path)', () => {
    const title = (name, dirty, platform) => platformLib.windowTitle({ name, dirty, editedLabel: i18n.t('doc.edited'), appName: 'Tekst', platform });
    assert.strictEqual(title('Izvještaj.docx', false, 'darwin'), 'Izvještaj.docx');
    assert.strictEqual(title('Izvještaj.docx', true, 'darwin'), 'Izvještaj.docx — Edited');
    assert.strictEqual(title('Izvještaj.docx', false, 'win32'), 'Izvještaj.docx - Tekst');
    assert.strictEqual(title('Izvještaj.docx', true, 'win32'), '*Izvještaj.docx - Tekst');
    assert.strictEqual(title('Untitled 2', true, 'win32'), '*Untitled 2 - Tekst');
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
    assert.match(main, /if \(process\.platform === 'win32'\) app\.setAppUserModelId\(require\('\.\.\/\.\.\/package\.json'\)\.bundleId\);/);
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
    assert.deepStrictEqual(mac.map(m => m.id || m.role || m.label), ['Tekst', 'file', 'edit', 'insert', 'format', 'view', 'windowMenu', 'help']);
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
    assert.strictEqual(win[5].submenu[0].label, 'About Tekst');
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
    assert.strictEqual(bs[5].submenu[0].label, 'O aplikaciji Tekst');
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

  await test('Windows installer config: per user, folder "Tekst", InstallLocation, "Open with" for .docx only (never the default handler)', () => {
    const { config, WIN_FILE_TYPES } = require('../scripts/installer-win');
    const pkg = require('../package.json');
    assert.strictEqual(pkg.devDependencies['electron-builder'], '26.18.1', 'pinned');
    const c = config({ root, pkg, outDir: path.join(tmp, 'inst') });
    assert.strictEqual(c.appId, pkg.bundleId);
    assert.strictEqual(c.productName, 'Tekst');
    assert.strictEqual(c.nsis.oneClick, true);
    assert.strictEqual(c.nsis.perMachine, false);
    assert.strictEqual(c.nsis.allowElevation, false);
    assert.strictEqual(c.nsis.createStartMenuShortcut, true);
    assert.strictEqual(c.nsis.deleteAppDataOnUninstall, false);
    assert.strictEqual(c.nsis.packElevateHelper, false);
    assert.strictEqual(c.win.signAndEditExecutable, false);
    assert.strictEqual(c.nsis.artifactName, 'Tekst-${version}-win-x64-setup.${ext}'.replace('${version}', pkg.version));
    assert.ok(!c.fileAssociations, 'electron-builder fileAssociations would make Tekst the default handler');
    assert.deepStrictEqual(WIN_FILE_TYPES.map(f => f.ext), ['docx']);
    const nsh = fs.readFileSync(c.nsis.include, 'utf8');
    const code = nsh.split('\n').filter(l => !l.trim().startsWith(';')).join('\n');
    assert.match(code, /!insertmacro TekstType "docx" /);
    assert.match(code, /!insertmacro TekstUntype "docx"/);
    for (const ext of ['doc', 'rtf', 'odt']) assert.ok(!new RegExp(`"${ext}"|\\.${ext}\\b`).test(code), ext + ' registered');
    assert.match(code, /\.\$\{EXT\}\\OpenWithProgids" "Tekst\.\$\{EXT\}" ""/);
    assert.ok(!/WriteRegStr SHCTX "Software\\Classes\\\.\$\{EXT\}" ""/.test(code), 'never writes the .ext default value');
    assert.ok(!/DeleteRegKey[^\n]*Classes\\\.\$\{EXT\}/.test(code), 'never deletes a .ext key');
    assert.match(code, /WriteRegStr SHCTX "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
    assert.match(code, /!macro customInit[\s\S]*\$\{If\} \$R2 == "\$\{APP_FILENAME\}"[\s\S]*StrCpy \$INSTDIR "\$R1\\\$\{PRODUCT_FILENAME\}"/);
  });

  await test('update module on Windows: Help > Check for Updates…, installer path wired with Tekst\'s save-all', () => {
    const upd = fs.readFileSync(path.join(root, 'src', 'main', 'generated', 'update-main.js'), 'utf8');
    assert.match(upd, /res\.auto\.kind === 'installer'\) return platform === 'win32'/);
    assert.match(upd, /winInstaller\.launch\(file\)/);
    assert.match(upd, /core\.saveForRestart\(\{ saveAll: \(\) => opts\.saveAll\(\), isDirty: /, 'the installer path saves (and re-checks) like macOS');
    const wi = require('../src/main/generated/win-installer.js');
    assert.throws(() => wi.launch('C:\\x\\Tekst-9.9.9-win-x64-setup.exe', { platform: 'darwin', spawn: () => { throw new Error('must not run'); } }), /only runs on Windows/);
    let spawned = null;
    wi.launch('/abs/Tekst-9.9.9-win-x64-setup.exe', { platform: 'win32', spawn: (f, a, o) => { spawned = { f, a, o }; return { unref() {} }; } });
    assert.deepStrictEqual([spawned.f, spawned.a, spawned.o.detached, spawned.o.shell], ['/abs/Tekst-9.9.9-win-x64-setup.exe', [], true, false]);
    // the setup.exe name the update server serves for win32 matches what installer-win.js builds
    const { config } = require('../scripts/installer-win');
    assert.match(config({ root, pkg: { ...require('../package.json'), version: '9.9.9' }, outDir: tmp }).nsis.artifactName, /^Tekst-9\.9\.9-win-x64-setup\.\$\{ext\}$/);
  });

  await test('update: Windows check against the local stub (no real server): installer kind, Tekst-<v>-win-x64-setup.exe', async () => {
    const gen = p => require(path.join(root, 'src', 'main', 'generated', p));
    const core = gen('update-core.js'), server = gen('support-server.js'), stubs = gen('update-stub-server.js');
    const version = require('../package.json').version;
    const stub = await stubs.start({ latest: '99.0.0' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tekst', version, platform: 'win32', arch: 'x64' }, env), undefined, { timeoutMs: 5000 }), { app: 'tekst', current: version, platform: 'win32' }, env);
      assert.strictEqual(r.update, true);
      assert.strictEqual(r.auto.kind, 'installer');
      assert.match(r.download, /Tekst-99\.0\.0-win-x64-setup\.exe$/);
    } finally { await stub.close(); }
  });

  await test('built Windows app (when present): PE x64 exe with icon + version info, app.asar with bundle + generated files, legal files, zip, setup', async () => {
    if (!fs.existsSync(path.join(winDir, 'Tekst.exe'))) { console.log('     (no dist/Tekst-win32-x64: run npm run build:win)'); return; }
    const exePath = path.join(winDir, 'Tekst.exe');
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
    assert.match(noticesText, /"resources" folder next to Tekst\.exe/);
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
    assert.strictEqual(strings.ProductName, 'Tekst');
    assert.strictEqual(strings.CompanyName, 'OMNITASK d.o.o. Sarajevo');
    assert.strictEqual(strings.ProductVersion, pkg.version);
    assert.strictEqual(strings.FileVersion, pkg.version + '.0');
    assert.strictEqual(strings.LegalCopyright, pkg.copyright);
    assert.strictEqual(strings.OriginalFilename, 'Tekst.exe');
    const groups = R.Resource.IconGroupEntry.fromEntries(rsrc.entries);
    assert.strictEqual(groups.length, 1);
    assert.deepStrictEqual(groups[0].icons.map(i => i.width || 256), [16, 24, 32, 48, 64, 128, 256]);
    if (fs.existsSync(winZip)) {
      const JSZip = require('jszip');
      const zip = await JSZip.loadAsync(fs.readFileSync(winZip), { checkCRC32: true });
      const names = Object.values(zip.files).filter(f => !f.dir).map(f => f.name);
      const count = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : 1), 0);
      assert.strictEqual(names.length, count(winDir));
      for (const f of ['Tekst/Tekst.exe', 'Tekst/resources/app.asar', 'Tekst/resources/THIRD-PARTY-NOTICES.txt', 'Tekst/resources/build-number.txt']) assert.ok(names.includes(f), f);
      const zExe = await zip.file('Tekst/Tekst.exe').async('nodebuffer');
      assert.ok(zExe.equals(fs.readFileSync(exePath)), 'Tekst.exe in the zip is byte-identical (CRC checked)');
      const zAsar = await zip.file('Tekst/resources/app.asar').async('nodebuffer');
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

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
