// Tekst renderer: hosts one SuperDoc 1.x editor per window. Bundled by scripts/bundle.js into ../build/.
// Everything goes through SuperDoc's public surfaces: the config, the UI controller from
// createSuperDocUI() (commands, selection, comments, zoom, …; wrapped by ./sd1.js where 1.x differs)
// and the Document API at superdoc.activeEditor.doc.
import { SuperDoc } from 'superdoc';
import 'superdoc/style.css';
import { createAdapter, failed, ensureStylesPart, blankDocument, orderSectionProperties, textBoxesOnOpen, textBoxesOnSave } from './sd1.js';
import i18n from '../../i18n/index.js';
import { hydrateIcons, superdocToolbarIcons } from './icons.js';
import stats from '../../shared/text-stats.js';
import shortcuts from '../../shared/shortcuts.js';
import sdLabels from '../../shared/sd-labels.js';
import fonts from '../../shared/fonts.js';
import { createSpellingProvider } from './spelling.js';
import { installEditing, attachEditing, watchSelectionLayer, pastePlainText, guardRunCommands } from './editing.js';
import { attachPageNumbers, readPageNumbers, applyPageNumbers, pageNumberSectionsChanged } from './page-numbers.js';
import { attachTextBoxes, insertTextBox, setTextBoxBorder, currentTextBox, textBoxHasBorder, installTextBoxClicks } from './textbox.js';

const { t } = i18n;
const api = window.tekst;
// shared Dokumenti support (generated/support-settings.js): renderer errors go to the opt-in diagnostics (dropped in
// the main process while they are off), usage counters by command id, the Settings "Diagnostics" section
const support = window.DokumentiSupport;
if (support) support.forwardErrors(api.invoke);
const track = id => { if (support) support.track(api.invoke, id); };
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const $ = id => document.getElementById(id);

let superdoc = null;
let ready = false;
let dirty = false;
let info = null; // { name, fileName, bytes, paper, userName, language, spelling, printView }

// View state that must survive an editor rebuild (language change, spelling toggle).
const view = {
  group: 'home',
  zoom: 100,
  mode: 'editing', // 'editing' | 'suggesting'
  commentsPanel: true,
  spelling: true,
};

// Diagnostics (opt-in, sent only with an error report): the document's structure at that moment: node type names
// around the selection, where it is (body, header, footer, table cell, text box), node and mark type counts, pages.
// Never text, attributes, names or the file name (only its extension).
let docBytes = 0;
const SIZE_LABEL = n => (n < 10240 ? '0-10KB' : n < 102400 ? '10-100KB' : n < 1048576 ? '100KB-1MB' : n < 10485760 ? '1-10MB' : n < 104857600 ? '10-100MB' : '100MB+');
if (support && support.setContext) support.setContext(() => {
  const editor = superdoc && superdoc.activeEditor;
  const shape = support.pmShape ? support.pmShape(editor && editor.state, { marks: true }) : {};
  let where = 'body';
  try {
    const o = (editor && editor.options) || {};
    const anc = (shape.selection && shape.selection.ancestors) || [];
    if (o.isHeaderOrFooter) where = /^[a-z]+$/.test(o.headerFooterType || '') ? o.headerFooterType : 'header-footer';
    else if (currentTextBox(editor)) where = 'text-box';
    else if (anc.includes('tableCell') || anc.includes('tableHeader')) where = 'table-cell';
  } catch (e) { where = 'unknown'; }
  const ext = info && info.fileName ? (/\.([A-Za-z0-9]{1,10})$/.exec(info.fileName) || [])[1] : null;
  return {
    loading: !ready, // main attaches the file's structural fingerprint to an error while the document loads
    doc: { state: info && info.fileName ? 'opened' : 'new', dirty, format: ext ? ext.toLowerCase() : 'none',
      sizeBucket: docBytes ? SIZE_LABEL(docBytes) : null },
    editor: { ...shape, where, ready, pages: counts.pages, page: counts.page, group: view.group, mode: view.mode, commentsPanel: view.commentsPanel,
      spelling: view.spelling, zoom: view.zoom, exporting: exporting > 0 },
  };
});

// The OFFERED report only (sent when the user presses Send report after an error): the node types around the selection
// (two levels up, three siblings each side), text as lengths, mark names, attribute names (values only when true/false
// or one of the few listed below). Never text or attribute values otherwise.
const REPORT_ATTRS = { textAlign: ['left', 'center', 'right', 'justify', 'both'], listStyleType: ['bullet', 'decimal', 'lowerLetter', 'upperLetter', 'lowerRoman', 'upperRoman'],
  type: ['header', 'footer', 'default', 'first', 'even', 'odd'], vMerge: ['restart', 'continue'] };
if (support && support.setReportContext) support.setReportContext(() => {
  const editor = superdoc && superdoc.activeEditor;
  return { editor: support.pmTree ? support.pmTree(editor && editor.state, { attrs: REPORT_ATTRS }) : null, ready, headerFooter: !!(editor && editor.options && editor.options.isHeaderOrFooter) };
});

function setDirty(value) {
  if (dirty === value) return;
  dirty = value;
  api.invoke('doc:dirty', value);
}

// every caught failure is logged through describe(): it also goes to the opt-in diagnostics (support.caught; nothing
// is sent while they are off)
function describe(e) {
  if (support && support.caught) support.caught(e);
  const err = e && (e.error || e);
  if (err && err.stack) return err.stack;
  try { return JSON.stringify(e); } catch (_) { return String(e); }
}

let ed = null; // the SuperDoc 1.x adapter (./sd1.js) of the current editor
const ui = () => ed && ed.ui;
const docApi = () => superdoc && superdoc.activeEditor && superdoc.activeEditor.doc;
const wait = ms => new Promise(r => setTimeout(r, ms));

function run(commandId, payload) {
  if (!ed) return false;
  try {
    return ed.execute(commandId, payload);
  } catch (e) {
    console.warn('[tekst] command failed', commandId, e);
    return false;
  }
}

async function runAsync(commandId, payload) {
  if (!ed) return false;
  try {
    return await ed.execute(commandId, payload);
  } catch (e) {
    console.warn('[tekst] command failed', commandId, e);
    return false;
  }
}

function focusEditor() {
  if (!superdoc || !ready) return;
  try { superdoc.focus({ restoreSelection: true, preventScroll: true }); } catch (e) { /* not mounted */ }
}

// SuperDoc's export waits for animation frames, which Chromium stops while the window is hidden,
// minimised or covered; the main process keeps this window's renderer awake while it runs (see
// keepAwake in main.js), so a save started from the background (save all, close prompt) finishes.
// SuperDoc 1.x reports an export that failed inside its converter through onException and may still
// resolve with a document (without the edits): such an export counts as failed, so nothing is saved.
let exporting = 0;
let exportError = null;
async function exportBytes() {
  await api.invoke('doc:keepAwake', true);
  exporting++;
  exportError = null;
  try {
    const blob = await superdoc.export({ triggerDownload: false });
    if (exportError) throw new Error('The editor could not export the document: ' + (exportError.message || exportError));
    if (!blob || typeof blob.arrayBuffer !== 'function') throw new Error('The editor did not return a document.');
    let bytes = new Uint8Array(await blob.arrayBuffer());
    // a text box's paragraph back where Word keeps it (./sd1.js textBoxesOnSave; unchanged bytes without text boxes)
    bytes = await textBoxesOnSave(bytes);
    // section properties changed by Insert ▸ Page Number: put in the schema's order (./sd1.js)
    return pageNumberSectionsChanged() ? await orderSectionProperties(bytes) : bytes;
  } finally {
    api.invoke('doc:keepAwake', false);
    exporting--;
  }
}

async function save(saveAs) {
  if (!ready) return false;
  api.invoke('doc:saveStage', 'export'); // for save-all's error message if this stalls
  let bytes;
  try {
    bytes = await exportBytes();
  } catch (e) {
    await api.invoke('alert', t('dialog.exportFailed'), String(e && e.message || e));
    return false;
  }
  const ok = await api.invoke('doc:save', bytes, !!saveAs);
  if (ok) setDirty(false);
  return ok;
}

// Print / Export as PDF: the main process renders the exported .docx in a hidden print view.
async function printDoc(kind) {
  if (!ready) return false;
  let bytes;
  try { bytes = await exportBytes(); } catch (e) {
    await api.invoke('alert', t('dialog.exportFailed'), String(e && e.message || e));
    return false;
  }
  return api.invoke('doc:print', bytes, kind);
}

// ------------------------------------------------------------------ selection helpers

function selection() {
  const u = ui();
  return u ? u.selection.getSnapshot() : null;
}

// Paragraph block ids covered by the selection (or the caret's paragraph).
function selectedBlockIds() {
  const s = selection();
  if (!s) return [];
  if (s.target && s.target.segments) return [...new Set(s.target.segments.map(g => g.blockId))];
  const st = s.selectionTarget;
  if (st && st.start && st.start.kind === 'text') return [st.start.blockId];
  return [];
}

function caretTarget() {
  const s = selection();
  const st = s && s.selectionTarget;
  if (!st || !st.start || st.start.kind !== 'text') return null;
  return st;
}

const paragraphTarget = nodeId => ({ kind: 'block', nodeType: 'paragraph', nodeId });

// ------------------------------------------------------------------ chrome labels

// Shortcut labels are written with macOS glyphs (<kbd>⇧⌘S</kbd>); on Windows they read "Ctrl+Shift+S" (the mac text
// is kept in data-mac, so this can run again after a relabel).
const PLATFORM = api.platform || 'darwin';
function localizeShortcuts(root = document) {
  for (const k of root.querySelectorAll('kbd')) {
    if (k.dataset.mac === undefined) k.dataset.mac = k.textContent;
    const text = shortcuts.label(k.dataset.mac, PLATFORM);
    if (k.textContent !== text) k.textContent = text;
    k.hidden = !text;
  }
}

function applyLabels() {
  document.documentElement.lang = i18n.getLanguage();
  localizeShortcuts();
  // icon-only buttons: the name goes to aria-label and to the styled dk-tooltip (no native title)
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel));
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  renderSettings();
  updateStatus();
  updateFindCount();
  closePopover();
  refreshLayouts(); // label widths changed
  if (fileMenu.isOpen) fileMenu.refresh(); // an open file menu switches language live
  localizeSuperDocLabels($('group-home')); // SuperDoc's controls (rebuilt with the editor, renamed here at once)
}

// ------------------------------------------------------------------ our own toolbar buttons

// One button: dk-iconbtn (icon only) or dk-option (icon + label), always with a styled tooltip.
// Labels and tooltips are i18n keys stored on the elements, so applyLabels() relabels them.
function makeButton({ id, iconName, label, tip, kbd, option, onClick, pressed, menu }) {
  const wrap = document.createElement('span');
  wrap.className = 'dk-tip';
  const b = document.createElement('button');
  b.type = 'button';
  b.id = id;
  b.className = option ? 'dk-option' : 'dk-iconbtn';
  b.dataset.dkIcon = iconName;
  if (!option) b.dataset.i18nLabel = label;
  if (pressed !== undefined) b.setAttribute('aria-pressed', String(!!pressed));
  if (menu) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); }
  const tipId = 'tip-' + id;
  b.setAttribute('aria-describedby', tipId);
  if (option) {
    const span = document.createElement('span');
    span.dataset.i18n = label;
    b.append(span);
    if (menu) { const c = document.createElement('span'); c.className = 'caret'; c.dataset.dkIcon = 'chevron-down'; c.dataset.dkIconClass = 'dk-icon--sm'; b.append(c); }
  }
  const tt = document.createElement('span');
  tt.className = 'dk-tooltip';
  tt.setAttribute('role', 'tooltip');
  tt.id = tipId;
  const name = document.createElement('span');
  name.dataset.i18n = tip || label;
  tt.append(name);
  if (kbd) { const k = document.createElement('kbd'); k.dataset.mac = kbd; k.textContent = shortcuts.label(kbd, PLATFORM); tt.append(k); }
  wrap.append(b, tt);
  b.addEventListener('mousedown', e => e.preventDefault()); // keep the document's selection
  b.addEventListener('click', (e) => {
    if (menu) { togglePopover(b, menu); return; }
    closePopover();
    track('toolbar.' + id.replace(/^btn-/, ''));
    Promise.resolve(onClick(e)).catch(err => console.error('[tekst] action failed: ' + describe(err))).finally(focusEditor);
  });
  return wrap;
}

// A run of related controls (dk-cluster). The separator line is drawn at the END of every cluster but
// the last, so when a group wraps, no row starts with a separator and a cluster never breaks apart.
const cluster = (...children) => { const c = document.createElement('span'); c.className = 'dk-cluster'; c.append(...children); return c; };

// ------------------------------------------------------------------ popover menus

const popover = $('popover');
let popoverOwner = null;

function closePopover() {
  if (!popover || popover.hidden) return;
  popover.hidden = true;
  popover.replaceChildren();
  if (popoverOwner) popoverOwner.setAttribute('aria-expanded', 'false');
  popoverOwner = null;
}

function togglePopover(owner, build) {
  if (popoverOwner === owner) { closePopover(); focusEditor(); return; }
  closePopover();
  popoverOwner = owner;
  owner.setAttribute('aria-expanded', 'true');
  popover.replaceChildren();
  build(popover);
  hydrateIcons(popover);
  popover.hidden = false;
  const r = owner.getBoundingClientRect();
  const w = popover.offsetWidth;
  popover.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  popover.style.top = (r.bottom + 6) + 'px';
  const first = popover.querySelector('input, button[aria-checked="true"], button');
  if (first && first.tagName === 'INPUT') first.focus();
}

// A menu item inside the popover; runs fn, closes the popover, returns focus to the document.
function menuItem(labelText, fn, { checked, iconName, description } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'dk-option menu-item';
  b.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemradio');
  if (checked !== undefined) b.setAttribute('aria-checked', String(!!checked));
  if (iconName) b.dataset.dkIcon = iconName;
  const l = document.createElement('span');
  l.className = 'label';
  l.textContent = labelText;
  b.append(l);
  if (description) { const d = document.createElement('span'); d.className = 'desc'; d.textContent = description; b.append(d); }
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', () => {
    closePopover();
    Promise.resolve(fn()).catch(err => console.error('[tekst] action failed: ' + describe(err))).finally(focusEditor);
  });
  return b;
}

function menuHeading(text) {
  const h = document.createElement('div');
  h.className = 'menu-heading';
  h.textContent = text;
  return h;
}

document.addEventListener('mousedown', (e) => {
  if (popover.hidden) return;
  if (popover.contains(e.target) || (popoverOwner && popoverOwner.contains(e.target))) return;
  closePopover();
}, true);

// ------------------------------------------------------------------ Home: bold / italic / underline / strikethrough

// SuperDoc 1.x bug workaround: a run with an explicit "off" (<w:b w:val="false"/>, common in table
// cells written by other apps) imports as an active Bold mark, so its toggle first "removes" bold that
// is not shown and the user has to press ⌘B twice. When SuperDoc's command state says "on" but the
// painted text is not bold (italic, …), Tekst runs SuperDoc's own toggle twice (off, then really on).
// (Setting the value through doc.format.* instead breaks redo afterwards in 1.x.) Used by ⌘B/⌘I/⌘U/⇧⌘X
// and SuperDoc's own B/I/U/S buttons.
const INLINE = { bold: 'bold', italic: 'italic', underline: 'underline', strikethrough: 'strike' };
function inlineMismatch(cmd) {
  const s = selection();
  if (!ed || !s || s.empty || !s.selectionTarget) return false;
  try {
    const painted = ed.readFormat(s.selectionTarget);
    const active = !!(ui().toolbar.getSnapshot().commands[cmd] || {}).active;
    return !!painted && active && !painted[INLINE[cmd]];
  } catch (e) { return false; }
}
function toggleInline(cmd) {
  if (inlineMismatch(cmd)) run(cmd);
  return run(cmd);
}

// SuperDoc's own toolbar buttons for these four (moved into the Type strip, see adoptSuperDocControls) go through the
// same check (capture phase, before Vue).
$('group-home').addEventListener('click', (e) => {
  const item = e.target.closest && e.target.closest('[data-item]');
  const cmd = item && { 'btn-bold': 'bold', 'btn-italic': 'italic', 'btn-underline': 'underline', 'btn-strike': 'strikethrough' }[item.dataset.item];
  if (!cmd || !ready || !inlineMismatch(cmd)) return; // SuperDoc gets it right
  e.preventDefault();
  e.stopPropagation();
  toggleInline(cmd);
  focusEditor();
}, true);

// ------------------------------------------------------------------ Home extras

async function toggleVertAlign(kind) {
  const d = docApi();
  const s = selection();
  if (!d || !s || s.empty || !s.selectionTarget) return;
  let current = null;
  try { current = ed.readFormat(s.selectionTarget).vertAlign; } catch (e) { /* treat as baseline */ }
  await d.format.vertAlign({ target: s.selectionTarget, value: current === kind ? null : kind });
  refreshPressed();
}

const SPACING_PT = [0, 6, 12, 18, 24];

async function setParagraphSpacing(which, pt) {
  const d = docApi();
  for (const id of selectedBlockIds()) {
    await d.format.paragraph.setSpacing({ target: ed.blockAddress(id), [which]: pt * 20 }); // twips
  }
}

// Tekst's own Type buttons, placed into HOME_GROUPS below
const HOME_OWN = {
  subscript: () => makeButton({ id: 'btn-subscript', iconName: 'subscript', label: 'fmt.subscript', pressed: false, onClick: () => toggleVertAlign('subscript') }),
  superscript: () => makeButton({ id: 'btn-superscript', iconName: 'superscript', label: 'fmt.superscript', pressed: false, onClick: () => toggleVertAlign('superscript') }),
  spacing: () => makeButton({ id: 'btn-spacing', iconName: 'paragraph-spacing', label: 'fmt.paraSpacing', menu: (p) => {
    p.append(menuHeading(t('fmt.spaceBefore')));
    for (const pt of SPACING_PT) p.append(menuItem(t('fmt.points', { n: pt }), () => setParagraphSpacing('before', pt)));
    p.append(menuHeading(t('fmt.spaceAfter')));
    for (const pt of SPACING_PT) p.append(menuItem(t('fmt.points', { n: pt }), () => setParagraphSpacing('after', pt)));
    p.classList.add('two-col');
  } }),
};

// ------------------------------------------------------------------ Type tab: SuperDoc's controls in Tekst's groups

// The Type strip is laid out by the shared generated/toolbar.js, whose groups must be the strip's own children. SuperDoc
// 1.x renders its toolbar as one Vue app (three button groups) with no way to split it, so it is mounted out of sight
// (#toolbar, hidden) and each of its item containers (.sd-toolbar-item-ctn: the Vue element with its own listeners) is
// MOVED into a Tekst group (.dk-cluster > .tk-sd). Vue keeps patching those elements where they are (same keys, same
// order, so it never re-inserts them); when SuperDoc remounts its toolbar (every window resize, a new editor) the new
// containers are adopted and the old ones dropped (adoptSuperDocControls, on every change below #toolbar).
// sd: SuperDoc 1.x item names (their buttons carry data-item="btn-<name>"); own: Tekst's buttons (HOME_OWN);
// drop: priority for the strip's More button (higher leaves first; history, font and B/I/U/S never leave first).
const HOME_GROUPS = [
  { sd: ['undo', 'redo'] },
  { sd: ['linkedStyles'], drop: 3 },
  { sd: ['fontFamily', 'fontSize'] },
  { sd: ['bold', 'italic', 'underline', 'strike'], own: ['subscript', 'superscript'] },
  { sd: ['color', 'highlight'], drop: 1 },
  { sd: ['textAlign', 'lineHeight'], own: ['spacing'], drop: 2 },
  { sd: ['list', 'numberedlist', 'indentleft', 'indentright'], drop: 2 },
  { sd: ['tableActions'], drop: 5 },
  { sd: ['copyFormat', 'clearFormatting'], drop: 4 },
];

// SuperDoc's own popups (children of <body>, or inside one) whose aria-labels are renamed (sd-labels.js)
const SD_POPUP = '.sd-toolbar-dropdown-menu, .sd-font-combobox__listbox, .sd-tooltip-content';

function buildHome() {
  const strip = $('group-home');
  for (const g of HOME_GROUPS) {
    g.holder = document.createElement('span');
    g.holder.className = 'tk-sd';
    g.holder.setAttribute('data-editor-ui-surface', ''); // as on SuperDoc's own toolbar: focus here keeps the editor's selection
    g.cluster = cluster(g.holder, ...(g.own || []).map(k => HOME_OWN[k]()));
    if (g.drop) g.cluster.dataset.dkDrop = String(g.drop);
    g.cluster.hidden = !(g.own || []).length; // shown once SuperDoc's controls are in
    strip.append(g.cluster);
  }
  new MutationObserver(adoptSuperDocControls).observe($('toolbar'), { childList: true, subtree: true });
  // SuperDoc's aria-labels are English (sd-labels.js): renamed on the adopted controls whenever SuperDoc (re)renders
  // them, and on its dropdowns and tooltips, which it mounts as children of <body>
  const relabel = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') localizeSdLabel(r.target);
      else for (const n of r.addedNodes) localizeSuperDocLabels(n);
    }
  });
  const watched = { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] };
  relabel.observe(strip, watched);
  // Popups are added to <body>: the font list (.sd-font-combobox__listbox) directly, the dropdown menus inside a
  // container (naive-ui's .v-binder-follower-container) that stays there and gets the menu again on every opening,
  // the tooltips either way. Each such element is renamed when it arrives and watched from then on.
  new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1 || !(n.matches(SD_POPUP) || n.matches('.v-binder-follower-container') || n.querySelector(SD_POPUP))) continue;
        localizeSuperDocLabels(n);
        relabel.observe(n, watched);
      }
    }
  }).observe(document.body, { childList: true });
}

// One element's aria-label in the UI language. The English original is kept (el.tkAriaEn), so a language switch can
// rename it again; a label SuperDoc wrote since (not the one set here) is taken as the new original.
function localizeSdLabel(el) {
  const cur = el.getAttribute && el.getAttribute('aria-label');
  if (cur == null || !(el.closest('.tk-sd') || el.closest(SD_POPUP))) return; // SuperDoc's only
  const en = cur === el.tkAriaSet ? el.tkAriaEn : cur;
  const name = sdLabels.ariaLabel(en, t);
  if (name == null) return;
  el.tkAriaEn = en;
  el.tkAriaSet = name;
  if (cur !== name) el.setAttribute('aria-label', name);
}

function localizeSuperDocLabels(root) {
  if (!root || root.nodeType !== 1) return;
  localizeSdLabel(root);
  for (const el of root.querySelectorAll('[aria-label]')) localizeSdLabel(el);
  for (const tip of [root, ...root.querySelectorAll('.sd-tooltip-content')]) { // "Table options (disabled)"
    if (!tip.matches('.sd-tooltip-content')) continue;
    for (const el of tip.querySelectorAll('span')) {
      if (el.textContent === sdLabels.DISABLED) el.textContent = t('superdoc.aria.disabled');
    }
  }
}

// Idempotent: every group holds the current SuperDoc toolbar's containers for its items, in order.
function adoptSuperDocControls() {
  const root = $('toolbar').querySelector('.superdoc-toolbar'); // the mounted Vue app (null while there is no editor)
  for (const g of HOME_GROUPS) {
    const want = [];
    for (const name of g.sd) {
      let el = root && root.querySelector(`.sd-toolbar-item-ctn:has([data-item="btn-${name}"])`);
      if (el) { el.tkOwner = root; el.tkName = name; } // fresh from SuperDoc
      else el = [...g.holder.children].find(c => c.tkOwner === root && c.tkName === name); // adopted earlier
      if (el) want.push(el);
    }
    const have = [...g.holder.children];
    if (have.length !== want.length || have.some((c, i) => c !== want[i])) g.holder.replaceChildren(...want);
    const empty = !want.length && !(g.own || []).length;
    if (g.cluster.hidden !== empty) g.cluster.hidden = empty;
  }
}

// What SuperDoc's toolbar root did for its items, now that they live in the strip: a mousedown keeps the document's
// focus and selection (not in its font fields); Tab leaves the control the browser's way (SuperDoc's own Tab handler
// looks for its .button-group and would throw); ← / → also cross into the next group.
$('group-home').addEventListener('mousedown', (e) => {
  if (e.target.closest('.tk-sd') && !e.target.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
});
// SuperDoc's button group closes its open dropdown on any press outside the group, which the moved controls now are:
// a press on the open dropdown's own trigger would close it and the click reopen it. That press is kept from SuperDoc's
// outside-press handlers, so the click closes the dropdown, as in SuperDoc's own toolbar.
const sdCtn = el => (el && el.closest ? el.closest('.tk-sd > .sd-toolbar-item-ctn') : null);
let sdLastTrigger = null; // the control last clicked or activated by key: the open dropdown's owner
$('group-home').addEventListener('click', (e) => { sdLastTrigger = sdCtn(e.target) || sdLastTrigger; }, true);
window.addEventListener('pointerdown', (e) => {
  const ctn = sdCtn(e.target);
  if (ctn && ctn === sdLastTrigger && document.querySelector('.sd-toolbar-dropdown-menu')) e.stopPropagation();
}, true);
$('group-home').addEventListener('keydown', (e) => {
  const ctn = sdCtn(e.target);
  if (!ctn) return;
  if (e.key === 'Enter' || e.key === ' ') sdLastTrigger = ctn;
  if (e.key === 'Tab') { e.stopPropagation(); return; }
  if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || /^(INPUT|TEXTAREA)$/.test(e.target.nodeName)) return;
  const dir = e.key === 'ArrowRight' ? 1 : -1;
  if (dir > 0 ? ctn.nextElementSibling : ctn.previousElementSibling) return; // SuperDoc moves within the group
  const all = [...$('group-home').querySelectorAll('.tk-sd > .sd-toolbar-item-ctn')];
  let next = null;
  for (let i = all.indexOf(ctn) + dir; i >= 0 && i < all.length && !next; i += dir) {
    if (all[i].getClientRects().length && !all[i].classList.contains('sd-disabled')) next = all[i];
  }
  if (!next) return;
  e.preventDefault();
  e.stopPropagation();
  ctn.setAttribute('tabindex', '-1');
  next.setAttribute('tabindex', '0');
  (next.querySelector('input:not([disabled]), button:not([disabled]), [role="button"]') || next).focus();
}, true);

// ------------------------------------------------------------------ Insert

// A page break at the caret, as Word's ⌘↩ (an inline <w:br w:type="page"/>). SuperDoc 1.x's Document
// API inserts structural breaks only between blocks and without a target at the document's end, so
// this uses the editor's insertPageBreak command (the same one SuperDoc's own Mod-Enter runs; the
// typed, legacy `editor.commands` surface), and falls back to a break after the caret's paragraph.
async function insertPageBreak() {
  const d = docApi();
  const st = caretTarget();
  if (!d || !st) return false;
  const cmds = superdoc.activeEditor && superdoc.activeEditor.commands;
  if (cmds && typeof cmds.insertPageBreak === 'function') return !!cmds.insertPageBreak();
  const r = await d.insert({ target: paragraphTarget(st.start.blockId), placement: 'after', content: { kind: 'break', break: { type: 'page' } } });
  return !failed(r);
}

function tablePicker(p) {
  const COLS = 8, ROWS = 6;
  const label = document.createElement('div');
  label.className = 'menu-heading';
  label.textContent = t('ins.table');
  const grid = document.createElement('div');
  grid.className = 'table-grid';
  grid.setAttribute('role', 'grid');
  const mark = (c, r) => {
    for (const cell of grid.children) cell.classList.toggle('on', +cell.dataset.c <= c && +cell.dataset.r <= r);
    label.textContent = t('ins.tableSize', { cols: c, rows: r });
  };
  for (let r = 1; r <= ROWS; r++) {
    for (let c = 1; c <= COLS; c++) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      cell.dataset.c = c; cell.dataset.r = r;
      cell.setAttribute('aria-label', t('ins.tableSize', { cols: c, rows: r }));
      cell.addEventListener('mouseenter', () => mark(c, r));
      cell.addEventListener('focus', () => mark(c, r));
      cell.addEventListener('mousedown', e => e.preventDefault());
      cell.addEventListener('click', () => { closePopover(); insertTable(r, c).finally(focusEditor); });
      grid.append(cell);
    }
  }
  p.append(label, grid);
}

async function insertTable(rows, columns) {
  return !failed(await runAsync('table-insert', { rows, columns }));
}

async function insertImageFile(file) {
  if (!file) return false;
  const src = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('unreadable image')); img.src = src; });
  // fit the page's text width (A4 with normal margins ≈ 6.3 in ≈ 600 px)
  const maxW = 600;
  const scale = Math.min(1, maxW / img.naturalWidth);
  const size = { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) };
  const r = await runAsync('image', { src, size, alt: file.name });
  if (failed(r)) await api.invoke('alert', t('dialog.imageFailed'), file.name);
  return !failed(r);
}

const imageInput = $('image-file');
let imageSelection = null;
imageInput.addEventListener('change', () => {
  const f = imageInput.files && imageInput.files[0];
  imageInput.value = '';
  if (imageSelection) { try { ui().selection.restore(imageSelection); } catch (e) { /* best effort */ } imageSelection = null; }
  insertImageFile(f).catch(e => console.error('[tekst] image insert failed: ' + describe(e))).finally(focusEditor);
});
function pickImage() {
  imageSelection = ui() ? ui().selection.capture() : null;
  imageInput.click();
}

function linkForm(p) {
  const s = selection();
  const hasRange = s && !s.empty;
  const capture = ui().selection.capture();
  const caret = caretTarget();
  const form = document.createElement('form');
  form.className = 'link-form';
  form.noValidate = true; // "example.com" is completed to https://example.com below; type=url would block it
  const field = (key, id, value) => {
    const wrap = document.createElement('div');
    wrap.className = 'dk-field';
    const l = document.createElement('label');
    l.htmlFor = id; l.textContent = t(key);
    const i = document.createElement('input');
    i.className = 'dk-input'; i.id = id; i.value = value || ''; i.spellcheck = false;
    wrap.append(l, i);
    return { wrap, input: i };
  };
  const url = field('ins.linkUrl', 'link-url', 'https://');
  url.input.type = 'url';
  form.append(url.wrap);
  let text = null;
  if (!hasRange) { text = field('ins.linkText', 'link-text', ''); form.append(text.wrap); }
  const actions = document.createElement('div');
  actions.className = 'actions';
  const ok = document.createElement('button');
  ok.type = 'submit'; ok.className = 'dk-btn dk-btn--primary'; ok.textContent = t('ins.linkInsert');
  actions.append(ok);
  form.append(actions);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let href = url.input.value.trim();
    if (!href || href === 'https://') return;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) href = (/^[^@\s]+@[^@\s]+$/.test(href) ? 'mailto:' : 'https://') + href;
    closePopover();
    if (capture) ui().selection.restore(capture);
    else if (caret) ed.selectTarget(caret);
    await insertLink(href, text ? (text.input.value.trim() || href) : null);
    focusEditor();
  });
  form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closePopover(); focusEditor(); } });
  p.append(form);
}

async function insertLink(href, text) {
  const payload = text ? { href, text } : { href };
  return !failed(await runAsync('link', payload));
}

// Insert ▸ Page Number: where (header / footer), alignment, "1" or "Page 1 of 3", and not on the first page, as in Word;
// it opens with the document's current page numbers, and offers Remove when there are any. The fields go into the header
// or footer part as a paragraph of their own (./page-numbers.js), one undo step.
const pageNumberTexts = () => ({
  template: t('ins.pageNumber.template'),
  templates: i18n.LANGUAGES.map(l => i18n.translate(l.code, 'ins.pageNumber.template')),
});

function setPageNumbers(settings) {
  let changed = false;
  try {
    changed = applyPageNumbers(superdoc, settings, { ...pageNumberTexts(), onChange: () => { setDirty(true); scheduleCounts(); } });
  } catch (e) {
    console.error('[tekst] page numbers failed: ' + describe(e));
    api.invoke('alert', t('dialog.pageNumberFailed'), String(e && e.message || e));
  }
  return changed;
}

function pageNumberForm(p) {
  const cur = readPageNumbers(superdoc, pageNumberTexts().templates);
  const state = { kind: cur.kind, align: cur.align, format: cur.format, hideFirst: cur.hideFirst };
  const form = document.createElement('form');
  form.className = 'pagenum-form';
  const choice = (key, name, options) => {
    const wrap = document.createElement('div');
    wrap.className = 'dk-field';
    const l = document.createElement('span');
    l.className = 'label'; l.id = 'pagenum-' + name; l.textContent = t(key);
    const row = document.createElement('div');
    row.className = 'choices'; row.setAttribute('role', 'radiogroup'); row.setAttribute('aria-labelledby', l.id);
    for (const [value, text, iconName] of options) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'dk-option'; b.dataset.value = value; b.id = `pagenum-${name}-${value}`;
      b.setAttribute('role', 'radio');
      if (iconName) b.dataset.dkIcon = iconName;
      const s = document.createElement('span'); s.textContent = text; b.append(s);
      const mark = () => { for (const o of row.children) o.setAttribute('aria-checked', String(o.dataset.value === state[name])); };
      b.addEventListener('mousedown', e => e.preventDefault());
      b.addEventListener('click', () => { state[name] = value; mark(); });
      row.append(b);
      mark();
    }
    wrap.append(l, row);
    return wrap;
  };
  form.append(
    menuHeading(t('ins.pageNumber')),
    choice('ins.pageNumber.position', 'kind', [['header', t('ins.pageNumber.header')], ['footer', t('ins.pageNumber.footer')]]),
    choice('ins.pageNumber.alignment', 'align', [['left', t('ins.pageNumber.left'), 'align-left'], ['center', t('ins.pageNumber.center'), 'align-center'], ['right', t('ins.pageNumber.right'), 'align-right']]),
    choice('ins.pageNumber.format', 'format', [['page', '1'], ['pageOfTotal', t('ins.pageNumber.template', { n: 1, total: 3 })]]),
  );
  const first = document.createElement('label');
  first.className = 'check';
  const box = document.createElement('input');
  box.type = 'checkbox'; box.id = 'pagenum-hide-first'; box.checked = state.hideFirst;
  box.addEventListener('change', () => { state.hideFirst = box.checked; });
  const boxText = document.createElement('span'); boxText.textContent = t('ins.pageNumber.hideFirst');
  first.append(box, boxText);
  form.append(first);
  const actions = document.createElement('div');
  actions.className = 'actions';
  if (cur.exists) {
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'dk-btn'; remove.id = 'pagenum-remove'; remove.textContent = t('ins.pageNumber.remove');
    remove.addEventListener('mousedown', e => e.preventDefault());
    remove.addEventListener('click', () => { closePopover(); track('insert.page-number-remove'); setPageNumbers(null); focusEditor(); });
    actions.append(remove);
  }
  const ok = document.createElement('button');
  ok.type = 'submit'; ok.className = 'dk-btn dk-btn--primary'; ok.id = 'pagenum-ok';
  ok.textContent = t(cur.exists ? 'ins.pageNumber.update' : 'ins.pageNumber.insert');
  actions.append(ok);
  form.append(actions);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    closePopover();
    track('insert.page-number');
    setPageNumbers({ ...state });
    focusEditor();
  });
  form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closePopover(); focusEditor(); } });
  p.append(form);
}

// A horizontal line as Word draws one for "---": an empty paragraph with a bottom border.
async function insertHorizontalLine() {
  const d = docApi();
  const ids = selectedBlockIds();
  if (!d || !ids.length) return false;
  const after = ids[ids.length - 1];
  const created = await d.create.paragraph({ at: { kind: 'after', target: ed.blockAddress(after) }, text: '' });
  if (failed(created)) return false;
  const r = await d.format.paragraph.setBorder({ target: created.paragraph, side: 'bottom', style: 'single', size: 6, space: 1, color: 'auto' });
  return !failed(r);
}


// A Word date picture (d, dd, M, MM, yy, yyyy; anything else is literal) applied to a date.
function formatDate(date, picture) {
  const pad = n => String(n).padStart(2, '0');
  const parts = { yyyy: String(date.getFullYear()), yy: String(date.getFullYear()).slice(-2), MM: pad(date.getMonth() + 1), M: String(date.getMonth() + 1), dd: pad(date.getDate()), d: String(date.getDate()) };
  return picture.replace(/yyyy|yy|MM|M|dd|d/g, m => parts[m]);
}

// Today's date as text in the language's date picture. (A DATE field shows a wrong result in
// SuperDoc 1.x: it does not evaluate fields and refuses a cached result, so the date is plain text.)
async function insertDate() {
  return insertText(formatDate(new Date(), t('ins.dateFormat')));
}

const SYMBOLS = ['©', '®', '™', '€', '§', '¶', '°', '±', '×', '÷', '…', '–', '—', '„', '“', '”', '‘', '’', '«', '»', '•', '½', '¼', '¾', '→', '←', '≤', '≥', '≠', '∞'];

async function insertText(text) {
  const d = docApi();
  const s = selection();
  if (!d || !s || !s.selectionTarget) return false;
  return !failed(await d.insert({ target: s.selectionTarget, value: text }));
}

function symbolPicker(p) {
  const grid = document.createElement('div');
  grid.className = 'symbol-grid';
  for (const ch of SYMBOLS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'cell sym'; b.textContent = ch;
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', () => { closePopover(); insertText(ch).finally(focusEditor); });
    grid.append(b);
  }
  p.append(menuHeading(t('ins.symbol')), grid);
}

// Insert ▸ Text Box (./textbox.js). The ribbon button's chooser: Border (for the text box the selection is on, at once;
// otherwise for the next new box) and Insert Text Box. The Insert menu item inserts straight away.
let textBoxBorder = true;
function addTextBox() {
  const editor = superdoc && superdoc.activeEditor;
  if (!ready || !editor || !insertTextBox(editor, { border: textBoxBorder })) return false;
  focusEditor();
  return true;
}
function textBoxForm(p) {
  const editor = superdoc && superdoc.activeEditor;
  const cur = currentTextBox(editor);
  const form = document.createElement('form');
  form.className = 'textbox-form';
  const line = document.createElement('label');
  line.className = 'check';
  const box = document.createElement('input');
  box.type = 'checkbox'; box.id = 'textbox-border'; box.checked = cur ? textBoxHasBorder(cur) : textBoxBorder;
  box.addEventListener('change', () => {
    textBoxBorder = box.checked;
    if (currentTextBox(superdoc.activeEditor)) { setTextBoxBorder(superdoc.activeEditor, box.checked); setDirty(true); }
  });
  const text = document.createElement('span'); text.textContent = t('ins.textBox.border');
  line.append(box, text);
  const actions = document.createElement('div');
  actions.className = 'actions';
  const ok = document.createElement('button');
  ok.type = 'submit'; ok.className = 'dk-btn dk-btn--primary'; ok.id = 'textbox-insert'; ok.textContent = t('ins.textBox.insert');
  actions.append(ok);
  form.append(line, actions);
  form.addEventListener('submit', (e) => { e.preventDefault(); closePopover(); track('insert.text-box'); addTextBox(); });
  form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closePopover(); focusEditor(); } });
  p.append(menuHeading(t('ins.textBox')), form);
}

function buildInsert() {
  $('group-insert').append(
    cluster(
      makeButton({ id: 'btn-pagebreak', iconName: 'page-break', label: 'ins.pageBreak', kbd: '⌘↩', option: true, onClick: insertPageBreak }),
      makeButton({ id: 'btn-pagenumber', iconName: 'page-number', label: 'ins.pageNumber', tip: 'ins.pageNumberTip', option: true, menu: pageNumberForm }),
    ),
    cluster(
      makeButton({ id: 'btn-table', iconName: 'table', label: 'ins.table', option: true, menu: tablePicker }),
      makeButton({ id: 'btn-image', iconName: 'image', label: 'ins.image', tip: 'ins.imageTip', option: true, onClick: pickImage }),
      makeButton({ id: 'btn-link', iconName: 'link', label: 'ins.link', kbd: '⌘K', option: true, menu: linkForm }),
      makeButton({ id: 'btn-hr', iconName: 'horizontal-line', label: 'ins.hr', option: true, onClick: insertHorizontalLine }),
    ),
    cluster(
      makeButton({ id: 'btn-textbox', iconName: 'borders-outside', label: 'ins.textBox', tip: 'ins.textBoxTip', option: true, menu: textBoxForm }),
    ),
    cluster(
      makeButton({ id: 'btn-date', iconName: 'date', label: 'ins.date', tip: 'ins.dateTip', option: true, onClick: insertDate }),
      makeButton({ id: 'btn-symbol', iconName: 'more', label: 'ins.symbol', option: true, menu: symbolPicker }),
    ),
  );
}

// ------------------------------------------------------------------ Page (section properties)

const PAPER = {
  a4: { width: 11906 / 1440, height: 16838 / 1440 }, // inches, as Word writes them (twips)
  letter: { width: 8.5, height: 11 },
};
const MARGINS = {
  normal: { top: 1, bottom: 1, left: 1, right: 1 },
  narrow: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
  wide: { top: 1, bottom: 1, left: 2, right: 2 },
};
let pageState = { paper: null, orientation: 'portrait', margins: null };

async function sections() {
  const d = docApi();
  if (!d) return [];
  return (await d.sections.list()).items || [];
}

const near = (a, b) => Math.abs(a - b) < 0.02;

async function readPageState() {
  const list = await sections();
  const s = list[0];
  if (!s) return pageState;
  const w = s.pageSetup.width, h = s.pageSetup.height;
  const short = Math.min(w, h), long = Math.max(w, h);
  const paper = Object.keys(PAPER).find(k => near(PAPER[k].width, short) && near(PAPER[k].height, long)) || null;
  const m = s.margins || {};
  const margins = Object.keys(MARGINS).find(k => ['top', 'bottom', 'left', 'right'].every(side => near(MARGINS[k][side], m[side]))) || null;
  pageState = { paper, orientation: s.pageSetup.orientation === 'landscape' || w > h ? 'landscape' : 'portrait', margins };
  return pageState;
}

// Applies to every section, like Word's "Whole document".
async function setPage({ paper, orientation }) {
  const d = docApi();
  for (const s of await sections()) {
    const cur = s.pageSetup;
    const o = orientation || (cur.orientation === 'landscape' || cur.width > cur.height ? 'landscape' : 'portrait');
    const base = paper ? PAPER[paper] : { width: Math.min(cur.width, cur.height), height: Math.max(cur.width, cur.height) };
    const dims = o === 'landscape' ? { width: base.height, height: base.width } : { width: base.width, height: base.height };
    await d.sections.setPageSetup({ target: s.address, orientation: o, ...dims });
  }
  await refreshPageButtons();
}

async function setMargins(preset) {
  const d = docApi();
  for (const s of await sections()) await d.sections.setPageMargins({ target: s.address, ...MARGINS[preset] });
  await refreshPageButtons();
}

async function refreshPageButtons() {
  try { await readPageState(); } catch (e) { return; }
  const p = $('btn-portrait'), l = $('btn-landscape');
  if (p) p.setAttribute('aria-pressed', String(pageState.orientation === 'portrait'));
  if (l) l.setAttribute('aria-pressed', String(pageState.orientation === 'landscape'));
}

function buildPage() {
  $('group-page').append(
    cluster(makeButton({ id: 'btn-paper', iconName: 'page-size', label: 'page.size', option: true, menu: async (p) => {
      for (const k of Object.keys(PAPER)) p.append(menuItem(t('page.paper.' + k), () => setPage({ paper: k }), { checked: pageState.paper === k, description: t('page.paper.' + k + '.size') }));
    } })),
    cluster(
      makeButton({ id: 'btn-portrait', iconName: 'orientation-portrait', label: 'page.portrait', tip: 'page.orientationPortrait', option: true, pressed: true, onClick: () => setPage({ orientation: 'portrait' }) }),
      makeButton({ id: 'btn-landscape', iconName: 'orientation-landscape', label: 'page.landscape', tip: 'page.orientationLandscape', option: true, pressed: false, onClick: () => setPage({ orientation: 'landscape' }) }),
    ),
    cluster(makeButton({ id: 'btn-margins', iconName: 'margins', label: 'page.margins', option: true, menu: (p) => {
      for (const k of Object.keys(MARGINS)) p.append(menuItem(t('page.margins.' + k), () => setMargins(k), { checked: pageState.margins === k, description: t('page.margins.' + k + '.desc') }));
    } })),
  );
}

// ------------------------------------------------------------------ Review

// Review ▸ New Comment: Tekst's own small composer (SuperDoc 1.x has no public call that opens its
// composer); the comment is created on the selection captured when the composer opened, through the
// public ui.comments.createFromCapture, and then shows in SuperDoc's comments panel.
function commentForm(p) {
  const s = selection();
  const capture = ui() && s && !s.empty ? ui().selection.capture() : null;
  if (!capture) {
    // closes the popover first; the alert is the native one
    setTimeout(() => { closePopover(); api.invoke('alert', t('review.commentNeedsSelection'), '').finally(focusEditor); }, 0);
    return;
  }
  const form = document.createElement('form');
  form.className = 'comment-form';
  const text = document.createElement('textarea');
  text.className = 'dk-input'; text.id = 'comment-text'; text.rows = 3;
  text.placeholder = t('review.commentPlaceholder');
  text.setAttribute('aria-label', t('review.addComment'));
  const actions = document.createElement('div');
  actions.className = 'actions';
  const ok = document.createElement('button');
  ok.type = 'submit'; ok.id = 'comment-submit'; ok.className = 'dk-btn dk-btn--primary'; ok.textContent = t('review.commentPost');
  actions.append(ok);
  form.append(text, actions);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = text.value.trim();
    if (!body) return;
    closePopover();
    if (!view.commentsPanel) await setCommentsPanel(true);
    let r = null;
    try { r = ui().comments.createFromCapture(capture, { text: body }); } catch (err) { console.warn('[tekst] comment failed', err); }
    if (failed(r)) await api.invoke('alert', t('review.commentNeedsSelection'), '');
    focusEditor();
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePopover(); focusEditor(); }
  });
  p.append(form);
  setTimeout(() => text.focus(), 0);
}

// SuperDoc 1.x reads modules.comments.displayMode only at construction and has no public switch, so
// the panel is always built ('sidebar') and Tekst shows or hides it (body.comments-hidden in style.css);
// the comment highlights in the text stay either way.
function applyCommentsLayout() {
  document.body.classList.toggle('comments-hidden', !view.commentsPanel);
}

async function setCommentsPanel(on) {
  view.commentsPanel = !!on;
  applyCommentsLayout();
  const b = $('btn-comments-panel');
  if (b) b.setAttribute('aria-pressed', String(view.commentsPanel));
  // let the layout settle before the comment bubbles are measured again
  await wait(50);
}

function setMode(mode) {
  view.mode = mode;
  try { superdoc.setDocumentMode(mode); } catch (e) { console.warn('[tekst] document mode', e); }
  refreshReviewButtons();
}

function refreshReviewButtons() {
  const set = (id, v) => { const b = $(id); if (b) b.setAttribute('aria-pressed', String(v)); };
  set('btn-mode-editing', view.mode === 'editing');
  set('btn-mode-suggesting', view.mode === 'suggesting');
  set('btn-spelling', view.spelling);
  set('btn-comments-panel', view.commentsPanel);
}

async function decide(kind, scope) {
  if (scope === 'all') return runAsync(kind === 'accept' ? 'acceptAllChanges' : 'rejectAllChanges');
  return runAsync(kind === 'accept' ? 'track-changes-accept-selection' : 'track-changes-reject-selection');
}

function buildReview() {
  $('group-review').append(
    cluster(
      makeButton({ id: 'btn-spelling', iconName: 'spelling', label: 'review.spelling', tip: 'review.spellingTip', option: true, pressed: view.spelling, onClick: () => api.invoke('settings:set', { spelling: !view.spelling }) }),
      makeButton({ id: 'btn-wordcount', iconName: 'word-count', label: 'review.wordCount', option: true, onClick: openWordCount }),
    ),
    cluster(
      makeButton({ id: 'btn-comment', iconName: 'comment', label: 'review.addComment', option: true, menu: commentForm }),
      makeButton({ id: 'btn-comments-panel', iconName: 'comments-panel', label: 'review.comments', tip: 'review.commentsTip', option: true, pressed: view.commentsPanel, onClick: () => setCommentsPanel(!view.commentsPanel) }),
    ),
    cluster(
      makeButton({ id: 'btn-mode-editing', iconName: 'edit', label: 'review.editing', tip: 'review.editingTip', option: true, pressed: view.mode === 'editing', onClick: () => setMode('editing') }),
      makeButton({ id: 'btn-mode-suggesting', iconName: 'track-changes', label: 'review.suggesting', tip: 'review.suggestingTip', option: true, pressed: view.mode === 'suggesting', onClick: () => setMode('suggesting') }),
      makeButton({ id: 'btn-prev-change', iconName: 'chevron-left', label: 'review.prevChange', onClick: () => ui().trackChanges.navigatePrevious() }),
      makeButton({ id: 'btn-next-change', iconName: 'chevron-right', label: 'review.nextChange', onClick: () => ui().trackChanges.navigateNext() }),
      makeButton({ id: 'btn-accept', iconName: 'accept', label: 'review.accept', tip: 'review.acceptTip', onClick: () => decide('accept') }),
      makeButton({ id: 'btn-reject', iconName: 'reject', label: 'review.reject', tip: 'review.rejectTip', onClick: () => decide('reject') }),
      makeButton({ id: 'btn-accept-all', iconName: 'accept-all', label: 'review.acceptAll', onClick: () => decide('accept', 'all') }),
      makeButton({ id: 'btn-reject-all', iconName: 'reject-all', label: 'review.rejectAll', onClick: () => decide('reject', 'all') }),
    ),
  );
}

// Help: the shared report form (type preselected: feedback-core.js TYPES), then the updater and About, which the
// native menu also opens. Labelled buttons (.dk-labelbtn: icon + visible text), so they need no tooltip. Usage ids as
// in Tabele's Help tab: app.report, app.request-feature, app.check-updates, app.about.
function labelButton({ id, iconName, label, usage, onClick }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = id;
  b.className = 'dk-labelbtn';
  if (iconName) b.dataset.dkIcon = iconName;
  const span = document.createElement('span');
  span.dataset.i18n = label;
  b.append(span);
  b.addEventListener('mousedown', e => e.preventDefault()); // keep the document's selection
  b.addEventListener('click', () => {
    closePopover();
    track(usage);
    Promise.resolve(onClick()).catch(err => console.error('[tekst] action failed: ' + describe(err)));
  });
  return b;
}

function buildHelp() {
  $('group-help').append(
    cluster(
      labelButton({ id: 'btn-report-problem', iconName: 'report', label: 'help.reportProblem', usage: 'app.report', onClick: () => api.invoke('support:open-feedback', 'problem') }),
      labelButton({ id: 'btn-request-feature', iconName: 'idea', label: 'help.requestFeature', usage: 'app.request-feature', onClick: () => api.invoke('support:open-feedback', 'request') }),
    ),
    cluster(
      // not in a Microsoft Store copy (the Store updates it; preload updatesInApp)
      ...(api.updatesInApp === false ? [] : [labelButton({ id: 'btn-check-updates', iconName: 'update', label: 'help.checkUpdates', usage: 'app.check-updates', onClick: () => api.invoke('update:check-now') })]),
      labelButton({ id: 'btn-about', iconName: 'info', label: 'menu.app.about', usage: 'app.about', onClick: () => api.invoke('app:about') }),
    ),
  );
}

// ------------------------------------------------------------------ group tabs

const tabs = [...document.querySelectorAll('#groups [role=tab]')];

function selectGroup(name, { focusTab = false } = {}) {
  view.group = name;
  closePopover();
  for (const tab of tabs) {
    const on = tab.dataset.group === name;
    const strip = $('group-' + tab.dataset.group);
    if (!on) layouts.get(strip).closeMore();
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    strip.hidden = !on;
    if (on && focusTab) tab.focus();
  }
  layouts.get($('group-' + name)).refresh();
  revealTab();
  if (name === 'page') refreshPageButtons();
  if (name === 'review') refreshReviewButtons();
}

// The tabs scroll sideways when the tab row is narrow: keep the selected one in view (without scrolling the page).
function revealTab() {
  const row = $('groups');
  const on = row.querySelector('[aria-selected="true"]');
  if (!on || row.scrollWidth <= row.clientWidth) return;
  const l = on.offsetLeft - row.offsetLeft, r = l + on.offsetWidth;
  if (l < row.scrollLeft) row.scrollLeft = l;
  else if (r > row.scrollLeft + row.clientWidth) row.scrollLeft = r - row.clientWidth;
}
window.addEventListener('resize', revealTab);

for (const tab of tabs) {
  tab.addEventListener('mousedown', e => e.preventDefault());
  tab.addEventListener('click', () => { selectGroup(tab.dataset.group); focusEditor(); });
  tab.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(tab);
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    selectGroup(tabs[j].dataset.group, { focusTab: true });
  });
}

// ------------------------------------------------------------------ primary menu: the strips and the file menu

// Each tab's strip lays its groups out in one to three balanced rows (groups never split; beyond three rows the
// lowest-priority groups go into a "More" button) and its height follows the tab; the document area below is the
// remaining flex space, so it follows too. Shared: generated/toolbar.js. refresh() after a switch or a relabel.
const layouts = new Map([...document.querySelectorAll('#bar > .dk-toolbar__options')].map(strip =>
  [strip, window.DokumentiToolbar.attach(strip, { maxRows: 3, moreLabel: () => t('toolbar.more') })]));
const refreshLayouts = () => { for (const [strip, l] of layouts) if (!strip.hidden) l.refresh(); };

// The file menu: the File button's dropdown (shared generated/filemenu.js), with every action of the old file panel
// (and the native File menu's print / export) plus Settings; shortcuts in macOS glyphs (Windows: Ctrl+…).
const FILE_MENU = [
  { id: 'new', icon: 'new', labelKey: 'menu.file.new', shortcut: '⌘N' },
  { id: 'open', icon: 'open', labelKey: 'menu.file.open', shortcut: '⌘O' },
  { id: 'save', icon: 'save', labelKey: 'menu.file.save', shortcut: '⌘S' },
  { id: 'saveAs', icon: 'save-as', labelKey: 'menu.file.saveAs', shortcut: '⇧⌘S' },
  { id: 'print', icon: 'print', labelKey: 'menu.file.print', shortcut: '⌘P', separatorBefore: true },
  { id: 'exportPdf', icon: 'export-pdf', labelKey: 'menu.file.exportPdf', shortcut: '⇧⌘E' },
  { id: 'settings', icon: 'settings', labelKey: 'menu.app.settings', shortcut: '⌘,', separatorBefore: true },
];
// New / Open go to the main process (a new window, the Open panel); the rest are this document's commands.
function fileAction(cmd) {
  closePopover();
  if (cmd === 'new' || cmd === 'open') return api.invoke('file', cmd);
  return Promise.resolve(command(cmd)).catch(err => console.error('[tekst] ' + cmd + ' failed: ' + describe(err)))
    .finally(() => { if (cmd !== 'settings') focusEditor(); });
}
const fileMenu = window.DokumentiFileMenu.attach($('filebtn'), {
  items: FILE_MENU, t: k => t(k), shortcutLabel: s => shortcuts.label(s, PLATFORM), onSelect: id => fileAction(id),
});
$('filebtn').addEventListener('mousedown', () => closePopover());

// pressed state of our formatting buttons follows the selection
let pressedTimer = null;
function refreshPressed() {
  clearTimeout(pressedTimer);
  pressedTimer = setTimeout(async () => {
    const d = docApi();
    const s = selection();
    let va = null;
    if (d && s && s.selectionTarget) {
      try { va = ed.readFormat(s.selectionTarget).vertAlign; } catch (e) { va = null; }
    }
    $('btn-subscript').setAttribute('aria-pressed', String(va === 'subscript'));
    $('btn-superscript').setAttribute('aria-pressed', String(va === 'superscript'));
  }, 120);
}

// ------------------------------------------------------------------ find and replace (the adapter's search: superdoc.search + Document API replace)

const finder = () => ed;
const findbar = $('findbar');
const findInput = $('find-input');
const replaceInput = $('replace-input');
let findCase = false;

function placeFindbar() {
  findbar.style.top = Math.round($('bar').getBoundingClientRect().bottom) + 'px';
}
window.addEventListener('resize', () => { if (!findbar.hidden) placeFindbar(); closePopover(); });
// the strip changes height on a tab switch or a relabel without a window resize: the find bar follows it
new ResizeObserver(() => { if (!findbar.hidden) placeFindbar(); }).observe($('bar'));

function openFind(withReplace) {
  placeFindbar();
  findbar.hidden = false;
  if (withReplace !== undefined) {
    $('replace-row').hidden = !withReplace;
    $('find-toggle-replace').setAttribute('aria-pressed', String(!!withReplace));
  }
  const s = selection();
  if (s && !s.empty && s.quotedText && !/\n/.test(s.quotedText) && s.quotedText.length < 100) findInput.value = s.quotedText;
  findInput.focus();
  findInput.select();
  if (findInput.value) runFind();
}

function closeFind() {
  if (findbar.hidden) return;
  findbar.hidden = true;
  try { finder().search.close(); } catch (e) { /* not open */ }
  focusEditor();
}

function runFind() {
  const u = finder();
  if (!u) return;
  const q = findInput.value;
  if (!q) { try { u.search.clear(); } catch (e) { /* ignore */ } updateFindCount(); return; }
  try {
    const snap = u.search.getSnapshot();
    if (!snap.open) u.search.open();
    u.search.find(q, { caseSensitive: findCase });
  } catch (e) { console.warn('[tekst] search failed', e); }
  updateFindCount();
}

function updateFindCount() {
  const el = $('find-count');
  if (!el) return;
  const u = finder();
  const s = u && findInput.value ? u.search.getSnapshot() : null;
  if (!s || !s.query) { el.textContent = ''; return; }
  el.textContent = s.total ? t('find.count', { i: s.activeIndex + 1, n: s.total }) : t('find.none');
  const can = !!s.total;
  $('replace-one').disabled = !(can && s.canReplace);
  $('replace-all').disabled = !(can && s.canReplaceAll);
}

function findStep(dir) {
  const u = finder();
  if (!u || !findInput.value) { openFind(); return; }
  const s = u.search.getSnapshot();
  if (!s.open || s.query !== findInput.value) runFind();
  else if (dir > 0) u.search.next(); else u.search.previous();
  updateFindCount();
}

let findTimer = null;
findInput.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(runFind, 150); });
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
replaceInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
const noFocusSteal = el => el.addEventListener('mousedown', e => e.preventDefault());
for (const id of ['find-prev', 'find-next', 'find-case', 'find-toggle-replace', 'find-close']) noFocusSteal($(id));
$('find-prev').addEventListener('click', () => findStep(-1));
$('find-next').addEventListener('click', () => findStep(1));
$('find-case').addEventListener('click', () => {
  findCase = !findCase;
  $('find-case').setAttribute('aria-pressed', String(findCase));
  runFind();
});
$('find-toggle-replace').addEventListener('click', () => {
  const show = $('replace-row').hidden;
  $('replace-row').hidden = !show;
  $('find-toggle-replace').setAttribute('aria-pressed', String(show));
  (show ? replaceInput : findInput).focus();
});
$('find-close').addEventListener('click', closeFind);

async function replaceOne() {
  const u = finder();
  if (!u || !findInput.value) return;
  const s = u.search.getSnapshot();
  if (!s.open || s.query !== findInput.value) { runFind(); await wait(100); }
  await u.search.replace(replaceInput.value);
  updateFindCount();
}
async function replaceAll() {
  const u = finder();
  if (!u || !findInput.value) return;
  const s = u.search.getSnapshot();
  if (!s.open || s.query !== findInput.value) { runFind(); await wait(150); }
  await u.search.replaceAll(replaceInput.value);
  updateFindCount();
}
$('replace-one').addEventListener('click', () => { replaceOne().catch(e => console.error('[tekst] replace failed: ' + describe(e))); });
$('replace-all').addEventListener('click', () => { replaceAll().catch(e => console.error('[tekst] replace all failed: ' + describe(e))); });

// ------------------------------------------------------------------ status bar

const ZOOM_MIN = 50, ZOOM_MAX = 200;
const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
let counts = { words: 0, chars: 0, charsNoSpaces: 0, selWords: 0, selChars: 0, selCharsNoSpaces: 0, hasSelection: false, page: 1, pages: 1 };

function plural(n, oneKey, manyKey) {
  const lang = i18n.getLanguage();
  const one = lang === 'bs' ? (n % 10 === 1 && n % 100 !== 11) : n === 1;
  return t(one ? oneKey : manyKey, { n: n.toLocaleString(lang === 'bs' ? 'bs-BA' : 'en-US') });
}
const fmt = n => n.toLocaleString(i18n.getLanguage() === 'bs' ? 'bs-BA' : 'en-US');

function updateStatus() {
  const pageEl = $('status-page');
  if (!pageEl) return;
  pageEl.textContent = t('status.page', { page: counts.page, pages: counts.pages });
  const w = $('status-words');
  w.textContent = counts.hasSelection
    ? t('status.selWords', { sel: fmt(counts.selWords), n: fmt(counts.words) })
    : plural(counts.words, 'status.word', 'status.words');
  $('tip-status-chars').textContent = counts.hasSelection
    ? t('status.selChars', { n: fmt(counts.selChars), m: fmt(counts.selCharsNoSpaces) })
    : t('status.chars', { n: fmt(counts.chars), m: fmt(counts.charsNoSpaces) });
  w.setAttribute('aria-label', w.textContent + ', ' + $('tip-status-chars').textContent);
  $('zoom-value').textContent = Math.round(view.zoom) + '%';
  $('zoom-range').value = String(Math.round(view.zoom));
}

// Plain text, one line per paragraph (body, tables included), from the Document API.
async function documentText() {
  const d = docApi();
  if (!d) return '';
  try {
    const r = await d.extract();
    return (r.blocks || []).map(b => b.text || '').join('\n');
  } catch (e) {
    console.warn('[tekst] text extraction failed', e);
    return '';
  }
}

let countTimer = null;
let countSeq = 0;
function scheduleCounts(delay = 400) {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => { recount().catch(e => console.warn('[tekst] count failed', e)); }, delay);
}
async function recount() {
  if (!ready) return counts;
  const seq = ++countSeq;
  const text = await documentText();
  if (seq !== countSeq) return counts;
  counts.words = stats.countWords(text);
  const c = stats.countChars(text);
  counts.chars = c.all; counts.charsNoSpaces = c.noSpaces;
  updateSelectionCounts(false);
  updatePages();
  updateStatus();
  return counts;
}
function updateSelectionCounts(render = true) {
  const s = selection();
  const sel = s && !s.empty ? (s.quotedText || '') : '';
  counts.hasSelection = !!sel;
  counts.selWords = stats.countWords(sel);
  const c = stats.countChars(sel);
  counts.selChars = c.all; counts.selCharsNoSpaces = c.noSpaces;
  if (render) updateStatus();
}

function pageMetrics() {
  try { return superdoc.activeEditor.pageMetrics.getSnapshot(); } catch (e) { return null; }
}

function updatePages() {
  const m = pageMetrics();
  const domPages = [...document.querySelectorAll('#editor .superdoc-page[data-page-number]')];
  counts.pages = (m && m.pages && m.pages.length) || domPages.length || 1;
  // the caret's page; without a caret, the page in the middle of the window
  let y = null;
  try { const r = ui().selection.getAnchorRect(); if (r && Number.isFinite(r.top)) y = r.top + (r.height || 0) / 2; } catch (e) { y = null; }
  const ed = $('editor').getBoundingClientRect();
  if (y === null || y < ed.top || y > ed.bottom) y = ed.top + ed.height / 2;
  let page = null;
  for (const p of domPages) {
    const b = p.getBoundingClientRect();
    if (y >= b.top - 12 && y <= b.bottom + 12) { page = Number(p.dataset.pageNumber); break; }
  }
  if (page) counts.page = Math.min(page, counts.pages);
  counts.page = Math.max(1, Math.min(counts.page, counts.pages));
}

$('editor').addEventListener('scroll', () => { if (ready) { updatePages(); updateStatus(); } }, { passive: true });

function setZoom(value) {
  const v = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(value)));
  view.zoom = v;
  try { ui().zoom.set(v); } catch (e) { console.warn('[tekst] zoom failed', e); }
  updateStatus();
}
function zoomStep(dir) {
  const cur = view.zoom;
  const next = dir > 0 ? ZOOM_STEPS.find(z => z > cur + 0.5) : [...ZOOM_STEPS].reverse().find(z => z < cur - 0.5);
  setZoom(next || cur);
}
for (const id of ['zoom-in', 'zoom-out', 'zoom-value', 'status-words']) noFocusSteal($(id));
$('zoom-in').addEventListener('click', () => { zoomStep(1); focusEditor(); });
$('zoom-out').addEventListener('click', () => { zoomStep(-1); focusEditor(); });
$('zoom-value').addEventListener('click', () => { setZoom(100); focusEditor(); });
$('zoom-range').addEventListener('input', e => setZoom(Number(e.target.value)));
$('zoom-range').addEventListener('change', focusEditor);
// character count: shown on hover (dk-tooltip) and on click (kept open until the next click)
$('status-words').addEventListener('click', () => {
  const tip = $('tip-status-chars');
  if (tip.hasAttribute('data-open')) tip.removeAttribute('data-open'); else tip.setAttribute('data-open', '');
});

// ------------------------------------------------------------------ word count dialog

const wordcountEl = $('wordcount');
async function openWordCount() {
  await recount();
  const dl = $('wordcount-list');
  dl.replaceChildren();
  const row = (k, v) => { const dt = document.createElement('dt'); dt.textContent = t(k); const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); };
  row('wc.pages', fmt(counts.pages));
  row('wc.words', counts.hasSelection ? `${fmt(counts.selWords)} / ${fmt(counts.words)}` : fmt(counts.words));
  row('wc.chars', counts.hasSelection ? `${fmt(counts.selChars)} / ${fmt(counts.chars)}` : fmt(counts.chars));
  row('wc.charsNoSpaces', counts.hasSelection ? `${fmt(counts.selCharsNoSpaces)} / ${fmt(counts.charsNoSpaces)}` : fmt(counts.charsNoSpaces));
  if (counts.hasSelection) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = t('wc.selectionHint'); dl.append(p); }
  wordcountEl.hidden = false;
  wordcountEl.querySelector('button.done').focus();
}
function closeWordCount() { wordcountEl.hidden = true; focusEditor(); }
wordcountEl.querySelector('button.done').addEventListener('click', closeWordCount);
wordcountEl.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); closeWordCount(); } });
wordcountEl.addEventListener('mousedown', e => { if (e.target === wordcountEl) closeWordCount(); });

// ------------------------------------------------------------------ spelling: right-click menu support

let lastContext = null; // { x, y, word }

// The word painted under a viewport point (SuperDoc paints text as plain spans in its page layout).
function wordAtPoint(x, y) {
  const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  if (!r || !r.startContainer || r.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const node = r.startContainer;
  if (!node.parentElement || !node.parentElement.closest('#editor .superdoc-page')) return null;
  const text = node.textContent;
  const isW = ch => /[\p{L}\p{M}'’]/u.test(ch);
  let s = r.startOffset, e = r.startOffset;
  while (s > 0 && isW(text[s - 1])) s--;
  while (e < text.length && isW(text[e])) e++;
  const word = text.slice(s, e).replace(/^['’]+|['’]+$/g, '');
  return word || null;
}

$('editor').addEventListener('contextmenu', (e) => {
  lastContext = { x: e.clientX, y: e.clientY, word: wordAtPoint(e.clientX, e.clientY) };
}, true);

function contextInfo() {
  const c = lastContext;
  lastContext = null;
  const s = selection();
  const base = { editable: ready && view.mode !== 'viewing', hasSelection: !!(s && !s.empty), word: null, misspelled: false, suggestions: [], x: c && c.x, y: c && c.y };
  if (!c || !c.word || !view.spelling) return base;
  const bad = api.spell.misspelled([c.word])[0];
  return { ...base, word: c.word, misspelled: !!bad, suggestions: bad ? api.spell.suggestions(c.word).slice(0, 6) : [] };
}

// Replaces the misspelt word under (x, y) through the Document API: of the word's occurrences
// (query.match), the one whose painted rectangle (ui.viewport.getRect) holds the point. SuperDoc 1.x's
// viewport.positionAt reports other block ids than query.match, so geometry decides.
async function replaceWordAt(x, y, word, replacement) {
  const u = ui(); const d = docApi();
  if (!u || !d) return false;
  const matches = (await d.query.match({ select: { type: 'text', pattern: word, caseSensitive: true } })).items || [];
  const inside = (r) => r && x >= r.left - 2 && x <= r.left + r.width + 2 && y >= r.top - 2 && y <= r.top + r.height + 2;
  const hit = matches.find((m) => {
    const st = m.target && m.target.start, en = m.target && m.target.end;
    if (!st || !en || st.blockId !== en.blockId) return false;
    try {
      const g = u.viewport.getRect({ target: { kind: 'text', segments: [{ blockId: st.blockId, range: { start: st.offset, end: en.offset } }] } });
      return g && g.success && (g.rects || [g.rect]).some(inside);
    } catch (e) { return false; }
  });
  if (!hit) return false;
  const r = await d.replace({ target: hit.target, text: replacement });
  focusEditor();
  return !failed(r);
}

// ------------------------------------------------------------------ editor

function editorOptions(bytes, isNewFile = false) {
  const opts = {
    selector: '#editor',
    documentMode: view.mode,
    user: { name: info.userName || 'Slova', email: '' },
    telemetry: { enabled: false },
    title: info.name,
    // SuperDoc writes this font inline on the toolbar container (it outranks CSS variables)
    uiDisplayFallbackFont: getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || undefined,
    zoom: { initial: view.zoom },
    // The right-click menu is the native one (main process), with spelling suggestions.
    disableContextMenu: true,
    modules: {
      toolbar: {
        selector: '#toolbar',
        // keep every control visible ('hideButtons' would move them into the ⋮ overflow menu);
        // the bar wraps inside the card on narrow windows instead
        hideButtons: false,
        responsiveToContainer: false,
        // SuperDoc 1.x item names (super-editor makeDefaultItems)
        groups: {
          left: ['undo', 'redo'],
          center: ['linkedStyles', 'fontFamily', 'fontSize', 'bold', 'italic', 'underline', 'strike',
            'color', 'highlight', 'textAlign', 'lineHeight', 'list', 'numberedlist', 'indentleft',
            'indentright', 'tableActions', 'copyFormat', 'clearFormatting'],
          right: [],
        },
        // SuperDoc's public label-override option (keys are its text ids)
        texts: i18n.withPrefix('superdoc.toolbar.'),
        // the suite's outline icons instead of SuperDoc's filled glyphs (public icon-override option)
        icons: superdocToolbarIcons(),
        // fonts on both macOS and Windows (shared/fonts.js); the document's own are added by refreshToolbarFonts
        fonts: fonts.toolbarFonts(),
      },
      // the comments panel beside the page; hidden/shown by Tekst (see setCommentsPanel)
      comments: { displayMode: 'sidebar' },
    },
    proofing: {
      enabled: view.spelling,
      provider: view.spelling ? createSpellingProvider(api.spell) : null,
      allowIgnoreWord: false,
      debounceMs: 400,
    },
    onReady: () => {
      onEditorReady().catch(e => console.error('[tekst] ready handling failed: ' + describe(e)));
    },
    onEditorUpdate: () => { if (ready) { setDirty(true); scheduleCounts(); } },
    onException: (e) => { if (exporting) exportError = (e && e.error) || e || new Error('export failed'); console.error('[tekst] editor exception: ' + describe(e)); },
    onContentError: (e) => console.error('[tekst] content error: ' + describe(e)),
  };
  if (bytes && isNewFile) {
    // a new blank document (our template on the region's paper): passed the way SuperDoc passes its own blank
    // when it gets no document (isNewFile: true), so it is treated as new, not as an opened file
    opts.document = { type: DOCX_MIME, data: new File([bytes], 'blank.docx', { type: DOCX_MIME }), name: 'blank.docx', isNewFile: true };
  } else if (bytes) opts.document = new File([bytes], info.fileName || 'document.docx', { type: DOCX_MIME });
  return opts;
}

// SuperDoc 1.x keeps its focused ProseMirror view in a hidden host outside #editor (the pages in
// #editor are painted); either counts as the document having focus.
function editorHasFocus() {
  const el = document.activeElement;
  return !!el && el !== document.body && !!el.closest('#editor, .presentation-editor__hidden-host');
}

let unsubscribers = [];
function subscribeUi() {
  for (const u of unsubscribers) { try { u(); } catch (e) { /* ignore */ } }
  unsubscribers = [];
  const u = ui();
  if (!u) return;
  unsubscribers.push(u.selection.observe(() => { updateSelectionCounts(); updatePages(); updateStatus(); refreshPressed(); }));
  unsubscribers.push(u.zoom.observe((z) => { if (z && Number.isFinite(z.value)) { view.zoom = z.value; updateStatus(); } }));
  unsubscribers.push(ed.search.observe(() => updateFindCount()));
  try { unsubscribers.push(superdoc.fonts.onReport(() => refreshToolbarFonts())); } catch (e) { /* no font report */ }
  refreshToolbarFonts();
  try {
    const pm = superdoc.activeEditor.pageMetrics;
    if (pm && pm.subscribe) unsubscribers.push(pm.subscribe(() => { updatePages(); updateStatus(); }));
  } catch (e) { /* no page metrics */ }
}

// The font field lists Tekst's fonts plus the ones the document uses (shared/fonts.js). SuperDoc adds a document's
// fonts only to its own baseline list, and rebuilds its toolbar items only when that list changes, so with Tekst's list
// the new options are set on the toolbar's config and the items rebuilt by re-attaching the active editor (its public
// setActiveEditor; the adopted controls follow through adoptSuperDocControls).
function refreshToolbarFonts() {
  const tb = superdoc && superdoc.toolbar;
  if (!tb || !tb.config) return;
  let docFonts = [];
  try { docFonts = superdoc.fonts.getDocumentFontOptions(); } catch (e) { /* no editor yet */ }
  const next = fonts.toolbarFonts(docFonts);
  if (fonts.sameFonts(tb.config.fonts, next)) return;
  tb.config.fonts = next;
  const editor = tb.activeEditor;
  if (!editor) return;
  tb.setActiveEditor(null);
  tb.setActiveEditor(editor);
}

// Put the caret in the document so typing works straight away, and only then tell the main
// process the window is ready (the smoke test and anything else waiting on 'ready' rely on it).
async function onEditorReady() {
  if (ed) ed.destroy();
  ed = createAdapter(superdoc);
  attachEditing(superdoc.activeEditor); // caret, deletion and paste fixes (./editing.js)
  watchSelectionLayer(() => superdoc && superdoc.activeEditor); // selection highlight fixes (./editing.js)
  attachPageNumbers(superdoc.activeEditor); // Insert ▸ Page Number keeps its section changes out of the body history
  attachTextBoxes(superdoc.activeEditor, { zoom: () => (ui().zoom.getSnapshot().value || 100) / 100 }); // text boxes stay on their page (./textbox.js)
  applyCommentsLayout();
  // don't pull focus out of a dialog (a language switch rebuilds the editor behind it)
  for (let i = 0; i < 60 && settingsEl.hidden && !editorHasFocus(); i++) {
    try { superdoc.focus({ preventScroll: true }); } catch (e) { /* not mounted yet */ }
    if (editorHasFocus()) break;
    await new Promise(r => requestAnimationFrame(r));
  }
  ready = true;
  document.body.classList.add('ready');
  subscribeUi();
  if (Math.round(ui().zoom.getSnapshot().value) !== Math.round(view.zoom)) setZoom(view.zoom);
  scheduleCounts(0);
  refreshReviewButtons();
  refreshPageButtons();
  if (!findbar.hidden && findInput.value) runFind();
  api.invoke('renderer:ready', { focused: editorHasFocus(), textLength: $('editor').innerText.length });
}

async function createEditor(bytes, isNewFile = false) {
  ready = false;
  document.body.classList.remove('ready');
  if (bytes && !isNewFile) bytes = await textBoxesOnOpen(await ensureStylesPart(bytes));
  superdoc = new SuperDoc(editorOptions(bytes, isNewFile));
}

// SuperDoc reads its UI strings and proofing config at construction, so a language change or a
// spelling toggle rebuilds the editor from the current document (content, dirty state, zoom,
// group, comments panel and editing mode are kept; undo history is not).
async function rebuildEditor() {
  if (!superdoc || !ready) return;
  const bytes = await exportBytes();
  for (const u of unsubscribers) { try { u(); } catch (e) { /* ignore */ } }
  unsubscribers = [];
  if (ed) { ed.destroy(); ed = null; }
  try { superdoc.destroy(); } catch (e) { console.warn('[tekst] destroy failed', e); }
  $('toolbar').replaceChildren();
  $('editor').replaceChildren();
  await createEditor(bytes);
}

async function applySettings(s) {
  let rebuild = false;
  if (s.language !== i18n.getLanguage()) {
    i18n.setLanguage(s.language);
    applyLabels();
    rebuild = true;
  }
  if (typeof s.spelling === 'boolean' && s.spelling !== view.spelling) {
    view.spelling = s.spelling;
    refreshReviewButtons();
    rebuild = true;
  }
  if (rebuild) await rebuildEditor();
}

// ------------------------------------------------------------------ settings modal

const settingsEl = $('settings');
let diagSection = null; // the shared Diagnostics section, mounted on first open
let updSection = null; // the shared Updates block (generated/update-settings.js), mounted on first open

function renderSettings() {
  if (!settingsEl) return;
  settingsEl.querySelector('h2').textContent = t('settings.title');
  settingsEl.querySelector('label[for=set-language]').textContent = t('settings.language');
  settingsEl.querySelector('.hint').textContent = t('settings.languageHint');
  settingsEl.querySelector('button.done').textContent = t('settings.done');
  const sel = settingsEl.querySelector('#set-language');
  if (!sel.options.length) {
    for (const l of i18n.LANGUAGES) sel.add(new Option(l.name, l.code));
  }
  sel.value = i18n.getLanguage();
  const upd = $('settings-updates');
  if (window.DokumentiUpdate && upd) { if (updSection) updSection.refresh(); else updSection = window.DokumentiUpdate.mountUpdates(upd, api.invoke); }
  const diag = $('settings-diagnostics');
  if (support && diag) { if (diagSection) diagSection.refresh(); else diagSection = support.mountDiagnostics(diag, api.invoke); }
}

function openSettings() {
  renderSettings();
  settingsEl.hidden = false;
  settingsEl.querySelector('#set-language').focus();
}

function closeSettings() {
  settingsEl.hidden = true;
  focusEditor();
}

settingsEl.querySelector('#set-language').addEventListener('change', e => {
  api.invoke('settings:set', { language: e.target.value });
});
settingsEl.querySelector('button.done').addEventListener('click', closeSettings);
settingsEl.addEventListener('keydown', e => { if (e.key === 'Escape') closeSettings(); });
settingsEl.addEventListener('mousedown', e => { if (e.target === settingsEl) closeSettings(); });

// ------------------------------------------------------------------ commands (menu, shortcuts, buttons)

const ALIGN = { alignLeft: 'left', alignCenter: 'center', alignRight: 'right', justify: 'justify' };

// Usage ids for the diagnostics counters (never arguments or text): 'saveAs' -> 'file.save-as', 'bold' -> 'format.bold'.
const COMMAND_AREA = {
  save: 'file', saveAs: 'file', print: 'file', exportPdf: 'file', settings: 'app', undo: 'edit', redo: 'edit', pastePlain: 'edit',
  find: 'edit', findReplace: 'edit', findNext: 'edit', findPrevious: 'edit', bold: 'format', italic: 'format',
  underline: 'format', strikethrough: 'format', alignLeft: 'format', alignCenter: 'format', alignRight: 'format',
  justify: 'format', bulletList: 'format', numberedList: 'format', subscript: 'format', superscript: 'format',
  pageBreak: 'insert', link: 'insert', textBox: 'insert', zoomIn: 'view', zoomOut: 'view', zoomReset: 'view', wordCount: 'review',
};
const usageId = cmd => COMMAND_AREA[cmd] && `${COMMAND_AREA[cmd]}.${cmd.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`;

async function command(cmd) {
  if (usageId(cmd)) track(usageId(cmd));
  switch (cmd) {
    case 'save': return save(false);
    case 'saveAs': return save(true);
    case 'print': return printDoc('print');
    case 'exportPdf': return printDoc('pdf');
    case 'settings': return openSettings();
    case 'undo': case 'redo':
      return run(cmd);
    case 'bold': case 'italic': case 'underline': case 'strikethrough':
      return toggleInline(cmd);
    case 'alignLeft': case 'alignCenter': case 'alignRight': case 'justify':
      return runAsync('text-align', ALIGN[cmd]);
    case 'bulletList': return runAsync('bullet-list');
    case 'numberedList': return runAsync('numbered-list');
    case 'subscript': return toggleVertAlign('subscript');
    case 'superscript': return toggleVertAlign('superscript');
    case 'pageBreak': return insertPageBreak();
    case 'link': selectGroup('insert'); return togglePopover($('btn-link'), linkForm);
    case 'pageNumber': selectGroup('insert'); return togglePopover($('btn-pagenumber'), pageNumberForm);
    case 'textBox': return addTextBox();
    case 'pastePlain': return pastePlain();
    case 'find': return openFind(false);
    case 'findReplace': return openFind(true);
    case 'findNext': return findStep(1);
    case 'findPrevious': return findStep(-1);
    case 'zoomIn': return zoomStep(1);
    case 'zoomOut': return zoomStep(-1);
    case 'zoomReset': return setZoom(100);
    case 'wordCount': return openWordCount();
    default: return undefined;
  }
}

// Edit ▸ Paste and Match Style / Paste as Plain Text (menu, ⌥⇧⌘V / ⇧⌘V / Ctrl+Shift+V, right-click): the clipboard's
// text only, with the formatting where it lands (./editing.js pastePlainText). In one of Slova's own fields (find bar,
// a popover) it is the ordinary paste, which is plain text there anyway. `text`: the smoke test's seam (no clipboard).
async function pastePlain(text) {
  const el = document.activeElement;
  if (el && el.closest && el.closest('input, textarea, select') && !el.closest('#editor')) return api.invoke('edit:paste');
  if (!ready || !superdoc || !superdoc.activeEditor) return false;
  const t = typeof text === 'string' ? text : await api.invoke('clipboard:text');
  if (!pastePlainText(superdoc.activeEditor, t)) return false;
  focusEditor();
  return true;
}

// Keyboard shortcuts handled here (capture phase, before SuperDoc), so each has exactly one path.
// ⌘B/⌘I/⌘U go through toggleInline (SuperDoc 1.x workaround above); ⌘Z/⇧⌘Z through SuperDoc's undo/redo
// commands (1.x's own keymap missed ⇧⌘Z from synthesized key events). SuperDoc keeps the clipboard.
// The key table per platform (⌘ on macOS, Ctrl on Windows, never Ctrl+Alt = AltGr there) is src/shared/shortcuts.js.
const shortcutFor = e => shortcuts.commandForKey(e, PLATFORM);

// Caret and deletion keys SuperDoc 1.x gets wrong (./editing.js). Registered first: it also makes the editor read a
// caret move the browser has just made before any other key handler (this one's shortcuts too) uses the selection.
installEditing({ getEditor: () => superdoc && superdoc.activeEditor, platform: PLATFORM, isReady: () => ready });
const runCommandsGuarded = guardRunCommands(); // Backspace/Delete in a comment input threw in 1.47.2 (./editing.js)
installTextBoxClicks(() => (ready && superdoc ? superdoc.activeEditor : null)); // a click anywhere in a text box puts the caret in it (./textbox.js)

window.addEventListener('keydown', (e) => {
  // an Escape Tekst uses (closing a popover or the find bar) is not passed on to SuperDoc as well
  if (e.key === 'Escape' && !popover.hidden) { e.preventDefault(); e.stopPropagation(); closePopover(); focusEditor(); return; }
  // (an Escape in the file menu or the strip's More popover closes that first: their own handlers)
  if (e.key === 'Escape' && !findbar.hidden && !findbar.contains(e.target) && !(e.target.closest && e.target.closest('.dk-menu, .dk-more'))) { e.preventDefault(); e.stopPropagation(); closeFind(); return; }
  const cmd = shortcutFor(e);
  if (!cmd) return;
  const inOwnField = e.target && e.target.closest && e.target.closest('input, textarea, select') && !e.target.closest('#editor');
  const global = ['find', 'findReplace', 'findNext', 'findPrevious', 'zoomIn', 'zoomOut', 'zoomReset'];
  if (inOwnField && !global.includes(cmd)) return;
  if (!ready) return;
  e.preventDefault();
  e.stopPropagation();
  Promise.resolve(command(cmd)).catch(err => console.error('[tekst] shortcut failed: ' + describe(err)))
    .finally(() => { if (!['find', 'findReplace', 'link'].includes(cmd) && !(findbar.contains(document.activeElement))) focusEditor(); });
}, true);

api.on('menu', (cmd) => {
  Promise.resolve(command(cmd)).catch(e => console.error('[tekst] menu command failed: ' + describe(e)));
});

api.on('settings:changed', s => { applySettings(s).catch(e => console.error('[tekst] settings change failed: ' + describe(e))); });

// ------------------------------------------------------------------ print view (hidden window)

// The main process loads this page in a hidden window with ?print to print or export a PDF:
// SuperDoc renders every page (no virtualisation) at 100 %, without app chrome, comments or
// spelling marks; style.css (body.print-view) lays the pages out one per sheet.
async function initPrintView() {
  document.body.classList.add('print-view');
  const opts = {
    selector: '#editor',
    documentMode: 'viewing',
    user: { name: info.userName || 'Slova', email: '' },
    telemetry: { enabled: false },
    title: info.name,
    zoom: { initial: 100 },
    layoutEngineOptions: { virtualization: { enabled: false } },
    disableContextMenu: true,
    modules: { comments: false },
    onReady: () => { printReady().catch(e => console.error('[tekst] print view failed: ' + describe(e))); },
    onException: (e) => console.error('[tekst] editor exception: ' + describe(e)),
  };
  opts.document = new File([await textBoxesOnOpen(await ensureStylesPart(info.bytes))], info.fileName || 'document.docx', { type: DOCX_MIME });
  info.bytes = null;
  superdoc = new SuperDoc(opts);
}

async function printReady() {
  // wait until the page count is stable and every page has content, images and fonts loaded
  let last = -1, stable = 0;
  for (let i = 0; i < 200 && stable < 6; i++) {
    await wait(100);
    const pages = [...document.querySelectorAll('#editor .superdoc-page')];
    const filled = pages.length > 0 && pages.every(p => p.dataset.v2PageContent !== 'empty' && p.childElementCount > 0);
    const imgs = [...document.querySelectorAll('#editor .superdoc-page img')].every(im => im.complete);
    if (filled && imgs && pages.length === last) stable++; else stable = 0;
    last = pages.length;
  }
  try { await document.fonts.ready; } catch (e) { /* ignore */ }
  // one named @page per paper size, so mixed portrait/landscape sections print correctly
  const sizes = new Map();
  const css = [];
  for (const p of document.querySelectorAll('#editor .superdoc-page')) {
    const w = parseFloat(p.style.width), h = parseFloat(p.style.height);
    const key = `p${Math.round(w)}x${Math.round(h)}`;
    if (!sizes.has(key)) { sizes.set(key, true); css.push(`@page ${key} { size: ${w.toFixed(2)}px ${h.toFixed(2)}px; margin: 0; }`); }
    p.style.setProperty('page', key);
  }
  // the boxes around the pages carry the first page's name too: otherwise (SuperDoc 1.x's page stack)
  // Chromium starts with one empty sheet of the default size before the first named page
  const first = document.querySelector('#editor .superdoc-page');
  if (first) document.body.style.setProperty('page', first.style.getPropertyValue('page'));
  // SuperDoc 1.x sizes the boxes around the page stack inline for the screen (pages plus the gaps
  // between them); on paper that extra height would become an empty last sheet
  for (let el = first && first.parentElement; el && el.id !== 'editor'; el = el.parentElement) {
    el.style.setProperty('min-height', '0', 'important');
    el.style.setProperty('height', 'auto', 'important');
  }
  // no sheet break after the last page (SuperDoc 1.x puts other elements after it, so :last-child misses)
  const all = document.querySelectorAll('#editor .superdoc-page');
  if (all.length) all[all.length - 1].style.setProperty('break-after', 'auto', 'important');
  const style = document.createElement('style');
  style.textContent = css.join('\n');
  document.head.append(style);
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  api.invoke('print:ready', { pages: last });
}

// ------------------------------------------------------------------ start

async function init() {
  info = await api.invoke('doc:init');
  docBytes = info && info.bytes ? (info.bytes.byteLength || info.bytes.length || 0) : 0; // for diagnostics: a size bucket only
  i18n.setLanguage(info.language);
  if (info.printView) { await initPrintView(); return; }
  view.spelling = info.spelling !== false;
  hydrateIcons();
  buildHome();
  buildInsert();
  buildPage();
  buildReview();
  buildHelp();
  hydrateIcons();
  applyLabels();
  selectGroup('home');
  let bytes = info.bytes;
  info.bytes = null;
  let isNewFile = false;
  // a new document starts on the region's paper (A4, or Letter in the Letter countries); opened ones keep theirs
  if (!bytes && info.paper) {
    try { bytes = await blankDocument(info.paper); isNewFile = true; } catch (e) { console.warn('[tekst] blank ' + info.paper + ' document failed, using SuperDoc\'s default: ' + describe(e)); }
  }
  await createEditor(bytes, isNewFile);
}

window.__tekst = {
  get superdoc() { return superdoc; },
  get ui() { return ui(); }, // SuperDoc 1.x's createSuperDocUI() controller
  get editor() { return ed; }, // ./sd1.js adapter: readFormat, selectTarget, search, …
  commentsLayout: () => (view.commentsPanel ? 'sidebar' : 'inline'),
  editorHasFocus,
  exportBytes, save, run, runAsync, openSettings, closeSettings, command, selectGroup, openFind, closeFind,
  contextInfo, replaceWordAt, setZoom, openWordCount, closeWordCount,
  isDirty: () => dirty,
  isReady: () => ready,
  runCommandsGuarded: () => runCommandsGuarded, // the smoke test's editing group
  language: () => i18n.getLanguage(),
  view: () => ({ ...view }),
  counts: async () => ({ ...(await recount()) }),
  pageState: () => readPageState(),
  // Insert ▸ Page Number without the chooser (the smoke test's pagenumbers group drives the chooser too)
  pastePlain: text => pastePlain(text),
  pageNumbers: { read: () => readPageNumbers(superdoc, pageNumberTexts().templates), apply: settings => setPageNumbers(settings) },
  textBoxes: { current: () => { const c = currentTextBox(superdoc && superdoc.activeEditor); return c && { pos: c.pos, selected: c.selected, border: textBoxHasBorder(c), width: c.node.attrs.width, height: c.node.attrs.height, x: (c.node.attrs.marginOffset || {}).horizontal, y: (c.node.attrs.marginOffset || {}).top }; } },
};

init().catch(e => {
  console.error('[tekst] failed to start editor: ' + describe(e));
  api.invoke('alert', t('dialog.editorFailed'), String(e && e.message || e));
});
