'use strict';
// Scene summaries on the ProseMirror document: the synopsis blocks directly after a scene heading
// (src/shared/summary.js). A plugin marks them so the script view can show them as summary boxes (or hide
// them), and helpers read and replace a scene's summary as one transaction.
const { Plugin, PluginKey, TextSelection, Selection } = require('prosemirror-state');
const { Mapping } = require('prosemirror-transform');
const { Decoration, DecorationSet } = require('prosemirror-view');
const { schema } = require('./schema');
const { paragraphsOf } = require('../../shared/summary');

const key = new PluginKey('summaries');

// [{ index (scene block index), pos (before the heading), from, to (the synopsis run, document positions),
//    paragraphs }] for every scene heading, in order.
function sceneSummaries(doc) {
  const out = [];
  let cur = null;
  doc.forEach((node, offset, index) => {
    if (node.type.name === 'scene') {
      cur = { index, pos: offset, from: offset + node.nodeSize, to: offset + node.nodeSize, paragraphs: [], open: true };
      out.push(cur);
      return;
    }
    if (cur && cur.open && node.type.name === 'synopsis') { cur.paragraphs.push(node.textContent); cur.to = offset + node.nodeSize; return; }
    if (cur) cur.open = false;
  });
  for (const s of out) delete s.open;
  return out;
}

// The scene heading block index of the k-th scene (or -1).
function sceneBlockIndex(doc, k) {
  const s = sceneSummaries(doc)[k];
  return s ? s.index : -1;
}

// A transaction step on `tr` that makes `text` the summary of the scene whose heading is block `index`.
function setSummaryTr(tr, index, text) {
  const s = sceneSummaries(tr.doc).find(x => x.index === index);
  if (!s) return tr;
  const nodes = paragraphsOf(text).map(p => schema.nodes.synopsis.create(null, schema.text(p)));
  if (s.from === s.to && !nodes.length) return tr;
  tr.replaceWith(s.from, s.to, nodes);
  return tr;
}

function decorate(doc) {
  const decos = [];
  for (const s of sceneSummaries(doc)) {
    let pos = s.from;
    s.paragraphs.forEach((_p, i) => {
      const node = doc.nodeAt(pos);
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'summary' + (i === 0 ? ' summary-first' : '') + (i === s.paragraphs.length - 1 ? ' summary-last' : '') }));
      pos += node.nodeSize;
    });
  }
  return DecorationSet.create(doc, decos);
}

const summariesPlugin = () => new Plugin({
  key,
  state: {
    init: (_c, state) => decorate(state.doc),
    apply: (tr, prev) => (tr.docChanged ? decorate(tr.doc) : prev),
  },
  props: { decorations: state => key.getState(state) },
});

// ---- hidden elements: the script view never shows scene summaries, sections ("# Act One") or stray
// synopses. They stay in the document (so files keep them byte for byte) as always-hidden nodes, and these
// guards keep the caret out of them and stop ordinary editing from joining into or deleting them.

const HIDDEN = new Set(['section', 'synopsis']);
const isHidden = node => !!node && HIDDEN.has(node.type.name);

// [from, to) ranges of every run of consecutive hidden top-level nodes
function hiddenRuns(doc) {
  const out = [];
  let cur = null;
  doc.forEach((node, offset) => {
    if (isHidden(node)) {
      if (!cur) { cur = { from: offset, to: offset }; out.push(cur); }
      cur.to = offset + node.nodeSize;
    } else cur = null;
  });
  return out;
}

// [from, to) ranges of every summary run (with its heading's position)
function summaryRanges(doc) {
  return sceneSummaries(doc).filter(s => s.paragraphs.length).map(s => ({ from: s.from, to: s.to, heading: s.pos }));
}

const inRange = (pos, r) => pos > r.from && pos < r.to;

// end of the visible textblock before `pos` / start of the one after it (null when there is none)
function visibleBefore(doc, pos) { const s = Selection.findFrom(doc.resolve(pos), -1, true); return s ? s.$head.pos : null; }
function visibleAfter(doc, pos) { const s = Selection.findFrom(doc.resolve(pos), 1, true); return s ? s.$head.pos : null; }

// A selection end inside a hidden run is moved out, in the direction of travel (or the other way at the
// document's ends).
function outOfHidden(doc, pos, dir, runs) {
  const r = runs.find(x => inRange(pos, x));
  if (!r) return null;
  const fwd = visibleAfter(doc, r.to), back = visibleBefore(doc, r.from);
  return dir > 0 ? (fwd ?? back ?? pos) : (back ?? fwd ?? pos);
}

// appendTransaction: (1) a summary whose heading was deleted is deleted with it (same undo step); a heading
// converted to another element keeps its text (as a hidden stray synopsis, kept in the file); (2) the caret
// never rests in a hidden element.
function guardTransactions(trs, oldState, newState) {
  let tr = null;
  const get = () => (tr || (tr = newState.tr));
  if (trs.some(t => t.docChanged)) {
    const mapping = new Mapping();
    for (const t of trs) mapping.appendMapping(t.mapping);
    const olds = sceneSummaries(oldState.doc).filter(s => s.paragraphs.length);
    const removals = [];
    for (const s of olds) {
      const sm = mapping.mapResult(s.from, 1);
      if (sm.deleted) continue; // the summary went too (moved scene, deleted range)
      const $r = newState.doc.resolve(sm.pos);
      if ($r.depth !== 0) continue;
      const idx = $r.index(0);
      if (idx > 0 && newState.doc.child(idx - 1).type.name === 'scene') continue; // still attached
      if (idx >= newState.doc.childCount || newState.doc.child(idx).type.name !== 'synopsis') continue;
      // converted heading: its node is still right before the run, where the old heading maps to
      const prevPos = sm.pos - (idx > 0 ? newState.doc.child(idx - 1).nodeSize : 0);
      if (idx > 0 && mapping.map(s.pos, 1) === prevPos) continue;
      let end = sm.pos;
      for (let k = idx; k < idx + s.paragraphs.length && k < newState.doc.childCount && newState.doc.child(k).type.name === 'synopsis'; k++) end += newState.doc.child(k).nodeSize;
      removals.push([sm.pos, end]);
    }
    for (const [from, to] of removals.sort((a, b) => b[0] - a[0])) get().delete(from, to);
  }
  const doc = tr ? tr.doc : newState.doc;
  const sel = tr ? tr.selection : newState.selection;
  const runs = hiddenRuns(doc);
  if (runs.length && runs.some(r => inRange(sel.head, r) || inRange(sel.anchor, r))) {
    const dir = sel.head >= oldState.selection.head ? 1 : -1;
    const head = outOfHidden(doc, sel.head, dir, runs) ?? sel.head;
    const anchor = outOfHidden(doc, sel.anchor, dir, runs) ?? sel.anchor;
    get().setSelection(TextSelection.create(get().doc, anchor, head));
  }
  return tr;
}

const guardPlugin = () => new Plugin({ appendTransaction: guardTransactions });

// Backspace at the start of an element that follows hidden elements: nothing is joined into them; an empty
// element is removed and the caret goes to the end of the visible element before (if any).
function backspace(state, dispatch) {
  const { $head, empty } = state.selection;
  if (!empty || $head.depth !== 1 || $head.parentOffset !== 0 || $head.index(0) === 0) return false;
  const before = $head.before(1);
  if (!isHidden(state.doc.child($head.index(0) - 1))) return false;
  if (dispatch) {
    const tr = state.tr;
    const run = hiddenRuns(state.doc).find(x => x.to === before);
    if (!$head.parent.content.size && visibleBefore(state.doc, run.from) != null) tr.delete(before, before + $head.parent.nodeSize);
    const target = visibleBefore(tr.doc, tr.mapping.map(run.from));
    if (target != null) tr.setSelection(TextSelection.create(tr.doc, target));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

// Delete at the end of an element followed by hidden elements: never joins into them; an empty element after
// them is removed, otherwise nothing happens.
function deleteForward(state, dispatch) {
  const { $head, empty } = state.selection;
  if (!empty || $head.depth !== 1 || $head.parentOffset !== $head.parent.content.size) return false;
  const after = $head.after(1);
  const next = state.doc.nodeAt(after);
  if (!isHidden(next)) return false;
  const run = hiddenRuns(state.doc).find(x => x.from === after);
  const n = state.doc.nodeAt(run.to);
  if (dispatch && n && n.isTextblock && !n.content.size) dispatch(state.tr.delete(run.to, run.to + n.nodeSize));
  return true;
}

// Arrow keys across hidden elements, handled here rather than left to the browser: from the end (or last
// line) of an element forward past them, from the start (or first line) back to the visible element before.
// dir: 'left' | 'right' | 'up' | 'down'.
function arrow(dir) {
  return (state, dispatch, view) => {
    const { $head, empty } = state.selection;
    if (!empty || $head.depth !== 1) return false;
    const forward = dir === 'right' || dir === 'down';
    const atEdge = view ? view.endOfTextblock(dir) : (forward ? $head.parentOffset === $head.parent.content.size : $head.parentOffset === 0);
    if (!atEdge) return false;
    const idx = $head.index(0);
    const neighbour = forward ? state.doc.maybeChild(idx + 1) : (idx > 0 ? state.doc.child(idx - 1) : null);
    if (!isHidden(neighbour)) return false;
    const run = hiddenRuns(state.doc).find(x => (forward ? x.from === $head.after(1) : x.to === $head.before(1)));
    const pos = forward ? visibleAfter(state.doc, run.to) : visibleBefore(state.doc, run.from);
    if (pos != null && dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos)).scrollIntoView());
    return true; // nothing visible beyond: stay
  };
}

// Every key ProseMirror's baseKeymap binds to joinBackward / joinForward (prosemirror-commands pcBaseKeymap and,
// on macOS, macBaseKeymap) gets the guard, not only plain Backspace / Delete: ⌥⌫, ⌘⌫, ⇧⌫ and ⌃H would otherwise
// join the element after a scene heading into its hidden summary (the text vanished from the page), and ⌥⌦,
// ⌘⌦, ⌃D, ⌥D, ⌃⌥⌫ would pull the hidden summary into the heading. Away from hidden elements both guards return
// false and the default applies (word and line deletion stay native).
function guardKeys(platform) {
  const back = ['Backspace', 'Mod-Backspace', 'Shift-Backspace'];
  const fwd = ['Delete', 'Mod-Delete'];
  if (platform === 'darwin') { back.push('Alt-Backspace', 'Ctrl-h'); fwd.push('Alt-Delete', 'Ctrl-d', 'Alt-d', 'Ctrl-Alt-Backspace'); }
  const keys = {};
  for (const k of back) keys[k] = backspace;
  for (const k of fwd) keys[k] = deleteForward;
  return keys;
}

module.exports = { HIDDEN, guardKeys, hiddenRuns, arrow, guardPlugin, guardTransactions, backspace, deleteForward, summaryRanges, summariesPlugin, sceneSummaries, sceneBlockIndex, setSummaryTr };
