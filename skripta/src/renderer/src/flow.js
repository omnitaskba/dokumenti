'use strict';
// Final Draft's element flow as ProseMirror commands: what Enter and Tab do in each element, the
// automatic conversions while typing, element changes (⌘1…⌘7), dual dialogue, centred action, page
// breaks and the outline elements. The rules themselves are plain tables (unit-tested in test/run.js).
const { TextSelection, NodeSelection, Plugin, PluginKey } = require('prosemirror-state');
const { Fragment } = require('prosemirror-model');
const { schema, UPPERCASE, attrsFor } = require('./schema');

// Enter at the end of an element: the element that follows.
const NEXT_ON_ENTER = {
  scene: 'action', action: 'action', character: 'dialogue', parenthetical: 'dialogue', dialogue: 'action',
  transition: 'scene', shot: 'action', lyrics: 'lyrics', section: 'scene', synopsis: 'action', note: 'action', page_break: 'action',
};
// Tab in an empty element: what it turns into (Shift-Tab goes the other way).
const TAB_EMPTY = { action: 'character', character: 'transition', transition: 'scene', scene: 'action', dialogue: 'parenthetical', parenthetical: 'dialogue', shot: 'action', lyrics: 'dialogue' };
const SHIFT_TAB_EMPTY = { action: 'scene', character: 'action', transition: 'character', scene: 'transition', dialogue: 'character', parenthetical: 'dialogue', shot: 'action', lyrics: 'dialogue' };
// ⌘1…⌘7
const SHORTCUT_TYPES = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot'];
// Typed at the start of an action: becomes a scene heading (what the Fountain parser recognises).
const SCENE_START = /^(?:int\.?\/ext|ext\.?\/int|int|ext|est|i\/e|e\/i)[. ]$/i;
// An upper-case action line ending in TO: is a transition (Fountain's rule).
const isTransitionText = t => /^[^a-zčćžšđ]*TO:$/.test(t.trim()) && t.trim().length > 3;

function nextOnEnter(type) { return NEXT_ON_ENTER[type] || 'action'; }
function tabTarget(type) { return TAB_EMPTY[type] || null; }
function shiftTabTarget(type) { return SHIFT_TAB_EMPTY[type] || null; }

// The top-level block around the selection head: { node, pos (before it), index, $pos }.
function currentBlock(state) {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.node.isBlock) {
    const $p = sel.$from;
    return { node: sel.node, pos: sel.from, index: $p.index(0), $pos: $p };
  }
  const $p = sel.$head;
  if ($p.depth < 1) return null;
  return { node: $p.node(1), pos: $p.before(1), index: $p.index(0), $pos: $p };
}

const upper = s => s.toLocaleUpperCase();

// Replaces the text of the block at `pos` (keeps marks of the first run only when the text is the same length).
function setBlockText(tr, pos, node, text) {
  const from = pos + 1, to = pos + 1 + node.content.size;
  if (text) tr.replaceWith(from, to, schema.text(text));
  else tr.delete(from, to);
  return tr;
}

// Upper-cases the text between from and to that lies in scene/character/transition/shot elements (marks kept).
// The selection stays where it was: replacing a text run would otherwise map a caret inside it to the run's end.
function upperRange(tr, from, to) {
  const sel = tr.selection;
  const keep = sel instanceof TextSelection ? { anchor: sel.anchor, head: sel.head } : null;
  const size = tr.doc.content.size;
  const runs = [];
  tr.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isText || !parent || !UPPERCASE.has(parent.type.name)) return;
    const s = Math.max(from, pos), e = Math.min(to, pos + node.nodeSize);
    const text = node.text.slice(s - pos, e - pos);
    if (text && text !== upper(text)) runs.push([s, e, upper(text), node.marks]);
  });
  if (!runs.length) return tr;
  for (const [s, e, text, marks] of runs.reverse()) tr.replaceWith(s, e, schema.text(text, marks));
  if (keep && tr.doc.content.size === size) tr.setSelection(TextSelection.create(tr.doc, keep.anchor, keep.head));
  return tr;
}

// Changes the type of the block at `pos` (upper-casing the text for scene, character, transition, shot).
function changeType(tr, pos, node, type) {
  const nodeType = schema.nodes[type];
  if (node.type === nodeType) return tr;
  tr.setNodeMarkup(pos, nodeType, attrsFor(type, node.attrs));
  if (UPPERCASE.has(type)) upperRange(tr, pos + 1, pos + 1 + tr.doc.nodeAt(pos).content.size);
  return tr;
}

// ⌘1…⌘7 / the element picker: every block the selection touches becomes `type`.
function setElement(type) {
  return (state, dispatch) => {
    if (!schema.nodes[type] || type === 'page_break') return false;
    const { from, to } = state.selection;
    const tr = state.tr;
    const targets = [];
    state.doc.nodesBetween(from, Math.max(to, from), (node, pos) => {
      if (node.isTextblock) targets.push(pos);
      return false;
    });
    if (!targets.length) return false;
    for (const pos of targets) changeType(tr, pos, tr.doc.nodeAt(pos), type);
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  };
}

// Inserts a new block of `type` (with optional text and caret offset) after the block at `pos`.
// After a scene heading, its summary (the hidden synopsis run right after it) belongs to it: new elements go
// after that run, so the summary stays attached to its heading.
function endWithSummary(doc, pos, node) {
  let at = pos + node.nodeSize;
  if (node.type.name !== 'scene') return at;
  for (let n = doc.nodeAt(at); n && n.type.name === 'synopsis'; n = doc.nodeAt(at)) at += n.nodeSize;
  return at;
}

function insertAfter(tr, pos, node, type, text = '', caret = null) {
  const at = endWithSummary(tr.doc, pos, node);
  const content = text ? schema.text(text) : null;
  tr.insert(at, schema.nodes[type].create(attrsFor(type), content));
  tr.setSelection(TextSelection.create(tr.doc, at + 1 + (caret == null ? text.length : caret)));
  return tr;
}

function enter(state, dispatch) {
  // a selection is deleted first; the rest works on the result, in the same transaction
  const tr = state.tr;
  if (!state.selection.empty && !(state.selection instanceof NodeSelection)) tr.deleteSelection();
  const sel = tr.selection;
  const cur = currentBlock({ selection: sel });
  if (!cur) return false;
  const { node, pos } = cur;
  let type = node.type.name;
  if (sel instanceof NodeSelection || type === 'page_break') {
    if (dispatch) dispatch(insertAfter(tr, pos, node, 'action').scrollIntoView());
    return true;
  }
  const text = node.textContent;
  // an empty element: back to action (an empty action stays as it is)
  if (!text.trim()) {
    if (type !== 'action') changeType(tr, pos, node, 'action');
    if (dispatch && tr.docChanged) dispatch(tr.scrollIntoView());
    return true;
  }
  const offset = sel.$head.parentOffset;
  const atEnd = offset === node.content.size;
  // a line ending in TO: is a transition
  if (type === 'action' && atEnd && !node.attrs.centered && isTransitionText(text)) {
    changeType(tr, pos, node, 'transition');
    type = 'transition';
  }
  // in a parenthetical, Enter before the closing bracket leaves it
  if (type === 'parenthetical' && /^\)\s*$/.test(text.slice(offset))) {
    if (dispatch) dispatch(insertAfter(tr, pos, tr.doc.nodeAt(pos), 'dialogue').scrollIntoView());
    return true;
  }
  if (atEnd) {
    if (dispatch) dispatch(insertAfter(tr, pos, tr.doc.nodeAt(pos), nextOnEnter(type)).scrollIntoView());
    return true;
  }
  if (offset === 0) {
    // at the start: a new empty element of the same kind above, the caret stays in this one (a new element never
    // takes over a locked scene number: two headings would carry the same "7A")
    tr.insert(pos, schema.nodes[type].create(attrsFor(type, type === 'character' || type === 'scene' ? {} : node.attrs)));
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  // in the middle: split, both halves keep the element type; a locked scene number stays with the first half
  tr.split(sel.from, 1, type === 'scene' ? [{ type: node.type, attrs: attrsFor('scene') }] : undefined);
  // a dual-dialogue cue: the flag stays on the half that keeps the dialogue after it (the second), so that speech
  // stays the right column; the first half is a plain cue (Enter at the start makes a plain empty cue above, too)
  if (type === 'character' && node.attrs.dual) tr.setNodeMarkup(pos, null, { ...node.attrs, dual: false });
  if (dispatch) dispatch(tr.scrollIntoView());
  return true;
}

function tab(state, dispatch) {
  const cur = currentBlock(state);
  if (!cur) return false;
  const { node, pos } = cur;
  const type = node.type.name;
  if (type === 'page_break') return true;
  const text = node.textContent;
  const tr = state.tr;
  if (!text.trim()) {
    const target = tabTarget(type);
    if (!target) return true;
    changeType(tr, pos, node, target);
    if (target === 'parenthetical') {
      setBlockText(tr, pos, tr.doc.nodeAt(pos), '()');
      tr.setSelection(TextSelection.create(tr.doc, pos + 2));
    }
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  const offset = state.selection.$head.parentOffset;
  const atEnd = offset === node.content.size;
  if (type === 'dialogue' || type === 'lyrics') {
    // a parenthetical after this line of dialogue (or between its two halves)
    if (atEnd) insertAfter(tr, pos, node, 'parenthetical', '()', 1);
    else {
      tr.split(state.selection.from, 1);
      const p = tr.mapping.map(pos);
      insertAfter(tr, p, tr.doc.nodeAt(p), 'parenthetical', '()', 1);
    }
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  if (type === 'parenthetical') {
    if (dispatch) dispatch(insertAfter(tr, pos, node, 'dialogue').scrollIntoView());
    return true;
  }
  if (type === 'action' && atEnd) {
    if (dispatch) dispatch(insertAfter(tr, pos, node, 'character').scrollIntoView());
    return true;
  }
  return true; // Tab never leaves the script
}

function shiftTab(state, dispatch) {
  const cur = currentBlock(state);
  if (!cur) return false;
  const { node, pos } = cur;
  const type = node.type.name;
  const text = node.textContent;
  if (type === 'page_break') return true;
  if (!text.trim() || (type === 'parenthetical' && text.trim() === '()')) {
    const target = shiftTabTarget(type);
    if (!target) return true;
    const tr = state.tr;
    if (type === 'parenthetical') setBlockText(tr, pos, node, '');
    changeType(tr, pos, tr.doc.nodeAt(pos), target);
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  return true;
}

// handleTextInput: upper case in scene/character/transition/shot; "(" in an empty dialogue starts a
// parenthetical; int./ext. at the start of an action makes it a scene heading; "TO:" ends a transition.
function textInput(view, from, to, text) {
  // an IME / dead-key composition (´ then e) is never replaced while it runs: that would double the composed
  // letter. capsPlugin upper-cases it once the composition has ended.
  if (view.composing) return false;
  const state = view.state;
  const $from = state.doc.resolve(from);
  if ($from.depth < 1 || !$from.parent.isTextblock) return false;
  const node = $from.parent;
  const type = node.type.name;
  const pos = $from.before(1);
  const marks = state.storedMarks || $from.marks();
  if (type === 'dialogue' && text === '(' && !node.textContent.trim()) {
    const tr = state.tr;
    changeType(tr, pos, node, 'parenthetical');
    setBlockText(tr, pos, tr.doc.nodeAt(pos), '()');
    tr.setSelection(TextSelection.create(tr.doc, pos + 2));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (UPPERCASE.has(type) && text !== upper(text)) {
    // the caret goes after the typed letter (typed over a selection, the mapping would leave the letter selected,
    // and the next letter would replace it)
    const up = upper(text);
    const tr = state.tr.replaceWith(from, to, schema.text(up, marks));
    tr.setSelection(TextSelection.create(tr.doc, from + up.length));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (type === 'action' && !node.attrs.centered) {
    const before = node.textBetween(0, $from.parentOffset) + text;
    const after = node.textBetween($from.parentOffset + (to - from), node.content.size);
    if (!after && SCENE_START.test(before)) {
      const tr = state.tr.replaceWith(from, to, schema.text(text, marks));
      changeType(tr, pos, tr.doc.nodeAt(pos), 'scene');
      tr.setSelection(TextSelection.create(tr.doc, pos + 1 + before.length));
      view.dispatch(tr.scrollIntoView());
      return true;
    }
    if (!after && text === ':' && isTransitionText(before)) {
      const tr = state.tr.replaceWith(from, to, schema.text(text, marks));
      tr.setSelection(TextSelection.create(tr.doc, from + text.length));
      changeType(tr, pos, tr.doc.nodeAt(pos), 'transition');
      view.dispatch(tr.scrollIntoView());
      return true;
    }
  }
  return false;
}

// Upper case for text that does not come through textInput: pasted or dropped text and IME / dead-key
// compositions in scene headings, character cues, transitions and shots. The screen shows these elements in
// capitals (CSS), the file and the PDF use the stored text, so the stored text must be capitals too. The ranges
// inserted by such transactions are collected (mapped through later ones) and upper-cased in one appended
// transaction once no composition is running; compositionend nudges it with an empty transaction.
const capsKey = new PluginKey('caps');

function insertedRanges(tr) {
  const out = [];
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_a, _b, start, end) => { if (end > start) out.push([rest.map(start, -1), rest.map(end, 1)]); });
  });
  return out;
}

function capsPlugin() {
  let viewRef = null;
  return new Plugin({
    key: capsKey,
    state: {
      init: () => [],
      apply(tr, ranges) {
        if (tr.getMeta(capsKey) === 'done') return [];
        let next = tr.docChanged ? ranges.map(([a, b]) => [tr.mapping.map(a, -1), tr.mapping.map(b, 1)]).filter(([a, b]) => b > a) : ranges;
        const ui = tr.getMeta('uiEvent');
        if (tr.docChanged && (ui === 'paste' || ui === 'drop' || tr.getMeta('composition') != null)) next = next.concat(insertedRanges(tr));
        return next;
      },
    },
    appendTransaction(_trs, _old, state) {
      const ranges = capsKey.getState(state);
      if (!ranges.length || (viewRef && viewRef.composing)) return null;
      const tr = state.tr;
      for (const [a, b] of ranges) upperRange(tr, Math.max(0, a), Math.min(tr.doc.content.size, b));
      return tr.setMeta(capsKey, 'done');
    },
    view(v) { viewRef = v; return {}; },
    props: {
      handleDOMEvents: {
        // ProseMirror ends a composition 20 ms after compositionend; then flush what it typed
        compositionend: (view) => {
          setTimeout(() => { if (!view.isDestroyed && !view.composing && capsKey.getState(view.state).length) view.dispatch(view.state.tr.setMeta(capsKey, 'flush')); }, 40);
          return false;
        },
      },
    },
  });
}

// The speech (character block index range) around the caret: { charIndex, start, end } or null.
function speechAt(doc, index) {
  const SPEECH = new Set(['character', 'parenthetical', 'dialogue', 'lyrics']);
  if (index < 0 || index >= doc.childCount || !SPEECH.has(doc.child(index).type.name)) return null;
  let i = index;
  while (i > 0 && doc.child(i).type.name !== 'character' && SPEECH.has(doc.child(i - 1).type.name)) i--;
  if (doc.child(i).type.name !== 'character') return null;
  let end = i + 1;
  while (end < doc.childCount && SPEECH.has(doc.child(end).type.name) && doc.child(end).type.name !== 'character') end++;
  return { charIndex: i, start: i, end };
}

// ⌘D: the current speech becomes the right side of a dual dialogue with the speech before it (or back).
function toggleDual(state, dispatch) {
  const cur = currentBlock(state);
  if (!cur) return false;
  const doc = state.doc;
  const sp = speechAt(doc, cur.index);
  if (!sp) return false;
  const charNode = doc.child(sp.charIndex);
  const prev = speechAt(doc, sp.charIndex - 1);
  let target = sp;
  // the caret in the LEFT speech of an existing pair: toggle the pair through its right side
  if (!charNode.attrs.dual) {
    const next = sp.end < doc.childCount ? speechAt(doc, sp.end) : null;
    if (!prev && next && doc.child(next.charIndex).attrs.dual) target = next;
    else if (!prev) return false;
  }
  if (!dispatch) return true;
  let pos = 0;
  for (let i = 0; i < target.charIndex; i++) pos += doc.child(i).nodeSize;
  const node = doc.child(target.charIndex);
  dispatch(state.tr.setNodeMarkup(pos, null, { ...node.attrs, dual: !node.attrs.dual }).setMeta('layoutNow', true));
  return true;
}

function toggleCentered(state, dispatch) {
  const tr = state.tr;
  let changed = false;
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      if (node.type.name !== 'action') changeType(tr, pos, node, 'action');
      const n = tr.doc.nodeAt(pos);
      tr.setNodeMarkup(pos, null, { ...n.attrs, centered: !node.attrs.centered || node.type.name !== 'action' });
      changed = true;
    }
    return false;
  });
  if (changed && dispatch) dispatch(tr.setMeta('layoutNow', true));
  return changed;
}

// Pasting several elements at the very start of a non-empty element (caret, no selection): the pasted elements
// keep their own types and the element at the caret keeps its own (ProseMirror's default merged the first pasted
// element into it, so a pasted scene heading became dialogue). wholeEnd (the paste ends with a line break or is
// whole elements): everything goes in before the element, which follows untouched, caret at its start. Otherwise
// the last pasted line joins the front of the element when both are of the same type (caret after it), and stays
// its own element when they are not (caret at its end). Returns the transaction, or null for ProseMirror's default
// (one element pasted inline, the middle or the end of an element, a selection).
function pasteAtStartTr(state, slice, wholeEnd) {
  const sel = state.selection;
  if (!sel.empty || !(sel instanceof TextSelection)) return null;
  const $p = sel.$from;
  if ($p.depth !== 1 || $p.parentOffset !== 0 || !$p.parent.content.size) return null;
  const nodes = [];
  slice.content.forEach(n => nodes.push(n));
  if (nodes.length < 2 || slice.openStart > 1 || slice.openEnd > 1 || !nodes.every(n => n.isBlock && (n.isTextblock || n.isAtom))) return null;
  const before = $p.before(1);
  const tr = state.tr;
  const last = nodes[nodes.length - 1];
  if (!wholeEnd && slice.openEnd === 1 && last.isTextblock && last.type === $p.parent.type) {
    const head = Fragment.from(nodes.slice(0, -1));
    tr.insert(before, head);
    const at = before + head.size + 1;
    tr.insert(at, last.content);
    tr.setSelection(TextSelection.create(tr.doc, at + last.content.size));
  } else {
    tr.insert(before, Fragment.from(nodes));
    const end = before + Fragment.from(nodes).size;
    tr.setSelection(wholeEnd || !last.isTextblock ? TextSelection.create(tr.doc, end + 1) : TextSelection.create(tr.doc, end - 1));
  }
  return tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste');
}

// A forced page break after the current element; the caret goes to the element after it.
function insertPageBreak(state, dispatch) {
  const cur = currentBlock(state);
  if (!cur) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  const at = endWithSummary(state.doc, cur.pos, cur.node);
  tr.insert(at, schema.nodes.page_break.create());
  const after = at + 1;
  const next = tr.doc.nodeAt(after);
  if (!next || !next.isTextblock) tr.insert(after, schema.nodes.action.create());
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  dispatch(tr.setMeta('layoutNow', true).scrollIntoView());
  return true;
}

// Insert ▸ Note / Section / Synopsis: a new element after the current one (an empty current element is converted).
function insertElement(type, level = 1) {
  return (state, dispatch) => {
    const cur = currentBlock(state);
    if (!cur) return false;
    if (!dispatch) return true;
    const tr = state.tr;
    if (cur.node.isTextblock && !cur.node.textContent.trim()) {
      changeType(tr, cur.pos, cur.node, type);
      if (type === 'section') tr.setNodeMarkup(cur.pos, null, { level });
    } else {
      insertAfter(tr, cur.pos, cur.node, type);
      if (type === 'section') tr.setNodeMarkup(tr.selection.$head.before(1), null, { level });
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

module.exports = {
  NEXT_ON_ENTER, TAB_EMPTY, SHIFT_TAB_EMPTY, SHORTCUT_TYPES, SCENE_START,
  nextOnEnter, tabTarget, shiftTabTarget, isTransitionText, currentBlock, changeType, setBlockText, upperRange, capsPlugin, pasteAtStartTr,
  endWithSummary, setElement, enter, tab, shiftTab, textInput, toggleDual, toggleCentered, insertPageBreak, insertElement, speechAt,
};
