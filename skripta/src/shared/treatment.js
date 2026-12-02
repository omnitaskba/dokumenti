'use strict';
// Treatment layout: every scene's number, heading (bold) and length in eighths, then its summary paragraphs
// at action width (sections are not screenplay elements and are left out). Lines on the same 10 chars / 6 lines per inch grid as the
// script, so the print view draws them like paginate() lines. A scene heading is never left alone at the
// bottom of a page: it moves to the next page unless its first summary lines (up to two) fit with it.
const { PAPER, TEXT_LEFT, TEXT_WIDTH, TEXT_RIGHT, linesPerPage, lineCol } = require('./layout');
const { blockText } = require('./model');
const { paginate, wrapRanges } = require('./paginate');
const { scenes } = require('./stats');
const { summaryParagraphs } = require('./summary');

function eighths(n) {
  const whole = Math.floor(n / 8), rest = n % 8;
  if (!rest) return String(whole);
  return (whole ? whole + ' ' : '') + rest + '/8';
}

function wrap(text, width) {
  const r = wrapRanges(text, width);
  const out = [];
  for (let i = 0; i < r.length; i += 2) out.push(text.slice(r[i], r[i + 1]));
  return out;
}

// -> { pages: [{ number, lines: [{ text, col, bold?, kind }] }], pageCount, linesPerPage }
// Each entry of lines is one physical line; a line may also carry `extra` (a second piece on the same row).
function layoutTreatment(doc, opts = {}) {
  const paper = opts.paper === 'a4' ? 'a4' : 'letter';
  const L = linesPerPage(PAPER[paper]);
  const blocks = doc.blocks || [];
  const info = new Map(scenes(doc, opts.pagination || paginate(doc, { paper })).map((s) => [s.blockIndex, s]));
  const items = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'scene') {
      const s = info.get(i) || { number: '', lengthEighths: 0 };
      items.push({ kind: 'scene', blockIndex: i, number: s.number, heading: blockText(b).trim().toUpperCase(), length: eighths(s.lengthEighths), summary: summaryParagraphs(blocks, i).map((p) => p.trim()).filter(Boolean) });
    }
  }
  const pages = [];
  let cur = [];
  const BLANK = { text: '', col: 0, kind: 'blank' };
  const newPage = () => { pages.push({ number: pages.length + 1, lines: cur }); cur = []; };
  const room = () => L - cur.length;
  const blanks = (n) => { if (cur.length) for (let k = 0; k < n && cur.length < L; k++) cur.push(BLANK); };
  for (const it of items) {
    const prefix = (it.number ? it.number + '  ' : '');
    const head = wrap(prefix + (it.heading || '—'), TEXT_WIDTH - 8);
    const body = [];
    it.summary.forEach((p, k) => { if (k) body.push(null); for (const t of wrap(p, TEXT_WIDTH)) body.push(t); });
    const keep = head.length + Math.min(2, body.length);
    if (cur.length && 1 + keep > room()) newPage();
    blanks(1);
    head.forEach((t, k) => {
      const line = { text: t, col: TEXT_LEFT, bold: true, kind: 'heading' };
      if (k === 0) line.extra = { text: it.length, col: TEXT_RIGHT - it.length.length, kind: 'length' };
      cur.push(line);
    });
    for (const t of body) {
      if (cur.length >= L) newPage();
      if (t === null) { if (cur.length) cur.push(BLANK); continue; }
      cur.push({ text: t, col: TEXT_LEFT, kind: 'summary' });
    }
  }
  if (cur.length || !pages.length) newPage();
  return { pages, pageCount: pages.length, linesPerPage: L, paper, scenes: items.filter((x) => x.kind === 'scene').length };
}

module.exports = { layoutTreatment, eighths };
