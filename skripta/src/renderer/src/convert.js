'use strict';
// Screenplay document (src/shared/model.js) <-> ProseMirror document. Exact round trip for normalised
// documents: fromPM(toPM(doc)) deep-equals normalizeDoc(doc).blocks (test/run.js). The title page is not
// part of the ProseMirror document; the renderer keeps it beside it.
const { schema, attrsFor } = require('./schema');
const { normalizeDoc, normalizeBlock } = require('../../shared/model');

function runMarks(run) {
  const m = [];
  if (run.bold) m.push(schema.marks.bold.create());
  if (run.italic) m.push(schema.marks.italic.create());
  if (run.underline) m.push(schema.marks.underline.create());
  return m;
}

function blockToNode(block) {
  const b = normalizeBlock(block);
  const type = schema.nodes[b.type];
  if (b.type === 'page_break') return type.create();
  const attrs = attrsFor(b.type);
  if (b.type === 'scene') attrs.sceneNumber = b.sceneNumber || null;
  if (b.type === 'character') attrs.dual = !!b.dual;
  if (b.type === 'action') attrs.centered = !!b.centered;
  if (b.type === 'section') attrs.level = b.level || 1;
  const content = b.runs.filter(r => r.text).map(r => schema.text(r.text, runMarks(r)));
  return type.create(attrs, content);
}

// doc -> ProseMirror doc. An empty script gets one empty scene heading (where a new document starts).
function toPM(doc) {
  const d = normalizeDoc(doc);
  const children = d.blocks.map(blockToNode);
  if (!children.length) children.push(schema.nodes.scene.create(attrsFor('scene')));
  return schema.nodes.doc.create(null, children);
}

function nodeToBlock(node) {
  const type = node.type.name;
  const block = { type, runs: [] };
  if (type !== 'page_break') {
    node.forEach((child) => {
      if (!child.isText) return;
      const run = { text: child.text };
      for (const m of child.marks) run[m.type.name] = true;
      block.runs.push(run);
    });
  }
  if (type === 'scene' && node.attrs.sceneNumber) block.sceneNumber = node.attrs.sceneNumber;
  if (type === 'character' && node.attrs.dual) block.dual = true;
  if (type === 'action' && node.attrs.centered) block.centered = true;
  if (type === 'section') block.level = node.attrs.level;
  return normalizeBlock(block);
}

// ProseMirror doc -> blocks. dropEmpty: leave out text elements without any text (used for saving:
// an empty element has no meaning in Fountain or Final Draft).
function fromPM(pmDoc, { dropEmpty = false } = {}) {
  const blocks = [];
  pmDoc.forEach((node) => {
    const b = nodeToBlock(node);
    if (dropEmpty && b.type !== 'page_break' && !b.runs.some(r => r.text.trim())) return;
    blocks.push(b);
  });
  return blocks;
}

// Document positions of the top-level blocks: starts[i] = position before block i.
function blockStarts(pmDoc) {
  const out = [];
  pmDoc.forEach((_node, offset) => out.push(offset));
  return out;
}

module.exports = { toPM, fromPM, blockToNode, nodeToBlock, blockStarts };
