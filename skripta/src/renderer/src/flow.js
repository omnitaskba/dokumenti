'use strict';
// Final Draft's element flow as ProseMirror commands: what Enter and Tab do in each element, the
// automatic conversions while typing, element changes (⌘1…⌘7), dual dialogue, centred action, page
// breaks and the outline elements. The rules themselves are plain tables (unit-tested in test/run.js).
const { TextSelection, NodeSelection } = require('prosemirror-state');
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

// Changes the type of the block at `pos` (upper-casing the text for scene, character, transition, shot).
function changeType(tr, pos, node, type) {
  const nodeType = schema.nodes[type];
  if (node.type === nodeType) return tr;
  tr.setNodeMarkup(pos, nodeType, attrsFor(type, node.attrs));
  if (UPPERCASE.has(type)) {
    const n = tr.doc.nodeAt(pos);
    n.forEach((child, offset) => {
      if (child.isText && child.text !== upper(child.text)) tr.replaceWith(pos + 1 + offset, pos + 1 + offset + child.nodeSize, schema.text(upper(child.text), child.marks));
    });
  }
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
    // at the start: a new empty element of the same kind above, the caret stays in this one
    tr.insert(pos, schema.nodes[type].create(attrsFor(type, type === 'character' ? {} : node.attrs)));
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  // in the middle: split, both halves keep the element type
  tr.split(sel.from, 1);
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
    view.dispatch(state.tr.replaceWith(from, to, schema.text(upper(text), marks)).scrollIntoView());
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
      changeType(tr, pos, tr.doc.nodeAt(pos), 'transition');
      view.dispatch(tr.scrollIntoView());
      return true;
    }
  }
  return false;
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
  nextOnEnter, tabTarget, shiftTabTarget, isTransitionText, currentBlock, changeType, setBlockText,
  endWithSummary, setElement, enter, tab, shiftTab, textInput, toggleDual, toggleCentered, insertPageBreak, insertElement, speechAt,
};
