'use strict';
// Feature part of the hidden --smoke-test mode (see smoke.js): drives the option groups, find and
// replace, status bar, spelling menu, shortcuts, comments, track changes, page setup and PDF export
// through the app's own webContents only (sendInputEvent / insertText; never OS-level input).
// Returns { ok, failures: [...], notes: {...} }; the saved file is checked afterwards by test/smoke.js.
const fs = require('fs');
const path = require('path');

const wait = ms => new Promise(r => setTimeout(r, ms));

// Renderer expression: viewport point at the centre (where 'center') or just inside the end ('end') of the
// nth painted occurrence of `needle` (nth -1: the last one), scrolled into view; null if there is none.
// Only text SuperDoc draws on its pages counts, matched per painted line across runs: its proofing draws a
// paragraph with a spelling mark as split runs and keeps the original run as a display:none copy, so a
// phrase can span several runs and a text node can be invisible (zero rectangle).
function paintedTextPoint(needle, where = 'center', nth = 0) {
  return `(() => {
    const needle = ${JSON.stringify(needle)}, where = ${JSON.stringify(where)}, nth = ${Number(nth)};
    const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
    const lines = new Map();
    let node;
    while ((node = walker.nextNode())) {
      const el = node.parentElement;
      if (!el.closest('.superdoc-page') || !el.getClientRects().length || !node.textContent) continue;
      const line = el.closest('.superdoc-line') || el;
      if (!lines.has(line)) lines.set(line, []);
      lines.get(line).push(node);
    }
    const hits = [];
    for (const nodes of lines.values()) {
      const text = nodes.map(n => n.textContent).join('');
      // node and offset of the character at off (end: the boundary after the previous one)
      const at = (off, end) => { for (const n of nodes) { const len = n.textContent.length; if (end ? off <= len : off < len) return [n, off]; off -= len; } return null; };
      for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) hits.push({ at, i });
    }
    const h = hits[nth < 0 ? hits.length + nth : nth];
    if (!h) return null;
    const [sn, so] = h.at(h.i);
    sn.parentElement.scrollIntoView({ block: 'center' });
    const r = document.createRange();
    if (where === 'end') { // the last character
      const [en, eo] = h.at(h.i + needle.length - 1);
      r.setStart(en, eo); r.setEnd(en, eo + 1);
      const b = r.getBoundingClientRect();
      return { x: Math.round(b.right - 1), y: Math.round(b.top + b.height / 2) };
    }
    const [en, eo] = h.at(h.i + needle.length, true);
    r.setStart(sn, so); r.setEnd(en, eo);
    const b = r.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`;
}

// Test input goes to one window's web contents only (sendInputEvent). Typed keys need the page to have keyboard focus,
// but a test run must never bring the app to the front (the owner works on this Mac; typing went into the test
// document): BrowserWindow.focusOnWebView() focuses the renderer widget without activating the app or ordering the
// window front. Never wc.focus() or win.focus(): on macOS they activate the app.
function focusPage(wc) {
  const { BrowserWindow } = require('electron');
  const win = BrowserWindow.fromWebContents(wc);
  if (win && !win.isDestroyed()) win.focusOnWebView();
}

function makeDriver(wc, js, shot) {
  const click = async (x, y, { button = 'left', count = 1, pause = 250 } = {}) => {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: count });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: count });
    await wait(pause);
  };
  const centerOf = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
    const b = e.getBoundingClientRect(); if (!b.width) return null; return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  const clickSel = async (sel, opts) => {
    const p = await centerOf(sel);
    if (!p) throw new Error('not visible: ' + sel);
    await click(p.x, p.y, opts);
  };
  // centre (or end) of the first painted occurrence of `needle` in the page layout
  const textPoint = (needle, where = 'center', nth = 0) => js(paintedTextPoint(needle, where, nth));
  const combo = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await wait(300);
  };
  const type = async (text) => {
    for (const ch of text) {
      if (/[a-z0-9 ]/.test(ch)) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: ch });
        wc.sendInputEvent({ type: 'char', keyCode: ch });
        wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
      } else wc.insertText(ch);
      await wait(25);
    }
    await wait(300);
  };
  // sd: the SuperDoc instance; ui: its 1.x createSuperDocUI() controller; ed: Tekst's 1.x adapter (src/renderer/src/sd1.js)
  const sd = (body) => js(`(async () => { const sd = window.__tekst.superdoc; const ui = window.__tekst.ui; const ed = window.__tekst.editor; const doc = sd.activeEditor.doc; ${body} })()`);
  const selectionText = () => sd('return ui.selection.getSnapshot().quotedText || "";');
  // select one word with a real double-click; fall back to the public selection API if needed
  const selectWord = async (word) => {
    await wait(200);
    const p = await textPoint(word);
    if (p) {
      await wait(200);
      const q = await textPoint(word);
      await click(q.x, q.y, { count: 1, pause: 80 });
      await click(q.x, q.y, { count: 2, pause: 400 });
      if ((await selectionText()).trim() === word) return 'dblclick';
    }
    await sd(`const m = (await doc.query.match({ select: { type: 'text', pattern: ${JSON.stringify(word)} } })).items[0]; if (m) { sd.focus(); ed.selectTarget(m.target); }`);
    await wait(300);
    return (await selectionText()).trim() === word ? 'api' : 'failed';
  };
  // formatting of a word as painted (SuperDoc 1.x has no doc.format.readSelection; ed.readFormat reads the
  // painted run at the word's rectangle, so the word is scrolled into view first)
  const readProp = async (word, prop) => {
    await textPoint(word);
    return sd(`const m = (await doc.query.match({ select: { type: 'text', pattern: ${JSON.stringify(word)} } })).items[0];
      if (!m) return 'no match'; const r = ed.readFormat(m.target); return r ? r[${JSON.stringify(prop)}] : 'not painted';`);
  };
  const caretAtEnd = async (needle) => {
    const p = await textPoint(needle, 'end');
    if (!p) throw new Error('text not found: ' + needle);
    await wait(150);
    const q = await textPoint(needle, 'end');
    await click(q.x, q.y, { pause: 350 });
  };
  const toolbarState = id => sd(`const c = ui.toolbar.getSnapshot().commands[${JSON.stringify(id)}]; return c ? { active: !!c.active, value: c.value ?? null } : null;`);
  const visible = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0; })()`);
  const bodyText = () => sd('const r = await doc.extract(); return r.blocks.map(b => b.text).join("\\n");');
  const until = async (fn, ms = 4000, step = 150) => {
    const end = Date.now() + ms;
    let v;
    while (Date.now() < end) { v = await fn(); if (v) return v; await wait(step); }
    return v;
  };
  return { click, clickSel, centerOf, textPoint, combo, type, sd, selectionText, selectWord, readProp, caretAtEnd, toolbarState, visible, bodyText, until, shot };
}

async function featureChecks({ doc, wc, js, shot, marker, expectWords, pdfOut, countWords }) {
  const d = makeDriver(wc, js, shot);
  const failures = [];
  const notes = {};
  const check = (name, ok, detail) => {
    notes[name] = ok ? (detail === undefined ? 'ok' : detail) : 'FAIL ' + JSON.stringify(detail);
    if (!ok) failures.push(name + ': ' + JSON.stringify(detail));
    return ok;
  };
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { check(name, false, 'exception ' + (e && e.message || e)); }
  };
  // keyboard focus for the page only (never wc.focus(): on macOS it brings the app to the front; see smoke.js focusPage)
  focusPage(wc);

  // 1. option groups: five tabs, Type (id home) selected, real clicks switch them; one screenshot per group
  await step('groups', async () => {
    const tabs = await js("[...document.querySelectorAll('#groups [role=tab]')].map(t => ({ g: t.dataset.group, sel: t.getAttribute('aria-selected'), cls: t.className }))");
    check('groups: five tabs in order, Type selected', JSON.stringify(tabs.map(t => t.g)) === '["home","insert","page","review","help"]' && tabs[0].sel === 'true' && tabs.every(t => /dk-tab/.test(t.cls)), tabs);
    const seen = {};
    for (const g of ['insert', 'page', 'review', 'help', 'home']) {
      await d.clickSel(`#tab-${g}`);
      await wait(250);
      seen[g] = await js(`(() => ({ sel: document.getElementById('tab-${g}').getAttribute('aria-selected'), shown: !document.getElementById('group-${g}').hidden,
        others: [...document.querySelectorAll('#bar > .group')].filter(x => !x.hidden).length, focusInEditor: window.__tekst.editorHasFocus() }))()`);
      await shot('group-' + g);
    }
    check('groups: clicking a tab shows only its group and keeps focus in the document',
      Object.values(seen).every(s => s.sel === 'true' && s.shown && s.others === 1 && s.focusInEditor), seen);
  });

  // 2. status bar counts match the document; typing updates them
  await step('status', async () => {
    const want = expectWords + countWords(marker);
    const c = await d.until(async () => { const v = await js('window.__tekst.counts()'); return v.words === want ? v : null; }, 4000);
    const shown = await js("document.getElementById('status-words').textContent");
    const page = await js("document.getElementById('status-page').textContent");
    check('status: word count matches the document', !!c && shown === `${want} words`, { want, got: c, shown });
    check('status: page X of Y', /^Page 1 of 1$/.test(page), page);
    await d.caretAtEnd(marker.slice(-8));
    await d.type(' dodatak');
    const c2 = await d.until(async () => { const v = await js('window.__tekst.counts()'); return v.words === want + 1 ? v : null; }, 4000);
    check('status: word count updates after typing', !!c2, { want: want + 1 });
    // selection count
    const how = await d.selectWord('dodatak');
    const sel = await d.until(async () => { const t = await js("document.getElementById('status-words').textContent"); return /^1 of \d+ words$/.test(t) ? t : null; }, 3000);
    check('status: selection word count', !!sel, { how, shown: await js("document.getElementById('status-words').textContent") });
    const tip = await js("document.getElementById('tip-status-chars').textContent");
    check('status: character count in the tooltip', /characters/.test(tip), tip);
  });

  // 2b. ⌘Z / ⇧⌘Z on typed text. Runs before anything is formatted inside the table: in SuperDoc 1.x a
  // formatting change in a table cell makes the next undo also take that change back and leaves nothing
  // to redo (README, Known limitations; reproduced in a headless run of the renderer, not checked here,
  // since that undo would take back the strikethrough the saved-file checks look for).
  const undoRedo = async (needle) => {
    await d.caretAtEnd(needle);
    await d.type(' undoprobe');
    let undone = false;
    for (let i = 0; i < 12 && !undone; i++) { await d.combo('Z', ['meta']); undone = !(await d.bodyText()).includes('undoprobe'); }
    let redone = false;
    for (let i = 0; i < 12 && undone && !redone; i++) { await d.combo('Z', ['meta', 'shift']); redone = (await d.bodyText()).includes('undoprobe'); }
    if (redone) { // leave the document as it was
      for (let i = 0; i < 12 && (await d.bodyText()).includes('undoprobe'); i++) await d.combo('Z', ['meta']);
    }
    return { undone, redone };
  };
  await step('undo/redo', async () => {
    const r = await undoRedo('The end of the sample document.');
    check('⌘Z undo, ⇧⌘Z redo of typing', r.undone && r.redone, r);
  });

  // 3. strikethrough with ⇧⌘X, superscript with our button
  await step('strike', async () => {
    const how = await d.selectWord('Sarajevo');
    await d.combo('X', ['meta', 'shift']);
    const strike = await d.until(() => d.readProp('Sarajevo', 'strike'), 3000);
    check('⇧⌘X strikethrough', strike === true, { how, strike });
  });
  await step('superscript', async () => {
    const how = await d.selectWord('Tuzla');
    await d.clickSel('#tab-home');
    await d.clickSel('#btn-superscript');
    const va = await d.until(async () => { const v = await d.readProp('Tuzla', 'vertAlign'); return v === 'superscript' ? v : null; }, 3000);
    const pressed = await d.until(() => js("document.getElementById('btn-superscript').getAttribute('aria-pressed') === 'true'"), 2000);
    check('superscript button', va === 'superscript' && pressed, { how, va, pressed });
  });

  // 3b. the font field lists Tekst's fonts (shared/fonts.js) plus the document's own (Calibri in the sample), and
  // choosing one with real clicks in its dropdown sets it on the selected word
  await step('fonts', async () => {
    const want = require('../shared/fonts.js').FAMILIES;
    const how = await d.selectWord('mixes');
    await d.clickSel('#tab-home');
    await d.clickSel('#group-home .tk-sd [data-item="btn-fontFamily-toggle"]'); // the field's arrow opens its list
    const rows = await d.until(() => js(`(() => { const m = document.querySelector('.sd-font-combobox__listbox');
      return m ? [...m.querySelectorAll('[role=option]')].map(o => o.textContent.trim()) : null; })()`), 3000);
    const docFonts = await d.sd('return sd.fonts.getDocumentFontOptions().map(o => o.logicalFamily);');
    const listed = !!rows && want.every(f => rows.includes(f)) && docFonts.every(f => rows.includes(f)) && rows.includes('Calibri');
    check('font field lists ' + want.join(', ') + ' and the document\'s fonts', listed, { rows, docFonts });
    const p = await js(`(() => { const o = [...document.querySelectorAll('.sd-font-combobox__listbox [role=option]')].find(o => o.textContent.trim() === 'Georgia');
      if (!o) return null; o.scrollIntoView({ block: 'nearest' }); const b = o.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    if (p) await d.click(p.x, p.y, { pause: 400 });
    const family = await d.until(async () => { const v = await d.readProp('mixes', 'fontFamily'); return typeof v === 'string' && /^"?Georgia/.test(v) ? v : null; }, 3000);
    const label = await js(`(() => { const b = document.querySelector('#group-home .tk-sd [data-item="btn-fontFamily"]'); const i = b && b.querySelector('input'); return i ? i.value : b && b.textContent.trim(); })()`);
    check('choosing Georgia in the font field', !!p && !!family && /Georgia/.test(label || ''), { how, clicked: !!p, family: family || await d.readProp('mixes', 'fontFamily'), label });
  });

  // 4. keyboard shortcuts on a scratch paragraph
  await step('shortcuts', async () => {
    const res = {};
    await d.caretAtEnd('The end of the sample document.');
    for (const [k, want] of [['E', 'center'], ['R', 'right'], ['J', 'justify'], ['L', 'left']]) {
      await d.combo(k, ['meta']);
      const st = await d.until(async () => { const s = await d.toolbarState('text-align'); return s && s.value === want ? s : null; }, 2500);
      res['cmd-' + k.toLowerCase()] = !!st;
    }
    await d.combo('8', ['meta', 'shift']);
    res['shift-cmd-8'] = !!(await d.until(async () => (await d.toolbarState('bullet-list') || {}).active, 2500));
    await d.combo('8', ['meta', 'shift']);
    res['shift-cmd-8 off'] = !!(await d.until(async () => !(await d.toolbarState('bullet-list') || {}).active, 2500));
    await d.combo('7', ['meta', 'shift']);
    res['shift-cmd-7'] = !!(await d.until(async () => (await d.toolbarState('numbered-list') || {}).active, 2500));
    await d.combo('7', ['meta', 'shift']);
    res['shift-cmd-7 off'] = !!(await d.until(async () => !(await d.toolbarState('numbered-list') || {}).active, 2500));
    // ⌘B ⌘I ⌘U toggle on and off again
    await d.selectWord('Capital');
    for (const [k, prop] of [['B', 'bold'], ['I', 'italic'], ['U', 'underline']]) {
      await d.combo(k, ['meta']);
      const on = await d.until(async () => { const v = await d.readProp('Capital', prop); return v && v !== 'none' ? v : null; }, 2500);
      await d.combo(k, ['meta']);
      const off = await d.until(async () => { const v = await d.readProp('Capital', prop); return !v || v === 'none' ? 'off' : null; }, 2500);
      res['cmd-' + k.toLowerCase()] = !!on && !!off;
    }
    // ⌘A selects the whole document
    await d.combo('A', ['meta']);
    const all = await d.until(async () => { const s = await d.selectionText(); return s.length > 300 ? s.length : null; }, 2500);
    res['cmd-a'] = !!all;
    // ⌘K opens the link form
    await d.caretAtEnd('The end of the sample document.');
    await d.combo('K', ['meta']);
    res['cmd-k'] = !!(await d.until(() => d.visible('#popover #link-url'), 2000));
    await d.combo('Escape');
    await d.clickSel('#tab-home');
    // ⌘Enter inserts a page break (checked below with the page count)
    const failed = Object.entries(res).filter(([, v]) => !v).map(([k]) => k);
    check('shortcuts ⌘E ⌘R ⌘J ⌘L ⇧⌘8 ⇧⌘7 ⌘B ⌘I ⌘U ⌘A ⌘K', failed.length === 0, failed.length ? { failed, res } : Object.keys(res).join(' '));
  });

  // 5. page break with ⌘↩
  await step('page break', async () => {
    await d.caretAtEnd('Introduction');
    await d.combo('Enter', ['meta']);
    const pages = await d.until(async () => { const c = await js('window.__tekst.counts()'); return c.pages === 2 ? c : null; }, 4000);
    const page = await js("document.getElementById('status-page').textContent");
    check('⌘↩ page break → 2 pages, status "of 2"', !!pages && /of 2$/.test(page), { pages, page });
  });

  // 6. Insert ▸ Table (grid picker) with real clicks
  await step('table', async () => {
    await d.caretAtEnd('Step three');
    await d.clickSel('#tab-insert');
    await d.clickSel('#btn-table');
    await shot('insert-table-picker');
    await d.clickSel('#popover .cell[data-c="3"][data-r="2"]');
    const tables = await d.until(async () => { const n = await d.sd('const r = await doc.extract(); return r.blocks.filter(b => /table/i.test(b.type)).length;'); return n; }, 1500);
    const closed = !(await d.visible('#popover'));
    check('Insert ▸ Table 3 × 2 (popover closed, no error)', closed, { closed, tables });
  });

  // 7. Page ▸ Landscape
  await step('landscape', async () => {
    await d.clickSel('#tab-page');
    await d.clickSel('#btn-landscape');
    const o = await d.until(async () => { const s = await d.sd('return (await doc.sections.list()).items[0].pageSetup;'); return s.orientation === 'landscape' ? s : null; }, 3000);
    const pressed = await js("document.getElementById('btn-landscape').getAttribute('aria-pressed')");
    await shot('group-page-landscape');
    check('Page ▸ Landscape (section properties)', !!o && o.width > o.height && pressed === 'true', { o, pressed });
  });

  // 8. Review: comment through Tekst's composer (ui.comments.createFromCapture), panel toggle, tracked insertion
  await step('comment', async () => {
    await d.clickSel('#tab-review');
    const how = await d.selectWord('Population');
    await d.clickSel('#btn-comment');
    const input = await d.until(() => js(`(() => { const e = document.querySelector('#popover #comment-text'); if (!e) return null; e.focus(); return document.activeElement === e ? e.tagName : null; })()`), 3000);
    if (input) wc.insertText('Smoke comment čćž');
    await wait(300);
    const submit = await d.visible('#popover #comment-submit');
    if (submit) await d.clickSel('#popover #comment-submit', { pause: 600 });
    const total = await d.until(async () => { const n = await d.sd('return ui.comments.getSnapshot().total;'); return n >= 1 ? n : null; }, 3000);
    const card = await d.until(() => js(`[...document.querySelectorAll('#editor .superdoc__right-sidebar')].some(e => e.textContent.includes('Smoke comment'))`), 3000);
    check('New Comment via Tekst\'s composer, shown in the comments panel', !!total && !!card, { how, input, submit, total, card });
    await shot('comments-panel');
    const panelShown = () => js(`(() => { const e = document.querySelector('#editor .superdoc__right-sidebar'); return !!e && getComputedStyle(e).display !== 'none'; })()`);
    await d.clickSel('#btn-comments-panel');
    const inline = await d.until(async () => (await js('window.__tekst.commentsLayout()')) === 'inline' && !(await panelShown()), 2000);
    await d.clickSel('#btn-comments-panel');
    const side = await d.until(async () => (await js('window.__tekst.commentsLayout()')) === 'sidebar' && (await panelShown()), 2000);
    check('comments panel hide/show', inline && side, { inline, side });
  });
  await step('track changes', async () => {
    await d.clickSel('#tab-review');
    await d.clickSel('#btn-mode-suggesting');
    const mode = await d.sd('return ui.document.getSnapshot().mode;');
    await d.caretAtEnd('Step one');
    await d.type(' predlog');
    const n = await d.until(async () => { const v = await d.sd('const r = await doc.trackChanges.list(); return r.items ? r.items.length : (r.total || 0);'); return v >= 1 ? v : null; }, 3000);
    await shot('track-changes');
    await d.clickSel('#btn-mode-editing');
    const back = await d.sd('return ui.document.getSnapshot().mode;');
    check('Suggesting mode records a tracked insertion', mode === 'suggesting' && !!n && back === 'editing', { mode, n, back });
  });

  // 9. find (⌘F) and replace all (⌥⌘F)
  await step('find', async () => {
    await d.caretAtEnd('Step two');
    await d.combo('F', ['meta']);
    const open = await d.until(() => js("!document.getElementById('findbar').hidden && document.activeElement.id === 'find-input'"), 2000);
    wc.insertText('text');
    const count = await d.until(async () => { const t = await js("document.getElementById('find-count').textContent"); return /^1 of [4-9]$/.test(t) ? t : null; }, 4000);
    check('⌘F opens find; "text" found', open && !!count, { open, count: await js("document.getElementById('find-count').textContent") });
    await d.combo('F', ['meta', 'alt']);
    const rep = await d.until(() => js("!document.getElementById('replace-row').hidden"), 2000);
    await d.clickSel('#replace-input');
    wc.insertText('tekst');
    await wait(200);
    await shot('find-replace');
    await d.clickSel('#replace-all');
    const replaced = await d.until(async () => { const t = await d.bodyText(); return t.includes('italic tekst') && !/\btext\b/.test(t) ? true : null; }, 4000);
    check('⌥⌘F replace row; Replace All', rep && !!replaced, { rep, replaced, sample: (await d.bodyText()).slice(0, 200) });
    await d.combo('Escape');
    const closed = await d.until(() => js("document.getElementById('findbar').hidden"), 1500);
    check('Escape closes the find bar', !!closed, closed);
  });

  // 10. spelling: misspelt word, native right-click menu with suggestions, replacing the word
  await step('spelling', async () => {
    await d.caretAtEnd('The end of the sample document.');
    const before = { active: await js("document.activeElement && (document.activeElement.id || String(document.activeElement.className).slice(0, 60))"), focus: await js('window.__tekst.editorHasFocus()') };
    await d.type(' wrold');
    notes['spelling: typing'] = { before, after: (await d.bodyText()).slice(-40) };
    let menu = null;
    doc.smokeContextMenu = (template) => { menu = template; };
    await wait(1200);
    const p = await d.textPoint('wrold');
    await wait(150);
    const q = await d.textPoint('wrold');
    await js("window.__smokeCm = []; window.addEventListener('contextmenu', e => window.__smokeCm.push({ prevented: e.defaultPrevented, cls: String(e.target.className).slice(0, 60) }), { once: true })");
    if (p && q) await d.click(q.x, q.y, { button: 'right', pause: 800 });
    await d.until(() => !!menu, 3000);
    const labels = menu ? menu.map(i => i.label || i.type) : null;
    const sug = menu && menu.find(i => i.label === 'world');
    check('right-click: suggestions, Add to Dictionary, Cut/Copy/Paste', !!labels && !!sug && labels.includes('Add to Dictionary') && ['Cut', 'Copy', 'Paste'].every(l => labels.includes(l)),
      labels || { p, q, domEvent: await js('window.__smokeCm'), lastContextMenu: doc.lastContextMenu || null, typed: (await d.bodyText()).slice(-60) });
    if (sug) {
      sug.click();
      const fixed = await d.until(async () => { const t = await d.bodyText(); return t.includes('document. world') || (t.includes(' world') && !t.includes('wrold')) ? true : null; }, 3000);
      check('choosing a suggestion replaces the word', !!fixed, (await d.bodyText()).slice(-80));
    }
    doc.smokeContextMenu = null;
    const underline = await js("[...document.querySelectorAll('#editor .superdoc-page *')].some(e => /proof|spell/i.test(String(e.className)) || getComputedStyle(e).textDecorationStyle === 'wavy')");
    notes['spelling underline element found'] = underline;
  });

  // 11. zoom: ⌘= ⌘- ⌘0 and the status bar
  await step('zoom', async () => {
    await d.caretAtEnd('Step two');
    await d.combo('=', ['meta']);
    const z1 = await d.until(async () => { const z = await d.sd('return ui.zoom.getSnapshot().value;'); return Math.round(z) === 110 ? z : null; }, 2000);
    await d.combo('-', ['meta']);
    const z2 = await d.until(async () => { const z = await d.sd('return ui.zoom.getSnapshot().value;'); return Math.round(z) === 100 ? z : null; }, 2000);
    await d.combo('=', ['meta']); await d.combo('=', ['meta']);
    const z3 = await d.until(async () => { const z = await d.sd('return ui.zoom.getSnapshot().value;'); return Math.round(z) === 125 ? z : null; }, 2000);
    const label = await js("document.getElementById('zoom-value').textContent");
    check('⌘= ⌘- zoom (110 → 100 → 125) and status label', !!z1 && !!z2 && !!z3 && label === '125%', { z1, z2, z3, label });
  });

  // 12. Export as PDF through the File menu (file target preset instead of the save panel)
  await step('pdf', async () => {
    fs.rmSync(pdfOut, { force: true });
    doc.smokePdfTarget = pdfOut;
    doc.lastPrint = null;
    const pagesNow = (await js('window.__tekst.counts()')).pages;
    await d.clickSel('#filebtn');
    await d.clickSel('.dk-menu [data-id=exportPdf]');
    const r = await d.until(() => doc.lastPrint, 60000, 250);
    check('Export as PDF', !!r && r.ok && fs.existsSync(pdfOut) && r.pages === pagesNow, { r, pagesNow });
    notes.pdfPages = r && r.pages;
  });
  return { ok: failures.length === 0, failures, notes };
}

module.exports = { featureChecks, makeDriver, paintedTextPoint, focusPage };
