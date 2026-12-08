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
const { featureChecks, paintedTextPoint, focusPage, makeDriver } = require('./smoke-features');
const { editingChecks } = require('./smoke-editing');
const { pageNumberChecks } = require('./smoke-pagenumbers');
const { textboxChecks } = require('./smoke-textbox');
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
  focusPage(wc); // keyboard focus for the page, without bringing the app to the front
  wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await wait(300);
  return true;
}

// Labels visible in the UI for a given language: the File button, the status bar's Zoom In, SuperDoc's toolbar, the native menu.
const UI_LABELS = `(() => {
  return { file: document.getElementById('filebtn').textContent.trim(),
    zoomIn: document.getElementById('zoom-in').getAttribute('aria-label'),
    // SuperDoc tooltips (shown on hover) come from ui.toolbar.strings; its aria-labels are fixed English and renamed by
    // Tekst on the controls adopted into the Type strip (shared/sd-labels.js)
    superdoc: ['bold', 'italic', 'undo', 'list'].map(n => { const it = window.__tekst.superdoc.toolbar.getToolbarItemByName(n); return it && it.tooltip && (it.tooltip.value ?? it.tooltip); }),
    aria: ['bold', 'fontFamily', 'textAlign', 'undo'].map(n => { const b = document.querySelector('#group-home .tk-sd [data-item="btn-' + n + '"]'); const el = b && (b.querySelector('input[aria-label]') || b.closest('[aria-label]')); return el && el.getAttribute('aria-label'); }),
    ariaCount: document.querySelectorAll('#group-home .tk-sd [aria-label]').length,
    lang: window.__tekst.language(), ready: window.__tekst.isReady() };
})()`;

// SuperDoc's dropdowns in the Type strip, opened one at a time the way its own button handler does (item.expand), with
// the selection in a table cell (Table options is disabled elsewhere): every aria-label in each open popup (the menu or
// the font list, both added to <body>), as Tekst renamed it (shared/sd-labels.js). The selection and the selected tab
// are put back afterwards.
const SD_DROPDOWNS = `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const tb = window.__tekst.superdoc.toolbar;
  const ed = window.__tekst.superdoc.activeEditor;
  const group = (document.querySelector('#groups [aria-selected=true]') || {}).dataset;
  const before = group && group.group;
  window.__tekst.selectGroup('home');
  const sel = { from: ed.state.selection.from, to: ed.state.selection.to };
  let cell = null;
  ed.state.doc.descendants((n, p) => { if (cell == null && /^tableCell$|^tableHeader$/.test(n.type.name)) { cell = p + 2; return false; } return cell == null; });
  if (cell != null) ed.commands.setTextSelection(cell);
  for (let i = 0; i < 30 && tb.getToolbarItemByName('tableActions').disabled.value; i++) await sleep(100);
  const POP = '.sd-toolbar-dropdown-menu, .sd-font-combobox__listbox';
  const shown = () => [...document.querySelectorAll(POP)].filter(e => e.getClientRects().length);
  const out = { cell: cell != null };
  for (const n of ['textAlign', 'list', 'numberedlist', 'tableActions', 'fontFamily']) {
    const it = tb.getToolbarItemByName(n);
    if (!it || !it.expand || !('value' in it.expand)) { out[n] = { open: 0, labels: [] }; continue; }
    it.expand.value = true;
    let pop = [];
    for (let i = 0; i < 40 && !pop.length; i++) { await sleep(100); pop = shown(); }
    await sleep(300); // SuperDoc's labels land first, Tekst's renaming right after
    pop = shown();
    out[n] = { open: pop.length, labels: pop.flatMap(p => [p, ...p.querySelectorAll('[aria-label]')]).map(e => e.getAttribute('aria-label')).filter(l => l != null) };
    it.expand.value = false;
    for (let i = 0; i < 40 && shown().length; i++) await sleep(100);
  }
  if (document.activeElement && document.activeElement.closest('.sd-font-combobox')) document.activeElement.blur();
  ed.commands.setTextSelection(sel);
  if (before) window.__tekst.selectGroup(before);
  await sleep(200);
  return out;
})()`;

// Checks SD_DROPDOWNS' result for one language: each dropdown opened and has its own name (never "... - undefined",
// never the English original in Bosnian); the font list names every row "<Font> - <family>".
function dropdownLabelCheck(d, lang) {
  const want = lang === 'bs'
    ? { textAlign: 'Poravnanje', list: 'Lista s oznakama', numberedlist: 'Numerisana lista', tableActions: 'Opcije tabele', fontFamily: 'Font' }
    : { textAlign: 'Alignment', list: 'Bullet list', numberedlist: 'Numbered list', tableActions: 'Table options', fontFamily: 'Font family' };
  const english = ['Text align', 'Bullet list', 'Numbered list', 'Table actions', 'Font family', 'Align left', 'Add row before', 'Opaque circle'];
  const bad = [];
  if (!d || !d.cell) bad.push('no table cell in the document');
  for (const [n, name] of Object.entries(want)) {
    const r = d && d[n];
    if (!r || !r.open) { bad.push(n + ': did not open'); continue; }
    if (!r.labels.includes(name)) bad.push(`${n}: no "${name}" in ${JSON.stringify(r.labels)}`);
    const und = r.labels.filter(l => /undefined/.test(l));
    if (und.length) bad.push(`${n}: ${JSON.stringify(und)}`);
    if (lang === 'bs') {
      const en = r.labels.filter(l => english.some(e => l === e || l.startsWith(e + ' ')));
      if (en.length) bad.push(`${n} still English: ${JSON.stringify(en)}`);
    }
  }
  const font = d && d.fontFamily ? d.fontFamily.labels.filter(l => l !== want.fontFamily) : [];
  if (!font.includes(want.fontFamily + ' - Arial') || !font.includes(want.fontFamily + ' - Times New Roman') || !font.every(l => l.startsWith(want.fontFamily + ' - ') && l.length > want.fontFamily.length + 3)) {
    bad.push('font list: ' + JSON.stringify(font));
  }
  const counts = d ? Object.keys(want).map(n => `${n} ${(d[n] && d[n].labels.length) || 0}`).join(', ') : '';
  return { ok: !bad.length, report: bad.length ? bad.join('; ') : `${lang}: ${counts} labels, e.g. "${(d.textAlign.labels[0])}", "${font[0]}"` };
}

function menuLabels() {
  const m = Menu.getApplicationMenu();
  const get = id => (m.getMenuItemById(id) || {}).label;
  const recentItem = m.getMenuItemById('openRecent');
  return { file: get('file'), edit: get('edit'), save: get('save'), saveAs: get('saveAs'), settings: get('settings'),
    openRecent: get('openRecent'), clearRecent: recentItem && recentItem.submenu ? (recentItem.submenu.items.find(i => i.id === 'clearRecent') || {}).label : null,
    print: get('print'), exportPdf: get('exportPdf'), findReplace: get('findReplace'), insert: get('insert'), pageBreak: get('pageBreak') };
}


// ------------------------------------------------------------------ Dokumenti look checks: the primary menu

// Root, accent, the filled File button, no quick-access icons in the tab row; no old file panel.
const CHROME_FACTS = `(() => {
  const root = document.documentElement;
  const resolve = v => { const d = document.createElement('div'); d.style.color = v; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
  const f = document.getElementById('filebtn');
  const quick = !!document.querySelector('#quick, .dk-quick, [data-dk-quick], #tabrow [data-cmd]');
  return { app: root.dataset.app, rootClass: root.className, accent: resolve('var(--accent)'), indigo: resolve('var(--tekst)'),
    file: { cls: f.className, label: f.textContent.trim(), filled: getComputedStyle(f).backgroundColor === resolve('var(--accent)'), popup: f.getAttribute('aria-haspopup'), expanded: f.getAttribute('aria-expanded') },
    oldPanel: !!document.querySelector('#filebar, .dk-toolbar__primary, .dk-toolbar__groups'),
    strips: [...document.querySelectorAll('#bar > .group')].map(g => g.id + ':' + /dk-panel/.test(g.className) + '/' + /dk-toolbar__options/.test(g.className)).join(','),
    tabs: [...document.querySelectorAll('#groups [role=tab]')].map(t => t.dataset.group).join(), quick };
})()`;

const centerOf = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
  const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`;
async function clickAt(wc, js, sel) {
  const p = await js(centerOf(sel));
  if (!p) throw new Error('not visible: ' + sel);
  wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
  wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await wait(250);
}
async function press(wc, keyCode, modifiers = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode: ' ', modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await wait(150);
}

// Hover a button with a real mouse move into this webContents; read its tooltip (.dk-tip).
async function tooltipOf(wc, js, sel) {
  const pos = await js(centerOf(sel));
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
  await wait(900); // the tooltip fades in after 0.4 s
  const tip = await js(`(() => { const t = document.querySelector('${sel}').closest('.dk-tip').querySelector('.dk-tooltip');
    const b = t.getBoundingClientRect();
    return { name: t.querySelector('[data-i18n]').textContent, key: t.querySelector('kbd').textContent, opacity: getComputedStyle(t).opacity,
      inWindow: b.left >= 0 && b.right <= innerWidth, hovered: !!document.querySelector('${sel}:hover') }; })()`);
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y - 400 });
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

const BOXES = `(() => {
  const r = s => { const b = document.querySelector(s).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  return { w: innerWidth, file: r('#filebtn'), tabs: r('#groups'), strip: r('#bar > .group:not([hidden])'), editor: r('#editor'), status: r('#status'),
    docOverflow: document.documentElement.scrollWidth - innerWidth };
})()`;
async function settleAt(win, js, w) {
  win.setContentSize(w, 860);
  let last = null;
  for (let i = 0; i < 30; i++) { // wait for the layout to settle at the new width (SuperDoc remounts its toolbar on a resize)
    await wait(100);
    const b = await js(BOXES);
    if (b.w === w && last && JSON.stringify(b) === JSON.stringify(last)) break;
    last = b;
  }
  await wait(400);
  return js(BOXES);
}

// One tab's strip: rows by the controls' tops (controls of one row differ in height, so a new row starts 12 px
// lower), groups split across rows, separators only between groups on a row, More, the tab row and the document area.
const STRIP_STATE = `(() => {
  const R = el => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v)); };
  const o = document.querySelector('#bar > .group:not([hidden])');
  const shown = e => e.getClientRects().length > 0;
  const ctlOf = root => [...root.querySelectorAll('button, input, [role=button]')].filter(shown).filter(e => e.getBoundingClientRect().width > 4 && !e.closest('.dk-more__pop') && !(e.parentElement && e.parentElement.closest('button, [role=button]')));
  const clusters = [...o.querySelectorAll(':scope > .dk-cluster')].filter(shown);
  const ctl = ctlOf(o);
  const tops = []; for (const t of ctl.map(e => e.getBoundingClientRect().top).sort((a, b) => a - b)) if (!tops.length || t > tops[tops.length - 1] + 12) tops.push(t);
  const rowOf = e => { const t = e.getBoundingClientRect().top; let k = 0; while (k + 1 < tops.length && t > tops[k + 1] - 0.5) k++; return k; };
  const split = clusters.filter(k => new Set(ctlOf(k).map(rowOf)).size > 1).length;
  const rowW = tops.map((_, k) => { const rs = ctl.filter(e => rowOf(e) === k).map(e => e.getBoundingClientRect()); return Math.round(Math.max(...rs.map(r => r.right)) - Math.min(...rs.map(r => r.left))); });
  const sepOk = clusters.every(k => {
    let n = k.nextElementSibling; while (n && !shown(n)) n = n.nextElementSibling;
    const a = getComputedStyle(k, '::after');
    const visible = a.content !== 'none' && a.content !== 'normal' && a.display !== 'none' && a.backgroundColor !== 'rgba(0, 0, 0, 0)';
    if (!n || n.classList.contains('dk-more')) return !visible;
    return (n.getBoundingClientRect().left > k.getBoundingClientRect().left) === visible;
  });
  const home = document.getElementById('group-home');
  return { w: innerWidth, g: o.id.replace('group-', ''), file: R(document.getElementById('filebtn')), tabs: R(document.getElementById('groups')),
    strip: R(o), editor: R(document.getElementById('editor')), rows: tops.length, dataRows: +o.dataset.rows || 0, more: o.querySelectorAll('.dk-more__pop > .dk-cluster').length,
    split, rowW, sepOk, overflow: o.scrollWidth - o.clientWidth,
    // Type: SuperDoc's 20 controls adopted into Tekst's groups, none left in its hidden mount, all from the live toolbar
    adopted: home.querySelectorAll('.tk-sd > .sd-toolbar-item-ctn').length, leftInMount: document.querySelectorAll('#toolbar .sd-toolbar-item-ctn').length,
    live: [...home.querySelectorAll('.tk-sd > .sd-toolbar-item-ctn')].every(c => c.tkOwner && c.tkOwner.isConnected) };
})()`;
// the strip's height must hold still within a tab: sampled over 20 frames (no frames within 5 s: FAIL, not a hang)
const STRIP_STABLE = `new Promise(res => { const seen = new Set(); let n = 0; setTimeout(() => res(false), 5000);
  const tick = () => { const o = document.querySelector('#bar > .group:not([hidden])'); seen.add(Math.round(o.getBoundingClientRect().height) + '/' + o.style.paddingRight); if (++n < 20) requestAnimationFrame(tick); else res(seen.size === 1); };
  requestAnimationFrame(tick); })`;
const MENU_STATE = `(() => { const m = document.querySelector('.dk-menu'); const a = document.activeElement; const b = m && m.getBoundingClientRect();
  return { open: !!m, role: m && m.getAttribute('role'), expanded: document.getElementById('filebtn').getAttribute('aria-expanded'),
    items: m ? [...m.querySelectorAll('[role=menuitem]')].map(e => e.dataset.id).join() : '',
    labels: m ? [...m.querySelectorAll('.dk-menu__label')].map(e => e.textContent).join('|') : '',
    kbd: m ? [...m.querySelectorAll('.dk-menu__item')].map(e => (e.querySelector('kbd') || {}).textContent || '').join('|') : '',
    icons: m ? m.querySelectorAll('.dk-menu__icon svg').length : 0, seps: m ? m.querySelectorAll('.dk-menu__sep').length : 0,
    inWindow: !m || (b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight),
    focus: a === document.getElementById('filebtn') ? 'button' : a && a.classList.contains('dk-menu__item') ? a.dataset.id : a === m ? 'menu' : a && (a.id || a.tagName) }; })()`;

// The primary menu at 1200 / 830 / 640 px (640: Tekst's minimum window width), every tab, in the current language: the File button and the tab row
// never move; the strip's top never moves and it takes one to three rows (data-rows agrees), groups
// never split, separators only between groups on a row, no horizontal overflow, the height holds still within a tab,
// rows balanced; the document area starts right below the strip on every tab; the File menu (opened with a real
// click) stays inside the window. Screenshots (en): <w>-type.png, <w>-help.png, <w>-filemenu.png.
const ROW_WIDTHS = [1200, 830, 640];
async function stripChecks(win, js, wc, lang) {
  const results = [], rows = {};
  const check = (name, cond, extra) => results.push(`${name}:${cond ? 'ok' : 'FAIL [' + JSON.stringify(extra) + ']'}`);
  const sfx = lang === 'en' ? '' : '-' + lang;
  for (const w of ROW_WIDTHS) {
    await settleAt(win, js, w);
    const seen = {};
    for (const g of ['home', 'insert', 'page', 'review', 'help']) {
      await js(`document.getElementById('tab-${g}').click()`);
      await wait(250);
      const s = await js(STRIP_STATE);
      s.stable = await js(STRIP_STABLE);
      seen[g] = s;
      if (g === 'home') await shot(wc, `${w}-type${sfx}`);
      if (g === 'help') await shot(wc, `${w}-help${sfx}`);
    }
    const all = Object.values(seen), ref = seen.home;
    const tabRow = s => JSON.stringify([s.file, s.tabs]);
    check(`${lang}-${w}-tab-row-still`, all.every(s => tabRow(s) === tabRow(ref)), all.map(tabRow));
    check(`${lang}-${w}-strip-top-still`, all.every(s => s.strip[0] === ref.strip[0] && s.strip[1] === ref.strip[1] && s.strip[2] === ref.strip[2]), all.map(s => s.strip));
    check(`${lang}-${w}-rows`, all.every(s => s.rows >= 1 && s.rows <= 3 && s.dataRows === s.rows && !s.split && s.sepOk && s.stable && s.overflow <= 1),
      Object.entries(seen).map(([g, s]) => [g, s.rows, s.dataRows, s.split, s.sepOk, s.stable, s.overflow]));
    check(`${lang}-${w}-balanced`, all.every(s => s.rows === 1 || Math.min(...s.rowW) >= 0.25 * Math.max(...s.rowW)), all.map(s => s.rowW));
    const gap = ref.editor[1] - ref.strip[3];
    check(`${lang}-${w}-document-follows`, gap >= 0 && gap <= 16 && all.every(s => s.editor[1] - s.strip[3] === gap), all.map(s => [s.strip[3], s.editor[1]]));
    check(`${lang}-${w}-no-overlap`, ref.file[2] <= ref.tabs[0] && ref.tabs[2] <= ref.w - 8 && ref.w === w, [ref.w, ref.file, ref.tabs]);
    check(`${lang}-${w}-superdoc-adopted`, ref.adopted === 20 && ref.leftInMount === 0 && ref.live, [ref.adopted, ref.leftInMount, ref.live]);
    rows[w] = Object.fromEntries(Object.entries(seen).map(([g, s]) => [g, s.rows + (s.more ? '+more' : '')]));
    await js("document.getElementById('tab-home').click()");
    await wait(200);
    await clickAt(wc, js, '#filebtn');
    const m = await js(MENU_STATE);
    check(`${lang}-${w}-file-menu-in-window`, m.open && m.inWindow, m);
    await shot(wc, `${w}-filemenu${sfx}`);
    await press(wc, 'Escape');
  }
  return { ok: !results.join(' ').includes('FAIL'), report: results.join(' '), rows };
}

// The File menu (shared filemenu.js) by mouse and keyboard, as in Tabele: ARIA, seven items with icons and shortcuts in
// three groups, arrows / Home / End, Escape returns focus to the File button, Enter / Space / ArrowDown open it, a click
// outside closes it, an item runs its command (Settings… opens the Settings dialog, by key and by mouse); a SuperDoc dropdown in the Type strip opens and closes on its own trigger.
async function fileMenuChecks(win, js, wc) {
  const results = [];
  const check = (name, cond, extra) => results.push(`${name}:${cond ? 'ok' : 'FAIL [' + JSON.stringify(extra) + ']'}`);
  await settleAt(win, js, 1200);
  await js("document.getElementById('tab-home').click()");
  wc.sendInputEvent({ type: 'mouseMove', x: 600, y: 600 }); // not hovering the File button (its hover colour differs)
  focusPage(wc);
  await clickAt(wc, js, '#filebtn');
  const m1 = await js(MENU_STATE);
  check('menu-opens-on-click', m1.open && m1.role === 'menu' && m1.expanded === 'true' && m1.focus === 'menu' &&
    m1.items === 'new,open,save,saveAs,print,exportPdf,settings' && m1.labels === 'New|Open…|Save|Save As…|Print…|Export as PDF…|Settings…' &&
    m1.kbd === '⌘N|⌘O|⌘S|⇧⌘S|⌘P|⇧⌘E|⌘,' && m1.icons === 7 && m1.seps === 2, m1);
  const seq = [];
  for (const k of ['Down', 'Down', 'End', 'Home', 'Up']) { await press(wc, k); seq.push((await js(MENU_STATE)).focus); }
  check('menu-arrows', seq.join() === 'new,open,settings,new,settings', seq.join());
  await press(wc, 'Escape');
  const m2 = await js(MENU_STATE);
  check('menu-escape', !m2.open && m2.expanded === 'false' && m2.focus === 'button', m2);
  const opened = [];
  for (const k of ['Return', 'Space', 'Down']) {
    await press(wc, k);
    const s = await js(MENU_STATE);
    opened.push(`${k}:${s.open && s.focus === 'new' ? 'ok' : JSON.stringify(s)}`);
    await press(wc, 'Escape');
  }
  check('menu-opens-by-key', opened.every(x => x.endsWith(':ok')), opened);
  await clickAt(wc, js, '#filebtn');
  await clickAt(wc, js, '#status');
  check('menu-click-outside', !(await js(MENU_STATE)).open);
  const settingsOpen = () => js("!document.getElementById('settings').hidden");
  await js("document.getElementById('filebtn').focus()");
  await press(wc, 'Return');
  await press(wc, 'End');
  await press(wc, 'Return');
  await wait(300);
  const byKey = await settingsOpen();
  const afterKey = await js(MENU_STATE);
  await js('window.__tekst.closeSettings()');
  await clickAt(wc, js, '#filebtn');
  await clickAt(wc, js, '.dk-menu [data-id=settings]');
  await wait(300);
  const byMouse = await settingsOpen();
  const afterMouse = await js(MENU_STATE);
  await shot(wc, 'settings-open');
  await js('window.__tekst.closeSettings()');
  check('menu-activates', byKey && byMouse && !afterKey.open && !afterMouse.open && afterKey.focus === 'set-language' && afterMouse.focus === 'set-language',
    { byKey, byMouse, afterKey: afterKey.focus, afterMouse: afterMouse.focus });
  // a SuperDoc dropdown in the Type strip, opened with a real click, closes on a second click on its trigger
  const ddOpen = () => js("!!document.querySelector('.sd-toolbar-dropdown-menu')");
  await clickAt(wc, js, '#group-home [data-item="btn-textAlign"]');
  await wait(300);
  const dd1 = await ddOpen();
  const dd = await js(`(() => { const m = document.querySelector('.sd-toolbar-dropdown-menu'); if (!m) return null; const cs = getComputedStyle(m); return { radius: cs.borderTopLeftRadius, shadow: cs.boxShadow !== 'none' }; })()`);
  await shot(wc, 'dropdown-open');
  await clickAt(wc, js, '#group-home [data-item="btn-textAlign"]');
  await wait(300);
  const dd2 = await ddOpen();
  if (dd2) await press(wc, 'Escape');
  check('superdoc-dropdown', dd1 && !dd2 && dd && dd.radius === '12px', { dd1, dd2, dd });
  return { ok: !results.join(' ').includes('FAIL'), report: results.join(' ') };
}

// A test run never brings the app to the front: windows are shown inactive (main.js reveal / ready-to-show) and input
// goes to the page only (focusPage). No Tekst window is the focused (key) window, while the page has keyboard focus.
async function stayedBehind(js) {
  const { BrowserWindow } = require('electron');
  const focused = BrowserWindow.getFocusedWindow();
  return { ok: !focused, focusedWindow: focused ? focused.getTitle() : null, pageFocus: await js('document.hasFocus()') };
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
    // a renderer probe (TEKST_PROBE) and the text box group open other documents: no sample text to wait for
    const otherInput = !!process.env.TEKST_PROBE || process.env.TEKST_SMOKE_ONLY === 'textbox';
    for (let i = 0; i < 100 && !otherInput; i++) {
      text = await editorText();
      if (EXPECT.every(s => text.includes(s))) break;
      await wait(150);
    }
    const missing = EXPECT.filter(s => !text.includes(s));
    if (missing.length && !otherInput) return fail('text not rendered: ' + JSON.stringify(missing));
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
    // TEKST_SMOKE_ONLY=pagenumbers: only the page-number group (smoke-pagenumbers.js), on the fixtures in TEKST_PAGENUM_DIR
    if (process.env.TEKST_SMOKE_ONLY === 'pagenumbers') {
      const r = await pageNumberGroup({ openPath, applySettings, shot });
      return finish(r.ok && errors.length === 0, `pagenumbers: ${pageNumberSummary(r)}; renderer errors ${errors.length} ${JSON.stringify(errors)}`);
    }
    // TEKST_SMOKE_ONLY=textbox: only the text box group (smoke-textbox.js), on the fixtures in TEKST_TEXTBOX_DIR
    if (process.env.TEKST_SMOKE_ONLY === 'textbox') {
      const r = await textboxGroup({ openPath, applySettings, shot });
      return finish(r.ok && errors.length === 0, `textbox: ${pageNumberSummary(r)}; renderer errors ${errors.length} ${JSON.stringify(errors)}`);
    }
    // TEKST_SMOKE_ONLY=editing: only the editing group (caret, selection, deletion, paste), on this document
    if (process.env.TEKST_SMOKE_ONLY === 'editing') {
      doc.win.setContentSize(1300, 860);
      await wait(500);
      focusPage(wc);
      const r = await editingChecks({ wc, js, doc, driver: makeDriver(wc, js, name => shot(wc, name)) });
      return finish(r.ok && errors.length === 0, `editing: ${Object.keys(r.notes).length} checks, ${r.failures.length} failed ${JSON.stringify(r.failures)}; renderer errors ${errors.length} ${JSON.stringify(errors)}`);
    }

    // 1b. the Dokumenti look: root, accent, the primary menu (File button, tabs, no quick access, one strip per tab)
    const chrome = await js(CHROME_FACTS);
    const chromeOk = chrome.app === 'tekst' && /\bdk-root\b/.test(chrome.rootClass) && /\bdk-window\b/.test(chrome.rootClass) &&
      chrome.accent === chrome.indigo && chrome.accent === 'rgb(79, 70, 229)' && !chrome.oldPanel &&
      /dk-filebtn/.test(chrome.file.cls) && chrome.file.label === 'File' && chrome.file.filled && chrome.file.popup === 'menu' && chrome.file.expanded === 'false' &&
      chrome.tabs === 'home,insert,page,review,help' && chrome.strips.split(',').every(x => x.endsWith(':true/true')) &&
      !chrome.quick;
    if (!chromeOk) return fail('Dokumenti chrome check failed: ' + JSON.stringify(chrome));
    doc.win.setContentSize(1300, 860);
    await wait(500);
    const tipEn = await tooltipOf(wc, js, '#zoom-in');
    if (!(tipEn.name === 'Zoom In' && tipEn.key === '⌘+' && Number(tipEn.opacity) === 1 && tipEn.inWindow)) return fail('tooltip check (en) failed: ' + JSON.stringify(tipEn));
    const skipLayout = !!process.env.TEKST_SMOKE_SKIP_LAYOUT; // dev aid
    const strips = skipLayout ? null : await stripChecks(doc.win, js, wc, 'en');
    if (strips && !strips.ok) return fail('primary menu check (en) failed: ' + strips.report);
    const menuRes = skipLayout ? null : await fileMenuChecks(doc.win, js, wc);
    if (menuRes && !menuRes.ok) return fail('file menu check failed: ' + menuRes.report);
    doc.win.setContentSize(1300, 860);
    await wait(500);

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
    // the typing landed in the test document through its page only: the app never came to the front
    const behind = await stayedBehind(js);
    if (!behind.ok || !behind.pageFocus) return fail('the test run took the focus: ' + JSON.stringify(behind));

    // 2b. the word-processor features, through the real UI (see smoke-features.js)
    doc.win.setContentSize(1300, 860);
    await wait(400);
    const pdfOut = out.replace(/\.docx$/i, '') + '.pdf';
    const stats = require('../shared/text-stats.js');
    const features = await featureChecks({ doc, wc, js, shot: name => shot(wc, name), marker: MARKER,
      expectWords: Number(process.env.TEKST_SMOKE_EXPECT_WORDS || 0), pdfOut, countWords: stats.countWords });
    console.log('FEATURES: ' + JSON.stringify(features.notes));
    // 2c. caret, selection, deletion and paste (smoke-editing.js), in a second window on a copy of the input
    const editing = await editingGroup({ openPath, input, shot });
    if (!editing.ok) features.failures.push('editing: ' + editing.failures.join(' | '));
    features.ok = features.ok && editing.ok;
    features.notes.editing = `${Object.keys(editing.notes).length} checks, ${editing.failures.length} failed`;
    // 2d. Insert ▸ Page Number (smoke-pagenumbers.js), in windows of its own on the fixtures test/smoke.js made
    if (process.env.TEKST_PAGENUM_DIR) {
      const pagenum = await pageNumberGroup({ openPath, applySettings, shot });
      if (!pagenum.ok) features.failures.push('pagenumbers: ' + pagenum.failures.join(' | '));
      features.ok = features.ok && pagenum.ok;
      features.notes.pagenumbers = pageNumberSummary(pagenum);
    }
    // 2e. Insert ▸ Text Box (smoke-textbox.js), in windows of its own on the fixtures test/smoke.js made
    if (process.env.TEKST_TEXTBOX_DIR) {
      const textbox = await textboxGroup({ openPath, applySettings, shot });
      if (!textbox.ok) features.failures.push('textbox: ' + textbox.failures.join(' | '));
      features.ok = features.ok && textbox.ok;
      features.notes.textbox = pageNumberSummary(textbox);
    }
    focusPage(wc);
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
      JSON.stringify(bsChrome.tabs) !== '["Tekst","Umetni","Stranica","Pregled","Pomoć"]' || bsChrome.layout !== 'sidebar') {
      return fail('state across the language rebuild: ' + JSON.stringify({ viewBefore, viewAfter, bsChrome }));
    }
    // the File menu in Bosnian (opened with a real click on its button, read, closed with Escape)
    focusPage(wc);
    await clickAt(wc, js, '#filebtn');
    const bsMenuState = await js(MENU_STATE);
    await press(wc, 'Escape');
    const bsMenu = { labels: bsMenuState.open ? bsMenuState.labels : null, closed: !(await js(MENU_STATE)).open };
    const bsOk = bs.ui.file === 'Datoteka' && bs.ui.zoomIn === 'Uvećaj' && bs.ui.superdoc.includes('Podebljano') &&
      bs.ui.aria.join('|') === 'Podebljano|Font|Poravnanje|Poništi' && bs.ui.ariaCount >= 20 &&
      bsMenu.labels === 'Novo|Otvori…|Sačuvaj|Sačuvaj kao…|Štampaj…|Izvezi kao PDF…|Postavke…' && bsMenu.closed &&
      bs.menu.file === 'Datoteka' && bs.menu.edit === 'Uredi' && bs.menu.save === 'Sačuvaj' && bs.menu.saveAs === 'Sačuvaj kao…' &&
      bs.menu.settings === 'Postavke…' && bs.menu.openRecent === 'Otvori nedavno' && bs.menu.print === 'Štampaj…' && bs.menu.exportPdf === 'Izvezi kao PDF…' &&
      bs.menu.findReplace === 'Pronađi i zamijeni…' && bs.menu.pageBreak === 'Prijelom stranice' && bs.title.endsWith('Izmijenjeno') && bs.text.includes(MARKER) && doc.dirty;
    const tipBs = await tooltipOf(wc, js, '#zoom-in');
    if (!(tipBs.name === 'Uvećaj' && tipBs.key === '⌘+' && Number(tipBs.opacity) === 1)) return fail('tooltip check (bs) failed: ' + JSON.stringify(tipBs));
    if (!bsOk) return fail('Bosnian UI check failed: ' + JSON.stringify({ ui: { ...bs.ui, superdoc: bs.ui.superdoc.slice(0, 12) }, bsMenu, menu: bs.menu, title: bs.title, marker: bs.text.includes(MARKER), dirty: doc.dirty }));
    // the primary menu after the rebuild in Bosnian (SuperDoc's toolbar was replaced; longer labels): same checks
    const stripsBs = strips ? await stripChecks(doc.win, js, wc, 'bs') : null;
    await js("window.__tekst.selectGroup('review')");
    await settleAt(doc.win, js, 1300);
    if (stripsBs && !stripsBs.ok) return fail('primary menu check (bs) failed: ' + stripsBs.report);
    const dropsBs = dropdownLabelCheck(await js(SD_DROPDOWNS), 'bs');
    if (!dropsBs.ok) return fail('SuperDoc dropdown labels (bs): ' + dropsBs.report);
    const en = await switchTo('en');
    const enOk = en.ui.file === 'File' && en.ui.superdoc.includes('Bold') && !en.ui.superdoc.includes('Podebljano') &&
      en.ui.aria.join('|') === 'Bold|Font family|Alignment|Undo' &&
      en.menu.file === 'File' && en.menu.edit === 'Edit' && en.menu.save === 'Save' && en.menu.settings === 'Settings…' &&
      en.menu.openRecent === 'Open Recent' && en.menu.clearRecent === 'Clear Menu' && en.menu.print === 'Print…' && en.menu.exportPdf === 'Export as PDF…' && en.menu.findReplace === 'Find and Replace…' &&
      en.text.includes(MARKER) && doc.dirty;
    if (!enOk) return fail('English UI check failed: ' + JSON.stringify({ ui: { ...en.ui, superdoc: en.ui.superdoc.slice(0, 12) }, menu: en.menu, title: en.title, marker: en.text.includes(MARKER) }));
    const dropsEn = dropdownLabelCheck(await js(SD_DROPDOWNS), 'en');
    if (!dropsEn.ok) return fail('SuperDoc dropdown labels (en): ' + dropsEn.report);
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
    // the app's name is Slova (formerly Tekst): process name, About (checked above against productName) and its menu item
    const aboutLabel = Menu.getApplicationMenu().getMenuItemById('about').label;
    if (app.getName() !== 'Slova' || !/^About Slova$|^O aplikaciji Slova$/.test(aboutLabel) || !/^About "(About|O aplikaciji) Slova"/.test(aboutRes.report)) {
      return fail(`app name: ${app.getName()}, About item "${aboutLabel}", about: ${aboutRes.report.slice(0, 80)}`);
    }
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
    // date, 503; then Settings ▸ Updates in en/bs (switch off -> no request, Check Now). The Help tab's buttons.
    const upd = await require('./generated/update-smoke')(updater, { setLanguage: switchTo, shot: supShot });
    let updSettings;
    try {
      updSettings = upd.ok ? await updateSettingsCheck({ wc, js, updater, switchTo, shot: supShot, stub: upd.stub }) : null;
    } finally { await upd.restore(); }
    if (!upd.ok) return fail('update: ' + upd.report);
    if (!updSettings.ok) return fail('updates settings: ' + updSettings.report);
    const helpTab = await helpTabCheck({ wc, js, support });
    if (!helpTab.ok) return fail('help tab: ' + helpTab.report);
    // 5. close prompt on a dirty window (dialog stubbed: first Cancel, then Don't Save)
    const finalBehind = await stayedBehind(js); // after the shared About / support / update checks too (reported)
    const closePrompt = await closePromptCheck(doc, js, key);
    if (!closePrompt.ok) return fail('close prompt check failed: ' + JSON.stringify(closePrompt));
    await wait(300); // let late console errors arrive
    const size = fs.statSync(out).size;
    const look = `look: data-app=${chrome.app}, --accent ${chrome.accent} (= --tekst), filled File button, no quick-access icons; ` +
      `tooltip "${tipEn.name} ${tipEn.key}" -> "${tipBs.name} ${tipBs.key}" (opacity ${tipEn.opacity}/${tipBs.opacity}); ` +
      (strips ? `primary menu en: ${strips.report} rows ${JSON.stringify(strips.rows)}; bs: ${stripsBs.report} rows ${JSON.stringify(stripsBs.rows)}; file menu: ${menuRes.report}; ` : 'layout checks skipped; ') +
      `test focus: no Tekst window focused after typing, page focus ${behind.pageFocus}${finalBehind.ok ? '' : ' (at the end: ' + JSON.stringify(finalBehind) + ')'}; ` +
      `features: ${Object.keys(features.notes).length} checks ok (state kept across rebuild: group ${viewAfter.group}, zoom ${viewAfter.zoom}%, comments ${viewAfter.commentsPanel ? 'sidebar' : 'inline'}); PDF ${features.notes.pdfPages} pages -> ${pdfOut}; `;
    const summary = look + `opened ${path.basename(input)}, editor ready in ${tReady}ms; ${EXPECT.length} text probes visible (incl. header/footer); ` +
      `pages ${facts.pages}, images drawn ${facts.imgs}; typed "${MARKER}" via input events; title while dirty "${titleDirty}"; ` +
      `bs UI: menu ${bs.menu.file}/${bs.menu.edit}/${bs.menu.saveAs}, File "${bs.ui.file}", file menu "${bsMenu.labels}" + SuperDoc tooltips ${bs.ui.superdoc.join('/')}, aria-labels ${bs.ui.aria.join('/')} (${bs.ui.ariaCount}); dropdown labels ${dropsBs.report} / ${dropsEn.report}; back to en: ${en.menu.file}/${en.menu.edit}, "${en.ui.file}"; ` +
      `support: ${sup.report}; settings: ${diagSettings.report}; update: ${upd.report}; updates settings: ${updSettings.report}; help tab: ${helpTab.report}; ` +
      `settings in temp profile; close prompt "${closePrompt.message}" (Cancel keeps window, Don't Save closes); saved ${size} bytes to ${out}; about: ${aboutRes.report}; blocked network requests ${doc.blocked.length}; renderer errors ${errors.length}`;
    const ok = errors.length === 0 && doc.blocked.length === 0 && !interactive.includes('FAIL') && features.ok;
    finish(ok, featureFailure + summary + interactive + (errors.length ? ' ' + JSON.stringify(errors) : '') + (doc.blocked.length ? ' ' + JSON.stringify(doc.blocked) : ''));
  } catch (e) {
    finish(false, 'exception: ' + (e && e.stack || e) + '; errors: ' + JSON.stringify(errors));
  }
}

// The page-number group (smoke-pagenumbers.js) on the fixtures in TEKST_PAGENUM_DIR (test/page-number-check.js); it
// saves its files there and names them in a PAGENUM line for test/smoke.js. Its windows' renderer errors count as failures.
async function pageNumberGroup({ openPath, applySettings, shot }) {
  const dir = process.env.TEKST_PAGENUM_DIR;
  if (!dir) return { ok: false, failures: ['TEKST_PAGENUM_DIR not set'], notes: {} };
  const errs = [];
  const watched = async p => {
    const d = await openPath(p);
    if (d) d.win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) errs.push(e.message); });
    return d;
  };
  const fixtures = { plain: path.join(dir, 'plain.docx'), existing: path.join(dir, 'existing.docx'), outDir: dir };
  const r = await pageNumberChecks({ openPath: watched, applySettings, fixtures, shot });
  if (errs.length) { r.ok = false; r.failures.push('renderer errors: ' + JSON.stringify(errs)); }
  console.log('PAGENUM: ' + JSON.stringify(r.files || {}));
  return r;
}
// The text box group (smoke-textbox.js) on the fixtures in TEKST_TEXTBOX_DIR (test/textbox-check.js); its saved files
// are named in a TEXTBOX line for test/smoke.js. Its windows' renderer errors count as failures.
async function textboxGroup({ openPath, shot }) {
  const dir = process.env.TEKST_TEXTBOX_DIR;
  if (!dir) return { ok: false, failures: ['TEKST_TEXTBOX_DIR not set'], notes: {} };
  const errs = [];
  const watched = async p => {
    const d = await openPath(p);
    if (d) d.win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) errs.push(e.message); });
    return d;
  };
  const fixtures = { plain: path.join(dir, 'textbox-plain.docx'), word: path.join(dir, 'textbox-word.docx'), outDir: dir };
  const r = await textboxChecks({ openPath: watched, fixtures, shot });
  if (errs.length) { r.ok = false; r.failures.push('renderer errors: ' + JSON.stringify(errs)); }
  console.log('TEXTBOX: ' + JSON.stringify(r.files || {}));
  if (process.env.TEKST_SMOKE_VERBOSE) console.log('TEXTBOX NOTES: ' + JSON.stringify(r.notes));
  return r;
}
const pageNumberSummary = r => `${Object.keys(r.notes).length} checks, ${r.failures.length} failed${r.failures.length ? ' ' + JSON.stringify(r.failures) : ''}`;

// The editing group (smoke-editing.js) in its own window on a temporary copy of the input, closed afterwards unsaved.
async function editingGroup({ openPath, input, shot }) {
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-editing-')), 'editing.docx');
  fs.copyFileSync(input, copy);
  const d = await openPath(copy);
  if (!d) return { ok: false, failures: ['could not open ' + copy], notes: {} };
  try {
    await d.ready;
    const ewc = d.win.webContents;
    const ejs = code => ewc.executeJavaScript(code);
    for (let i = 0; i < 100 && !(await ejs("window.__tekst.isReady() && document.getElementById('editor').innerText.includes('Step three')")); i++) await wait(100);
    d.win.setContentSize(1300, 860);
    await wait(500);
    focusPage(ewc);
    return await editingChecks({ wc: ewc, js: ejs, doc: d, driver: makeDriver(ewc, ejs, name => shot(ewc, 'editing-' + name)) });
  } catch (e) {
    return { ok: false, failures: ['exception: ' + (e && e.stack || e)], notes: {} };
  } finally {
    d.forceClose = true;
    if (!d.win.isDestroyed()) d.win.close();
    await wait(500);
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

// The Help tab (last tab): Report a problem / Request a feature (the shared report window), a separator, then
// Check for updates… and About Tekst, as labelled buttons (.dk-labelbtn) with icons (report, idea, update, info). Real clicks: the report window and About
// open (Check for Updates is wired through the shared 'update:check-now' and only its presence is checked here, so no
// update request is made outside the update stub run).
async function helpTabCheck({ wc, js, support }) {
  const fails = [];
  await js(`window.__tekst.selectGroup('help')`);
  await wait(250);
  const info = await js(`(() => { const g = document.getElementById('group-help'); if (g.hidden) return null;
    return { clusters: [...g.querySelectorAll('.dk-cluster')].map(c => [...c.querySelectorAll('button')].map(b => b.id + ':' + b.className + ':' + b.innerText.trim() + ':' + !!b.querySelector('svg')).join(',')),
      tab: document.getElementById('tab-help').textContent, last: [...document.querySelectorAll('#groups [role=tab]')].pop().id }; })()`);
  if (!info) return { ok: false, report: 'no help group' };
  const ids = info.clusters.map(c => c.split(',').map(x => x.split(':')[0]).join(','));
  if (JSON.stringify(ids) !== '["btn-report-problem,btn-request-feature","btn-check-updates,btn-about"]') fails.push('buttons ' + JSON.stringify(info.clusters));
  if (!info.clusters.join(',').split(',').every(x => x.split(':')[1] === 'dk-labelbtn' && x.split(':')[2])) fails.push('not labelled ' + JSON.stringify(info.clusters));
  if (!info.clusters.join(',').split(',').every(x => x.split(':')[3] === 'true')) fails.push('missing icon ' + JSON.stringify(info.clusters));
  if (info.last !== 'tab-help') fails.push('help is not the last tab');
  const click = async (id) => {
    const pos = await js(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
    wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  };
  for (const id of ['btn-report-problem', 'btn-request-feature']) {
    await click(id);
    let w = null;
    for (let i = 0; i < 80 && !w; i++) { await wait(100); w = support.windows.feedback; }
    if (!w) fails.push(id + ': report window not opened');
    else { w.close(); for (let i = 0; i < 30 && support.windows.feedback; i++) await wait(100); }
  }
  const { BrowserWindow } = require('electron');
  const before = new Set(BrowserWindow.getAllWindows());
  await click('btn-about');
  let aboutWin = null;
  for (let i = 0; i < 50 && !aboutWin; i++) { await wait(100); aboutWin = BrowserWindow.getAllWindows().find(w => !before.has(w) && !w.isDestroyed()); }
  if (!aboutWin) fails.push('about window not opened');
  else aboutWin.close();
  await js(`window.__tekst.selectGroup('home')`);
  return { ok: !fails.length, report: `"${info.tab}" [${ids.join(' | ')}]; report, request and About open` + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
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
        focusPage(wc); // keyboard focus for the page, without bringing the app to the front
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
