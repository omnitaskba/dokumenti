'use strict';
// Find and replace inside the script (each element searched on its own; match case, whole words).
// Matches are highlighted with decorations; replace and replace-all are single undo steps.
const { Plugin, PluginKey, TextSelection } = require('prosemirror-state');
const { Decoration, DecorationSet } = require('prosemirror-view');

const key = new PluginKey('find');

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pattern(query, { caseSensitive, wholeWord }) {
  if (!query) return null;
  let src = escapeRe(query);
  if (wholeWord) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`;
  return new RegExp(src, 'gu' + (caseSensitive ? '' : 'i'));
}

// All matches in the document: [{ from, to }]
function findAll(doc, query, opts = {}) {
  const re = pattern(query, opts);
  const out = [];
  if (!re) return out;
  // summaries, sections and stray synopses are hidden in the script view: not searched (includeHidden: they are)
  doc.forEach((node, offset) => {
    const hidden = node.type.name === 'synopsis' || node.type.name === 'section';
    if (!node.isTextblock || (hidden && !opts.includeHidden)) return;
    const text = node.textContent;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      out.push({ from: offset + 1 + m.index, to: offset + 1 + m.index + m[0].length });
    }
  });
  return out;
}

function decorate(doc, matches, index) {
  if (!matches.length) return DecorationSet.empty;
  return DecorationSet.create(doc, matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === index ? 'find-match find-current' : 'find-match' })));
}

const findPlugin = () => new Plugin({
  key,
  state: {
    init: () => ({ query: '', opts: {}, matches: [], index: -1, deco: DecorationSet.empty }),
    apply(tr, prev, _old, state) {
      const meta = tr.getMeta(key);
      let { query, opts, index } = prev;
      if (meta) {
        if ('query' in meta) query = meta.query;
        if ('opts' in meta) opts = meta.opts;
        if ('index' in meta) index = meta.index;
      }
      if (!meta && !tr.docChanged) return prev;
      const matches = query ? findAll(state.doc, query, opts) : [];
      if (!meta && tr.docChanged) {
        // keep the current match near the caret
        const head = state.selection.from;
        index = matches.findIndex(m => m.to >= head);
      }
      if (index >= matches.length) index = matches.length ? 0 : -1;
      if (index < 0 && matches.length && meta && 'query' in meta) {
        const head = state.selection.from;
        index = Math.max(0, matches.findIndex(m => m.from >= head));
      }
      return { query, opts, matches, index, deco: decorate(state.doc, matches, index) };
    },
  },
  props: { decorations: state => key.getState(state).deco },
});

function findState(state) { return key.getState(state); }

function setQuery(view, query, opts) {
  view.dispatch(view.state.tr.setMeta(key, { query, opts, index: -1 }));
  select(view);
}

function select(view) {
  const s = findState(view.state);
  if (s.index < 0 || !s.matches[s.index]) return;
  const m = s.matches[s.index];
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)).scrollIntoView());
}

function step(view, dir) {
  const s = findState(view.state);
  if (!s.matches.length) return false;
  const index = ((s.index < 0 ? (dir > 0 ? -1 : 0) : s.index) + dir + s.matches.length) % s.matches.length;
  view.dispatch(view.state.tr.setMeta(key, { index }));
  select(view);
  return true;
}

function replaceOne(view, replacement) {
  const s = findState(view.state);
  if (s.index < 0) return false;
  const m = s.matches[s.index];
  const tr = view.state.tr;
  if (replacement) tr.replaceWith(m.from, m.to, view.state.schema.text(replacement, view.state.doc.resolve(m.from + 1).marks()));
  else tr.delete(m.from, m.to);
  view.dispatch(tr.setMeta(key, { index: s.index }).scrollIntoView());
  select(view);
  return true;
}

function replaceAll(view, replacement) {
  const s = findState(view.state);
  if (!s.matches.length) return 0;
  const tr = view.state.tr;
  for (let i = s.matches.length - 1; i >= 0; i--) {
    const m = s.matches[i];
    if (replacement) tr.replaceWith(m.from, m.to, view.state.schema.text(replacement, view.state.doc.resolve(m.from + 1).marks()));
    else tr.delete(m.from, m.to);
  }
  view.dispatch(tr.scrollIntoView());
  return s.matches.length;
}

module.exports = { findPlugin, findState, findAll, setQuery, step, replaceOne, replaceAll, pattern };
