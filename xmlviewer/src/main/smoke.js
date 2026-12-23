'use strict';
// Hidden `--smoke-test <big.xml> <sample.xml> <bad.xml>` mode of the packaged app (driven by test/smoke.js).
// Everything goes into the app's own windows (webContents.sendInputEvent / executeJavaScript / copy()), never to the
// OS: the windows are transparent, ignore the mouse and are never focused (main.js). The clipboard is saved first and
// restored at the end. Steps:
//  1. open the ~5 MB file: open time, rows at depth 1; Expand All / Collapse All / depth 1–4 with real key events and
//     timed; the virtualised list keeps only the rows in view in the DOM;
//  2. search: ⌘F, typing, Return / ⌘G / ⇧⌘G, "N of M", highlights, filter = matches + ancestors; timed; Escape clears;
//  3. the status-bar path, Copy (the Edit menu's copy) of a value and of XML, ⌥⌘C path, the context menu's
//     Copy XML / Expand / Collapse Children (menu stubbed), the disclosure triangle, arrow keys, the column divider;
//  4. the sample (no attributes) with search active: light and dark screenshots; Bosnian and back; the malformed file shows its
//     reason and line; a missing file is refused; a file dropped on the window (DevTools protocol drag events) opens;
//     About, the report form and the updater (shared smoke checks against local stubs only).
// Prints `SMOKE DATA {json}` (timings) and one `SMOKE OK: …` / `SMOKE FAIL: …` line, then exits.
const { app, Menu, clipboard, ClipboardItem, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');
const xml = require('../shared/xml');
const tree = require('../shared/tree');

const wait = ms => new Promise(r => setTimeout(r, ms));
const MOD = process.platform === 'darwin' ? 'meta' : 'control';

async function fence(wc, what = '') {
  const before = await wc.executeJavaScript('window.__xvFence || 0');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'F24' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'F24' });
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if ((await wc.executeJavaScript('window.__xvFence || 0')) > before) return;
    await wait(5);
  }
  throw new Error('input fence timed out' + (what ? ' after ' + what : ''));
}

async function key(wc, keyCode, modifiers = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode.length === 1 && !modifiers.some(m => m === 'meta' || m === 'control')) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await fence(wc, keyCode);
}

async function typeText(wc, text) {
  for (const ch of text) {
    if (/^[a-z0-9 ]$/.test(ch)) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: ch });
      wc.sendInputEvent({ type: 'char', keyCode: ch });
      wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
    } else wc.sendInputEvent({ type: 'char', keyCode: ch });
  }
  await fence(wc, JSON.stringify(text));
}

async function waitFor(wc, code, error, ms = 5000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await wc.executeJavaScript(code); if (v) return v; await wait(20); }
  throw new Error(error + ' (last: ' + JSON.stringify(v) + ')');
}
// Real wheel input into the app's own window (never the OS): slow notches, then a fast burst with falling deltas like
// trackpad momentum. After every event, before the page gets another frame, the rows covering the viewport must already
// be in the DOM (the overscan covers what the compositor scrolls ahead); per notch only the rows that entered the
// rendered window may be rebuilt.
async function wheelCheck(wc, label) {
  const js = c => wc.executeJavaScript(c);
  const r = await js('(() => { const b = document.getElementById("tree").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()');
  await js('window.__xv.scrollTo(0)');
  await twoFrames(wc);
  const out = { label, notches: 0, burst: 0, uncovered: [], perNotch: [] };
  let sign = -1; // Electron: a negative deltaY scrolls down (checked on the first notch)
  const wheel = dy => wc.sendInputEvent({ type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: sign * dy, canScroll: true });
  const s0 = await js('window.__xv.renderStats()');
  let top = 0;
  for (let i = 0; i < 25; i++) {
    const before = await js('window.__xv.renderStats()');
    wheel(120);
    const cov = await js('window.__xv.coverage(0)');
    if (!cov.ok) out.uncovered.push({ phase: 'notch', i, ...cov });
    await twoFrames(wc);
    let now = await js('window.__xv.scrollTop()');
    if (i === 0 && now === 0) { sign = -sign; wheel(120); await twoFrames(wc); now = await js('window.__xv.scrollTop()'); }
    const after = await js('window.__xv.renderStats()');
    out.perNotch.push({ entered: Math.ceil(Math.abs(now - top) / 22) + 1, rebuilt: after.rebuilt - before.rebuilt });
    top = now;
    out.notches++;
  }
  // the burst: 60 events without waiting for frames, deltas falling like momentum
  for (let i = 0; i < 60; i++) {
    wheel(Math.max(8, Math.round(400 * Math.pow(0.95, i))));
    const cov = await js('window.__xv.coverage(0)');
    if (!cov.ok) out.uncovered.push({ phase: 'burst', i, ...cov });
    out.burst++;
  }
  await twoFrames(wc);
  const cov = await js('window.__xv.coverage(2)');
  if (!cov.ok) out.uncovered.push({ phase: 'after burst', ...cov });
  const s1 = await js('window.__xv.renderStats()');
  out.scrolledTo = await js('window.__xv.scrollTop()');
  out.renders = s1.renders - s0.renders;
  out.skippedRenders = s1.skipped - s0.skipped;
  out.rebuiltTotal = s1.rebuilt - s0.rebuilt;
  out.windowRows = await js('window.__xv.domRowCount()');
  return out;
}

// A real drop of files from outside onto the window: the DevTools protocol's drag events (dragEnter, dragOver, drop)
// go into this page only, never to the OS; the page gets a DataTransfer with real File objects, as from Finder / Explorer.
// Returns the page's console errors meanwhile.
async function dropFiles(wc, files) {
  const errors = [];
  const onConsole = (e) => { if (e.level === 'error' || e.level === 3) errors.push(e.message); };
  wc.on('console-message', onConsole);
  wc.debugger.attach('1.3');
  try {
    const [x, y] = await wc.executeJavaScript('[Math.round(innerWidth / 2), Math.round(innerHeight / 2)]');
    const data = { items: [], files, dragOperationsMask: 1 }; // 1: copy
    for (const type of ['dragEnter', 'dragOver', 'drop']) await wc.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
    await wait(300);
  } finally {
    wc.debugger.detach();
    wc.off('console-message', onConsole);
  }
  return errors;
}

const twoFrames = wc => wc.executeJavaScript('new Promise(r => { const t = setTimeout(() => r(false), 2000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(true); })); })');

// the clipboard as it was (every item, every type, as Blobs), put back at the end. Electron 45 has the asynchronous
// W3C-style clipboard: read() -> ClipboardItem[], write(ClipboardItem[]).
async function saveClipboard() {
  const items = await clipboard.read();
  const saved = [];
  for (const item of items) {
    const parts = {};
    for (const type of item.types) { try { parts[type] = await item.getType(type); } catch (e) { /* a type that cannot be read back */ } }
    if (Object.keys(parts).length) saved.push(parts);
  }
  return saved;
}
async function restoreClipboard(saved) {
  if (!saved.length) { clipboard.clear(); return; }
  await clipboard.write(saved.map(parts => new ClipboardItem(parts)));
}
const readText = () => clipboard.readText();
const writeText = t => clipboard.writeText(t);

async function runSmoke({ files, openPath, docs, applySettings, about, support, updater }) {
  const fails = [];
  const notes = {};
  const data = { timings: {} };
  const check = (name, ok, detail) => {
    if (!ok) fails.push(name + (detail !== undefined ? ': ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' (' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ')' : ''}`);
  };
  let focusGained = 0;
  app.on('browser-window-focus', () => { focusGained++; });
  const shots = process.env.XMLVIEWER_SMOKE_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const shot = async (wc, name) => { if (!shots) return null; await twoFrames(wc); await wait(250); const f = path.join(shots, name + '.png'); fs.writeFileSync(f, (await wc.capturePage()).toPNG()); return f; };
  let clip = null;
  let finished = false;
  const finish = async (ok, msg) => {
    if (finished) return;
    finished = true;
    if (clip) {
      try {
        await restoreClipboard(clip);
        const back = await saveClipboard();
        data.clipboardRestored = JSON.stringify(back.map(p => Object.keys(p).sort())) === JSON.stringify(clip.map(p => Object.keys(p).sort()));
      } catch (e) { console.error('clipboard restore failed: ' + e.message); data.clipboardRestored = false; }
    }
    try { nativeTheme.themeSource = 'system'; } catch (e) { /* ignore */ }
    console.log('SMOKE DATA ' + JSON.stringify(data));
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + msg);
    app.exit(ok ? 0 : 1);
  };
  const step = async (name, fn) => { try { await fn(); } catch (e) { check(name + ' (exception)', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)); } };

  const limit = Number(process.env.XMLVIEWER_SMOKE_TIMEOUT_MS) || 240000;
  setTimeout(() => finish(false, `timeout after ${limit / 1000}s; so far: ` + JSON.stringify(fails)), limit);
  try {
    clip = await saveClipboard();
    data.clipboardSaved = clip.map(p => Object.keys(p));
    applySettings({ language: 'en' });
    const [bigFile, sampleFile, badFile, xsdFile, bigAttrsFile] = files;
    if (!bigFile || !sampleFile || !badFile || !xsdFile || !bigAttrsFile) return finish(false, 'usage: --smoke-test <big.xml> <sample.xml> <bad.xml> <schema.xsd> <big-with-attributes.xml>');
    // expectations from the same parser, in this process
    const em = xml.parse(fs.readFileSync(bigFile));
    const expect = {
      nodes: em.count,
      depth: [1, 2, 3, 4].map(d => tree.visibleRows(em, tree.expandToDepth(em, tree.collapsedState(em), d)).length),
    };
    data.file = { bytes: fs.statSync(bigFile).size, nodes: em.count };

    // ---------------------------------------------------------------- 1. open the big file
    const doc = await openPath(bigFile);
    if (!doc) return finish(false, 'could not open ' + bigFile);
    const report = await Promise.race([doc.ready, wait(30000).then(() => null)]);
    if (!report) return finish(false, 'the window did not report ready within 30 s');
    const wc = doc.win.webContents;
    const js = code => wc.executeJavaScript(code);
    const state = () => js('window.__xv.state()');
    data.timings.openMs = report.openMs;
    data.timings.parseMs = Math.round(report.parseMs);
    data.timings.decodeMs = Math.round(report.decodeMs);
    data.open = report;
    check('open: the 5 MB file parsed in the worker', report.worker === true && report.nodes === expect.nodes, report);
    check('open: < 2 s from opening to the first rows painted', report.openMs < 2000, report.openMs + ' ms');
    let s = await state();
    check('open: depth 1 (the root and its children), nothing selected, path placeholder', s.rows === expect.depth[0] && !s.selected && /Select a row/.test(s.path), s);
    const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
    const cols0 = await js('window.__xv.columns()');
    check('a file with attributes: Element | Value | Attributes, 40 % / 25 % / 35 % at first, header in line with the rows',
      cols0.showAttrs && cols0.withAttrsClass && near(cols0.cellName, 0.4 * cols0.rowsWidth, 3) && near(cols0.cellAttr, 0.35 * cols0.rowsWidth, 3) &&
      near(cols0.headName, cols0.cellName) && near(cols0.headAttr, cols0.cellAttr) && cols0.cellValue >= 120, cols0);
    const dom0 = await js('window.__xv.domRowCount()');
    const inView = await js('Math.ceil(document.getElementById("tree").clientHeight / 22) + 1');
    check('virtualised: only the rows in view (+ one viewport above and below) are in the DOM', dom0 > 10 && dom0 <= 3 * inView + 4, { dom0, inView });

    await step('expand / collapse / depth', async () => {
      // with real key events into the page (⌘E, ⇧⌘E, ⌘1…⌘4); the tree has focus
      await js('window.__xv.focusTree()');
      await key(wc, 'e', [MOD]);
      await twoFrames(wc);
      s = await state();
      check('⌘E Expand All: every node is a row', s.rows === expect.nodes, s.rows);
      const dom = await js('window.__xv.domRowCount()');
      check('Expand All: still only the rows in view (+ one viewport above and below) in the DOM', dom <= 3 * inView + 4, dom);
      await key(wc, 'E', [MOD, 'shift']);
      s = await state();
      check('⇧⌘E Collapse All: the root alone', s.rows === 1, s.rows);
      for (const d of [1, 2, 3, 4]) {
        await key(wc, String(d), [MOD]);
        s = await state();
        check(`⌘${d} expand to depth ${d}`, s.rows === expect.depth[d - 1], `${s.rows} vs ${expect.depth[d - 1]}`);
      }
      // timings (command + two painted frames), each from a collapsed tree
      for (const [name, cmd] of [['expandAllMs', 'expandAll'], ['depth2Ms', 'depth2'], ['depth3Ms', 'depth3'], ['depth4Ms', 'depth4'], ['collapseAllMs', 'collapseAll']]) {
        if (cmd !== 'collapseAll') await js('window.__xv.command("collapseAll")');
        else await js('window.__xv.command("expandAll")');
        data.timings[name] = Math.round(await js(`window.__xv.timed(${JSON.stringify(cmd)})`));
      }
      check('Expand All < 1 s', data.timings.expandAllMs < 1000, data.timings.expandAllMs + ' ms');
      // scrolling through the expanded tree: the rows in view follow
      await js('window.__xv.command("expandAll")');
      const y = await js('window.__xv.scrollTo(1000000)');
      await twoFrames(wc);
      const rr = await js('window.__xv.renderedRows()');
      check('scrolled far down: the rendered rows are the ones at that position', y > 900000 && rr.length > 10 && rr[0].node > 40000, { y, first: rr[0] && rr[0].node });
      // wheel scrolling through the expanded 5 MB tree (two columns)
      const wb = await wheelCheck(wc, '5 MB file, expanded');
      data.wheelBig = { ...wb, perNotch: wb.perNotch.slice(0, 8), uncovered: wb.uncovered.slice(0, 3) };
      const over = wb.perNotch.filter(p => p.rebuilt > p.entered + 2);
      check('wheel: the viewport is covered after every wheel event, before the next frame (25 notches + a 60-event burst)', wb.uncovered.length === 0 && wb.scrolledTo > 2000, { uncovered: wb.uncovered.slice(0, 3), scrolledTo: wb.scrolledTo });
      check('wheel: a notch rebuilds only the rows that entered, not the whole window', over.length === 0 && wb.perNotch.some(p => p.rebuilt > 0), { over: over.slice(0, 5), sample: wb.perNotch.slice(0, 5), windowRows: wb.windowRows });
      await js('window.__xv.scrollTo(0); window.__xv.command("depth1")');
    });

    await step('search', async () => {
      // the first search builds the search index: timed separately
      data.timings.firstSearchMs = Math.round(await js('window.__xv.timed("search", "primjerić")'));
      const sx = await state();
      const want = tree.search(em, 'primjerić');
      check('search: matches = the parser\'s own count', sx.matches === want.matches.length && sx.filtering, { got: sx.matches, want: want.matches.length });
      check('search < 1 s (first, with the index)', data.timings.firstSearchMs < 1000, data.timings.firstSearchMs + ' ms');
      data.timings.searchMs = Math.round(await js('window.__xv.timed("search", "empresa 1")'));
      check('search < 1 s (again)', data.timings.searchMs < 1000, data.timings.searchMs + ' ms');
      // a term that is only in an attribute value: the highlight is in the Attributes cell
      await js('window.__xv.timed("search", "seq=\\"1900\\"")');
      const sa = await state();
      const hitRow = (await js('window.__xv.renderedRows()')).find(r => r.attrMarks > 0);
      check('search in attribute values: one match, highlighted in the Attributes cell (not the value)', sa.matches === 1 && hitRow && hitRow.valueMarks === 0 && hitRow.attrs === 'ga:seq="1900"', { matches: sa.matches, hitRow });
      data.timings.clearSearchMs = Math.round(await js('window.__xv.timed("search", "")'));
      // ⌘F, then typing (with a non-ASCII letter), as the user does
      await key(wc, 'f', [MOD]);
      s = await state();
      check('⌘F focuses the search field', s.focus === 'search', s.focus);
      await typeText(wc, 'primjerić');
      await waitFor(wc, 'window.__xv.state().filtering', 'typing did not start the search', 3000);
      s = await state();
      const rows = tree.visibleRows(em, new Uint8Array(em.count).fill(1), want.inFilter).length;
      check('typed search: filter to matches + ancestors (+ the matches\' subtrees)', s.matches === want.matches.length && s.rows === rows, { matches: s.matches, rows: s.rows, want: rows });
      check('typed search: the first match selected, "1 of N matches" in the status bar', s.matchIndex === 0 && s.status.startsWith(`1 of ${want.matches.length.toLocaleString('en')} matches`) && s.selected === tree.path(em, want.matches[0]), s);
      const rr = await js('window.__xv.renderedRows()');
      check('typed search: the matches are highlighted', rr.filter(r => r.marks > 0).length >= 3, rr.slice(0, 6));
      await key(wc, 'Enter');
      s = await state();
      check('Return: next match', s.matchIndex === 1 && s.selected === tree.path(em, want.matches[1]), s.matchIndex);
      await key(wc, 'g', [MOD]);
      s = await state();
      check('⌘G: next match', s.matchIndex === 2, s.matchIndex);
      await key(wc, 'G', [MOD, 'shift']);
      s = await state();
      check('⇧⌘G: previous match', s.matchIndex === 1, s.matchIndex);
      await key(wc, 'Enter', ['shift']);
      await key(wc, 'Enter', ['shift']);
      s = await state();
      check('⇧Return twice from the second: wraps to the last match', s.matchIndex === want.matches.length - 1, s.matchIndex);
      const sel = s.selected;
      await key(wc, 'Escape');
      s = await state();
      check('Escape clears the search: depth 1 again, the selection kept and shown', !s.filtering && s.selected === sel && s.rows > expect.depth[0], s);
      await js('window.__xv.timed("search", "zzzz-nothing")');
      s = await state();
      check('no matches: "No matches", no rows', s.status === 'No matches' && s.rows === 0, s);
      // the filtered list is shorter than the pool of row elements: the spare ones are not painted (stale rows showed once)
      const stale = await js(`[...document.querySelectorAll('#tree-rows .row')].filter(r => r.hidden && getComputedStyle(r).display !== 'none').length + ' of ' + document.querySelectorAll('#tree-rows .row[hidden]').length`);
      check('no matches: the spare row elements past the shorter list are not painted', /^0 of [1-9]/.test(stale), stale);
      await js('window.__xv.timed("search", "")');
    });

    await step('path, copy, context menu, mouse, keys', async () => {
      const target = '/report/transaction[3]/t_to/to_account/t_entity/name';
      check('select a deep node', await js(`window.__xv.selectPath(${JSON.stringify(target)})`));
      s = await state();
      check('status bar path /report/transaction[3]/t_to/to_account/t_entity/name', s.path === target, s.path);
      await js('window.__xv.focusTree()');
      await writeText('before');
      wc.copy(); // what Edit ▸ Copy (⌘C) does
      await wait(150);
      check('Copy (⌘C) of a leaf: its value', (await readText()) === 'Example Company 3 & Sons Ltd', (await readText()));
      await key(wc, 'c', [MOD, process.platform === 'darwin' ? 'alt' : 'shift']);
      await wait(150);
      check('⌥⌘C copies the path', (await readText()) === target, (await readText()));
      const tTo = '/report/transaction[3]/t_to';
      await js(`window.__xv.selectPath(${JSON.stringify(tTo)})`);
      wc.copy();
      await wait(150);
      const tToNode = (() => { for (let i = 0; i < em.count; i++) if (tree.path(em, i) === tTo) return i; return -1; })();
      check('Copy of an element with children: its pretty-printed XML', (await readText()) === tree.toXml(em, tToNode) && (await readText()).startsWith('<t_to>\n    <to_funds_code>6</to_funds_code>'), (await readText()).slice(0, 80));
      // the context menu (stubbed: answers with a command), opened by a real right-click on the row
      const rect = async p => js(`(() => { window.__xv.selectPath(${JSON.stringify(p)}); const sel = document.querySelector('#tree-rows .row.sel'); if (!sel) return null; const r = sel.getBoundingClientRect(); const tw = sel.querySelector('.tw').getBoundingClientRect(); return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2), twx: Math.round(tw.left + tw.width / 2), twy: Math.round(tw.top + tw.height / 2) }; })()`);
      const menus = [];
      let answer = 'copyXml';
      const menuEnabled = [];
      doc.smokeContextMenu = (items) => { menus.push(items.map(i => i.label || i.type)); menuEnabled.push(Object.fromEntries(items.filter(i => i.id).map(i => [i.id, i.enabled !== false]))); return answer; };
      const rightClick = async (p) => {
        const r = await rect(p);
        wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'right', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'right', clickCount: 1 });
        await fence(wc, 'right click');
        await wait(200);
      };
      await writeText('before');
      await rightClick('/report/transaction[2]/t_from_my_client/from_account');
      check('context menu: Copy Value, Copy XML, Copy Path, Copy Attributes (disabled: no attributes), Expand / Collapse Children', JSON.stringify(menus[0]) === JSON.stringify(['Copy Value', 'Copy XML', 'Copy Path', 'Copy Attributes', 'separator', 'Expand Children', 'Collapse Children']) && menuEnabled[0].copyAttributes === false, { menu: menus[0], enabled: menuEnabled[0] });
      check('context menu ▸ Copy XML', (await readText()).startsWith('<from_account>\n    <institution_name>Example Bank</institution_name>'), (await readText()).slice(0, 60));
      // from depth 1 (the selected row stays revealed: its ancestors' rows are already open, so compare the result only)
      await js('window.__xv.command("depth1")');
      const before = (await state()).rows;
      answer = 'expandChildren';
      await rightClick('/report/transaction[2]');
      const txNode = tree.children(em, 0).filter(i => em.name[i] === 'transaction')[1];
      const afterExpand = (await state()).rows;
      check('context menu ▸ Expand Children opens the whole subtree', afterExpand === expect.depth[0] + em.size[txNode] - 1, // depth 1 + every descendant of the row
      { before, afterExpand, subtree: em.size[txNode] });
      answer = 'collapseChildren';
      await rightClick('/report/transaction[2]');
      check('context menu ▸ Collapse Children', (await state()).rows === expect.depth[0], (await state()).rows);
      answer = 'copyPath';
      await rightClick('/report/transaction[2]');
      check('context menu ▸ Copy Path', (await readText()) === '/report/transaction[2]', (await readText()));
      answer = 'copyAttributes';
      await rightClick('/report/transaction[2]');
      check('context menu ▸ Copy Attributes (enabled on a node with attributes): name="value" per line', menuEnabled[menuEnabled.length - 1].copyAttributes === true && (await readText()) === tree.attributeLines(em, txNode) && (await readText()) === 'ga:seq="2"', await readText());
      doc.smokeContextMenu = null;
      // the disclosure triangle (a real click) and the keyboard
      const r = await rect('/report/transaction[4]');
      wc.sendInputEvent({ type: 'mouseDown', x: r.twx, y: r.twy, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: r.twx, y: r.twy, button: 'left', clickCount: 1 });
      await fence(wc, 'click');
      const txKids = tree.children(em, tree.children(em, 0).filter(i => em.name[i] === 'transaction')[3]).length;
      s = await state();
      check('click on the triangle opens the row', s.rows === expect.depth[0] + txKids, { rows: s.rows, want: expect.depth[0] + txKids });
      await js('window.__xv.focusTree()');
      await key(wc, 'Down');
      s = await state();
      check('↓ moves to the first child', s.selected === '/report/transaction[4]/transactionnumber', s.selected);
      await key(wc, 'Left');
      s = await state();
      check('← on a leaf goes to the parent', s.selected === '/report/transaction[4]', s.selected);
      await key(wc, 'Left');
      s = await state();
      check('← on an open row closes it', s.rows === expect.depth[0], s.rows);
      await key(wc, 'Right');
      await key(wc, 'Right');
      s = await state();
      check('→ opens, → again goes to the first child', s.selected === '/report/transaction[4]/transactionnumber', s.selected);
      const tip = (await js('window.__xv.renderedRows()')).find(x => x.tip);
      check('long values: the full text in the tooltip', !tip || tip.tip.length > 40, tip);
      // the column divider, dragged with the mouse
      const col0 = await js('window.__xv.nameColumn()');
      const d = await js(`(() => { const r = document.getElementById('col-resize').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      wc.sendInputEvent({ type: 'mouseDown', x: d.x, y: d.y, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 5; k++) wc.sendInputEvent({ type: 'mouseMove', x: d.x + k * 20, y: d.y, button: 'left' });
      wc.sendInputEvent({ type: 'mouseUp', x: d.x + 100, y: d.y, button: 'left', clickCount: 1 });
      await fence(wc, 'drag');
      await wait(200);
      const col1 = await js('window.__xv.nameColumn()');
      const W = (await js('window.__xv.columns()')).rowsWidth;
      const saved1 = require('./settings').load().attrColumns;
      check('the Element / Value divider drags (three columns: the Element share is kept in Settings)', Math.abs(col1 - col0 - 100) <= 2 && Math.abs(saved1.name - col1 / W) < 0.003, { col0, col1, W, saved: saved1 });
      // the Value / Attributes divider, dragged 40 px to the left: Attributes 40 px wider, Element unchanged (Value keeps >= 120 px:
      // Element back to 40 % first, so Value has room in a narrow window)
      await js(`window.__xv.setNameColumn(${Math.round(0.4 * W)})`);
      const a0 = await js('window.__xv.columns()');
      const d2 = await js(`(() => { const r = document.getElementById('col-resize-attr').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      wc.sendInputEvent({ type: 'mouseDown', x: d2.x, y: d2.y, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 2; k++) wc.sendInputEvent({ type: 'mouseMove', x: d2.x - k * 20, y: d2.y, button: 'left' });
      wc.sendInputEvent({ type: 'mouseUp', x: d2.x - 40, y: d2.y, button: 'left', clickCount: 1 });
      await fence(wc, 'drag 2');
      await waitFor(wc, `window.__xv.columns().columnSaves > ${a0.columnSaves}`, 'the drag was not saved', 2000).catch(() => null);
      await wait(200);
      const a1 = await js('window.__xv.columns()');
      const saved2 = require('./settings').load().attrColumns;
      check('the Value / Attributes divider drags (the Attributes share is kept in Settings), header and rows stay in line', Math.abs(a1.cellAttr - a0.cellAttr - 40) <= 2 && a1.cellName === a0.cellName && Math.abs(saved2.attrs - a1.cellAttr / W) < 0.003 && Math.abs(a1.headAttr - a1.cellAttr) <= 2, { a0, a1, saved2 });
      require('./settings').update({ attrColumns: { name: 0.4, attrs: 0.35 } });
    });

    // ---------------------------------------------------------------- 4. the real sample: screenshots, languages
    await step('sample, appearance, languages', async () => {
      const sdoc = await openPath(sampleFile);
      const sr = await Promise.race([sdoc.ready, wait(15000).then(() => null)]);
      check('the sample opens in a second window', sr && sr.nodes > 100 && docs.size >= 2, sr);
      const swc = sdoc.win.webContents;
      const sjs = code => swc.executeJavaScript(code);
      const term = process.env.XMLVIEWER_SMOKE_SAMPLE_TERM || 'item991'; // a word in the sample (test/smoke.js sets it)
      await sjs(`window.__xv.command("depth3"); document.getElementById("search").value = ${JSON.stringify(term)}; window.__xv.timed("search", ${JSON.stringify(term)})`);
      await sjs('window.__xv.focusTree()');
      let st = await sjs('window.__xv.state()');
      check('sample: search active', st.filtering && st.matches > 0, st);
      const sc = await sjs('window.__xv.columns()');
      const sRows = await sjs('window.__xv.renderedRows()');
      check('a file without attributes: two columns as before (no Attributes header, cells or divider)', !sc.showAttrs && !sc.withAttrsClass && sc.headAttr === 0 && sc.cellAttr === 0 && sRows.every(r => r.attrs === null) &&
        (await sjs('getComputedStyle(document.getElementById("col-resize-attr")).display')) === 'none' && near(sc.cellName, 420), sc);
      nativeTheme.themeSource = 'light'; // the system may be in dark mode (the Windows PC is)
      await waitFor(swc, 'document.documentElement.dataset.theme === "light"', 'light theme not applied');
      const look = await sjs(`(() => { const r = window.__xv.renderedRows(); const leaf = r.find(x => x.value); const att = r.find(x => x.attrColor); return { theme: document.documentElement.dataset.theme, app: document.documentElement.dataset.app, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), mono: leaf && leaf.mono, bg: getComputedStyle(document.getElementById('tree')).backgroundColor }; })()`);
      check('the Dokumenti look with the XML Prikaz accent; values in a monospaced font', look.theme === 'light' && look.app === 'xmlviewer' && /var\(--xmlviewer\)|#0369a1/.test(look.accent) && /mono|Menlo|Consolas|SF Mono/i.test(look.mono || ''), look);
      notes.light = await shot(swc, 'xmlviewer-light-search');
      nativeTheme.themeSource = 'dark';
      await waitFor(swc, 'document.documentElement.dataset.theme === "dark"', 'dark theme not applied');
      const darkBg = await sjs('getComputedStyle(document.getElementById("tree")).backgroundColor');
      check('dark mode follows the system appearance (tokens\' dark set)', darkBg !== look.bg && /rgb\(17, 23, 35\)/.test(darkBg), { light: look.bg, dark: darkBg });
      notes.dark = await shot(swc, 'xmlviewer-dark-search');
      nativeTheme.themeSource = 'system';
      // Bosnian and back
      applySettings({ language: 'bs' });
      await waitFor(swc, 'window.__xv.state().language === "bs"', 'Bosnian not applied');
      st = await sjs('window.__xv.state()');
      const bsLabels = await sjs(`[document.getElementById('filebtn').textContent.trim(), document.querySelector('.tree-head .col-value').textContent, document.getElementById('search').placeholder]`);
      check('Bosnian: the Attributes header is "Atributi"', (await sjs('document.querySelector(".tree-head .col-attr").textContent')) === 'Atributi');
      check('Bosnian: menus, columns, search and status', /pogodaka/.test(st.status) && bsLabels[0] === 'Datoteka' && bsLabels[1] === 'Vrijednost' && /Filtriraj/.test(bsLabels[2]), { status: st.status, bsLabels });
      const fileMenu = Menu.getApplicationMenu().getMenuItemById('file');
      check('Bosnian native menu', fileMenu && fileMenu.label === 'Datoteka', fileMenu && fileMenu.label);
      notes.bs = await shot(swc, 'xmlviewer-bs');
      applySettings({ language: 'en' });
      await waitFor(swc, 'window.__xv.state().language === "en"', 'English not applied');
      // the Help tab
      await sjs('document.getElementById("tab-help").click()');
      const help = await sjs(`[...document.querySelectorAll('#options .dk-labelbtn')].map(b => b.textContent.trim())`);
      check('Help tab: report, feature, updates, about', JSON.stringify(help) === JSON.stringify(['Report a problem', 'Request a feature', 'Check for updates…', 'About XML Prikaz']), help);
      await sjs('document.getElementById("tab-home").click()');
      sdoc.win.close();
    });

    await step('the schema (attributes)', async () => {
      const xdoc = await openPath(xsdFile);
      const xr = await Promise.race([xdoc.ready, wait(15000).then(() => null)]);
      const xm = xml.parse(fs.readFileSync(xsdFile));
      check('the schema opens', xr && xr.nodes === xm.count, xr);
      const xwc = xdoc.win.webContents;
      const xjs = code => xwc.executeJavaScript(code);
      await xjs('window.__xv.command("depth3"); window.__xv.focusTree()');
      const c = await xjs('window.__xv.columns()');
      check('schema: the Attributes column is shown', c.showAttrs && c.headAttr > 100 && Math.abs(c.headAttr - c.cellAttr) <= 2, c);
      // the fourth element of the root element's sequence (expected text from the parser; it must have minOccurs="0")
      const target = process.env.XMLVIEWER_SMOKE_XSD_PATH || '/xs:schema/xs:element/xs:complexType/xs:sequence/xs:element[4]';
      let tn = -1;
      for (let i = 0; i < xm.count; i++) if (tree.path(xm, i) === target) { tn = i; break; }
      const wantAttrs = tn >= 0 ? tree.attributeText(xm, tn) : null;
      await xjs(`window.__xv.selectPath(${JSON.stringify(target)})`);
      const row = (await xjs('window.__xv.renderedRows()')).find(r => r.sel);
      check(`schema: ${target} shows ${wantAttrs}`, row && wantAttrs && /^name="[^"]+"  .*minOccurs="0"/.test(wantAttrs) && row.attrs === wantAttrs && row.name === 'xs:element', { row, wantAttrs });
      check('schema: the tooltip lists the attributes one per line', row && row.attrTip === tree.attributeLines(xm, tn) && row.attrTip.split('\n').length === tree.attrCount(xm, tn), row && row.attrTip);
      check('schema: attribute names dimmed, values in the text colour, monospaced', row && row.attrNameColor !== row.attrValueColor && row.attrMono === row.mono, row && { n: row.attrNameColor, v: row.attrValueColor, mono: row.attrMono });
      const root = (await xjs('window.__xv.renderedRows()')).find(r => r.node === 0);
      check('schema: namespace declarations are listed like any attribute, in document order', root && root.attrs === tree.attributeText(xm, 0) && root.attrs.startsWith('xmlns:xs="http://www.w3.org/2001/XMLSchema"  xmlns:'), root && root.attrs.slice(0, 80));
      // the screenshots: depth 3 with the root selected, light and dark, then a search for minOccurs
      await xjs('window.__xv.selectRow(0); window.__xv.scrollTo(0)');
      nativeTheme.themeSource = 'light';
      await waitFor(xwc, 'document.documentElement.dataset.theme === "light"', 'light theme not applied');
      notes.attrsLight = await shot(xwc, 'xmlviewer-attrs-light');
      nativeTheme.themeSource = 'dark';
      await waitFor(xwc, 'document.documentElement.dataset.theme === "dark"', 'dark theme not applied');
      notes.attrsDark = await shot(xwc, 'xmlviewer-attrs-dark');
      nativeTheme.themeSource = 'light';
      await waitFor(xwc, 'document.documentElement.dataset.theme === "light"', 'light theme not applied');
      await xjs('document.getElementById("search").value = "minOccurs"; window.__xv.timed("search", "minOccurs")');
      const xs = await xjs('window.__xv.state()');
      const want = tree.search(xm, 'minoccurs').matches.length;
      const marked = (await xjs('window.__xv.renderedRows()')).filter(r => r.attrMarks > 0);
      check('schema: search "minOccurs" matches attribute names, highlighted in the Attributes cell; "N of M" as before', xs.matches === want && want > 10 && marked.length >= 5 && marked.every(r => r.valueMarks === 0) && xs.status.startsWith(`1 of ${want} matches`), { matches: xs.matches, want, marked: marked.length, status: xs.status });
      notes.attrsSearch = await shot(xwc, 'xmlviewer-attrs-search');
      nativeTheme.themeSource = 'system';
      // wheel scrolling through the expanded schema (three columns)
      await xjs('document.getElementById("search").value = ""; window.__xv.timed("search", ""); window.__xv.command("expandAll")');
      await twoFrames(xwc);
      const wx = await wheelCheck(xwc, 'schema, expanded, three columns');
      data.wheelSchema = { ...wx, perNotch: wx.perNotch.slice(0, 8), uncovered: wx.uncovered.slice(0, 3) };
      const overX = wx.perNotch.filter(p => p.rebuilt > p.entered + 2);
      check('schema wheel: the viewport is covered after every wheel event, before the next frame', wx.uncovered.length === 0 && wx.scrolledTo > 1000, { uncovered: wx.uncovered.slice(0, 3), scrolledTo: wx.scrolledTo });
      check('schema wheel: a notch rebuilds only the rows that entered (three columns)', overX.length === 0 && wx.perNotch.some(p => p.rebuilt > 0), { over: overX.slice(0, 5), sample: wx.perNotch.slice(0, 5) });
      xdoc.win.close();
    });

    await step('timings with attributes on most elements', async () => {
      const adoc = await openPath(bigAttrsFile);
      const ar = await Promise.race([adoc.ready, wait(30000).then(() => null)]);
      const awc = adoc.win.webContents;
      const ajs = code => awc.executeJavaScript(code);
      const t = { bytes: fs.statSync(bigAttrsFile).size, nodes: ar && ar.nodes, openMs: ar && ar.openMs, parseMs: ar && Math.round(ar.parseMs) };
      t.expandAllMs = Math.round(await ajs('window.__xv.timed("expandAll")'));
      await ajs('window.__xv.scrollTo(2000000)');
      await twoFrames(awc);
      const rr = await ajs('window.__xv.renderedRows()');
      t.firstSearchMs = Math.round(await ajs('window.__xv.timed("search", "required=\\"no\\"")'));
      const st = await ajs('window.__xv.state()');
      t.searchMs = Math.round(await ajs('window.__xv.timed("search", "type=\\"date\\"")'));
      const marks = (await ajs('window.__xv.renderedRows()')).filter(r => r.attrMarks > 0).length;
      data.timings.withAttributes = t;
      check(`attributes on most elements (${(t.bytes / 1048576).toFixed(1)} MB): open < 2 s, Expand All < 1 s, search < 1 s, the Attributes cells drawn and highlighted`,
        ar && ar.worker && t.openMs < 2000 && t.expandAllMs < 1000 && t.firstSearchMs < 1000 && t.searchMs < 1000 && rr.filter(r => r.attrs).length > 10 && st.matches > 1000 && marks > 3, { t, attrsRows: rr.filter(r => r.attrs).length, matches: st.matches, marks });
      adoc.win.close();
    });

    await step('malformed and missing files', async () => {
      // the user's file, not our failure: never an offer to send a report, even when offers may appear in this run
      if (support.allowOffersInTest) support.allowOffersInTest(true);
      const bdoc = await openPath(badFile);
      const br = await Promise.race([bdoc.ready, wait(10000).then(() => null)]);
      check('malformed XML: the window shows the reason with its line, no crash', br && br.error && br.error.line === 4 && /does not match/.test(br.error.reason), br);
      const txt = await bdoc.win.webContents.executeJavaScript(`[document.getElementById('error-title').textContent, document.getElementById('error-where').textContent, !document.getElementById('error').hidden]`);
      check('malformed XML: title and "Line 4, column …: …" shown', txt[2] && /bad\.xml/.test(txt[0]) && /^Line 4, column \d+: Closing tag/.test(txt[1]), txt);
      notes.error = await shot(bdoc.win.webContents, 'xmlviewer-malformed');
      check('malformed XML: the window is marked for replacement', bdoc.failed === true);
      await wait(2500);
      check('malformed XML: no offer to send a report', !support.windows.offer && !support.offers.queue.length && !support.offers.building.length,
        { queue: support.offers.queue.length, building: support.offers.building.length });
      if (support.allowOffersInTest) support.allowOffersInTest(false);
      bdoc.win.close();
      const boxes = [];
      const missing = await openPath(path.join(path.dirname(badFile), 'does-not-exist.xml'), { smokeDialog: b => boxes.push(b) });
      check('missing file: refused with a message, no window', missing === null && boxes.length === 1 && /no longer exists/.test(boxes[0].detail), boxes);
    });

    await step('drag and drop onto the window', async () => {
      const dropped = path.join(path.dirname(badFile), 'dropped.xml');
      fs.writeFileSync(dropped, '<?xml version="1.0"?>\n<dropped>\n  <item>one</item>\n  <item>two</item>\n</dropped>\n');
      const real = fs.realpathSync(dropped);
      const errors = await dropFiles(wc, [dropped]);
      const find = () => [...docs.values()].find(d => d.filePath && !d.win.isDestroyed() && fs.realpathSync(d.filePath) === real);
      const end = Date.now() + 5000;
      let ddoc = find();
      while (!ddoc && Date.now() < end) { await wait(50); ddoc = find(); }
      const dr = ddoc ? await Promise.race([ddoc.ready, wait(10000).then(() => null)]) : null;
      check('drag and drop: a file dropped on the window opens in a window of its own, no page error', !!(dr && dr.nodes > 0) && errors.length === 0, { report: dr, errors });
      if (ddoc) ddoc.win.close();
    });

    await step('About, report form, updater (shared)', async () => {
      const aboutRes = await about.smokeCheck({ viaMenu: () => Menu.getApplicationMenu().getMenuItemById('about').click() });
      check('About (shared): ' + (aboutRes.report || ''), aboutRes.ok, aboutRes.report);
      const switchTo = async (lang) => { applySettings({ language: lang }); await waitFor(wc, `window.__xv.state().language === ${JSON.stringify(lang)}`, 'language ' + lang); };
      const supShot = async (webContents, name) => { if (!shots) return; fs.writeFileSync(path.join(shots, 'shared-' + name + '.png'), (await webContents.capturePage()).toPNG()); };
      const sup = await require('./generated/support-smoke')(support, {
        viaMenu: () => Menu.getApplicationMenu().getMenuItemById('reportProblem').click(), setLanguage: switchTo, parent: doc.win, shot: supShot,
      });
      try { if (support.client && support.client.optOut) await support.client.optOut(); } catch (e) { /* ignore */ }
      if (sup.restore) await sup.restore();
      check('report form + diagnostics (shared, local stub): ' + String(sup.report || '').slice(0, 160), sup.ok, sup.report);
      // the sent report's tree shape: histograms as 'bucket:count' lists that reach the server whole
      const sent = sup.stub && sup.stub.requests.find(r => r.path === '/api/report');
      const shape = sent && sent.body.extra && sent.body.extra.page && sent.body.extra.page.xml;
      const isList = v => Array.isArray(v) && v.length > 0 && v.every(x => /^[0-9+-]+:\d+$/.test(x));
      check('offered report: the tree shape as histograms ' + JSON.stringify(shape && { perDepth: shape.perDepth, children: shape.children, attributes: shape.attributes }).slice(0, 300),
        !!shape && isList(shape.perDepth) && isList(shape.children) && Array.isArray(shape.attributes), shape);
      const upd = await require('./generated/update-smoke')(updater, { setLanguage: switchTo, shot: supShot });
      if (upd.restore) await upd.restore();
      check('updater (shared, local stub): ' + String(upd.report || '').slice(0, 160), upd.ok, upd.report);
      await switchTo('en');
    });

    check('no test window ever became the key window', focusGained === 0, focusGained);
    data.shots = notes;
    data.fails = fails;
    if (fails.length) return finish(false, `${fails.length} check(s) failed: ` + fails.join(' || '));
    const wa = data.timings.withAttributes || {};
    return finish(true, `5 MB file (${em.count} nodes): open ${data.timings.openMs} ms, Expand All ${data.timings.expandAllMs} ms, search ${data.timings.firstSearchMs} ms (first) / ${data.timings.searchMs} ms; with attributes: open ${wa.openMs} ms, Expand All ${wa.expandAllMs} ms, search ${wa.firstSearchMs} / ${wa.searchMs} ms`);
  } catch (e) {
    return finish(false, 'exception: ' + (e && e.stack || e));
  }
}

module.exports = { runSmoke };
