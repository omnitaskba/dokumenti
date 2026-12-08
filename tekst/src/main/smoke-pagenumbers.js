'use strict';
// "pagenumbers" group of the hidden --smoke-test mode (see smoke.js): Insert ▸ Page Number through the real chooser
// (clicks and keys sent to the test windows' web contents only), on two fixture documents made by test/smoke.js
// (test/page-number-check.js: plain.docx without a header or footer, existing.docx with both). Checks the numbers painted
// on every page, undo / redo, Remove, the Bosnian and English texts, the first-page option, the header position, kept
// header / footer text, a page added, save -> reopen; saves the files test/smoke.js then unzips and checks (and a PDF).
// Run alone: TEKST_SMOKE_ONLY=pagenumbers npm run smoke.
const fs = require('fs');
const path = require('path');
const { makeDriver, focusPage } = require('./smoke-features');

const wait = ms => new Promise(r => setTimeout(r, ms));

// Renderer helpers (window.__pn): what each painted page shows in its header and footer, the body selection, history.
const HELPERS = `(() => {
  const E = () => window.__tekst.superdoc.activeEditor;
  const pages = () => [...document.querySelectorAll('#editor .superdoc-page')];
  const text = (p, sel) => { const e = p.querySelector(sel); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : ''; };
  window.__pn = {
    footers: () => pages().map(p => text(p, '.superdoc-page-footer')),
    headers: () => pages().map(p => text(p, '.superdoc-page-header')),
    pages: () => pages().length,
    sel: () => { const s = E().state.selection; return s.anchor + ':' + s.head; },
    setSel: (a, h = a) => { const st = E().state; const T = st.selection.constructor.findFrom(st.doc.resolve(0), 1, true).constructor; E().view.dispatch(st.tr.setSelection(T.create(st.doc, a, h))); return true; },
    find: (needle) => { let r = -1; E().state.doc.descendants((n, pos) => { if (r >= 0) return false; if (n.isText && n.text.includes(needle)) r = pos + n.text.indexOf(needle); }); return r; },
    history: () => E().presentationEditor.getHistoryState(),
    read: () => window.__tekst.pageNumbers.read(),
    popover: () => { const p = document.getElementById('popover'); if (!p || p.hidden) return null; return { text: p.innerText, remove: !!document.getElementById('pagenum-remove'), ok: (document.getElementById('pagenum-ok') || {}).textContent,
      checked: [...p.querySelectorAll('[role=radio][aria-checked=true]')].map(b => b.id), hideFirst: !!(document.getElementById('pagenum-hide-first') || {}).checked }; },
  };
  return true;
})()`;

async function pageNumberChecks({ openPath, applySettings, fixtures, shot, platform = process.platform }) {
  const failures = [];
  const notes = {};
  const files = {};
  const check = (name, ok, detail) => { notes[name] = ok ? 'ok' : 'FAIL'; if (!ok) failures.push(name + ': ' + JSON.stringify(detail)); };
  const mod = platform === 'darwin' ? 'meta' : 'control';
  const opened = [];

  // a window on a copy of a fixture, with the helpers and a driver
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
    await wait(800);
    focusPage(wc);
    await js(HELPERS);
    const drv = makeDriver(wc, js, name => shot(wc, 'pagenum-' + name));
    const pn = expr => js(`window.__pn.${expr}`);
    // painted headers / footers once they satisfy `ok` (they repaint a moment after a change)
    const painted = async (ok, ms = 5000) => {
      let last;
      await drv.until(async () => { last = { pages: await pn('pages()'), headers: await pn('headers()'), footers: await pn('footers()') }; return ok(last); }, ms, 200);
      return last;
    };
    // the chooser opened with a real click on Insert ▸ Page Number
    const chooser = async () => {
      await drv.clickSel('#tab-insert');
      await drv.clickSel('#btn-pagenumber');
      return drv.until(() => pn('popover()'), 3000);
    };
    const choose = async ({ kind, align, format, hideFirst }, name) => {
      const before = await chooser();
      if (kind) await drv.clickSel(`#pagenum-kind-${kind}`);
      if (align) await drv.clickSel(`#pagenum-align-${align}`);
      if (format) await drv.clickSel(`#pagenum-format-${format}`);
      if (hideFirst !== undefined && (await pn('popover()')).hideFirst !== hideFirst) await drv.clickSel('#pagenum-hide-first');
      const state = await pn('popover()');
      if (name) await drv.shot(name);
      await drv.clickSel('#pagenum-ok');
      await wait(300);
      return { before, state };
    };
    const key = async (keyCode, modifiers = []) => { await drv.combo(keyCode, modifiers); await wait(200); };
    const save = async (target) => {
      fs.rmSync(target, { force: true });
      d.smokeTarget = target; d.savedTo = null;
      wc.send('menu', 'saveAs');
      for (let i = 0; i < 150 && !d.savedTo; i++) await wait(100);
      return !!d.savedTo && fs.existsSync(target);
    };
    return { d, wc, js, drv, pn, painted, chooser, choose, key, save };
  };
  const nums = n => Array.from({ length: n }, (_, i) => String(i + 1));
  const setLanguage = async (lang, ws) => {
    applySettings({ language: lang });
    for (const w of ws) {
      for (let i = 0; i < 150; i++) { await wait(100); if (await w.js(`window.__tekst.language() === ${JSON.stringify(lang)} && window.__tekst.isReady()`)) break; }
      await wait(1200); // the editor is rebuilt: helpers again
      await w.js(HELPERS);
    }
  };

  try {
    // ---- A. plain.docx (no header or footer): footer, centre, "1"
    const A = await open(fixtures.plain, 'a');
    const at = await A.pn("find('Body line 7')");
    await A.pn(`setSel(${at + 2}, ${at + 6})`);
    const sel0 = await A.pn('sel()');
    const h0 = await A.pn('history()');
    const r1 = await A.choose({}, 'chooser-en');
    check('chooser opens with the defaults (footer, center, "1", not hidden on the first page), no Remove',
      !!r1.before && JSON.stringify(r1.before.checked) === '["pagenum-kind-footer","pagenum-align-center","pagenum-format-page"]' && !r1.before.hideFirst && !r1.before.remove && r1.before.ok === 'Insert',
      r1.before);
    const p1 = await A.painted(p => p.pages >= 3 && JSON.stringify(p.footers) === JSON.stringify(nums(p.pages)));
    check('footer "1": every painted page shows its number (1, 2, 3, …)', p1.pages >= 3 && JSON.stringify(p1.footers) === JSON.stringify(nums(p1.pages)), p1);
    check('the body selection is not disturbed', (await A.pn('sel()')) === sel0, { before: sel0, after: await A.pn('sel()') });
    const h1 = await A.pn('history()');
    check('one undo step', h1.undoDepth === h0.undoDepth + 1, { h0, h1 });
    check('the document is marked as changed', await A.js('window.__tekst.isDirty()'));
    const loose = await A.js("[...document.body.children].filter(c => c.classList.contains('sd-editor-scoped')).length");
    check('no header / footer editor left over the window (off-screen host)', loose === 0, loose);
    await A.drv.shot('footer-numbers');
    // a page added: the numbers follow
    const pagesBefore = p1.pages;
    await A.drv.caretAtEnd('Body line 30 of a page-number test document.');
    await A.drv.combo('Enter', [mod]); // ⌘↩ page break
    const p1b = await A.painted(p => p.pages === pagesBefore + 1 && JSON.stringify(p.footers) === JSON.stringify(nums(p.pages)));
    check('a page added (⌘↩): it is numbered too', p1b.pages === pagesBefore + 1 && JSON.stringify(p1b.footers) === JSON.stringify(nums(p1b.pages)), p1b);
    await A.drv.combo('z', [mod]); // undo the page break
    const p1c = await A.painted(p => p.pages === pagesBefore && JSON.stringify(p.footers) === JSON.stringify(nums(p.pages)));
    check('undo of the page break: the numbers follow again', p1c.pages === pagesBefore, p1c);
    await A.pn(`setSel(${at + 2}, ${at + 6})`);
    // undo / redo of the insertion
    await A.key('z', [mod]);
    const pu = await A.painted(p => p.footers.every(f => f === ''));
    check('⌘Z removes the page numbers in one step', pu.footers.every(f => f === ''), pu);
    check('…and leaves the body selection alone', (await A.pn('sel()')) === sel0, await A.pn('sel()'));
    await A.key('z', [mod, 'shift']);
    const pr = await A.painted(p => JSON.stringify(p.footers) === JSON.stringify(nums(p.pages)));
    check('⇧⌘Z puts them back', JSON.stringify(pr.footers) === JSON.stringify(nums(pr.pages)), pr);
    // Remove (offered now), and undo of the removal
    const before2 = await A.chooser();
    check('the chooser now shows Update and Remove', !!before2 && before2.remove && before2.ok === 'Update', before2);
    await A.drv.clickSel('#pagenum-remove');
    const prm = await A.painted(p => p.footers.every(f => f === ''));
    check('Remove page numbers', prm.footers.every(f => f === '') && !(await A.pn('read()')).exists, prm);
    await A.key('z', [mod]);
    const prm2 = await A.painted(p => JSON.stringify(p.footers) === JSON.stringify(nums(p.pages)));
    check('undo of Remove brings them back', JSON.stringify(prm2.footers) === JSON.stringify(nums(prm2.pages)), prm2);
    files.footer = path.join(fixtures.outDir, 'saved-footer.docx');
    check('save (footer)', await A.save(files.footer));

    // ---- B. existing.docx (header and footer text of its own), in Bosnian: header, right, "Stranica n od N", not on page 1
    const B = await open(fixtures.existing, 'b');
    await setLanguage('bs', [A, B]);
    const r2 = await B.choose({ kind: 'header', align: 'right', format: 'pageOfTotal', hideFirst: true }, 'chooser-bs');
    check('the chooser in Bosnian', !!r2.before && /Broj stranice/.test(r2.before.text) && /Zaglavlje/.test(r2.before.text) && /Podnožje/.test(r2.before.text) && /Sredina/.test(r2.before.text) &&
      /Stranica 1 od 3/.test(r2.before.text) && /Ne prikazuj na prvoj stranici/.test(r2.before.text) && r2.before.ok === 'Umetni', r2.before);
    const HDR = 'Existing header text', FTR = 'Existing footer text';
    const wantB = p => p.pages >= 3 && p.headers[0] === HDR && p.headers.slice(1).every((h, i) => h === `Stranica ${i + 2} od ${p.pages}${HDR}`) && p.footers.every(f => f === FTR);
    const p2 = await B.painted(wantB);
    check('header "Stranica n od N", right, none on the first page; the existing header and footer text kept on every page', wantB(p2), p2);
    const align = await B.js(`(() => { const h = document.querySelectorAll('#editor .superdoc-page')[1].querySelector('.superdoc-page-header'); const l = [...h.querySelectorAll('.superdoc-line')].find(x => x.textContent.includes('Stranica'));
      if (!l) return null; const t = [...l.querySelectorAll('span')].filter(s => s.textContent.trim()).map(s => s.getBoundingClientRect()); const hb = h.getBoundingClientRect(); return { right: Math.round(hb.right - Math.max(...t.map(r => r.right))), left: Math.round(Math.min(...t.map(r => r.left)) - hb.left) }; })()`);
    check('…aligned right', !!align && align.right < align.left, align);
    await B.drv.shot('header-bs');
    // reopen the chooser: it shows the document's page numbers
    const back = await B.chooser();
    check('the chooser shows the current settings', !!back && JSON.stringify(back.checked) === '["pagenum-kind-header","pagenum-align-right","pagenum-format-pageOfTotal"]' && back.hideFirst && back.remove, back);
    await B.key('Escape');
    // Export as PDF
    files.pdf = path.join(fixtures.outDir, 'saved-header.pdf');
    fs.rmSync(files.pdf, { force: true });
    B.d.smokePdfTarget = files.pdf; B.d.lastPrint = null;
    await B.js("window.__tekst.command('exportPdf')");
    const lp = await B.drv.until(() => B.d.lastPrint, 60000, 250);
    files.pdfPages = p2.pages;
    check('Export as PDF', !!lp && lp.ok && fs.existsSync(files.pdf), lp);
    files.header = path.join(fixtures.outDir, 'saved-header.docx');
    check('save (header)', await B.save(files.header));

    // ---- C. the saved file reopened: still there, recognised as Slova's page numbers
    const C = await open(files.header, 'c');
    const p3 = await C.painted(wantB, 8000);
    check('reopened: the numbers are painted as before', wantB(p3), p3);
    const r3 = await C.pn('read()');
    check('reopened: recognised (header, right, "Stranica n od N", not on the first page)', r3.exists && r3.kind === 'header' && r3.align === 'right' && r3.format === 'pageOfTotal' && r3.hideFirst, r3);
    // ---- D. in English, on the reopened file: footer, "Page n of N", centre, on every page: the header number moves
    await setLanguage('en', [A, B, C]);
    await C.choose({ kind: 'footer', align: 'center', format: 'pageOfTotal', hideFirst: false }, 'chooser-en-page-of');
    const wantD = p => p.pages >= 3 && p.headers.every(h => h === HDR) && p.footers.every((f, i) => f === `${FTR}Page ${i + 1} of ${p.pages}`);
    const p4 = await C.painted(wantD);
    check('English "Page n of N" in the footer, also on page 1 (the first-page footer keeps its text); the header number gone', wantD(p4), p4);
    await C.drv.shot('footer-en');
    await C.key('z', [mod]);
    const p5 = await C.painted(wantB);
    check('undo: back to the Bosnian header numbers', wantB(p5), p5);
  } catch (e) {
    failures.push('exception: ' + (e && e.stack || e));
  } finally {
    for (const d of opened) { d.forceClose = true; if (!d.win.isDestroyed()) d.win.close(); }
    await wait(500);
  }
  return { ok: failures.length === 0, failures, notes, files };
}

module.exports = { pageNumberChecks };
