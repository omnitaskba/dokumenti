// Tekst's adapter over SuperDoc 1.x (superdoc@1.47.2, AGPL-3.0, no proprietary @superdoc/docx-engine).
// app.js talks to the editor through this module only where SuperDoc 1.x differs from what Tekst
// needs; everything here uses SuperDoc's public surfaces: createSuperDocUI() from 'superdoc/ui'
// (toolbar commands, selection, comments, track changes, zoom, viewport), the SuperDoc instance
// (search, goToSearchResult, setDocumentMode, export) and the Document API (superdoc.activeEditor.doc).
// No SuperDoc internals (Pinia stores, ProseMirror state) are touched. See README "Built on SuperDoc 1.x".
import { createSuperDocUI } from 'superdoc/ui';
import JSZip from 'jszip';
import { BlankDOCX } from 'superdoc';
import paperLib from '../../shared/paper.js';
import sectPr from '../../shared/sect-pr.js';
import textbox from '../../shared/textbox.js';

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const failed = r => !r || r === false || r.success === false || r.ok === false;

// One SelectionTarget ({ kind: 'selection', start, end } from the Document API) or TextTarget
// ({ kind: 'text', segments | blockId+range }) as the segment list ui.selection.restore() takes.
function segmentsOf(target) {
  if (!target) return null;
  if (target.segments) return target.segments;
  if (target.kind === 'text' && target.blockId) return [{ blockId: target.blockId, range: target.range }];
  const { start, end } = target;
  if (!start || !end || start.kind !== 'text' || end.kind !== 'text') return null;
  if (start.blockId === end.blockId) return [{ blockId: start.blockId, range: { start: start.offset, end: end.offset } }];
  return [{ blockId: start.blockId, range: { start: start.offset, end: start.offset } }, { blockId: end.blockId, range: { start: end.offset, end: end.offset } }];
}

export function createAdapter(superdoc) {
  const ui = createSuperDocUI({ superdoc });
  const doc = () => superdoc.activeEditor && superdoc.activeEditor.doc;

  // ---------------------------------------------------------------- selection
  // Selects a Document API target (what 2.x had as ui.selection.applyAndWait).
  function selectTarget(target) {
    const segments = segmentsOf(target);
    if (!segments) return { success: false, reason: 'missing-target' };
    return ui.selection.restore({ target: { kind: 'text', segments }, quotedText: '' });
  }
  // The caret / selection start as a text address, or null.
  function caret() {
    const s = ui.selection.getSnapshot();
    const st = s && s.selectionTarget;
    return st && st.start && st.start.kind === 'text' ? st : null;
  }

  // ---------------------------------------------------------------- reading run formatting
  // SuperDoc 1.x has no doc.format.readSelection, and its SD node projection (doc.getNode,
  // query.match styles) reads the imported run properties, not live edits, and leaves out vertical
  // alignment. What the user sees is the truth: ui.viewport.getRect() gives the painted rectangle of
  // the target's first character, and the painted run there carries the formatting as computed style
  // (SuperDoc's painter draws super/subscript with a raised/lowered vertical-align in px).
  // Returns { bold, italic, underline, strike, vertAlign } or null when the text is not painted.
  function readFormat(target) {
    const segs = segmentsOf(target);
    if (!segs || !segs.length) return null;
    const { blockId, range } = segs[0];
    const start = range ? range.start : 0;
    const end = range && range.end > start ? Math.min(range.end, start + 1) : start + 1;
    let r;
    try { r = ui.viewport.getRect({ target: { kind: 'text', segments: [{ blockId, range: { start, end } }] } }); } catch (e) { return null; }
    if (!r || !r.success) return null;
    const box = r.rects && r.rects[0] || r.rect;
    const x = box.left + Math.max(0.5, Math.min(box.width / 2, 3)), y = box.top + box.height / 2;
    const run = document.elementsFromPoint(x, y).find(e => e.matches && e.matches('.superdoc-page .superdoc-text-run'));
    if (!run) return null;
    const cs = getComputedStyle(run);
    const deco = [cs.textDecorationLine, ...[...run.querySelectorAll('*')].map(e => getComputedStyle(e).textDecorationLine)].join(' ');
    const va = parseFloat(cs.verticalAlign);
    return {
      bold: Number(cs.fontWeight) >= 600,
      italic: cs.fontStyle === 'italic' || cs.fontStyle.startsWith('oblique'),
      underline: /underline/.test(deco) ? 'single' : null,
      strike: /line-through/.test(deco),
      vertAlign: cs.verticalAlign === 'super' || va > 0.5 ? 'superscript' : cs.verticalAlign === 'sub' || va < -0.5 ? 'subscript' : null,
      fontFamily: cs.fontFamily,
    };
  }

  // ---------------------------------------------------------------- commands
  async function insertLink({ href, text }) {
    if (!text) return ui.toolbar.execute('link', { href });
    const st = caret();
    if (!st) return false;
    const target = { kind: 'text', blockId: st.start.blockId, range: { start: st.start.offset, end: st.start.offset } };
    return doc().hyperlinks.insert({ target, text, link: { destination: { href } } });
  }
  // The block address (with its real node type: paragraph, heading, listItem, …) of a block id.
  function blockAddress(blockId) {
    try { const n = doc().getNodeById({ nodeId: blockId }); if (n && n.address) return n.address; } catch (e) { /* not found */ }
    return { kind: 'block', nodeType: 'paragraph', nodeId: blockId };
  }
  // An inline image at the caret (inside the caret's paragraph, at its offset).
  async function insertImage({ src, size, alt }) {
    const st = caret();
    const at = st ? { kind: 'inParagraph', target: blockAddress(st.start.blockId), offset: st.start.offset } : { kind: 'documentEnd' };
    return doc().create.image({ src, alt, size, at });
  }
  function execute(id, payload) {
    switch (id) {
      case 'table-insert': return ui.toolbar.execute('table-insert', { rows: payload.rows, cols: payload.columns });
      case 'acceptAllChanges': return ui.trackChanges.acceptAll();
      case 'rejectAllChanges': return ui.trackChanges.rejectAll();
      case 'link': return insertLink(payload);
      case 'image': return insertImage(payload);
      default: return payload === undefined ? ui.toolbar.execute(id) : ui.toolbar.execute(id, payload);
    }
  }

  // ---------------------------------------------------------------- find and replace
  // 1.x has superdoc.search()/goToSearchResult() but no ui.search: a small state machine with the
  // same snapshot shape Tekst's find bar reads. Replacing goes through the Document API.
  const st = { open: false, query: '', caseSensitive: false, matches: [], activeIndex: -1 };
  const listeners = new Set();
  const snap = () => ({ open: st.open, query: st.query, total: st.matches.length, activeIndex: st.activeIndex, canReplace: st.matches.length > 0, canReplaceAll: st.matches.length > 0 });
  const emit = () => { for (const l of listeners) { try { l(snap()); } catch (e) { /* ignore */ } } };
  // goToSearchResult selects the match and focuses the editor (1.x's command calls view.focus()); the
  // find bar keeps the focus while the user types in it, so it is given back.
  const go = () => {
    if (st.activeIndex < 0 || !st.matches[st.activeIndex]) return;
    const keep = document.activeElement && document.activeElement.closest && document.activeElement.closest('#findbar') ? document.activeElement : null;
    try { superdoc.goToSearchResult(st.matches[st.activeIndex]); } catch (e) { /* stale */ }
    if (keep && document.activeElement !== keep) keep.focus({ preventScroll: true });
  };
  async function docMatches() {
    const r = await doc().query.match({ select: { type: 'text', pattern: st.query, caseSensitive: st.caseSensitive }, require: 'any' });
    return (r && r.items) || [];
  }
  const search = {
    getSnapshot: snap,
    observe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    open() { st.open = true; emit(); },
    close() { st.open = false; st.query = ''; st.matches = []; st.activeIndex = -1; try { superdoc.search(/$^/g); } catch (e) { /* clears highlights */ } emit(); },
    clear() { st.query = ''; st.matches = []; st.activeIndex = -1; emit(); },
    find(q, { caseSensitive = false } = {}) {
      st.query = q; st.caseSensitive = caseSensitive;
      try { st.matches = q ? (superdoc.search(new RegExp(escapeRegExp(q), caseSensitive ? 'g' : 'gi')) || []) : []; } catch (e) { st.matches = []; }
      st.activeIndex = st.matches.length ? 0 : -1;
      go(); emit();
    },
    next() { if (!st.matches.length) return; st.activeIndex = (st.activeIndex + 1) % st.matches.length; go(); emit(); },
    previous() { if (!st.matches.length) return; st.activeIndex = (st.activeIndex - 1 + st.matches.length) % st.matches.length; go(); emit(); },
    async replace(text) {
      const items = await docMatches();
      const hit = items[Math.max(0, st.activeIndex)];
      const keep = st.activeIndex;
      if (hit) await doc().replace({ target: hit.target, text });
      search.find(st.query, { caseSensitive: st.caseSensitive });
      if (st.matches.length) { st.activeIndex = Math.min(Math.max(0, keep), st.matches.length - 1); go(); emit(); }
    },
    async replaceAll(text) {
      const items = await docMatches();
      for (const m of items.reverse()) await doc().replace({ target: m.target, text });
      search.find(st.query, { caseSensitive: st.caseSensitive });
    },
  };

  // ---------------------------------------------------------------- comments
  // A new comment on the selection through the public ui.comments.createFromSelection (Tekst draws
  // the composer; 1.x has no public way to open its own).
  function addComment(text) {
    return ui.comments.createFromSelection({ text });
  }

  return { ui, doc, execute, selectTarget, caret, blockAddress, readFormat, search, addComment, destroy: () => { try { ui.destroy(); } catch (e) { /* gone */ } } };
}

// SuperDoc 1.x bug workaround: its DOCX export reads word/styles.xml unconditionally and throws when
// the package has none (e.g. what macOS textutil writes for converted .rtf/.doc/.odt files), so such a
// document could never be saved with its edits. Before loading, a minimal styles part (Normal style) is
// added to packages without one; everything else is passed through unchanged.
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MIN_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
export async function ensureStylesPart(bytes) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch (e) { return bytes; } // not a zip: let SuperDoc report it
  if (zip.file('word/styles.xml') || !zip.file('word/document.xml')) return bytes;
  zip.file('word/styles.xml', MIN_STYLES);
  const relsPath = 'word/_rels/document.xml.rels';
  let rels = zip.file(relsPath) ? await zip.file(relsPath).async('string')
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  if (!/relationships\/styles"/.test(rels)) {
    let n = 1; while (rels.includes(`Id="rIdTekstStyles${n}"`)) n++;
    rels = rels.replace('</Relationships>', `<Relationship Id="rIdTekstStyles${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    zip.file(relsPath, rels);
  }
  const ctPath = '[Content_Types].xml';
  if (zip.file(ctPath)) {
    let ct = await zip.file(ctPath).async('string');
    if (!/PartName="\/word\/styles\.xml"/.test(ct)) {
      ct = ct.replace('</Types>', '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
      zip.file(ctPath, ct);
    }
  }
  return zip.generateAsync({ type: 'uint8array' });
}

// The saved package with the children of every <w:sectPr> in word/document.xml in the schema's order
// (../../shared/sect-pr.js: SuperDoc 1.x appends section children it adds at the end). Unchanged bytes when nothing moves.
export async function orderSectionProperties(bytes) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch (e) { return bytes; }
  const f = zip.file('word/document.xml');
  if (!f) return bytes;
  const xml = await f.async('string');
  const fixed = sectPr.orderSectPr(xml);
  if (fixed === xml) return bytes;
  zip.file('word/document.xml', fixed);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

// Text boxes (../../shared/textbox.js): SuperDoc 1.x keeps a floating text box as a block of its own, so on open it cuts
// the paragraph the box is anchored in into two around it, and on save writes the box into a paragraph of its own
// (an extra empty line in Word). On open, a box's run is moved to its paragraph's start (the paragraph then stays
// whole); on save, the box's paragraph goes back into the paragraph after it. Unchanged bytes without text boxes.
async function fixDocumentXml(bytes, fn, compression) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch (e) { return bytes; }
  const f = zip.file('word/document.xml');
  if (!f) return bytes;
  const xml = await f.async('string');
  if (!xml.includes('txBox="1"')) return bytes;
  const fixed = fn(xml);
  if (fixed === xml) return bytes;
  zip.file('word/document.xml', fixed);
  return zip.generateAsync({ type: 'uint8array', ...(compression ? { compression: 'DEFLATE' } : {}) });
}
export const textBoxesOnOpen = bytes => fixDocumentXml(bytes, textbox.boxRunsFirst, false);
export const textBoxesOnSave = bytes => fixDocumentXml(bytes, textbox.mergeBoxParagraphs, true);

// A new blank document: SuperDoc's own blank template (its public BlankDOCX export, what it would load
// with no document) with the page size set to `paper` ('a4' | 'letter', chosen by the main process from
// the system region, see src/shared/paper.js). Margins and everything else are SuperDoc's.
export async function blankDocument(paper) {
  const b64 = String(BlankDOCX).replace(/^data:[^,]*,/, '');
  const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const zip = await JSZip.loadAsync(raw);
  const xml = await zip.file('word/document.xml').async('string');
  zip.file('word/document.xml', paperLib.setPageSize(xml, paper));
  return zip.generateAsync({ type: 'uint8array' });
}
