'use strict';
// Hidden `--smoke-test <file.docx> [--smoke-out <saved.docx>]` mode of the packaged app.
// Opens the file, waits for SuperDoc to render, checks key text is in the DOM, types a marker
// sentence with real input events, switches the UI language to Bosnian and back (checking the
// toolbar and the native menu), saves through the normal Save As path to a new file, prints one
// `SMOKE OK: …` line and exits 0 (or `SMOKE FAIL: …` and exit 1).
// main.js points userData at a temporary directory in this mode, so real settings are untouched.
const { app, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('./settings');

const MARKER = 'Tekst smoke marker čćžšđ ČĆŽŠĐ.';
const { featureChecks, paintedTextPoint } = require('./smoke-features');
const EXPECT = ['Tekst Sample Document', 'Introduction', 'čćžšđ', 'Sarajevo', 'First bullet point', 'Step two', 'header text', 'Footer text'];
const wait = ms => new Promise(r => setTimeout(r, ms));

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

// Viewport point just inside the end of the last painted occurrence of `needle` (only drawn text:
// see paintedTextPoint in smoke-features.js).
const rectAtEndOf = needle => paintedTextPoint(needle, 'end', -1);

async function clickAtEndOf(wc, js, needle) {
  if (!(await js(rectAtEndOf(needle)))) return false;
  await wait(300);
  const pos = await js(rectAtEndOf(needle));
  wc.focus();
  wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await wait(300);
  return true;
}

// Labels visible in the UI for a given language: our toolbar, SuperDoc's toolbar, the native menu.
const UI_LABELS = `(() => {
  return { saveAs: document.querySelector('#filebar [data-i18n="toolbar.saveAs"]').textContent,
    newTip: document.querySelector('#filebar [data-cmd=new]').getAttribute('aria-label'),
    // SuperDoc tooltips (shown on hover) come from ui.toolbar.strings; its aria-labels are fixed English
    superdoc: ['bold', 'italic', 'undo', 'list'].map(n => { const it = window.__tekst.superdoc.toolbar.getToolbarItemByName(n); return it && it.tooltip && (it.tooltip.value ?? it.tooltip); }),
    lang: window.__tekst.language(), ready: window.__tekst.isReady() };
})()`;

function menuLabels() {
  const m = Menu.getApplicationMenu();
  const get = id => (m.getMenuItemById(id) || {}).label;
  const recentItem = m.getMenuItemById('openRecent');
  return { file: get('file'), edit: get('edit'), save: get('save'), saveAs: get('saveAs'), settings: get('settings'),
    openRecent: get('openRecent'), clearRecent: recentItem && recentItem.submenu ? (recentItem.submenu.items.find(i => i.id === 'clearRecent') || {}).label : null,
    print: get('print'), exportPdf: get('exportPdf'), findReplace: get('findReplace'), insert: get('insert'), pageBreak: get('pageBreak') };
}


// ------------------------------------------------------------------ Dokumenti look checks

// Root, accent and the five icon-only primary buttons.
const CHROME_FACTS = `(() => {
  const root = document.documentElement;
  const resolve = v => { const d = document.createElement('div'); d.style.color = v; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
  const buttons = [...document.querySelectorAll('#filebar button[data-cmd]')].map(b => ({
    cmd: b.dataset.cmd, cls: b.className, aria: b.getAttribute('aria-label') || '', title: b.hasAttribute('title'),
    text: b.innerText.trim(), svg: !!b.querySelector('svg'), tip: !!(b.closest('.dk-tip') && b.closest('.dk-tip').querySelector('.dk-tooltip')) }));
  return { app: root.dataset.app, rootClass: root.className, accent: resolve('var(--accent)'), indigo: resolve('var(--tekst)'),
    accentVar: getComputedStyle(root).getPropertyValue('--accent').trim(), filebarPanel: document.getElementById('filebar').className,
    toolbarPanel: document.getElementById('options').className, buttons };
})()`;

const BOXES = `(() => {
  const r = s => { const b = document.querySelector(s).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const sd = document.querySelector('#toolbar .superdoc-toolbar');
  const opt = document.getElementById('options');
  return { w: innerWidth, filebar: r('#filebar'), toolbar: r('#options'), tabs: r('#groups .dk-tabs'), editor: r('#editor'), status: r('#status'),
    sdOverflow: sd ? sd.scrollWidth - sd.clientWidth : null, optOverflow: opt.scrollWidth - opt.clientWidth, docOverflow: document.documentElement.scrollWidth - innerWidth };
})()`;

// Rows of the toolbar (dk-cluster / data-multirow): the primary panel's icon rows, the visual rows of
// the selected group's options, whether any row starts with a separator, whether a cluster broke apart.
const TOOLBAR_ROWS = `(() => {
  const R = e => { const b = e.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), l: Math.round(b.left), r: Math.round(b.right) }; };
  const rowsOf = items => { const rows = [];
    for (const el of items) { const b = el.getBoundingClientRect(); if (!b.width) continue; const cy = b.top + b.height / 2;
      let row = rows.find(r => Math.abs(r.cy - cy) < b.height / 2); if (!row) rows.push(row = { cy, items: [] }); row.items.push({ el, l: b.left }); }
    rows.sort((a, b) => a.cy - b.cy); for (const r of rows) r.items.sort((a, b) => a.l - b.l); return rows.map(r => r.items.map(i => i.el)); };
  const isSep = el => el.matches('.dk-sep, .toolbar-separator, [role=separator]');
  // wrap units: clusters, loose buttons, SuperDoc's items and any separator element
  const units = root => [...root.querySelectorAll('.dk-cluster, .dk-sep, .dk-tip, .sd-toolbar-item-ctn, .toolbar-separator, [role=separator]')]
    .filter(e => e.matches('.dk-cluster') || !e.parentElement.closest('.dk-cluster, .sd-toolbar-item-ctn'));
  const bar = document.getElementById('bar'), fb = document.getElementById('filebar');
  const opts = document.querySelector('#options > .group:not([hidden])');
  const optRows = rowsOf(units(opts)), fbRows = rowsOf(units(fb));
  const clusters = [...bar.querySelectorAll('.dk-cluster')].filter(c => c.getBoundingClientRect().width);
  // a visible separator (a cluster's ::after) must never end a visual row (toolbar.js marks those clusters .dk-eol)
  const sepShown = c => { const a = getComputedStyle(c, '::after'); return a.content !== 'none' && a.content !== 'normal' && a.backgroundColor !== 'rgba(0, 0, 0, 0)'; };
  const nextShown = c => { let n = c.nextElementSibling; while (n && !n.getClientRects().length) n = n.nextElementSibling; return n; };
  const rowEndsWithSep = clusters.some(c => { if (!sepShown(c)) return false; const n = nextShown(c); return !n || n.getBoundingClientRect().left < c.getBoundingClientRect().right - 1; });
  // the primary panel is as narrow as its widest line of buttons (plus its padding)
  const btnRows = rowsOf([...fb.querySelectorAll('button[data-cmd]')]);
  const widest = Math.max(...btnRows.map(r => r[r.length - 1].getBoundingClientRect().right - r[0].getBoundingClientRect().left));
  const fcs = getComputedStyle(fb);
  const primarySlack = Math.round(fb.getBoundingClientRect().width - parseFloat(fcs.paddingLeft) - parseFloat(fcs.paddingRight) - widest);
  return { w: innerWidth, group: opts.id, multirow: bar.hasAttribute('data-multirow'), filebar: R(fb), options: R(document.getElementById('options')),
    stacked: document.getElementById('options').getBoundingClientRect().top >= fb.getBoundingClientRect().bottom,
    // how much of each panel its content fills: the widest line of buttons / the widest row of options
    primaryFill: widest / (fb.getBoundingClientRect().width - parseFloat(fcs.paddingLeft) - parseFloat(fcs.paddingRight)),
    optionsFill: (() => { const ocs = getComputedStyle(opts); const inner = opts.getBoundingClientRect().width - parseFloat(ocs.paddingLeft) - parseFloat(ocs.paddingRight);
      return Math.max(...optRows.map(r => r[r.length - 1].getBoundingClientRect().right - r[0].getBoundingClientRect().left)) / inner; })(),
    primaryLines: btnRows.map(r => r.map(b => b.dataset.cmd).join(',')), primarySlack,
    optionRows: optRows.length, rowStartsWithSep: [...optRows, ...fbRows].some(r => isSep(r[0])), rowEndsWithSep,
    sepElements: bar.querySelectorAll('.dk-sep, .toolbar-separator').length,
    brokenClusters: clusters.filter(c => c.getClientRects().length > 1 || c.getBoundingClientRect().height > 40).length };
})()`;
// data-multirow must hold still once set (no toggling back and forth): sample it over 20 frames.
const MULTIROW_STABLE = `new Promise(res => { const seen = new Set(); let n = 0;
  const tick = () => { seen.add(document.getElementById('bar').hasAttribute('data-multirow')); if (++n < 20) requestAnimationFrame(tick); else res(seen.size === 1); };
  requestAnimationFrame(tick); })`;
// The band of window widths with the two-line primary panel beside the card (Home): above `hi` Home fits in
// one row beside the one-line panel; below `lo` the card no longer fits beside the panel (stacked). Home
// takes two rows below `hi2` (it no longer fits in one row beside the two-line panel). Three widths.
const TWO_ROW_WIDTHS = `(() => {
  window.__tekst.selectGroup('home');
  const bar = document.getElementById('bar'), cs = getComputedStyle(bar), fb = document.getElementById('filebar');
  const w = e => e.getBoundingClientRect().width;
  const mc = el => { const p = el.style.width; el.style.width = 'max-content'; const v = w(el); el.style.width = p; return v; };
  const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), gap = parseFloat(cs.columnGap);
  const fcs = getComputedStyle(fb), padX = parseFloat(fcs.paddingLeft) + parseFloat(fcs.paddingRight), cgap = parseFloat(fcs.columnGap);
  const cl = [...fb.children].map(w);
  const one = cl.reduce((a, b) => a + b, 0) + (cl.length - 1) * cgap + padX;
  const two = Math.max(cl[0], cl.slice(1).reduce((a, b) => a + b, 0) + (cl.length - 2) * cgap) + padX;
  const home = mc(document.getElementById('group-home'));
  const lo = pad + one + gap + parseFloat(getComputedStyle(document.getElementById('groups')).flexBasis);
  const hi = pad + one + gap + home, hi2 = pad + two + gap + home;
  return { lo: Math.round(lo), hi2: Math.round(hi2), hi: Math.round(hi),
    widths: hi - lo >= 200 && hi2 - lo >= 60 ? [lo + 25, (lo + hi) / 2, hi - 25].map(Math.round) : null };
})()`;
const aligned = r => Math.abs(r.filebar.t - r.options.t) <= 1 && Math.abs(r.filebar.b - r.options.b) <= 1;
// two lines exactly while data-multirow is set; then both panels share top and bottom and the primary panel
// is as narrow as its widest line; on one line the options take one row unless the card wrapped below
const consistent = r => r.primaryLines.length === (r.multirow ? 2 : 1) &&
  (r.multirow ? aligned(r) && r.primarySlack <= 1 && r.options.l >= r.filebar.r : r.optionRows === 1 || r.stacked);
const twoLineHome = r => r.multirow && r.optionRows <= 2 && consistent(r) &&
  JSON.stringify(r.primaryLines) === JSON.stringify(['new,open,save,saveAs', 'print,exportPdf,settings,report']);
const twoRowHome = r => twoLineHome(r) && r.optionRows === 2;
// The user's usual window width: never stacked, every group on one row or beside the two-line panel, and the
// SAME layout on every tab (mode, primary panel, tabs, card and the page below do not move when switching;
// toolbar.js decides it from all groups at once); a group on one row sits level with the panel's first line.
// Checked in English and Bosnian.
const USUAL_WIDTH = 1204;
const ONE_ROW_H = 46, TWO_LINE_H = 84; // primary top to card bottom: one-line panel / two-line panel
const layoutOf = r => r.stacked ? 'stacked' : r.multirow ? 'two-line panel beside the card' : 'one row';
async function usualWidthChecks(win, js, wc, lang) {
  const failures = [], res = {};
  await settleAt(win, js, USUAL_WIDTH);
  let first = null;
  for (const g of ['home', 'insert', 'page', 'review']) {
    await js(`window.__tekst.selectGroup('${g}')`);
    await wait(250);
    const r = await js(TOOLBAR_ROWS);
    r.stable = await js(MULTIROW_STABLE);
    const m = await js(MEASURE_BOXES);
    const same = JSON.stringify([m.primary, m.tabs, m.card, m.content, m.multirow]);
    if (!first) first = same;
    const height = r.options.b - r.filebar.t;
    res[g] = { layout: layoutOf(r), height, rows: r.optionRows, fill: [r.primaryFill, r.optionsFill].map(f => Math.round(f * 100)) };
    const ok = !r.stacked && consistent(r) && r.stable && !r.rowStartsWithSep && !r.rowEndsWithSep && !r.brokenClusters &&
      height <= (r.multirow ? TWO_LINE_H : ONE_ROW_H) + 1 && (r.multirow || r.optionRows === 1) && same === first && m.optionsTop === m.primaryTop;
    if (!ok) failures.push(`${lang} ${USUAL_WIDTH}px ${g}: ` + JSON.stringify({ r, m }));
    await shot(wc, `usual-${USUAL_WIDTH}-${lang}-${g}`);
  }
  return { failures, res };
}

const centerOf = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
  const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`;

// Hover a primary button with a real mouse move into this webContents; read its tooltip.
async function tooltipOf(wc, js, cmd) {
  const pos = await js(centerOf(`#filebar [data-cmd=${cmd}]`));
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
  await wait(900); // the tooltip fades in after 0.4 s
  const read = () => js(`(() => { const t = document.querySelector('#filebar [data-cmd=${cmd}]').closest('.dk-tip').querySelector('.dk-tooltip');
    const b = t.getBoundingClientRect();
    return { name: t.querySelector('[data-i18n]').textContent, key: t.querySelector('kbd').textContent, opacity: getComputedStyle(t).opacity,
      box: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)], hovered: !!document.querySelector('#filebar [data-cmd=${cmd}]:hover') }; })()`);
  let tip = await read();
  if (!tip.hovered) { // the panel can still have been settling (two-line toolbar): aim at where the button is now
    const now = await js(centerOf(`#filebar [data-cmd=${cmd}]`));
    wc.sendInputEvent({ type: 'mouseMove', x: now.x, y: now.y });
    await wait(900);
    tip = await read();
    tip.retried = true;
  }
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y + 400 });
  await wait(200);
  return tip;
}

async function shot(wc, name) {
  const dir = process.env.TEKST_SMOKE_SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const img = await wc.capturePage();
  fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
}

// Dev aid (TEKST_MEASURE=<dir>): the boxes of the primary panel, the tabs, the options card and the content
// below for every group at MEASURE_WIDTHS, in English and Bosnian; a group's first-row control top beside the
// primary panel's; screenshots <dir>/tekst-<w>-<group>[-bs].png at 1130/1204; JSON in <dir>/tekst-measure.json.
// ok when every box is identical across the groups at each width and language.
const MEASURE_WIDTHS = [1000, 1130, 1204, 1440];
const MEASURE_BOXES = `(() => {
  const R = e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v * 10) / 10); };
  const bar = document.getElementById('bar'), g = document.querySelector('#options > .group:not([hidden])');
  const top = el => Math.min(...[...el.querySelectorAll('button, input')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().top)));
  const p = g.style.width; g.style.width = 'max-content'; const natural = Math.round(g.getBoundingClientRect().width); g.style.width = p;
  return { group: g.id.replace('group-', ''), primary: R(document.getElementById('filebar')), tabs: R(document.querySelector('#groups .dk-tabs')),
    card: R(document.getElementById('options')), content: R(document.getElementById('editor')),
    multirow: bar.hasAttribute('data-multirow'), stacked: bar.hasAttribute('data-stacked'),
    primaryTop: top(document.getElementById('filebar')), optionsTop: top(g), natural, optionsWidth: Math.round(g.getBoundingClientRect().width) };
})()`;
async function measureToolbar(win, js, wc, applySettings, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const rows = [], bad = [];
  for (const lang of ['en', 'bs']) {
    if (lang !== 'en') {
      applySettings({ language: lang });
      for (let i = 0; i < 100; i++) { await wait(100); const l = await js(UI_LABELS); if (l.lang === lang && l.ready) break; }
      await wait(1000);
    }
    for (const w of MEASURE_WIDTHS) {
      await settleAt(win, js, w);
      const at = [];
      for (const g of ['home', 'insert', 'page', 'review']) {
        await js(`window.__tekst.selectGroup('${g}')`);
        await wait(300);
        const r = { lang, w, ...(await js(MEASURE_BOXES)) };
        at.push(r);
        rows.push(r);
        if (w === 1130 || w === 1204) fs.writeFileSync(path.join(dir, `tekst-${w}-${g}${lang === 'en' ? '' : '-bs'}.png`), (await wc.capturePage()).toPNG());
      }
      const key = r => JSON.stringify([r.primary, r.tabs, r.card, r.content]);
      if (new Set(at.map(key)).size > 1) bad.push(`${lang} ${w}px`);
      if (at.some(r => r.optionsTop !== at[0].primaryTop)) bad.push(`${lang} ${w}px top`);
    }
  }
  fs.writeFileSync(path.join(dir, 'tekst-measure.json'), JSON.stringify(rows, null, 1));
  return { ok: !bad.length, summary: bad.length ? 'boxes differ across groups at ' + bad.join(', ') : 'boxes identical across groups at every width (en, bs)' };
}

async function settleAt(win, js, w) {
  win.setContentSize(w, 860);
  let last = null;
  for (let i = 0; i < 30; i++) { // wait for the layout to settle at the new width
    await wait(100);
    const b = await js(BOXES);
    if (b.w === w && last && JSON.stringify(b) === JSON.stringify(last)) break;
    last = b;
  }
  await wait(300);
  return js(BOXES);
}

// Primary panel and SuperDoc's panel at a wide and a narrow window; dropdown and Settings screenshots.
async function layoutChecks(win, js, wc) {
  const out = {};
  const original = win.getContentSize();
  const at = w => settleAt(win, js, w);
  out.wide = await at(1300);
  // the groups card (tabs + options panel) right of the primary panel, options panel level with it
  out.wideRight = out.wide.toolbar.l >= out.wide.filebar.r && Math.abs(out.wide.toolbar.b - out.wide.filebar.b) <= 2 && out.wide.optOverflow <= 1;
  await shot(wc, 'wide-1300');
  // rows and separators in every group (wide: one row, primary panel on one line)
  const rowFailures = [];
  const groupRows = async (label, expect) => {
    const res = {};
    for (const g of ['home', 'insert', 'page', 'review']) {
      await js(`window.__tekst.selectGroup('${g}')`);
      await wait(250);
      const r = await js(TOOLBAR_ROWS);
      r.stable = await js(MULTIROW_STABLE);
      res[g] = r;
      // every tab: the same panels, tabs, card and page position (decided from all groups at once)
      const m = await js(MEASURE_BOXES);
      r.boxes = JSON.stringify([m.primary, m.tabs, m.card, m.content]);
      r.levelTop = m.optionsTop === m.primaryTop || r.stacked;
      const bad = r.rowStartsWithSep || r.rowEndsWithSep || r.sepElements || r.brokenClusters || !r.stable || !expect(r, g) ||
        r.boxes !== res.home.boxes || !r.levelTop;
      if (bad) rowFailures.push(label + '/' + g + ': ' + JSON.stringify(r));
    }
    await js("window.__tekst.selectGroup('home')");
    await wait(200);
    return res;
  };
  const oneLine = r => !r.multirow && r.primaryLines.length === 1;
  out.rowsWide = await groupRows('wide', (r, g) => g === 'home' ? oneLine(r) && r.optionRows === 1 && !r.stacked : consistent(r));
  await js("window.__tekst.selectGroup('review')");
  await wait(200);
  await shot(wc, 'wide-1300-review');
  await js("window.__tekst.selectGroup('home')");
  // the two-line primary panel beside the card across a broad band of widths (three widths)
  out.band = await js(TWO_ROW_WIDTHS);
  out.twoRow = [];
  if (!out.band.widths) rowFailures.push('no broad band of widths with the two-line primary panel beside the card: ' + JSON.stringify(out.band));
  else {
    for (const w of out.band.widths) {
      await at(w);
      const first = w === out.band.widths[0]; // below hi2: Home in two rows; above it one row beside the two-line panel
      const rows = await groupRows('two-line ' + w, (r, g) => g === 'home' ? (first ? twoRowHome(r) : twoLineHome(r)) : consistent(r));
      out.twoRow.push({ w, home: rows.home });
      await shot(wc, `two-rows-${w}-home`);
    }
    await js("window.__tekst.selectGroup('review')");
    await wait(200);
    await shot(wc, `two-rows-${out.band.widths[2]}-review`);
    await js("window.__tekst.selectGroup('home')");
    await at(1300);
  }
  // a SuperDoc dropdown, opened with a real click
  const caret = await js(centerOf('#toolbar [data-item="btn-fontFamily-toggle"]'));
  if (caret) {
    wc.sendInputEvent({ type: 'mouseDown', x: caret.x, y: caret.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: caret.x, y: caret.y, button: 'left', clickCount: 1 });
    await wait(600);
    out.dropdown = await js(`(() => { const m = document.querySelector('.sd-font-combobox__listbox, .toolbar-dropdown-menu'); if (!m) return null; const cs = getComputedStyle(m);
      return { radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, shadow: cs.boxShadow !== 'none' }; })()`);
    await shot(wc, 'dropdown-open');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait(300);
    if (await js("!!document.querySelector('.sd-font-combobox__listbox, .toolbar-dropdown-menu')")) {
      wc.sendInputEvent({ type: 'mouseDown', x: 10, y: 600, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: 10, y: 600, button: 'left', clickCount: 1 });
      await wait(300);
    }
  }
  await js('window.__tekst.openSettings()');
  await wait(300);
  await shot(wc, 'settings-open');
  await js('window.__tekst.closeSettings()');
  await wait(200);
  out.usual = await usualWidthChecks(win, js, wc, 'en');
  rowFailures.push(...out.usual.failures);
  await js("window.__tekst.selectGroup('home')");
  out.narrow = await at(700);
  // stacked: two tight rows, the tabs right of the primary panel on its row, the card full width below both
  out.narrowBelow = out.narrow.toolbar.t >= out.narrow.filebar.b && out.narrow.tabs.l >= out.narrow.filebar.r && out.narrow.tabs.t < out.narrow.filebar.b &&
    Math.abs(out.narrow.tabs.b - out.narrow.toolbar.t) <= 1 && out.narrow.toolbar.r <= out.narrow.w && out.narrow.sdOverflow <= 1 && out.narrow.optOverflow <= 1 && out.narrow.docOverflow <= 0;
  out.rowsNarrow = await groupRows('narrow', r => oneLine(r) && r.stacked); // stacked: the primary panel is back on one line
  out.rowFailures = rowFailures;
  for (const g of ['insert', 'page', 'review']) { // every group fits the narrow window too
    await js(`window.__tekst.selectGroup('${g}')`);
    await wait(200);
    const b = await js(BOXES);
    out['narrow-' + g] = { ok: b.optOverflow <= 1 && b.toolbar.r <= b.w, overflow: b.optOverflow };
    if (!out['narrow-' + g].ok) out.narrowBelow = false;
    await shot(wc, 'narrow-700-' + g);
  }
  await js("window.__tekst.selectGroup('home')");
  await wait(200);
  await shot(wc, 'narrow-700');
  win.setContentSize(original[0], original[1]);
  await wait(500);
  return out;
}

async function runSmoke({ files, openPath, docs, applySettings, about, support, updater }) {
  const errors = [];
  const t0 = Date.now();
  let finished = false;
  const finish = (ok, msg) => {
    if (finished) return;
    finished = true;
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + msg);
    app.exit(ok ? 0 : 1);
  };
  setTimeout(() => finish(false, 'timeout after 300s; errors: ' + JSON.stringify(errors)), 300000);
  try {
    const input = files[0];
    if (!input) return finish(false, 'no input file given');
    const out = path.resolve(argValue('--smoke-out') || path.join(os.tmpdir(), `tekst-smoke-${process.pid}.docx`));
    if (path.resolve(input) === out) return finish(false, 'output path must differ from input');
    applySettings({ language: 'en' }); // deterministic start (temporary profile)
    const doc = await openPath(input);
    if (!doc) return finish(false, 'could not open ' + input);
    doc.blocked = [];
    const wc = doc.win.webContents;
    wc.on('console-message', e => {
      if (e.level === 'error' || e.level === 3) errors.push(e.message);
    });
    wc.on('render-process-gone', (_e, d) => finish(false, 'renderer gone: ' + d.reason));
    wc.on('preload-error', (_e, _p, err) => errors.push('preload: ' + err.message));
    const js = code => wc.executeJavaScript(code);
    const editorText = () => js("document.getElementById('editor').innerText");
    const fail = msg => finish(false, msg + '; errors: ' + JSON.stringify(errors));

    await doc.ready;
    const tReady = Date.now() - t0;

    // --smoke-plain: just open and save unchanged (used to measure what a round trip loses)
    if (process.argv.includes('--smoke-plain')) {
      await wait(1500);
      doc.smokeTarget = out;
      wc.send('menu', 'saveAs');
      for (let i = 0; i < 100 && !doc.savedTo; i++) await wait(100);
      if (!doc.savedTo) return fail('save did not complete');
      await wait(300);
      return finish(errors.length === 0, `plain round trip saved ${fs.statSync(out).size} bytes to ${out}; renderer errors ${errors.length}` + (errors.length ? ' ' + JSON.stringify(errors) : ''));
    }

    // 1. key text visible in the rendered pages
    let text = '';
    for (let i = 0; i < 100; i++) {
      text = await editorText();
      if (EXPECT.every(s => text.includes(s))) break;
      await wait(150);
    }
    const missing = EXPECT.filter(s => !text.includes(s));
    if (missing.length) return fail('text not rendered: ' + JSON.stringify(missing));
    for (let i = 0; i < 30; i++) { // images decode asynchronously
      if (await js("[...document.querySelectorAll('#editor .superdoc-page img')].some(i => i.complete && i.naturalWidth > 0)")) break;
      await wait(100);
    }
    const facts = await js(`(() => {
      const root = document.getElementById('editor');
      return { pages: root.querySelectorAll('.superdoc-page').length,
        imgs: [...root.querySelectorAll('.superdoc-page img')].filter(i => i.complete && i.naturalWidth > 0).length,
        tables: root.querySelectorAll('table, .superdoc-table-fragment, [class*=table]').length };
    })()`);

    if (process.env.TEKST_SMOKE_EVAL) { // dev aid: evaluate an expression in the renderer and print it
      console.log('EVAL: ' + JSON.stringify(await js(process.env.TEKST_SMOKE_EVAL)));
    }
    if (process.env.TEKST_PROBE) { // dev aid: run a script file in the renderer, print its result and exit
      let res;
      try { res = await js(fs.readFileSync(process.env.TEKST_PROBE, 'utf8')); } catch (e) { res = 'probe threw: ' + (e && e.message); }
      console.log('PROBE: ' + JSON.stringify(res, null, 1));
      if (process.env.TEKST_PROBE_SHOT) { const img = await wc.capturePage(); fs.writeFileSync(process.env.TEKST_PROBE_SHOT, img.toPNG()); }
      console.log('PROBE ERRORS: ' + JSON.stringify(errors));
      return finish(true, 'probe done');
    }

    if (process.env.TEKST_MEASURE) { // dev aid: toolbar boxes of every group at several widths, en + bs, then exit
      const res = await measureToolbar(doc.win, js, wc, applySettings, process.env.TEKST_MEASURE);
      return finish(res.ok, 'measure ' + res.summary);
    }

    // 1b. the Dokumenti look: root, accent, icon-only buttons, tooltip, panel layout
    const chrome = await js(CHROME_FACTS);
    const chromeOk = chrome.app === 'tekst' && /\bdk-root\b/.test(chrome.rootClass) && /\bdk-window\b/.test(chrome.rootClass) &&
      chrome.accent === chrome.indigo && chrome.accent === 'rgb(79, 70, 229)' &&
      /dk-panel/.test(chrome.filebarPanel) && /dk-toolbar__primary/.test(chrome.filebarPanel) && /dk-panel/.test(chrome.toolbarPanel) &&
      chrome.buttons.length === 8 && chrome.buttons.every(b => /dk-iconbtn/.test(b.cls) && b.aria && !b.title && b.text === '' && b.svg && b.tip);
    if (!chromeOk) return fail('Dokumenti chrome check failed: ' + JSON.stringify(chrome));
    const tipEn = await tooltipOf(wc, js, 'save');
    if (!(tipEn.name === 'Save' && tipEn.key === '⌘S' && Number(tipEn.opacity) === 1)) return fail('tooltip check (en) failed: ' + JSON.stringify(tipEn));
    const skipLayout = !!process.env.TEKST_SMOKE_SKIP_LAYOUT; // dev aid
    const layout = skipLayout ? null : await layoutChecks(doc.win, js, wc);
    if (layout && (!layout.wideRight || !layout.narrowBelow)) return fail('panel layout check failed: ' + JSON.stringify(layout));
    if (layout && layout.rowFailures.length) return fail('toolbar rows check failed: ' + layout.rowFailures.join(' | '));
    if (layout && (!layout.dropdown || layout.dropdown.radius !== '12px')) return fail('SuperDoc dropdown theming check failed: ' + JSON.stringify(layout.dropdown));
    if (!layout) doc.win.setContentSize(1300, 860);

    // 2. click at the end of the last paragraph, then type a new paragraph with real input events
    if (!(await clickAtEndOf(wc, js, 'The end of the sample document'))) return fail('could not locate the last paragraph');
    const key = async (keyCode, modifiers = []) => {
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await wait(25);
    };
    await key('End');
    await key('Enter');
    for (const ch of MARKER) {
      if (/[A-Z]/.test(ch)) await key(ch, ['shift']);
      else if (/[a-z0-9 .]/.test(ch)) await key(ch);
      // what the macOS input method delivers for č, ž, … (SuperDoc 1.x applies inserted text a little later
      // than key events, so give it time on both sides to keep the order)
      else { await wait(80); wc.insertText(ch); await wait(80); }
    }
    let typed = false;
    for (let i = 0; i < 40 && !typed; i++) {
      await wait(100);
      typed = (await editorText()).includes(MARKER);
    }
    if (!typed) {
      const near = (await editorText()).split('\n').filter(l => /smoke|marker|end of the sample/i.test(l));
      return fail('typed marker not visible in the editor; nearby lines: ' + JSON.stringify(near));
    }
    for (let i = 0; i < 20 && !doc.dirty; i++) await wait(50);
    if (!doc.dirty) return fail('document did not become dirty after typing');
    const titleDirty = doc.win.getTitle();

    // 2b. the word-processor features, through the real UI (see smoke-features.js)
    doc.win.setContentSize(1300, 860);
    await wait(400);
    const pdfOut = out.replace(/\.docx$/i, '') + '.pdf';
    const stats = require('../shared/text-stats.js');
    const features = await featureChecks({ doc, wc, js, shot: name => shot(wc, name), marker: MARKER,
      expectWords: Number(process.env.TEKST_SMOKE_EXPECT_WORDS || 0), pdfOut, countWords: stats.countWords });
    console.log('FEATURES: ' + JSON.stringify(features.notes));
    // a failed feature check is reported at the end; the run goes on, so one run checks everything else too
    const featureFailure = features.ok ? '' : 'feature checks failed: ' + features.failures.join(' | ') + '; ';
    if (process.env.TEKST_SMOKE_FEATURES_ONLY) return finish(errors.length === 0 && features.ok, featureFailure + 'features only; renderer errors ' + errors.length + ' ' + JSON.stringify(errors));
    // state that must survive the editor rebuild on a language change
    await js("window.__tekst.selectGroup('review')");
    const viewBefore = await js('window.__tekst.view()');

    // 3. language switch to Bosnian and back, without losing the document
    const switchTo = async (lang) => {
      applySettings({ language: lang });
      let l = null;
      for (let i = 0; i < 100; i++) {
        await wait(100);
        l = await js(UI_LABELS);
        if (l.lang === lang && l.ready) break;
      }
      await wait(300);
      return { ui: await js(UI_LABELS), menu: menuLabels(), title: doc.win.getTitle(), text: await editorText() };
    };
    const bs = await switchTo('bs');
    await wait(600);
    const viewAfter = await js('window.__tekst.view()');
    const bsChrome = await js(`(() => ({ tab: document.querySelector('#groups [aria-selected=true]').textContent, status: document.getElementById('status-page').textContent,
      zoom: Math.round(window.__tekst.ui.zoom.getSnapshot().value), layout: window.__tekst.commentsLayout(),
      tabs: [...document.querySelectorAll('#groups [role=tab]')].map(t => t.textContent) }))()`);
    if (JSON.stringify(viewAfter) !== JSON.stringify(viewBefore) || bsChrome.tab !== 'Pregled' || bsChrome.zoom !== viewBefore.zoom || !/^Stranica \d+ od \d+$/.test(bsChrome.status) || bsChrome.status.split(' od ')[1] !== String((await js('window.__tekst.counts()')).pages) ||
      JSON.stringify(bsChrome.tabs) !== '["Početna","Umetni","Stranica","Pregled"]' || bsChrome.layout !== 'sidebar') {
      return fail('state across the language rebuild: ' + JSON.stringify({ viewBefore, viewAfter, bsChrome }));
    }
    const bsOk = bs.ui.saveAs === 'Sačuvaj kao…' && bs.ui.newTip.startsWith('Novo') && bs.ui.superdoc.includes('Podebljano') &&
      bs.menu.file === 'Datoteka' && bs.menu.edit === 'Uredi' && bs.menu.save === 'Sačuvaj' && bs.menu.saveAs === 'Sačuvaj kao…' &&
      bs.menu.settings === 'Postavke…' && bs.menu.openRecent === 'Otvori nedavno' && bs.menu.print === 'Štampaj…' && bs.menu.exportPdf === 'Izvezi kao PDF…' &&
      bs.menu.findReplace === 'Pronađi i zamijeni…' && bs.menu.pageBreak === 'Prijelom stranice' && bs.title.endsWith('Izmijenjeno') && bs.text.includes(MARKER) && doc.dirty;
    const tipBs = await tooltipOf(wc, js, 'save');
    if (!(tipBs.name === 'Sačuvaj' && tipBs.key === '⌘S' && Number(tipBs.opacity) === 1)) return fail('tooltip check (bs) failed: ' + JSON.stringify(tipBs));
    if (process.env.TEKST_SMOKE_SHOTS) { // Bosnian, with a tooltip held open for the picture
      await js("document.querySelector('#filebar [data-cmd=saveAs]').closest('.dk-tip').querySelector('.dk-tooltip').setAttribute('data-open', '')");
      await wait(600);
      await shot(wc, 'bosnian');
      await js("window.__tekst.selectGroup('insert')");
      await wait(300);
      await shot(wc, 'bosnian-insert');
      await js("window.__tekst.selectGroup('review')");
      await js("document.querySelector('#filebar [data-cmd=saveAs]').closest('.dk-tip').querySelector('.dk-tooltip').removeAttribute('data-open')");
    }
    if (!bsOk) return fail('Bosnian UI check failed: ' + JSON.stringify({ ui: { ...bs.ui, superdoc: bs.ui.superdoc.slice(0, 12) }, menu: bs.menu, title: bs.title, marker: bs.text.includes(MARKER), dirty: doc.dirty }));
    // the two-row toolbar after the rebuild in Bosnian (SuperDoc's toolbar was replaced)
    let bsTwoRow = null;
    if (layout && layout.band.widths) {
      const w = layout.band.widths[0];
      await js("window.__tekst.selectGroup('home')");
      await settleAt(doc.win, js, w);
      bsTwoRow = await js(TOOLBAR_ROWS);
      bsTwoRow.stable = await js(MULTIROW_STABLE);
      await shot(wc, `bosnian-two-rows-${w}`);
      await js("window.__tekst.selectGroup('review')");
      await settleAt(doc.win, js, 1300);
      if (!twoRowHome(bsTwoRow) || !bsTwoRow.stable || bsTwoRow.rowStartsWithSep || bsTwoRow.rowEndsWithSep || bsTwoRow.brokenClusters) return fail('two-row toolbar after the language switch: ' + JSON.stringify(bsTwoRow));
    }
    let bsUsual = null;
    if (layout) {
      bsUsual = await usualWidthChecks(doc.win, js, wc, 'bs');
      await js("window.__tekst.selectGroup('review')");
      await settleAt(doc.win, js, 1300);
      if (bsUsual.failures.length) return fail('usual width in Bosnian: ' + bsUsual.failures.join(' | '));
    }
    const en = await switchTo('en');
    const enOk = en.ui.saveAs === 'Save As…' && en.ui.superdoc.includes('Bold') && !en.ui.superdoc.includes('Podebljano') &&
      en.menu.file === 'File' && en.menu.edit === 'Edit' && en.menu.save === 'Save' && en.menu.settings === 'Settings…' &&
      en.menu.openRecent === 'Open Recent' && en.menu.clearRecent === 'Clear Menu' && en.menu.print === 'Print…' && en.menu.exportPdf === 'Export as PDF…' && en.menu.findReplace === 'Find and Replace…' &&
      en.text.includes(MARKER) && doc.dirty;
    if (!enOk) return fail('English UI check failed: ' + JSON.stringify({ ui: { ...en.ui, superdoc: en.ui.superdoc.slice(0, 12) }, menu: en.menu, title: en.title, marker: en.text.includes(MARKER) }));
    const settingsFile = require('./settings').file();
    const persisted = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (persisted.language !== 'en' || !settingsFile.includes('tekst-smoke-profile-')) return fail('settings not persisted in the temporary profile: ' + settingsFile);

    // 4. save through the regular renderer Save As path (target pre-set instead of a dialog)
    fs.rmSync(out, { force: true });
    doc.smokeTarget = out;
    doc.savedTo = null;
    wc.send('menu', 'saveAs');
    for (let i = 0; i < 100 && !doc.savedTo; i++) await wait(100);
    if (!doc.savedTo || !fs.existsSync(out)) return fail('save did not complete');
    for (let i = 0; i < 20 && doc.dirty; i++) await wait(50);
    if (doc.dirty) return fail('document still dirty after save');

    let interactive = '';
    if (process.env.TEKST_SMOKE_INTERACTIVE) interactive = ' interactive: ' + await interactiveChecks(wc, js, key, editorText, MARKER) + ';';

    if (process.env.TEKST_SMOKE_SCREENSHOT) {
      const img = await wc.capturePage();
      fs.writeFileSync(process.env.TEKST_SMOKE_SCREENSHOT, img.toPNG());
    }
    // About (app menu item) + the bundled LICENSE / THIRD-PARTY-NOTICES.txt views
    const { Menu } = require('electron');
    const aboutRes = await about.smokeCheck({ viaMenu: () => Menu.getApplicationMenu().getMenuItemById('about').click() });
    if (!aboutRes.ok) return fail('about: ' + aboutRes.report);
    // Report form + opt-in diagnostics (shared support module) against a local stub server: the form in en/bs
    // (inline validation, 503 -> open in browser, 429, draft kept, success with the issue link), the first-run
    // prompt in en/bs and "Send diagnostics", one batch to the stub; then Settings ▸ Diagnostics in bs/en.
    const supShotsDir = process.env.TEKST_SUPPORT_SHOTS || process.env.TEKST_SMOKE_SHOTS;
    const supShot = async (webContents, name) => {
      if (!supShotsDir) return;
      fs.mkdirSync(supShotsDir, { recursive: true });
      fs.writeFileSync(path.join(supShotsDir, name + '.png'), (await webContents.capturePage()).toPNG());
    };
    const sup = await require('./generated/support-smoke')(support, {
      viaMenu: () => Menu.getApplicationMenu().getMenuItemById('reportProblem').click(), setLanguage: switchTo, parent: doc.win, shot: supShot,
    });
    let diagSettings;
    try {
      diagSettings = sup.ok ? await diagnosticsSettingsCheck({ wc, js, support, switchTo, shot: supShot }) : null;
    } finally { await sup.restore(); }
    if (!sup.ok) return fail('support: ' + sup.report);
    if (!diagSettings.ok) return fail('diagnostics settings: ' + diagSettings.report);
    // In-app updater (shared update module) against a local update stub: the update window in en/bs, Download… /
    // Later / Skip This Version (no Install in an ad-hoc build), automatic prompt once per day, skip persisted, up to
    // date, 503; then Settings ▸ Updates in en/bs (switch off -> no request, Check Now). The toolbar's report button.
    const upd = await require('./generated/update-smoke')(updater, { setLanguage: switchTo, shot: supShot });
    let updSettings;
    try {
      updSettings = upd.ok ? await updateSettingsCheck({ wc, js, updater, switchTo, shot: supShot, stub: upd.stub }) : null;
    } finally { await upd.restore(); }
    if (!upd.ok) return fail('update: ' + upd.report);
    if (!updSettings.ok) return fail('updates settings: ' + updSettings.report);
    const reportBtn = await reportButtonCheck({ wc, js, support });
    if (!reportBtn.ok) return fail('report button: ' + reportBtn.report);
    // 5. close prompt on a dirty window (dialog stubbed: first Cancel, then Don't Save)
    const closePrompt = await closePromptCheck(doc, js, key);
    if (!closePrompt.ok) return fail('close prompt check failed: ' + JSON.stringify(closePrompt));
    await wait(300); // let late console errors arrive
    const size = fs.statSync(out).size;
    const look = `look: data-app=${chrome.app}, --accent ${chrome.accent} (= --tekst), 8 icon-only buttons with aria-labels (Report a problem next to Settings); ` +
      `tooltip "${tipEn.name} ${tipEn.key}" -> "${tipBs.name} ${tipBs.key}" (opacity ${tipEn.opacity}/${tipBs.opacity}); ` +
      (layout ? `panels at 1300px: primary ${JSON.stringify(layout.wide.filebar)} / groups card ${JSON.stringify(layout.wide.toolbar)} (right of it); ` +
      `at 700px: primary ${JSON.stringify(layout.narrow.filebar)} / groups card ${JSON.stringify(layout.narrow.toolbar)} (below, overflow ${layout.narrow.sdOverflow}px, every group fits); ` +
      `dropdown radius ${layout.dropdown.radius}; ` +
      `toolbar rows: no row starts or ends with a separator, no cluster broken, data-multirow stable over 20 frames (4 groups x 1300/${layout.twoRow.map(t => t.w).join('/')}/700px); ` +
      `two-line band ${layout.band.lo}-${layout.band.hi}px (Home two rows below ${layout.band.hi2}px): ` + layout.twoRow.map(t => `at ${t.w}px Home ${t.home.optionRows} rows, primary 2 lines ${t.home.filebar.r - t.home.filebar.l}px wide, top/bottom ${t.home.filebar.t}/${t.home.filebar.b} = ${t.home.options.t}/${t.home.options.b}`).join('; ') +
      (bsTwoRow ? `; in Bosnian at ${bsTwoRow.w}px Home ${bsTwoRow.optionRows} rows, primary ${JSON.stringify(bsTwoRow.primaryLines)}` : '') + `; one line at 1300 and 700px (stacked); ` +
      `at ${USUAL_WIDTH}px en ${JSON.stringify(layout.usual.res)} bs ${JSON.stringify(bsUsual && bsUsual.res)}; ` : 'layout checks skipped; ') +
      `features: ${Object.keys(features.notes).length} checks ok (state kept across rebuild: group ${viewAfter.group}, zoom ${viewAfter.zoom}%, comments ${viewAfter.commentsPanel ? 'sidebar' : 'inline'}); PDF ${features.notes.pdfPages} pages -> ${pdfOut}; `;
    const summary = look + `opened ${path.basename(input)}, editor ready in ${tReady}ms; ${EXPECT.length} text probes visible (incl. header/footer); ` +
      `pages ${facts.pages}, images drawn ${facts.imgs}; typed "${MARKER}" via input events; title while dirty "${titleDirty}"; ` +
      `bs UI: menu ${bs.menu.file}/${bs.menu.edit}/${bs.menu.saveAs}, toolbar "${bs.ui.saveAs}" + SuperDoc tooltips ${bs.ui.superdoc.join('/')}; back to en: ${en.menu.file}/${en.menu.edit}, "${en.ui.saveAs}"; ` +
      `support: ${sup.report}; settings: ${diagSettings.report}; update: ${upd.report}; updates settings: ${updSettings.report}; report button: ${reportBtn.report}; ` +
      `settings in temp profile; close prompt "${closePrompt.message}" (Cancel keeps window, Don't Save closes); saved ${size} bytes to ${out}; about: ${aboutRes.report}; blocked network requests ${doc.blocked.length}; renderer errors ${errors.length}`;
    const ok = errors.length === 0 && doc.blocked.length === 0 && !interactive.includes('FAIL') && features.ok;
    finish(ok, featureFailure + summary + interactive + (errors.length ? ' ' + JSON.stringify(errors) : '') + (doc.blocked.length ? ' ' + JSON.stringify(doc.blocked) : ''));
  } catch (e) {
    finish(false, 'exception: ' + (e && e.stack || e) + '; errors: ' + JSON.stringify(errors));
  }
}

// Settings ▸ Diagnostics (shared section) with diagnostics on: switch, the pending batch as JSON, in Bosnian and
// English (screenshots settings-diagnostics-<lang>), then "Delete my diagnostics data" (stub: 200 -> new installId)
// and switching off (queue file removed, nothing pending). Clicks go to the document window's webContents only.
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
    await js('window.__tekst.openSettings()');
    const ready = await until(() => js(`(() => { const h = document.getElementById('dk-diag-heading'); return !!h && h.textContent === ${JSON.stringify(support.t('diag.heading'))}; })()`));
    if (!ready) { fails.push('section not rendered ' + lang); continue; }
    if (!(await js("!!document.getElementById('dk-diag-details').open"))) await click('#dk-diag-details summary');
    const pending = await until(() => js("(() => { const t = document.getElementById('dk-diag-pending').textContent; return t.includes('\"schema\": 1') && t; })()"));
    let batch = null;
    try { batch = JSON.parse(pending); } catch (e) { fails.push('pending is not JSON ' + lang); }
    const on = await js("document.getElementById('dk-diag-switch').checked");
    if (!on) fails.push('switch off while diagnostics are on');
    if (batch && !(batch.app === 'tekst' && /^[0-9a-f-]{36}$/.test(batch.installId) && batch.events.some(e => e.kind === 'usage' && e.counts['smoke.pending']))) fails.push('pending batch ' + pending.slice(0, 200));
    await js("document.getElementById('dk-diag-pending').scrollTop = 0");
    await wait(200);
    await shot(wc, 'settings-diagnostics-' + lang);
    notes.push(`${lang}: "${await js("document.getElementById('dk-diag-heading').textContent")}", pending ${batch ? batch.events.length : 0} events`);
    await js("document.getElementById('dk-diag-details').open = false");
    await js('window.__tekst.closeSettings()');
    await wait(100);
  }
  await js('window.__tekst.openSettings()');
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
  await js('window.__tekst.closeSettings()');
  notes.push(`delete -> "${status}" (new installId), switched off -> no installId, no queue file, inert`);
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// Settings ▸ Updates (shared block in the Settings sheet): heading, switch (on), installed version, in en and bs
// (screenshots settings-updates-<lang>); switching off is stored and stops automatic requests; Check Now opens the window.
async function updateSettingsCheck({ wc, js, updater, switchTo, shot, stub }) {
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
  // Bosnian first: the run continues in English (the close prompt check expects it)
  for (const lang of ['bs', 'en']) {
    await switchTo(lang);
    await js('window.__tekst.openSettings()');
    const ready = await until(() => js(`(() => { const h = document.getElementById('dk-upd-heading'); return !!h && h.textContent === ${JSON.stringify(updater.t('settings.heading'))}; })()`));
    if (!ready) { fails.push('updates block not rendered ' + lang); await js('window.__tekst.closeSettings()'); continue; }
    const d = await js(`({ on: document.getElementById('dk-upd-switch').checked, version: document.getElementById('dk-upd-version').textContent,
      check: document.getElementById('dk-upd-check').textContent, label: document.querySelector('.dk-upd__switch span').textContent,
      fits: (() => { const p = document.querySelector('#settings .dk-panel'); return p.scrollHeight <= p.clientHeight + 1 && p.getBoundingClientRect().bottom <= innerHeight; })() })`);
    if (!d.on || d.version !== updater.t('settings.version', { version: app.getVersion() }) || d.check !== updater.t('settings.check') || d.label !== updater.t('settings.switch')) fails.push(`${lang}: ${JSON.stringify(d)}`);
    if (!d.fits) fails.push('settings sheet cut off ' + lang);
    await js("document.getElementById('settings-updates').scrollIntoView({ block: 'center' })");
    await wait(200);
    await shot(wc, 'settings-updates-' + lang);
    notes.push(`${lang}: "${d.label}", "${d.version}", [${d.check}]`);
    await js('window.__tekst.closeSettings()');
    await wait(100);
  }
  await js('window.__tekst.openSettings()');
  await until(() => js("!!document.getElementById('dk-upd-switch')"));
  await click('#dk-upd-switch');
  const off = await until(async () => settings.load().updates.auto === false && !(await js("document.getElementById('dk-upd-switch').checked")));
  if (!off) fails.push('switch off not stored ' + JSON.stringify(settings.load().updates));
  const n = stub.requests.length;
  const r = await updater.autoCheck();
  if (r.shown || stub.requests.length !== n) fails.push('automatic check while switched off ' + JSON.stringify(r));
  await click('#dk-upd-check');
  const w = await until(async () => { const u = updater.windows.update; return u && !u.isDestroyed() && !u.webContents.isLoading() &&
    (await u.webContents.executeJavaScript("document.body.dataset.ready === '1' && document.getElementById('root').dataset.view")) === 'available' && u; });
  if (!w) fails.push('Check Now did not show the update window ' + JSON.stringify(updater.state()));
  else { w.close(); await until(() => !updater.windows.update, 30); }
  if (stub.requests.length !== n + 1) fails.push(`Check Now: ${stub.requests.length - n} requests`);
  await click('#dk-upd-switch');
  if (!(await until(() => settings.load().updates.auto === true))) fails.push('switch on again not stored');
  await js('window.__tekst.closeSettings()');
  notes.push('switched off -> stored, automatic check sends nothing; Check Now -> one request, window shows the update; switched on again');
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// The primary panel's "Report a problem or request a feature" button (next to Settings): tooltip text = the Help item,
// a click opens the shared report window (counted as usage app.report).
async function reportButtonCheck({ wc, js, support }) {
  const fails = [];
  const pos = await js(`(() => { const b = document.querySelector('#filebar [data-cmd=report]'); if (!b) return null; const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), aria: b.getAttribute('aria-label'),
      tip: document.querySelector('#tip-report span').textContent, cluster: [...b.closest('.dk-cluster').querySelectorAll('button')].map(x => x.dataset.cmd).join(',') }; })()`);
  if (!pos) return { ok: false, report: 'no button' };
  const want = support.t('menu.report');
  if (pos.aria !== want || pos.tip !== want) fails.push(`label ${JSON.stringify(pos)} != ${want}`);
  if (pos.cluster !== 'settings,report') fails.push('cluster ' + pos.cluster);
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
  wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  let w = null;
  for (let i = 0; i < 80 && !w; i++) { await wait(100); w = support.windows.feedback; }
  if (!w) fails.push('report window not opened');
  else { w.close(); for (let i = 0; i < 30 && support.windows.feedback; i++) await wait(100); }
  return { ok: !fails.length, report: `"${pos.tip}" in [${pos.cluster}] opens the report window` + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

async function closePromptCheck(doc, js, key) {
  const { dialog } = require('electron');
  const original = dialog.showMessageBox;
  const seen = [];
  let answer = 2;
  dialog.showMessageBox = async (_win, opts) => { seen.push(opts); return { response: answer }; };
  try {
    await clickAtEndOf(doc.win.webContents, js, 'Sarajevo');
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
    return { ok: seen.length === 2 && keptOpen && doc.win.isDestroyed() && /save the changes/.test(message) && seen[0].buttons.length === 3,
      message, prompts: seen.length, keptOpen };
  } finally {
    dialog.showMessageBox = original;
  }
}

// Optional (TEKST_SMOKE_INTERACTIVE=1): drives shortcuts with real key events after the save.
// Uses the system clipboard.
async function interactiveChecks(wc, js, key, editorText, marker) {
  const { clipboard } = require('electron');
  const results = [];
  const check = (name, ok) => results.push(`${name}:${ok ? 'ok' : 'FAIL'}`);
  const count = (txt, s) => txt.split(s).length - 1;
  const settle = () => wait(400);
  // bold via ⌘B, then type (the language switch rebuilt the editor, so click back in first)
  await clickAtEndOf(wc, js, marker.slice(-6));
  await key('End'); await key('Enter');
  await key('b', ['meta']);
  for (const ch of 'boldprobe') await key(ch);
  await settle();
  const weight = await js(`(() => {
    const el = [...document.querySelectorAll('#editor .superdoc-page span')].find(s => s.textContent.includes('boldprobe'));
    return el ? getComputedStyle(el).fontWeight : null; })()`);
  check('cmd-b', Number(weight) >= 600);
  // undo / redo
  let undone = false;
  for (let i = 0; i < 12 && !undone; i++) { await key('z', ['meta']); await wait(350); undone = !(await editorText()).includes('boldprobe'); }
  check('cmd-z', undone);
  await key('z', ['meta', 'shift']); await settle();
  let redone = (await editorText()).includes('boldprobe');
  for (let i = 0; i < 12 && !redone; i++) { await key('z', ['meta', 'shift']); await wait(150); redone = (await editorText()).includes('boldprobe'); }
  check('shift-cmd-z', redone);
  // copy / paste of a selection (what Edit ▸ Copy / Paste do)
  await key('End');
  await key('Home', ['shift']); await settle();
  await clipboard.writeText('');
  wc.copy(); await settle();
  const copied = await clipboard.readText();
  check('copy', copied.includes('boldprobe'));
  await key('End'); await settle();
  wc.paste(); await settle();
  check('paste', count(await editorText(), 'boldprobe') >= 2);
  // select all + typing over is too destructive; just check ⌘A selects across the document
  // find bar via ⌘F
  await key('f', ['meta']); await settle();
  const findOpen = await js("!!document.querySelector('input[placeholder=\"Find\"], input[aria-label=\"Find text\"]')");
  check('cmd-f', findOpen);
  await key('Escape');
  return results.join(' ');
}

// Hidden `--smoke-saveall-host <files…>` mode (driven by test/smoke.js, always with a temporary
// TEKST_USER_DATA profile, so it holds its own single-instance lock and never meets a user instance).
// Opens the files plus one untitled window, types TEKST_SAVEALL_MARKER into each through its own
// webContents (click at the end of the needle given in TEKST_SAVEALL_NEEDLES {basename: text},
// or into the empty page for the untitled one), waits until every window is dirty, prints
// `SAVEALL HOST READY`, and then just stays open until a `--save-all-and-quit` call ends it.
// Puts the host's document windows where a user's windows are while an installer runs: hidden
// (win.hide), minimised, covered by another window, or the whole app hidden (app.hide). Nothing
// here takes focus from the frontmost app. TEKST_SAVEALL_OBSCURE_WAIT (ms) waits afterwards.
async function obscure(wins, mode) {
  if (!mode) return;
  if (mode === 'hide') for (const w of wins) w.hide();
  else if (mode === 'minimize') for (const w of wins) w.minimize();
  else if (mode === 'apphide') app.hide();
  else if (mode === 'cover') {
    const { BrowserWindow, screen } = require('electron');
    // the test windows go to the bottom-right corner, and an opaque cover over them (as small and
    // short-lived as the test allows: it is the one thing of the test run the user can see). The cover
    // overlaps the windows by a margin on every side: with the same box, the windows' corners showed
    // where the cover's own corners are rounded (transparent), so macOS never reported them occluded.
    const area = screen.getPrimaryDisplay().workArea;
    const margin = 40;
    const box = { x: area.x + area.width - 900, y: area.y + area.height - 700, width: 900, height: 700 };
    const inner = { x: box.x + margin, y: box.y + margin, width: box.width - 2 * margin, height: box.height - 2 * margin };
    const cover = new BrowserWindow({ ...box, show: false, frame: false, roundedCorners: false, hasShadow: false, focusable: false, alwaysOnTop: true, backgroundColor: '#202020', webPreferences: { sandbox: true } });
    cover.setOpacity(1); // test windows are transparent (main.js); the cover must hide them
    cover.setIgnoreMouseEvents(true);
    cover.setAlwaysOnTop(true, 'floating');
    for (const w of wins) w.setBounds(inner);
    cover.showInactive();
    obscure.cover = cover;
    for (const w of wins) w.setOpacity(1); // opaque again (under the cover), so macOS reports them occluded
  } else throw new Error('unknown TEKST_SAVEALL_OBSCURE ' + mode);
  await wait(Number(process.env.TEKST_SAVEALL_OBSCURE_WAIT) || 3000);
  const states = [];
  for (const w of wins) {
    const st = { visible: w.isVisible(), minimized: w.isMinimized(), page: await w.webContents.executeJavaScript('document.visibilityState') };
    if (mode === 'cover') Object.assign(st, { bounds: w.getBounds(), opacity: w.getOpacity() });
    states.push(st);
  }
  if (mode === 'cover') states.push({ cover: true, bounds: obscure.cover.getBounds(), opacity: obscure.cover.getOpacity(), visible: obscure.cover.isVisible() });
  console.log(`[tekst] save-all host: windows ${mode}: ${JSON.stringify(states)}`);
}

async function runSaveAllHost({ files, openPath, docs, createWindow, applySettings }) {
  const fail = msg => { console.log('SAVEALL HOST FAIL: ' + msg); app.exit(1); };
  const timer = setTimeout(() => fail('timeout after 150s'), 150000);
  try {
    applySettings({ language: 'en' });
    const marker = process.env.TEKST_SAVEALL_MARKER || 'Save-all marker čćžšđ';
    const needles = JSON.parse(process.env.TEKST_SAVEALL_NEEDLES || '{}');
    const targets = [];
    for (const f of files) {
      const doc = await openPath(f);
      if (!doc) return fail('could not open ' + f);
      targets.push({ doc, needle: needles[path.basename(f)] });
    }
    targets.push({ doc: createWindow(), needle: null });
    // setup (typing) runs unthrottled even if the windows open behind others; the production
    // setting is restored before the windows are obscured and the save-all request comes in
    for (const { doc } of targets) doc.win.webContents.setBackgroundThrottling(false);
    for (const { doc, needle } of targets) {
      await doc.ready;
      const wc = doc.win.webContents;
      const js = code => wc.executeJavaScript(code);
      const name = doc.filePath ? path.basename(doc.filePath) : 'untitled';
      if (needle) {
        let found = false;
        for (let i = 0; i < 60 && !found; i++) { found = (await js("document.getElementById('editor').innerText")).includes(needle); if (!found) await wait(150); }
        if (!found || !(await clickAtEndOf(wc, js, needle))) return fail(`needle ${JSON.stringify(needle)} not found in ${name}`);
      } else {
        let pos = null;
        for (let i = 0; i < 60 && !pos; i++) {
          pos = await js(`(() => { const p = document.querySelector('#editor .superdoc-page'); if (!p) return null;
            const b = p.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + 110) }; })()`);
          if (!pos) await wait(150);
        }
        if (!pos) return fail('no page in the untitled window');
        await wait(300);
        wc.focus();
        wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
        await wait(300);
      }
      wc.insertText(marker);
      let ok = false;
      for (let i = 0; i < 40 && !ok; i++) {
        await wait(100);
        ok = doc.dirty && (await js("document.getElementById('editor').innerText")).includes(marker);
      }
      if (!ok) return fail(`typing did not land in ${name} (dirty ${doc.dirty})`);
    }
    clearTimeout(timer); // from here on the save-all request ends the host
    for (const { doc } of targets) doc.win.webContents.setBackgroundThrottling(true);
    await obscure(targets.map(t => t.doc.win), process.env.TEKST_SAVEALL_OBSCURE);
    console.log('SAVEALL HOST READY ' + JSON.stringify(targets.map(t => t.doc.filePath || 'untitled')));
  } catch (e) {
    fail('exception: ' + (e && e.stack || e));
  }
}

module.exports = { runSmoke, runSaveAllHost, MARKER };
