'use strict';
// "editing" group of the hidden --smoke-test mode (see smoke.js): caret, selection, deletion and paste in the real
// editor, with input sent to the test window's web contents only (sendInputEvent / insertText; never OS-level input,
// never the system clipboard: pastes are synthetic paste events with their own DataTransfer). One check per defect
// fixed in src/renderer/src/editing.js. Runs on its own copy of the sample document; returns { ok, failures, notes }.
// Run alone: TEKST_SMOKE_ONLY=editing npm run smoke.

const wait = ms => new Promise(r => setTimeout(r, ms));
const FIXTURES = require('./smoke-paste-fixtures');

// Renderer helpers (window.__ed): the ProseMirror state is read directly here (a test may look inside).
const HELPERS = `(() => {
  const E = () => window.__tekst.superdoc.activeEditor;
  window.__ed = {
    sel: () => { const s = E().state.selection; return { anchor: s.anchor, head: s.head, from: s.from, to: s.to }; },
    // position of the off-th character of the first occurrence of needle (text node positions)
    find: (needle, off = 0) => { let r = -1; E().state.doc.descendants((n, pos) => { if (r >= 0) return false; if (n.isText) { const i = n.text.indexOf(needle); if (i >= 0) r = pos + i + off; } }); return r; },
    set: (anchor, head = anchor) => { const st = E().state; const T = st.selection.constructor.findFrom(st.doc.resolve(0), 1, true).constructor; E().view.dispatch(st.tr.setSelection(T.create(st.doc, anchor, head))); },
    paras: () => { const out = []; E().state.doc.descendants((n) => { if (n.type.name === 'paragraph') { const np = n.attrs.paragraphProperties && n.attrs.paragraphProperties.numberingProperties; out.push((np ? '• ' : '') + n.textContent); return false; } return true; }); return out; },
    para: (needle) => window.__ed.paras().find(p => p.includes(needle)) || null,
    text: () => E().state.doc.textBetween(0, E().state.doc.content.size, '\\n', ''),
    // text around the caret inside its paragraph ("abc‸def")
    around: () => { const s = E().state.selection; const $h = s.$head; let d = $h.depth; while (d > 0 && $h.node(d).type.name !== 'paragraph') d--; const doc = E().state.doc;
      return doc.textBetween($h.start(d), s.head, '', '') + '‸' + doc.textBetween(s.head, $h.end(d), '', ''); },
    caret: () => { const c = document.querySelector('.presentation-editor__selection-caret'); if (!c) return null; const b = c.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top) }; },
    // painted line (its client rect top) that holds the text needle
    lineTop: (needle) => { const l = [...document.querySelectorAll('#editor .superdoc-page .superdoc-line')].find(x => x.textContent.includes(needle)); return l ? Math.round(l.getBoundingClientRect().top) : null; },
    // the text node holding needle: its marks and its run's properties
    fmt: (needle) => { let r = null; E().state.doc.descendants((n, pos, parent) => { if (r) return false; if (n.isText && n.text.includes(needle)) r = { marks: n.marks.filter(m => m.attrs.value !== null || m.type.name !== 'bold').map(m => m.type.name), run: parent.type.name === 'run' ? (parent.attrs.runProperties || {}) : {} }; }); return r; },
    paste: (text, html) => { const v = E().view; const dt = new DataTransfer(); if (html) dt.setData('text/html', html); dt.setData('text/plain', text || ''); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); v.dom.dispatchEvent(ev); return ev.defaultPrevented; },
    loneSurrogate: () => /[\\ud800-\\udbff](?![\\udc00-\\udfff])|(^|[^\\ud800-\\udbff])[\\udc00-\\udfff]/.test(E().state.doc.textBetween(0, E().state.doc.content.size, '\\n', '')),
  };
  return true;
})()`;

async function editingChecks({ wc, js, driver, doc = null, platform = process.platform }) {
  const failures = [];
  const notes = {};
  const check = (name, ok, detail) => { notes[name] = ok ? 'ok' : 'FAIL'; if (!ok) failures.push(name + ': ' + JSON.stringify(detail)); };
  const ed = (expr) => js(`window.__ed.${expr}`);
  const key = (keyCode, modifiers = []) => { wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
  const press = async (keyCode, modifiers = [], pause = 300) => { key(keyCode, modifiers); await wait(pause); };
  const undo = () => press('Z', [platform === 'darwin' ? 'meta' : 'control'], 500);
  const at = async (needle, off = 0, len = 0) => { const p = await ed(`find(${JSON.stringify(needle)}, ${off})`); if (p < 0) throw new Error('not in the document: ' + needle); await ed(`set(${p}, ${p + len})`); await wait(250); return p; };
  const mac = platform === 'darwin';

  await js(HELPERS);
  // keyboard focus in the document: a real click into the body text
  const p0 = await driver.textPoint('This document');
  await driver.click(p0.x, p0.y, { pause: 400 });

  // 1. A native caret move and the next key, 5 ms apart (fast typing, key repeat): the next key must see the move.
  await at('Bosanski'); await press('Home');
  for (let i = 0; i < 6; i++) await press('Down', ['shift'], 40);
  await wait(400);
  key('Left'); await wait(5); key('Up'); await wait(500);
  const upTarget = await ed("find('red coloured', 4)"); // start of the paragraph's second painted line ("coloured text …")
  const afterUp = await ed('sel()');
  check('selection collapsed with ← then ↑ at once moves up from its start', afterUp.head === upTarget || afterUp.head === upTarget - 1, { afterUp, upTarget });
  await at('Bosanski: ', 9); await press('End'); // end of the "Bosanski: …" paragraph
  key('Left'); await wait(5); key('Enter'); await wait(600);
  check('← then Enter at once splits before the last character', (await ed("para('Bosanski')")).endsWith('dnevnik') && (await ed('paras()')).includes('.'), await ed("paras().slice(3, 6)"));
  await undo();

  // 2. Line, document and paragraph moves (macOS bindings; Ctrl+↑/↓ on Windows)
  if (mac) {
    await at('features Tekst'); await press('Right', ['meta']);
    const c1 = await ed('caret()'), top1 = await ed("lineTop('This document')");
    check('⌘→ puts the caret at the end of the painted line, on that line', !!c1 && Math.abs(c1.y - top1) <= 3 && (await ed('around()')).startsWith('This document exercises the features Tekst must preserve. It mixes bold text, italic text, red'), { c1, top1, around: await ed('around()') });
    await press('Left', ['meta']);
    check('⌘← goes to the start of the line', (await ed('around()')).startsWith('‸This document'), await ed('around()'));
    await at('features Tekst'); await press('Down', ['meta']);
    check('⌘↓ goes to the end of the document', (await ed('around()')) === 'The end of the sample document.‸', await ed('around()'));
    await press('Up', ['meta']);
    check('⌘↑ goes to the start of the document', (await ed('around()')) === '‸Tekst Sample Document', await ed('around()'));
    await at('features Tekst'); await press('Down', ['alt']);
    check('⌥↓ goes to the end of the paragraph', (await ed('around()')).endsWith('large blue text.‸'), await ed('around()'));
    await press('Up', ['alt']);
    check('⌥↑ goes to the start of the paragraph', (await ed('around()')).startsWith('‸This document'), await ed('around()'));
    await press('Up', ['alt']);
    check('⌥↑ at a paragraph start goes to the previous paragraph start', (await ed('around()')) === '‸Introduction', await ed('around()'));
    await at('features Tekst'); await press('A', ['control']);
    check('⌃A goes to the start of the paragraph (does not select all)', (await ed('around()')).startsWith('‸This document'), { around: await ed('around()'), sel: await ed('sel()') });
  } else {
    await at('features Tekst'); await press('Down', ['control']);
    check('Ctrl+↓ goes to the start of the next paragraph', (await ed('around()')).startsWith('‸Bosanski'), await ed('around()'));
    await press('Up', ['control']); await press('Up', ['control']);
    check('Ctrl+↑ goes to the start of the (previous) paragraph', (await ed('around()')).startsWith('‸This document'), await ed('around()'));
  }

  // 3. ⇧← at the start of a list item extends into the item before
  await at('Second bullet'); await press('Home'); await press('Left', ['shift']); await press('Left', ['shift']);
  const ext = await ed('sel()');
  const textSel = await js('(() => { const s = window.__tekst.superdoc.activeEditor.state; return s.doc.textBetween(s.selection.from, s.selection.to, "|", ""); })()');
  check('⇧← at a list item start extends into the previous item', ext.head < ext.anchor && textSel === 't|', { ext, textSel });

  // 4. Deleting: whole emoji / flags, words, to the line start
  await at('features', 0); wc.insertText('😀🇧🇦'); await wait(400);
  await press('Backspace'); await press('Backspace');
  check('⌫ removes a flag and an emoji whole (no half surrogate pair left)', !(await ed('loneSurrogate()')) && (await ed("para('features Tekst')")).includes('the features'), await ed("para('features Tekst')"));
  if (mac) {
    await at('features', 4); await press('Backspace', ['alt']);
    check('⌥⌫ deletes back to the start of the word', (await ed('around()')).includes('the ‸ures Tekst'), await ed('around()'));
    await undo();
    await at('features', 4); await press('Backspace', ['meta']);
    check('⌘⌫ deletes back to the start of the line', (await ed('around()')).startsWith('‸ures Tekst'), await ed('around()'));
    await undo();
  } else {
    await at('features', 4); await press('Backspace', ['control']);
    check('Ctrl+Backspace deletes back to the start of the word', (await ed('around()')).includes('the ‸ures Tekst'), await ed('around()'));
    await undo();
  }

  // 5. Paste (synthetic paste events; the system clipboard is not used)
  await at('Second bullet', 6); await ed("paste('X1\\nX2', '')"); await wait(600);
  check('plain lines pasted into a list item stay in the list', (await ed("para('X2')")) === '• X2 bullet point' && (await ed("para('X1')")) === '• SecondX1', await ed('paras().slice(4, 9)'));
  await undo();
  check('undo of the paste restores the list item', (await ed("para('Second bullet')")) === '• Second bullet point', await ed('paras().slice(4, 9)'));
  await at('Sample Document', 6); await ed(`paste('Pasted one\\nPasted two', '<p>Pasted <b>one</b></p><p>Pasted two</p>')`); await wait(600);
  check('HTML paragraphs pasted mid-paragraph join the text around them, caret after the paste',
    (await ed("para('Pasted one')")) === 'Tekst SamplePasted one' && (await ed("para('Pasted two')")) === 'Pasted two Document' && (await ed('around()')) === 'Pasted two‸ Document',
    { paras: await ed('paras().slice(0, 4)'), around: await ed('around()') });
  await undo();
  check('undo of the HTML paste restores the paragraph', (await ed('paras()'))[0] === 'Tekst Sample Document', await ed('paras().slice(0, 3)'));
  await at('Introduction', 12); await ed(`paste('a', '<ul><li>Item A</li><li>Item B</li></ul>')`); await wait(600);
  check('after pasting a list at a paragraph end the caret is after the pasted text', (await ed('around()')) === 'Item B‸', await ed('around()'));
  await undo();

  // 6. Bullets on and off keep the caret / selection
  const mid = await at('features Tekst', 3);
  await js("window.__tekst.command('bulletList')"); await wait(600);
  const s1 = await ed('sel()');
  await js("window.__tekst.command('bulletList')"); await wait(600);
  const s2 = await ed('sel()');
  check('bullets on and off keep the caret where it was', s1.head === mid && s1.anchor === mid && s2.head === mid, { mid, s1, s2 });
  const rs = await at('features', 0, 8);
  await js("window.__tekst.command('numberedList')"); await wait(600);
  const s3 = await ed('sel()');
  await undo();
  check('numbering on keeps a selection as it was', s3.from === rs && s3.to === rs + 8, { rs, s3 });

  // 6b. Edit ▸ Paste and Match Style / Paste as Plain Text: the clipboard's text only, with the formatting where it
  // lands. The clipboard is the main process's test stand-in (doc.smokeClipboardText), never the system clipboard.
  const results = await plainPasteChecks({ js, ed, at, undo, press, driver, doc, mac });
  for (const [name, ok, detail] of results) check('paste as plain text: ' + name, ok, detail);

  // 7. Selection highlight: a triple-clicked paragraph is highlighted over its text only (not to the right margin), a
  // selected paragraph mark shows as a small block after the text; one caret at most, none beside a selection
  const hl = await highlightGeometry(js, driver);
  check('triple-click: highlight covers each line\'s text, not the full line width', hl.ok, hl);
  const bos = await ed("find('Bosanski')"); await ed(`set(${bos - 3}, ${bos})`); await wait(400); // from a paragraph's end to the next one's start
  const mark = await js(SEL_GEOMETRY);
  check('a selected paragraph mark is highlighted (small block after the text)', mark.rects.length >= 1 && mark.rects.every(r => r.w > 2 && r.w < 15), mark);
  const inv = await caretInvariant(js, wc, driver);
  if (process.env.TEKST_SMOKE_VERBOSE) console.log('CARETS: ' + JSON.stringify(inv));
  check('never two carets, and no caret beside a selection (triple-click, ⇧+arrows, drag, typing)', inv.n === 0 && inv.frames > 20, inv);

  // 8. Real clipboard shapes (smoke-paste-fixtures.js), pasted after "The end": structure, formatting, caret, undo
  for (const f of FIXTURES) {
    const r = await pasteFixture(js, f, undo);
    check('paste ' + f.name, r.ok, r);
  }

  // 9. Insert ▸ Image (the same image path as a paste) can be undone and redone
  const img = await js(`(async () => { const ed = window.__tekst.superdoc.activeEditor; const count = () => { let n = 0; ed.state.doc.descendants(x => { if (x.type.name === 'image') n++; }); return n; };
    const before = count(); const p = window.__ed.find('end of the sample', 3); window.__ed.set(p);
    const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='; const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([u], 'dot.png', { type: 'image/png' })); const inp = document.getElementById('image-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    for (let i = 0; i < 40 && count() === before; i++) await new Promise(r => setTimeout(r, 100));
    const inserted = count(); const text = window.__ed.para('of the sample');
    const u1 = ed.commands.undo(); const afterUndo = count(); const textUndo = window.__ed.para('of the sample');
    const r1 = ed.commands.redo(); const afterRedo = count();
    ed.commands.undo();
    return { before, inserted, u1, afterUndo, textUndo, r1, afterRedo, text }; })()`);
  check('an inserted image can be undone (text intact) and redone', img.inserted === img.before + 1 && img.u1 && img.afterUndo === img.before && img.textUndo === 'The end of the sample document.' && img.r1 && img.afterRedo === img.inserted, img);

  // 10. IME composition (dead key ´ + e, a CJK composition with an edit) through the DevTools input domain into this
  // window only: none of the key fixes may act during a composition
  const ime = await imeChecks(wc, js, wait);
  for (const [name, ok, detail] of ime) check('IME: ' + name, ok, detail);

  // 11. A Tab in a paragraph with words marked misspelt (Bosnian text under an English spell checker), after a bullet
  // on and off (the reported steps): no two painted pieces of the line on top of each other; saved without numPr
  const tab = await tabLineChecks({ js, wc, driver, ed, mac });
  for (const [name, ok, detail] of tab) check(name, ok, detail);

  // 12. The same invariant once the document has header/footer editors of its own (Insert ▸ Page Number creates
  // them; a double-click in the footer opens SuperDoc's footer editing, a click in the body leaves it): a second
  // ProseMirror editor must not leave a second caret on the page.
  const hf = await headerFooterCarets(js, wc, driver);
  if (process.env.TEKST_SMOKE_VERBOSE) console.log('CARETS-HF: ' + JSON.stringify(hf));
  check('never two carets with header/footer editors (page number inserted, footer edited, back in the body)', hf.applied && hf.n === 0 && hf.frames > 20, hf);

  // 13. ⌫ and ⌦ in an empty reply input of the comments panel (a SuperDoc editor without `run` nodes): 1.47.2's
  // backspaceNextToRun / deleteNextToRun threw "reading 'content'" there (Slova 1.1.1 report; guard in
  // src/shared/run-commands.js)
  const reply = await replyInputKeys(js, wc, driver);
  check('⌫/⌦ in an empty comment reply input raise no error', reply.guarded && reply.noRun && reply.focused && reply.errors.length === 0, reply);

  return { ok: failures.length === 0, failures, notes };
}

async function replyInputKeys(js, wc, d) {
  await js(`(() => { window.__keyErrors = []; if (!window.__keyErrorsHooked) { window.__keyErrorsHooked = true; window.addEventListener('error', e => window.__keyErrors.push(String(e.message))); } return true; })()`);
  await d.clickSel('#tab-review');
  await d.selectWord('Population');
  await d.clickSel('#btn-comment');
  const input = await d.until(() => js(`(() => { const e = document.querySelector('#popover #comment-text'); if (!e) return null; e.focus(); return document.activeElement === e; })()`), 3000);
  if (input) wc.insertText('Reply probe');
  await wait(300);
  if (await d.visible('#popover #comment-submit')) await d.clickSel('#popover #comment-submit', { pause: 800 });
  // the comment's card in the panel: a click makes it active, which shows its "Reply" pill
  const card = await d.until(() => js(`(() => { const c = [...document.querySelectorAll('#editor .superdoc__right-sidebar .comment-entry, #editor .superdoc__right-sidebar [data-comment-thread-id]')].reverse().find(e => e.textContent.includes('Reply probe'));
    if (!c) return null; c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return { x: Math.round(b.left + 20), y: Math.round(b.top + 10) }; })()`), 3000);
  if (card) await d.click(card.x, card.y, { pause: 500 });
  const pill = await d.until(() => d.visible('#editor .superdoc__right-sidebar .reply-pill'), 2000);
  if (pill) await d.clickSel('#editor .superdoc__right-sidebar .reply-pill', { pause: 500 });
  const sel = '#editor .superdoc__right-sidebar .reply-input-wrapper [contenteditable="true"]';
  if (await d.until(() => d.visible(sel), 2000)) await d.clickSel(sel, { pause: 400 });
  const state = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const desc = e && e.pmViewDesc;
    return { focused: !!e && e.contains(document.activeElement), noRun: !!(desc && desc.node && !desc.node.type.schema.nodes.run), text: e ? e.textContent : null }; })()`);
  for (const keyCode of ['Backspace', 'Delete', 'Backspace']) { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); await wait(300); }
  const errors = await js('window.__keyErrors');
  const guarded = await js('window.__tekst.runCommandsGuarded()');
  if (await d.visible('#editor .superdoc__right-sidebar .reply-btn-cancel')) await d.clickSel('#editor .superdoc__right-sidebar .reply-btn-cancel', { pause: 300 });
  return { input, card: !!card, pill, ...state, guarded, errors };
}

// painted text pieces of the first line holding needle that overlap horizontally (more than 1 px)
const LINE_OVERLAPS = `(needle) => { const l = [...document.querySelectorAll('#editor .superdoc-page .superdoc-line')].find(x => x.textContent.includes(needle)); if (!l) return null;
  const s = [...l.querySelectorAll('span')].filter(e => !e.children.length && e.textContent.trim() && e.style.display !== 'none').map(e => { const b = e.getBoundingClientRect(); return { t: e.textContent.slice(0, 16), x: b.left, r: b.right }; });
  const ov = []; for (let a = 0; a < s.length; a++) for (let b = a + 1; b < s.length; b++) if (Math.min(s[a].r, s[b].r) - Math.max(s[a].x, s[b].x) > 1) ov.push([s[a].t, s[b].t]);
  return { pieces: s.length, split: l.querySelectorAll('[data-sd-proofing-split]').length, ov }; }`;

// One entry of a zip (central directory; stored or deflated), as text, with Node's zlib only.
function zipEntry(buf, name) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) return '';
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nameLen) === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      return (method === 8 ? require('zlib').inflateRawSync(data) : data).toString('utf8');
    }
    p += 46 + nameLen + extra + comment;
  }
  return '';
}

async function tabLineChecks({ js, wc, driver, ed, mac }) {
  const out = [];
  const check = (name, ok, detail) => out.push([name, !!ok, detail]);
  const M = mac ? 'meta' : 'control';
  const PARA = 'Prema planu intervencije policija je dužna da obezbijedi održavanje javnog reda i mira na svim mjestima okupljanja građana tokom manifestacije.';
  await driver.caretAtEnd('The end of the sample document.');
  await driver.combo('Enter');
  wc.insertText(PARA); await wait(400);
  await driver.combo('Enter');
  wc.insertText('Prva stavka'); await wait(300);
  await driver.combo('8', [M, 'shift']); await wait(500);
  const p = await ed("find('Prema planu')"); await ed(`set(${p + 5})`); await wait(300);
  await driver.combo('8', [M, 'shift']); await wait(500); // bullet on …
  await driver.combo('8', [M, 'shift']); await wait(500); // … and off
  await ed(`set(${await ed("find('Prema planu')")})`); await wait(300);
  await driver.combo('Tab');
  let r = null;
  for (let i = 0; i < 20; i++) { await wait(200); r = await js(`(${LINE_OVERLAPS})('Prema planu')`); if (r && r.split > 1) break; }
  check('Tab at the start of a paragraph with misspelt words: no painted words on top of each other', !!r && r.split > 1 && r.ov.length === 0, r);
  await driver.shot('tab-misspelt');
  const mid = await ed("find('intervencije')"); await ed(`set(${mid})`); await wait(200);
  await driver.combo('Tab');
  for (let i = 0; i < 20; i++) { await wait(200); r = await js(`(${LINE_OVERLAPS})('Prema planu')`); if (r && r.split > 1) break; }
  check('…and a second Tab in the middle of the line', !!r && r.ov.length === 0, r);
  // the saved paragraph: tabs, no numbering left behind
  const bytes = await js('window.__tekst.exportBytes().then(b => Array.from(b))');
  const xml = zipEntry(Buffer.from(bytes), 'word/document.xml'); // (jszip is not in the packaged app's main side)
  const para = (xml.match(/<w:p[ >](?:(?!<\/w:p>)[\s\S])*?Prema (?:(?!<\/w:p>)[\s\S])*?<\/w:p>/) || [''])[0];
  check('saved: the paragraph has its two tabs and no numbering (w:numPr) or list indent left over',
    (para.match(/<w:tab\s*\/>/g) || []).length === 2 && !/<w:numPr/.test(para) && !/<w:ind /.test(para), para.slice(0, 300));
  await driver.combo('z', [M]); await driver.combo('z', [M]);
  return out;
}

async function plainPasteChecks({ js, ed, at, undo, press, driver, doc, mac }) {
  const out = [];
  const check = (name, ok, detail) => out.push([name, !!ok, detail]);
  const mod = mac ? 'meta' : 'control';
  // the Edit menu item and its shortcut
  const { Menu } = require('electron');
  const item = Menu.getApplicationMenu() && Menu.getApplicationMenu().getMenuItemById('pastePlain');
  const editMenu = Menu.getApplicationMenu() && Menu.getApplicationMenu().getMenuItemById('edit');
  const labels = editMenu ? editMenu.submenu.items.map(i => i.label) : [];
  check('Edit menu item right under Paste, with its shortcut', !!item && labels.indexOf(item.label) === labels.indexOf('Paste') + 1 &&
    item.label === (mac ? 'Paste and Match Style' : 'Paste as Plain Text') && item.accelerator === (mac ? 'Alt+Shift+CmdOrCtrl+V' : 'Ctrl+Shift+V'), { label: item && item.label, accelerator: item && item.accelerator, labels });
  if (!doc) { check('test clipboard available', false, 'no doc'); return out; }
  const clip = (text) => { doc.smokeClipboardText = text; };
  const text = () => ed('text()');
  try {
    // through the menu: in a plain paragraph the pasted text is plain (rich clipboard content is not used)
    const before = await text();
    await at('This document', 4);
    clip('Plain one');
    doc.win.webContents.send('menu', 'pastePlain'); await wait(700);
    const f1 = await ed("fmt('Plain one')");
    check('menu: pasted into a normal paragraph, no bold, no link, caret after it', !!f1 && !f1.marks.includes('bold') && !f1.marks.includes('link') && !f1.run.bold && (await ed('around()')) === 'ThisPlain one‸ document exercises the features Tekst must preserve. It mixes bold text, italic text, red coloured text and large blue text.',
      { f1, around: await ed('around()') });
    await undo();
    check('one undo removes it', (await text()) === before, (await ed("para('This document')")));
    // the shortcut, inside bold text: the paste takes the caret's formatting
    await at('bold text', 2);
    clip('Bq');
    await press('V', mac ? ['meta', 'shift', 'alt'] : ['control', 'shift'], 700);
    const bold = await driver.readProp('Bq', 'bold');
    check(mac ? '⌥⇧⌘V inside bold text: pasted text is bold too' : 'Ctrl+Shift+V inside bold text: pasted text is bold too', (await ed("para('boBqld')")) !== null && bold === true, { bold, para: await ed("para('Bq')") });
    await undo();
    if (mac) {
      await at('italic text', 3);
      clip('Shq');
      await press('V', ['meta', 'shift'], 700);
      check('⇧⌘V does the same', (await ed("para('itaShqlic')")) !== null, await ed("para('Shq')"));
      await undo();
    }
    // several lines into a list item: they stay list items
    await at('Second bullet', 6);
    clip('L1\r\nL2');
    await js("window.__tekst.command('pastePlain')"); await wait(700);
    check('two lines pasted into a list item stay in the list', (await ed("para('L2')")) === '• L2 bullet point' && (await ed("para('L1')")) === '• SecondL1', await ed('paras().slice(4, 9)'));
    await undo();
    // over a selection: replaces it, caret after the pasted text
    const p = await ed("find('features Tekst')"); await ed(`set(${p}, ${p + 8})`);
    clip('FEAT');
    await js("window.__tekst.command('pastePlain')"); await wait(700);
    check('replaces the selection, caret after the pasted text', (await ed('around()')).includes('the FEAT‸ Tekst'), await ed('around()'));
    await undo();
    check('undo restores the selected text', (await ed("para('features Tekst')")) !== null, await ed("para('This document')"));
    // an empty clipboard: nothing happens
    const t0 = await text();
    clip('');
    await js("window.__tekst.command('pastePlain')"); await wait(500);
    check('an empty clipboard pastes nothing', (await text()) === t0);
  } finally {
    doc.smokeClipboardText = undefined;
  }
  return out;
}

// painted selection rectangles (overlay), in client px
const SEL_GEOMETRY = `(() => { const L = document.querySelector('.presentation-editor__selection-layer--local');
  const rects = [...L.querySelectorAll('.presentation-editor__selection-rect')].filter(e => e.style.display !== 'none').map(e => { const b = e.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), mark: e.classList.contains('tk-sel-mark') }; });
  const carets = [...L.querySelectorAll('.presentation-editor__selection-caret')].filter(e => e.style.display !== 'none').length;
  return { rects, carets }; })()`;

async function highlightGeometry(js, driver) {
  const p = await driver.textPoint('features Tekst');
  await driver.click(p.x, p.y, { count: 1, pause: 30 }); await driver.click(p.x, p.y, { count: 2, pause: 30 }); await driver.click(p.x, p.y, { count: 3, pause: 600 });
  const g = await js(SEL_GEOMETRY);
  const lines = await js(`[...document.querySelectorAll('#editor .superdoc-page .superdoc-line')].filter(l => /This document|large blue text/.test(l.textContent) && !l.closest('.superdoc-page-header, .superdoc-page-footer')).map(l => {
    const b = l.getBoundingClientRect(); const runs = [...l.querySelectorAll('[data-pm-start]')].flatMap(e => [...e.getClientRects()]).filter(r => r.width > 0);
    return { top: Math.round(b.top), left: Math.round(b.left), right: Math.round(b.right), textRight: Math.round(Math.max(...runs.map(r => r.right))) }; })`);
  // every painted rectangle lies on one of the paragraph's lines and ends at most a mark's width after its text
  const problems = [];
  for (const r of g.rects) {
    const line = lines.find(l => Math.abs(l.top - r.y) <= 3);
    if (!line) { problems.push(['no line', r]); continue; }
    if (r.x + r.w > line.textRight + 12) problems.push(['past the text', r, line]);
  }
  const last = lines[lines.length - 1];
  const reachesLastText = g.rects.some(r => last && Math.abs(r.y - last.top) <= 3 && r.x + r.w >= last.textRight - 2);
  return { ok: lines.length === 2 && g.rects.length >= 2 && problems.length === 0 && reachesLastText && g.carets === 0, problems, rects: g.rects, lines, carets: g.carets };
}

// Starts the painted-caret watcher (see caretInvariant); stopCaretWatch returns what it saw.
function startCaretWatch(js) {
  // Sampled twice a frame: in a requestAnimationFrame callback (`raf`), and again just before the frame is painted
  // (`painted`: a ResizeObserver's first delivery comes after every rAF callback and layout, right before paint). A
  // state seen in `raf` but gone by `painted` was never on screen (SuperDoc redraws its overlay in a later rAF callback
  // of the same frame); only `painted` violations count.
  return js(`(() => { window.__viol = []; window.__rafOnly = 0; window.__frames = 0; window.__watch = true;
    const probe = () => {
      const L = document.querySelector('.presentation-editor__selection-layer--local');
      const vis = c => c.style.display !== 'none' && c.getBoundingClientRect().width > 0;
      const carets = L ? [...L.querySelectorAll('.presentation-editor__selection-caret')].filter(vis).length : 0;
      const rects = L ? [...L.querySelectorAll('.presentation-editor__selection-rect')].filter(e => e.style.display !== 'none').length : 0;
      // every caret painted anywhere in the window (header/footer editors, other layers), not only the body's layer
      const all = [...document.querySelectorAll('.presentation-editor__selection-caret')].filter(vis)
        .map(c => { const b = c.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), layer: c.parentElement && c.parentElement.className }; });
      const ed = window.__tekst.superdoc.activeEditor; const s = ed.state.selection; const a = document.activeElement;
      const bad = all.length > 1 || carets > 1 || (carets && (rects || !s.empty));
      return bad ? { carets, rects, sel: [s.from, s.to], all, hf: !!(ed.options && ed.options.isHeaderOrFooter), active: a && String(a.className || a.tagName).slice(0, 60), pmFocused: ed.view && ed.view.hasFocus(), frame: window.__frames } : null;
    };
    const tick = () => { if (!window.__watch) return; window.__frames++;
      const early = probe();
      const el = document.createElement('div'); el.style.cssText = 'position:fixed;width:1px;height:1px;left:-9px;top:-9px'; document.body.append(el);
      const ro = new ResizeObserver(() => { ro.disconnect(); el.remove(); const late = probe(); if (late) window.__viol.push({ ...late, early: !!early }); else if (early) window.__rafOnly++; });
      ro.observe(el);
      requestAnimationFrame(tick); };
    requestAnimationFrame(tick); return true; })()`);
}
const stopCaretWatch = js => js('(() => { window.__watch = false; return { frames: window.__frames, n: window.__viol.length, rafOnly: window.__rafOnly, first: window.__viol.slice(0, 5) }; })()');

async function caretInvariant(js, wc, driver) {
  await startCaretWatch(js);
  const key = (k, m = []) => { wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m }); wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m }); };
  const p = await driver.textPoint('features Tekst');
  const tri = async () => { await driver.click(p.x, p.y, { count: 1, pause: 30 }); await driver.click(p.x, p.y, { count: 2, pause: 30 }); await driver.click(p.x, p.y, { count: 3, pause: 300 }); };
  for (const k of ['Right', 'Down']) { await tri(); key(k); await wait(200); await tri(); key(k, ['shift']); await wait(200); }
  await driver.click(p.x, p.y, { pause: 200 });
  for (let i = 0; i < 6; i++) { key('Right', ['shift']); await wait(15); }
  for (let i = 0; i < 6; i++) { key('Left', ['shift']); await wait(15); }
  wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 4; i++) { wc.sendInputEvent({ type: 'mouseMove', x: p.x + i * 30, y: p.y + i * 5, button: 'left', modifiers: ['leftButtonDown'] }); await wait(40); }
  wc.sendInputEvent({ type: 'mouseUp', x: p.x + 120, y: p.y + 20, button: 'left', clickCount: 1 }); await wait(300);
  return stopCaretWatch(js);
}

async function headerFooterCarets(js, wc, driver) {
  const applied = await js("window.__tekst.pageNumbers.apply({ kind: 'footer', align: 'center', format: 'page', hideFirst: false })");
  await wait(1200);
  await startCaretWatch(js);
  const body = await driver.textPoint('features Tekst');
  const tri = async (q) => { await driver.click(q.x, q.y, { count: 1, pause: 30 }); await driver.click(q.x, q.y, { count: 2, pause: 30 }); await driver.click(q.x, q.y, { count: 3, pause: 300 }); };
  await tri(body);
  const foot = await driver.textPoint('Footer text');
  if (foot) {
    await driver.click(foot.x, foot.y, { count: 1, pause: 30 }); await driver.click(foot.x, foot.y, { count: 2, pause: 800 }); // into the footer
    await driver.shot('hf-footer-entered');
    await tri(foot);
    await driver.shot('hf-footer-triple');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Right' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Right' }); await wait(300);
  }
  const body2 = await driver.textPoint('features Tekst');
  await driver.click(body2.x, body2.y, { pause: 600 }); // back into the body
  await tri(body2);
  await driver.shot('hf-body-triple');
  await driver.click(body2.x, body2.y, { pause: 300 });
  const r = await stopCaretWatch(js);
  r.editables = await js(`[...document.querySelectorAll('[contenteditable=true]')].map(e => { const b = e.getBoundingClientRect(); return { cls: String(e.className).slice(0, 50), x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), focused: e === document.activeElement || e.contains(document.activeElement), caretColor: getComputedStyle(e).caretColor, op: getComputedStyle(e).opacity }; })`);
  return { applied, footer: !!foot, ...r };
}

async function pasteFixture(js, f, undo) {
  const run = code => js(code);
  const at = await run("window.__ed.find('end of the sample', 3)");
  await run(`window.__ed.set(${at})`); await wait(250);
  const before = await run('window.__ed.paras()');
  const images = "(() => { let n = 0; window.__tekst.superdoc.activeEditor.state.doc.descendants(x => { if (x.type.name === 'image' && x.attrs.rId && String(x.attrs.src).startsWith('word/media')) n++; }); return n; })()";
  const imgBefore = await run(images);
  await run(`window.__ed.paste(${JSON.stringify(f.text)}, ${JSON.stringify(f.html)})`); await wait(900);
  const e = f.expect;
  const r = await run(`(() => { const ed = window.__tekst.superdoc.activeEditor; const d = ed.state.doc; const paras = window.__ed.paras(); const marks = {};
    d.descendants(n => { if (n.isText) for (const m of n.marks) (marks[m.type.name] = marks[m.type.name] || []).push(n.text + (m.attrs && m.attrs.href ? '→' + m.attrs.href : '')); });
    const plain = {}; d.descendants(n => { if (n.isText) { const names = n.marks.map(m => m.type.name); for (const k of ['bold', 'italic']) if (!names.includes(k)) (plain[k] = plain[k] || []).push(n.text); } });
    const tables = []; d.descendants(n => { if (n.type.name === 'table') { const cells = []; n.descendants(c => { if (c.type.name === 'paragraph') { cells.push(c.textContent); return false; } }); tables.push(cells); return false; } });
    return { paras, marks, plain, tables, around: window.__ed.around(), lone: window.__ed.loneSurrogate() }; })()`);
  const problems = [];
  // the expected paragraphs, in order, after the paste point
  let i = Math.max(0, before.length - 2);
  for (const want of e.paras || []) {
    const list = want.startsWith('• ');
    const t = list ? want.slice(2) : want;
    const j = r.paras.findIndex((p, k) => k >= i && (list ? p.startsWith('• ') && p.includes(t) : (t === '' ? p === '' : p.includes(t))));
    if (j < 0) { problems.push('missing paragraph ' + JSON.stringify(want)); continue; }
    i = j + 1;
  }
  const has = (k, t) => (r.marks[k] || []).some(x => x.includes(t));
  for (const t of e.bold || []) if (!has('bold', t)) problems.push('not bold: ' + t);
  for (const t of e.italic || []) if (!has('italic', t)) problems.push('not italic: ' + t);
  for (const t of e.notBold || []) if (!(r.plain.bold || []).some(x => x.includes(t))) problems.push('bold: ' + t);
  if (e.link && !has('link', e.link[0] + '→' + e.link[1]) && !(r.marks.link || []).some(x => x.startsWith(e.link[0]) && x.endsWith(e.link[1]))) problems.push('no link ' + e.link.join(' '));
  if (e.lineBreakIn && !r.paras.some(p => /\n/.test(p) && p.includes(e.lineBreakIn))) problems.push('no line break before ' + e.lineBreakIn);
  if (e.table && !r.tables.some(c => e.table.every(t => c.includes(t)))) problems.push('no table ' + e.table.join('|'));
  if (e.image && (await run(images)) !== imgBefore + 1) problems.push('image not inserted (registered)');
  if (e.caretAfter && !r.around.split('‸')[0].endsWith(e.caretAfter)) problems.push('caret not after ' + JSON.stringify(e.caretAfter) + ': ' + r.around);
  if (r.lone) problems.push('broken character');
  await undo();
  const after = await run('window.__ed.paras()');
  if (JSON.stringify(after) !== JSON.stringify(before)) problems.push('undo did not restore: ' + JSON.stringify(after.slice(-4)));
  if (e.image && (await run(images)) !== imgBefore) problems.push('undo left the image');
  return { ok: problems.length === 0, problems, tail: r.paras.slice(-6), around: r.around };
}

async function imeChecks(wc, js, wait) {
  const res = [];
  const dbg = wc.debugger;
  try { dbg.attach('1.3'); } catch (e) { return [['DevTools input domain available', false, String(e)]]; }
  const cdp = (m, p) => dbg.sendCommand(m, p);
  const key = (type, k, code, vk) => cdp('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  const dead = async () => {
    await key('rawKeyDown', 'Dead', 'Equal', 229); await cdp('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 }); await key('keyUp', '´', 'Equal', 229); await wait(60);
    await key('rawKeyDown', 'Process', 'KeyE', 229); await cdp('Input.insertText', { text: 'é' }); await key('keyUp', 'e', 'KeyE', 69); await wait(300);
  };
  // a composition with a Backspace and an Enter inside it (both arrive as keyCode 229 while composing)
  const cjk = async () => {
    await key('rawKeyDown', 'Process', 'KeyN', 229);
    for (const t of ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん']) { await cdp('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }); await wait(20); }
    await key('rawKeyDown', 'Process', 'Backspace', 229); await cdp('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 }); await wait(20);
    await cdp('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 }); await wait(20);
    await key('rawKeyDown', 'Process', 'Enter', 229); await cdp('Input.insertText', { text: '日本' }); await wait(300);
  };
  const cases = [['paragraph start', 'Bosanski', 0, 0, ''], ['mid-word', 'Bosanski', 3, 0, 'Bos'], ['paragraph end', 'dnevnik.', 8, 0, 'đački dnevnik.'], ['list item', 'Second bullet', 6, 0, 'Second'], ['over a selection', 'Bosanski', 0, 8, '']];
  try {
    for (const [name, needle, off, len, pre] of cases) {
      for (const [kind, fn, typed] of [['´ e', dead, 'é'], ['にほん → 日本', cjk, '日本']]) {
        const a = await js(`window.__ed.find(${JSON.stringify(needle)}, ${off})`);
        await js(`window.__ed.set(${a}, ${a + len})`); await wait(250);
        const before = await js('window.__ed.around()');
        const parasBefore = await js('window.__ed.paras()');
        await fn();
        const after = await js('window.__ed.around()');
        const expected = len ? before.replace(/^.*‸/, '').replace(/^/, typed + '‸').replace(/^(.*?‸)/, m => m) : null;
        const ok = len ? after.startsWith(typed + '‸') && !after.includes(needle) : after.split('‸')[0].endsWith(pre + typed) && after.replace(typed + '‸', '‸') === before;
        const sameCount = (await js('window.__ed.paras()')).length === parasBefore.length;
        await js('window.__tekst.superdoc.activeEditor.commands.undo()'); await wait(300);
        const restored = JSON.stringify(await js('window.__ed.paras()')) === JSON.stringify(parasBefore);
        res.push([kind + ' at ' + name, ok && sameCount && restored, { before, after, sameCount, restored, expected }]);
      }
    }
  } finally { try { dbg.detach(); } catch (e) { /* gone */ } }
  return res;
}

module.exports = { editingChecks };
