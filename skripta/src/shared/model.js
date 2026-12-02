'use strict';
// Skripta document model. Pure JS, no DOM, no Node built-ins.

const TYPES = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'lyrics', 'section', 'synopsis', 'note', 'page_break'];
const NON_PRINTING = new Set(['section', 'synopsis', 'note']);
const TITLE_KEYS = ['title', 'credit', 'author', 'source', 'version', 'draftDate', 'contact'];

function createTitlePage() {
  return { title: '', credit: '', author: '', source: '', version: '', draftDate: '', contact: '', extra: [] };
}

function createDoc() {
  return { titlePage: createTitlePage(), blocks: [] };
}

function createBlock(type, text = '', attrs = {}) {
  const block = { type: TYPES.includes(type) ? type : 'action', runs: [] };
  if (text && block.type !== 'page_break') block.runs.push({ text: String(text) });
  Object.assign(block, attrs || {});
  return normalizeBlock(block);
}

function blockText(block) {
  if (!block || !block.runs) return '';
  let s = '';
  for (const r of block.runs) s += r.text || '';
  return s;
}

function isPrinting(block) {
  return !!block && !NON_PRINTING.has(block.type);
}

function sameFormat(a, b) {
  return !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.underline === !!b.underline;
}

function normalizeRuns(runs) {
  const out = [];
  if (!Array.isArray(runs)) return out;
  for (const r of runs) {
    if (!r || r.text == null) continue;
    const text = String(r.text);
    if (!text) continue;
    const run = { text };
    if (r.bold) run.bold = true;
    if (r.italic) run.italic = true;
    if (r.underline) run.underline = true;
    const last = out[out.length - 1];
    if (last && sameFormat(last, run)) last.text += text;
    else out.push(run);
  }
  return out;
}

function normalizeBlock(b) {
  const type = TYPES.includes(b && b.type) ? b.type : 'action';
  const block = { type, runs: type === 'page_break' ? [] : normalizeRuns(b && b.runs) };
  if (type === 'scene' && b.sceneNumber != null && String(b.sceneNumber).trim() !== '') block.sceneNumber = String(b.sceneNumber).trim();
  if (type === 'character' && b.dual) block.dual = true;
  if (type === 'action' && b.centered) block.centered = true;
  if (type === 'section') {
    const lvl = parseInt(b.level, 10);
    block.level = lvl >= 1 ? lvl : 1;
  }
  return block;
}

function normalizeDoc(doc) {
  const src = doc || {};
  const tp = createTitlePage();
  const stp = src.titlePage || {};
  for (const k of TITLE_KEYS) if (stp[k] != null) tp[k] = String(stp[k]);
  if (Array.isArray(stp.extra)) {
    for (const e of stp.extra) {
      if (Array.isArray(e) && e.length >= 1) tp.extra.push([String(e[0]), e[1] == null ? '' : String(e[1])]);
    }
  }
  const blocks = Array.isArray(src.blocks) ? src.blocks.map(normalizeBlock) : [];
  return { titlePage: tp, blocks };
}

module.exports = { TYPES, NON_PRINTING, createDoc, createTitlePage, createBlock, blockText, normalizeDoc, normalizeRuns, normalizeBlock, isPrinting };
