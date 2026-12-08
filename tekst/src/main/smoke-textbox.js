'use strict';
// "textbox" group of the hidden --smoke-test mode (see smoke.js): Insert ▸ Text Box through the real UI (clicks, drags
// and keys sent to the test windows' web contents only), on the fixtures test/smoke.js made (test/textbox-check.js:
// textbox-plain.docx without a box, textbox-word.docx with a text box written the way Word writes one). Checks the
// painted box, typing and formatting inside it, selecting it by its edge, moving and resizing it with SuperDoc's
// handles (also at 150 % zoom), keeping it on the page, the border option, delete, undo / redo of each, save -> reopen,
// the Word file (painted in place, edited, saved), Export as PDF; saves the files test/smoke.js then unzips and checks.
// Run alone: TEKST_SMOKE_ONLY=textbox npm run smoke.
const fs = require('fs');
const path = require('path');
const { makeDriver, focusPage } = require('./smoke-features');

const wait = ms => new Promise(r => setTimeout(r, ms));

// Renderer helpers (window.__tb): the boxes in the model and as painted.
const HELPERS = `(() => {
  const E = () => window.__tekst.superdoc.activeEditor;
  const zoom = () => (window.__tekst.ui.zoom.getSnapshot().value || 100) / 100;
  window.__tb = {
    boxes: () => { const out = []; E().state.doc.descendants((n, pos) => { if (n.type.name === 'shapeContainer') { const a = n.attrs, m = a.marginOffset || {};
      out.push({ pos, x: m.horizontal, y: m.top, w: a.width, h: a.height, border: !!a.strokeColor && a.strokeWidth > 0, text: n.textContent, rel: (a.anchorData || {}).hRelativeFrom + '/' + (a.anchorData || {}).vRelativeFrom }); return false; } }); return out; },
    // painted boxes: client rect, and position relative to their page in document px
    painted: () => [...document.querySelectorAll('#editor .superdoc-page .superdoc-textbox-shape')].map(e => { const f = e.closest('.superdoc-drawing-fragment') || e; const b = f.getBoundingClientRect(); const pg = f.closest('.superdoc-page'); const p = pg.getBoundingClientRect(); const z = zoom();
      const cs = getComputedStyle(e); const svgStroke = [...e.querySelectorAll('rect, path')].map(s => s.getAttribute('stroke')).filter(Boolean);
      return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), x: Math.round((b.left - p.left) / z), y: Math.round((b.top - p.top) / z), w: Math.round(b.width / z), h: Math.round(b.height / z),
        page: +pg.dataset.pageIndex, text: f.innerText.replace(/\\s+/g, ' ').trim(), border: cs.borderTopStyle !== 'none' && parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopWidth + ' ' + cs.borderTopColor : (svgStroke.filter(s => s !== 'none').join(',') || 'none') }; }),
    page: () => { const p = document.querySelector('#editor .superdoc-page').getBoundingClientRect(); const z = zoom(); return { l: p.left, t: p.top, w: Math.round(p.width / z), h: Math.round(p.height / z), z }; },
    sel: () => { const s = E().state.selection; const $f = s.$from; let inBox = false; for (let d = $f.depth; d > 0; d--) if ($f.node(d).type.name === 'shapeTextbox') inBox = true; return { from: s.from, to: s.to, node: s.node ? s.node.type.name : null, inBox }; },
    body: () => { const out = []; E().state.doc.forEach(n => { if (n.type.name !== 'shapeContainer') out.push(n.textContent); }); return out; },
    marks: (needle) => { let r = null; E().state.doc.descendants((n, pos, parent) => { if (r) return false; if (n.isText && n.text.includes(needle)) r = { marks: n.marks.map(m => m.type.name), run: parent.type.name === 'run' ? Object.keys(parent.attrs.runProperties || {}) : [] }; }); return r; },
    overlay: () => { const o = document.querySelector('.superdoc-textbox-resize-overlay'); if (!o) return null; const b = o.getBoundingClientRect(); const h = {}; for (const e of o.querySelectorAll('.resize-handle')) { const r = e.getBoundingClientRect(); h[(String(e.className).match(/resize-handle--(nw|ne|sw|se)/) || [])[1]] = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; } return { l: b.left, t: b.top, w: b.width, h: b.height, handles: h }; },
    current: () => window.__tekst.textBoxes.current(),
    // the end of the painted text of needle inside a box (a point just after it)
    textEnd: (needle) => { for (const e of document.querySelectorAll('#editor .superdoc-textbox-shape [data-pm-start]')) { if (e.children.length || !e.textContent.includes(needle)) continue; const r = document.createRange(); const t = e.firstChild; const i = e.textContent.indexOf(needle) + needle.length; r.setStart(t, i - 1); r.setEnd(t, i); const b = r.getBoundingClientRect(); return { x: Math.round(b.right - 1), y: Math.round(b.top + b.height / 2) }; } return null; },
  };
  return true;
})()`;

async function textboxChecks({ openPath, fixtures, shot, platform = process.platform }) {
  const failures = [];
  const notes = {};
  const files = {};
  const check = (name, ok, detail) => { notes[name] = ok ? 'ok' : 'FAIL'; if (!ok) failures.push(name + ': ' + JSON.stringify(detail)); return ok; };
  const mod = platform === 'darwin' ? 'meta' : 'control';
  const opened = [];
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

  const open = async (file, tag) => {
    const copy = path.join(fixtures.outDir, tag + '-' + path.basename(file));
    if (copy !== file) fs.copyFileSync(file, copy);
    const d = await openPath(copy);
    if (!d) throw new Error('could not open ' + copy);
    opened.push(d);
    await d.ready;
    const wc = d.win.webContents;
    const js = code => wc.executeJavaScript(code);
    for (let i = 0; i < 100 && !(await js("window.__tekst.isReady() && document.querySelectorAll('#editor .superdoc-page').length > 0")); i++) await wait(100);
    d.win.setContentSize(1300, 860);
    await wait(1000);
    focusPage(wc);
    await js(HELPERS);
    const drv = makeDriver(wc, js, name => shot(wc, 'textbox-' + name));
    const tb = expr => js(`window.__tb.${expr}`);
    const key = async (keyCode, modifiers = []) => { await drv.combo(keyCode, modifiers); await wait(250); };
    const undo = () => key('z', [mod]);
    const redo = () => key('z', [mod, 'shift']);
    // a drag with real mouse events: down, moves in steps, up
    const drag = async (from, dx, dy, steps = 6) => {
      wc.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y });
      wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
      await wait(80);
      for (let i = 1; i <= steps; i++) { wc.sendInputEvent({ type: 'mouseMove', x: Math.round(from.x + dx * i / steps), y: Math.round(from.y + dy * i / steps), button: 'left', modifiers: ['leftButtonDown'] }); await wait(40); }
      wc.sendInputEvent({ type: 'mouseUp', x: from.x + dx, y: from.y + dy, button: 'left', clickCount: 1 });
      await wait(700);
    };
    // the painted box once it matches `ok` (repainted a moment after a change)
    const paintedWhen = async (ok, ms = 4000) => { let last; await drv.until(async () => { last = await tb('painted()'); return ok(last); }, ms, 150); return last; };
    // select the box with a real click on its left edge
    const selectByEdge = async () => {
      const p = (await tb('painted()'))[0];
      await drv.click(p.l + 2, Math.round((p.t + p.b) / 2), { pause: 500 });
      return tb('sel()');
    };
    const save = async (target) => {
      fs.rmSync(target, { force: true });
      d.smokeTarget = target; d.savedTo = null;
      wc.send('menu', 'saveAs');
      for (let i = 0; i < 150 && !d.savedTo; i++) await wait(100);
      return !!d.savedTo && fs.existsSync(target);
    };
    return { d, wc, js, drv, tb, key, undo, redo, drag, paintedWhen, selectByEdge, save };
  };

  try {
    // ---- A. Insert ▸ Text Box on a document without one
    const A = await open(fixtures.plain, 'a');
    const pg = await A.tb('page()');
    const anchorAt = await A.drv.textPoint('Body line 3 under');
    await A.drv.click(anchorAt.x, anchorAt.y, { pause: 400 });
    const caretTop = await A.js("(() => { const l = [...document.querySelectorAll('#editor .superdoc-page .superdoc-line')].find(x => x.textContent.includes('Body line 3 under')); return l.getBoundingClientRect().top; })()");
    const bodyBefore = await A.tb('body()');
    // the menu item exists in the Insert menu
    const { Menu } = require('electron');
    const item = Menu.getApplicationMenu() && Menu.getApplicationMenu().getMenuItemById('textBox');
    check('Insert menu has Text Box', !!item && item.label === 'Text Box', item && item.label);
    // the ribbon: Insert ▸ Text Box ▸ Insert Text Box
    await A.drv.clickSel('#tab-insert');
    await A.drv.clickSel('#btn-textbox');
    const pop = await A.drv.until(() => A.js("(() => { const p = document.getElementById('popover'); return p && !p.hidden && document.getElementById('textbox-insert') ? { text: p.innerText, border: document.getElementById('textbox-border').checked } : null; })()"), 3000);
    check('ribbon chooser: Border (on) and Insert Text Box', !!pop && pop.border && /Border/.test(pop.text) && /Insert Text Box/.test(pop.text), pop);
    await A.drv.shot('chooser');
    await A.drv.clickSel('#textbox-insert');
    const p1 = await A.paintedWhen(p => p.length === 1);
    const m1 = await A.tb('boxes()');
    const s1 = await A.tb('sel()');
    // expected: 240 × 96 px, centred in the text column (1 inch margins on A4: 96 .. 794-96), top at the caret's line
    const wantX = Math.round(96 + (pg.w - 192 - 240) / 2), wantY = Math.round((caretTop - pg.t) / pg.z);
    check('inserted: one text box in the model, page-relative, 240×96 at the caret\'s line, centred in the column', m1.length === 1 && m1[0].rel === 'page/page' && m1[0].w === 240 && m1[0].h === 96 && near(m1[0].x, wantX) && near(m1[0].y, wantY, 3), { m1, wantX, wantY });
    check('painted where the model says (page-relative px), with a border', p1.length === 1 && near(p1[0].x, m1[0].x) && near(p1[0].y, m1[0].y) && near(p1[0].w, 240) && near(p1[0].h, 96) && p1[0].border !== 'none', p1);
    check('the caret is inside the box', s1.inBox && s1.from === s1.to, s1);
    check('the body text is unchanged', JSON.stringify(await A.tb('body()')) === JSON.stringify(bodyBefore), await A.tb('body()'));
    files.insertRect = m1[0];
    await A.drv.shot('inserted');
    // undo / redo of the insert
    await A.undo();
    const u1 = await A.tb('boxes()');
    await A.redo();
    const r1 = await A.tb('boxes()');
    check('undo removes the box, redo puts it back', u1.length === 0 && r1.length === 1 && r1[0].x === m1[0].x, { u1, r1 });

    // ---- typing and formatting inside
    const into = await A.drv.centerOf('#editor .superdoc-textbox-shape');
    await A.drv.click(into.x, into.y, { pause: 400 });
    const s2 = await A.tb('sel()');
    check('a click inside the box puts the caret in the box', s2.inBox, s2);
    await A.drv.type('box text one');
    await A.key('b', [mod]);
    await A.drv.type(' bold');
    await A.key('b', [mod]);
    await wait(500);
    const m2 = await A.tb('boxes()');
    const p2 = await A.paintedWhen(p => p.length === 1 && p[0].text.includes('box text one bold'));
    const bold = await A.tb("marks(' bold')");
    check('typed text goes into the box (model and painted), not into the body', m2[0].text === 'box text one bold' && p2[0].text.includes('box text one bold') && JSON.stringify(await A.tb('body()')) === JSON.stringify(bodyBefore), { m2, p2, body: await A.tb('body()') });
    check('⌘B inside the box makes the text bold', !!bold && (bold.marks.includes('bold') || bold.run.includes('bold')), bold);
    await A.drv.shot('typed');
    await A.undo();
    const u2 = await A.tb('boxes()');
    check('undo takes typing in the box back', u2.length === 1 && u2[0].text !== 'box text one bold', u2);
    await A.redo();

    // ---- select by the edge, move by dragging, resize by a handle (SuperDoc's overlay)
    const s3 = await A.selectByEdge();
    const ov = await A.tb('overlay()');
    check('a click on the edge selects the box (handles shown)', s3.node === 'shapeContainer' && !!ov && Object.keys(ov.handles).length === 4, { s3, ov });
    await A.drv.shot('selected');
    const before = (await A.tb('boxes()'))[0];
    await A.drag({ x: Math.round(ov.l + ov.w / 2), y: Math.round(ov.t + ov.h / 2) }, 120, 80);
    const moved = (await A.tb('boxes()'))[0];
    const pm = await A.paintedWhen(p => p.length === 1 && near(p[0].x, moved.x) && near(p[0].y, moved.y));
    check('drag moves the box by the mouse distance (model and painted)', near(moved.x, before.x + 120) && near(moved.y, before.y + 80) && moved.w === before.w && near(pm[0].x, moved.x), { before, moved, pm });
    await A.drv.shot('moved');
    await A.undo();
    const um = (await A.tb('boxes()'))[0];
    await A.redo();
    const rm = (await A.tb('boxes()'))[0];
    check('undo / redo of the move, one step each', um.x === before.x && um.y === before.y && rm.x === moved.x && rm.y === moved.y, { um, rm });
    await A.selectByEdge();
    const ov2 = await A.tb('overlay()');
    await A.drag(ov2.handles.se, 60, 40);
    const sized = (await A.tb('boxes()'))[0];
    const ps = await A.paintedWhen(p => p.length === 1 && near(p[0].w, sized.w) && near(p[0].h, sized.h));
    check('the corner handle resizes the box (model and painted), position kept', near(sized.w, moved.w + 60) && near(sized.h, moved.h + 40) && sized.x === moved.x && sized.y === moved.y && near(ps[0].w, sized.w), { moved, sized, ps });
    await A.undo();
    const us = (await A.tb('boxes()'))[0];
    await A.redo();
    const rs = (await A.tb('boxes()'))[0];
    check('undo / redo of the resize', us.w === moved.w && us.h === moved.h && rs.w === sized.w && rs.h === sized.h, { us, rs });
    // kept on the page: dragged far past the right and bottom edges
    await A.selectByEdge();
    const ov3 = await A.tb('overlay()');
    await A.drag({ x: Math.round(ov3.l + ov3.w / 2), y: Math.round(ov3.t + ov3.h / 2) }, 900, 900, 10);
    const clamped = (await A.tb('boxes()'))[0];
    check('a box dragged off the page stays on it (clamped to the page edge)', clamped.x === pg.w - clamped.w && clamped.y === pg.h - clamped.h, { clamped, page: pg });
    await A.undo();
    const uc = (await A.tb('boxes()'))[0];
    check('…and undo puts it back', uc.x === sized.x && uc.y === sized.y, uc);
    // at 150 % zoom the box follows the mouse (document px = screen px / zoom)
    await A.js('window.__tekst.setZoom(150)');
    await wait(1200);
    await A.selectByEdge();
    const ov4 = await A.tb('overlay()');
    const z0 = (await A.tb('boxes()'))[0];
    await A.drag({ x: Math.round(ov4.l + ov4.w / 2), y: Math.round(ov4.t + ov4.h / 2) }, -150, -60);
    const z1 = (await A.tb('boxes()'))[0];
    await A.selectByEdge();
    const ov5 = await A.tb('overlay()');
    await A.drag(ov5.handles.se, 30, 30);
    const z2 = (await A.tb('boxes()'))[0];
    check('at 150 % zoom: moved 150×60 screen px = 100×40 document px, resized 30 screen px = 20 px', near(z1.x, z0.x - 100) && near(z1.y, z0.y - 40) && near(z2.w, z1.w + 20) && near(z2.h, z1.h + 20), { z0, z1, z2 });
    await A.drv.shot('zoom150');
    await A.undo(); await A.undo();
    await A.js('window.__tekst.setZoom(100)');
    await wait(1200);

    // ---- border off / on (the chooser, with the box selected)
    await A.selectByEdge();
    await A.drv.clickSel('#btn-textbox');
    await A.drv.until(() => A.js("!!document.getElementById('textbox-border')"), 3000);
    const wasOn = await A.js("document.getElementById('textbox-border').checked");
    await A.drv.clickSel('#textbox-border');
    await wait(600);
    await A.key('Escape');
    const nb = (await A.tb('boxes()'))[0];
    const pnb = await A.paintedWhen(p => p.length === 1 && p[0].border === 'none');
    check('Border unchecked: the box has no border (model and painted)', wasOn && !nb.border && pnb[0].border === 'none', { wasOn, nb, pnb });
    await A.drv.shot('no-border');
    await A.undo();
    const ub = (await A.tb('boxes()'))[0];
    await A.redo();
    const rb = (await A.tb('boxes()'))[0];
    check('undo / redo of the border change', ub.border && !rb.border, { ub, rb });

    // ---- save (border off, moved and resized, text) -> reopen
    const final = (await A.tb('boxes()'))[0];
    files.created = path.join(fixtures.outDir, 'saved-textbox.docx');
    files.createdBox = final;
    check('save', await A.save(files.created));
    const B = await open(files.created, 'b');
    const mb = await B.tb('boxes()');
    const pb = await B.paintedWhen(p => p.length === 1);
    check('reopened: the box in the same place and size, same text, no border', mb.length === 1 && mb[0].x === final.x && mb[0].y === final.y && mb[0].w === final.w && mb[0].h === final.h && mb[0].text === final.text && !mb[0].border && pb.length === 1 && near(pb[0].x, final.x) && near(pb[0].y, final.y), { mb, pb, final });
    check('reopened: the body text is as it was (the anchor paragraph whole)', JSON.stringify(await B.tb('body()')) === JSON.stringify(bodyBefore), await B.tb('body()'));
    await B.drv.shot('reopened');

    // ---- delete (Backspace on the selected box), undo
    const sd = await B.selectByEdge();
    await B.key('Backspace');
    const del = await B.tb('boxes()');
    const pdel = await B.paintedWhen(p => p.length === 0);
    await B.undo();
    const back = await B.tb('boxes()');
    check('Backspace on the selected box deletes it; undo brings it back', sd.node === 'shapeContainer' && del.length === 0 && pdel.length === 0 && back.length === 1 && back[0].text === final.text, { sd, del, back });
    const s4 = await B.selectByEdge();
    await B.key('Delete');
    const del2 = await B.tb('boxes()');
    await B.undo();
    check('Delete does the same', s4.node === 'shapeContainer' && del2.length === 0 && (await B.tb('boxes()')).length === 1, { s4, del2 });

    // ---- C. a text box written by Word: painted in place, editable, saved
    const C = await open(fixtures.word, 'c');
    const mc = await C.tb('boxes()');
    const pcw = await C.paintedWhen(p => p.length === 1);
    check('Word text box: imported as a page-relative box at 2" × 5", 2.5" × 1", with its text and border', mc.length === 1 && mc[0].rel === 'page/page' && mc[0].x === 192 && mc[0].y === 480 && mc[0].w === 240 && mc[0].h === 96 && mc[0].text === 'Word text box line oneSecond line in the box' && mc[0].border, mc);
    check('Word text box: painted at that place on page 1', pcw.length === 1 && pcw[0].page === 0 && near(pcw[0].x, 192) && near(pcw[0].y, 480) && pcw[0].text.includes('Word text box line one'), pcw);
    check('Word text box: the paragraph it is anchored in stays one paragraph', (await C.tb('body()')).includes('Anchor paragraph text. After the box.'), await C.tb('body()'));
    await C.drv.shot('word');
    const end = await C.tb("textEnd('line one')");
    await C.drv.click(end.x, end.y, { pause: 400 });
    await C.drv.type(' edited');
    const ce = await C.tb('boxes()');
    check('Word text box: its text can be edited', ce[0].text.startsWith('Word text box line one edited'), ce);
    files.word = path.join(fixtures.outDir, 'saved-word-textbox.docx');
    check('save (Word file)', await C.save(files.word));
    // Export as PDF (the Word file, edited)
    files.pdf = path.join(fixtures.outDir, 'saved-word-textbox.pdf');
    fs.rmSync(files.pdf, { force: true });
    C.d.smokePdfTarget = files.pdf; C.d.lastPrint = null;
    await C.js("window.__tekst.command('exportPdf')");
    const lp = await C.drv.until(() => C.d.lastPrint, 60000, 250);
    check('Export as PDF', !!lp && lp.ok && fs.existsSync(files.pdf), lp);
  } catch (e) {
    failures.push('exception: ' + (e && e.stack || e));
  } finally {
    for (const d of opened) { d.forceClose = true; if (!d.win.isDestroyed()) d.win.close(); }
    await wait(500);
  }
  return { ok: failures.length === 0, failures, notes, files };
}

module.exports = { textboxChecks };
