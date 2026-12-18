'use strict';
// Hidden `--smoke-test <sample.fountain> [--smoke-out <saved.fountain>]` mode of the packaged app.
// Everything goes into the app's own window (webContents.sendInputEvent / executeJavaScript), never to the
// OS: the window is transparent, ignores the mouse and is never focused (main.js). Steps:
//  1. open the sample, wait for the paper pages; check the Dokumenti look, the font and the page shapes;
//     then the editing group (smoke-editing.js: caret, selection, deletion, Enter, paste, composition; undone);
//  2. type a short scene with real key events, checking the Tab/Enter flow and the autocomplete popup;
//  3. dual dialogue (⌘D) side by side; navigator scene move + undo; find; statistics; rename character;
//  4. Save As to <out>.fountain, Export as PDF to <out>.pdf, Save As <out>.fdx, then open that .fdx again;
//  5. Bosnian UI and back; refused files; a file dropped on the window (DevTools protocol drag events) opens; About; AI "Suggest summary" against a local mock service; the close prompt (dialog stubbed).
// Prints one `SMOKE OK: …` / `SMOKE FAIL: …` line (plus `SMOKE DATA {json}` for test/smoke.js) and exits.
const { app, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wait = ms => new Promise(r => setTimeout(r, ms));

// Input fence: key events sent with sendInputEvent are queued and handled in order, but executeJavaScript
// runs on its own channel and can overtake them. fence() sends an F24 key (the page counts it, app.js) and
// waits until the page has seen it: every input event sent before it has then been handled. Bounded wait,
// clear error.
async function fence(wc, what = '') {
  const before = await wc.executeJavaScript('window.__skriptaFence || 0');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'F24' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'F24' });
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if ((await wc.executeJavaScript('window.__skriptaFence || 0')) > before) return;
    await wait(5);
  }
  throw new Error('input fence timed out' + (what ? ' after ' + what : '') + ' (the window did not handle its key events)');
}

// Text into the page's focused element as key events, never through the OS and without making the window
// key: webContents.focus() would make the (transparent) test window the key window, take the user's focus and
// route the user's own typing into it. Characters without a key code (č, newline) go as plain char events,
// in order with the rest (insertText uses the IME path, which in a window that is not key can land at a stale
// caret position). Fenced at the end.
async function typeText(wc, text) {
  for (const ch of text) {
    if (/^[A-Za-z0-9 .,!?\-:()]$/.test(ch)) {
      const mods = /[A-Z:(]/.test(ch) ? ['shift'] : [];
      wc.sendInputEvent({ type: 'keyDown', keyCode: ch, modifiers: mods });
      wc.sendInputEvent({ type: 'char', keyCode: ch, modifiers: mods });
      wc.sendInputEvent({ type: 'keyUp', keyCode: ch, modifiers: mods });
    } else {
      wc.sendInputEvent({ type: 'char', keyCode: ch === '\n' ? '\r' : ch });
    }
  }
  await fence(wc, JSON.stringify(text));
}

// Polls `code` in the page until it is truthy (bounded); throws `error` with the last value otherwise.
async function waitFor(wc, code, error, ms = 5000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await wc.executeJavaScript(code); if (v) return v; await wait(20); }
  throw new Error(error + ' (last: ' + JSON.stringify(v) + ')');
}

// Two painted frames, bounded: a page that is hidden (e.g. its window occluded) gets no animation frames, so this
// gives up after 2 s instead of waiting for ever (the smoke's document windows run with backgroundThrottling off).
const twoFrames = wc => wc.executeJavaScript('new Promise(r => { const t = setTimeout(() => r(false), 2000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(true); })); })');

// The page has applied the settings (settings:changed is asynchronous) and painted twice since.
async function settingsApplied(wc, patch) {
  await waitFor(wc, `(() => { const s = window.__skripta.settings(); return ${JSON.stringify(patch)} && Object.entries(${JSON.stringify(patch)}).every(([k, v]) => s[k] === v); })()`, 'settings not applied: ' + JSON.stringify(patch));
  await twoFrames(wc);
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

const CHROME_FACTS = `(() => {
  const root = document.documentElement;
  const resolve = v => { const d = document.createElement('div'); d.style.color = v; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
  const quick = !!document.querySelector('#quick, .dk-quick, [data-dk-quick], #tabrow [data-cmd]');
  const script = document.querySelector('#sheet .script');
  return { app: root.dataset.app, rootClass: root.className, accent: resolve('var(--accent)'), skripta: resolve('var(--skripta)'), quick,
    font: getComputedStyle(script).fontFamily, fontSize: getComputedStyle(script).fontSize, fontLoaded: document.fonts.check('12pt "Courier Prime"'),
    lineHeight: getComputedStyle(script).lineHeight, sheetWidth: script.getBoundingClientRect().width,
    navigator: !document.getElementById('navigator').hidden, scenesListed: document.querySelectorAll('#nav-scenes li.scene').length };
})()`;

// Page tops in the view: the first page's top and each gap's next-page top, plus the sheet height in CSS px.
const PAGE_SHAPES = `(() => {
  const root = document.querySelector('#sheet .script');
  const top = root.getBoundingClientRect().top;
  const gaps = [...root.querySelectorAll('.pg-gap')];
  const desk = gaps.map(g => g.querySelector('.pg-desk').getBoundingClientRect());
  const end = root.querySelector('.pg-end').getBoundingClientRect().bottom;
  const tops = [top, ...desk.map(d => d.bottom)];
  const bottoms = [...desk.map(d => d.top), end];
  const extras = [...root.querySelectorAll('.el-section, .el-synopsis, .el-note, .el-page_break')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect().top);
  return { heights: tops.map((t, i) => Math.round(bottoms[i] - t)), withNotes: tops.map((t, i) => extras.some(y => y >= t && y < bottoms[i])), gaps: gaps.length, more: root.querySelectorAll('.pg-more').length, contd: root.querySelectorAll('.pg-contd').length,
    numbers: gaps.map(g => g.querySelector('.pg-num').textContent) };
})()`;

async function runSmoke({ files, openPath, docs, createWindow, applySettings, about, support, updater }) {
  const errors = [];
  const notes = {};
  // a test window must never become the key window (it would take the user's focus and keystrokes)
  let focusGained = 0;
  app.on('browser-window-focus', () => { focusGained++; });
  const t0 = Date.now();
  let finished = false;
  const finish = (ok, msg) => {
    if (finished) return;
    finished = true;
    console.log('SMOKE DATA ' + JSON.stringify(notes));
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + msg);
    app.exit(ok ? 0 : 1);
  };
  const limit = Number(process.env.SKRIPTA_SMOKE_TIMEOUT_MS) || 240000;
  setTimeout(() => finish(false, `timeout after ${limit / 1000}s; errors: ` + JSON.stringify(errors)), limit);
  try {
    const input = files[0];
    if (!input) return finish(false, 'no input file given');
    const out = path.resolve(argValue('--smoke-out') || path.join(os.tmpdir(), `skripta-smoke-${process.pid}.fountain`));
    const base = out.replace(/\.fountain$/i, '');
    if (path.resolve(input) === out) return finish(false, 'output path must differ from input');
    const shots = process.env.SKRIPTA_SMOKE_SHOTS;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    applySettings({ language: 'en', paper: 'letter', sceneNumbers: false, navigator: true });
    const doc = await openPath(input);
    if (!doc) return finish(false, 'could not open ' + input);
    doc.blocked = [];
    const wc = doc.win.webContents;
    wc.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) errors.push(e.message); });
    wc.on('render-process-gone', (_e, d) => finish(false, 'renderer gone: ' + d.reason));
    wc.on('preload-error', (_e, _p, err) => errors.push('preload: ' + err.message));
    const js = code => wc.executeJavaScript(code);
    const fail = msg => finish(false, msg + '; errors: ' + JSON.stringify(errors));
    const shot = async (name) => { if (!shots) return; await wait(250); const img = await wc.capturePage(); fs.writeFileSync(path.join(shots, name + '.png'), img.toPNG()); };
    const until = async (code, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await js(code); if (v) return v; await wait(80); } return v; };
    doc.win.setContentSize(1300, 900);
    const ready = await doc.ready;
    notes.readyMs = Date.now() - t0;
    if (!ready || !ready.focused) return fail('editor not focused when ready: ' + JSON.stringify(ready));

    // SKRIPTA_SMOKE_ONLY=editing: only the editing group (caret, selection, deletion, Enter/Tab, paste, composition)
    if (process.env.SKRIPTA_SMOKE_ONLY === 'editing') {
      if (!(await until('window.__skripta.pagination() && document.querySelectorAll(".pg-gap").length > 0'))) return fail('no pagination');
      const r = await require('./smoke-editing').editingChecks({ wc, js, fence });
      notes.editing = r.notes;
      return finish(r.ok && errors.length === 0, `editing: ${Object.keys(r.notes).length} checks, ${r.failures.length} failed ${JSON.stringify(r.failures)}; renderer errors ${errors.length} ${JSON.stringify(errors)}`);
    }

    // 1. pages, look, font
    if (!(await until('window.__skripta.pagination() && document.querySelectorAll(".pg-gap").length > 0'))) return fail('no pagination');

    // SKRIPTA_SHOWCASE=<dir>: screenshots (script with summaries, treatment) and both PDFs of the given file, then exit
    if (process.env.SKRIPTA_SHOWCASE) {
      const dir = process.env.SKRIPTA_SHOWCASE;
      fs.mkdirSync(dir, { recursive: true });
      const snap = async (name) => { await twoFrames(wc); await wait(300); fs.writeFileSync(path.join(dir, name), (await wc.capturePage()).toPNG()); };
      applySettings({ showTitlePage: false });
      await settingsApplied(wc, { showTitlePage: false });
      await js('document.getElementById("editor").scrollTop = 0');
      await snap('script-view.png');
      await js("window.__skripta.setMode('treatment')");
      await snap('treatment-view.png');
      await js("window.__skripta.setMode('script')");
      for (const [what, file] of [['exportPdf', 'script.pdf'], ['exportTreatmentPdf', 'treatment.pdf']]) {
        doc.smokePdfTarget = doc.smokeTreatmentTarget = path.join(dir, file);
        doc.lastPrint = null;
        wc.send('menu', what);
        for (let i = 0; i < 300 && !doc.lastPrint; i++) await wait(100);
        if (!doc.lastPrint || !doc.lastPrint.ok) return fail(what + ' failed');
      }
      return finish(errors.length === 0, 'showcase written to ' + dir + (errors.length ? ' ' + JSON.stringify(errors) : ''));
    }

    // 1a. the title page sheet above page 1. Review: the "Title page" button opens the dialog (sheet shown or
    // not); the separate "Show title page" checkbox toggles the sheet, in sync with View ▸ Show Title Page and
    // saved in settings.json; the page count does not change.
    const sheetItem = () => Menu.getApplicationMenu().getMenuItemById('showTitlePage').checked;
    const savedSetting = () => JSON.parse(fs.readFileSync(require('./settings').file(), 'utf8')).showTitlePage;
    const dialogOpens = async () => {
      await js("document.getElementById('btn-review-titlepage').click()");
      const open = await js("!document.getElementById('titlepage').hidden && document.activeElement.id === 'tp-f-title'");
      await js('window.__skripta.closeModals(); window.__skripta.view.focus(); true');
      return open;
    };
    await js("window.__skripta.selectGroup('review')");
    const sheet0 = await js('window.__skripta.titleSheet()');
    const status0 = await js("document.getElementById('status-page').textContent");
    const shownState = { sheet: sheet0.shown, box: await js("document.getElementById('chk-titlesheet').checked"), menu: sheetItem(), dialog: await dialogOpens(), stillShown: (await js('window.__skripta.titleSheet()')).shown };
    await shot('0-review-title-page');
    await js("document.getElementById('chk-titlesheet').click()");
    await settingsApplied(wc, { showTitlePage: false });
    const sheetOff = await js('window.__skripta.titleSheet()');
    const hiddenState = { sheet: sheetOff.shown, box: await js("document.getElementById('chk-titlesheet').checked"), menu: sheetItem(), saved: savedSetting(),
      status: await js("document.getElementById('status-page').textContent"), dialog: await dialogOpens(), stillHidden: !(await js('window.__skripta.titleSheet()')).shown };
    await js("document.getElementById('chk-titlesheet').click()");
    await settingsApplied(wc, { showTitlePage: true });
    const backOn = { sheet: (await js('window.__skripta.titleSheet()')).shown, menu: sheetItem(), saved: savedSetting() };
    await js("window.__skripta.editTitlePage({ title: 'Zadnji tramvaj (radna verzija)' })");
    const sheetEdited = await js('window.__skripta.titleSheet()');
    await js("window.__skripta.editTitlePage({ title: 'Zadnji tramvaj' })");
    await js("window.__skripta.selectGroup('home')");
    await js('window.__skripta.view.focus()');
    notes.titleSheet = { sheet0, shownState, hiddenState, backOn, sheetEdited: sheetEdited.text.split('\n')[0] };
    if (!sheet0.shown || !/Zadnji tramvaj/.test(sheet0.text) || !/Version 2/.test(sheet0.text) || sheet0.placeholder || sheet0.width !== 816 ||
      JSON.stringify(shownState) !== JSON.stringify({ sheet: true, box: true, menu: true, dialog: true, stillShown: true }) ||
      JSON.stringify(hiddenState) !== JSON.stringify({ sheet: false, box: false, menu: false, saved: false, status: status0, dialog: true, stillHidden: true }) ||
      JSON.stringify(backOn) !== JSON.stringify({ sheet: true, menu: true, saved: true }) ||
      !/Zadnji tramvaj \(radna verzija\)/.test(sheetEdited.text)) return fail('title page button / checkbox: ' + JSON.stringify(notes.titleSheet));
    await wait(400);
    const pag = await js('window.__skripta.pagination()');
    notes.pageCount = pag.pageCount;
    const expectPages = Number(process.env.SKRIPTA_SMOKE_EXPECT_PAGES || 0);
    if (expectPages && pag.pageCount !== expectPages) return fail(`page count ${pag.pageCount}, paginate() in Node says ${expectPages}`);
    const chrome = await js(CHROME_FACTS);
    notes.chrome = chrome;
    if (chrome.app !== 'skripta' || chrome.accent !== chrome.skripta || chrome.accent !== 'rgb(164, 70, 26)' || chrome.quick) return fail('Dokumenti look: ' + JSON.stringify(chrome));
    if (!/Courier Prime/.test(chrome.font) || !chrome.fontLoaded || chrome.fontSize !== '16px' || chrome.lineHeight !== '16px' || Math.round(chrome.sheetWidth) !== 816) return fail('script font/geometry: ' + JSON.stringify(chrome));
    if (!chrome.navigator || chrome.scenesListed < 8) return fail('navigator: ' + JSON.stringify(chrome));
    // scene summaries are never shown in the script (they are in the document) and take no room on the page
    const hiddenSummaries = await js("({ nodes: document.querySelectorAll('#sheet .el-synopsis.summary').length, visible: [...document.querySelectorAll('#sheet .el-synopsis.summary')].filter(e => e.offsetParent || e.getBoundingClientRect().height).length })");
    notes.hiddenSummaries = hiddenSummaries;
    if (hiddenSummaries.nodes < 8 || hiddenSummaries.visible !== 0) return fail('summaries visible in the script: ' + JSON.stringify(hiddenSummaries));
    const shapes = await js(PAGE_SHAPES);
    // scene numbers: always, once, in the left margin of every heading (non-editable, from the decorations)
    const nums = await js(`(() => { const els = [...document.querySelectorAll('#sheet .el-scene.numbered')]; const e = els[0];
      return { n: els.length, list: els.map(x => x.dataset.num), before: e && getComputedStyle(e, '::before').content, after: e && getComputedStyle(e, '::after').content,
        font: e && getComputedStyle(e, '::before').fontFamily, editable: e && e.closest('[contenteditable=true]') && getComputedStyle(e, '::before').userSelect }; })()`);
    notes.sceneNumbers = nums;
    if (nums.n !== 8 || nums.list.join(',') !== '1,2,7A,4,5,6,7,8' || nums.before !== '"1"' || !/^(none|normal)$/.test(nums.after) || !/Courier Prime/.test(nums.font)) return fail('scene numbers: ' + JSON.stringify(nums));
    notes.pageShapes = shapes;
    // Letter: 1056 px per sheet; a sheet that holds non-printing elements (sections, synopses, notes, the
    // page-break marker) is taller by their height, since they take no room on paper
    const shapeOk = shapes.heights.every((h, i) => (shapes.withNotes[i] ? h >= 1054 : Math.abs(h - 1056) <= 2));
    if (shapes.gaps !== pag.pageCount - 1 || !shapeOk || shapes.withNotes.filter(x => !x).length < 2 || shapes.numbers[0] !== '2.') return fail('page shapes: ' + JSON.stringify(shapes));
    await shot('1-sample');

    // 1b. caret, selection, deletion, Enter, paste and composition (smoke-editing.js); every edit is undone
    const editing = await require('./smoke-editing').editingChecks({ wc, js, fence });
    notes.editing = `${Object.keys(editing.notes).length} checks, ${editing.failures.length} failed`;
    if (!editing.ok) return fail('editing: ' + editing.failures.join(' | '));

    // 2. type a short scene with real key events
    const key = async (keyCode, modifiers = []) => {
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (keyCode.length === 1 && !modifiers.includes('meta')) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await fence(wc, keyCode);
    };
    const type = async (text) => {
      for (const ch of text) {
        if (/[A-Z]/.test(ch)) await key(ch, ['shift']);
        else if (/[a-z0-9 .,!?-]/.test(ch)) await key(ch);
        else if (ch === '(') await key('(', ['shift']);
        else if (ch === ':') await key(':', ['shift']);
        else await typeText(wc, ch);
      }
    };
    const caret = () => js('window.__skripta.caretType()');
    const popup = () => js('window.__skripta.autocomplete()');
    const flowLog = [];
    const expectCaret = async (what, step) => { const c = await caret(); flowLog.push(`${step}:${c}`); if (c !== what) throw new Error(`after ${step} the caret is in ${c}, expected ${what}`); };
    const startCount = (await js('window.__skripta.blockTypes()')).length;
    await js('window.__skripta.caretToEnd()'); // focuses the script inside the page (no wc.focus(): see typeText)
    await waitFor(wc, 'window.__skripta.view.hasFocus()', 'the script does not have focus before typing');
    await js('window.__skriptaTrace = []; true');
    try {
      await key('Enter'); await expectCaret('scene', 'Enter after the closing transition');
      await type('I');
      let items = await popup();
      if (!items.length || !items[0].text.startsWith('INT.') || !items[0].selected) throw new Error('scene prefix popup: ' + JSON.stringify(items));
      await key('Tab');
      await type('TR');
      items = await popup();
      if (!items.some(i => i.text === 'TRAMVAJ BROJ 3')) throw new Error('location popup: ' + JSON.stringify(items));
      notes.locationPopup = items.map(i => i.text);
      await key('Tab');
      await type('N');
      items = await popup();
      if (!items.length || items[0].text !== 'NOĆ') throw new Error('time popup: ' + JSON.stringify(items));
      await key('Enter'); await expectCaret('action', 'Enter on a time suggestion');
      await type('Amra sjedi sama u tramvaju.');
      await key('Enter'); await expectCaret('action', 'Enter after action');
      await key('Tab'); await expectCaret('character', 'Tab on an empty action');
      await type('A');
      items = await popup();
      notes.replyPopup = items.map(i => i.text);
      if (items.length < 2 || items[0].text !== 'AIDA' || !items[0].selected) throw new Error('character popup should offer AIDA (the speaker before last) first: ' + JSON.stringify(items));
      await key('Down');
      items = await popup();
      if (!items[1].selected) throw new Error('arrow down did not move: ' + JSON.stringify(items));
      await key('Enter'); await expectCaret('dialogue', 'Enter on a character suggestion');
      await type('Ima li koga?');
      await key('Enter'); await expectCaret('action', 'Enter after dialogue');
      await key('Tab');
      await type('D');
      await key('Enter'); await expectCaret('dialogue', 'Enter on DINO');
      await type('(');
      await expectCaret('parenthetical', '( in an empty dialogue');
      await type('tiho');
      await key('Enter'); await expectCaret('dialogue', 'Enter in a parenthetical');
      await type('Ima. Laku noć.');
      await key('Enter'); await key('Tab');
      await type('A');
      items = await popup();
      if (!items.length || items[0].text !== 'AMRA') throw new Error('second reply popup should put AMRA first: ' + JSON.stringify(items));
      await key('Escape');
      if ((await popup()).length) throw new Error('Esc did not close the popup');
      await type('MRA');
      if ((await popup()).length) throw new Error('popup shown for a complete name');
      await key('Enter'); await expectCaret('dialogue', 'Enter after a typed name');
      await type('Hvala ti.');
      await key('d', ['meta']); // dual dialogue with the speech before
      await wait(500);
      await key('Enter'); await key('Tab'); await key('Tab'); await expectCaret('transition', 'Tab, Tab on an empty action');
      await type('cut to:');
      await key('Enter'); await expectCaret('scene', 'Enter after a transition');
      await type('ext. most - dan');
      await key('Escape');
      await key('Enter'); await expectCaret('action', 'Enter after a scene heading');
      await type('int. ');
      await expectCaret('scene', 'typing int. in an action');
      await key('Backspace'); await key('Backspace'); await key('Backspace'); await key('Backspace'); await key('Backspace');
      await key('Enter'); await expectCaret('action', 'Enter on an empty scene heading');
    } catch (e) {
      await shot('2-typing-failed');
      return fail('typing: ' + e.message + ' (' + flowLog.join(', ') + ')');
    }
    notes.flow = flowLog;
    // nothing typed may land anywhere else (the element before the new scene is the sample's last one)
    const before = await js(`window.__skripta.blocks()[${startCount - 1}].runs.map(r => r.text).join('')`);
    const trace = await js('window.__skriptaTrace');
    await js('window.__skriptaTrace = null; true');
    if (before !== 'FADE OUT.') return fail('typing also changed the element before it: ' + JSON.stringify(before) + ' TRACE ' + JSON.stringify(trace));
    const tail = (await js('window.__skripta.blocks()')).slice(startCount).map(b => ({ type: b.type, text: b.runs.map(r => r.text).join(''), dual: !!b.dual }));
    notes.typed = tail;
    const want = [['scene', 'INT. TRAMVAJ BROJ 3 - NOĆ'], ['action', 'Amra sjedi sama u tramvaju.'], ['character', 'AMRA'], ['dialogue', 'Ima li koga?'],
      ['character', 'DINO'], ['parenthetical', '(tiho)'], ['dialogue', 'Ima. Laku noć.'], ['character', 'AMRA'], ['dialogue', 'Hvala ti.'],
      ['transition', 'CUT TO:'], ['scene', 'EXT. MOST - DAN'], ['action', '']];
    const got = tail.map(b => [b.type, b.text]);
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('typed scene: ' + JSON.stringify(got));
    if (!tail[7].dual) return fail('⌘D did not make the second AMRA speech dual');
    for (let i = 0; i < 40 && !doc.dirty; i++) await wait(50);
    if (!doc.dirty || !/Edited$/.test(doc.win.getTitle())) return fail('not dirty after typing: ' + doc.win.getTitle());

    // 3a. dual dialogue drawn side by side: right column's top = left column's top
    await wait(600);
    const dual = await js(`(() => { const L = document.querySelectorAll('[data-dgl]'), R = document.querySelectorAll('[data-dgr]');
      if (!L.length || !R.length) return null; const l = L[L.length - 2] || L[0];
      const lc = [...L].find(e => e.classList.contains('el-character')), rc = [...R].find(e => e.classList.contains('el-character'));
      const a = lc.getBoundingClientRect(), b = rc.getBoundingClientRect();
      return { leftTop: Math.round(a.top), rightTop: Math.round(b.top), leftX: Math.round(a.left), rightX: Math.round(b.left), groups: document.querySelectorAll('.dual-pull').length }; })()`);
    notes.dual = dual;
    if (!dual || Math.abs(dual.leftTop - dual.rightTop) > 1 || dual.rightX <= dual.leftX + 100 || dual.groups < 2) return fail('dual dialogue layout: ' + JSON.stringify(dual));
    await js('window.__skripta.goToBlock(window.__skripta.blocks().length - 5)');
    await shot('2-typed-dual');

    // scene numbers follow new scenes live (after the debounced repagination)
    await waitFor(wc, "document.querySelectorAll('#sheet .el-scene.numbered').length === 10 && document.querySelectorAll('#sheet .el-scene.numbered')[9].dataset.num === '10'", 'scene numbers did not follow the new scenes');

    // 3b. navigator: move the first scene after the second (one step), then undo with ⌘Z
    const scenesBefore = await js('window.__skripta.blocks().filter(b => b.type === "scene").map(b => b.runs.map(r => r.text).join(""))');
    await js('window.__skripta.moveScene(0, 2)');
    await wait(200);
    const scenesMoved = await js('window.__skripta.blocks().filter(b => b.type === "scene").map(b => b.runs.map(r => r.text).join(""))');
    if (scenesMoved[0] !== scenesBefore[1] || scenesMoved[1] !== scenesBefore[0]) return fail('scene move: ' + JSON.stringify(scenesMoved.slice(0, 3)));
    await key('z', ['meta']);
    await wait(200);
    const scenesUndone = await js('window.__skripta.blocks().filter(b => b.type === "scene").map(b => b.runs.map(r => r.text).join(""))');
    if (JSON.stringify(scenesUndone) !== JSON.stringify(scenesBefore)) return fail('one ⌘Z did not undo the scene move: ' + JSON.stringify(scenesUndone.slice(0, 3)));
    await wait(500);
    notes.navigator = await js('window.__skripta.scenes().slice(0, 3)');

    // 3c. find (whole word, match case), statistics, rename character (then undo)
    const finds = await js(`(() => { const a = window.__skripta.find('amra'); const b = window.__skripta.find('amra', { caseSensitive: true }); const c = window.__skripta.find('Dino', { caseSensitive: false, wholeWord: true }); window.__skripta.closeFind(); return [a, b, c]; })()`);
    notes.find = finds;
    if (!(finds[0] > 10 && finds[1] === 0 && finds[2] > 10)) return fail('find: ' + JSON.stringify(finds));
    const st = await js('(() => { const s = window.__skripta.openStatistics(); return { pages: s.pages, scenes: s.scenes, words: s.words, minutes: s.minutes, chars: s.characters.map(c => c.name), ie: s.intExt, dn: s.dayNight, rows: document.querySelectorAll("#st-body tbody tr").length }; })()');
    notes.statistics = st;
    await shot('3-statistics');
    await js('window.__skripta.closeModals()');
    if (st.scenes !== 10 || st.rows !== 4 || !st.chars.includes('AIDA') || st.minutes !== st.pages || st.ie.int < 5 || st.dn.night < 4) return fail('statistics: ' + JSON.stringify(st));
    const renamed = await js("window.__skripta.renameCharacter('MUJO', 'Muhamed')");
    const afterRename = await js('window.__skripta.blocks().filter(b => b.type === "character").map(b => b.runs.map(r => r.text).join(""))');
    if (!renamed || afterRename.includes('MUJO') || !afterRename.includes('MUHAMED')) return fail('rename character: ' + renamed);
    await js('window.__skripta.view.focus()');
    await key('z', ['meta']);
    await wait(200);
    if (!(await js('window.__skripta.blocks().some(b => b.type === "character" && b.runs[0].text === "MUJO")'))) return fail('undo of rename');
    notes.renamed = renamed;

    // 4a. Save As (the normal renderer path; the target is preset instead of a dialog)
    fs.rmSync(out, { force: true });
    doc.smokeTarget = out;
    doc.savedTo = null;
    wc.send('menu', 'saveAs');
    for (let i = 0; i < 100 && !doc.savedTo; i++) await wait(100);
    if (!doc.savedTo || !fs.existsSync(out)) return fail('save did not complete');
    for (let i = 0; i < 20 && doc.dirty; i++) await wait(50);
    if (doc.dirty) return fail('still dirty after save');
    notes.savedFountain = out;

    // 4b. Export as PDF
    doc.smokePdfTarget = base + '.pdf';
    doc.lastPrint = null;
    wc.send('menu', 'exportPdf');
    for (let i = 0; i < 300 && !doc.lastPrint; i++) await wait(100);
    if (!doc.lastPrint || !doc.lastPrint.ok) return fail('PDF export: ' + JSON.stringify(doc.lastPrint));
    notes.pdf = doc.lastPrint;
    const pagNow = await js('window.__skripta.pagination()');
    if (doc.lastPrint.scriptPages !== pagNow.pageCount || doc.lastPrint.pages !== pagNow.pageCount + 1 || !doc.lastPrint.fontsOk) return fail('PDF pages: ' + JSON.stringify({ pdf: doc.lastPrint, view: pagNow }));

    // 4c. Save As .fdx, open that .fdx, compare
    const fdxOut = base + '.fdx';
    fs.rmSync(fdxOut, { force: true });
    doc.smokeTarget = fdxOut;
    doc.savedTo = null;
    wc.send('menu', 'saveAs');
    for (let i = 0; i < 100 && !doc.savedTo; i++) await wait(100);
    if (!fs.existsSync(fdxOut) || !/<FinalDraft/.test(fs.readFileSync(fdxOut, 'utf8'))) return fail('FDX export');
    doc.smokeTarget = null;
    const fdxDoc = await openPath(fdxOut);
    await fdxDoc.ready;
    const fjs = code => fdxDoc.win.webContents.executeJavaScript(code);
    // printing elements, as FDX keeps them (sections, synopses and notes are not written; multi-line
    // elements come back as one paragraph per line: src/shared/README.md)
    const summary = `(() => { const bs = window.__skripta.blocks().filter(b => !['section','synopsis','note'].includes(b.type) && b.runs.length);
      const count = {}; for (const b of bs) if (!['action', 'lyrics'].includes(b.type)) count[b.type] = (count[b.type] || 0) + 1;
      return { words: bs.map(b => b.runs.map(r => r.text).join(' ')).join(' ').split(/\\s+/).filter(Boolean).join(' '), count, dual: bs.filter(b => b.dual).length,
        numbers: bs.filter(b => b.sceneNumber).map(b => b.sceneNumber), marks: bs.reduce((n, b) => n + b.runs.filter(r => r.bold || r.italic || r.underline).length, 0) }; })()`;
    const mine = await js(summary);
    const theirs = await fjs(summary);
    const titleBack = await fjs('window.__skripta.titlePage().title');
    notes.fdx = { file: fdxOut, blocks: await fjs('window.__skripta.blocks().length'), title: titleBack, count: theirs.count, dual: theirs.dual };
    if (mine.words !== theirs.words || JSON.stringify(mine.count) !== JSON.stringify(theirs.count) || mine.dual !== theirs.dual ||
      JSON.stringify(mine.numbers) !== JSON.stringify(theirs.numbers) || mine.marks !== theirs.marks) {
      return fail('FDX import differs: ' + JSON.stringify({ mine: { ...mine, words: mine.words.length }, theirs: { ...theirs, words: theirs.words.length } }));
    }
    if (titleBack !== 'Zadnji tramvaj') return fail('FDX title page: ' + titleBack);
    fdxDoc.forceClose = true;
    fdxDoc.win.close();

    // 4d. Treatment view: add a scene, type its heading and a two-paragraph summary, reorder + undo, back
    try {
      const nCards = () => js('window.__skripta.treatmentCards().length');
      await key('t', ['meta', 'shift']);
      await wait(300);
      if ((await js('window.__skripta.mode()')) !== 'treatment') throw new Error('⇧⌘T did not open the Treatment view');
      const tabNow = () => js("document.querySelector('#grouptabs [aria-selected=true]').dataset.group");
      if ((await tabNow()) !== 'treatment') throw new Error('⇧⌘T did not select the Treatment tab: ' + (await tabNow()));
      const cards0 = await nCards();
      if (cards0 !== 10) throw new Error('cards: ' + cards0);
      await js("[...document.querySelectorAll('#treatment .tr-add')].pop().click()");
      await wait(200);
      let cards = await js('window.__skripta.treatmentCards()');
      if (cards.length !== 11 || cards[10].focused !== 'heading') throw new Error('add scene: ' + JSON.stringify(cards.slice(-1)));
      await type('int. most - noć');
      await key('Enter');
      await type('Amra i Dino gledaju rijeku.');
      await typeText(wc, '\n\n');
      await type('Dino joj daje ključ spremišta.');
      cards = await js('window.__skripta.treatmentCards()');
      const sums = await js('window.__skripta.summaries()');
      notes.treatmentCard = cards[10];
      if (cards[10].heading !== 'INT. MOST - NOĆ' || JSON.stringify(sums[10]) !== JSON.stringify(['Amra i Dino gledaju rijeku.', 'Dino joj daje ključ spremišta.'])) throw new Error('typed card: ' + JSON.stringify({ card: cards[10], sums: sums[10] }));
      await key('Tab', ['shift']);
      cards = await js('window.__skripta.treatmentCards()');
      if (cards[10].focused !== 'heading') throw new Error('Shift-Tab did not go back to the heading');
      await key('Tab', ['shift']);
      cards = await js('window.__skripta.treatmentCards()');
      if (cards[9].focused !== 'summary') throw new Error('Shift-Tab did not reach the previous card');
      await shot('6-treatment');
      await js('window.__skripta.moveScene(10, 0)');
      await wait(200);
      cards = await js('window.__skripta.treatmentCards()');
      if (cards[0].heading !== 'INT. MOST - NOĆ') throw new Error('reorder: ' + cards[0].heading);
      await key('z', ['meta']);
      await wait(200);
      cards = await js('window.__skripta.treatmentCards()');
      if (cards[0].heading === 'INT. MOST - NOĆ' || cards[10].heading !== 'INT. MOST - NOĆ') throw new Error('undo of the reorder: ' + cards.map(c => c.heading).join(' | '));
      await key('t', ['meta', 'shift']);
      await wait(300);
      if ((await js('window.__skripta.mode()')) !== 'script') throw new Error('⇧⌘T did not return to the script');
      if ((await tabNow()) !== 'home') throw new Error('⇧⌘T did not return to the Home tab: ' + (await tabNow()));
      const tail2 = (await js('window.__skripta.blocks()')).slice(-3).map(b => b.type + ':' + b.runs.map(r => r.text).join(''));
      if (JSON.stringify(tail2) !== JSON.stringify(['scene:INT. MOST - NOĆ', 'synopsis:Amra i Dino gledaju rijeku.', 'synopsis:Dino joj daje ključ spremišta.'])) throw new Error('blocks after the Treatment view: ' + JSON.stringify(tail2));
      // ⌥⌘S: the current scene's summary is edited in the Scenes panel (the script never shows it)
      await js('window.__skripta.goToBlock(window.__skripta.blocks().findIndex(b => b.type === "scene" && /UNUTRA/.test(b.runs.map(r => r.text).join(""))))');
      await key('s', ['meta', 'alt']);
      await waitFor(wc, "document.activeElement && document.activeElement.classList.contains('nav-edit')", '⌥⌘S did not open the summary editor in the Scenes panel');
      await typeText(wc, 'Kratka scena.');
      await key('Enter', ['meta']);
      const unutra = await js('window.__skripta.summaries()[6]');
      if (JSON.stringify(unutra) !== '["Kratka scena."]') throw new Error('summary edited in the Scenes panel: ' + JSON.stringify(unutra));
      // the caret rules with real keys: End + Right on a heading skips its hidden summary; Enter at the end of
      // a heading inserts after the summary (then ⌘Z); find does not see summary text
      const firstScene = await js('window.__skripta.blocks().findIndex(b => b.type === "scene")');
      await js(`window.__skripta.caretToBlockEnd(${firstScene})`);
      await key('Right');
      const afterRight = await caret();
      await js(`window.__skripta.caretToBlockEnd(${firstScene})`);
      await key('Enter');
      const around = (await js('window.__skripta.blocks()')).slice(firstScene, firstScene + 3).map(b => b.type + ':' + b.runs.map(r => r.text).join(''));
      await key('z', ['meta']);
      const found = await js("(() => { const n = window.__skripta.find('Amra trči za zadnjim'); window.__skripta.closeFind(); return n; })()");
      notes.summaryRules = { afterRight, around, found };
      if (afterRight !== 'action' || around[1] !== 'synopsis:Amra trči za zadnjim tramvajem kroz snijeg i ostaje bez njega.' || around[2] !== 'action:' || found !== 0) throw new Error('hidden summary rules: ' + JSON.stringify(notes.summaryRules));
      await js('window.__skripta.goToBlock(3)');
      await shot('7-script-summaries');
      // the treatment PDF
      doc.smokeTreatmentTarget = base + '-treatment.pdf';
      doc.lastPrint = null;
      await js("document.getElementById('btn-tr-export').click()"); // the Treatment tab's Export treatment button
      for (let i = 0; i < 300 && !doc.lastPrint; i++) await wait(100);
      if (!doc.lastPrint || !doc.lastPrint.ok || !doc.lastPrint.treatment) throw new Error('treatment PDF: ' + JSON.stringify(doc.lastPrint));
      notes.treatmentPdf = doc.lastPrint;
    } catch (e) {
      await shot('6-treatment-failed');
      return fail('treatment: ' + e.message);
    }

    // 5a. Bosnian and back
    const labels = () => js(`(() => ({ file: document.querySelector('#filebtn [data-i18n="menu.file"]').textContent, element: document.querySelector('#btn-element .label').textContent,
      tabs: [...document.querySelectorAll('#grouptabs [role=tab]')].map(t => t.textContent), status: document.getElementById('status-page').textContent, lang: window.__skripta.language() }))()`);
    const menuLabel = id => (Menu.getApplicationMenu().getMenuItemById(id) || {}).label;
    await js("window.__skripta.goToBlock(2)");
    applySettings({ language: 'bs' });
    await wait(500);
    const bs = { ...(await labels()), menuFile: menuLabel('file'), scene: menuLabel('el-scene'), parenthetical: menuLabel('el-parenthetical'), title: doc.win.getTitle() };
    notes.bosnian = bs;
    await shot('4-bosnian');
    if (bs.lang !== 'bs' || bs.file !== 'Datoteka' || JSON.stringify(bs.tabs) !== '["Početna","Umetni","Stranica","Treatment","Pregled","Pomoć"]' || bs.menuFile !== 'Datoteka' ||
      bs.scene !== 'Naslov scene' || bs.parenthetical !== 'Zagrada' || !/^Stranica \d+ od \d+$/.test(bs.status)) return fail('Bosnian UI: ' + JSON.stringify(bs));
    applySettings({ language: 'en' });
    await wait(300);
    const en = await labels();
    if (en.file !== 'File' || menuLabel('file') !== 'File' || menuLabel('el-scene') !== 'Scene Heading') return fail('English UI: ' + JSON.stringify(en));

    // 5b. A4 + scene numbers repaginate the view
    applySettings({ paper: 'a4', sceneNumbers: true });
    await wait(900);
    const a4 = await js(`(() => ({ pag: window.__skripta.pagination(), width: Math.round(document.querySelector('#sheet .script').getBoundingClientRect().width), numbered: document.querySelectorAll('#sheet .el.numbered').length }))()`);
    notes.a4 = a4;
    await shot('5-a4-scene-numbers');
    applySettings({ paper: 'letter', sceneNumbers: false });
    await wait(500);
    if (a4.pag.paper !== 'a4' || a4.width !== Math.round(8.27 * 96) || a4.numbered < 10) return fail('A4 / scene numbers: ' + JSON.stringify(a4));

    // 5c. About, close prompt
    const aboutRes = await about.smokeCheck({ viaMenu: () => Menu.getApplicationMenu().getMenuItemById('about').click() });
    if (!aboutRes.ok) return fail('about: ' + aboutRes.report);
    // 5b. Report form + opt-in diagnostics (shared support module), only ever against a local stub server
    // (support-smoke starts it and points DOKUMENTI_SERVER at it). Screenshots to SKRIPTA_SUPPORT_SHOTS.
    const supShotsDir = process.env.SKRIPTA_SUPPORT_SHOTS || shots;
    const supShot = async (webContents, name) => {
      if (!supShotsDir) return;
      fs.mkdirSync(supShotsDir, { recursive: true });
      fs.writeFileSync(path.join(supShotsDir, name + '.png'), (await webContents.capturePage()).toPNG());
    };
    const switchTo = async (lang) => { applySettings({ language: lang }); await settingsApplied(wc, { language: lang }); };
    // the page and the scene panel at narrow and normal widths (before the shared support / update checks)
    const desk = await deskLayoutCheck({ win: doc.win, wc, js, switchTo, shot: supShot });
    console.log('DESK: ' + desk.report);
    if (!desk.ok) return fail('page and scene panel: ' + desk.report);
    notes.desk = desk.report;
    const sup = await require('./generated/support-smoke')(support, {
      viaMenu: () => Menu.getApplicationMenu().getMenuItemById('reportProblem').click(), setLanguage: switchTo, parent: doc.win, shot: supShot,
    });
    let diagSettings;
    try {
      diagSettings = sup.ok ? await diagnosticsSettingsCheck({ wc, js, support, switchTo, shot: supShot }) : null;
    } finally { await sup.restore(); }
    if (!sup.ok) return fail('support: ' + sup.report);
    if (!diagSettings.ok) return fail('diagnostics settings: ' + diagSettings.report);
    notes.support = sup.report + '; settings: ' + diagSettings.report;
    // 5d. In-app updater (shared update module) against a local update stub only: the update window in en/bs,
    // Download… / Later / Skip This Version (no Install in an ad-hoc build), the automatic prompt policy, up to date,
    // 503; then Settings ▸ Updates in bs/en (switch off -> no request, Check Now). Then the Help tab
    // and the primary menu (tab row, strip rows, File menu) at 1200, 830 and 620 px in both languages.
    const upd = await require('./generated/update-smoke')(updater, { setLanguage: switchTo, shot: supShot });
    let updSettings;
    try {
      updSettings = upd.ok ? await updateSettingsCheck({ wc, js, updater, switchTo, shot: supShot, stub: upd.stub }) : null;
    } finally { await upd.restore(); }
    if (!upd.ok) return fail('update: ' + upd.report);
    if (!updSettings.ok) return fail('updates settings: ' + updSettings.report);
    notes.update = upd.report + '; settings: ' + updSettings.report;
    const helpTab = await helpTabCheck({ wc, js, support });
    if (!helpTab.ok) return fail('Help tab: ' + helpTab.report);
    notes.help = helpTab.report;
    const bar = await primaryMenuCheck({ win: doc.win, wc, js, switchTo, shotDir: process.env.SKRIPTA_TOOLBAR_SHOTS || supShotsDir });
    if (!bar.ok) return fail('primary menu: ' + bar.report);
    notes.toolbar = bar.report;
    const fit = await dialogFitCheck({ win: doc.win, wc, js, switchTo, shot: supShot });
    if (!fit.ok) return fail('dialogs at the minimum size: ' + fit.report);
    notes.fit = fit.report;
    await switchTo('en');

    const openErr = await openRefusedCheck({ openPath, docs, js, dir: path.dirname(out) });
    if (!openErr.ok) return fail('refused files: ' + openErr.report);
    notes.openErr = openErr.report;
    const dropOpen = await dropOpenCheck({ wc, docs, dir: path.dirname(out) });
    if (!dropOpen.ok) return fail('drag and drop: ' + dropOpen.report);
    notes.dropOpen = dropOpen.report;
    const undoFocus = await undoFocusCheck({ wc, js });
    if (!undoFocus.ok) return fail('undo outside the editor: ' + undoFocus.report);
    notes.undoFocus = undoFocus.report;
    const closePrompt = await closePromptCheck(doc, js, key);
    if (!closePrompt.ok) return fail('close prompt: ' + JSON.stringify(closePrompt));
    const aiCheck = await aiSummaryCheck({ openPath, dir: path.dirname(out) });
    if (!aiCheck.ok) return fail('AI suggest summary: ' + aiCheck.report);
    notes.ai = aiCheck.report;
    const untitledCheck = await untitledCloseCheck({ createWindow, openPath, dir: path.dirname(out) });
    if (!untitledCheck.ok) return fail('untitled reuse / close: ' + untitledCheck.report);
    notes.untitled = untitledCheck.report;
    await wait(300);
    if (focusGained) return fail(`a test window became the key window ${focusGained} time(s)`);
    const ok = errors.length === 0 && doc.blocked.length === 0;
    finish(ok, `opened ${path.basename(input)} in ${notes.readyMs} ms, ${pag.pageCount} pages (sheets ${shapes.heights.join('/')} px); typed a scene (${notes.flow.length} flow checks, autocomplete ${notes.replyPopup.join('>')}); ` +
      `dual side by side; scene move + undo; find ${finds.join('/')}; statistics ${st.pages} pages ${st.scenes} scenes ${st.words} words; rename ${renamed}; saved ${out}; PDF ${doc.lastPrint.pages} sheets; ` +
      `FDX round trip ${notes.fdx.blocks} elements; support: ${notes.support}; update: ${notes.update}; toolbar: ${notes.toolbar}; dialogs: ${notes.fit}; desk: ${notes.desk}; help: ${notes.help}; treatment view (card added, typed, reordered, undone), summaries hidden in the script and edited in the Scenes panel, Export treatment button, treatment PDF ${notes.treatmentPdf.pages} sheets; AI summaries (${notes.ai}); bs/en UI; A4 ${a4.pag.pageCount} pages; about ok; close prompt ok; ${notes.untitled}; ${notes.undoFocus}; ${notes.openErr}; ${notes.dropOpen}; blocked network ${doc.blocked.length}; renderer errors ${errors.length}` + (errors.length ? ' ' + JSON.stringify(errors) : ''));
  } catch (e) {
    finish(false, 'exception: ' + (e && e.stack || e) + '; errors: ' + JSON.stringify(errors));
  }
}

// Settings ▸ Diagnostics (shared section) with diagnostics on, as in Tekst: switch, the pending batch as JSON in
// Bosnian and English, "Delete my diagnostics data" (stub: new installId), switching off (inert, no queue file).
async function diagnosticsSettingsCheck({ wc, js, support, switchTo, shot }) {
  const fails = [];
  const notes = [];
  const click = async sel => {
    const p = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect(); return [Math.round(b.left + Math.min(b.width / 2, 12)), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + sel);
    wc.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    wc.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  const until = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  for (const lang of ['bs', 'en']) {
    await switchTo(lang);
    await js('window.__skripta.openSettings()');
    const ready = await until(() => js(`(() => { const h = document.getElementById('dk-diag-heading'); return !!h && h.textContent === ${JSON.stringify(support.t('diag.heading'))}; })()`));
    if (!ready) { fails.push('section not rendered ' + lang); continue; }
    if (!(await js("!!document.getElementById('dk-diag-details').open"))) await click('#dk-diag-details summary');
    const pending = await until(() => js("(() => { const t = document.getElementById('dk-diag-pending').textContent; return t.includes('\"schema\": 1') && t; })()"));
    let batch = null;
    try { batch = JSON.parse(pending); } catch (e) { fails.push('pending is not JSON ' + lang); }
    if (!(await js("document.getElementById('dk-diag-switch').checked"))) fails.push('switch off while diagnostics are on');
    if (batch && !(batch.app === 'skripta' && /^[0-9a-f-]{36}$/.test(batch.installId))) fails.push('pending batch ' + String(pending).slice(0, 200));
    await shot(wc, 'settings-diagnostics-' + lang);
    notes.push(`${lang}: pending ${batch ? batch.events.length : 0} events`);
    await js("document.getElementById('dk-diag-details').open = false; window.__skripta.closeModals(); true");
    await wait(100);
  }
  await js('window.__skripta.openSettings()');
  await until(() => js("!!document.getElementById('dk-diag-delete')"));
  const id1 = support.client.state().installId;
  await click('#dk-diag-delete');
  const status = await until(() => js("(() => { const s = document.getElementById('dk-diag-status'); return s && s.textContent; })()"));
  const id2 = support.client.state().installId;
  if (status !== support.t('diag.deleted') || !id2 || id2 === id1) fails.push(`delete: "${status}" ${id1} -> ${id2}`);
  await click('#dk-diag-switch');
  const off = await until(() => js("(() => { const s = document.getElementById('dk-diag-switch'); return s && !s.checked && document.getElementById('dk-diag-delete').disabled; })()"));
  const st = support.client.state();
  if (!off || st.enabled || st.installId || fs.existsSync(support.client.queueFile)) fails.push('switch off: ' + JSON.stringify(st));
  await shot(wc, 'settings-diagnostics-off-en');
  support.track('file.save');
  support.client.persistNow();
  if (fs.existsSync(support.client.queueFile) || support.client.batches().length) fails.push('not inert after switching off');
  await js('window.__skripta.closeModals(); window.__skripta.view.focus(); true');
  notes.push('delete -> new installId, switched off -> inert');
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// Settings ▸ Updates (shared block) in bs/en, as in Tekst: version, switch, Check Now; switched off -> stored and an
// automatic check sends nothing; Check Now -> one request and the update window; switched on again.
async function updateSettingsCheck({ wc, js, updater, switchTo, shot, stub }) {
  const settingsMod = require('./settings');
  const fails = [];
  const notes = [];
  const click = async sel => {
    const p = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect(); return [Math.round(b.left + Math.min(b.width / 2, 12)), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + sel);
    wc.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    wc.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  const until = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  for (const lang of ['bs', 'en']) {
    await switchTo(lang);
    await js('window.__skripta.openSettings()');
    const ready = await until(() => js(`(() => { const h = document.getElementById('dk-upd-heading'); return !!h && h.textContent === ${JSON.stringify(updater.t('settings.heading'))}; })()`));
    if (!ready) { fails.push('updates block not rendered ' + lang); await js('window.__skripta.closeModals(); true'); continue; }
    const d = await js(`({ on: document.getElementById('dk-upd-switch').checked, version: document.getElementById('dk-upd-version').textContent,
      check: document.getElementById('dk-upd-check').textContent, label: document.querySelector('.dk-upd__switch span').textContent,
      above: !!(document.getElementById('settings-updates').compareDocumentPosition(document.getElementById('settings-diagnostics')) & Node.DOCUMENT_POSITION_FOLLOWING),
      fits: (() => { const p = document.querySelector('#settings .dk-panel'); return p.getBoundingClientRect().bottom <= innerHeight; })() })`);
    if (!d.on || d.version !== updater.t('settings.version', { version: app.getVersion() }) || d.check !== updater.t('settings.check') || d.label !== updater.t('settings.switch') || !d.above) fails.push(`${lang}: ${JSON.stringify(d)}`);
    if (!d.fits) fails.push('settings sheet cut off ' + lang);
    await js("document.getElementById('settings-updates').scrollIntoView({ block: 'center' })");
    await wait(200);
    await shot(wc, 'settings-updates-' + lang);
    notes.push(`${lang}: "${d.label}", "${d.version}", [${d.check}]`);
    await js('window.__skripta.closeModals(); true');
    await wait(100);
  }
  await js('window.__skripta.openSettings()');
  await until(() => js("!!document.getElementById('dk-upd-switch')"));
  await click('#dk-upd-switch');
  const off = await until(async () => settingsMod.load().updates.auto === false && !(await js("document.getElementById('dk-upd-switch').checked")));
  if (!off) fails.push('switch off not stored ' + JSON.stringify(settingsMod.load().updates));
  const n = stub.requests.length;
  const r = await updater.autoCheck();
  if (r.shown || stub.requests.length !== n) fails.push('automatic check while switched off ' + JSON.stringify(r));
  await click('#dk-upd-check');
  const w = await until(async () => { const u = updater.windows.update; return u && !u.isDestroyed() && !u.webContents.isLoading() &&
    (await u.webContents.executeJavaScript("document.body.dataset.ready === '1' && document.getElementById('root').dataset.view")) === 'available' && u; });
  if (!w) fails.push('Check Now did not show the update window ' + JSON.stringify(updater.state()));
  else {
    // shown (test windows are shown inactive and transparent, never focused), on a display, and saying something
    const { screen } = require('electron');
    const b = w.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const onScreen = b.width > 100 && b.height > 100 && b.x >= area.x - 1 && b.y >= area.y - 1 && b.x + b.width <= area.x + area.width + 1 && b.y + b.height <= area.y + area.height + 1;
    const text = await w.webContents.executeJavaScript("document.getElementById('root').innerText");
    const latest = updater.state().latest;
    const want = updater.t('available.title', { latest });
    if (!w.isVisible() || !onScreen) fails.push('update window not visible/on screen ' + JSON.stringify({ visible: w.isVisible(), b, area }));
    // centred over the document window whose Settings asked (shared placeWindow, clamped to that display's work area)
    const { BrowserWindow: BW } = require('electron');
    const docWin = BW.fromWebContents(wc);
    const anchor = docWin.getBounds();
    const placed = require('./generated/update-core').placeWindow({ size: { width: b.width, height: b.height }, anchorBounds: anchor, workArea: screen.getDisplayMatching(anchor).workArea });
    if (Math.abs(b.x - placed.x) > 2 || Math.abs(b.y - placed.y) > 2) fails.push('update window not centred over the document window ' + JSON.stringify({ b, anchor, placed }));
    else notes.push(`centred over the document window (${anchor.width}x${anchor.height} at ${anchor.x},${anchor.y})`);
    if (!text.includes(want)) fails.push(`update window text ${JSON.stringify(text.slice(0, 120))} lacks ${JSON.stringify(want)}`);
    else notes.push(`Check Now window ${b.width}x${b.height} at ${b.x},${b.y} reads "${want}"`);
    w.close(); await until(() => !updater.windows.update, 30);
  }
  if (stub.requests.length !== n + 1) fails.push(`Check Now: ${stub.requests.length - n} requests`);
  await click('#dk-upd-switch');
  if (!(await until(() => settingsMod.load().updates.auto === true))) fails.push('switch on again not stored');
  await js('window.__skripta.closeModals(); window.__skripta.view.focus(); true');
  notes.push('switched off -> stored, automatic check sends nothing; Check Now -> one request, window shows the update; switched on again');
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// The Help tab (last tab of the primary menu): Report a problem | Request a feature || Check for updates… | About
// Skripta as labelled buttons (.dk-labelbtn); each form button opens the shared report window with its type
// preselected; the tab row has no report button. Clicks go to this window only.
async function helpTabCheck({ wc, js, support, updater, about }) {
  const fails = [];
  const until = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  const facts = await js(`(() => { const tabs = [...document.querySelectorAll('#grouptabs [role=tab]')];
    return { tabs: tabs.map(t => t.dataset.group), lastText: tabs[tabs.length - 1].textContent, fileReport: !!document.querySelector('#tabrow [data-cmd=report], #tabrow [data-dk-icon=report]') }; })()`);
  if (facts.tabs[facts.tabs.length - 1] !== 'help') fails.push('Help is not the last tab: ' + facts.tabs.join(','));
  if (facts.fileReport) fails.push('the tab row has a report button');
  await js("window.__skripta.selectGroup('help'); true");
  const items = await js(`[...document.querySelectorAll('#options > .dk-cluster')].map(c => [...c.querySelectorAll('button')].map(b => ({ id: b.id, cls: b.className, icon: b.dataset.dkIcon, text: b.textContent.trim(), hasSvg: !!b.querySelector('svg') })))`);
  const flat = items.flat();
  const want = ['btn-help-report', 'btn-help-feature', 'btn-help-updates', 'btn-help-about'];
  if (JSON.stringify(flat.map(i => i.id)) !== JSON.stringify(want) || items.length !== 2 || items[0].length !== 2) fails.push('Help card ' + JSON.stringify(items));
  for (const i of flat) if (i.cls !== 'dk-labelbtn' || !i.text || !i.hasSvg) fails.push('not a labelled button with an icon ' + JSON.stringify(i));
  if (JSON.stringify(flat.map(i => i.icon)) !== JSON.stringify(['report', 'idea', 'update', 'info'])) fails.push('icons ' + flat.map(i => i.icon).join(','));
  const clickBtn = async (id) => {
    const p = await js(`(() => { const b = document.getElementById(${JSON.stringify(id)}); const r = b.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    wc.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    wc.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  for (const [id, type] of [['btn-help-report', 'problem'], ['btn-help-feature', 'request']]) {
    await clickBtn(id);
    const w = await until(() => support.windows.feedback);
    if (!w) { fails.push(id + ': report window not opened'); continue; }
    const got = await until(async () => { try { return await w.webContents.executeJavaScript("(() => { const b = document.querySelector('[data-type][aria-checked=\"true\"]'); return b ? b.dataset.type : null; })()"); } catch (e) { return null; } }, 50);
    if (got !== type) fails.push(`${id}: form type ${got}, want ${type}`);
    w.close();
    await until(() => !support.windows.feedback, 30);
  }
  await js("window.__skripta.selectGroup('home'); true");
  return { ok: !fails.length, report: `Help tab last (${facts.lastText}), ${flat.map(i => i.text).join(' | ')}; form types problem/request preselected; no report button in the tab row` + (fails.length ? ' -> FAIL ' + fails.join('; ') : ' -> ok') };
}

// The primary menu (shared dokumenti-ui toolbar.js / filemenu.js, as in Tabele) at 1200, 830 and 620 px, English and
// Bosnian: the File button and the tab row never move on a tab switch, the strip's top never
// moves; every tab has one to three rows (data-rows agrees), no group split across rows, separators only between groups
// on one row, no horizontal scroll, every control inside the strip and the window; the document area (#workspace) starts
// right below the strip and reaches the status bar after every switch, and the find bar follows the strip. Then the File
// menu by mouse and keyboard (ARIA, items, shortcuts, arrows, Escape, Enter / Space / ArrowDown, a click outside,
// Settings… by key and by mouse), inside the window at every width. Input goes to this window only (sendInputEvent).
// The window's minimum width (720 px) is lowered to 560 px for the 620 px pass and restored after.
// Screenshots (SKRIPTA_TOOLBAR_SHOTS, else the support/smoke shot folder): <w>-home.png, <w>-help.png, <w>-filemenu.png,
// plus 830-home-bs.png and 830-filemenu-bs.png.
async function primaryMenuCheck({ win, wc, js, switchTo, shotDir }) {
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const shot = async (name) => { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); await twoFrames(wc); await wait(200); fs.writeFileSync(path.join(shotDir, name), (await wc.capturePage()).toPNG()); };
  const center = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  const click = async (sel) => {
    const p = await center(sel);
    if (!p) throw new Error('nothing to click: ' + sel);
    wc.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    wc.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    await fence(wc, 'click ' + sel);
    await twoFrames(wc);
  };
  const press = async (keyCode) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await fence(wc, keyCode);
    await twoFrames(wc);
  };
  const GROUPS = ['home', 'insert', 'page', 'treatment', 'review', 'help'];
  // the Treatment tab's run line ("12 of 40 scenes · …", Cancel), shown with a long text as if a run were on: the strip
  // keeps its rows, height and every control's place (Export after it included); the line stays left of Export, inside
  // the strip, and is cut with an ellipsis
  const LONG_RUN = '388 of 400 scenes · 138 of 150 suggestions left today · 138 of 150 suggestions left today';
  const CTL = `[...document.querySelectorAll('#options button')].filter(e => e.getClientRects().length && !e.closest('#tr-ai-run')).map(e => { const b = e.getBoundingClientRect(); return e.id + '@' + [b.left, b.top, b.right, b.bottom].map(Math.round).join(','); }).join(' ')`;
  const runLineCheck = async (tag) => {
    const before = { ctl: await js(CTL), rows: await js("document.getElementById('options').dataset.rows"), strip: await js("JSON.stringify(document.getElementById('options').getBoundingClientRect())") };
    const p = await js(`window.__skripta.aiStatusPreview(${JSON.stringify(LONG_RUN)})`);
    await twoFrames(wc);
    await wait(150);
    const after = { ctl: await js(CTL), rows: await js("document.getElementById('options').dataset.rows"), strip: await js("JSON.stringify(document.getElementById('options').getBoundingClientRect())") };
    const p2 = await js(`window.__skripta.aiStatusPreview(${JSON.stringify(LONG_RUN)})`);
    await js('window.__skripta.aiStatusPreview(null); true');
    const exportL = await js("Math.round(document.getElementById('btn-tr-export').getBoundingClientRect().left)");
    const ok = p.shown && p2.inStrip && p2.box[2] <= exportL && p2.cancel[2] <= exportL && p2.cancel[2] <= p2.strip[2] && p2.title === LONG_RUN && JSON.stringify(before) === JSON.stringify(after) && p2.box[1] >= p2.strip[1] && p2.box[3] <= p2.strip[3];
    check(`${tag}-run-line`, ok, JSON.stringify({ before, after, p2 }));
    return p2;
  };
  const STATE = `(() => {
    const R = el => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v)); };
    const o = document.getElementById('options');
    const shown = e => e.getClientRects().length > 0;
    const clusters = [...o.querySelectorAll(':scope > .dk-cluster')].filter(shown);
    const ctl = [...o.querySelectorAll('button, label.tb-check')].filter(shown).filter(e => !e.closest('.dk-more__pop'));
    // rows by the controls' tops; controls of one row differ in height, so their tops differ by a few px: a new row starts 12 px lower
    const tops = []; for (const t of ctl.map(e => e.getBoundingClientRect().top).sort((a, b) => a - b)) if (!tops.length || t > tops[tops.length - 1] + 12) tops.push(t);
    const rowOf = e => { const t = e.getBoundingClientRect().top; let k = 0; while (k + 1 < tops.length && t > tops[k + 1] - 0.5) k++; return k; };
    const split = clusters.filter(k => new Set([...k.querySelectorAll('button, label.tb-check')].filter(shown).map(rowOf)).size > 1).length;
    const sepOk = clusters.every(k => {
      const n = k.nextElementSibling; const a = getComputedStyle(k, '::after');
      const visible = a.content !== 'none' && a.content !== 'normal' && a.display !== 'none' && a.backgroundColor !== 'rgba(0, 0, 0, 0)';
      if (!n || !shown(n) || n.classList.contains('dk-more')) return !visible;
      return (n.getBoundingClientRect().left > k.getBoundingClientRect().left) === visible;
    });
    const sb = o.getBoundingClientRect();
    const outside = ctl.filter(e => { const b = e.getBoundingClientRect(); return b.left < sb.left - 0.5 || b.right > sb.right + 0.5 || b.top < sb.top - 0.5 || b.bottom > sb.bottom + 0.5 || b.right > innerWidth; }).length;
    const tabs = document.getElementById('grouptabs');
    return { file: R(document.getElementById('filebtn')), tabs: R(tabs), quick: !!document.querySelector('#quick, .dk-quick, [data-dk-quick]'),
      strip: R(o), work: R(document.getElementById('workspace')), status: R(document.getElementById('status')), rows: tops.length, dataRows: +o.dataset.rows || 0,
      more: !!o.querySelector('.dk-more'), split, sepOk, outside, hscroll: document.documentElement.scrollWidth - innerWidth,
      selectedInView: (() => { const s = tabs.querySelector('[aria-selected=true]').getBoundingClientRect(), t = tabs.getBoundingClientRect(); return s.left >= t.left - 1 && s.right <= t.right + 1; })(),
      oldPanel: !!document.querySelector('[id=filebar], [id=groups], .dk-toolbar__primary, .dk-toolbar__groups') };
  })()`;
  const stable = () => js(`new Promise(res => { const seen = new Set(); let n = 0; setTimeout(() => res(false), 5000);
    const tick = () => { const o = document.getElementById('options'); seen.add(Math.round(o.getBoundingClientRect().height) + '/' + o.style.paddingRight); if (++n < 20) requestAnimationFrame(tick); else res(seen.size === 1); };
    requestAnimationFrame(tick); })`);
  const menu = () => js(`(() => { const m = document.querySelector('.dk-menu'); const a = document.activeElement;
    const b = m && m.getBoundingClientRect();
    return { open: !!m, role: m && m.getAttribute('role'), expanded: document.getElementById('filebtn').getAttribute('aria-expanded'), popup: document.getElementById('filebtn').getAttribute('aria-haspopup'),
      items: m ? [...m.querySelectorAll('[role=menuitem]')].map(e => e.dataset.id).join() : '',
      labels: m ? [...m.querySelectorAll('.dk-menu__label')].map(e => e.textContent).join('|') : '',
      kbd: m ? [...m.querySelectorAll('.dk-menu__item')].map(e => (e.querySelector('kbd') || {}).textContent || '').join('|') : '',
      icons: m ? m.querySelectorAll('.dk-menu__icon svg').length : 0, seps: m ? m.querySelectorAll('.dk-menu__sep').length : 0,
      inWindow: !m || (b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight),
      focus: a === document.getElementById('filebtn') ? 'button' : a && a.classList.contains('dk-menu__item') ? a.dataset.id : a === m ? 'menu' : a && (a.id || a.className || a.tagName) }; })()`);
  const settingsOpen = () => js("!document.getElementById('settings').hidden");
  const [w0, h0] = win.getContentSize();
  const [mw, mh] = win.getMinimumSize();
  const notesRun = [];
  const summary = [];
  try {
    win.setMinimumSize(560, mh);
    for (const lang of ['en', 'bs']) {
      await switchTo(lang);
      for (const w of [1200, 830, 620]) {
        win.setContentSize(w, 760);
        await wait(400);
        await twoFrames(wc);
        const seen = {};
        for (const g of GROUPS) {
          await click(`#tab-${g}`);
          await wait(120);
          const s = await js(STATE);
          s.stable = await stable();
          seen[g] = s;
          if (g === 'treatment') {
            check(`${lang}-${w}-treatment-tab-is-the-view`, (await js('window.__skripta.mode()')) === 'treatment', 'mode');
            const r = await runLineCheck(`${lang}-${w}`);
            if (lang === 'en') { await js(`window.__skripta.aiStatusPreview(${JSON.stringify(LONG_RUN)}); true`); await shot(`${w}-treatment-run.png`); await js('window.__skripta.aiStatusPreview(null); true'); }
            notesRun.push(`${lang}-${w} ${r.cut ? 'cut' : 'whole'} ${r.box[2] - r.box[0]}px`);
          } else check(`${lang}-${w}-${g}-is-the-script`, (await js('window.__skripta.mode()')) === 'script', 'mode');
          if (lang === 'en' && (g === 'home' || g === 'help' || g === 'treatment')) await shot(`${w}-${g}.png`);
          if (lang === 'bs' && w === 830 && g === 'home') await shot('830-home-bs.png');
        }
        const all = Object.values(seen);
        const ref = seen.home;
        const tabRow = s => JSON.stringify([s.file, s.tabs]);
        const tag = `${lang}-${w}`;
        check(`${tag}-no-old-panel`, !ref.oldPanel && all.every(s => s.hscroll <= 0 && !s.outside && s.selectedInView), JSON.stringify(all.map(s => [s.hscroll, s.outside, s.selectedInView])));
        check(`${tag}-tab-row-still`, all.every(s => tabRow(s) === tabRow(ref)), JSON.stringify(all.map(tabRow)));
        check(`${tag}-tab-row-layout`, ref.file[2] <= ref.tabs[0] && ref.tabs[2] <= w && !ref.quick && Math.abs(ref.file[3] - ref.tabs[3]) <= 3 && Math.abs(ref.strip[1] - ref.tabs[3]) <= 1, JSON.stringify([ref.file, ref.tabs, ref.quick, ref.strip]));
        check(`${tag}-strip-top-still`, all.every(s => s.strip[0] === ref.strip[0] && s.strip[1] === ref.strip[1] && s.strip[2] === ref.strip[2]), JSON.stringify(all.map(s => s.strip)));
        check(`${tag}-rows`, all.every(s => s.rows >= 1 && s.rows <= 3 && s.dataRows === s.rows && !s.split && s.sepOk && s.stable),
          JSON.stringify(Object.entries(seen).map(([g, s]) => [g, s.rows, s.dataRows, s.split, s.sepOk, s.stable, s.more])));
        const gap = ref.work[1] - ref.strip[3];
        check(`${tag}-document-follows`, all.every(s => s.work[1] - s.strip[3] === gap && Math.abs(s.work[3] - s.status[1]) <= 1), JSON.stringify(all.map(s => [s.strip[3], s.work[1], s.work[3], s.status[1]])));
        summary.push(`${tag} ${GROUPS.map(g => g + ' ' + seen[g].rows + (seen[g].more ? '+More' : '')).join(', ')}`);
        // the File menu over the Home tab: inside the window
        await click('#tab-home');
        await click('#filebtn');
        const m = await menu();
        check(`${tag}-file-menu-in-window`, m.open && m.inWindow, JSON.stringify(m));
        if (lang === 'en') await shot(`${w}-filemenu.png`);
        if (lang === 'bs' && w === 830) await shot('830-filemenu-bs.png');
        if (w === 1200) {
          const want = lang === 'en'
            ? 'New|Open…|Save|Save As…|Print…|Export as PDF…|Print Treatment…|Export Treatment as PDF…|Settings…'
            : 'Novo|Otvori…|Sačuvaj|Sačuvaj kao…|Štampaj…|Izvezi kao PDF…|Štampaj Treatment…|Izvezi Treatment kao PDF…|Postavke…';
          const file = await js("document.getElementById('filebtn').textContent.trim()");
          check(`${tag}-file-menu-items`, file === (lang === 'en' ? 'File' : 'Datoteka') && m.labels === want && m.items === 'new,open,save,saveAs,print,exportPdf,printTreatment,exportTreatmentPdf,settings' &&
            m.icons === 9 && m.seps === 2 && m.popup === 'menu' && m.expanded === 'true' && m.role === 'menu', JSON.stringify({ file, m }));
        }
        await press('Escape');
      }
    }
    await switchTo('en');
    win.setContentSize(1200, 760);
    await wait(300);
    // the find bar follows the strip when a tab switch changes its height (no window resize): at 620 px Home has two
    // rows, Insert one
    win.setContentSize(620, 760);
    await wait(300);
    await js("window.__skripta.openFind(false); true");
    const findTop = () => js("[Math.round(document.getElementById('findbar').getBoundingClientRect().top - parseFloat(getComputedStyle(document.getElementById('findbar')).marginTop)), Math.round(document.getElementById('bar').getBoundingClientRect().bottom)]");
    const ft = [];
    for (const g of ['home', 'insert', 'home']) { await click(`#tab-${g}`); await wait(150); ft.push(await findTop()); }
    await js('window.__skripta.closeFind(); true');
    check('find-bar-follows', ft.every(([a, b]) => Math.abs(a - b) <= 1) && ft[0][1] !== ft[1][1], JSON.stringify(ft));
    // 200 % zoom at 620 px: the Treatment tab and its run line are the same (the zoom is the page's, not the strip's)
    await js('window.__skripta.setZoom(200); true');
    await click('#tab-treatment');
    await wait(150);
    const z = await runLineCheck('en-620-200%');
    notesRun.push(`en-620-200% ${z.cut ? 'cut' : 'whole'} ${z.box[2] - z.box[0]}px`);
    await click('#tab-home');
    await js('window.__skripta.setZoom(100); true');
    // the tab follows the view: ⇧⌘T's command from Insert selects Treatment and back to Insert; a suggest command
    // selects it too; the jump from a card to the script leaves it (Home when no tab was before)
    const sel = () => js("[document.querySelector('#grouptabs [aria-selected=true]').dataset.group, window.__skripta.mode()].join('/')");
    const sync = [];
    await click('#tab-insert');
    await js("window.__skripta.command('toggleTreatment'); true"); sync.push(await sel());
    await js("window.__skripta.command('toggleTreatment'); true"); sync.push(await sel());
    await js("window.__skripta.command('modeTreatment'); true"); sync.push(await sel());
    await click('#tab-review'); sync.push(await sel());
    await js("window.__skripta.command('modeTreatment'); true");
    await js("document.querySelector('#treatment .tr-jump').click(); true"); sync.push(await sel());
    await click('#tab-home');
    check('tab-follows-view', sync.join() === 'treatment/treatment,insert/script,treatment/treatment,review/script,review/script', sync.join());
    win.setContentSize(1200, 760);
    await wait(300);
    // the File menu by mouse: Cmd-free keys; a click opens it with the menu focused, arrows, Home / End, Escape
    await js('window.__skripta.view.focus(); true');
    await click('#filebtn');
    const m1 = await menu();
    check('menu-opens-on-click', m1.open && m1.focus === 'menu' && m1.kbd === (process.platform === 'darwin' ? '⌘N|⌘O|⌘S|⇧⌘S|⌘P|⇧⌘E|||⌘,' : 'Ctrl+N|Ctrl+O|Ctrl+S|Ctrl+Shift+S|Ctrl+P|Ctrl+Shift+E|||Ctrl+,'), JSON.stringify(m1));
    const seq = [];
    for (const k of ['Down', 'Down', 'End', 'Home', 'Up']) { await press(k); seq.push((await menu()).focus); }
    check('menu-arrows', seq.join() === 'new,open,settings,new,settings', seq.join());
    await press('Escape');
    const m2 = await menu();
    check('menu-escape', !m2.open && m2.expanded === 'false' && m2.focus === 'button', JSON.stringify(m2));
    // the keyboard on the focused File button: Enter / Space / ArrowDown open it on the first item
    const opened = [];
    for (const k of ['Return', 'Space', 'Down']) {
      await press(k);
      const s = await menu();
      opened.push(`${k}:${s.open && s.focus === 'new' ? 'ok' : JSON.stringify(s)}`);
      await press('Escape');
    }
    check('menu-opens-by-key', opened.every(x => x.endsWith(':ok')), opened.join(' '));
    // a click outside closes it
    await click('#filebtn');
    await click('#status-page');
    check('menu-click-outside', !(await menu()).open);
    // an item runs its command: Settings… by keyboard, then by mouse (the in-window Settings dialog)
    await js("document.getElementById('filebtn').focus(); true");
    await press('Return');
    await press('End');
    await press('Return');
    const byKey = await settingsOpen();
    const afterKey = await menu();
    await js('window.__skripta.closeModals(); true');
    await click('#filebtn');
    await click('.dk-menu [data-id=settings]');
    const byMouse = await settingsOpen();
    const afterMouse = await menu();
    await js('window.__skripta.closeModals(); window.__skripta.view.focus(); true');
    check('menu-activates', byKey && byMouse && !afterKey.open && !afterMouse.open, JSON.stringify({ byKey, byMouse, afterKey, afterMouse }));
    // clicking the middle of the tab row's tabs hits a tab (the tabs are on top, nothing covers them)
    const hit = await js("(() => { const t = document.getElementById('grouptabs').getBoundingClientRect(); const e = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2); return !!(e && e.closest('[role=tab]')); })()");
    check('tabs-on-top', hit);
  } catch (e) {
    results.push('exception:FAIL [' + (e && e.message) + ']');
  } finally {
    win.setMinimumSize(mw, mh);
    win.setContentSize(w0, h0);
    await wait(200);
    await js("window.__skripta.selectGroup('home'); true");
  }
  const report = results.join(' ') + ` (${summary.join('; ')}; run line ${notesRun.join(', ')})`;
  return { ok: !report.includes('FAIL'), report };
}

async function closePromptCheck(doc, js, key) {
  const { dialog } = require('electron');
  const original = dialog.showMessageBox;
  const seen = [];
  let answer = 2;
  dialog.showMessageBox = async (_win, opts) => { seen.push(opts); return { response: answer }; };
  try {
    await js('window.__skripta.caretToEnd()');
    await key('x');
    for (let i = 0; i < 20 && !doc.dirty; i++) await wait(100);
    if (!doc.dirty) return { ok: false, why: 'not dirty' };
    doc.smokeClosePrompt = true;
    doc.win.close(); // → Cancel
    await wait(500);
    const keptOpen = !doc.win.isDestroyed() && doc.win.isVisible();
    answer = 1; // Don't Save
    const closed = new Promise(r => doc.win.once('closed', r));
    doc.win.close();
    await Promise.race([closed, wait(3000)]);
    const message = seen[0] && seen[0].message;
    return { ok: seen.length === 2 && keptOpen && doc.win.isDestroyed() && /save the changes/.test(message) && seen[0].buttons.length === 3, message, prompts: seen.length, keptOpen };
  } finally {
    dialog.showMessageBox = original;
  }
}

// At the minimum window size (content 720x396), in Bosnian and English, at 100 % and 200 % zoom: every in-page dialog
// and popover (Settings, title page form, statistics, rename character, find/replace, the element menu, autocomplete,
// the navigator's summary editor) lets each of its controls be scrolled into view, and the control then lies inside
// the window and inside its dialog. Opened through the page's own functions; no OS input.
async function dialogFitCheck({ win, wc, js, switchTo, shot }) {
  const fails = [];
  const counts = [];
  const [w0, h0] = win.getContentSize();
  const MEASURE = `(sel) => {
    const box = document.querySelector(sel);
    if (!box || box.hidden || !box.offsetParent && getComputedStyle(box).position !== 'fixed') return { missing: true };
    const scope = box.querySelector('[role=dialog]') || box;
    const ctrls = [...scope.querySelectorAll('button, input, textarea, select, summary, a[href], [tabindex]:not([tabindex="-1"]), .ac-item, .menu-item')]
      .filter(el => !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]') &&
        !(el.closest('details:not([open])') && el.tagName !== 'SUMMARY')); // inside a closed <details>: not shown
    const bad = [];
    for (const el of ctrls) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect(), d = scope.getBoundingClientRect();
      const inWin = r.top >= -1 && r.left >= -1 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
      const inBox = r.top >= d.top - 1 && r.bottom <= d.bottom + 1 && r.left >= d.left - 1 && r.right <= d.right + 1;
      if (!inWin || !inBox) bad.push((el.id || el.dataset.key || el.className || el.tagName) + ' ' + [r.top, r.bottom, r.left, r.right].map(Math.round).join(','));
    }
    return { n: ctrls.length, bad, vh: innerHeight, vw: innerWidth };
  }`;
  const measure = async (sel) => js(`(${MEASURE})(${JSON.stringify(sel)})`);
  const until = async (fn, n = 40) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  const check = async (label, open, sel, close) => {
    await js(open);
    await wait(150);
    const m = await until(async () => { const r = await measure(sel); return r && !r.missing && r.n ? r : null; }, 20);
    if (!m) fails.push(label + ': not shown');
    else if (m.bad.length) fails.push(`${label}: ${m.bad.length}/${m.n} out of view (${m.vw}x${m.vh}) ${m.bad.slice(0, 3).join('; ')}`);
    else counts.push(`${label} ${m.n}`);
    await js(close);
    await wait(80);
  };
  try {
    win.setContentSize(720, 396);
    await wait(400);
    for (const lang of ['bs', 'en']) {
      await switchTo(lang);
      for (const zoom of [100, 200]) {
        const tag = `${lang} ${zoom}%`;
        await js(`window.__skripta.setMode('script'); window.__skripta.setZoom(${zoom}); true`);
        await wait(200);
        const closeModals = 'window.__skripta.closeModals(); true';
        await check('settings ' + tag, 'window.__skripta.openSettings(); true', '#settings', closeModals);
        await check('title page ' + tag, "window.__skripta.command('titlePage'); true", '#titlepage', closeModals);
        await check('statistics ' + tag, 'window.__skripta.openStatistics(); true', '#statistics', closeModals);
        await check('rename ' + tag, "window.__skripta.command('renameCharacter'); true", '#rename', closeModals);
        await check('find/replace ' + tag, 'window.__skripta.openFind(true); true', '#findbar', 'window.__skripta.closeFind(); true');
        await check('element menu ' + tag, "document.getElementById('btn-element').click(); true", '#popover', "document.getElementById('btn-element').click(); true");
        // the summary editor of the last scene in the navigator (scrolled to the bottom of the list)
        await check('summary editor ' + tag, "(() => { const s = [...document.querySelectorAll('#nav-scenes li.scene .syn')].pop(); if (s) window.__skripta.editNavSummary(s); return true; })()", '#nav-scenes',
          "(() => { const ta = document.querySelector('#nav-scenes textarea'); if (ta) ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()");
        // autocomplete on a new character cue at the end of the script (near the bottom edge)
        const before = await js('JSON.stringify(window.__skripta.blocks())');
        await wait(600); // new undo steps
        // an empty character cue after the last element (TextSelection via the selection class of the current state)
        await js(`(() => { const v = window.__skripta.view; const end = v.state.doc.content.size; const tr = v.state.tr.insert(end, v.state.schema.nodes.character.create());
          tr.setSelection(v.state.selection.constructor.near(tr.doc.resolve(end + 1))); v.dispatch(tr.scrollIntoView()); return true; })()`);
        const letter = await js("((window.__skripta.blocks().find(b => b.type === 'character') || { runs: [{ text: 'A' }] }).runs[0].text || 'A').slice(0, 1).toUpperCase()");
        await js('window.__skripta.view.focus(); true'); // focus inside the page only (never the window)
        wc.sendInputEvent({ type: 'keyDown', keyCode: letter, modifiers: ['shift'] });
        wc.sendInputEvent({ type: 'char', keyCode: letter, modifiers: ['shift'] });
        wc.sendInputEvent({ type: 'keyUp', keyCode: letter, modifiers: ['shift'] });
        await fence(wc, 'ac');
        const ac = await until(() => js("(() => { const p = document.getElementById('autocomplete'); return p && !p.hidden; })()"), 20);
        if (!ac) fails.push('autocomplete ' + tag + ': not shown');
        else {
          const m = await measure('#autocomplete');
          if (m.bad.length) fails.push(`autocomplete ${tag}: ${m.bad.length}/${m.n} out of view ${m.bad.slice(0, 2).join('; ')}`);
          else counts.push(`autocomplete ${tag} ${m.n}`);
        }
        await js(`(() => { const p = document.getElementById('autocomplete'); if (p) p.hidden = true; document.activeElement && document.activeElement.blur(); const want = ${JSON.stringify(before)}; for (let k = 0; k < 6 && JSON.stringify(window.__skripta.blocks()) !== want; k++) window.__skripta.command('undo'); return true; })()`);
        if ((await js('JSON.stringify(window.__skripta.blocks())')) !== before) fails.push('autocomplete ' + tag + ': cleanup did not restore the script');
        if (lang === 'bs' && zoom === 100) { await js('window.__skripta.openSettings(); true'); await wait(150); await shot(wc, 'settings-720x396'); await js('window.__skripta.closeModals(); true'); }
      }
    }
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  } finally {
    await js('window.__skripta.closeModals(); window.__skripta.closeFind(); window.__skripta.setZoom(100); true');
    win.setContentSize(w0, h0);
    await wait(300);
  }
  return { ok: !fails.length, report: `720x396, bs/en, 100/200 %: ${counts.length} dialog checks` + (fails.length ? ' -> FAIL ' + fails.join(' | ') : ' ok') };
}

// The script page and the scene panel (shared/desk-fit.js) at the minimum width (720 px) with the panel open and closed, on
// both sides of the width where the panel and the whole page stop fitting side by side, and at the default 1240 px, in
// Bosnian and English: the page always lies whole inside the editor (no horizontal scroll); beside the panel while both
// fit (actual size), else the panel floats over the desk and the page keeps the whole width (scaled down when even that
// is too narrow). The Treatment view in the same cases: its cards lie whole in the editor and never under the panel
// (floating: laid out in the room right of it, reflowed to that width; beside it or closed: centred, as before).
// Screenshots desk-<width>-<open|closed>-<lang>.png, treatment-<width>-<open|closed>-<lang>.png.
async function deskLayoutCheck({ win, wc, js, switchTo, shot }) {
  const fails = [];
  const notes = [];
  const [w0, h0] = win.getContentSize();
  const STATE = `(() => {
    const R = el => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width }; };
    const ed = document.getElementById('editor'), nav = document.getElementById('navigator'), page = window.__skripta.view.dom;
    const e = ed.getBoundingClientRect();
    const cs = getComputedStyle(nav);
    return { page: R(page), edL: e.left, edR: e.left + ed.clientWidth, hscroll: ed.scrollWidth - ed.clientWidth, docScroll: document.documentElement.scrollWidth - innerWidth,
      nav: nav.hidden ? null : R(nav), navOuter: nav.hidden ? 0 : nav.offsetWidth + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight),
      overlay: document.getElementById('workspace').classList.contains('nav-overlay'), floating: cs.position === 'absolute',
      zoom: Number(document.getElementById('sheet').style.zoom || 1), scrollbar: ed.offsetWidth - ed.clientWidth, vw: innerWidth };
  })()`;
  const TR_STATE = `(() => {
    const ed = document.getElementById('editor'), nav = document.getElementById('navigator');
    const e = ed.getBoundingClientRect();
    const R = el => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width }; };
    const cards = [...document.querySelectorAll('#treatment .tr-card')].slice(0, 6).map(c => ({ ...R(c), num: c.querySelector('.tr-num').getBoundingClientRect().left,
      heading: R(c.querySelector('.tr-heading')) }));
    return { mode: window.__skripta.mode ? window.__skripta.mode() : null, cards, edL: e.left, edR: e.left + ed.clientWidth,
      hscroll: ed.scrollWidth - ed.clientWidth, docScroll: document.documentElement.scrollWidth - innerWidth, navR: nav.hidden ? null : nav.getBoundingClientRect().right,
      inset: parseFloat(getComputedStyle(document.getElementById('treatment-wrap')).paddingLeft) * Number(document.getElementById('treatment-wrap').style.zoom || 1),
      zoom: Number(document.getElementById('treatment-wrap').style.zoom || 1),
      shown: !document.getElementById('treatment-wrap').hidden };
  })()`;
  // the Treatment view at the current width / panel state: whole, beside the panel, reflowed to the room
  const treatmentAt = async (tag, open, wantOverlay, navOuter) => {
    await js("window.__skripta.setMode('treatment'); true");
    await wait(350);
    const st = await js(TR_STATE);
    await js("window.__skripta.setMode('script'); true");
    await wait(200);
    const bad = [];
    if (!st.shown || !st.cards.length) bad.push('no cards');
    const room = st.edR - st.edL - (wantOverlay ? navOuter : 0); // the cards' room, in window px
    const roomL = st.edL + (wantOverlay ? navOuter : 0);
    const wantW = Math.min(672 * st.zoom, room - 32 * st.zoom); // .tr-column: 7in, max 100 % of #treatment (16 px padding each side)
    for (const c of st.cards) {
      if (c.l < st.edL - 0.5 || c.r > st.edR + 0.5) bad.push('outside the editor');
      if (open && st.navR != null && (c.l < st.navR - 0.5 || c.num < st.navR - 0.5 || c.heading.l < st.navR - 0.5)) bad.push(`under the panel (card ${Math.round(c.l)}, number ${Math.round(c.num)}, panel to ${Math.round(st.navR)})`);
      if (Math.abs(c.w - wantW) > 1.5) bad.push(`width ${Math.round(c.w)} for ${Math.round(wantW)}`);
      if (Math.abs((c.l + c.r) / 2 - (roomL + st.edR) / 2) > 1.5) bad.push(`not centred in its room (${Math.round(c.l)}..${Math.round(c.r)} in ${Math.round(roomL)}..${Math.round(st.edR)})`);
    }
    if (st.hscroll > 0 || st.docScroll > 0) bad.push('horizontal scroll');
    if (!wantOverlay && st.inset !== 0) bad.push('inset ' + st.inset + ' without a floating panel');
    if (bad.length) fails.push(`treatment ${tag}: ${[...new Set(bad)].join(', ')} ${JSON.stringify(st)}`);
    return st;
  };
  const at = async (width, open) => {
    win.setContentSize(width, h0);
    await js(`(() => { if (!document.getElementById('navigator').hidden !== ${open}) window.__skripta.command('navigator'); return true; })()`);
    await wait(350);
    return js(STATE);
  };
  try {
    await js("window.__skripta.setMode('script'); window.__skripta.setZoom(100); true");
    const pageW = (await at(1240, false)).page.w; // actual size (Letter: 816 px)
    for (const lang of ['bs', 'en']) {
      await switchTo(lang);
      const wide = await at(1240, true);
      const bp = Math.ceil(wide.navOuter + pageW + 32 + wide.scrollbar); // panel + whole page + the desk's margins
      const cases = [[720, true], [720, false], [1000, true], [bp - 1, true], [bp, true], [1240, true]];
      for (const [width, open] of cases) {
        const st = await at(width, open);
        const tag = `${lang} ${width} ${open ? 'open' : 'closed'}`;
        const inside = st.page.l >= st.edL - 0.5 && st.page.r <= st.edR + 0.5 && st.hscroll <= 0 && st.docScroll <= 0;
        const wantOverlay = open && width < bp;
        // beside the panel; floating over the page, it covers only what does not fit (the page moved right first)
        const covered = st.nav ? Math.max(0, st.nav.r - st.page.l) : 0;
        const beside = !open || (wantOverlay ? covered <= Math.max(0, st.navOuter + st.page.w + 32 + st.scrollbar - width) + 1.5 : covered === 0);
        const room = (open && !wantOverlay ? width - st.navOuter : width) - st.scrollbar - 32;
        const actual = room >= pageW ? Math.abs(st.page.w - pageW) < 1 : st.page.w < pageW;
        if (!inside || st.overlay !== wantOverlay || st.floating !== wantOverlay || !beside || !actual) fails.push(tag + ' ' + JSON.stringify(st));
        else notes.push(`${width}${open ? '' : '/closed'} ${wantOverlay ? 'overlay (covers ' + Math.round(covered) + ' px) ' : ''}${Math.round(st.zoom * 100)}%`);
        const shoot = width === 720 || width === 1240 || (lang === 'en' && (width === bp - 1 || width === 1000));
        if (shoot) await shot(wc, `desk-${width}-${open ? 'open' : 'closed'}-${lang}`);
        const tr = await treatmentAt(tag, open, wantOverlay, st.navOuter);
        if (tr.cards.length) notes.push(`treatment ${width}${open ? '' : '/closed'} cards ${Math.round(tr.cards[0].l)}..${Math.round(tr.cards[0].r)}${st.nav ? ' (panel to ' + Math.round(st.nav.r) + ')' : ''}`);
        if (shoot) {
          await js("window.__skripta.setMode('treatment'); true");
          await wait(250);
          await shot(wc, `treatment-${width}-${open ? 'open' : 'closed'}-${lang}`);
          await js("window.__skripta.setMode('script'); true");
        }
      }
      if (lang === 'en') { // 200 %: the cards still keep clear of the floating panel
        await js('window.__skripta.setZoom(200); true');
        const st = await at(720, true);
        await treatmentAt('en 720 open 200%', true, true, st.navOuter);
        await js('window.__skripta.setZoom(100); true');
      }
      if (lang === 'en') notes.push('breakpoint ' + bp);
    }
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  } finally {
    win.setContentSize(w0, h0);
    await js("window.__skripta.setMode('script'); window.__skripta.setZoom(100); true");
    await js("(() => { if (document.getElementById('navigator').hidden) window.__skripta.command('navigator'); return true; })()");
    await wait(300);
  }
  return { ok: !fails.length, report: notes.join(', ') + (fails.length ? ' -> FAIL ' + fails.join(' | ') : ' ok') };
}

// Undo / redo shortcuts act on the script wherever the focus is (scene list item, panel tab, toolbar button, title
// sheet, Treatment card, nothing focused), except in a text field with its own undo (find input). Keys go to this
// window's webContents only (sendInputEvent), fenced; focus moves inside the page (element.focus), never the window.
async function undoFocusCheck({ wc, js }) {
  const mac = process.platform === 'darwin';
  const MARK = 'UNDOFOCUSMARK';
  const fails = [];
  const done = [];
  const has = () => js(`window.__skripta.blocks().some(b => b.runs.some(r => r.text.includes(${JSON.stringify(MARK)})))`);
  const press = async (shift, letter = 'z') => {
    const modifiers = [mac ? 'meta' : 'control', ...(shift ? ['shift'] : [])];
    wc.sendInputEvent({ type: 'keyDown', keyCode: letter, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode: letter, modifiers });
    await fence(wc, 'undo');
    await wait(50);
  };
  const targets = [
    ['scene list item', "(() => { const li = document.querySelector('#nav-scenes li.scene'); li.tabIndex = -1; li.focus(); return li; })()", 'script'],
    ['panel tab', "document.querySelector('#grouptabs [role=tab]').focus() || document.querySelector('#grouptabs [role=tab]')", 'script'],
    ['File button', "document.getElementById('filebtn').focus() || document.getElementById('filebtn')", 'script'],
    ['title sheet', "(() => { const h = document.getElementById('title-sheet'); if (h.hidden) return null; h.focus(); return h; })()", 'script'],
    ['treatment card', "(() => { const c = document.querySelector('#treatment .tr-card'); c.tabIndex = -1; c.focus(); return c; })()", 'treatment'],
    ['nothing (body)', "(() => { document.activeElement && document.activeElement.blur(); return document.body; })()", 'script'],
  ];
  try {
    await js('window.__skriptaTrace = window.__skriptaTrace || []; true');
    for (const [name, focusCode, mode] of targets) {
      await js(`window.__skripta.setMode(${JSON.stringify(mode)}); true`);
      await wait(650); // a new undo step, not merged with the previous edit
      await js(`(() => { const v = window.__skripta.view; let pos = 0; v.state.doc.forEach((n, off) => { if (!pos && n.isTextblock && n.type.name === 'action') pos = off + n.nodeSize - 1; }); v.dispatch(v.state.tr.insertText(${JSON.stringify(MARK)}, pos)); return true; })()`);
      const focused = await js(`(() => { const el = ${focusCode}; const a = document.activeElement; return el ? (a === el || (el === document.body && (a === document.body || !a))) : null; })()`);
      if (focused === null) { done.push(name + ' (not shown, skipped)'); await js('document.activeElement && document.activeElement.blur(); window.__skripta.command("undo"); true'); continue; }
      if (!focused) { fails.push(name + ': could not focus'); await js('document.activeElement && document.activeElement.blur(); window.__skripta.command("undo"); true'); continue; }
      if (!(await has())) { fails.push(name + ': marker not inserted'); continue; }
      await press(false);
      const afterUndo = await has();
      const dbg = afterUndo ? await js("({ active: document.activeElement && (document.activeElement.id || document.activeElement.className || document.activeElement.tagName), trace: (window.__skriptaTrace || []).slice(-4) })") : null;
      await press(true);
      const afterRedo = await has();
      let afterCtrlY = null;
      if (!mac) { await press(false); await press(false, 'y'); afterCtrlY = await has(); }
      if (afterUndo || !afterRedo || afterCtrlY === false) fails.push(`${name}: undo ${!afterUndo}, redo ${afterRedo}` + (mac ? '' : `, Ctrl+Y ${afterCtrlY}`) + (dbg ? ' ' + JSON.stringify(dbg) : ''));
      else done.push(name);
      await js('document.activeElement && document.activeElement.blur(); window.__skripta.command("undo"); true');
    }
    // a text field keeps its own undo: the script is not touched
    await js('window.__skripta.setMode("script"); true');
    await wait(650);
    await js(`(() => { const v = window.__skripta.view; let pos = 0; v.state.doc.forEach((n, off) => { if (!pos && n.isTextblock && n.type.name === 'action') pos = off + n.nodeSize - 1; }); v.dispatch(v.state.tr.insertText(${JSON.stringify(MARK)}, pos)); window.__skripta.openFind(); document.getElementById('find-input').focus(); return true; })()`);
    await press(false);
    if (!(await has())) fails.push('find input: Cmd/Ctrl+Z undid the script');
    else done.push('find input keeps its own undo');
    await js('window.__skripta.closeFind(); document.activeElement && document.activeElement.blur(); window.__skripta.command("undo"); true');
    if (await has()) fails.push('cleanup left the marker');
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  }
  return { ok: !fails.length, report: 'undo/redo from ' + done.join(', ') + (fails.length ? ' -> FAIL ' + fails.join('; ') : '') };
}

// Damaged files are refused on every route (here: the command-line route, openPath, and File ▸ Open through the page
// with the Open dialog stubbed): a message with the file name, no window, the file unchanged, Open Recent unchanged.
// A valid .fdx still opens. Dialogs are stubbed (never shown).
async function openRefusedCheck({ openPath, docs, js, dir }) {
  const { dialog } = require('electron');
  const settingsMod = require('./settings');
  const fails = [];
  const d = fs.mkdtempSync(path.join(dir, 'refused-'));
  const files = {
    'trunc.fdx': '<?xml version="1.0"?>\n<FinalDraft DocumentType="Script" Version="5"><Content><Paragraph Type="Action"><Text>Half',
    'binary.fdx': Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x12, 0x99, 0x00, 0x01, 0x02]),
    'page.fdx': '<html><body>x</body></html>',
    'zero.fdx': '',
  };
  for (const [n, data] of Object.entries(files)) fs.writeFileSync(path.join(d, n), data);
  const valid = path.join(d, 'valid.fdx');
  fs.writeFileSync(valid, require('../shared/fdx').serialize(require('../shared/fountain').parse(fs.readFileSync(path.join(__dirname, '..', '..', 'samples', 'lonely-bot.fountain'), 'utf8'))));
  const origBox = dialog.showMessageBox;
  const origOpen = dialog.showOpenDialog;
  const boxes = [];
  dialog.showMessageBox = async (...args) => { const o = args.find(a => a && a.message); boxes.push(o); return { response: 0 }; };
  const recentBefore = JSON.stringify(settingsMod.load().recent || []);
  let shown = 0;
  try {
    for (const route of ['command line', 'File ▸ Open']) {
      for (const [n, data] of Object.entries(files)) {
        const f = path.join(d, n);
        const count = docs.size;
        boxes.length = 0;
        if (route === 'command line') await openPath(f);
        else {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
          await js("window.skripta.invoke('file', 'open')");
        }
        const box = boxes[0];
        const okMsg = box && box.message.includes(n) && box.detail && box.detail.includes(n) && !box.detail.includes(d) && !/[A-Z]{3,}:|\/Users|\/private/.test(box.detail);
        if (!okMsg) fails.push(`${route} ${n}: message ${JSON.stringify(box && { m: box.message, d: box.detail })}`);
        if (docs.size !== count || [...docs.values()].some(x => x.filePath === f)) fails.push(`${route} ${n}: a window opened`);
        if (!Buffer.from(typeof data === 'string' ? Buffer.from(data) : data).equals(fs.readFileSync(f))) fails.push(`${route} ${n}: file changed`);
        if (okMsg) shown++;
      }
    }
    if (JSON.stringify(settingsMod.load().recent || []) !== recentBefore) fails.push('Open Recent changed');
    // a valid Final Draft script opens (6 scenes) through the same route
    boxes.length = 0;
    const v = await openPath(valid);
    if (!v) fails.push('valid .fdx refused');
    else {
      await Promise.race([v.ready, wait(15000)]);
      let scenes = 0;
      for (let i = 0; i < 50 && !scenes; i++) { await wait(100); scenes = await v.win.webContents.executeJavaScript("window.__skripta && window.__skripta.isReady() ? window.__skripta.blocks().filter(b => b.type === 'scene').length : 0"); }
      if (scenes < 1) fails.push('valid .fdx opened without scenes');
      v.forceClose = true; v.win.close();
      await wait(300);
      if (boxes.length) fails.push('valid .fdx showed a message');
      else shown = `${shown} refusals with a message; valid .fdx opened (${scenes} scenes)`;
    }
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  } finally {
    dialog.showMessageBox = origBox;
    dialog.showOpenDialog = origOpen;
  }
  return { ok: !fails.length, report: 'refused files (truncated, binary, html, 0 bytes) via command line and File ▸ Open: ' + shown + (fails.length ? ' -> FAIL ' + fails.join('; ') : '') };
}

// A real drop of a file from outside onto the window: the DevTools protocol's drag events (dragEnter, dragOver, drop)
// go into this page only, never to the OS; the page gets a DataTransfer with real File objects, as from Finder /
// Explorer. The file must open in a window of its own (renderer drop handler -> preload openDropped -> main openPath).
async function dropOpenCheck({ wc, docs, dir }) {
  const fails = [];
  const errors = [];
  const onConsole = (e) => { if (e.level === 'error' || e.level === 3) errors.push(e.message); };
  const f = path.join(fs.mkdtempSync(path.join(dir, 'dropped-')), 'dropped.fountain');
  fs.writeFileSync(f, 'INT. DROPPED ROOM - DAY\n\nA file dropped on the window.\n');
  const real = fs.realpathSync(f);
  wc.on('console-message', onConsole);
  try {
    wc.debugger.attach('1.3');
    try {
      const [x, y] = await wc.executeJavaScript('[Math.round(innerWidth / 2), Math.round(innerHeight / 2)]');
      const data = { items: [], files: [f], dragOperationsMask: 1 }; // 1: copy
      for (const type of ['dragEnter', 'dragOver', 'drop']) await wc.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
    } finally { wc.debugger.detach(); }
    const find = () => [...docs.values()].find(d => d.filePath && !d.win.isDestroyed() && fs.realpathSync(d.filePath) === real);
    let d = null;
    for (let i = 0; i < 50 && !d; i++) { await wait(100); d = find(); }
    if (!d) fails.push('no window opened for the dropped file');
    else {
      await Promise.race([d.ready, wait(15000)]);
      let scenes = 0;
      for (let i = 0; i < 50 && !scenes; i++) { await wait(100); scenes = await d.win.webContents.executeJavaScript("window.__skripta && window.__skripta.isReady() ? window.__skripta.blocks().filter(b => b.type === 'scene').length : 0"); }
      if (scenes !== 1) fails.push(`the dropped file opened with ${scenes} scenes`);
      d.forceClose = true; d.win.close();
      await wait(300);
    }
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  } finally {
    wc.off('console-message', onConsole);
  }
  if (errors.length) fails.push('page errors ' + JSON.stringify(errors));
  return { ok: !fails.length, report: 'a dropped .fountain opened in its own window' + (fails.length ? ' -> FAIL ' + fails.join('; ') : '') };
}

// AI "Suggest summary" end to end against a local mock of the AI service (DOKUMENTI_AI_URL; never the real one):
// off by default, the consent dialog (Cancel sends nothing; Enable turns it on with its own install id), "Suggest
// summaries for empty scenes" writes the answers as summaries (marks Edited, one undo step per scene), never over an
// existing summary, per-card statuses (too short, declined), the request body, and closing the window cancels a
// request on its way. Everything through executeJavaScript in the app's own (transparent) window.
async function aiSummaryCheck({ openPath, dir }) {
  const http = require('http');
  const settings = require('./settings');
  const fails = [];
  const notes = [];
  const requests = [];
  let aborted = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      let j = {};
      try { j = JSON.parse(body); } catch (e) { /* none */ }
      requests.push({ url: req.url, body: j });
      res.on('close', () => { if (!res.writableFinished) aborted++; });
      const reply = (status, obj, ms = 0) => setTimeout(() => { if (res.destroyed) return; res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); }, ms);
      const h = j.scene && j.scene.heading;
      if (h === 'INT. KUHINJA - NOĆ') return reply(200, { ok: true, summary: 'Amra čeka Mujin poziv.\n\nTelefon ne zvoni.', remaining: 8, limit: 10 }, 150);
      if (h === 'EXT. STANICA - DAN') return reply(200, { ok: true, summary: 'Mujo propušta tramvaj.\u0007', remaining: 9, limit: 10 }, 50);
      if (h === 'INT. HODNIK - DAN') return reply(422, { ok: false, error: 'declined' });
      if (h === 'INT. SPORO - DAN') return reply(200, { ok: true, summary: 'Prekasno.' }, 4000);
      return reply(400, { ok: false, error: 'invalid', field: 'scene.heading' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const prevUrl = process.env.DOKUMENTI_AI_URL;
  process.env.DOKUMENTI_AI_URL = 'http://127.0.0.1:' + server.address().port;
  const file = path.join(dir, 'ai-summary.fountain');
  const long = 'Amra stoji kraj prozora i gleda niz ulicu, a čaj se hladi na stolu.';
  fs.writeFileSync(file, `EXT. STANICA - DAN\n\n${long}\n\nMUJO\nGdje je tramvaj?\n\nINT. KUHINJA - NOĆ\n\n${long}\n\nINT. SOBA - DAN\n\n= Već napisan sažetak.\n\n${long}\n\nINT. KRATKO - DAN\n\nTišina.\n\nINT. HODNIK - DAN\n\n${long}\n`);
  let doc = null;
  try {
    doc = await openPath(file);
    if (!doc) throw new Error('could not open the AI test script');
    await Promise.race([doc.ready, wait(15000)]);
    const js = code => doc.win.webContents.executeJavaScript(code);
    const until = async (code, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await js(code); if (v) return v; await wait(80); } return v; };
    if (settings.load().ai.enabled !== false) fails.push('AI suggestions not off by default');
    // off: the consent dialog; Cancel sends nothing
    js("window.__skripta.command('aiSuggestAllSummaries'); true");
    if (!(await until('window.__skripta.ai().consent'))) fails.push('no consent dialog while off');
    const consentText = await js("document.querySelector('#ai-consent p').textContent");
    if (!/Anthropic/.test(consentText) || !/The Dokumenti AI service does not store your scene text/.test(consentText) || !/Anthropic may keep them/.test(consentText)) fails.push('consent text: ' + consentText);
    await js("document.querySelector('#ai-consent button.cancel').click(); true");
    await wait(300);
    if (requests.length || settings.load().ai.enabled) fails.push('Cancel in the consent dialog: ' + JSON.stringify({ requests: requests.length, ai: settings.load().ai }));
    // Enable: turned on with a new install id of its own, then every empty scene is asked (not the one with a summary,
    // not the too short one)
    js("window.__skripta.command('aiSuggestAllSummaries'); true");
    if (!(await until('window.__skripta.ai().consent'))) fails.push('no consent dialog the second time');
    await js("document.querySelector('#ai-consent form').requestSubmit(); true");
    if (!(await until('window.__skripta.ai().busy'))) fails.push('no batch after Enable');
    const during = await js('window.__skripta.ai()');
    // the run line is in the Treatment tab's toolbar (selected: the command shows the Treatment view), inside the strip
    const runLine = await js("(() => { const r = document.getElementById('tr-ai-run'), o = document.getElementById('options'); return { tab: document.querySelector('#grouptabs [aria-selected=true]').dataset.group, inStrip: o.contains(r), shown: !r.hidden, right: r.getBoundingClientRect().right <= o.getBoundingClientRect().right + 0.5 }; })()");
    if (runLine.tab !== 'treatment' || !runLine.inStrip || !runLine.right) fails.push('run line: ' + JSON.stringify(runLine));
    if (!(await until('!window.__skripta.ai().busy', 10000))) fails.push('batch did not finish');
    const ai = settings.load().ai;
    const diag = settings.load().diagnostics;
    if (!ai.enabled || !/^[0-9a-f-]{36}$/.test(ai.installId || '') || ai.installId === diag.installId) fails.push('AI setting after Enable: ' + JSON.stringify(ai));
    const heads = requests.map(r => r.body.scene && r.body.scene.heading);
    if (JSON.stringify(heads.slice().sort()) !== JSON.stringify(['EXT. STANICA - DAN', 'INT. HODNIK - DAN', 'INT. KUHINJA - NOĆ'])) fails.push('asked for: ' + JSON.stringify(heads));
    const first = requests.find(r => r.body.scene && r.body.scene.heading === 'EXT. STANICA - DAN');
    if (!first || first.url !== '/summary' || first.body.app !== 'skripta' || first.body.installId !== ai.installId || first.body.locale !== 'en' || first.body.appVersion !== app.getVersion() ||
      first.body.scene.text !== `${long}\n\nMUJO\nGdje je tramvaj?`) fails.push('request body: ' + JSON.stringify(first));
    // the script sample (action and dialogue of the whole script, never headings, names or summaries): the same in every request
    const sample = [long, 'Gdje je tramvaj?', long, long, 'Tišina.', long].join('\n');
    if (requests.some(r => r.body.scriptSample !== sample)) fails.push('scriptSample: ' + JSON.stringify(requests.map(r => r.body.scriptSample)));
    if (requests.some(r => JSON.stringify(r.body).includes('Već napisan'))) fails.push('a summary was sent');
    const sums = await js('window.__skripta.summaries()');
    if (JSON.stringify(sums) !== JSON.stringify([['Mujo propušta tramvaj.'], ['Amra čeka Mujin poziv.', 'Telefon ne zvoni.'], ['Već napisan sažetak.'], [], []])) fails.push('summaries: ' + JSON.stringify(sums));
    const cards = await js('window.__skripta.treatmentCards()');
    if (cards[3].aiStatus !== 'Nothing to summarise' || cards[4].aiStatus !== "Couldn't summarise this scene" || !cards[4].suggest || cards[0].suggest || cards[2].suggest) fails.push('cards: ' + JSON.stringify(cards.map(c => [c.suggest, c.aiStatus])));
    if (!doc.dirty) fails.push('not marked Edited');
    notes.push(`batch ${during.total} scenes, ${heads.length} requests, allowance "${during.bar}"`);
    // undo: one scene's summary per step
    await js("document.activeElement && document.activeElement.blur(); window.__skripta.command('undo'); true");
    const afterUndo = await js('window.__skripta.summaries()');
    if (afterUndo.filter(s => s.length).length !== 2 || !afterUndo[2].length) fails.push('one undo step per scene: ' + JSON.stringify(afterUndo));
    await js("window.__skripta.command('redo'); true");
    // a request on its way when the window closes is cancelled
    await js("window.__skripta.setMode('script'); window.__skripta.goToBlock(window.__skripta.blocks().length - 1); true");
    await js(`(() => { const v = window.__skripta.view; const end = v.state.doc.content.size; v.dispatch(v.state.tr.insert(end, v.state.schema.nodes.scene.create(null, v.state.schema.text('INT. SPORO - DAN')))); return true; })()`);
    await js(`(() => { const v = window.__skripta.view; const end = v.state.doc.content.size; v.dispatch(v.state.tr.insert(end, v.state.schema.nodes.action.create(null, v.state.schema.text(${JSON.stringify(long)})))); return true; })()`);
    await js("window.__skripta.goToBlock(window.__skripta.blocks().length - 1); window.__skripta.command('aiSuggestSummary'); true");
    if (!(await until("window.__skripta.ai().busy"))) fails.push('single suggestion did not start');
    for (let i = 0; i < 40 && !requests.some(r => r.body.scene && r.body.scene.heading === 'INT. SPORO - DAN'); i++) await wait(50);
    doc.forceClose = true;
    doc.win.close();
    doc = null;
    for (let i = 0; i < 40 && !aborted; i++) await wait(50);
    if (!aborted) fails.push('closing the window did not cancel the request');
    notes.push(`window close cancelled ${aborted} request(s)`);
  } catch (e) {
    fails.push('exception: ' + (e && e.message));
  } finally {
    if (doc && !doc.win.isDestroyed()) { doc.forceClose = true; doc.win.close(); }
    if (prevUrl === undefined) delete process.env.DOKUMENTI_AI_URL; else process.env.DOKUMENTI_AI_URL = prevUrl;
    await new Promise(r => server.close(r));
    server.closeAllConnections && server.closeAllConnections();
  }
  return { ok: !fails.length, report: fails.length ? fails.join('; ') : notes.join('; ') };
}

// Empty untitled window reuse and closing a dirty untitled window (lifecycle.js). Dialogs are stubbed: the Save
// prompt answers through doc.smokeCloseAnswer, the Save dialog is cancelled, then a save that fails to write.
async function untitledCloseCheck({ createWindow, openPath, dir }) {
  const { dialog } = require('electron');
  const fails = [];
  const notes = [];
  const files = ['reuse-a.fountain', 'reuse-b.fountain'].map((f) => path.join(dir, f));
  for (const f of files) fs.writeFileSync(f, 'INT. ROOM - DAY\n\nA test.\n');
  const ready = async (d) => { await Promise.race([d.ready, wait(15000)]); for (let i = 0; i < 100; i++) { if (await d.win.webContents.executeJavaScript('!!(window.__skripta && window.__skripta.isReady())')) return true; await wait(100); } return false; };
  const ask = (d, code) => d.win.webContents.executeJavaScript(code);
  const until = async (fn, n = 50) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await wait(100); } return false; };
  const origSave = dialog.showSaveDialog;
  const origBox = dialog.showMessageBox;
  const boxes = [];
  const opened = [];
  try {
    // 1. a never-edited untitled window is replaced by the file opened next to it
    const u1 = createWindow();
    if (!(await ready(u1))) throw new Error('untitled window not ready');
    if (!(await ask(u1, 'window.__skripta.isPristine()'))) fails.push('fresh untitled not pristine');
    const a = await openPath(files[0]);
    opened.push(a);
    if (!(await until(() => u1.win.isDestroyed()))) fails.push('pristine untitled window was not replaced');
    else notes.push('pristine untitled replaced');
    // 2. an untitled window that was edited and undone (and one with only title page data) is kept
    const u2 = createWindow();
    if (!(await ready(u2))) throw new Error('second untitled window not ready');
    await ask(u2, "window.__skripta.view.dispatch(window.__skripta.view.state.tr.insertText('x')); window.__skripta.command('undo'); true");
    await until(() => u2.touched);
    const p2 = await ask(u2, 'window.__skripta.isPristine()');
    if (u2.dirty) fails.push('undo back to the empty script left the window marked dirty');
    if (p2 !== false || !u2.touched) fails.push(`edited+undone: pristine ${p2}, touched ${u2.touched}`);
    const b = await openPath(files[1]);
    opened.push(b);
    await wait(300);
    if (u2.win.isDestroyed()) fails.push('edited untitled window was replaced (data loss)');
    else notes.push('edited+undone untitled kept');
    // 3. dirty untitled (edited again): Save -> Save dialog cancelled -> stays open and dirty; Save -> write fails -> stays; Cancel -> stays
    await ask(u2, "window.__skripta.view.dispatch(window.__skripta.view.state.tr.insertText('kept')); true");
    if (!(await until(() => u2.dirty))) fails.push('edit did not mark the untitled window dirty');
    u2.smokeClosePrompt = true;
    dialog.showMessageBox = async (_w, opts) => { boxes.push(opts && opts.message); return { response: 0 }; };
    dialog.showSaveDialog = async () => ({ canceled: true });
    u2.smokeCloseAnswer = 0;
    u2.win.close();
    await until(() => (u2.closeLog || []).length >= 1);
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(dir, 'no-such-folder', 'x.fountain') });
    u2.win.close();
    await until(() => (u2.closeLog || []).length >= 2);
    u2.smokeCloseAnswer = 2;
    u2.win.close();
    await until(() => (u2.closeLog || []).length >= 3);
    await wait(200);
    const alive = !u2.win.isDestroyed();
    const stillDirty = alive && u2.dirty && (await ask(u2, 'window.__skripta.isDirty()'));
    if (!alive || !stillDirty || JSON.stringify(u2.closeLog) !== '["stay","stay","stay"]') fails.push(`dirty untitled: alive ${alive}, dirty ${stillDirty}, log ${JSON.stringify(u2.closeLog)}`);
    if (boxes.length !== 1) fails.push('failed write reported ' + boxes.length + ' time(s)');
    else notes.push('Save→cancelled dialog / failed write / Cancel keep the dirty untitled window open');
    // 4. Don't Save closes it
    u2.smokeCloseAnswer = 1;
    const closed = new Promise((r) => u2.win.once('closed', r));
    u2.win.close();
    await Promise.race([closed, wait(3000)]);
    if (!u2.win.isDestroyed()) fails.push("Don't Save did not close");
  } catch (e) {
    fails.push('exception ' + (e && e.message));
  } finally {
    dialog.showSaveDialog = origSave;
    dialog.showMessageBox = origBox;
    for (const d of opened) if (d && !d.win.isDestroyed()) { d.forceClose = true; d.win.close(); }
    for (const f of files) fs.rmSync(f, { force: true });
  }
  return { ok: !fails.length, report: notes.join(', ') + (fails.length ? ' -> FAIL ' + fails.join('; ') : '') };
}

// Hidden `--smoke-quit-host A B C` mode (driven by test/smoke.js with a temporary SKRIPTA_USER_DATA): the
// all-or-nothing quit. Dialog answers come from doc.smokeCloseAnswer (never a real dialog), edits are made through
// each page's own webContents. Round 1: A clean, B dirty -> Save, C dirty -> Cancel; app.quit() must leave all three
// open (B saved, C dirty). Round 2: B dirty again -> Save, C -> Don't Save; app.quit() must quit (exit 0).
async function runQuitHost({ files, openPath, applySettings }) {
  const fail = msg => { console.log('QUIT HOST FAIL: ' + msg); app.exit(1); };
  const timer = setTimeout(() => fail('timeout after 120s'), 120000);
  let focusGained = 0;
  app.on('browser-window-focus', () => { focusGained++; });
  try {
    applySettings({ language: 'en' });
    const list = [];
    for (const f of files) { const d = await openPath(f); if (!d) return fail('could not open ' + f); list.push(d); }
    for (const d of list) {
      await d.ready;
      for (let i = 0; i < 100 && !(await d.win.webContents.executeJavaScript('!!(window.__skripta && window.__skripta.isReady())')); i++) await wait(100);
    }
    const [docA, docB, docC] = list;
    const edit = async (d, text) => {
      await d.win.webContents.executeJavaScript(`(() => { const v = window.__skripta.view; v.dispatch(v.state.tr.insertText(${JSON.stringify(text)}, v.state.doc.content.size - 1)); return true; })()`);
      for (let i = 0; i < 40 && !d.dirty; i++) await wait(50);
      if (!d.dirty) throw new Error('edit did not mark ' + path.basename(d.filePath) + ' dirty');
    };
    // round 1
    await edit(docB, ' QUITMARK1');
    await edit(docC, ' DISCARDME');
    docB.smokeCloseAnswer = 0; // Save
    docC.smokeCloseAnswer = 2; // Cancel
    const log = [];
    const origLog = console.log;
    console.log = (...args) => { log.push(args.join(' ')); origLog(...args); };
    app.quit();
    for (let i = 0; i < 100 && !log.some(l => l.startsWith('QUIT RESOLVED')); i++) await wait(100);
    console.log = origLog;
    await wait(300);
    const alive = list.map(d => !d.win.isDestroyed());
    const r1 = { alive, bDirty: docB.dirty, cDirty: docC.dirty, aDirty: docA.dirty, bSaved: fs.readFileSync(docB.filePath, 'utf8').includes('QUITMARK1'), resolved: log.find(l => l.startsWith('QUIT RESOLVED')) || null };
    console.log('QUIT HOST ROUND1 ' + JSON.stringify(r1));
    if (!r1.resolved || alive.some(x => !x) || r1.bDirty || !r1.cDirty || !r1.bSaved) return fail('round 1: ' + JSON.stringify(r1));
    // round 2
    await edit(docB, ' QUITMARK2');
    docC.smokeCloseAnswer = 1; // Don't Save
    if (focusGained) return fail(`a test window became the key window ${focusGained} time(s)`);
    clearTimeout(timer);
    console.log('QUIT HOST ROUND2 quitting');
    setTimeout(() => fail('round 2: the app did not quit within 20 s'), 20000);
    app.quit();
  } catch (e) {
    fail('exception: ' + (e && e.stack || e));
  }
}

// Hidden `--smoke-saveall-host <files…>` mode (driven by test/smoke.js, always with a temporary
// SKRIPTA_USER_DATA profile, so it holds its own single-instance lock and never meets a user instance).
// Opens the files plus one untitled window, types SKRIPTA_SAVEALL_MARKER at the end of each through its
// own webContents, prints `SAVEALL HOST READY`, then waits for a `--save-all-and-quit` call to end it.
// SKRIPTA_SAVEALL_OBSCURE=hide|minimize hides or minimises the windows first (as during an install).
async function runSaveAllHost({ files, openPath, createWindow, applySettings }) {
  const fail = msg => { console.log('SAVEALL HOST FAIL: ' + msg); app.exit(1); };
  let focusGained = 0;
  app.on('browser-window-focus', () => { focusGained++; });
  const timer = setTimeout(() => fail('timeout after 120s'), 120000);
  try {
    applySettings({ language: 'en' });
    const marker = process.env.SKRIPTA_SAVEALL_MARKER || 'Save-all marker čćžšđ';
    const targets = [];
    for (const f of files) {
      const doc = await openPath(f);
      if (!doc) return fail('could not open ' + f);
      targets.push(doc);
    }
    targets.push(createWindow());
    for (const doc of targets) {
      await doc.ready;
      const wc = doc.win.webContents;
      await wc.executeJavaScript('window.__skripta.caretToEnd()');
      if (process.env.SKRIPTA_TRACE) await wc.executeJavaScript('window.__skriptaTrace = []; true');
      await waitFor(wc, 'window.__skripta.view.hasFocus()', `${doc.filePath || 'untitled'}: the script has no focus`);
      // Enter (a new element after the last one), and Enter again unless that is an action (an empty element
      // turns back into action), so the marker is typed as action text. Each step waits for its effect.
      // Enter until the caret is in an empty action at the end (after a transition: Enter makes a scene heading,
      // Enter on that empty heading turns it into action; in an untitled script the one empty heading turns into
      // action at once). Each Enter is fenced and its effect read back.
      const state = () => wc.executeJavaScript('(() => { const v = window.__skripta.view; const s = v.state.selection.$head; return { type: s.parent.type.name, empty: !s.parent.textContent, last: s.index(0) === v.state.doc.childCount - 1 }; })()');
      let st = await state();
      for (let k = 0; k < 3 && !(st.type === 'action' && st.empty && st.last); k++) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        await fence(wc, 'Enter');
        st = await state();
      }
      if (!(st.type === 'action' && st.empty && st.last)) throw new Error(`${doc.filePath || 'untitled'}: no empty action at the end after Enter: ${JSON.stringify(st)}`);
      await typeText(wc, marker);
      let ok = false;
      for (let i = 0; i < 40 && !ok; i++) { await wait(100); ok = doc.dirty && (await wc.executeJavaScript('window.__skripta.blocks().some(b => b.runs.some(r => r.text.includes(' + JSON.stringify(marker) + ')))')); }
      if (!ok) {
        const last = await wc.executeJavaScript('window.__skripta.blocks().slice(-3).map(b => b.type + ":" + b.runs.map(r => r.text).join(""))');
        const trace = process.env.SKRIPTA_TRACE ? await wc.executeJavaScript('window.__skriptaTrace') : null;
        return fail(`typing did not land in ${doc.filePath || 'untitled'} (dirty ${doc.dirty}); last elements: ${JSON.stringify(last)}` + (trace ? ' TRACE ' + JSON.stringify(trace) : ''));
      }
    }
    if (focusGained) return fail(`a test window became the key window ${focusGained} time(s)`);
    clearTimeout(timer);
    const mode = process.env.SKRIPTA_SAVEALL_OBSCURE;
    if (mode === 'hide') for (const d of targets) d.win.hide();
    if (mode === 'minimize') for (const d of targets) d.win.minimize();
    if (mode) await wait(1500);
    console.log('SAVEALL HOST READY ' + JSON.stringify(targets.map(d => d.filePath || 'untitled')));
  } catch (e) {
    fail('exception: ' + (e && e.stack || e));
  }
}

// Smoke run of a Mac App Store copy (npm run store:mac:sandbox-test). The file must come through LaunchServices, as from
// the Finder (a path on the command line is not granted in the sandbox):
//   open -n -g -W --stdout <log> --stderr <log> -a "dist/Skripta-mas-arm64/Skripta.app" <dir>/skripta-smoke-mas.fountain --args --smoke-test
// (a copy of sample.fountain; "skripta-smoke" keeps it off every recent list). It checks what the sandbox changes: the
// copy is sandboxed, the folder of an opened file is not writable (why Save writes in place), Save writes the file in
// place (same file, edit read back, no temporary file next to it), Export as PDF works, the updater is off, About names
// the Mac App Store, the AI service is not reachable from a test run, the file's access ends with its window. No input
// events at all (the edit goes in through the page's own editor API). The full smoke run needs local stub servers
// (incoming connections, not granted) and a second instance (--save-all-and-quit), which a Mac App Store copy does not
// have.
async function runMasSmoke({ files, openPath, docs, createWindow, about, updater, access, locked, saveAll, mas }) {
  const checks = [];
  const check = (name, ok, info = '') => { checks.push(`${name} ${ok ? 'ok' : 'FAIL'}${info !== '' ? ' (' + info + ')' : ''}`); return ok; };
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    const ok = checks.length > 0 && checks.every(c => !/ FAIL( |$)/.test(c));
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + 'Mac App Store copy: ' + checks.join('; '));
    const profile = app.getPath('userData');
    if (path.basename(profile).startsWith('skripta-smoke-profile-')) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
    app.exit(ok ? 0 : 1);
  };
  setTimeout(() => { check('finished in 120 s', false); finish(); }, 120000);
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(50); } return null; };
  try {
    const container = process.env.APP_SANDBOX_CONTAINER_ID || '';
    check('sandboxed', mas && (!!container || os.homedir().includes('/Library/Containers/')), container || os.homedir());
    check('no single-instance lock, no save-all', locked === false && saveAll === false);
    check('updater off', updater.menuItem() === null && updater.store === true);
    const source = require('./generated/about-main').installSource('en');
    check('About install source', source === 'Installed from the Mac App Store', source);
    check('AI service not reachable from a test run', !require('./ai').networkAllowed({ testMode: true, env: {} }));
    let doc = files[0] ? await openPath(files[0]) : null;
    if (!doc) doc = await until(() => [...docs.values()].find(d => d.filePath) || null, 5000); // open-file after 'ready'
    if (!check('open (Finder grant)', !!doc && !!doc.filePath, files[0] || 'no file came by open-file')) return finish();
    const input = doc.filePath;
    const wc = doc.win.webContents;
    const ready = await Promise.race([doc.ready, wait(30000).then(() => null)]);
    if (!check('editor ready', !!ready)) return finish();
    let sibling = 'created';
    const probe = path.join(path.dirname(input), `.skripta-smoke-mas-probe-${process.pid}`);
    try { fs.writeFileSync(probe, 'x'); fs.unlinkSync(probe); } catch (e) { sibling = e.code || String(e); }
    check('folder not writable', sibling === 'EPERM' || sibling === 'EACCES', sibling);
    const ino = fs.statSync(input).ino;
    const listing = () => fs.readdirSync(path.dirname(input)).filter(f => /\.skripta-\d+\.tmp$/.test(f)).length;
    let tmpBefore = null;
    try { tmpBefore = listing(); } catch (e) { tmpBefore = null; } // the folder may not even be listable
    // the edit: text at the end of the last block, through the page's own editor (no input events)
    await wc.executeJavaScript("(() => { const v = window.__skripta.view; v.dispatch(v.state.tr.insertText(' MASSMOKE', v.state.doc.content.size - 1)); return true; })()");
    await until(() => doc.dirty, 3000);
    const saved = await wc.executeJavaScript('window.__skripta.save(false)').catch(e => 'error: ' + e.message);
    let text = '';
    try { text = fs.readFileSync(input, 'utf8'); } catch (e) { text = 'unreadable: ' + e.message; }
    let tmpAfter = null;
    try { tmpAfter = listing(); } catch (e) { tmpAfter = null; }
    check('save in place', saved === true && /MASSMOKE/.test(text) && fs.statSync(input).ino === ino && !doc.dirty && tmpAfter === tmpBefore,
      `saved ${JSON.stringify(saved)}, edit ${/MASSMOKE/.test(text) ? 'read back' : 'missing'}, temporary files ${tmpBefore} -> ${tmpAfter}`);
    const pdf = path.join(app.getPath('temp'), `skripta-smoke-${process.pid}.pdf`);
    doc.smokePdfTarget = pdf;
    doc.lastPrint = null;
    wc.send('menu', 'exportPdf');
    await until(() => doc.lastPrint, 60000);
    let size = 0;
    try { size = fs.statSync(pdf).size; fs.unlinkSync(pdf); } catch (e) { /* missing */ }
    check('export as PDF', !!doc.lastPrint && doc.lastPrint.ok === true && size > 1000, size + ' bytes');
    const wcId = wc.id;
    createWindow(); // an untitled window, so the app keeps a window (as a user's session would)
    doc.forceClose = true;
    doc.win.close();
    await until(() => !docs.has(wcId), 5000);
    check('access released with the window', !docs.has(wcId) && access.count(doc) === 0);
  } catch (e) {
    check('no exception', false, e && e.message);
  }
  finish();
}

module.exports = { runQuitHost, runSmoke, runSaveAllHost, runMasSmoke };
