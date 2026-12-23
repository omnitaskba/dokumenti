// Skripta renderer: one screenplay per window, edited with ProseMirror (bundled by scripts/bundle.js into
// ../build/). The script is a list of elements (src/shared/model.js); ./convert.js maps it to and from the
// ProseMirror document, ./flow.js has Final Draft's Tab/Enter flow, ./pages.js draws the paper pages from
// src/shared/paginate.js, ./autocomplete.js the suggestions popup, ./find.js find and replace,
// ./summaries.js the scene summaries, ./treatment-view.js the Treatment view and ./ai-suggest.js its AI summaries.
import '@fontsource/courier-prime/400.css';
import '@fontsource/courier-prime/700.css';
import '@fontsource/courier-prime/400-italic.css';
import '@fontsource/courier-prime/700-italic.css';
// ProseMirror is loaded with require() everywhere (here and in the CommonJS modules beside this file), so the
// bundle holds one copy of each package (its "require" build; an import here would add the ESM build too).
const { EditorState, Selection, TextSelection, AllSelection } = require('prosemirror-state');
const { EditorView } = require('prosemirror-view');
const { keymap } = require('prosemirror-keymap');
const { baseKeymap, toggleMark } = require('prosemirror-commands');
const helpCard = require('./help-card');
const { history, undo, redo, closeHistory, undoDepth, redoDepth } = require('prosemirror-history');
const { Slice, Fragment } = require('prosemirror-model');
const i18n = require('../../i18n/index.js');
const fountain = require('../../shared/fountain.js');
const fdx = require('../../shared/fdx.js');
const paginateLib = require('../../shared/paginate.js');
const stats = require('../../shared/stats.js');
const layout = require('../../shared/layout.js');
const { deskFit } = require('../../shared/desk-fit.js');
const model = require('../../shared/model.js');
const treatmentLib = require('../../shared/treatment.js');
const schemaMod = require('./schema.js');
const convert = require('./convert.js');
const flow = require('./flow.js');
const pagesMod = require('./pages.js');
const findMod = require('./find.js');
const acMod = require('./autocomplete.js');
const printMod = require('./print.js');
const summariesMod = require('./summaries.js');
const { createTreatment } = require('./treatment-view.js');
const { createAiSuggest } = require('./ai-suggest.js');

const { t } = i18n;
const { schema } = schemaMod;
const api = window.skripta;
const shortcuts = require('../../shared/shortcuts.js');
const PLATFORM = api.platform || 'darwin'; // from the preload (process.platform)
const $ = id => document.getElementById(id);
// shared Dokumenti support (generated/support-settings.js): renderer errors go to the opt-in diagnostics (dropped in
// the main process while they are off), usage counters by fixed id, the Settings "Diagnostics" section
const support = window.DokumentiSupport;
if (support) support.forwardErrors(api.invoke);
const track = id => { if (support && id) support.track(api.invoke, id); };
// Usage ids for the diagnostics counters: fixed strings matching [a-z0-9._-]{1,60}, never arguments, names or text.
const USAGE = {
  save: 'file.save', saveAs: 'file.save-as', print: 'file.print', exportPdf: 'file.export-pdf',
  printTreatment: 'file.print-treatment', exportTreatmentPdf: 'file.export-treatment-pdf', exportTreatment: 'file.export-treatment-pdf',
  settings: 'app.settings', report: 'app.report', requestFeature: 'app.request-feature', checkUpdates: 'app.check-updates', about: 'app.about', undo: 'edit.undo', redo: 'edit.redo', find: 'edit.find', findReplace: 'edit.find-replace',
  findNext: 'edit.find-next', findPrevious: 'edit.find-previous', renameCharacter: 'edit.rename-character',
  bold: 'format.bold', italic: 'format.italic', underline: 'format.underline', dual: 'format.dual-dialogue', centered: 'format.centered',
  pageBreak: 'insert.page-break', note: 'insert.note', addSummary: 'scene.edit-summary', titlePage: 'titlepage.open',
  aiSuggestSummary: 'ai.suggest-summary', aiSuggestAllSummaries: 'ai.suggest-all-summaries',
  toggleTreatment: 'view.treatment', modeScript: 'view.script', modeTreatment: 'view.treatment', tabScript: 'view.script', tabTreatment: 'view.treatment', navigator: 'view.navigator',
  showTitlePage: 'view.title-page', statistics: 'review.statistics', zoomIn: 'view.zoom-in', zoomOut: 'view.zoom-out', zoomReset: 'view.zoom-reset',
  'el:scene': 'element.scene-heading', 'el:action': 'element.action', 'el:character': 'element.character', 'el:parenthetical': 'element.parenthetical',
  'el:dialogue': 'element.dialogue', 'el:transition': 'element.transition', 'el:shot': 'element.shot', 'el:lyrics': 'element.lyrics',
};
// toolbar buttons that do not go through command(): their command name for USAGE
const BUTTON_COMMAND = {
  'btn-undo': 'undo', 'btn-redo': 'redo', 'btn-bold': 'bold', 'btn-italic': 'italic', 'btn-underline': 'underline',
  'btn-dual': 'dual', 'btn-centered': 'centered', 'btn-pagebreak': 'pageBreak', 'btn-note': 'note', 'btn-titlepage': 'titlePage',
  'btn-review-titlepage': 'titlePage', 'btn-navigator': 'navigator',
  'btn-find': 'find', 'btn-rename': 'renameCharacter', 'btn-statistics': 'statistics',
};

let info = null; // { name, format, text, language, paper, spelling, showTitlePage, printView, job }
let view = null;
let titlePage = model.createTitlePage();
let ready = false;
let dirty = false;
let pagination = null;
let lastBlocks = [];
let sceneInfo = []; // stats.scenes() of the last pagination: number, length, summary per scene
let suggestions = null;
const settings = { language: 'en', paper: 'letter', spelling: true, showTitlePage: true, ai: false };
// scene numbers are always shown (in the left margin of every heading, in the PDF too)
const SCENE_NUMBERS = true;
const ui = { group: 'home', prevGroup: 'home', zoom: 100, navigator: true, navTab: 'scenes', mode: 'script' };

// every caught failure is logged through describe(): it also goes to the opt-in diagnostics (support.caught; nothing
// is sent while they are off)
function describe(e) {
  if (support && support.caught) support.caught(e);
  const err = e && (e.error || e);
  if (err && err.stack) return err.stack;
  try { return JSON.stringify(e); } catch (_) { return String(e); }
}

function setDirty(value, force = false) {
  if (dirty === value && !force) return;
  dirty = value;
  api.invoke('doc:dirty', value);
}

// "Dirty" means: differs from the last opened or saved state. The saved ProseMirror doc is kept and compared with
// doc.eq, which is cheap (unchanged blocks are the same objects, so only changed ones are walked), and the title page
// as JSON. Undo back to the saved text clears the marker; redo marks it again.
const savedState = require('./saved-state').createSavedState();
const tpKey = (tp) => require('./saved-state').titlePageKey(tp);
const differsFromSaved = () => !view || savedState.differs(view.state.doc, titlePage);
function markSaved(doc, tp) { savedState.mark(doc, tp); }
function refreshDirty(force = false) { setDirty(differsFromSaved(), force); }

// Diagnostics (opt-in, sent only with an error report): the script's structure at that moment: element types at and
// around the cursor, counts, pages, scenes, which panel is open. Never text, names, headings or the file name.
if (support && support.setContext) support.setContext(() => {
  const st = view && view.state;
  const shape = support.pmShape ? support.pmShape(st) : {};
  const script = { ...shape, format: info && /^[a-z0-9]{1,10}$/.test(info.format || '') ? info.format : 'none', opened: !!(info && info.name), dirty,
    pages: pagination ? pagination.pageCount : null, scenes: sceneInfo.length, group: ui.group, mode: ui.mode, navTab: ui.navTab, navigator: ui.navigator,
    titlePage: settings.showTitlePage, paper: settings.paper, ai: settings.ai };
  try {
    const $from = st.selection.$from;
    if ($from.depth >= 1) {
      const i = $from.index(0);
      script.element = $from.node(1).type.name;
      script.prev = i > 0 ? st.doc.child(i - 1).type.name : null;
      script.next = i + 1 < st.doc.childCount ? st.doc.child(i + 1).type.name : null;
      script.blockIndexBucket = i < 10 ? 'first10' : i > st.doc.childCount - 10 ? 'last10' : 'middle';
    }
  } catch (e) { /* no editor yet */ }
  return { loading: !ready, script }; // loading: main attaches the file's structural fingerprint
});

// The OFFERED report only (sent when the user presses Send report after an error): the element types 20 either side of
// the cursor with their text lengths. Never text, character or scene names.
if (support && support.setReportContext) support.setReportContext(() => ({
  script: support.pmSequence ? support.pmSequence(view && view.state, { around: 20 }) : null, ready, pages: pagination ? pagination.pageCount : null,
}));

// ------------------------------------------------------------------ document <-> files

function parseFile(text, format) {
  if (!text) return model.createDoc();
  return format === 'fdx' ? fdx.parse(text) : fountain.parse(text);
}

// The script as it is now ({ titlePage, blocks }); forSave: empty elements left out.
function currentDoc(forSave = false) {
  return { titlePage: JSON.parse(JSON.stringify(titlePage)), blocks: convert.fromPM(view.state.doc, { dropEmpty: forSave }) };
}

function serializeAll() {
  const doc = currentDoc(true);
  return { fountain: fountain.serialize(doc), fdx: fdx.serialize(doc) };
}

async function save(saveAs) {
  if (!ready) return false;
  let payload;
  try { payload = serializeAll(); } catch (e) {
    await api.invoke('alert', t('dialog.saveFailed'), String(e && e.message || e));
    return false;
  }
  const snapshot = { doc: view.state.doc, titlePage: tpKey(titlePage) }; // what was serialised
  const ok = await api.invoke('doc:save', payload, !!saveAs);
  if (ok) { markSaved(snapshot.doc, snapshot.titlePage); refreshDirty(true); } // edits typed during the save stay dirty
  return ok;
}

// what: 'script' (the screenplay) or 'treatment' (the scene summaries)
async function printDoc(kind, what = 'script') {
  if (!ready) return false;
  return api.invoke('doc:print', { doc: currentDoc(true), paper: settings.paper, sceneNumbers: SCENE_NUMBERS, what }, kind);
}

// ------------------------------------------------------------------ element geometry (from layout.js)

function elementCss() {
  const paper = layout.PAPER[settings.paper] || layout.PAPER.letter;
  const ch = n => `${(n / layout.CHARS_PER_INCH).toFixed(3)}in`;
  const ln = n => `${(n / layout.LINES_PER_INCH).toFixed(4)}in`;
  const rules = [`#sheet { --page-w: ${paper.width}in; --page-top: ${paper.top}in; }`];
  for (const [type, spec] of Object.entries(layout.ELEMENTS)) {
    if (type === 'centered') continue;
    rules.push(`.script .el-${type} { margin-left: ${ch(spec.col)}; width: calc(${ch(spec.width)} + 0.5px); margin-top: ${ln(spec.spaceBefore || 0)}; text-align: ${spec.align === 'right' ? 'right' : 'left'}; --col: ${spec.col}; }`);
  }
  rules.push(`.script .el-action.centered { text-align: center; }`);
  rules.push(`.script .el-lyrics { margin-top: 0; }`);
  rules.push(`.script :is(.el-action, .el-scene, .el-shot, .el-transition, .el-section, .el-synopsis, .el-note, .el-page_break) + .el-lyrics { margin-top: ${ln(1)}; }`);
  for (const side of ['left', 'right']) {
    const cls = side === 'left' ? 'dual-l' : 'dual-r';
    for (const [type, g] of Object.entries(layout.DUAL[side])) {
      rules.push(`.script .${cls}.el-${type} { margin-left: ${ch(g.col)}; width: calc(${ch(g.width)} + 0.5px); }`);
    }
  }
  return rules.join('\n');
}

function applyGeometry() {
  let style = $('element-css');
  if (!style) { style = document.createElement('style'); style.id = 'element-css'; document.head.append(style); }
  style.textContent = elementCss();
  fitDesk(); // the paper's width
  document.documentElement.style.setProperty('--pb-label', JSON.stringify(t('pb.label')));
}

// ------------------------------------------------------------------ editor

function pageOptions() {
  return { paper: settings.paper, sceneNumbers: SCENE_NUMBERS, zoom: pageScale, titlePage };
}

function sceneHeadingPrefixes() {
  const base = ['INT.', 'EXT.', 'INT./EXT.', 'EST.', 'I/E.'];
  // Bosnian ENT./EKST. only when the Fountain parser recognises them as scene headings
  if (i18n.getLanguage() === 'bs') {
    for (const p of ['ENT.', 'EKST.']) {
      try {
        const d = fountain.parse(`${p} KUĆA - DAN\n\nTekst.\n`);
        if (d.blocks[0] && d.blocks[0].type === 'scene') base.push(p);
      } catch (e) { /* not recognised */ }
    }
  }
  return base;
}

// Plain text pasted with line breaks is read as Fountain (elements keep their types).
function clipboardTextParser(text) {
  if (!/\n/.test(text.trim())) return null;
  let doc;
  try { doc = fountain.parse(text); } catch (e) { return null; }
  if (!doc.blocks.length) return null;
  const nodes = doc.blocks.map(convert.blockToNode);
  const open = n => (n.isTextblock ? 1 : 0);
  return new Slice(Fragment.from(nodes), open(nodes[0]), open(nodes[nodes.length - 1]));
}

// Several elements pasted at the very start of an element keep their own types (flow.pasteAtStartTr). "Whole
// elements": a Skripta copy that ends with complete elements, or plain text that ends with a line break.
function handlePaste(v, event, slice) {
  const cd = event.clipboardData;
  const html = cd ? cd.getData('text/html') : '';
  const wholeEnd = html ? slice.openEnd === 0 : /\n\s*$/.test(cd ? cd.getData('text/plain') : '');
  const tr = flow.pasteAtStartTr(v.state, slice, wholeEnd);
  if (!tr) return false;
  v.dispatch(tr);
  return true;
}

const softBreak = (state, dispatch) => {
  if (!state.selection.$head.parent.isTextblock) return false;
  if (dispatch) dispatch(state.tr.insertText('\n').scrollIntoView());
  return true;
};

function scriptKeymap() {
  const keys = {
    Enter: flow.enter,
    'Shift-Enter': softBreak,
    Tab: flow.tab,
    'Shift-Tab': flow.shiftTab,
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-y': redo,
    'Mod-b': toggleMark(schema.marks.bold),
    'Mod-i': toggleMark(schema.marks.italic),
    'Mod-u': toggleMark(schema.marks.underline),
    'Mod-d': flow.toggleDual,
    'Mod-Enter': flow.insertPageBreak,
    [shortcuts.summaryKey(PLATFORM)]: () => { addSummary(); return true; },
    ...summariesMod.guardKeys(PLATFORM), // Backspace / Delete and their word, line and Emacs variants
    ArrowRight: summariesMod.arrow('right'),
    ArrowDown: summariesMod.arrow('down'),
    ArrowLeft: summariesMod.arrow('left'),
    ArrowUp: summariesMod.arrow('up'),
  };
  flow.SHORTCUT_TYPES.forEach((type, i) => { keys['Mod-' + (i + 1)] = flow.setElement(type); });
  return keymap(keys);
}

function plugins() {
  return [
    acMod.autocompletePlugin({ suggestions: () => suggestions, prefixes: sceneHeadingPrefixes, enterFlow: flow.enter }),
    summariesMod.summariesPlugin(),
    summariesMod.guardPlugin(),
    flow.capsPlugin(),
    scriptKeymap(),
    keymap(baseKeymap),
    history(),
    findMod.findPlugin(),
    pagesMod.pagesPlugin({ options: pageOptions, paginate: paginateLib.paginate, onResult: onPaginated }),
  ];
}

function dispatchTransaction(tr) {
  const state = view.state.apply(tr);
  view.updateState(state);
  if (tr.docChanged) {
    refreshDirty();
    if (!findbar.hidden) updateFindCount();
  }
  if (tr.docChanged || tr.selectionSet) scheduleCaretInfo();
  if (tr.docChanged) aiSuggest.mapThrough(tr);
  if (tr.docChanged && ui.mode === 'treatment') treatment.sync();
  if (window.__skriptaTrace && tr.docChanged) window.__skriptaTrace.push('tr ' + caretType() + ':' + JSON.stringify(flow.currentBlock(view.state).node.textContent));
}

function createEditor(doc) {
  titlePage = model.normalizeDoc(doc).titlePage;
  const state = EditorState.create({ doc: convert.toPM(doc), plugins: plugins() });
  if (view) view.destroy();
  view = new EditorView($('sheet'), {
    state,
    dispatchTransaction,
    handleTextInput: flow.textInput,
    clipboardTextParser,
    handlePaste,
    attributes: { class: 'script', spellcheck: String(settings.spelling), 'aria-label': info.name || 'Skripta' },
  });
  view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)));
  markSaved(view.state.doc, tpKey(titlePage));
  dirty = false;
  api.invoke('doc:dirty', false);
}

function focusEditor() {
  if (view && ready && ui.mode === 'script' && !document.querySelector('.modal:not([hidden])')) view.focus();
}

// ------------------------------------------------------------------ pagination result: status, navigator, suggestions

function onPaginated(result, blocks) {
  pagination = result;
  lastBlocks = blocks;
  sceneInfo = stats.scenes({ blocks }, result);
  suggestions = stats.suggest({ blocks });
  renderNavigator();
  updateStatus();
  if (ui.mode === 'treatment') treatment.sync();
  if (view && view.__pages) view.__pages.remeasure();
}

let caretTimer = null;
function scheduleCaretInfo() {
  if (caretTimer) return;
  caretTimer = requestAnimationFrame(() => { caretTimer = null; updateStatus(); highlightCurrentScene(); refreshPressed(); });
}

function caretIndex() {
  if (!view) return 0;
  return flow.currentBlock(view.state) ? flow.currentBlock(view.state).index : 0;
}

function caretType() {
  const cur = view && flow.currentBlock(view.state);
  return cur ? cur.node.type.name : 'action';
}

// index of the scene the caret is in (-1 before the first scene)
function caretScene() {
  if (!view) return -1;
  const idx = caretIndex();
  let s = -1;
  for (let i = 0; i <= idx && i < view.state.doc.childCount; i++) if (view.state.doc.child(i).type.name === 'scene') s++;
  return s;
}

function sceneCount() {
  let n = 0;
  if (view) view.state.doc.forEach(node => { if (node.type.name === 'scene') n++; });
  return n;
}

function updateStatus() {
  if (!view) return;
  const pages = pagination ? pagination.pageCount : 1;
  const bp = pagination && pagination.blockPage ? pagination.blockPage[caretIndex()] : 1;
  $('status-page').textContent = t('status.page', { page: Math.min(bp || 1, pages), pages });
  const m = sceneCount();
  const s = caretScene();
  $('status-scene').textContent = m ? t('status.scene', { n: Math.max(1, s + 1), m }) : t('status.noScene');
  $('status-element').textContent = ui.mode === 'treatment' ? t('mode.treatment') : t('el.' + caretType());
  $('zoom-value').textContent = Math.round(ui.zoom) + '%';
  $('zoom-range').value = String(Math.round(ui.zoom));
}

// ------------------------------------------------------------------ toolbar (Dokumenti look, as in Tekst)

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
    span.className = 'label';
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
  if (kbd) { const k = document.createElement('kbd'); k.textContent = kbd; tt.append(k); }
  wrap.append(b, tt);
  b.addEventListener('mousedown', e => e.preventDefault()); // keep the script's selection
  b.addEventListener('click', (e) => {
    if (menu) { togglePopover(b, menu); return; }
    closePopover();
    track(USAGE[BUTTON_COMMAND[id]]);
    Promise.resolve(onClick(e)).catch(err => console.error('[skripta] action failed: ' + describe(err))).finally(focusEditor);
  });
  return wrap;
}

// A checkbox in a toolbar options row (box + label; Space toggles, reachable with Tab). dokumenti-ui has no
// shared checkbox, so it is a native checkbox styled with tokens in style.css (.tb-check).
function makeCheckbox({ id, label, checked, onChange }) {
  const wrap = document.createElement('label');
  wrap.className = 'tb-check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.id = id;
  box.checked = !!checked;
  const text = document.createElement('span');
  text.dataset.i18n = label;
  wrap.append(box, text);
  box.addEventListener('change', () => { Promise.resolve(onChange(box.checked)).catch(err => console.error('[skripta] action failed: ' + describe(err))); });
  return wrap;
}

const cluster = (...children) => { const c = document.createElement('span'); c.className = 'dk-cluster'; c.append(...children); return c; };

const popover = $('popover');
let popoverOwner = null;

function closePopover() {
  if (!popover || popover.hidden) return;
  popover.hidden = true;
  popover.replaceChildren();
  popover.className = 'dk-panel';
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
  // below its button; moved up when it would run past the bottom edge (it scrolls when taller than the window)
  const h = popover.offsetHeight;
  popover.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - h - 8)) + 'px';
}

function menuItem(labelText, fn, { checked, description, kbd } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'dk-option menu-item';
  b.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemradio');
  if (checked !== undefined) b.setAttribute('aria-checked', String(!!checked));
  const l = document.createElement('span');
  l.className = 'label';
  l.textContent = labelText;
  b.append(l);
  if (kbd) { const k = document.createElement('kbd'); k.dataset.mac = kbd; k.textContent = shortcuts.label(kbd, PLATFORM); b.append(k); }
  if (description) { const d = document.createElement('span'); d.className = 'desc'; d.textContent = description; b.append(d); }
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', () => {
    closePopover();
    Promise.resolve(fn()).catch(err => console.error('[skripta] action failed: ' + describe(err))).finally(focusEditor);
  });
  return b;
}

document.addEventListener('mousedown', (e) => {
  if (popover.hidden) return;
  if (popover.contains(e.target) || (popoverOwner && popoverOwner.contains(e.target))) return;
  closePopover();
}, true);

function hydrateIcons(root = document) {
  try { window.DokumentiIcons.hydrate(root); } catch (e) { console.warn('[skripta] icons', e); }
}

const PICKER_TYPES = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'lyrics'];

function run(command) {
  if (!view) return false;
  return command(view.state, view.dispatch, view);
}

function elementMenu(p) {
  const cur = caretType();
  PICKER_TYPES.forEach((type) => {
    const i = flow.SHORTCUT_TYPES.indexOf(type);
    p.append(menuItem(t('el.' + type), () => { track(USAGE['el:' + type]); return run(flow.setElement(type)); }, { checked: cur === type, kbd: i >= 0 ? '⌘' + (i + 1) : '' }));
  });
  p.classList.add('element-menu');
}

// The groups (.dk-cluster) of each tab, built once; the selected tab's are in the strip (#options), the others wait in
// #strip-store (hidden, still in the document, so their buttons keep their ids and state).
const GROUPS = {};
function buildGroups() {
  // the first tab starts with undo / redo, as in Tabele and Tekst
  GROUPS.home = [
    cluster(
      makeButton({ id: 'btn-undo', iconName: 'undo', label: 'fmt.undo', kbd: '⌘Z', onClick: () => run(undo) }),
      makeButton({ id: 'btn-redo', iconName: 'redo', label: 'fmt.redo', kbd: '⇧⌘Z', onClick: () => run(redo) }),
    ),
    cluster(makeButton({ id: 'btn-element', iconName: 'styles', label: 'el.action', tip: 'el.pickerTip', option: true, menu: elementMenu })),
    cluster(
      makeButton({ id: 'btn-bold', iconName: 'bold', label: 'fmt.bold', kbd: '⌘B', pressed: false, onClick: () => run(toggleMark(schema.marks.bold)) }),
      makeButton({ id: 'btn-italic', iconName: 'italic', label: 'fmt.italic', kbd: '⌘I', pressed: false, onClick: () => run(toggleMark(schema.marks.italic)) }),
      makeButton({ id: 'btn-underline', iconName: 'underline', label: 'fmt.underline', kbd: '⌘U', pressed: false, onClick: () => run(toggleMark(schema.marks.underline)) }),
    ),
    cluster(
      makeButton({ id: 'btn-dual', iconName: 'dual-dialogue', label: 'fmt.dual', tip: 'fmt.dualTip', kbd: '⌘D', pressed: false, option: true, onClick: () => run(flow.toggleDual) }),
      makeButton({ id: 'btn-centered', iconName: 'align-center', label: 'fmt.centered', tip: 'fmt.centeredTip', pressed: false, option: true, onClick: () => run(flow.toggleCentered) }),
    ),
  ];
  GROUPS.insert = [
    cluster(makeButton({ id: 'btn-pagebreak', iconName: 'page-break', label: 'ins.pageBreak', kbd: '⌘↩', option: true, onClick: () => run(flow.insertPageBreak) })),
    cluster(
      makeButton({ id: 'btn-note', iconName: 'comment', label: 'ins.note', option: true, onClick: () => run(flow.insertElement('note')) }),
    ),
    cluster(makeButton({ id: 'btn-titlepage', iconName: 'title-page', label: 'ins.titlePage', tip: 'ins.titlePageTip', option: true, onClick: openTitlePage })),
  ];
  GROUPS.page = [
    cluster(makeButton({ id: 'btn-paper', iconName: 'page-size', label: 'page.size', option: true, menu: (p) => {
      for (const k of ['letter', 'a4']) p.append(menuItem(t('page.paper.' + k), () => api.invoke('settings:set', { paper: k }), { checked: settings.paper === k, description: t('page.paper.' + k + '.size') }));
    } })),
    cluster(
      makeButton({ id: 'btn-navigator', iconName: 'sidebar', label: 'page.navigator', tip: 'page.navigatorTip', option: true, pressed: ui.navigator, onClick: () => setNavigator(!ui.navigator) }),
    ),
  ];
  // Treatment: the tab is the view switch (selectGroup / setMode). "Suggest scene summaries" (every scene without one),
  // then Export; while a run is on, its progress and Cancel (#tr-ai-run) take exactly the place of the suggest button
  // (kept invisible, so its width stays), outside the measured layout (fitAiStatus): nothing in the strip moves.
  const aiStatus = document.createElement('span');
  aiStatus.id = 'tr-ai-run';
  aiStatus.hidden = true;
  const progress = document.createElement('span');
  progress.id = 'tr-ai-progress';
  progress.setAttribute('role', 'status');
  progress.setAttribute('aria-live', 'polite');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'dk-btn';
  cancel.id = 'tr-ai-cancel';
  cancel.dataset.i18n = 'dialog.cancel';
  cancel.addEventListener('mousedown', e => e.preventDefault());
  cancel.addEventListener('click', () => aiSuggest.cancel());
  aiStatus.append(progress, cancel);
  const aiGroup = cluster(
    makeButton({ id: 'btn-tr-suggest-all', iconName: 'ai', label: 'ai.suggestAll', tip: 'ai.suggestAllTip', option: true, onClick: () => runAi(() => command('aiSuggestAllSummaries')) }),
    aiStatus,
  );
  aiGroup.classList.add('tr-ai-group');
  GROUPS.treatment = [
    aiGroup,
    cluster(makeButton({ id: 'btn-tr-export', iconName: 'export-pdf', label: 'tr.export', option: true, onClick: () => command('exportTreatment') })),
  ];
  GROUPS.review = [
    cluster(makeButton({ id: 'btn-spelling', iconName: 'spelling', label: 'review.spelling', tip: 'review.spellingTip', option: true, pressed: settings.spelling, onClick: () => api.invoke('settings:set', { spelling: !settings.spelling }) })),
    cluster(
      makeButton({ id: 'btn-find', iconName: 'find', label: 'review.find', kbd: '⌘F', option: true, onClick: () => openFind(true) }),
      makeButton({ id: 'btn-rename', iconName: 'characters', label: 'review.rename', option: true, onClick: openRename }),
    ),
    cluster(
      makeButton({ id: 'btn-review-titlepage', iconName: 'title-page', label: 'review.titlePage', tip: 'ins.titlePageTip', option: true, onClick: openTitlePage }),
      makeCheckbox({ id: 'chk-titlesheet', label: 'review.showTitlePage', checked: settings.showTitlePage, onChange: on => api.invoke('settings:set', { showTitlePage: on }) }),
    ),
    cluster(makeButton({ id: 'btn-statistics', iconName: 'statistics', label: 'review.statistics', option: true, onClick: openStatistics })),
  ];
  // Help (last tab): help-card.js
  GROUPS.help = helpCard.helpClusters({ updatesInApp: api.updatesInApp !== false }).map(items => cluster(...items.map(makeLabelButton)));
  // priorities for More (higher leaves first), only used when a tab would need a fourth row
  for (const list of Object.values(GROUPS)) list.forEach((c, i) => { if (i > 0) c.dataset.dkDrop = String(i); });
  $('strip-store').append(...Object.values(GROUPS).flat());
}

// A labelled Help button: icon + visible text (shared class .dk-labelbtn from components.css)
function makeLabelButton({ id, icon, label, command, action }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = id;
  b.className = 'dk-labelbtn';
  if (icon) b.dataset.dkIcon = icon;
  const span = document.createElement('span');
  span.dataset.i18n = label;
  b.append(span);
  b.addEventListener('mousedown', e => e.preventDefault()); // keep the script's selection
  b.addEventListener('click', () => {
    closePopover();
    if (command) track(USAGE[command]);
    Promise.resolve(api.invoke(...helpCard.helpInvoke(action))).catch(err => console.error('[skripta] help action failed: ' + describe(err)));
  });
  return b;
}

let pressedTimer = null;
function refreshPressed() {
  clearTimeout(pressedTimer);
  pressedTimer = setTimeout(() => {
    if (!view) return;
    const state = view.state;
    const type = caretType();
    const lbl = document.querySelector('#btn-element .label');
    if (lbl) { lbl.dataset.i18n = 'el.' + type; lbl.textContent = t('el.' + type); }
    const marks = state.storedMarks || state.selection.$from.marks();
    const active = (m) => {
      const { from, to, empty } = state.selection;
      return empty ? !!m.isInSet(marks) : state.doc.rangeHasMark(from, to, m);
    };
    $('btn-bold').setAttribute('aria-pressed', String(active(schema.marks.bold)));
    $('btn-italic').setAttribute('aria-pressed', String(active(schema.marks.italic)));
    $('btn-underline').setAttribute('aria-pressed', String(active(schema.marks.underline)));
    const cur = flow.currentBlock(state);
    let dual = false;
    if (cur) {
      const sp = flow.speechAt(state.doc, cur.index);
      if (sp) {
        dual = !!state.doc.child(sp.charIndex).attrs.dual;
        if (!dual && sp.end < state.doc.childCount) { const nx = flow.speechAt(state.doc, sp.end); dual = !!(nx && state.doc.child(nx.charIndex).attrs.dual); }
      }
    }
    $('btn-dual').setAttribute('aria-pressed', String(dual));
    $('btn-centered').setAttribute('aria-pressed', String(!!(cur && cur.node.type.name === 'action' && cur.node.attrs.centered)));
    $('btn-navigator').setAttribute('aria-pressed', String(ui.navigator));
    $('btn-spelling').setAttribute('aria-pressed', String(settings.spelling));
    $('chk-titlesheet').checked = settings.showTitlePage;
  }, 60);
}

// ------------------------------------------------------------------ primary menu
// The menu strip (#options) shows the selected tab's groups; its height follows the tab (one to three rows, balanced,
// groups never split; beyond three rows the lowest-priority groups go into "More"). Shared: generated/toolbar.js.
const strip = $('options');
const grouptabs = $('grouptabs');
const tabs = [...grouptabs.querySelectorAll('[role=tab]')];
const toolbarLayout = window.DokumentiToolbar.attach(strip, { maxRows: 3, moreLabel: () => t('toolbar.more') });

// The Treatment tab is the view switch: selecting it shows the Treatment view, any other tab the script (fromMode: called
// by setMode, which has switched already). The tab before Treatment is remembered for ⇧⌘T back to the script.
function selectGroup(name, { focusTab = false, fromMode = false } = {}) {
  if (name === 'treatment' && ui.group !== 'treatment') ui.prevGroup = ui.group;
  ui.group = name;
  closePopover();
  toolbarLayout.closeMore();
  // every group to its place (out of the strip, out of More), then the selected tab's in order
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
  // the tabs scroll sideways when the row is narrow: keep the selected one in view (without scrolling the page)
  const on = tabs.find(x => x.dataset.group === name);
  if (on && grouptabs.scrollWidth > grouptabs.clientWidth) {
    const l = on.offsetLeft - grouptabs.offsetLeft, r = l + on.offsetWidth;
    if (l < grouptabs.scrollLeft) grouptabs.scrollLeft = l;
    else if (r > grouptabs.scrollLeft + grouptabs.clientWidth) grouptabs.scrollLeft = r - grouptabs.clientWidth;
  }
  fitAiStatus();
  if (fromMode || !ready) return;
  const want = name === 'treatment' ? 'treatment' : 'script';
  if (ui.mode !== want) { const usageId = want === 'treatment' ? 'tabTreatment' : 'tabScript'; track(USAGE[usageId]); setMode(want, { focus: !focusTab }); }
}
for (const tab of tabs) {
  tab.addEventListener('mousedown', e => e.preventDefault());
  tab.addEventListener('click', () => { selectGroup(tab.dataset.group); focusEditor(); });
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

// The file menu: the File button's dropdown (shared generated/filemenu.js). Every action of the old file panel (New,
// Open, Save, Save As, Print, Export as PDF, Settings) plus the native File menu's treatment print / export; shortcuts in
// macOS glyphs (Windows: Ctrl+…). Open… also imports Final Draft (.fdx); Save As… exports it (by extension).
const FILE_MENU = [
  { id: 'new', icon: 'new', labelKey: 'menu.file.new', shortcut: '⌘N' },
  { id: 'open', icon: 'open', labelKey: 'menu.file.open', shortcut: '⌘O' },
  { id: 'save', icon: 'save', labelKey: 'menu.file.save', shortcut: '⌘S' },
  { id: 'saveAs', icon: 'save-as', labelKey: 'menu.file.saveAs', shortcut: '⇧⌘S' },
  { id: 'print', icon: 'print', labelKey: 'menu.file.print', shortcut: '⌘P', separatorBefore: true },
  { id: 'exportPdf', icon: 'export-pdf', labelKey: 'menu.file.exportPdf', shortcut: '⇧⌘E' },
  { id: 'printTreatment', icon: 'print', labelKey: 'menu.file.printTreatment' },
  { id: 'exportTreatmentPdf', icon: 'export-pdf', labelKey: 'filemenu.exportTreatmentPdf' },
  { id: 'settings', icon: 'settings', labelKey: 'menu.app.settings', shortcut: '⌘,', separatorBefore: true },
];
// New / Open go to main (they open a window); everything else is the renderer's own command
function fileCommand(cmd) {
  if (cmd === 'new' || cmd === 'open') return api.invoke('file', cmd); // counted in main.js
  return command(cmd);
}
const fileMenu = window.DokumentiFileMenu.attach($('filebtn'), {
  items: FILE_MENU, t: k => t(k), shortcutLabel: k => shortcuts.label(k, PLATFORM),
  onSelect: id => { Promise.resolve(fileCommand(id)).catch(err => console.error('[skripta] file menu: ' + describe(err))); },
});
$('filebtn').addEventListener('mousedown', () => closePopover());

function applyLabels() {
  document.documentElement.lang = i18n.getLanguage();
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel));
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  // shortcut hints are written with macOS glyphs; Windows shows Ctrl+…
  for (const el of document.querySelectorAll('kbd')) { if (!el.dataset.mac) el.dataset.mac = el.textContent; el.textContent = shortcuts.label(el.dataset.mac, PLATFORM); }
  document.documentElement.style.setProperty('--pb-label', JSON.stringify(t('pb.label')));
  renderSettings();
  renderAiBar();
  updateStatus();
  updateFindCount();
  renderNavigator(true);
  closePopover();
  toolbarLayout.refresh();
  if (fileMenu.isOpen) fileMenu.refresh(); // an open file menu switches language live
}

function eighths(n) {
  const whole = Math.floor(n / 8), rest = n % 8;
  if (!rest) return String(whole);
  return (whole ? whole + ' ' : '') + rest + '/8';
}

// ------------------------------------------------------------------ treatment view and scene summaries

const treatment = createTreatment({
  root: $('treatment'), getView: () => view, t,
  lengths: () => new Map(sceneInfo.map(s => [s.blockIndex, eighths(s.lengthEighths)])),
  numbers: () => new Map(sceneInfo.map(s => [s.blockIndex, s.number])),
  moveScene: (from, to) => moveScene(from, to),
  jump: (index) => { setMode('script'); goToBlock(index); },
  undo: () => run(undo), redo: () => run(redo),
  isMod: e => shortcuts.isMod(e, PLATFORM),
  ai: {
    status: pos => aiSuggest.statusAt(pos),
    tip: () => aiTip(t('ai.suggestTip')),
    suggest: k => { track(USAGE['aiSuggestSummary']); return runAi(() => aiSuggest.suggest([k])); },
  },
});

// ------------------------------------------------------------------ AI summaries (opt-in; ./ai-suggest.js)

const aiSuggest = createAiSuggest({
  getView: () => view, t, invoke: (...a) => api.invoke(...a),
  enabled: () => settings.ai,
  askConsent: () => askAiConsent(),
  alert: (message, detail) => api.invoke('alert', message, detail),
  onChange: () => { renderAiBar(); if (ui.mode === 'treatment') treatment.refreshAi(); },
});
const runAi = fn => Promise.resolve(fn()).catch(e => console.error('[skripta] AI suggestion failed: ' + describe(e)));

// "38 of 50 left today" after the first answer of the day's allowance
function aiTip(base) {
  const p = aiSuggest.progress();
  return p.limit != null && p.remaining != null ? base + '\n' + t('ai.remaining', { n: p.remaining, m: p.limit }) : base;
}

// The Treatment tab's AI group: "Suggest summary" (current scene), "Suggest scene summaries" (disabled while a run is
// on), then while it runs "12 of 40 scenes · 38 of 50 suggestions left today" (while it waits for the service's burst
// limit: "Waiting for the AI service, then continuing…" first) and Cancel; the allowance also in the
// buttons' tooltips. preview (smoke only): show that line with the given text as if a run were on.
let aiPreview = null;
function renderAiBar() {
  const p = aiSuggest.progress();
  const busy = p.busy || aiPreview !== null;
  const all = $('btn-tr-suggest-all');
  if (!all) return;
  all.disabled = p.busy;
  const tip = $('tip-btn-tr-suggest-all');
  let extra = tip.querySelector('.tip-extra');
  if (!extra) { extra = document.createElement('span'); extra.className = 'tip-extra'; tip.querySelector('[data-i18n]').after(extra); }
  extra.textContent = p.limit != null && p.remaining != null ? t('ai.remaining', { n: p.remaining, m: p.limit }) : '';
  const parts = [];
  if (p.busy && p.paused) parts.push(t('ai.waiting'));
  if (p.busy) parts.push(p.total > 1 ? t('ai.progress', { n: p.done, m: p.total }) : t('ai.status.pending'));
  if (p.busy && p.limit != null && p.remaining != null) parts.push(t('ai.remaining', { n: p.remaining, m: p.limit }));
  // The line shows only the count (it has just the button's width); the daily allowance is in its tooltip.
  const text = aiPreview !== null ? aiPreview : (parts[0] || '');
  const out = $('tr-ai-progress');
  if (out.textContent !== text) out.textContent = text;
  out.title = aiPreview !== null ? aiPreview : parts.join(' · ');
  $('tr-ai-run').hidden = !busy;
  all.parentElement.style.visibility = busy ? 'hidden' : ''; // its place stays (the layout measures it)
  fitAiStatus();
}

// The run line takes no room in the strip's layout (absolutely placed, see style.css): exactly the box of "Suggest
// scene summaries" (Export follows right after it); the text ends in an ellipsis when it is longer, Cancel always shows.
function fitAiStatus() {
  const st = $('tr-ai-run');
  if (!st || st.hidden || !st.isConnected || !strip.contains(st)) return;
  const place = $('btn-tr-suggest-all').parentElement;
  st.style.left = place.offsetLeft + 'px';
  st.style.width = place.offsetWidth + 'px';
}
new ResizeObserver(() => fitAiStatus()).observe(strip);
window.addEventListener('resize', () => fitAiStatus());

// The scenes (scene order) a suggest command works on: 'one' the current scene (the focused card in the Treatment
// view, else the caret's), 'all' every scene without a summary. Both show the Treatment view, where the answers land.
function aiScenes(which) {
  const sums = summariesMod.sceneSummaries(view.state.doc);
  if (which === 'all') return sums.map((s, k) => (s.paragraphs.some(x => x.trim()) ? -1 : k)).filter(k => k >= 0);
  const card = document.activeElement && document.activeElement.closest && document.activeElement.closest('#treatment .tr-card');
  const k = ui.mode === 'treatment' && card ? Number(card.dataset.scene) : caretScene();
  return k >= 0 && k < sums.length ? [k] : [];
}
async function aiCommand(which) {
  if (!view) return 0;
  const ks = aiScenes(which);
  if (ui.mode !== 'treatment') setMode('treatment');
  if (which === 'one' && ks.length) treatment.focusCard(ks[0], 'summary', true);
  return aiSuggest.suggest(ks);
}

// The first suggestion while AI suggestions are off: what is sent where, Enable / Cancel. true when turned on.
const aiConsentModal = modal('ai-consent', { onClose: () => { if (aiConsentResolve) { aiConsentResolve(false); aiConsentResolve = null; } } });
let aiConsentResolve = null;
function askAiConsent() {
  if (aiConsentResolve) aiConsentResolve(false);
  return new Promise((resolve) => {
    aiConsentResolve = resolve;
    aiConsentModal.open();
    $('ai-consent').querySelector('button[type=submit]').focus();
  });
}
$('ai-consent').querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const resolve = aiConsentResolve;
  aiConsentResolve = null;
  aiConsentModal.close();
  let on = false;
  try { on = !!(await api.invoke('ai:set-enabled', true)).enabled; } catch (err) { console.error('[skripta] AI enable failed: ' + describe(err)); }
  settings.ai = on;
  if (resolve) resolve(on);
});

// Script | Treatment (per window, not stored in the file). The Treatment tab is selected while the Treatment view is
// on; leaving it returns to the tab before (Home if none). focus false: keep the focus where it is (arrow keys on the tabs).
function setMode(mode, { focus = true } = {}) {
  if (mode !== 'script' && mode !== 'treatment') return;
  const changed = ui.mode !== mode;
  ui.mode = mode;
  $('desk').hidden = mode !== 'script';
  $('treatment').hidden = mode !== 'treatment';
  $('treatment-wrap').hidden = mode !== 'treatment';
  document.body.classList.toggle('treatment-mode', mode === 'treatment');
  if (mode === 'treatment') {
    treatment.render();
    if (changed && focus && !treatment.focusCard(Math.max(0, caretScene()), 'heading')) { const add = $('treatment').querySelector('.tr-add'); if (add) add.focus(); }
    if (ui.group !== 'treatment') selectGroup('treatment', { fromMode: true });
  } else {
    if (ui.group === 'treatment') selectGroup(ui.prevGroup && ui.prevGroup !== 'treatment' ? ui.prevGroup : 'home', { fromMode: true });
    if (changed) {
      if (focus) focusEditor();
      if (view && view.__pages) view.__pages.remeasure();
    }
  }
  updateStatus();
  refreshPressed();
  api.invoke('ui:mode', mode);
}

// Scene summary (⌥⌘S): edit the current scene's summary in the Scenes panel (the script never shows
// summaries); in the Treatment view, its card's summary.
function addSummary() {
  if (!view) return false;
  const idx = caretIndex();
  const sums = summariesMod.sceneSummaries(view.state.doc);
  let k = -1;
  sums.forEach((s, i) => { if (s.index <= idx) k = i; });
  if (k < 0) return false;
  if (ui.mode === 'treatment') return treatment.focusCard(k, 'summary', true);
  if (!ui.navigator) setNavigator(true);
  selectNavTab('scenes');
  renderNavigator(true, () => {
    const li = $('nav-scenes').querySelector(`li.scene[data-scene="${k}"]`);
    const syn = li && li.querySelector('.syn');
    if (syn) { li.scrollIntoView({ block: 'nearest' }); editNavSummary(syn); }
  });
  return true;
}

// ------------------------------------------------------------------ title page sheet above page 1

// The same layout as the PDF title page (print.js titleSheet), redrawn when the title page, the paper or the
// language changes. Not part of the script's text or its pagination. A click (or Enter/Space) edits it.
function renderTitleSheet() {
  const host = $('title-sheet');
  host.hidden = !settings.showTitlePage;
  if (!settings.showTitlePage) return;
  const paper = layout.PAPER[settings.paper] || layout.PAPER.letter;
  const s = printMod.titleSheet(titlePage, paper, t('tp.writtenBy'), v => t('tp.versionN', { v }));
  if (!printMod.hasTitle(titlePage)) {
    const ph = document.createElement('div');
    ph.className = 'tp-placeholder';
    ph.textContent = t('tp.placeholder');
    s.append(ph);
  }
  host.replaceChildren(s);
  host.setAttribute('aria-label', t('tp.title'));
}
$('title-sheet').addEventListener('click', () => openTitlePage());
$('title-sheet').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTitlePage(); } });

// ------------------------------------------------------------------ navigator

let navTimer = null;
let navScenes = [];
function renderNavigator(now, then) {
  if (!ui.navigator || !view) return;
  if ($('nav-scenes').querySelector('textarea')) return; // a summary is being edited there
  clearTimeout(navTimer);
  navTimer = setTimeout(() => {
    if ($('nav-scenes').querySelector('textarea')) return;
    const live = summariesMod.sceneSummaries(view.state.doc); // summaries and positions as they are now
    const doc = { titlePage, blocks: lastBlocks };
    navScenes = sceneInfo;
    const list = $('nav-scenes');
    list.replaceChildren();
    if (!navScenes.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = t('nav.empty'); list.append(li); }
    navScenes.forEach((s, i) => {
      const li = document.createElement('li');
      li.className = 'scene';
      li.draggable = true;
      li.dataset.scene = String(i);
      li.setAttribute('role', 'option');
      const num = document.createElement('span'); num.className = 'num'; num.textContent = s.number;
      const head = document.createElement('span'); head.className = 'heading'; head.textContent = s.heading.toLocaleUpperCase() || '—';
      const len = document.createElement('span'); len.className = 'len'; len.textContent = eighths(s.lengthEighths);
      li.append(num, head, len);
      // the summary (first two lines; click to edit), or an "Add summary" line (on hover, for the current scene)
      const sum = live[i] ? live[i].paragraphs.join('\n') : s.summary;
      const syn = document.createElement('span');
      syn.className = sum ? 'syn' : 'syn add';
      syn.textContent = sum || t('nav.addSummary');
      syn.title = t('nav.editSummary');
      li.append(syn);
      li.title = t('nav.dragHint');
      list.append(li);
    });
    const chars = stats.characters(doc);
    const cl = $('nav-characters');
    cl.replaceChildren();
    if (!chars.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = t('nav.noCharacters'); cl.append(li); }
    for (const c of chars) {
      const li = document.createElement('li');
      li.className = 'character';
      li.dataset.name = c.name;
      const n = document.createElement('span'); n.className = 'heading'; n.textContent = c.name;
      const k = document.createElement('span'); k.className = 'len'; k.textContent = String(c.speeches);
      li.append(n, k);
      li.title = t(c.speeches === 1 ? 'nav.speech' : 'nav.speeches', { n: c.speeches });
      cl.append(li);
    }
    highlightCurrentScene();
    if (then) then();
  }, now ? 0 : 150);
}

function highlightCurrentScene() {
  const s = caretScene();
  for (const li of $('nav-scenes').querySelectorAll('li.scene')) {
    const on = Number(li.dataset.scene) === s;
    li.classList.toggle('current', on);
    li.setAttribute('aria-selected', String(on));
  }
}

function goToBlock(index) {
  if (!view || index < 0 || index >= view.state.doc.childCount) return;
  const starts = convert.blockStarts(view.state.doc);
  const node = view.state.doc.child(index);
  const pos = starts[index] + (node.isTextblock ? 1 : 0);
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))));
  view.focus();
  const dom = view.nodeDOM(starts[index]);
  if (dom && dom.scrollIntoView) dom.scrollIntoView({ block: 'center' });
}

// Moves scene `from` (with everything up to the next scene) before scene `to` (to = count: to the end).
// One transaction, so one undo step.
function moveScene(from, to) {
  if (!view || from === to || from + 1 === to) return false;
  const doc = view.state.doc;
  const heads = [];
  doc.forEach((node, offset) => { if (node.type.name === 'scene') heads.push(offset); });
  if (from < 0 || from >= heads.length || to < 0 || to > heads.length) return false;
  const start = heads[from];
  const end = from + 1 < heads.length ? heads[from + 1] : doc.content.size;
  const target = to < heads.length ? heads[to] : doc.content.size;
  const slice = doc.slice(start, end);
  const tr = view.state.tr.delete(start, end);
  const at = tr.mapping.map(target, target === end ? 1 : -1);
  tr.insert(at, slice.content);
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
  view.dispatch(closeHistory(tr).setMeta('layoutNow', true).scrollIntoView()); // its own undo step
  return true;
}

// Navigator: a click on a scene's summary edits the whole summary in place (Esc cancels, blur or ⌘↩ commits).
function editNavSummary(syn) {
  const li = syn.closest('li.scene');
  if (!view) return null;
  const found = summariesMod.sceneSummaries(view.state.doc)[Number(li.dataset.scene)];
  if (!found) return null;
  const s = { blockIndex: found.index };
  const ta = document.createElement('textarea');
  ta.className = 'nav-edit dk-input';
  ta.placeholder = t('tr.summaryPlaceholder');
  ta.value = found.paragraphs.join('\n\n');
  li.draggable = false;
  syn.replaceWith(ta);
  ta.style.height = Math.max(64, ta.scrollHeight + 4) + 'px';
  ta.focus();
  ta.scrollIntoView({ block: 'nearest' });
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    ta.remove();
    if (commit) { const tr = summariesMod.setSummaryTr(view.state.tr, s.blockIndex, ta.value); if (tr.docChanged) view.dispatch(tr); }
    renderNavigator(true);
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); focusEditor(); }
    else if (e.key === 'Enter' && shortcuts.isMod(e, PLATFORM)) { e.preventDefault(); finish(true); focusEditor(); }
  });
  ta.addEventListener('blur', () => finish(true));
  return ta;
}

function setNavigator(on) {
  ui.navigator = on;
  $('navigator').hidden = !on;
  fitDesk();
  if (on) renderNavigator(true);
  refreshPressed();
  api.invoke('ui:navigator', on);
}

function selectNavTab(name) {
  ui.navTab = name;
  for (const b of document.querySelectorAll('#navigator [data-nav]')) {
    const on = b.dataset.nav === name;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('nav-scenes').hidden = name !== 'scenes';
  $('nav-characters').hidden = name !== 'characters';
}
for (const b of document.querySelectorAll('#navigator [data-nav]')) {
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', () => selectNavTab(b.dataset.nav));
}
$('nav-close').addEventListener('mousedown', e => e.preventDefault());
$('nav-close').addEventListener('click', () => { setNavigator(false); focusEditor(); });

$('nav-scenes').addEventListener('click', (e) => {
  if (e.target.closest('textarea')) return;
  const syn = e.target.closest('.syn');
  if (syn) { editNavSummary(syn); return; }
  const li = e.target.closest('li.scene');
  if (!li) return;
  const index = navScenes[Number(li.dataset.scene)].blockIndex;
  if (ui.mode === 'treatment') treatment.focusCard(Number(li.dataset.scene), 'heading');
  else goToBlock(index);
});
$('nav-characters').addEventListener('click', (e) => {
  const li = e.target.closest('li.character');
  if (!li || !view) return;
  // the next cue of this character after the caret (wrapping around)
  const doc = view.state.doc;
  const idx = caretIndex();
  const n = doc.childCount;
  for (let k = 1; k <= n; k++) {
    const i = (idx + k) % n;
    const node = doc.child(i);
    if (node.type.name === 'character' && stats.characterName(node.textContent) === li.dataset.name) { setMode('script'); goToBlock(i); return; }
  }
});
let dragFrom = null;
$('nav-scenes').addEventListener('dragstart', (e) => {
  const li = e.target.closest('li.scene');
  if (!li) return;
  dragFrom = Number(li.dataset.scene);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(dragFrom));
  li.classList.add('dragging');
});
const dropTarget = (e) => {
  const li = e.target.closest('li.scene');
  if (!li) return { index: navScenes.length, li: null, after: true };
  const r = li.getBoundingClientRect();
  const after = e.clientY > r.top + r.height / 2;
  return { index: Number(li.dataset.scene) + (after ? 1 : 0), li, after };
};
const clearDropMarks = () => { for (const li of $('nav-scenes').querySelectorAll('.drop-before, .drop-after, .dragging')) li.classList.remove('drop-before', 'drop-after', 'dragging'); };
$('nav-scenes').addEventListener('dragover', (e) => {
  if (dragFrom === null) return;
  e.preventDefault();
  for (const li of $('nav-scenes').querySelectorAll('.drop-before, .drop-after')) li.classList.remove('drop-before', 'drop-after');
  const d = dropTarget(e);
  if (d.li) d.li.classList.add(d.after ? 'drop-after' : 'drop-before');
});
$('nav-scenes').addEventListener('drop', (e) => {
  if (dragFrom === null) return;
  e.preventDefault();
  const d = dropTarget(e);
  const from = dragFrom;
  dragFrom = null;
  clearDropMarks();
  moveScene(from, d.index);
});
$('nav-scenes').addEventListener('dragend', () => { dragFrom = null; clearDropMarks(); });

// ------------------------------------------------------------------ find and replace

const findbar = $('findbar');
const findInput = $('find-input');
const replaceInput = $('replace-input');
const findOpts = { caseSensitive: false, wholeWord: false };

function placeFindbar() { const top = Math.round($('bar').getBoundingClientRect().bottom); findbar.style.top = top + 'px'; findbar.style.setProperty('--findbar-top', top + 'px'); }
// the strip's height follows the selected tab (and the window width) without a window resize: keep the find bar below it
if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (!findbar.hidden) placeFindbar(); }).observe($('bar'));
window.addEventListener('resize', () => { if (!findbar.hidden) placeFindbar(); closePopover(); });

function openFind(withReplace) {
  if (ui.mode !== 'script') setMode('script');
  placeFindbar();
  findbar.hidden = false;
  if (withReplace !== undefined) {
    $('replace-row').hidden = !withReplace;
    $('find-toggle-replace').setAttribute('aria-pressed', String(!!withReplace));
  }
  if (view) {
    const { from, to, empty } = view.state.selection;
    const sel = empty ? '' : view.state.doc.textBetween(from, to);
    if (sel && !/\n/.test(sel) && sel.length < 100) findInput.value = sel;
  }
  findInput.focus();
  findInput.select();
  runFind();
}
function closeFind() {
  if (findbar.hidden) return;
  findbar.hidden = true;
  if (view) findMod.setQuery(view, '', findOpts);
  focusEditor();
}
function runFind() {
  if (!view) return;
  findMod.setQuery(view, findInput.value, { ...findOpts });
  updateFindCount();
}
function updateFindCount() {
  const el = $('find-count');
  if (!el || !view) return;
  const s = findMod.findState(view.state);
  if (!s || !s.query) { el.textContent = ''; $('replace-one').disabled = true; $('replace-all').disabled = true; return; }
  el.textContent = s.matches.length ? t('find.count', { i: Math.max(0, s.index) + 1, n: s.matches.length }) : t('find.none');
  $('replace-one').disabled = !s.matches.length;
  $('replace-all').disabled = !s.matches.length;
}
function findStep(dir) {
  if (!view) return;
  if (findbar.hidden || !findInput.value) { openFind(); return; }
  const s = findMod.findState(view.state);
  if (s.query !== findInput.value) runFind();
  else findMod.step(view, dir);
  updateFindCount();
}
let findTimer = null;
findInput.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(runFind, 120); });
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
replaceInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
const noFocusSteal = el => el.addEventListener('mousedown', e => e.preventDefault());
for (const id of ['find-prev', 'find-next', 'find-case', 'find-word', 'find-toggle-replace', 'find-close']) noFocusSteal($(id));
$('find-prev').addEventListener('click', () => findStep(-1));
$('find-next').addEventListener('click', () => findStep(1));
$('find-case').addEventListener('click', () => { findOpts.caseSensitive = !findOpts.caseSensitive; $('find-case').setAttribute('aria-pressed', String(findOpts.caseSensitive)); runFind(); });
$('find-word').addEventListener('click', () => { findOpts.wholeWord = !findOpts.wholeWord; $('find-word').setAttribute('aria-pressed', String(findOpts.wholeWord)); runFind(); });
$('find-toggle-replace').addEventListener('click', () => {
  const show = $('replace-row').hidden;
  $('replace-row').hidden = !show;
  $('find-toggle-replace').setAttribute('aria-pressed', String(show));
  (show ? replaceInput : findInput).focus();
});
$('find-close').addEventListener('click', closeFind);
function replaceOne() {
  if (!view || !findInput.value) return 0;
  const s = findMod.findState(view.state);
  if (s.query !== findInput.value) runFind();
  findMod.replaceOne(view, replaceInput.value);
  updateFindCount();
  return 1;
}
function replaceAll() {
  if (!view || !findInput.value) return 0;
  const s = findMod.findState(view.state);
  if (s.query !== findInput.value) runFind();
  const n = findMod.replaceAll(view, replaceInput.value);
  updateFindCount();
  return n;
}
$('replace-one').addEventListener('click', () => replaceOne());
$('replace-all').addEventListener('click', () => replaceAll());

// ------------------------------------------------------------------ status bar: zoom

const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
function setZoom(value) {
  ui.zoom = Math.max(50, Math.min(200, Math.round(value)));
  $('treatment-wrap').style.zoom = String(ui.zoom / 100); // the cards reflow to the window's width
  fitDesk(true);
  updateStatus();
}

// The page and the scene panel in the window (shared/desk-fit.js): the panel floats over the desk when it and the whole
// page don't fit side by side, and the page is scaled down when it is wider than its room. Runs on every change of the
// workspace's size (window, strip height), the panel, the zoom and the paper.
let pageScale = 1; // the sheet's CSS zoom: the chosen zoom × the fit
function fitDesk(remeasure = false) {
  const ws = $('workspace'), nav = $('navigator'), ed = $('editor');
  const cs = !nav.hidden && getComputedStyle(nav);
  const panel = cs ? nav.offsetWidth + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight) : 0;
  const paper = layout.PAPER[settings.paper] || layout.PAPER.letter;
  const r = deskFit({ workspace: ws.clientWidth, panel, scrollbar: ed.offsetWidth - ed.clientWidth, pageIn: paper.width, zoom: ui.zoom / 100 });
  ws.classList.toggle('nav-overlay', r.overlay);
  $('desk').style.setProperty('--desk-shift', r.shift + 'px');
  // the Treatment view beside the floating panel (its own zoom scales the padding: divided out here)
  $('treatment-wrap').style.setProperty('--tr-inset', (r.inset / (ui.zoom / 100)) + 'px');
  const changed = Math.abs(r.scale - pageScale) > 1e-6;
  pageScale = r.scale;
  $('sheet').style.zoom = String(pageScale);
  $('title-sheet').style.zoom = String(pageScale);
  if ((changed || remeasure) && view && view.__pages) view.__pages.remeasure();
}
if (typeof ResizeObserver === 'function') { // the workspace's size; the editor's also changes when its scrollbar comes or goes
  const ro = new ResizeObserver(() => fitDesk());
  ro.observe($('workspace'));
  ro.observe($('editor'));
}
function zoomStep(dir) {
  const cur = ui.zoom;
  const next = dir > 0 ? ZOOM_STEPS.find(z => z > cur + 0.5) : [...ZOOM_STEPS].reverse().find(z => z < cur - 0.5);
  setZoom(next || cur);
}
for (const id of ['zoom-in', 'zoom-out', 'zoom-value']) noFocusSteal($(id));
$('zoom-in').addEventListener('click', () => { zoomStep(1); focusEditor(); });
$('zoom-out').addEventListener('click', () => { zoomStep(-1); focusEditor(); });
$('zoom-value').addEventListener('click', () => { setZoom(100); focusEditor(); });
$('zoom-range').addEventListener('input', e => setZoom(Number(e.target.value)));
$('zoom-range').addEventListener('change', focusEditor);

// ------------------------------------------------------------------ modals

function modal(id, { onClose } = {}) {
  const el = $(id);
  const close = () => { el.hidden = true; if (onClose) onClose(); focusEditor(); };
  el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  el.addEventListener('mousedown', e => { if (e.target === el) close(); });
  for (const b of el.querySelectorAll('button.cancel')) b.addEventListener('click', close);
  return { el, close, open: () => { el.hidden = false; } };
}

// settings
const settingsModal = modal('settings');
let diagSection = null;
let updSection = null; // the shared Updates block (generated/update-settings.js), mounted once
function renderSettings() {
  const sel = $('set-language');
  if (!sel.options.length) for (const l of i18n.LANGUAGES) sel.add(new Option(l.name, l.code));
  sel.value = i18n.getLanguage();
  const paper = $('set-paper');
  paper.replaceChildren();
  for (const k of ['letter', 'a4']) paper.add(new Option(`${t('page.paper.' + k)} (${t('page.paper.' + k + '.size')})`, k));
  paper.value = settings.paper;
  const diag = $('settings-diagnostics');
  if (support && diag) { if (diagSection) diagSection.refresh(); else diagSection = support.mountDiagnostics(diag, api.invoke); }
  const upd = $('settings-updates');
  if (window.DokumentiUpdate && upd) { if (updSection) updSection.refresh(); else updSection = window.DokumentiUpdate.mountUpdates(upd, api.invoke); }
  renderAiSettings();
}

// Settings "AI suggestions" (off by default), styled like the shared Diagnostics section beside it
function renderAiSettings() {
  const host = $('settings-ai');
  if (!host.firstChild) {
    const sec = document.createElement('section');
    sec.className = 'dk-diag';
    sec.setAttribute('aria-labelledby', 'set-ai-heading');
    const h = document.createElement('h3'); h.id = 'set-ai-heading';
    const label = document.createElement('label'); label.className = 'dk-diag__switch';
    const box = document.createElement('input'); box.type = 'checkbox'; box.id = 'set-ai'; box.setAttribute('role', 'switch');
    const text = document.createElement('span');
    label.append(box, text);
    const hint = document.createElement('p'); hint.className = 'dk-diag__hint';
    sec.append(h, label, hint);
    host.append(sec);
    box.addEventListener('change', async () => {
      try { settings.ai = !!(await api.invoke('ai:set-enabled', box.checked)).enabled; } catch (e) { console.error('[skripta] AI setting failed: ' + describe(e)); }
      box.checked = settings.ai;
    });
  }
  host.querySelector('h3').textContent = t('ai.settings.heading');
  host.querySelector('label span').textContent = t('ai.settings.switch');
  host.querySelector('p').textContent = t('ai.settings.hint');
  $('set-ai').checked = settings.ai;
}
function openSettings() { renderSettings(); settingsModal.open(); $('set-language').focus(); }
$('set-language').addEventListener('change', e => api.invoke('settings:set', { language: e.target.value }));
$('set-paper').addEventListener('change', e => api.invoke('settings:set', { paper: e.target.value }));
$('settings').querySelector('button.done').addEventListener('click', settingsModal.close);

// title page
const tpModal = modal('titlepage');
function openTitlePage() {
  for (const input of $('titlepage').querySelectorAll('[data-key]')) input.value = titlePage[input.dataset.key] || '';
  tpModal.open();
  $('tp-f-title').focus();
}
$('titlepage').querySelector('form').addEventListener('submit', (e) => {
  e.preventDefault();
  let changed = false;
  for (const input of $('titlepage').querySelectorAll('[data-key]')) {
    const v = input.value;
    if ((titlePage[input.dataset.key] || '') !== v) { titlePage[input.dataset.key] = v; changed = true; }
  }
  if (changed) { refreshDirty(); renderTitleSheet(); }
  tpModal.close();
});

// statistics
const stModal = modal('statistics');
function statistics() {
  const doc = currentDoc(false);
  const pag = pagination || paginateLib.paginate(doc, { paper: settings.paper });
  const c = stats.counts(doc);
  const chars = stats.characters(doc);
  const ie = { int: 0, ext: 0, both: 0, other: 0 };
  const dn = { day: 0, night: 0, other: 0 };
  const DAY = /(?<!\p{L})(DAY|MORNING|AFTERNOON|DAWN|NOON|DAN|JUTRO|POPODNE|ZORA|PODNE)(?!\p{L})/u;
  const NIGHT = /(?<!\p{L})(NIGHT|EVENING|DUSK|MIDNIGHT|NOĆ|VEČE|VEČER|SUMRAK|PONOĆ)(?!\p{L})/u;
  for (const b of doc.blocks) {
    if (b.type !== 'scene') continue;
    const h = stats.parseHeading(model.blockText(b));
    const p = h.prefix.replace(/\.$/, '');
    if (/^(INT\.?\/EXT|EXT\.?\/INT|I\/E|E\/I)/.test(h.prefix)) ie.both++;
    else if (p === 'INT') ie.int++;
    else if (p === 'EXT' || p === 'EST') ie.ext++;
    else ie.other++;
    if (DAY.test(h.time)) dn.day++;
    else if (NIGHT.test(h.time)) dn.night++;
    else dn.other++;
  }
  const withSummary = stats.scenes(doc, pag).filter(s => s.summary).length;
  return { pages: pag.pageCount, scenes: c.scenes, words: c.words, minutes: pag.pageCount, characters: chars, intExt: ie, dayNight: dn, withSummary };
}
const fmt = n => Number(n).toLocaleString(i18n.getLanguage() === 'bs' ? 'bs-BA' : 'en-US');
function openStatistics() {
  const s = statistics();
  const body = $('st-body');
  body.replaceChildren();
  const dl = document.createElement('dl');
  const row = (k, v) => { const dt = document.createElement('dt'); dt.textContent = t(k); const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); };
  row('st.pages', fmt(s.pages));
  row('st.scenes', fmt(s.scenes));
  row('st.withSummary', t('st.nOfM', { n: fmt(s.withSummary), m: fmt(s.scenes) }));
  row('st.words', fmt(s.words));
  row('st.runtime', t('st.minutes', { n: fmt(s.minutes) }));
  body.append(dl);
  const hint = document.createElement('p'); hint.className = 'hint'; hint.textContent = t('st.runtimeHint'); body.append(hint);
  const split = document.createElement('div'); split.className = 'st-split';
  const mini = (titleKey, rows) => {
    const box = document.createElement('div');
    const h = document.createElement('h3'); h.textContent = t(titleKey); box.append(h);
    const d = document.createElement('dl');
    for (const [k, v] of rows) { const dt = document.createElement('dt'); dt.textContent = t(k); const dd = document.createElement('dd'); dd.textContent = fmt(v); d.append(dt, dd); }
    box.append(d);
    return box;
  };
  split.append(
    mini('st.intExt', [['st.int', s.intExt.int], ['st.ext', s.intExt.ext], ['st.intExtBoth', s.intExt.both], ['st.other', s.intExt.other]]),
    mini('st.dayNight', [['st.day', s.dayNight.day], ['st.night', s.dayNight.night], ['st.other', s.dayNight.other]]),
  );
  body.append(split);
  const h = document.createElement('h3'); h.textContent = t('st.characters'); body.append(h);
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const k of ['st.character', 'st.speeches', 'st.words', 'st.scenesCol']) { const th = document.createElement('th'); th.textContent = t(k); head.append(th); }
  const tb = table.createTBody();
  for (const c of s.characters) {
    const r = tb.insertRow();
    r.insertCell().textContent = c.name;
    r.insertCell().textContent = fmt(c.speeches);
    r.insertCell().textContent = fmt(c.words);
    r.insertCell().textContent = fmt(c.scenes);
  }
  const wrap = document.createElement('div'); wrap.className = 'st-table'; wrap.append(table);
  body.append(wrap);
  stModal.open();
  $('statistics').querySelector('button.done').focus();
  return s;
}
$('statistics').querySelector('button.done').addEventListener('click', stModal.close);

// rename character
const rnModal = modal('rename');
function openRename() {
  if (!view) return;
  const chars = stats.characters(currentDoc(false));
  const sel = $('rn-from');
  sel.replaceChildren();
  for (const c of chars) sel.add(new Option(c.name, c.name));
  const cur = flow.currentBlock(view.state);
  if (cur) {
    const sp = flow.speechAt(view.state.doc, cur.index);
    if (sp) sel.value = stats.characterName(view.state.doc.child(sp.charIndex).textContent);
  }
  $('rn-to').value = '';
  rnModal.open();
  $('rn-to').focus();
}

// Renames a character: its cues (keeping extensions such as (V.O.)) and the name as a whole word in the
// other elements (all caps stays all caps, otherwise capitalised). One undo step. Returns the change count.
function renameCharacter(from, to) {
  if (!view || !from || !to || from === to) return 0;
  const doc = view.state.doc;
  const tr = view.state.tr;
  const name = from.toLocaleUpperCase();
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu');
  const cap = s => s.charAt(0).toLocaleUpperCase() + s.slice(1).toLocaleLowerCase();
  const edits = [];
  doc.forEach((node, offset) => {
    if (!node.isTextblock) return;
    const text = node.textContent;
    if (node.type.name === 'character') {
      if (stats.characterName(text) !== name) return;
      const m = re.exec(text); re.lastIndex = 0;
      if (m) edits.push({ from: offset + 1 + m.index, to: offset + 1 + m.index + m[0].length, text: to.toLocaleUpperCase() });
      return;
    }
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      const upperCase = m[0] === m[0].toLocaleUpperCase();
      edits.push({ from: offset + 1 + m.index, to: offset + 1 + m.index + m[0].length, text: upperCase ? to.toLocaleUpperCase() : cap(to) });
    }
  });
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    tr.replaceWith(e.from, e.to, schema.text(e.text, doc.resolve(e.from + 1).marks()));
  }
  if (edits.length) view.dispatch(tr);
  return edits.length;
}
$('rename').querySelector('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const from = $('rn-from').value, to = $('rn-to').value.trim();
  rnModal.close();
  if (from && to) renameCharacter(from, to);
});

// ------------------------------------------------------------------ settings


async function applySettings(s) {
  const langChanged = s.language && s.language !== i18n.getLanguage();
  const layoutChanged = s.paper !== settings.paper;
  Object.assign(settings, { language: s.language || settings.language, paper: s.paper === 'a4' ? 'a4' : 'letter', spelling: s.spelling !== false, showTitlePage: s.showTitlePage !== false, ai: !!(s.ai && s.ai.enabled) });
  renderTitleSheet();
  if (langChanged) { i18n.setLanguage(settings.language); applyLabels(); if (ui.mode === 'treatment') treatment.render(); }
  if (view) view.dom.setAttribute('spellcheck', String(settings.spelling));
  if (layoutChanged) {
    applyGeometry();
    if (view && view.__pages) view.__pages.schedule(true);
  }
  renderSettings();
  refreshPressed();
}

// ------------------------------------------------------------------ commands (menu, shortcuts, buttons)

async function command(cmd) {
  track(USAGE[cmd]);
  if (cmd.startsWith('el:')) { if (ui.mode !== 'script') setMode('script'); return run(flow.setElement(cmd.slice(3))); }
  switch (cmd) {
    case 'save': return save(false);
    case 'saveAs': return save(true);
    case 'print': return printDoc('print');
    case 'exportPdf': return printDoc('pdf');
    case 'printTreatment': return printDoc('print', 'treatment');
    case 'exportTreatmentPdf': return printDoc('pdf', 'treatment');
    case 'toggleTreatment': return setMode(ui.mode === 'treatment' ? 'script' : 'treatment');
    case 'modeScript': return setMode('script');
    case 'modeTreatment': return setMode('treatment');
    case 'showTitlePage': return api.invoke('settings:set', { showTitlePage: !settings.showTitlePage });
    case 'exportTreatment': return printDoc('pdf', 'treatment');
    case 'addSummary': return addSummary();
    case 'aiSuggestSummary': return aiCommand('one');
    case 'aiSuggestAllSummaries': return aiCommand('all');
    case 'settings': return openSettings();
    case 'report': return api.invoke('support:open-feedback'); // the shared report window (support-main.js)
    case 'undo': return inTextField() ? document.execCommand('undo') : run(undo); // Edit menu: the field's own undo
    case 'redo': return inTextField() ? document.execCommand('redo') : run(redo);
    case 'bold': return run(toggleMark(schema.marks.bold));
    case 'italic': return run(toggleMark(schema.marks.italic));
    case 'underline': return run(toggleMark(schema.marks.underline));
    case 'dual': return run(flow.toggleDual);
    case 'centered': return run(flow.toggleCentered);
    case 'pageBreak': return run(flow.insertPageBreak);
    case 'note': return run(flow.insertElement(cmd));
    case 'titlePage': return openTitlePage();
    case 'find': return openFind(false);
    case 'findReplace': return openFind(true);
    case 'findNext': return findStep(1);
    case 'findPrevious': return findStep(-1);
    case 'zoomIn': return zoomStep(1);
    case 'zoomOut': return zoomStep(-1);
    case 'zoomReset': return setZoom(100);
    case 'navigator': return setNavigator(!ui.navigator);
    case 'statistics': return openStatistics();
    case 'renameCharacter': return openRename();
    case 'selectAll': if (view) view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))); return true;
    default: return undefined;
  }
}

// Shortcuts that work everywhere in the window (also from the find bar and the Treatment view): see
// src/shared/shortcuts.js windowShortcut (per platform); the editing ones are ProseMirror's keymap.
function shortcutFor(e) {
  const inEditor = !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('.ProseMirror'));
  return shortcuts.windowShortcut(e, PLATFORM, { inEditor, inField: inTextField() });
}

// Focus is in a text field with its own undo (summary editor, Treatment card fields, find/replace, dialogs), not in
// the script: undo / redo belong to that field.
function inTextField() {
  const a = document.activeElement;
  if (!a || a === document.body || !a.closest) return false;
  if (a.closest('#sheet .ProseMirror')) return false;
  if (a.closest('.modal:not([hidden])')) return true;
  if (a.matches('textarea, select, [contenteditable=""], [contenteditable="true"], .ProseMirror')) return true;
  return a.matches('input') && !/^(button|checkbox|radio|range|color|file|submit|reset|image)$/i.test(a.type || 'text');
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !popover.hidden) { e.preventDefault(); closePopover(); focusEditor(); return; }
  if (e.key === 'Escape' && !findbar.hidden && !findbar.contains(e.target)) { const ac = document.getElementById('autocomplete'); if (!ac || ac.hidden) { closeFind(); return; } }
  const cmd = shortcutFor(e);
  if (window.__skriptaTrace && (e.metaKey || e.ctrlKey)) window.__skriptaTrace.push('key ' + e.key + ' -> ' + cmd + ' @' + (document.activeElement && document.activeElement.tagName));
  if (!cmd || !ready) return;
  e.preventDefault();
  e.stopPropagation();
  Promise.resolve(command(cmd)).catch(err => console.error('[skripta] shortcut failed: ' + describe(err)));
}, true);

// Files dragged from Finder / Explorer onto the window open like File ▸ Open (main.js openPath checks them); the
// scene list's own drag and drop carries no files and is left alone.
const hasFiles = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'));
window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.stopPropagation();
  // an Array of the File objects: a FileList reaches the preload (contextBridge) as a plain, non-iterable copy
  if (window.skripta.openDropped) window.skripta.openDropped([...e.dataTransfer.files]);
}, true);

api.on('menu', (cmd) => { Promise.resolve(command(cmd)).catch(e => console.error('[skripta] menu command failed: ' + describe(e))); });
api.on('settings:changed', s => { applySettings(s).catch(e => console.error('[skripta] settings change failed: ' + describe(e))); });


// ------------------------------------------------------------------ print view (hidden window)

async function initPrintView() {
  document.body.classList.add('print-view');
  const job = info.job;
  const doc = model.normalizeDoc(job.doc);
  if (job.what === 'treatment') return initTreatmentPrint(job, doc);
  const result = paginateLib.paginate(doc, { paper: job.paper, sceneNumbers: SCENE_NUMBERS });
  const style = document.createElement('style');
  style.textContent = printMod.pageCss(job.paper);
  document.head.append(style);
  const root = $('print-root');
  root.hidden = false;
  const sheets = printMod.renderPrint(root, result, { paper: job.paper, sceneNumbers: SCENE_NUMBERS, titlePage: doc.titlePage, writtenBy: t('tp.writtenBy'), versionLabel: v => t('tp.versionN', { v }) });
  try { await document.fonts.ready; } catch (e) { /* ignore */ }
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const fontsOk = document.fonts.check('12pt "Courier Prime"');
  api.invoke('print:ready', { pages: sheets, scriptPages: result.pageCount, titlePage: printMod.hasTitle(doc.titlePage), fontsOk });
}

// The treatment: the title page with "Treatment" under the title, then the scene list (src/shared/treatment.js).
async function initTreatmentPrint(job, doc) {
  const pag = paginateLib.paginate(doc, { paper: job.paper });
  const result = treatmentLib.layoutTreatment(doc, { paper: job.paper, pagination: pag });
  const style = document.createElement('style');
  style.textContent = printMod.pageCss(job.paper);
  document.head.append(style);
  const root = $('print-root');
  root.hidden = false;
  const sheets = printMod.renderTreatment(root, result, { paper: job.paper, titlePage: doc.titlePage, writtenBy: t('tp.writtenBy'), versionLabel: v => t('tp.versionN', { v }), subtitle: t('tr.printTitle') });
  try { await document.fonts.ready; } catch (e) { /* ignore */ }
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  api.invoke('print:ready', { pages: sheets, scriptPages: result.pageCount, titlePage: true, treatment: true, fontsOk: document.fonts.check('12pt "Courier Prime"') });
}

// ------------------------------------------------------------------ start

async function init() {
  info = await api.invoke('doc:init');
  i18n.setLanguage(info.language);
  Object.assign(settings, { language: info.language, paper: info.paper === 'a4' ? 'a4' : 'letter', spelling: info.spelling !== false, showTitlePage: info.showTitlePage !== false, ai: info.ai === true });
  if (info.printView) { await initPrintView(); return; }
  ui.navigator = info.navigator !== false;
  $('navigator').hidden = !ui.navigator;
  buildGroups();
  renderAiBar();
  hydrateIcons();
  applyGeometry();
  applyLabels();
  selectGroup('home');
  let doc;
  try { doc = parseFile(info.text, info.format); } catch (e) {
    console.error('[skripta] parse failed: ' + describe(e)); // main.js refuses unreadable files before they get here
    await api.invoke('alert', t('dialog.editorFailed'), t('dialog.openError.unreadable', { name: info.name || '' }));
    doc = model.createDoc();
  }
  info.text = null;
  createEditor(doc);
  renderTitleSheet();
  try { await document.fonts.load('12pt "Courier Prime"'); } catch (e) { /* fallback font */ }
  ready = true;
  document.body.classList.add('ready');
  view.focus();
  updateStatus();
  refreshPressed();
  if (view.__pages) view.__pages.remeasure();
  if (info.mode === 'treatment') setMode('treatment');
  api.invoke('renderer:ready', { focused: view.hasFocus() || ui.mode === 'treatment', blocks: view.state.doc.childCount });
}

window.__skripta = {
  get view() { return view; },
  isDirty: () => dirty,
  // never edited: nothing to undo or redo, no title page data, not dirty (main asks before replacing an untitled window)
  isPristine: () => !!(ready && view && !dirty && undoDepth(view.state) === 0 && redoDepth(view.state) === 0 &&
    !Object.entries(titlePage || {}).some(([k, v]) => (k === 'extra' ? (v || []).length : v))),
  isReady: () => ready,
  language: () => i18n.getLanguage(),
  settings: () => ({ ...settings }),
  ui: () => ({ ...ui }),
  blocks: () => convert.fromPM(view.state.doc),
  blockTypes: () => { const out = []; view.state.doc.forEach(n => out.push(n.type.name)); return out; },
  caretType,
  caretToEnd: () => { view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).scrollIntoView()); view.focus(); return caretType(); },
  autocomplete: () => { const p = document.getElementById('autocomplete'); return p && !p.hidden ? [...p.querySelectorAll('.ac-item')].map(i => ({ text: i.textContent, selected: i.getAttribute('aria-selected') === 'true' })) : []; },
  pagination: () => (pagination ? { pageCount: pagination.pageCount, paper: pagination.paper } : null),
  pageGaps: () => [...document.querySelectorAll('#sheet .pg-gap')].map(g => ({ page: Number(g.dataset.page), top: g.getBoundingClientRect().top, fill: parseFloat(g.querySelector('.pg-fill').style.height) })),
  titlePage: () => ({ ...titlePage }),
  setTitlePage: (tp) => { Object.assign(titlePage, tp); refreshDirty(); },
  differsFromSaved: () => differsFromSaved(),
  serialize: () => serializeAll(),
  statistics,
  openStatistics,
  closeModals: () => { for (const m of document.querySelectorAll('.modal')) m.hidden = true; },
  renameCharacter,
  moveScene,
  scenes: () => navScenes.map(s => ({ heading: s.heading, number: s.number, length: eighths(s.lengthEighths), summary: s.summary })),
  goToBlock,
  caretToBlockEnd: (i) => { const st = convert.blockStarts(view.state.doc); const n = view.state.doc.child(i); view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, st[i] + 1 + n.content.size))); view.focus(); return caretType(); },
  aiStatusPreview: (text) => { aiPreview = text == null ? null : String(text); renderAiBar(); const st = $('tr-ai-run'); const o = strip.getBoundingClientRect(); const R = el => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); };
    return { shown: !st.hidden && st.getClientRects().length > 0, box: R(st), strip: R(strip), text: $('tr-ai-progress').textContent, cut: $('tr-ai-progress').scrollWidth > $('tr-ai-progress').clientWidth, title: $('tr-ai-progress').title, cancel: R($('tr-ai-cancel')), inStrip: st.getBoundingClientRect().right <= o.right + 0.5 }; },
  save, command, selectGroup, openFind, closeFind, setZoom, openSettings, setMode, addSummary, editNavSummary,
  mode: () => ui.mode,
  titleSheet: () => { const h = $('title-sheet'); return { shown: !h.hidden && !!h.offsetParent, text: h.innerText, placeholder: !!h.querySelector('.tp-placeholder'), width: Math.round(h.querySelector('.sheet') ? h.querySelector('.sheet').getBoundingClientRect().width : 0) }; },
  editTitlePage: (tp) => { openTitlePage(); for (const [k, v] of Object.entries(tp)) $('tp-f-' + k).value = v; $('titlepage').querySelector('form').requestSubmit(); },
  treatmentCards: () => [...document.querySelectorAll('#treatment .tr-card')].map(c => ({ heading: c.querySelector('.tr-heading').value, summary: c.querySelector('.tr-summary').value, focused: c.contains(document.activeElement) ? (document.activeElement.classList.contains('tr-heading') ? 'heading' : 'summary') : null,
    suggest: !c.querySelector('.tr-ai').hidden && !c.querySelector('.tr-suggest').hidden, aiStatus: c.querySelector('.tr-ai-status').textContent })),
  ai: () => ({ ...aiSuggest.progress(), entries: aiSuggest.entries(), bar: $('tr-ai-progress').textContent, cancel: !$('tr-ai-run').hidden, consent: !$('ai-consent').hidden }),
  summaries: () => summariesMod.sceneSummaries(view.state.doc).map(s => s.paragraphs),
  find: (q, opts = {}) => { Object.assign(findOpts, { caseSensitive: false, wholeWord: false }, opts); openFind(!!opts.replace); findInput.value = q; runFind(); return findMod.findState(view.state).matches.length; },
  replaceAll: (with_) => { replaceInput.value = with_; return replaceAll(); },
  repaginate: () => view.__pages.runNow(),
};

// test aid: the smoke harness's input fence (F24 is on no Mac keyboard): counts it and swallows it
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F24') return;
  window.__skriptaFence = (window.__skriptaFence || 0) + 1;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
document.addEventListener('keyup', (e) => { if (e.key === 'F24') { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

// test aid: with window.__skriptaTrace = [] (smoke harness), input events and document changes are logged
for (const type of ['keydown', 'beforeinput', 'blur', 'focus']) {
  document.addEventListener(type, (e) => { if (Array.isArray(window.__skriptaTrace)) window.__skriptaTrace.push(type + ' ' + (e.key || e.inputType || '') + ' ' + (e.data || '') + ' @' + caretType()); }, true);
}

init().catch((e) => {
  console.error('[skripta] failed to start: ' + describe(e));
  api.invoke('alert', t('dialog.editorFailed'), String(e && e.message || e));
});
