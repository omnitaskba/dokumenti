// Caret, selection, deletion and paste fixes for SuperDoc 1.47.2's editing surface (pinned, see README "Built on
// SuperDoc 1.x"). SuperDoc keeps the document in a hidden ProseMirror editor (.presentation-editor__hidden-host) and
// paints the pages itself; some keys move the hidden editor's DOM selection natively, others are handled by SuperDoc
// from the ProseMirror state. Where the two disagree the caret lands in the wrong place. Each fix below names the defect.
// The key table is pure and tested (../../shared/editing-keys.js); the smoke test's "editing" group drives the real app.
//
// This is the one place in Slova that works with SuperDoc's ProseMirror view (editor.view, editor.state and the
// legacy editor.registerPlugin): none of these defects can be fixed through the public
// surfaces. Coupling listed in the README.
import { Editor, getRichTextExtensions } from 'superdoc';
import editingKeys from '../../shared/editing-keys.js';
import runCommands from '../../shared/run-commands.js';

const { keyAction, graphemeLength, dataImageSize, plainPasteText, stackLefts } = editingKeys;

// Backspace at the start / Delete at the end of a comment or reply input in the comments sidebar threw in 1.47.2's
// backspaceNextToRun / deleteNextToRun (those editors have no `run` node; ../../shared/run-commands.js). The guard is
// installed through a throwaway headless editor of the same kind, before the first SuperDoc is created, so that
// every comment input gets it. A failure here only leaves the 1.47.2 behaviour (an error, nothing deleted).
export function guardRunCommands() {
  try {
    const probe = new Editor({ mode: 'text', isHeadless: true, loadFromSchema: true, extensions: getRichTextExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] } });
    const ok = runCommands.guardRunCommands(probe);
    probe.destroy();
    if (!ok) console.warn('[tekst] Backspace/Delete guard for comment inputs not installed');
    return ok;
  } catch (e) {
    console.warn('[tekst] Backspace/Delete guard for comment inputs failed: ' + (e && e.message || e));
    return false;
  }
}

// Depth of the paragraph (textblock) around a resolved position, or -1.
function paraDepth($pos) {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).isTextblock || $pos.node(d).type.name === 'paragraph') return d;
  return -1;
}
const LEAF = '￼'; // tabs, images, … count as one character
const textBefore = (doc, $pos, d) => doc.textBetween($pos.start(d), $pos.pos, '', LEAF);
const textAfter = (doc, $pos, d) => doc.textBetween($pos.pos, $pos.end(d), '', LEAF);
const isListItem = node => !!(node && node.attrs && (node.attrs.listRendering || (node.attrs.paragraphProperties && node.attrs.paragraphProperties.numberingProperties)));

// Make ProseMirror read the hidden editor's DOM selection now. Defect: a native caret move (←/→, ⌥←, ⇧←, …) changes the
// DOM selection at once, but ProseMirror only reads it on the next `selectionchange` event, which Chromium fires
// 20 ms or more later (longer while SuperDoc repaints). A key SuperDoc handles from the ProseMirror state within that
// time (↑/↓, Home/End, Enter, Tab, ⌘B, …) used the old caret: ← then Enter split the paragraph where the caret had
// been, a selection collapsed with ← then ↑ moved up from the selection's other end. ProseMirror's own keydown handler
// only flushes pending DOM mutations, not the selection; its selectionchange handler is what reads it, so it is run here.
function syncSelection(view) {
  if (view.hasFocus()) document.dispatchEvent(new Event('selectionchange'));
}

export function installEditing({ getEditor, platform, isReady }) {
  let synthetic = false;
  for (const t of ['keyup', 'pointerup']) window.addEventListener(t, () => watchSelectionLayer(getEditor), true);
  watchSplitRuns(document.getElementById('editor')); // spelling-split runs in lines with a tab (see fixSplitRuns)
  const editorOf = (target) => {
    const editor = getEditor();
    const view = editor && editor.view;
    if (!view || !view.dom || !target || !view.dom.contains(target)) return null;
    return { editor, view };
  };
  // a text selection from anchor to head (in that direction: SuperDoc's setTextSelection orders them)
  const select = (view, anchor, head) => {
    const st = view.state;
    const TextSelection = st.selection.constructor.findFrom(st.doc.resolve(0), 1, true).constructor;
    view.dispatch(st.tr.setSelection(TextSelection.create(st.doc, anchor, head)));
  };
  const modify = (view, steps) => {
    const sel = document.getSelection();
    for (const [alter, dir, unit] of steps) { sel.modify(alter, dir, unit); syncSelection(view); }
  };
  // SuperDoc's Home/End (it finds the painted line), as if that key had been pressed; false if it did not handle it
  const homeEnd = (view, key, shift) => {
    const ev = new KeyboardEvent('keydown', { key, code: key, shiftKey: shift, bubbles: true, cancelable: true });
    synthetic = true;
    try { view.dom.dispatchEvent(ev); } finally { synthetic = false; }
    return ev.defaultPrevented;
  };
  const stop = e => { e.preventDefault(); e.stopPropagation(); };

  window.addEventListener('keydown', (e) => {
    if (synthetic || !isReady() || e.isComposing || e.keyCode === 229) return;
    const ctx = editorOf(e.target);
    if (!ctx) return;
    const { view } = ctx;
    syncSelection(view);
    const a = keyAction(e, platform);
    if (!a) return;
    const st = view.state;
    const sel = st.selection;
    switch (a.type) {
      // Defect: ⌘←/⌘→ were left to the browser, which moved by the hidden editor's own line boxes, not the painted
      // lines: at the end of a wrapped line the caret was drawn at the start of the next line, and anywhere the two
      // layouts wrap differently it landed on another line. SuperDoc's Home/End use the painted lines.
      case 'line':
        stop(e);
        if (!homeEnd(view, a.key, a.shift)) modify(view, [[a.shift ? 'extend' : 'move', a.key === 'Home' ? 'backward' : 'forward', 'lineboundary']]);
        return;
      // Defect: SuperDoc's ↑/↓ handler ignores modifiers, so ⌘↑/⌘↓ (start/end of the document) and ⌥↑/⌥↓ (paragraph)
      // moved one line, like ↑/↓; ⌃A selected the whole document. These are the platform's own moves.
      case 'modify':
        stop(e);
        modify(view, a.steps);
        return;
      // Defect: SuperDoc runs its plain Backspace for ⌥⌫ / Ctrl+Backspace and ⌘⌫, deleting one character instead of the
      // word or the line. The word / line is selected first; SuperDoc's Backspace (or Delete) then deletes the selection.
      case 'deleteWord': {
        if (!sel.empty) return;
        const d = paraDepth(sel.$head);
        if (d < 0) return;
        const back = a.dir === 'backward';
        if ((back ? textBefore : textAfter)(st.doc, sel.$head, d) === '') return; // at the paragraph's edge: SuperDoc joins
        modify(view, [['extend', a.dir, 'word']]);
        const now = view.state.selection;
        const limit = back ? sel.$head.start(d) : sel.$head.end(d);
        if (back ? now.from < limit : now.to > limit) select(view, sel.head, limit); // never into the next paragraph
        return;
      }
      case 'deleteLine': {
        if (!sel.empty) return;
        const d = paraDepth(sel.$head);
        if (d < 0 || textBefore(st.doc, sel.$head, d) === '') return;
        if (!homeEnd(view, 'Home', true)) modify(view, [['extend', 'backward', 'lineboundary']]);
        return;
      }
      // Defect: SuperDoc's Backspace removes exactly one UTF-16 code unit before the caret, so after an emoji or a flag it
      // left half of a surrogate pair in the text (saved into the .docx as a broken character). The whole character is
      // selected first. (Delete at the end of a run had the same fault.)
      case 'deleteGrapheme': {
        if (!sel.empty) return;
        const d = paraDepth(sel.$head);
        if (d < 0) return;
        const back = a.dir === 'backward';
        const near = back ? textBefore(st.doc, sel.$head, d).slice(-16) : textAfter(st.doc, sel.$head, d).slice(0, 16);
        const len = graphemeLength(near, a.dir);
        if (len < 2) return;
        const from = back ? sel.head - len : sel.head, to = back ? sel.head : sel.head + len;
        if (from < 0 || to > st.doc.content.size || st.doc.textBetween(from, to, '', LEAF) !== (back ? near.slice(-len) : near.slice(0, len))) return;
        select(view, from, to);
        return;
      }
      // Defect: ⇧← at the start of a list item did nothing (the browser stopped at the painted bullet in the hidden
      // editor and ProseMirror mapped that back to the same place), so a selection could not be extended backwards out
      // of a list item.
      case 'extendBack': {
        const $h = sel.$head;
        if (!$h) return;
        const d = paraDepth($h);
        if (d < 0 || !isListItem($h.node(d)) || textBefore(st.doc, $h, d) !== '') return;
        const before = $h.before(d);
        if (before <= 0) return;
        const prev = sel.constructor.findFrom(st.doc.resolve(before), -1, true);
        if (!prev) return;
        stop(e);
        select(view, sel.anchor, prev.head);
        return;
      }
      default:
    }
  }, true);

  // Paste: what the paste replaced, for the editing plugin's appendTransaction (set before the editor handles the
  // event, cleared after it).
  window.addEventListener('paste', (e) => {
    const ctx = editorOf(e.target);
    pending = null;
    if (!ctx || !isReady()) return;
    syncSelection(ctx.view);
    const types = e.clipboardData ? [...e.clipboardData.types] : [];
    if (!types.includes('text/html')) return;
    pending = pasteTarget(ctx.view.state);
    if (repasting) return;
    // HTML SuperDoc gets wrong is cleaned first, and pasted again as a paste event of its own (same handlers)
    const html = e.clipboardData.getData('text/html');
    const cleaned = cleanPastedHtml(html);
    if (cleaned === html) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const dt = new DataTransfer();
    for (const t of types) if (t !== 'text/html' && t !== 'Files') { try { dt.setData(t, e.clipboardData.getData(t)); } catch (err) { /* not a string type */ } }
    dt.setData('text/html', cleaned);
    repasting = true;
    try { ctx.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); } finally { repasting = false; pending = null; pastedImages = []; }
  }, true);
  window.addEventListener('paste', () => { pending = null; pastedImages = []; });
}

let repasting = false;
let pastedImages = []; // [{ token, src, width, height }] for the image tokens in the cleaned HTML

// ---- Pasted HTML --------------------------------------------------------------------------------------------------
// What SuperDoc 1.47.2's HTML paste (handleHtmlPaste, node_modules/superdoc/dist/chunks/SuperConverter-C6j7syaw.es.js
// :52839) gets wrong with what applications put on the clipboard, cleaned before it parses the HTML:
// - Images. SuperDoc reads no size from a pasted <img>, so every pasted image goes to its asynchronous upload path
//   (ImageRegistrationPlugin, create-headless-toolbar-BhyKBdG9.es.js:786/handleBrowserPath): the image is taken out
//   of the document at once and is to be put back later. In Slova it never came back (web images: the network is off),
//   and undoing the paste then broke the text: the image reappeared in place of the character after it and that
//   character was lost. Images with their data in the clipboard (data: PNG / GIF / JPEG) are now inserted directly
//   with their size; others (links to the web or to files) are left out, as before, but without the damage.
// - Pages / TextEdit / Safari HTML formats text through classes in a <style> block (span.s1 {font-weight: bold}),
//   which SuperDoc drops: bold, italic and colours were lost. The class rules are applied to the elements first.
//   (Word's own <style> is left alone: Word writes the formatting on the elements as well.)
// - Google Docs writes an empty paragraph between paragraphs as a bare <br>, which became a paragraph holding a line
//   break (an empty line twice as tall); now an empty paragraph.
// - Chrome ends HTML copied up to a paragraph's end with <br class="Apple-interchange-newline">, which became a line
//   break before the text after the paste; it only means "the copy ended at a paragraph end" and is removed.
const BLOCK = /^(P|DIV|H[1-6]|UL|OL|LI|TABLE|BLOCKQUOTE|PRE)$/;
function cleanPastedHtml(html) {
  if (!/<img|<style|Apple-interchange-newline|<br/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let changed = false;
  // class rules from <style> blocks (not Word's)
  if (!/urn:schemas-microsoft-com:office|class=["']?Mso/i.test(html)) {
    for (const st of doc.querySelectorAll('style')) {
      let sheet;
      try { sheet = new CSSStyleSheet(); sheet.replaceSync(st.textContent); } catch (e) { continue; }
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes('.')) continue;
        let els = [];
        try { els = doc.body.querySelectorAll(rule.selectorText); } catch (e) { continue; }
        for (const el of els) { el.setAttribute('style', rule.style.cssText + ' ' + (el.getAttribute('style') || '')); changed = true; }
      }
    }
  }
  for (const br of doc.querySelectorAll('br.Apple-interchange-newline')) { br.remove(); changed = true; }
  // a bare <br> between blocks (Google Docs' empty paragraph)
  for (const br of doc.querySelectorAll('br')) {
    const prev = br.previousElementSibling, next = br.nextElementSibling;
    const parent = br.parentElement;
    if (!parent || BLOCK.test(parent.tagName) || parent.tagName === 'SPAN') continue;
    if ((prev && BLOCK.test(prev.tagName)) && (!next || BLOCK.test(next.tagName))) {
      br.replaceWith(doc.createElement('p')); changed = true;
    }
  }
  pastedImages = [];
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    const natural = src.startsWith('data:') ? dataImageSize(src) : null;
    if (!natural) { img.remove(); changed = true; continue; }
    const w = parseFloat(img.getAttribute('width')) || parseFloat(img.style.width) || natural.width;
    const h = parseFloat(img.getAttribute('height')) || parseFloat(img.style.height) || Math.round(w * natural.height / natural.width);
    const token = '\u2060tkimg' + pastedImages.length + '\u2060';
    pastedImages.push({ token, src, width: w, height: h });
    img.replaceWith(doc.createTextNode(token));
    changed = true;
  }
  return changed ? '<meta charset="utf-8">' + doc.body.innerHTML : html;
}


// The image tokens of a cleaned paste, replaced by images of their size (at most the text width).
function insertPastedImages(editor, state) {
  const imgs = pastedImages;
  pastedImages = [];
  const type = state.schema.nodes.image;
  if (!type) return null;
  const found = [];
  state.doc.descendants((n, pos) => {
    if (!n.isText || !n.text.includes('\u2060tkimg')) return;
    for (const im of imgs) { const i = n.text.indexOf(im.token); if (i >= 0) found.push({ im, from: pos + i, to: pos + i + im.token.length }); }
  });
  if (!found.length) return null;
  let max = null;
  try { max = editor.getMaxContentSize(); } catch (e) { /* unknown */ }
  const tr = state.tr;
  for (const { im, from, to } of found.sort((a, b) => b.from - a.from)) {
    let { width, height } = im;
    if (max && max.width && width > max.width) { height = Math.round(height * max.width / width); width = max.width; }
    tr.replaceWith(from, to, type.create({ src: im.src, size: { width: Math.round(width), height: Math.round(height) } }));
  }
  return tr;
}

let pending = null;

// The paragraph a paste goes into: its container and index, and the text before / after the selection in it.
function pasteTarget(state) {
  const { $from, $to } = state.selection;
  const d = paraDepth($from);
  if (d < 0 || paraDepth($to) !== d || $from.before(d) !== $to.before(d)) return null;
  return { cStart: $from.start(d - 1), index: $from.index(d - 1), count: $from.node(d - 1).childCount,
    before: textBefore(state.doc, $from, d), after: textAfter(state.doc, $to, d), time: Date.now() };
}

// Defect: an inserted image (Insert ▸ Image, or pasted) could not be undone, and undoing a paste with an image
// damaged the text. SuperDoc's ImageRegistrationPlugin (create-headless-toolbar-BhyKBdG9.es.js:786) registers a new
// image in a second step of the same undo event; undoing the event first restores the unregistered image and then
// removes it, and the plugin, seeing an unregistered image, "registers" it at a position it does not map correctly
// past the removal: on a text node that throws (the undo is refused: nothing happens), on another node it rewrites
// that node (a character was lost). Undo and redo replay the registration from the history themselves, so the
// plugin is not shown history transactions. (PM calls plugin.spec.appendTransaction at each transaction.)
function guardImageRegistration(plugins) {
  const reg = plugins.find(p => p.key === 'ImageRegistration$');
  if (!reg || !reg.spec || typeof reg.spec.appendTransaction !== 'function' || reg.spec.appendTransaction.tekstGuarded) return;
  const original = reg.spec.appendTransaction;
  const guarded = function (trs, oldState, newState) {
    const own = trs.filter(tr => !tr.getMeta('history$'));
    if (own.length === trs.length) return original.call(this, trs, oldState, newState);
    return own.length ? original.call(this, own, oldState, newState) : null;
  };
  guarded.tekstGuarded = true;
  reg.spec.appendTransaction = guarded;
}

// The editing plugin, added to each editor SuperDoc creates (attachEditing(superdoc.activeEditor) on editor ready).
// Edit ▸ Paste and Match Style (macOS) / Paste as Plain Text: `text` (the clipboard's text/plain) pasted into the editor
// as a paste event carrying only text/plain, through the same handlers as a paste: SuperDoc's plain-text paste gives
// it the formatting at the caret, and the editing plugin's transformPasted gives several lines the paragraph's
// formatting (list item, heading). It replaces the selection and is one undo step. Returns false if there was nothing.
export function pastePlainText(editor, text) {
  const t = plainPasteText(text);
  const view = editor && editor.view;
  if (!t || !view || !view.dom) return false;
  const dt = new DataTransfer();
  dt.setData('text/plain', t);
  view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  return true;
}

export function attachEditing(editor) {
  if (!editor || !editor.state || typeof editor.registerPlugin !== 'function') return;
  const plugins = editor.state.plugins;
  const Plugin = plugins[0].constructor;
  const keyed = plugins.find(p => p.spec && p.spec.key);
  if (!keyed) return;
  if (plugins.some(p => typeof p.key === 'string' && p.key.startsWith('tekstEditing$'))) return; // already attached
  guardImageRegistration(plugins);
  const key = new keyed.spec.key.constructor('tekstEditing');
  editor.registerPlugin(new Plugin({
    key,
    props: {
      // Defect: plain text with several lines pasted into a list item or a heading made new paragraphs without the
      // paragraph's formatting, and the text after the caret went into the last of them: the rest of the list item
      // fell out of the list (the rest of a heading became body text). The pasted lines now take the formatting of
      // the paragraph they are pasted into, like Word's "Keep Text Only".
      transformPasted(slice, view, plain) {
        if (!plain || slice.content.childCount < 2) return slice;
        const $from = view.state.selection.$from;
        const d = paraDepth($from);
        if (d < 0) return slice;
        const dest = $from.node(d);
        let changed = false;
        const kids = [];
        slice.content.forEach((n) => {
          if (n.type !== dest.type) { kids.push(n); return; }
          const attrs = { ...n.attrs };
          for (const k of ['paragraphProperties', 'numberingProperties']) if (k in attrs) attrs[k] = dest.attrs[k];
          if ('listRendering' in attrs) attrs.listRendering = null;
          kids.push(n.type.create(attrs, n.content, n.marks));
          changed = true;
        });
        return changed ? new slice.constructor(slice.content.constructor.fromArray(kids), slice.openStart, slice.openEnd) : slice;
      },
    },
    // Defect: several paragraphs of HTML (a web page, Pages, …) pasted inside a paragraph were inserted as separate
    // paragraphs, cutting the paragraph in two, and the caret was put at the start of the paragraph after the pasted
    // text (after a paste at a paragraph's end that is the next paragraph: typing went there). Now the first pasted
    // paragraph joins the text before the caret and the last one the text after it, as in Word, and the caret is put
    // at the end of the pasted text. Lists and tables are not merged into the paragraph, only the caret is fixed.
    appendTransaction(trs, oldState, newState) {
      if (pastedImages.length && trs.some(tr => tr.docChanged)) { const t = insertPastedImages(editor, newState); if (t) return t; }
      const kept = keepSelectionOnListToggle(trs, oldState, newState);
      if (kept) return kept;
      const p = pending;
      if (!p || !trs.some(tr => tr.docChanged)) return null;
      pending = null;
      if (Date.now() - p.time > 2000) return null;
      return fixHtmlPaste(p, newState);
    },
  }));
}

// Defect: turning bullets or numbering on or off (toolbar, menu, ⌘⇧7/8) moved a caret to the end of its paragraph and
// widened a selection to whole paragraphs. The selection is put back where it was, as in Word. Recognised as a
// transaction that only changes node attributes, changes the numbering of the selection's paragraph and sets the selection.
function keepSelectionOnListToggle(trs, oldState, newState) {
  if (!trs.some(tr => tr.docChanged && tr.selectionSet)) return null;
  const old = oldState.selection;
  const d = paraDepth(old.$from);
  if (d < 0) return null;
  const before = old.$from.node(d);
  let pos = old.$from.before(d);
  for (const tr of trs) pos = tr.mapping.map(pos);
  const after = newState.doc.nodeAt(pos);
  if (!after || after.type !== before.type || after.textContent !== before.textContent) return null;
  const numbering = n => JSON.stringify((n.attrs.paragraphProperties || {}).numberingProperties || null);
  if (numbering(before) === numbering(after)) return null;
  if (!trs.every(tr => tr.steps.every(s => ['replaceAround', 'attr'].includes(s.toJSON().stepType)))) return null;
  let sel = old;
  for (const tr of trs) sel = sel.map(tr.doc, tr.mapping);
  return sel.eq(newState.selection) ? null : newState.tr.setSelection(sel);
}

function fixHtmlPaste(p, state) {
  const doc = state.doc;
  if (p.cStart > doc.content.size) return null;
  const container = doc.resolve(p.cStart).parent;
  const delta = container.childCount - p.count;
  if (delta < 1 || p.index + delta >= container.childCount) return null; // one paragraph: pasted inline already
  const kids = [];
  container.forEach(n => kids.push(n));
  const i = p.index;
  const head = kids[i], tail = kids[i + delta];
  const hasHead = p.before !== '' && head.type.name === 'paragraph' && head.textContent === p.before;
  const hasTail = p.after !== '' && tail.type.name === 'paragraph' && tail.textContent === p.after;
  if ((p.before !== '' && !hasHead) || (p.after !== '' && !hasTail) || (!hasHead && !hasTail)) return null; // not the expected shape
  const first = i + (hasHead ? 1 : 0), last = i + delta - (hasTail ? 1 : 0);
  if (first > last) return null;
  const posOf = (idx) => { let pos = p.cStart; for (let k = 0; k < idx; k++) pos += kids[k].nodeSize; return pos; };
  const plainPara = n => n.type.name === 'paragraph' && !isListItem(n);
  const tr = state.tr;
  const end = posOf(last) + kids[last].nodeSize - 1; // end of the last pasted paragraph's content
  if (hasTail && plainPara(kids[last])) {
    const at = posOf(last + 1);
    tr.join(at);
    tr.setNodeMarkup(tr.mapping.map(posOf(last)), null, { ...tail.attrs }); // the merged paragraph keeps the original's formatting
  }
  if (hasHead && plainPara(kids[first])) tr.join(posOf(first));
  const caret = tr.mapping.map(end, -1);
  tr.setSelection(state.selection.constructor.near(tr.doc.resolve(caret), -1));
  return tr;
}

// ---- Selection highlight ------------------------------------------------------------------------------------------
// Defects in SuperDoc 1.47.2's painted selection (computeSelectionRectsFromDom → collectClientRectsByLine,
// node_modules/superdoc/dist/chunks/src-BurJVv36.es.js ~113555/113741): a painted line that lies wholly inside the
// selection is highlighted with the line box, i.e. the full width between the margins, whatever the text's length or
// alignment (a triple-clicked paragraph's short last line, centred headings, list items' bullet indent); and a selected
// paragraph mark, and the space a line wraps at, were not shown at all, so selecting only those showed nothing. After SuperDoc draws its
// rectangles they are trimmed to the line's painted content, and a selected paragraph mark or wrap space gets a small
// space-wide highlight after the line's text, as in Word. Only the overlay is touched (the drawn rectangles), never the document.
const MARK = 'tk-sel-mark';
const RECT = 'presentation-editor__selection-rect';
let watchedLayer = null;
let layerObserver = null;

function contentBox(line) {
  let l = Infinity, r = -Infinity;
  for (const el of line.querySelectorAll('[data-pm-start]')) {
    for (const b of el.getClientRects()) if (b.width > 0 || el.classList.contains('superdoc-text-run')) { l = Math.min(l, b.left); r = Math.max(r, b.right); }
  }
  return l <= r ? { left: l, right: r } : null;
}

export function fixSelectionHighlight(layer, editor) {
  for (const n of layer.querySelectorAll('.' + MARK)) n.remove();
  if (!editor || !editor.state) return;
  const sel = editor.state.selection;
  // Never more than one caret, and none beside a selection (defensive: see "two carets" in the README)
  const carets = [...layer.querySelectorAll('.presentation-editor__selection-caret')];
  carets.forEach((c, i) => { if (!sel.empty || i < carets.length - 1) c.style.display = 'none'; });
  if ((editor.options && editor.options.isHeaderOrFooter) || sel.empty || sel.$anchorCell || !sel.$from) return;
  const doc = editor.state.doc;
  const lb = layer.getBoundingClientRect();
  const scale = layer.offsetWidth ? lb.width / layer.offsetWidth : 1;
  if (!(scale > 0)) return;
  const lines = [...document.querySelectorAll('#editor .superdoc-page .superdoc-line[data-pm-start]')]
    // (a few positions of slack before sel.from: a paragraph's content ends after its last line's text, past the run)
    .filter(l => +l.dataset.pmEnd >= sel.from - 8 && +l.dataset.pmStart <= sel.to && !l.closest('.superdoc-page-header, .superdoc-page-footer'));
  if (!lines.length) return;
  const rects = [...layer.querySelectorAll('.' + RECT)].map(el => ({ el, b: el.getBoundingClientRect() }));
  for (const line of lines) {
    const box = line.getBoundingClientRect();
    const content = contentBox(line);
    const start = +line.dataset.pmStart, end = +line.dataset.pmEnd;
    // what follows the line's text is selected: the paragraph mark (last line) or the space the line wraps at
    let markSelected = false;
    if (end <= doc.content.size) {
      const $s = doc.resolve(Math.min(start, doc.content.size));
      const d = paraDepth($s);
      if (d > 0) {
        const pEnd = $s.end(d);
        const last = end >= pEnd || doc.textBetween(end, pEnd, '', LEAF) === '';
        markSelected = last ? sel.from <= pEnd && sel.to > pEnd : sel.from <= end && sel.to > end;
      }
    }
    const left = content ? content.left : box.left;
    const right = content ? content.right : box.left;
    // trim rectangles that are this line's full box (SuperDoc's whole-line case)
    let drawnRight = null;
    for (const r of rects) {
      if (Math.abs(r.b.top - box.top) > 1.5 || Math.abs(r.b.height - box.height) > 1.5 || r.b.right <= box.left || r.b.left >= box.right) continue;
      let l = r.b.left, rr = r.b.right;
      if (l < left - 1 && sel.from <= start) l = left;
      if (rr > right + 1 && sel.to >= end) rr = right;
      if (l !== r.b.left || rr !== r.b.right) {
        if (rr - l < 0.5) { r.el.style.display = 'none'; continue; }
        r.el.style.left = ((l - lb.left) / scale) + 'px';
        r.el.style.width = ((rr - l) / scale) + 'px';
      }
      drawnRight = Math.max(drawnRight == null ? -Infinity : drawnRight, rr);
    }
    if (!markSelected) continue;
    // the paragraph mark: a space-wide block after the text (after the drawn highlight if that ends later)
    const x = drawnRight != null && drawnRight > right - 1 ? Math.max(drawnRight, right) : right;
    const w = Math.max(4, box.height * 0.3);
    const m = document.createElement('div');
    m.className = RECT + ' ' + MARK;
    Object.assign(m.style, { position: 'absolute', left: ((x - lb.left) / scale) + 'px', top: ((box.top - lb.top) / scale) + 'px',
      width: (w / scale) + 'px', height: (box.height / scale) + 'px', borderRadius: '2px', pointerEvents: 'none' });
    layer.appendChild(m);
  }
}

// Defect: in a painted line with a tab, SuperDoc 1.47.2 places each run absolutely (style left). Its spelling underline
// cuts a run with a misspelt word into pieces (replaceSpanWithSiblings, node_modules/superdoc/dist/chunks/
// src-BurJVv36.es.js:87291) and copies every attribute to each piece, the style's `left` too: all pieces of the run
// were painted at the run's start, on top of each other (seen after a Tab at a paragraph's start, with Bosnian words
// marked misspelt). The pieces are put side by side again, from the run's left, each after the previous one's width.
const SPLIT = 'data-sd-proofing-split';
function fixSplitRuns(original) {
  if (!original || original.style.position !== 'absolute') return;
  const pieces = [];
  for (let e = original.previousElementSibling; e && e.hasAttribute(SPLIT); e = e.previousElementSibling) pieces.unshift(e);
  if (pieces.length < 2) return;
  const lefts = stackLefts(parseFloat(original.style.left), pieces.map(p => p.getBoundingClientRect().width / scaleOf(p)));
  pieces.forEach((p, i) => { p.style.left = lefts[i] + 'px'; });
}
// the page's zoom: painted size / layout size of the nearest positioned box
function scaleOf(el) {
  const box = el.closest('.superdoc-line') || el.parentElement;
  const w = box && box.offsetWidth;
  return w ? (box.getBoundingClientRect().width / w) || 1 : 1;
}
export function watchSplitRuns(root) {
  if (!root || typeof MutationObserver !== 'function') return;
  new MutationObserver((records) => {
    const originals = new Set();
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.hasAttribute(SPLIT)) {
          let o = n.nextElementSibling;
          while (o && o.hasAttribute(SPLIT)) o = o.nextElementSibling;
          if (o && o.getAttribute('data-sd-proofing') === 'original') originals.add(o);
        } else if (n.querySelector && n.querySelector('[' + SPLIT + ']')) {
          for (const o of n.querySelectorAll('[data-sd-proofing="original"]')) originals.add(o);
        }
      }
    }
    for (const o of originals) { try { fixSplitRuns(o); } catch (e) { /* never break the page */ } }
  }).observe(root, { childList: true, subtree: true });
}

// Watch SuperDoc's local selection layer (a new one after an editor rebuild): re-checked on each editor ready and on
// every key / pointer release, cheaply (one querySelector).
export function watchSelectionLayer(getEditor) {
  const layer = document.querySelector('.presentation-editor__selection-layer--local');
  if (!layer || layer === watchedLayer) return;
  if (layerObserver) layerObserver.disconnect();
  watchedLayer = layer;
  layerObserver = new MutationObserver(() => {
    try { fixSelectionHighlight(layer, getEditor()); } catch (e) { /* never break the overlay */ }
    layerObserver.takeRecords(); // our own changes
  });
  layerObserver.observe(layer, { childList: true });
}
