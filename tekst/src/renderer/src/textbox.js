// Insert ▸ Text Box on SuperDoc 1.47.2 (pinned, see README "Built on SuperDoc 1.x"). What is SuperDoc's and what is
// Slova's:
// - SuperDoc's: the model (a `shapeContainer` block holding a `shapeTextbox` with paragraphs, what it imports a Word
//   text box into), painting it on its page in front of the text, typing and formatting inside it (its paragraphs are
//   ordinary paragraphs of the body editor), selecting the box by a click on its edge (a NodeSelection), its resize
//   handles and moving by dragging the selected box (TextboxResizeOverlay, which writes width/height/marginOffset with
//   one transaction each), deleting a selected box (Backspace/Delete on the NodeSelection), undo/redo, and the export
//   (the box's <w:drawing> with its size, position and live paragraphs written in).
// - Slova's (here and ../../shared/textbox.js): creating a box (SuperDoc 1.x has no command: the node is built with
//   the attributes its importer gives a Word text box, and the <w:drawing> SuperDoc exports from), the border option,
//   keeping a box on its page (a moved or resized page-relative box is clamped to the page), the zoom (SuperDoc's
//   overlay writes screen pixels; at a zoom other than 100 % they are turned into document pixels), and the package
//   fix-ups for where SuperDoc puts a box (sd1.js: the box's paragraph on open and on save).
// ProseMirror-level coupling (README "ProseMirror-level couplings"): editor.state / view.dispatch and a plugin through
// editor.registerPlugin, as in ./editing.js and ./page-numbers.js.
import tb from '../../shared/textbox.js';

const META = 'tekstTextbox';
const isBox = n => !!n && n.type && n.type.name === 'shapeContainer';
const isTextBox = n => isBox(n) && !!n.attrs.isTextBox;
const pageRelative = n => { const a = n.attrs.anchorData || {}; return a.hRelativeFrom === 'page' && a.vRelativeFrom === 'page'; };

let deps = { zoom: () => 1 };

// The text box the selection is on: the selected box (an edge click), or the box the caret / selection is in.
export function currentTextBox(editor) {
  const st = editor && editor.state;
  if (!st) return null;
  const sel = st.selection;
  if (isTextBox(sel.node)) return { pos: sel.from, node: sel.node, selected: true };
  const $f = sel.$from;
  for (let d = $f.depth; d > 0; d--) if (isTextBox($f.node(d))) return { pos: $f.before(d), node: $f.node(d), selected: false };
  return null;
}

// The painted page (element) a document position is drawn on, and its size in document px.
function pageOf(pos) {
  const pages = [...document.querySelectorAll('#editor .superdoc-page')];
  if (!pages.length) return null;
  let el = null;
  if (pos != null) {
    const hit = [...document.querySelectorAll('#editor .superdoc-page [data-pm-start]')].find(e => +e.dataset.pmStart <= pos && +(e.dataset.pmEnd || e.dataset.pmStart) >= pos && !e.closest('.superdoc-page-header, .superdoc-page-footer'));
    el = hit && hit.closest('.superdoc-page');
  }
  return el || pages[0];
}
function pageSize(pageEl) {
  const z = deps.zoom() || 1;
  const b = pageEl.getBoundingClientRect();
  return { w: Math.round(b.width / z), h: Math.round(b.height / z), rect: b, z };
}
// The page box of the painted box with this shapeContainer position (its text's first position inside it).
function pageOfBox(pos, node) {
  const inner = [...document.querySelectorAll('#editor .superdoc-page .superdoc-drawing-fragment [data-pm-start]')]
    .find(e => +e.dataset.pmStart > pos && +e.dataset.pmStart < pos + node.nodeSize);
  return (inner && inner.closest('.superdoc-page')) || pageOf(pos);
}

// A docPr id not used in the document (images and shapes).
function freeDrawingId(state) {
  let max = 0;
  const scan = (j) => { if (!j || typeof j !== 'object') return; if (j.name === 'wp:docPr' && j.attributes) max = Math.max(max, Number(j.attributes.id) || 0); for (const c of j.elements || []) scan(c); };
  state.doc.descendants((n) => {
    if (n.attrs && n.attrs.drawingContent) scan(n.attrs.drawingContent);
    if (n.type.name === 'image' && /^\d+$/.test(String(n.attrs.id || ''))) max = Math.max(max, Number(n.attrs.id));
  });
  return Math.max(max + 1, 100);
}

// The margins (px) of the section the caret is in, from SuperDoc's page styles (inches); Word's 1 inch if unknown.
function marginsPx(editor) {
  const m = editor.converter && editor.converter.pageStyles && editor.converter.pageStyles.pageMargins;
  const px = v => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 96) : 96);
  return m ? { left: px(m.left), right: px(m.right), top: px(m.top), bottom: px(m.bottom) } : undefined;
}

// Insert ▸ Text Box: a box of the default size on the caret's page, centred in the text column at the caret's line, in
// front of the text, thin border, no fill; the caret inside it. One undo step. Anchored to the caret's paragraph (the
// box is put before it in the model; the saved file has it at that paragraph's start, as Word does).
export function insertTextBox(editor, { border = true } = {}) {
  const st = editor && editor.state;
  if (!st || !st.schema.nodes.shapeContainer || !st.schema.nodes.shapeTextbox) return false;
  const $f = st.selection.$from;
  const at = $f.depth >= 1 ? $f.before(1) : 0;
  const pageEl = pageOf(st.selection.from);
  const page = pageEl ? pageSize(pageEl) : { w: 816, h: 1056, z: 1 };
  // the caret's painted line (SuperDoc hides its caret while the ribbon's chooser has the focus)
  let caretY = null;
  const pos = st.selection.from;
  const line = [...document.querySelectorAll('#editor .superdoc-page .superdoc-line[data-pm-start]')]
    .find(l => +l.dataset.pmStart <= pos && +l.dataset.pmEnd >= pos && !l.closest('.superdoc-page-header, .superdoc-page-footer, .superdoc-drawing-fragment'));
  const lineEl = line && line.closest('.superdoc-page') === pageEl ? line : null;
  if (lineEl && page.rect) caretY = Math.round((lineEl.getBoundingClientRect().top - page.rect.top) / page.z);
  const box = tb.defaultBox({ page, margins: marginsPx(editor), caretY });
  const id = freeDrawingId(st);
  const drawing = tb.drawingXml({ box, id, border });
  const attrs = tb.nodeAttrs({ box, drawing, border });
  const { shapeContainer, shapeTextbox, paragraph } = st.schema.nodes;
  const node = shapeContainer.create(attrs.container, shapeTextbox.create(attrs.textbox, paragraph.create()));
  const tr = st.tr.insert(at, node);
  const TextSelection = st.selection.constructor.findFrom(st.doc.resolve(0), 1, true).constructor;
  tr.setSelection(TextSelection.create(tr.doc, at + 3)).setMeta(META, true).scrollIntoView();
  editor.view.dispatch(tr);
  return true;
}

// The border of the current text box on or off (one undo step); false if the selection is not on a text box.
export function setTextBoxBorder(editor, on) {
  const cur = currentTextBox(editor);
  if (!cur) return false;
  const a = cur.node.attrs;
  const tr = editor.state.tr;
  tr.setNodeAttribute(cur.pos, 'strokeColor', on ? (a.strokeColor && a.strokeWidth ? a.strokeColor : '#000000') : null);
  tr.setNodeAttribute(cur.pos, 'strokeWidth', on ? (a.strokeColor && a.strokeWidth ? a.strokeWidth : 0.75) : 0);
  if (a.drawingContent) tr.setNodeAttribute(cur.pos, 'drawingContent', tb.setBorder(a.drawingContent, on));
  editor.view.dispatch(tr.setMeta(META, true));
  return true;
}
export const textBoxHasBorder = (cur) => !!cur && !!cur.node.attrs.strokeColor && cur.node.attrs.strokeWidth > 0;

// Moving or resizing (SuperDoc's overlay, or a geometry set here): a page-relative box stays wholly on its page; at a
// zoom other than 100 % the overlay's screen pixels are turned into document pixels first.
export function textBoxPlugin(editor) {
  const plugins = editor.state.plugins;
  const Plugin = plugins[0].constructor;
  const keyed = plugins.find(p => p.spec && p.spec.key);
  return new Plugin({
    key: new keyed.spec.key.constructor('tekstTextbox'),
    appendTransaction(trs, oldState, newState) {
      // only node-attribute changes move or size a box (the overlay's setNodeAttribute): typing costs nothing here
      if (!trs.some(t => t.steps.some(st => st.toJSON().stepType === 'attr'))) return null;
      const fromOverlay = !trs.some(t => t.getMeta(META) || t.getMeta('history$') || t.getMeta('addToHistory') === false);
      const z = deps.zoom() || 1;
      const before = new Map();
      oldState.doc.descendants((n) => { if (isTextBox(n) && n.attrs.sdBlockId) before.set(n.attrs.sdBlockId, n); return !isBox(n); });
      let tr = null;
      newState.doc.descendants((n, pos) => {
        if (!isTextBox(n)) return true;
        const old = n.attrs.sdBlockId && before.get(n.attrs.sdBlockId);
        if (!old || old === n) return false;
        const g = n.attrs, o = old.attrs;
        const mo = g.marginOffset || {}, oo = o.marginOffset || {};
        const moved = mo.horizontal !== oo.horizontal || mo.top !== oo.top, sized = g.width !== o.width || g.height !== o.height;
        if (!moved && !sized) return false;
        let box = { x: mo.horizontal ?? 0, y: mo.top ?? 0, w: g.width ?? 0, h: g.height ?? 0 };
        if (fromOverlay && z !== 1) {
          // SuperDoc's overlay: new width/height are screen sizes, offsets moved by screen distances
          const ow = o.width ?? box.w, oh = o.height ?? box.h;
          box = { x: (oo.horizontal ?? 0) + (box.x - (oo.horizontal ?? 0)) / z, y: (oo.top ?? 0) + (box.y - (oo.top ?? 0)) / z,
            w: sized ? box.w / z : ow, h: sized ? box.h / z : oh };
        }
        if (pageRelative(n)) {
          const pageEl = pageOfBox(pos, n);
          if (pageEl) box = tb.clampBox(box, pageSize(pageEl));
        }
        box = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
        if (box.x === mo.horizontal && box.y === mo.top && box.w === g.width && box.h === g.height) return false;
        tr = tr || newState.tr;
        tr.setNodeAttribute(pos, 'marginOffset', { ...mo, horizontal: box.x, top: box.y, ...('left' in mo ? { left: box.x } : {}) });
        tr.setNodeAttribute(pos, 'width', box.w);
        tr.setNodeAttribute(pos, 'height', box.h);
        return false;
      });
      return tr ? tr.setMeta(META, true) : null;
    },
  });
}

export function attachTextBoxes(editor, { zoom } = {}) {
  if (zoom) deps.zoom = zoom;
  if (!editor || !editor.state || typeof editor.registerPlugin !== 'function') return;
  if (editor.state.plugins.some(p => typeof p.key === 'string' && p.key.startsWith('tekstTextbox$'))) return;
  editor.registerPlugin(textBoxPlugin(editor));
}

// A click inside a text box, away from its text (below the last line, beside a short line, in an empty box): SuperDoc
// 1.x's hit test only finds the box's painted lines, so the caret went into the body text under the box. As in Word, the
// caret goes into the box: to the end of the line at (or nearest above) the click. Clicks on the edge (selecting the
// box) and on the selected box's handles are SuperDoc's own and left alone.
const EDGE = 6; // SuperDoc's BORDER_HIT_MARGIN
export function installTextBoxClicks(getEditor) {
  let down = null;
  window.addEventListener('pointerdown', (e) => {
    down = null;
    if (e.button !== 0 || e.shiftKey || !e.target || !e.target.closest) return;
    const frag = e.target.closest('#editor .superdoc-drawing-fragment');
    if (!frag || !frag.querySelector('.superdoc-textbox-shape')) return;
    const b = frag.getBoundingClientRect();
    if (e.clientX - b.left <= EDGE || b.right - e.clientX <= EDGE || e.clientY - b.top <= EDGE || b.bottom - e.clientY <= EDGE) return;
    down = { frag, x: e.clientX, y: e.clientY };
  }, true);
  window.addEventListener('pointerup', () => {
    const d = down;
    down = null;
    if (d) setTimeout(() => { try { caretIntoBox(getEditor(), d); } catch (err) { /* never break clicking */ } }, 0);
  }, true);
}
function caretIntoBox(editor, { frag, y }) {
  if (!editor || !editor.state || !frag.isConnected) return;
  const st = editor.state;
  const starts = [...frag.querySelectorAll('[data-pm-start]')].map(e => +e.dataset.pmStart).filter(Number.isFinite);
  if (!starts.length) return;
  const $p = st.doc.resolve(Math.min(Math.min(...starts), st.doc.content.size));
  let boxPos = null;
  for (let d = $p.depth; d >= 0; d--) if (isTextBox($p.node(d))) { boxPos = $p.before(d); break; }
  if (boxPos == null) return;
  const node = st.doc.nodeAt(boxPos);
  const sel = st.selection;
  if (sel.from > boxPos && sel.to < boxPos + node.nodeSize) return; // SuperDoc put it in the box already
  const lines = [...frag.querySelectorAll('.superdoc-line[data-pm-start]')].map(l => ({ top: l.getBoundingClientRect().top, end: +l.dataset.pmEnd })).sort((a, c) => a.top - c.top);
  const above = lines.filter(l => l.top <= y);
  let pos = (above.length ? above[above.length - 1] : lines[0] || {}).end;
  if (!Number.isFinite(pos) || pos <= boxPos || pos >= boxPos + node.nodeSize) pos = boxPos + 3;
  const TextSelection = sel.constructor.findFrom(st.doc.resolve(0), 1, true).constructor;
  const target = TextSelection.near(st.doc.resolve(pos), -1);
  if (target.from <= boxPos || target.to >= boxPos + node.nodeSize) return;
  editor.view.dispatch(st.tr.setSelection(target));
  editor.view.focus();
}
