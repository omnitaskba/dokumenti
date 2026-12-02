'use strict';
// Scene summaries (the treatment): a scene's summary IS the run of consecutive synopsis blocks directly after
// its scene heading (Fountain "= text" lines), one block per paragraph. No other storage.
const { blockText, createBlock } = require('./model');

// [start, end) of the synopsis run after the scene heading at block index `sceneIndex`.
function summaryRange(blocks, sceneIndex) {
  let end = sceneIndex + 1;
  while (end < blocks.length && blocks[end].type === 'synopsis') end++;
  return { start: sceneIndex + 1, end };
}

// The summary's paragraphs (array of strings).
function summaryParagraphs(blocks, sceneIndex) {
  if (!blocks[sceneIndex] || blocks[sceneIndex].type !== 'scene') return [];
  const { start, end } = summaryRange(blocks, sceneIndex);
  return blocks.slice(start, end).map(blockText);
}

// The summary as text, paragraphs joined with \n.
function getSummary(doc, sceneIndex) {
  return summaryParagraphs(doc.blocks || [], sceneIndex).join('\n');
}

// Splits summary text into paragraphs: one per non-empty line.
function paragraphsOf(text) {
  return String(text || '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
}

// Returns a new doc whose scene at `sceneIndex` has `text` as its summary (empty text removes it).
function setSummary(doc, sceneIndex, text) {
  const blocks = (doc.blocks || []).slice();
  if (!blocks[sceneIndex] || blocks[sceneIndex].type !== 'scene') throw new Error('not a scene heading: ' + sceneIndex);
  const { start, end } = summaryRange(blocks, sceneIndex);
  blocks.splice(start, end - start, ...paragraphsOf(text).map((p) => createBlock('synopsis', p)));
  return Object.assign({}, doc, { blocks });
}

module.exports = { summaryRange, summaryParagraphs, getSummary, setSummary, paragraphsOf };
