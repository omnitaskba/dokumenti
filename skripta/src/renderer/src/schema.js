'use strict';
// ProseMirror schema for a screenplay: one block node per element type (src/shared/model.js TYPES),
// marks bold / italic / underline. Every text element holds plain text (newlines kept: whitespace 'pre').
// The node order matters: 'action' comes first, so it is the default block (paste, createAndFill).
const { Schema } = require('prosemirror-model');
const { TYPES } = require('../../shared/model');

// element-specific attributes (src/shared/model.js normalizeBlock)
const ATTRS = {
  scene: { sceneNumber: { default: null } },
  character: { dual: { default: false } },
  action: { centered: { default: false } },
  section: { level: { default: 1 } },
};

const TEXT_TYPES = TYPES.filter(t => t !== 'page_break');
const UPPERCASE = new Set(['scene', 'character', 'transition', 'shot']);

function textNode(type) {
  const attrs = ATTRS[type] || {};
  return {
    group: 'block',
    content: 'text*',
    marks: '_',
    whitespace: 'pre',
    defining: true,
    attrs,
    parseDOM: [{
      tag: `p[data-type="${type}"]`,
      getAttrs: (dom) => {
        const a = {};
        if (type === 'scene') a.sceneNumber = dom.getAttribute('data-scene-number') || null;
        if (type === 'character') a.dual = dom.getAttribute('data-dual') === 'true';
        if (type === 'action') a.centered = dom.getAttribute('data-centered') === 'true';
        if (type === 'section') a.level = Number(dom.getAttribute('data-level')) || 1;
        return a;
      },
    }],
    toDOM: (node) => {
      const a = { 'data-type': type, class: 'el el-' + type };
      if (type === 'scene' && node.attrs.sceneNumber) a['data-scene-number'] = node.attrs.sceneNumber;
      if (type === 'character' && node.attrs.dual) { a['data-dual'] = 'true'; a.class += ' dual'; }
      if (type === 'action' && node.attrs.centered) { a['data-centered'] = 'true'; a.class += ' centered'; }
      if (type === 'section') { a['data-level'] = String(node.attrs.level); a.class += ' level-' + Math.min(node.attrs.level, 3); }
      return ['p', a, 0];
    },
  };
}

const nodes = { doc: { content: 'block+' } };
nodes.action = textNode('action');
for (const t of TEXT_TYPES) if (t !== 'action') nodes[t] = textNode(t);
nodes.page_break = {
  group: 'block',
  atom: true,
  selectable: true,
  parseDOM: [{ tag: 'div[data-type="page_break"]' }],
  toDOM: () => ['div', { 'data-type': 'page_break', class: 'el el-page_break', contenteditable: 'false' }],
};
nodes.text = { group: 'inline' };

const marks = {
  bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }, { style: 'font-weight', getAttrs: v => /^(bold(er)?|[6-9]\d\d)$/.test(v) && null }], toDOM: () => ['strong', 0] },
  italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
  underline: { parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }], toDOM: () => ['u', 0] },
};

const schema = new Schema({ nodes, marks });

// The attributes a block of `type` gets when an element changes type (keeps what still applies).
function attrsFor(type, from = {}) {
  const out = {};
  for (const k of Object.keys(ATTRS[type] || {})) out[k] = from[k] !== undefined ? from[k] : ATTRS[type][k].default;
  return out;
}

module.exports = { schema, TEXT_TYPES, UPPERCASE, ATTRS, attrsFor };
