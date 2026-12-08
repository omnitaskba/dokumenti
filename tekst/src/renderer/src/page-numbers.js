// Insert ▸ Page Number on SuperDoc 1.47.2 (pinned, see README "Built on SuperDoc 1.x"). The page number is a paragraph of
// real PAGE / NUMPAGES fields (SuperDoc's `page-number` / `total-page-number` nodes) in the section's header or footer
// part; SuperDoc paints the right number on each page, updates it as pages come and go, and saves complex fields.
// What is inserted, recognised and removed is decided by ../../shared/page-numbers.js (pure, unit-tested).
//
// Surfaces used (README "ProseMirror-level couplings"):
// - the Document API for the section side: sections.list / setTitlePage / setHeaderFooterRef / clearHeaderFooterRef and
//   headerFooters.parts.create (a new part, or a copy of one for a different first page);
// - the PresentationEditor's public ensureHeaderFooterEditor(kind, refId): SuperDoc's own persistent header/footer
//   editor for a part, whose updates SuperDoc writes back to the part and repaints. The part's content is replaced
//   there with one ProseMirror transaction (1.x's Document API can create a paragraph in a header/footer story but not
//   address it afterwards, so it cannot place a field there);
// - the PresentationEditor's recordHistoryBatch: one entry in SuperDoc's document-wide undo history (⌘Z, the menu and
//   SuperDoc's own Undo button all go through it), whose undo / redo put back the sections' references and the parts'
//   content. The steps themselves stay out of the body's and the parts' own ProseMirror histories (addToHistory false; the
//   Document API's section calls are marked through a filterTransaction plugin on the body editor), or undo would
//   replay them a second time out of order.
import pn from '../../shared/page-numbers.js';

const KINDS = ['header', 'footer'];
const VARIANTS = ['default', 'first', 'even'];

let suppressBodyHistory = 0;
let sectionsTouched = false;

// True once Insert ▸ Page Number has changed a section's properties (a reference, the different first page) in this
// window: SuperDoc writes those children out of the schema's order, so the saved file is put in order (app.js exportBytes).
export const pageNumberSectionsChanged = () => sectionsTouched;

// The body editor's plugin: Document API section calls made while suppressBodyHistory is set stay out of its history.
export function attachPageNumbers(editor) {
  if (!editor || !editor.state || typeof editor.registerPlugin !== 'function') return;
  const plugins = editor.state.plugins;
  if (plugins.some(p => typeof p.key === 'string' && p.key.startsWith('tekstPageNumbers$'))) return;
  const keyed = plugins.find(p => p.spec && p.spec.key);
  if (!keyed) return;
  const Plugin = plugins[0].constructor;
  editor.registerPlugin(new Plugin({
    key: new keyed.spec.key.constructor('tekstPageNumbers'),
    filterTransaction(tr) {
      if (suppressBodyHistory > 0) tr.setMeta('addToHistory', false);
      return true;
    },
  }));
}

function withoutBodyHistory(fn) {
  suppressBodyHistory++;
  try { return fn(); } finally { suppressBodyHistory--; }
}

function context(superdoc) {
  const editor = superdoc && superdoc.activeEditor;
  const pe = editor && editor.presentationEditor;
  if (!editor || !editor.doc || !editor.converter || !pe || typeof pe.ensureHeaderFooterEditor !== 'function') return null;
  return { editor, d: editor.doc, pe, conv: editor.converter };
}

const ok = r => !!r && r.success !== false;

// The sections as the Document API lists them: address, title page, own header / footer references.
function sections(d) {
  return (d.sections.list().items || []).map(s => ({
    address: s.address, titlePage: !!s.titlePage,
    headerRefs: { ...(s.headerRefs || {}) }, footerRefs: { ...(s.footerRefs || {}) },
  }));
}

const refsOf = (s, kind) => (kind === 'header' ? s.headerRefs : s.footerRefs);

// A part's content as SuperDoc paints it (ProseMirror JSON).
function partJson(c, kind, refId) {
  const all = kind === 'header' ? c.conv.headers : c.conv.footers;
  return (all && all[refId]) || null;
}

// SuperDoc's header/footer editor for a part (created when needed; see setPartDoc for `young`).
const young = new WeakSet();
function partEditor(c, kind, refId) {
  const fresh = !(c.conv[kind + 'Editors'] || []).some(x => x && x.id === refId && x.editor && !x.editor.isDestroyed);
  const e = c.pe.ensureHeaderFooterEditor(kind, refId);
  if (!e || !e.state || !e.view) throw new Error(`no ${kind} editor for ${refId}`);
  if (fresh) { young.add(e); setTimeout(() => young.delete(e), 0); }
  hideHost(e);
  return e;
}

// ensureHeaderFooterEditor gives SuperDoc no host element for the editor, so 1.47.2 puts its container (white, full
// width, absolutely at 0,0) straight into <body>, over the window's toolbar. It is moved into an off-screen host like
// SuperDoc's own hidden one; when the user edits that header / footer on the page SuperDoc moves it into its own host.
function hideHost(e) {
  const el = e.options && e.options.element;
  if (!el || el.parentElement !== document.body) return;
  let host = document.getElementById('pagenum-editor-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'pagenum-editor-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;z-index:-1;pointer-events:none;';
    document.body.appendChild(host);
  }
  host.appendChild(el);
}

// Replaces a part's content in SuperDoc's header/footer editor (which writes it back to the part and repaints).
// Defect worked around: 1.47.2's page-number node view reads its node back in a setTimeout at the position it had when
// it was drawn, without checking the document still reaches it; a part whose editor has just been created, and whose
// content then got shorter at once, threw "Position … outside of fragment". In an editor created in this same task the
// content is therefore replaced after those timeouts have run.
function setPartDoc(c, kind, refId, json) {
  const e = partEditor(c, kind, refId);
  const node = e.schema.nodeFromJSON(json);
  const apply = () => {
    if (e.isDestroyed || !e.view) return;
    const tr = e.state.tr.replaceWith(0, e.state.doc.content.size, node.content);
    tr.setMeta('addToHistory', false);
    tr.setMeta('skipTrackChanges', true); // never a tracked change, also in Track Changes mode
    e.view.dispatch(tr);
  };
  if (young.has(e)) setTimeout(apply, 0); else apply();
}

// What the chooser shows: the page numbers in the document (the first found; footer before header), or the defaults.
export function readPageNumbers(superdoc, templates) {
  const out = { exists: false, kind: 'footer', align: 'center', format: 'page', hideFirst: false };
  const c = context(superdoc);
  if (!c) return out;
  const secs = sections(c.d);
  if (!secs.length) return out;
  const eff = pn.effectiveRefs(secs);
  const find = (refId, kind) => {
    const doc = refId && partJson(c, kind, refId);
    for (const b of (doc && doc.content) || []) { const r = pn.describeParagraph(b, templates); if (r) return r; }
    return null;
  };
  for (const kind of ['footer', 'header']) {
    for (let i = 0; i < secs.length; i++) {
      const r = find(eff[i][kind].default, kind) || find(eff[i][kind].even, kind);
      if (!r) continue;
      const first = eff[0][kind].first;
      return { exists: true, kind, align: r.align, format: r.format, hideFirst: secs[0].titlePage && !(first && find(first, kind)) };
    }
  }
  // only on a first page, or only in a part not in use: still something to remove
  for (const kind of KINDS) {
    for (const s of secs) for (const v of VARIANTS) if (find(refsOf(s, kind)[v], kind)) return { ...out, exists: true };
  }
  return out;
}

// Restores the sections' title-page flags and references (a snapshot from sections()) and the parts' content. The
// content goes first on undo (while the parts that are about to go out of use are still referenced), last on redo.
function restore(c, secs, contents, contentFirst) {
  if (contentFirst) for (const p of contents) setPartDoc(c, p.kind, p.refId, p.json);
  withoutBodyHistory(() => {
    const now = sections(c.d);
    for (const want of secs) {
      const cur = now.find(s => s.address.sectionId === want.address.sectionId);
      if (!cur) continue;
      if (cur.titlePage !== want.titlePage) c.d.sections.setTitlePage({ target: want.address, enabled: want.titlePage });
      for (const kind of KINDS) {
        for (const variant of VARIANTS) {
          const a = refsOf(cur, kind)[variant] || null, b = refsOf(want, kind)[variant] || null;
          if (a === b) continue;
          if (b) c.d.sections.setHeaderFooterRef({ target: want.address, kind, variant, refId: b });
          else c.d.sections.clearHeaderFooterRef({ target: want.address, kind, variant });
        }
      }
    }
  });
  if (!contentFirst) for (const p of contents) setPartDoc(c, p.kind, p.refId, p.json);
}

// Puts page numbers in (settings: { kind, align, format, hideFirst }) or takes them out (settings null), as one undo
// step. Existing header and footer content is kept: the page number is a paragraph of its own. Returns true if the
// document changed.
//   texts: { template: this language's "Page {n} of {total}", templates: every language's }
export function applyPageNumbers(superdoc, settings, { template, templates, onChange } = {}) {
  const c = context(superdoc);
  if (!c) return false;
  const before = sections(c.d);
  if (!before.length) return false;
  const first = before[0];
  const changes = [];
  let after = before;
  try {
    after = prepare(c, before, first, settings, changes, { template, templates });
  } catch (e) {
    try { restore(c, before, changes.map(p => ({ kind: p.kind, refId: p.refId, json: p.before })), true); } catch (e2) { /* report the first error */ }
    throw e;
  }
  const structural = JSON.stringify(before) !== JSON.stringify(after);
  if (structural) sectionsTouched = true;
  if (!changes.length && !structural) return false;
  // 3. one step in SuperDoc's document-wide undo history
  const done = () => { if (onChange) onChange(); return true; };
  c.pe.recordHistoryBatch({
    label: settings ? 'insert page numbers' : 'remove page numbers',
    undo: () => { restore(c, before, changes.map(p => ({ kind: p.kind, refId: p.refId, json: p.before })), true); return done(); },
    redo: () => { restore(c, after, changes.map(p => ({ kind: p.kind, refId: p.refId, json: p.after })), false); return done(); },
  });
  return done();
}

// Steps 1 and 2 of applyPageNumbers; every part changed is added to `changes`. Returns the sections afterwards.
function prepare(c, before, first, settings, changes, { template, templates }) {
  // 1. the parts the numbers need (Document API; kept out of the body's own history)
  withoutBodyHistory(() => {
    if (!settings) return;
    const eff = pn.effectiveRefs(before)[0];
    const create = (kind, variant, sourceRefId) => {
      const part = c.d.headerFooters.parts.create(sourceRefId ? { kind, sourceRefId } : { kind });
      if (!ok(part) || !part.refId) throw new Error(`could not create a ${kind} part: ${JSON.stringify(part && part.failure)}`);
      const r = c.d.sections.setHeaderFooterRef({ target: first.address, kind, variant, refId: part.refId });
      if (!ok(r)) throw new Error(`could not use the new ${kind}: ${JSON.stringify(r && r.failure)}`);
      eff[kind][variant] = part.refId;
    };
    // a document without this header / footer gets one (on the first section; the others inherit it)
    if (!eff[settings.kind].default) create(settings.kind, 'default');
    if (settings.hideFirst) {
      // Word's "different first page": the first page shows its own header and footer, so each one in use gets a copy
      // for the first page (without the number), or that page would lose its header / footer text
      if (!first.titlePage) {
        const r = c.d.sections.setTitlePage({ target: first.address, enabled: true });
        if (!ok(r)) throw new Error('could not set a different first page: ' + JSON.stringify(r && r.failure));
      }
      for (const kind of KINDS) if (eff[kind].default && !eff[kind].first) create(kind, 'first', eff[kind].default);
    } else if (first.titlePage && !eff[settings.kind].first) {
      create(settings.kind, 'first'); // a different first page without this part shows none: it gets one, for the number
    }
  });
  const after = sections(c.d);
  // 2. every part in effect: its page-number paragraph replaced, added or removed
  for (const [refId, role] of pn.partRoles(after, settings)) {
    const e = partEditor(c, role.kind, refId);
    const json = e.state.doc.toJSON();
    const add = role.add ? { format: settings.format, align: settings.align, template } : null;
    const plan = pn.planPart(json, { add, header: role.kind === 'header', templates });
    if (!plan.changed) continue;
    changes.push({ kind: role.kind, refId, before: json, after: plan.doc });
    setPartDoc(c, role.kind, refId, plan.doc);
  }
  return after;
}
