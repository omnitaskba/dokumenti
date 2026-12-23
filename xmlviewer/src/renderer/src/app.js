// XML Prikaz renderer: one file per window, view only. The file is parsed in a worker (./parse-worker.js, the parser
// is src/shared/xml.js) into a flat pre-order model; the tree is a virtualised list (only the rows in view exist in
// the DOM) over a flat array of visible node indexes (src/shared/tree.js visibleRows). Behaviour follows the native
// Mac original (mac-native/). The chrome is the shared Dokumenti primary menu (generated/toolbar.js, filemenu.js,
// components.css), the Help tab (./help-card.js), the shared Settings blocks (support-settings.js, update-settings.js).
const i18n = require('../../i18n/index.js');
const shortcuts = require('../../shared/shortcuts.js');
const tree = require('../../shared/tree.js');
const xml = require('../../shared/xml.js');
const helpCard = require('./help-card.js');

const { t } = i18n;
const api = window.xmlviewer;
const PLATFORM = api.platform || 'darwin';
const $ = id => document.getElementById(id);
// every caught failure is logged through describe(): it also goes to the opt-in diagnostics (support.caught; nothing
// is sent while they are off)
const describe = e => { if (window.DokumentiSupport && window.DokumentiSupport.caught) window.DokumentiSupport.caught(e); return (e && (e.stack || e.message)) || String(e); };
// shared Dokumenti support (generated/support-settings.js): renderer errors go to the opt-in diagnostics, usage
// counters by fixed id, the Settings "Diagnostics" section
const support = window.DokumentiSupport;
if (support) support.forwardErrors(api.invoke);
const track = id => { if (support && id) support.track(api.invoke, id); };
// Usage ids for the diagnostics counters: fixed strings matching [a-z0-9._-]{1,60}, never arguments, names or text.
const USAGE = {
  expandAll: 'view.expand-all', collapseAll: 'view.collapse-all', depth1: 'view.depth-1', depth2: 'view.depth-2', depth3: 'view.depth-3', depth4: 'view.depth-4',
  find: 'edit.find', findNext: 'edit.find-next', findPrevious: 'edit.find-previous', copy: 'edit.copy', copyValue: 'edit.copy-value',
  copyXml: 'edit.copy-xml', copyPath: 'edit.copy-path', copyAttributes: 'edit.copy-attributes', expandChildren: 'view.expand-children', collapseChildren: 'view.collapse-children',
  settings: 'app.settings', report: 'app.report', requestFeature: 'app.request-feature', checkUpdates: 'app.check-updates', about: 'app.about',
};

// ------------------------------------------------------------------ state

let info = null; // doc:init: { name, bytes, language, nameColumn }
let m = null; // the model (src/shared/xml.js)
let expanded = null; // Uint8Array per node: open while not searching
let rows = new Int32Array(0); // the visible rows (node indexes, ascending)
let selected = -1; // node index
let ready = false;

// Diagnostics (opt-in, sent only with an error report): the document's shape: size and encoding kind, node counts by
// kind as buckets, depth, what is shown (search, selection depth, tab). No element or attribute names, no values:
// in XML those are often personal or business data.
const bucket = n => (n <= 1 ? String(n) : n <= 10 ? '2-10' : n <= 100 ? '11-100' : n <= 1000 ? '101-1000' : n <= 10000 ? '1001-10000' : n <= 100000 ? '10001-100000' : n <= 1000000 ? '100001-1000000' : '1000000+');
const SIZE_LABEL = n => (n < 10240 ? '0-10KB' : n < 102400 ? '10-100KB' : n < 1048576 ? '100KB-1MB' : n < 10485760 ? '1-10MB' : n < 104857600 ? '10-100MB' : '100MB+');
let docMeta = null;
function xmlMeta(bytes) {
  try {
    if (!bytes) return null;
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let head = '';
    for (let i = 0; i < Math.min(b.length, 256); i++) head += String.fromCharCode(b[i]);
    const decl = /^(?:\xEF\xBB\xBF)?<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]{1,30})["']/.exec(head);
    const bom = b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF ? 'utf-8' : b[0] === 0xFF && b[1] === 0xFE ? 'utf-16le' : b[0] === 0xFE && b[1] === 0xFF ? 'utf-16be' : null;
    return { sizeBucket: SIZE_LABEL(b.length), bom, declaredEncoding: decl ? decl[1].toLowerCase() : null, xmlDeclaration: /^(?:\xEF\xBB\xBF)?<\?xml/.test(head), doctype: /<!DOCTYPE/i.test(head) };
  } catch (e) { return null; }
}
if (support && support.setContext) support.setContext(() => {
  const x = { ...(docMeta || {}), ready, group: currentGroup };
  if (m) {
    const kinds = [0, 0, 0, 0, 0];
    let maxDepth = 0;
    for (let i = 0; i < m.count; i++) { kinds[m.kind[i]]++; if (m.depth[i] > maxDepth) maxDepth = m.depth[i]; }
    Object.assign(x, { nodes: bucket(m.count), elements: bucket(kinds[1]), texts: bucket(kinds[2]), comments: bucket(kinds[3]), pis: bucket(kinds[4]),
      attributes: bucket(m.attrNames ? m.attrNames.length : 0), maxDepth, rows: bucket(rows.length), searching: filtering(),
      matches: find.result ? bucket(find.result.matches.length) : null, selectedDepth: selected >= 0 ? m.depth[selected] : null });
  }
  return { loading: !ready, xml: x };
});
// The OFFERED report only (sent when the user presses Send report after an error): the tree's shape without a single
// name: nodes per depth, children per element and attributes per element as histograms, the selected node's depth.
if (support && support.setReportContext) support.setReportContext(() => {
  if (!m) return { xml: { ready, model: false } };
  const perDepth = {}, children = {}, attrs = {};
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const kids = new Map();
  const n = Math.min(m.count, 2000000);
  for (let i = 0; i < n; i++) {
    bump(perDepth, m.depth[i] > 30 ? '31+' : String(m.depth[i]));
    if (m.parent && m.parent[i] >= 0) kids.set(m.parent[i], (kids.get(m.parent[i]) || 0) + 1);
    if (m.kind[i] === 1 && m.attrStart) bump(attrs, bucket(m.attrStart[i + 1] - m.attrStart[i]));
  }
  for (const c of kids.values()) bump(children, bucket(c));
  // histograms as 'bucket:count' lists (object keys must be plain names on the way to the server)
  const list = h => Object.entries(h).map(([k, c]) => `${k}:${c}`);
  return { xml: { ready, nodes: bucket(m.count), perDepth: list(perDepth), children: list(children), attributes: list(attrs), selectedDepth: selected >= 0 ? m.depth[selected] : null } };
});
const find = { term: '', result: null, expanded: null, index: -1, searchIndex: null, timer: null };
const filtering = () => !!find.result;

// ------------------------------------------------------------------ appearance: light / dark with the system
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = darkQuery.matches ? 'dark' : 'light'; };
applyTheme();
darkQuery.addEventListener('change', applyTheme);

// ------------------------------------------------------------------ primary menu

function hydrateIcons(root = document) {
  try { window.DokumentiIcons.hydrate(root); } catch (e) { console.warn('[xmlviewer] icons', e); }
}
const iconSvg = name => { try { return window.DokumentiIcons.svg(name); } catch (e) { return ''; } };
const cluster = (...children) => { const c = document.createElement('span'); c.className = 'dk-cluster'; c.append(...children); return c; };

// A toolbar button with its tooltip (as Skripta's makeButton): option = icon + visible label (.dk-option), else an icon
// button; text = a text-only option (the depth digits)
function makeButton({ id, iconName, label, tip, tipVars, kbd, option = false, text = null, className = '', onClick }) {
  const wrap = document.createElement('span');
  wrap.className = 'dk-tip';
  const b = document.createElement('button');
  b.type = 'button';
  b.id = id;
  b.className = (option || text ? 'dk-option' : 'dk-iconbtn') + (className ? ' ' + className : '');
  if (iconName) b.dataset.dkIcon = iconName;
  if (text !== null) { b.textContent = text; b.dataset.i18nLabel = tip; b.dataset.i18nVars = JSON.stringify(tipVars || {}); } else if (!option) b.dataset.i18nLabel = label;
  const tipId = 'tip-' + id;
  b.setAttribute('aria-describedby', tipId);
  if (option) {
    const span = document.createElement('span');
    span.dataset.i18n = label;
    span.className = 'label';
    b.append(span);
  }
  const tt = document.createElement('span');
  tt.className = 'dk-tooltip';
  tt.setAttribute('role', 'tooltip');
  tt.id = tipId;
  const name = document.createElement('span');
  name.dataset.i18n = tip || label;
  if (tipVars) name.dataset.i18nVars = JSON.stringify(tipVars);
  tt.append(name);
  if (kbd) { const k = document.createElement('kbd'); k.textContent = kbd; tt.append(k); }
  wrap.append(b, tt);
  b.addEventListener('mousedown', e => e.preventDefault()); // keep the tree's focus
  b.addEventListener('click', () => { Promise.resolve(onClick()).catch(err => console.error('[xmlviewer] action failed: ' + describe(err))); });
  return wrap;
}

// A labelled Help button: icon + visible text (shared class .dk-labelbtn), as Skripta's
function makeLabelButton({ id, icon, label, command, action }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = id;
  b.className = 'dk-labelbtn';
  if (icon) b.dataset.dkIcon = icon;
  const span = document.createElement('span');
  span.dataset.i18n = label;
  b.append(span);
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', () => {
    if (command) track(USAGE[command]);
    Promise.resolve(api.invoke(...helpCard.helpInvoke(action))).catch(err => console.error('[xmlviewer] help action failed: ' + describe(err)));
  });
  return b;
}

function searchCluster() {
  const box = document.createElement('span');
  box.className = 'search';
  const lens = document.createElement('span');
  lens.className = 'lens';
  lens.dataset.dkIcon = 'find';
  const input = document.createElement('input');
  input.id = 'search';
  input.className = 'dk-input';
  input.type = 'search';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.i18nPlaceholder = 'find.placeholder';
  input.dataset.i18nLabel = 'find.label';
  lens.append(input);
  box.append(lens);
  return cluster(box,
    makeButton({ id: 'find-prev', iconName: 'chevron-up', label: 'find.prev', kbd: '⇧⌘G', onClick: () => command('findPrevious') }),
    makeButton({ id: 'find-next', iconName: 'chevron-down', label: 'find.next', kbd: '⌘G', onClick: () => command('findNext') }));
}

const GROUPS = {};
function buildGroups() {
  const depthLabel = document.createElement('span');
  depthLabel.className = 'depth-label';
  depthLabel.dataset.i18n = 'tb.depth';
  GROUPS.home = [
    cluster(
      makeButton({ id: 'btn-collapse', iconName: 'collapse-all', label: 'tb.collapseAll', kbd: '⇧⌘E', option: true, onClick: () => command('collapseAll') }),
      makeButton({ id: 'btn-expand', iconName: 'expand-all', label: 'tb.expandAll', kbd: '⌘E', option: true, onClick: () => command('expandAll') }),
    ),
    cluster(depthLabel, ...[1, 2, 3, 4].map(d => makeButton({ id: 'btn-depth' + d, text: String(d), tip: 'tb.depthN', tipVars: { n: d }, kbd: '⌘' + d, className: 'depth-btn', onClick: () => command('depth' + d) }))),
    cluster(
      makeButton({ id: 'btn-copy', iconName: 'copy', label: 'tb.copy', tip: 'tb.copyTip', kbd: '⌘C', option: true, onClick: () => command('copy') }),
      makeButton({ id: 'btn-copy-xml', iconName: 'copy', label: 'tb.copyXml', option: true, onClick: () => command('copyXml') }),
      makeButton({ id: 'btn-copy-path', iconName: 'copy', label: 'tb.copyPath', kbd: '⌥⌘C', option: true, onClick: () => command('copyPath') }),
    ),
    searchCluster(),
  ];
  GROUPS.help = helpCard.helpClusters({ updatesInApp: api.updatesInApp !== false }).map(items => cluster(...items.map(makeLabelButton)));
  // the search keeps its place longest; the copy buttons go into More first
  GROUPS.home[2].dataset.dkDrop = '3';
  GROUPS.home[1].dataset.dkDrop = '2';
  GROUPS.home[0].dataset.dkDrop = '1';
  GROUPS.help.forEach((c, i) => { if (i > 0) c.dataset.dkDrop = String(i); });
  $('strip-store').append(...Object.values(GROUPS).flat());
}

const strip = $('options');
const grouptabs = $('grouptabs');
const tabs = [...grouptabs.querySelectorAll('[role=tab]')];
const toolbarLayout = window.DokumentiToolbar.attach(strip, { maxRows: 3, moreLabel: () => t('toolbar.more') });
let currentGroup = 'home';

function selectGroup(name, { focusTab = false } = {}) {
  currentGroup = name;
  toolbarLayout.closeMore();
  const store = $('strip-store');
  for (const [g, list] of Object.entries(GROUPS)) if (g !== name) store.append(...list);
  strip.replaceChildren(...(GROUPS[name] || []));
  for (const tab of tabs) {
    const on = tab.dataset.group === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) strip.setAttribute('aria-labelledby', tab.id);
    if (on && focusTab) tab.focus();
  }
  toolbarLayout.refresh();
}
for (const tab of tabs) {
  tab.addEventListener('mousedown', e => e.preventDefault());
  tab.addEventListener('click', () => selectGroup(tab.dataset.group));
  tab.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(tab);
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    if (j === null) return;
    e.preventDefault();
    selectGroup(tabs[j].dataset.group, { focusTab: true });
  });
}

// The file menu: Open…, the recent files (Open Recent), Close, Settings… (XML Prikaz has nothing to save or print)
let recentFiles = [];
const baseName = f => String(f).split(/[\\/]/).pop();
function fileMenuItems() {
  const items = [{ id: 'open', icon: 'open', labelKey: 'menu.file.open', shortcut: '⌘O' }];
  const names = recentFiles.map(baseName);
  recentFiles.slice(0, 6).forEach((f, i) => items.push({
    id: 'recent:' + i, icon: 'recent', label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${baseName(f.slice(0, f.length - names[i].length - 1))}` : names[i], separatorBefore: i === 0,
  }));
  items.push({ id: 'close', icon: 'close', labelKey: 'menu.file.close', shortcut: '⌘W', separatorBefore: true });
  items.push({ id: 'settings', icon: 'settings', labelKey: 'menu.app.settings', shortcut: '⌘,', separatorBefore: true });
  return items;
}
function fileCommand(id) {
  if (id === 'open' || id === 'close') return api.invoke('file', id);
  if (id.startsWith('recent:')) { const f = recentFiles[Number(id.slice(7))]; return f ? api.invoke('file:open-recent', f) : null; }
  return command(id);
}
const fileMenu = window.DokumentiFileMenu.attach($('filebtn'), {
  items: fileMenuItems, t: k => t(k), shortcutLabel: k => shortcuts.label(k, PLATFORM),
  onSelect: id => { Promise.resolve(fileCommand(id)).catch(err => console.error('[xmlviewer] file menu: ' + describe(err))); },
});

function applyLabels() {
  document.documentElement.lang = i18n.getLanguage();
  const vars = el => (el.dataset.i18nVars ? JSON.parse(el.dataset.i18nVars) : undefined);
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel, vars(el)));
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n, vars(el));
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  // shortcut hints are written with macOS glyphs; Windows shows Ctrl+…
  for (const el of document.querySelectorAll('kbd')) { if (!el.dataset.mac) el.dataset.mac = el.textContent; el.textContent = shortcuts.label(el.dataset.mac, PLATFORM); }
  renderSettings();
  updateStatus();
  if (errorShown) showError(errorShown);
  toolbarLayout.refresh();
  if (fileMenu.isOpen) fileMenu.refresh();
}

// ------------------------------------------------------------------ the tree view (virtualised)

const view = $('tree');
const spacer = $('tree-spacer');
const rowsEl = $('tree-rows');
const viewer = $('viewer');
let ROW_H = 22;
let INDENT = 14;
const CHEVRON = iconSvg('chevron-right');
const pool = [];
let renderQueued = false;

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function marked(text) {
  if (!filtering()) return esc(text);
  const ranges = tree.highlightRanges(text, find.result.term);
  if (!ranges.length) return esc(text);
  let out = '', at = 0;
  for (const [a, b] of ranges) { out += esc(text.slice(at, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>'; at = b; }
  return out + esc(text.slice(at));
}

// The Attributes cell: the name, `="`, the quotes and separators dim, the value not; a match may span runs
function runsHtml(runs) {
  const ranges = filtering() ? tree.highlightRanges(runs.map(r => r.text).join(''), find.result.term) : [];
  return tree.markRuns(runs, ranges).map(p => `<span class="${p.dim ? 'ad' : 'av'}">${p.mark ? `<mark>${esc(p.text)}</mark>` : esc(p.text)}</span>`).join('');
}

const isOpen = n => (filtering() ? find.expanded[n] : expanded[n]) === 1;
const currentMatch = () => (filtering() && find.index >= 0 ? find.result.matches[find.index] : -1);

function rowHtml(n) {
  const has = tree.hasChildren(m, n);
  const open = has && isOpen(n);
  const nm = tree.displayName(m, n);
  const val = tree.displayValue(m, n);
  const full = tree.value(m, n);
  const tip = full.length > 40 ? ` title="${esc(full.slice(0, 2000))}"` : '';
  return `<div class="c-name" style="padding-left:${m.depth[n] * INDENT + 4}px"><span class="tw${open ? ' open' : ''}">${has ? CHEVRON : ''}</span>` +
    `<span class="label"><span class="nm">${marked(nm)}</span></span></div>` +
    `<div class="c-val"${tip}>${marked(val)}</div>` +
    (showAttrs ? (tree.attrCount(m, n) ? `<div class="c-attr" title="${esc(tree.attributeLines(m, n).slice(0, 4000))}">${runsHtml(tree.attributeRuns(m, n))}</div>` : '<div class="c-attr"></div>') : '');
}

// The rendered window: the rows in view plus about one viewport above and below (at least OVERSCAN rows each side), so
// trackpad and momentum scrolling, which the compositor moves before this runs, never uncovers an empty band. Pooled
// row elements are bound to row indices: slot = row index % pool size, each positioned by its own transform, so a
// scroll step rebuilds only the rows that enter the window (their neighbours keep their DOM, tooltips and marks).
const OVERSCAN = 20;
let renderSig = '';
let renderRows = null;
const stats = { renders: 0, skipped: 0, rebuilt: 0 }; // for the smoke test
function renderWindow(top = view.scrollTop) {
  const inView = Math.ceil(view.clientHeight / ROW_H) + 1;
  const over = Math.max(OVERSCAN, inView);
  const first = Math.max(0, Math.floor(top / ROW_H) - over);
  const end = Math.min(rows.length, Math.floor(top / ROW_H) + inView + over);
  return { first, count: Math.max(0, end - first), size: inView + 2 * over + 1 };
}
// after anything that changes how rows look without changing the rows array (language, a rebuilt list)
function invalidateRows() { for (const r of pool) r.dataset.key = ''; renderSig = ''; renderRows = null; }

function render() {
  renderQueued = false;
  if (!m) return;
  const { first, count, size } = renderWindow();
  const cur = currentMatch();
  const sig = `${first}|${count}|${rows.length}|${selected}|${cur}|${find.term}|${ROW_H}|${INDENT}|${showAttrs ? 1 : 0}`;
  if (sig === renderSig && renderRows === rows) { stats.skipped++; return; }
  stats.renders++;
  spacer.style.height = rows.length * ROW_H + 'px';
  // the pool holds a whole window; when the window grows (a taller window) the slots are reassigned once
  if (pool.length < size) {
    while (pool.length < size) {
      const r = document.createElement('div');
      r.className = 'row';
      r.setAttribute('role', 'treeitem');
      r.hidden = true;
      rowsEl.append(r);
      pool.push(r);
    }
    for (const r of pool) r.dataset.key = '';
  }
  const P = pool.length;
  const used = new Uint8Array(P);
  for (let ri = first; ri < first + count; ri++) {
    const k = ri % P;
    used[k] = 1;
    const r = pool[k];
    const n = rows[ri];
    const key = `${n}|${isOpen(n) ? 1 : 0}|${find.term}`;
    if (r.dataset.key !== key) {
      r.dataset.key = key;
      r.dataset.node = String(n);
      r.innerHTML = rowHtml(n);
      stats.rebuilt++;
      r.setAttribute('aria-level', String(m.depth[n] + 1));
      if (tree.hasChildren(m, n)) r.setAttribute('aria-expanded', String(isOpen(n))); else r.removeAttribute('aria-expanded');
    }
    if (r.dataset.ri !== String(ri) || r.dataset.h !== String(ROW_H)) {
      r.dataset.ri = String(ri);
      r.dataset.h = String(ROW_H);
      r.style.transform = `translateY(${ri * ROW_H}px)`;
    }
    // zebra stays with the row index, the kind with the node
    r.className = 'row' + (ri & 1 ? ' odd' : '') + (m.kind[n] !== xml.KIND.ELEMENT ? ' nonel' : '') + (n === selected ? ' sel' : '') + (n === cur ? ' current' : '');
    r.setAttribute('aria-selected', String(n === selected));
    if (r.hidden) r.hidden = false;
  }
  for (let k = 0; k < P; k++) if (!used[k] && !pool[k].hidden) { pool[k].hidden = true; pool[k].dataset.node = ''; pool[k].dataset.ri = ''; pool[k].dataset.key = ''; }
  renderSig = sig;
  renderRows = rows;
}
const queueRender = () => { if (!renderQueued) { renderQueued = true; requestAnimationFrame(render); } };
view.addEventListener('scroll', queueRender, { passive: true });
if (typeof ResizeObserver === 'function') new ResizeObserver(() => { layoutColumns(); queueRender(); }).observe(view);

/** Row index of node n in the visible rows (binary search: rows are in document order), or -1. */
function rowOf(n) {
  let lo = 0, hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid] === n) return mid;
    if (rows[mid] < n) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

function rebuildRows() {
  rows = filtering() ? tree.visibleRows(m, find.expanded, find.result.inFilter) : tree.visibleRows(m, expanded);
  // the selection stays on its node, or moves to the nearest visible ancestor when its branch was closed
  if (selected >= 0 && rowOf(selected) < 0) {
    let p = m.parent[selected];
    while (p >= 0 && rowOf(p) < 0) p = m.parent[p];
    setSelected(p >= 0 ? p : -1, { scroll: false, rerender: false });
  }
  invalidateRows();
  render();
}

function scrollToRow(ri, { center = false } = {}) {
  if (ri < 0) return;
  const top = ri * ROW_H, h = view.clientHeight;
  if (top >= view.scrollTop && top + ROW_H <= view.scrollTop + h) return;
  view.scrollTop = center ? Math.max(0, top - (h - ROW_H) / 2) : (top < view.scrollTop ? top : top + ROW_H - h);
}

function setSelected(n, { scroll = true, center = false, rerender = true } = {}) {
  selected = n;
  if (scroll && n >= 0) scrollToRow(rowOf(n), { center });
  updateStatus();
  if (rerender) render();
}

/** Opens what hides n, selects it and scrolls it into view. */
function reveal(n, { select = true, center = true } = {}) {
  if (n < 0) return;
  const state = filtering() ? find.expanded : expanded;
  let changed = false;
  for (let p = m.parent[n]; p >= 0; p = m.parent[p]) if (!state[p]) { state[p] = 1; changed = true; }
  if (changed) rebuildRows();
  if (select) setSelected(n, { center }); else scrollToRow(rowOf(n), { center });
}

function toggle(n, recursive = false) {
  if (!tree.hasChildren(m, n)) return;
  const state = filtering() ? find.expanded : expanded;
  const open = !state[n];
  if (recursive) tree.setSubtree(m, state, n, open); else state[n] = open ? 1 : 0;
  rebuildRows();
}

// ------------------------------------------------------------------ commands

function expandAll() {
  if (filtering()) find.expanded.fill(1); else expanded.fill(1);
  rebuildRows();
  if (selected >= 0) reveal(selected);
}
function collapseAll() {
  if (filtering()) find.expanded.fill(0); else expanded.fill(0);
  rebuildRows();
}
function expandToDepth(d) {
  const keep = selected;
  tree.expandToDepth(m, filtering() ? find.expanded : expanded, d);
  rebuildRows();
  if (keep >= 0) reveal(keep);
}

async function copyToClipboard(text) {
  if (text == null) return false;
  return api.invoke('clipboard:write', text);
}

function command(cmd) {
  if (cmd === 'settings') { track(USAGE.settings); openSettings(); return null; }
  if (cmd === 'find') { track(USAGE.find); focusSearch(); return null; }
  if (!m) return null;
  if (USAGE[cmd]) track(USAGE[cmd]);
  switch (cmd) {
    case 'expandAll': expandAll(); break;
    case 'collapseAll': collapseAll(); break;
    case 'depth1': case 'depth2': case 'depth3': case 'depth4': expandToDepth(Number(cmd.slice(5))); break;
    case 'findNext': step(1); break;
    case 'findPrevious': step(-1); break;
    case 'copy': case 'copyValue': return selected >= 0 ? copyToClipboard(tree.copyText(m, selected)) : null;
    case 'copyXml': return selected >= 0 ? copyToClipboard(tree.toXml(m, selected)) : null;
    case 'copyPath': return selected >= 0 ? copyToClipboard(tree.path(m, selected)) : null;
    case 'copyAttributes': return selected >= 0 && tree.attrCount(m, selected) ? copyToClipboard(tree.attributeLines(m, selected)) : null;
    case 'expandChildren': if (selected >= 0) { tree.setSubtree(m, filtering() ? find.expanded : expanded, selected, true); rebuildRows(); } break;
    case 'collapseChildren': if (selected >= 0) { tree.setSubtree(m, filtering() ? find.expanded : expanded, selected, false); rebuildRows(); } break;
    default: return null;
  }
  return null;
}

// ------------------------------------------------------------------ search

const searchInput = () => $('search');

function focusSearch() {
  if (currentGroup !== 'home') selectGroup('home');
  const input = searchInput();
  input.focus();
  input.select();
}

function applySearch(raw) {
  clearTimeout(find.timer);
  const term = tree.searchTerm(raw);
  if (term === find.term) return false;
  const keep = selected;
  find.term = term;
  if (!term) {
    find.result = null;
    find.expanded = null;
    find.index = -1;
    // as the Mac original: back to depth 1, keeping the selection
    tree.expandToDepth(m, expanded, 1);
    rebuildRows();
    if (keep >= 0) reveal(keep);
    updateStatus();
    return true;
  }
  if (!find.searchIndex) find.searchIndex = tree.searchIndex(m);
  find.result = tree.search(m, term, find.searchIndex);
  find.expanded = new Uint8Array(m.count).fill(1);
  find.index = find.result.matches.length ? 0 : -1;
  view.scrollTop = 0;
  rebuildRows();
  if (find.index >= 0) reveal(find.result.matches[0]);
  updateStatus();
  return true;
}

function step(delta) {
  if (!filtering() || !find.result.matches.length) return;
  find.index = tree.nextMatchIndex(find.result.matches, find.index, delta);
  reveal(find.result.matches[find.index]);
  updateStatus();
}

function wireSearch() {
  const input = searchInput();
  input.addEventListener('input', () => {
    clearTimeout(find.timer);
    find.timer = setTimeout(() => applySearch(input.value), 200);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Return with an unchanged term goes to the next match (⇧Return: previous)
      if (!applySearch(input.value)) step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      input.value = '';
      applySearch('');
      view.focus();
    } else if (e.key === 'ArrowDown' && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      view.focus();
    }
  });
  // the native clear button (×) of a search field
  input.addEventListener('search', () => { if (!input.value) applySearch(''); });
}

// ------------------------------------------------------------------ status bar

function updateStatus() {
  const pathEl = $('status-path');
  const infoEl = $('status-info');
  if (!m) { pathEl.textContent = ''; infoEl.textContent = ''; return; }
  if (selected >= 0) {
    const p = tree.path(m, selected);
    pathEl.textContent = '‎' + p + '‎';
    pathEl.title = p;
    pathEl.classList.remove('placeholder');
  } else {
    pathEl.textContent = t('status.pathPlaceholder');
    pathEl.title = '';
    pathEl.classList.add('placeholder');
  }
  if (filtering()) {
    const total = find.result.matches.length;
    infoEl.textContent = total ? `${t('status.matches', { n: (find.index + 1).toLocaleString(), total: total.toLocaleString() })}  ${t('status.matchesHint', { key: shortcuts.label('⌘G', PLATFORM) })}` : t('status.noMatches');
  } else {
    infoEl.textContent = m.name[0];
  }
}

// ------------------------------------------------------------------ mouse and keyboard

const rowNode = el => { const r = el && el.closest('.row'); return r && r.dataset.node !== '' ? Number(r.dataset.node) : -1; };

view.addEventListener('mousedown', (e) => {
  const n = rowNode(e.target);
  if (n < 0 || e.button !== 0) return;
  if (e.target.closest('.tw')) { e.preventDefault(); view.focus(); toggle(n, e.altKey); setSelected(n, { scroll: false }); return; }
  setSelected(n, { scroll: false });
});
view.addEventListener('dblclick', (e) => { const n = rowNode(e.target); if (n >= 0 && !e.target.closest('.tw')) toggle(n, e.altKey); });
view.addEventListener('contextmenu', async (e) => {
  const n = rowNode(e.target);
  if (n < 0) return;
  e.preventDefault();
  setSelected(n, { scroll: false });
  const cmd = await api.invoke('tree:context', { hasChildren: tree.hasChildren(m, n), hasAttributes: tree.attrCount(m, n) > 0 });
  if (cmd) command(cmd);
});

view.addEventListener('keydown', (e) => {
  if (!m || e.metaKey || e.ctrlKey) return;
  const ri = selected >= 0 ? rowOf(selected) : -1;
  const page = Math.max(1, Math.floor(view.clientHeight / ROW_H) - 1);
  const go = (r) => { if (rows.length) setSelected(rows[Math.max(0, Math.min(rows.length - 1, r))]); };
  switch (e.key) {
    case 'ArrowDown': go(ri + 1); break;
    case 'ArrowUp': go(ri < 0 ? 0 : ri - 1); break;
    case 'PageDown': go(ri + page); break;
    case 'PageUp': go(ri - page); break;
    case 'Home': go(0); break;
    case 'End': go(rows.length - 1); break;
    case 'ArrowRight':
      if (selected < 0 || !tree.hasChildren(m, selected)) break;
      if (e.altKey) { tree.setSubtree(m, filtering() ? find.expanded : expanded, selected, true); rebuildRows(); } else if (!isOpen(selected)) toggle(selected); else go(ri + 1);
      break;
    case 'ArrowLeft':
      if (selected < 0) break;
      if (e.altKey && tree.hasChildren(m, selected)) { tree.setSubtree(m, filtering() ? find.expanded : expanded, selected, false); rebuildRows(); } else if (tree.hasChildren(m, selected) && isOpen(selected)) toggle(selected); else if (m.parent[selected] >= 0) setSelected(m.parent[selected]);
      break;
    case 'Enter': case ' ': if (selected >= 0) toggle(selected); break;
    default: return;
  }
  e.preventDefault();
});

// Copy (⌘C / Ctrl+C, the Edit menu's copy role): the selected row's value or XML, unless a text field has a selection.
// beforecopy is cancelled so that Chromium enables Copy without a text selection.
const fieldSelection = () => {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
};
document.addEventListener('beforecopy', (e) => { if (m && selected >= 0 && !fieldSelection() && !String(window.getSelection())) e.preventDefault(); });
document.addEventListener('copy', (e) => {
  if (!m || selected < 0 || fieldSelection() || String(window.getSelection())) return;
  e.preventDefault();
  e.clipboardData.setData('text/plain', tree.copyText(m, selected));
  track(USAGE.copy);
});

// window shortcuts (src/shared/shortcuts.js): also while the search field has focus
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('settings').hidden) { e.preventDefault(); closeSettings(); return; }
  const cmd = shortcuts.windowShortcut(e, PLATFORM);
  if (!cmd || !ready) return;
  e.preventDefault();
  e.stopPropagation();
  Promise.resolve(command(cmd)).catch(err => console.error('[xmlviewer] shortcut failed: ' + describe(err)));
}, true);

// The column dividers: drag (or ← / → when focused) to resize; widths are kept in Settings for the next window.
// Two columns (no attributes in the document): the Element column's width in px (settings nameColumn).
// Three columns (Element | Value | Attributes): the Element and Attributes columns as shares of the width (settings
// attrColumns), so the split follows the window; Value takes the rest (at least MIN_COL).
const MIN_COL = 120;
const resizer = $('col-resize');
const resizerAttr = $('col-resize-attr');
let showAttrs = false;
let nameColumnPx = 420;
let attrCols = { name: 0.4, attrs: 0.35 };
const px = v => parseFloat(getComputedStyle(viewer).getPropertyValue(v)) || 0;
const rowsWidth = () => view.clientWidth || viewer.clientWidth;
function layoutColumns() {
  viewer.style.setProperty('--sbw', Math.max(0, view.offsetWidth - view.clientWidth) + 'px');
  const W = rowsWidth();
  if (!showAttrs) {
    viewer.style.setProperty('--col-name', Math.round(Math.min(Math.max(160, W - MIN_COL), Math.max(MIN_COL, nameColumnPx))) + 'px');
    return;
  }
  let name = Math.max(MIN_COL, attrCols.name * W);
  let attrs = Math.max(MIN_COL, attrCols.attrs * W);
  const over = name + attrs + MIN_COL - W; // a narrow window: shrink both, keeping their proportion
  if (over > 0) { const k = Math.max(0, (name + attrs - over)) / (name + attrs); name *= k; attrs *= k; }
  viewer.style.setProperty('--col-name', Math.round(name) + 'px');
  viewer.style.setProperty('--col-attr', Math.round(attrs) + 'px');
}
let columnSaves = 0; // test aid: how many times the split was sent to Settings
const saveColumns = () => { columnSaves++; return api.invoke('ui:columns', attrCols); };
function setNameColumn(w, save = false) {
  if (!showAttrs) {
    nameColumnPx = Math.round(Math.min(Math.max(160, rowsWidth() - MIN_COL), Math.max(MIN_COL, w)));
    layoutColumns();
    if (save) api.invoke('ui:column', nameColumnPx);
    return nameColumnPx;
  }
  const W = rowsWidth();
  const v = Math.min(W - px('--col-attr') - MIN_COL, Math.max(MIN_COL, w));
  attrCols = { ...attrCols, name: v / W };
  layoutColumns();
  if (save) saveColumns();
  return px('--col-name');
}
function setAttrColumn(w, save = false) {
  const W = rowsWidth();
  const v = Math.min(W - px('--col-name') - MIN_COL, Math.max(MIN_COL, w));
  attrCols = { ...attrCols, attrs: v / W };
  layoutColumns();
  if (save) saveColumns();
  return px('--col-attr');
}
function dragDivider(el, widthAt) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    let lastX = e.clientX;
    let done = false;
    let timer = null;
    // saved at pointerup (or when the capture is lost), and also shortly after the last move: a drag whose pointerup
    // never arrives (seen with synthetic input on Windows) still keeps its width
    const move = (ev) => {
      lastX = ev.clientX;
      widthAt(lastX, false);
      clearTimeout(timer);
      timer = setTimeout(() => widthAt(lastX, true), 300);
    };
    const up = (ev) => {
      clearTimeout(timer);
      if (done) return;
      done = true;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('lostpointercapture', up);
      el.classList.remove('dragging');
      widthAt(ev.type === 'pointerup' ? ev.clientX : lastX, true);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('lostpointercapture', up);
  });
}
dragDivider(resizer, (x, save) => setNameColumn(x - viewer.getBoundingClientRect().left, save));
// the Attributes column's left edge: its width is from there to the rows' right edge
dragDivider(resizerAttr, (x, save) => setAttrColumn(view.getBoundingClientRect().left + view.clientLeft + rowsWidth() - x, save));
resizer.addEventListener('keydown', (e) => {
  const cur = px('--col-name') || 420;
  if (e.key === 'ArrowLeft') { e.preventDefault(); setNameColumn(cur - 20, true); } else if (e.key === 'ArrowRight') { e.preventDefault(); setNameColumn(cur + 20, true); }
});
resizerAttr.addEventListener('keydown', (e) => {
  const cur = px('--col-attr');
  if (e.key === 'ArrowLeft') { e.preventDefault(); setAttrColumn(cur + 20, true); } else if (e.key === 'ArrowRight') { e.preventDefault(); setAttrColumn(cur - 20, true); }
});

// Files dragged from Finder / Explorer onto the window open like File ▸ Open
const hasFiles = e => !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'));
window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.stopPropagation();
  // an Array of the File objects: a FileList reaches the preload (contextBridge) as a plain, non-iterable copy
  if (api.openDropped) api.openDropped([...e.dataTransfer.files]);
}, true);

// ------------------------------------------------------------------ settings

let diagSection = null;
let updSection = null;
function renderSettings() {
  const sel = $('set-language');
  if (!sel.options.length) for (const l of i18n.LANGUAGES) sel.add(new Option(l.name, l.code));
  sel.value = i18n.getLanguage();
  const diag = $('settings-diagnostics');
  if (support && diag) { if (diagSection) diagSection.refresh(); else diagSection = support.mountDiagnostics(diag, api.invoke); }
  const upd = $('settings-updates');
  if (window.DokumentiUpdate && upd) { if (updSection) updSection.refresh(); else updSection = window.DokumentiUpdate.mountUpdates(upd, api.invoke); }
}
function openSettings() { renderSettings(); $('settings').hidden = false; $('set-language').focus(); }
function closeSettings() { $('settings').hidden = true; if (m) view.focus(); }
$('set-language').addEventListener('change', e => api.invoke('settings:set', { language: e.target.value }));
$('settings').querySelector('button.done').addEventListener('click', closeSettings);
$('settings').addEventListener('mousedown', (e) => { if (e.target === $('settings')) closeSettings(); });

api.on('menu', (cmd) => { Promise.resolve(command(cmd)).catch(e => console.error('[xmlviewer] menu command failed: ' + describe(e))); });
api.on('settings:changed', (s) => {
  recentFiles = Array.isArray(s.recent) ? s.recent : [];
  i18n.setLanguage(s.language);
  applyLabels();
  invalidateRows();
  render();
});

// ------------------------------------------------------------------ parsing

// The parser runs in a worker (build/parse-worker.js); if a worker cannot start, on this thread
function parseFile(bytes) {
  return new Promise((resolve) => {
    let worker;
    try { worker = new Worker('build/parse-worker.js'); } catch (e) { worker = null; }
    const local = () => {
      const t0 = performance.now();
      try {
        const text = xml.decode(bytes);
        const t1 = performance.now();
        const model = xml.parse(text);
        resolve({ ok: true, model, decodeMs: t1 - t0, parseMs: performance.now() - t1, worker: false });
      } catch (err) {
        resolve({ ok: false, error: err && err.name === 'XmlError' ? { reason: err.reason, line: err.line, column: err.column } : { reason: String(err && err.message || err), line: 0, column: 0 } });
      }
    };
    if (!worker) { local(); return; }
    worker.onmessage = (e) => { worker.terminate(); resolve({ ...e.data, worker: true }); };
    worker.onerror = (e) => { e.preventDefault(); worker.terminate(); console.error('[xmlviewer] parse worker failed: ' + (e.message || e)); local(); };
    const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    worker.postMessage({ bytes: copy }, [copy]);
  });
}

let errorShown = null;
function showError(err) {
  errorShown = err;
  $('error').hidden = false;
  $('error-title').textContent = t('error.title', { name: info && info.name || '' });
  $('error-where').textContent = err.line ? t('error.where', { line: err.line, column: err.column, reason: err.reason }) : err.reason;
  $('status-path').textContent = '';
  $('status-info').textContent = t('error.malformed');
}

// ------------------------------------------------------------------ start

const twoFrames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

async function init() {
  info = await api.invoke('doc:init');
  i18n.setLanguage(info.language);
  const s = await api.invoke('settings:get');
  recentFiles = (s && s.recent) || [];
  const css = getComputedStyle(viewer);
  ROW_H = parseFloat(css.getPropertyValue('--row-h')) || 22;
  INDENT = parseFloat(css.getPropertyValue('--indent')) || 14;
  buildGroups();
  hydrateIcons();
  wireSearch();
  nameColumnPx = info.nameColumn || 420;
  docMeta = xmlMeta(info.bytes);
  if (info.attrColumns) attrCols = info.attrColumns;
  layoutColumns();
  applyLabels();
  selectGroup('home');
  $('empty-open').addEventListener('click', () => api.invoke('file', 'open'));
  $('error-open').addEventListener('click', () => api.invoke('file', 'open'));
  let report;
  if (!info.bytes) {
    $('empty').hidden = false;
    updateStatus();
    report = { empty: true };
  } else {
    const t0 = performance.now();
    const res = await parseFile(info.bytes);
    info.bytes = null;
    if (!res.ok) {
      showError(res.error);
      api.invoke('doc:failed', res.error);
      report = { error: res.error };
    } else {
      const t1 = performance.now();
      m = res.model;
      showAttrs = tree.hasAttributes(m);
      viewer.classList.toggle('with-attrs', showAttrs);
      layoutColumns();
      expanded = tree.expandToDepth(m, new Uint8Array(m.count), 1);
      rebuildRows();
      setSelected(-1, { scroll: false });
      view.focus();
      report = { nodes: m.count, rows: rows.length, decodeMs: res.decodeMs, parseMs: res.parseMs, worker: res.worker, workerTotalMs: t1 - t0 };
    }
  }
  ready = true;
  document.body.classList.add('ready');
  await twoFrames();
  api.invoke('renderer:ready', report);
}

// test aids for the smoke run (src/main/smoke.js): read-only views of the state, and timed commands
window.__xv = {
  isReady: () => ready,
  hasModel: () => !!m,
  state: () => ({
    nodes: m ? m.count : 0, rows: rows.length, selected: selected >= 0 && m ? tree.path(m, selected) : null,
    filtering: filtering(), term: find.term, matches: filtering() ? find.result.matches.length : 0, matchIndex: find.index,
    status: $('status-info').textContent, path: $('status-path').textContent.replace(/‎/g, ''),
    error: errorShown, empty: !$('empty').hidden, theme: document.documentElement.dataset.theme, language: i18n.getLanguage(),
    group: currentGroup, focus: document.activeElement ? document.activeElement.id || document.activeElement.className : null,
  }),
  // the rendered rows (what is in the DOM): name column text, value text, flags
  renderedRows: () => [...rowsEl.children].filter(r => !r.hidden).sort((a, b) => Number(a.dataset.ri) - Number(b.dataset.ri)).map(r => ({
    node: Number(r.dataset.node), name: r.querySelector('.c-name').textContent, value: r.querySelector('.c-val').textContent,
    tip: r.querySelector('.c-val').title || '', marks: r.querySelectorAll('mark').length,
    attrs: r.querySelector('.c-attr') ? r.querySelector('.c-attr').textContent : null, attrTip: r.querySelector('.c-attr') ? r.querySelector('.c-attr').title : null,
    attrMarks: r.querySelectorAll('.c-attr mark').length, valueMarks: r.querySelectorAll('.c-val mark').length,
    attrMono: r.querySelector('.c-attr') ? getComputedStyle(r.querySelector('.c-attr')).fontFamily : null,
    attrNameColor: r.querySelector('.c-attr .ad') ? getComputedStyle(r.querySelector('.c-attr .ad')).color : null,
    attrValueColor: r.querySelector('.c-attr .av') ? getComputedStyle(r.querySelector('.c-attr .av')).color : null, sel: r.classList.contains('sel'),
    open: r.getAttribute('aria-expanded'), mono: getComputedStyle(r.querySelector('.c-val')).fontFamily,
    nameColor: getComputedStyle(r.querySelector('.nm')).color,
  })),
  domRowCount: () => rowsEl.children.length,
  renderStats: () => ({ ...stats }),
  // is the band scrollTop..scrollTop+clientHeight (+ margin rows) covered by rendered rows? -> { ok, need, have }
  coverage: (margin = 0) => {
    const top = view.scrollTop, h = view.clientHeight;
    const a = Math.max(0, Math.floor(top / ROW_H) - margin), b = Math.min(rows.length - 1, Math.floor((top + h - 1) / ROW_H) + margin);
    const have = new Set([...rowsEl.children].filter(r => !r.hidden && r.dataset.node !== '' && rows[Number(r.dataset.ri)] === Number(r.dataset.node)).map(r => Number(r.dataset.ri)));
    let missing = 0;
    for (let i = a; i <= b; i++) if (!have.has(i)) missing++;
    return { ok: missing === 0, missing, need: [a, b], top, rows: rows.length };
  },
  command: cmd => command(cmd),
  // runs a command and waits until it is painted: milliseconds
  timed: async (cmd, arg) => {
    const t0 = performance.now();
    if (cmd === 'search') applySearch(arg); else command(cmd);
    await twoFrames();
    return performance.now() - t0;
  },
  selectPath: (p) => {
    for (let i = 0; i < m.count; i++) if (tree.path(m, i) === p) { reveal(i); return true; }
    return false;
  },
  selectRow: (ri) => { setSelected(rows[ri]); return tree.path(m, rows[ri]); },
  rowOfPath: (p) => { for (let i = 0; i < m.count; i++) if (tree.path(m, i) === p) return rowOf(i); return -2; },
  scrollTop: () => view.scrollTop,
  scrollTo: (y) => { view.scrollTop = y; render(); return view.scrollTop; },
  nameColumn: () => px('--col-name'),
  setNameColumn: w => setNameColumn(w),
  // the columns as drawn: whether Attributes is shown, the widths (px) of the rows' cells and the header's, and the shares
  columns: () => {
    const head = c => { const el = document.querySelector('.tree-head ' + c); return el ? Math.round(el.getBoundingClientRect().width) : 0; };
    const cell = c => { const el = rowsEl.querySelector('.row:not([hidden]) ' + c); return el ? Math.round(el.getBoundingClientRect().width) : 0; };
    return { showAttrs, withAttrsClass: viewer.classList.contains('with-attrs'), headAttr: head('.col-attr'), headName: head('.col-name'), cellName: cell('.c-name'),
      cellAttr: cell('.c-attr'), cellValue: cell('.c-val'), rowsWidth: rowsWidth(), attrCols, nameColumnPx, columnSaves };
  },
  setAttrColumn: w => setAttrColumn(w),
  openSettings, closeSettings,
  focusTree: () => { view.focus(); return document.activeElement === view; },
};

// test aid: the smoke harness's input fence (F24 is on no Mac keyboard): counts it and swallows it
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F24') return;
  window.__xvFence = (window.__xvFence || 0) + 1;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
document.addEventListener('keyup', (e) => { if (e.key === 'F24') { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

init().catch((e) => {
  console.error('[xmlviewer] failed to start: ' + describe(e));
  api.invoke('alert', 'XML Prikaz', String(e && e.message || e));
});
