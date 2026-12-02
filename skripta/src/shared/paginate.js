'use strict';
// Screenplay pagination. Produces one entry per physical line per page.
const { ELEMENTS, DUAL, MORE_COL, linesPerPage, lineCol } = require('./layout');
const { blockText } = require('./model');

const NON_PRINTING = { section: 1, synopsis: 1, note: 1 };
const GROUP_BODY = { parenthetical: 1, dialogue: 1, lyrics: 1 };
const SENTENCE_END = /[.!?…]["'”’)\]]*\s*$/;
const BLANK = Object.freeze({ blockIndex: -1, type: 'blank', runs: Object.freeze([]), col: 0 });

// ---------- wrapping ----------
// Returns [start, end) ranges of plain text `s` wrapped at `width` columns.
function wrapRanges(s, width) {
  const out = [];
  const n = s.length;
  let a = 0;
  while (a <= n) {
    let b = s.indexOf('\n', a);
    if (b < 0) b = n;
    if (a === b) out.push(a, a);
    let p = a;
    while (p < b) {
      if (b - p <= width) { out.push(p, b); break; }
      let cut = -1;
      for (let k = p + width; k > p; k--) if (s.charCodeAt(k) === 32) { cut = k; break; }
      if (cut > p) {
        let e = cut;
        while (e > p && s.charCodeAt(e - 1) === 32) e--;
        if (e === p) { out.push(p, p + width); p += width; continue; }
        out.push(p, e);
        p = cut;
        while (p < b && s.charCodeAt(p) === 32) p++;
      } else {
        out.push(p, p + width);
        p += width;
      }
    }
    if (b >= n) break;
    a = b + 1;
  }
  return out;
}

function sliceRuns(runs, offs, a, b) {
  const res = [];
  for (let i = 0; i < runs.length; i++) {
    const rs = offs[i];
    const re = rs + runs[i].text.length;
    if (re <= a) continue;
    if (rs >= b) break;
    const r = runs[i];
    const text = r.text.slice(Math.max(a, rs) - rs, Math.min(b, re) - rs);
    if (!text) continue;
    const o = { text };
    if (r.bold) o.bold = true;
    if (r.italic) o.italic = true;
    if (r.underline) o.underline = true;
    res.push(o);
  }
  return res;
}

// Wrap a block into line objects for geometry `spec` ({col, width, align}).
function wrapBlock(block, blockIndex, type, spec) {
  const runs = block.runs || [];
  let s = '';
  const offs = new Array(runs.length);
  for (let i = 0; i < runs.length; i++) { offs[i] = s.length; s += runs[i].text || ''; }
  if (s.length <= spec.width && s.indexOf('\n') < 0) {
    return [{ blockIndex, type, runs, col: lineCol(spec, s.length) }];
  }
  const r = wrapRanges(s, spec.width);
  const lines = [];
  for (let i = 0; i < r.length; i += 2) {
    lines.push({ blockIndex, type, runs: sliceRuns(runs, offs, r[i], r[i + 1]), col: lineCol(spec, r[i + 1] - r[i]) });
  }
  return lines;
}

function lineText(line) {
  let s = '';
  for (const r of line.runs) s += r.text;
  return s;
}

// ---------- paginate ----------
function paginate(doc, opts) {
  opts = opts || {};
  const paper = opts.paper === 'a4' ? 'a4' : 'letter';
  const L = linesPerPage(paper);
  const numbering = !!opts.sceneNumbers;
  const blocks = (doc && doc.blocks) || [];

  // 1. Build layout elements.
  const els = [];
  let sceneNo = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const type = b.type;
    if (NON_PRINTING[type]) continue;
    if (type === 'page_break') { els.push({ kind: 'break', blockIndex: i }); continue; }
    if (type === 'character') {
      const g = { kind: 'group', spaceBefore: 1, items: [i] };
      let j = i + 1;
      for (; j < blocks.length; j++) {
        const t = blocks[j].type;
        if (GROUP_BODY[t]) g.items.push(j);
        else if (!NON_PRINTING[t]) break;
      }
      i = j - 1;
      const prev = els[els.length - 1];
      if (b.dual && prev && prev.kind === 'group') els[els.length - 1] = { kind: 'dual', spaceBefore: 1, left: prev, right: g };
      else els.push(g);
      continue;
    }
    let spec = ELEMENTS[type] || ELEMENTS.action;
    if (type === 'action' && b.centered) spec = ELEMENTS.centered;
    let spaceBefore = spec.spaceBefore;
    if (GROUP_BODY[type]) spaceBefore = 1; // orphan dialogue/parenthetical/lyrics outside a group
    const lines = wrapBlock(b, i, type, spec);
    if (type === 'scene') {
      sceneNo++;
      if (numbering) lines[0] = Object.assign({}, lines[0], { sceneNumber: b.sceneNumber ? String(b.sceneNumber) : String(sceneNo) });
    }
    els.push({ kind: type === 'scene' || type === 'shot' ? 'heading' : type === 'transition' ? 'transition' : 'flow', type, spaceBefore, lines });
  }

  // Group helpers (lazy).
  function groupRows(g) {
    if (g.cue) return g;
    const cueIdx = g.items[0];
    g.cue = wrapBlock(blocks[cueIdx], cueIdx, 'character', ELEMENTS.character);
    const body = [];
    for (let k = 1; k < g.items.length; k++) {
      const bi = g.items[k];
      const t = blocks[bi].type;
      const ls = wrapBlock(blocks[bi], bi, t, ELEMENTS[t]);
      for (let m = 0; m < ls.length; m++) {
        body.push({ line: ls[m], type: t, blockIndex: bi, inBlock: m, blockLen: ls.length });
      }
    }
    g.body = body;
    const M = body.length;
    // valid[k]: may break after k body rows (absolute, ignoring chunk start).
    g.valid = new Uint8Array(M + 1);
    g.sentence = new Uint8Array(M + 1);
    g.minK = -1;
    for (let k = 2; k <= M - 2; k++) {
      const p = body[k - 1];
      const nx = body[k];
      if (p.type !== 'dialogue' && p.type !== 'lyrics') continue;
      if (p.blockIndex === nx.blockIndex && !(p.inBlock >= 1 && p.blockLen - p.inBlock - 1 >= 2)) continue;
      g.valid[k] = 1;
      if (g.minK < 0) g.minK = k;
      if (p.blockIndex !== nx.blockIndex || SENTENCE_END.test(lineText(p.line))) g.sentence[k] = 1;
    }
    const name = blockText(blocks[cueIdx]).replace(/\s*\^\s*$/, '').replace(/\s*\((?:CONT['’]D|CONTINUED)\)\s*$/i, '').trim();
    g.contd = { blockIndex: -1, type: 'character', runs: [{ text: name + " (CONT'D)" }], col: ELEMENTS.character.col, generated: 'contd' };
    return g;
  }

  function dualRows(d) {
    if (d.rows) return d;
    const side = (g, sideName) => {
      const geo = DUAL[sideName];
      const out = [];
      for (const bi of g.items) {
        const t = blocks[bi].type;
        const ls = wrapBlock(blocks[bi], bi, t, Object.assign({ align: 'left' }, geo[t]));
        for (const l of ls) out.push(l);
      }
      return out;
    };
    const Lr = side(d.left, 'left');
    const Rr = side(d.right, 'right');
    const H = Math.max(Lr.length, Rr.length);
    const rows = new Array(H);
    for (let k = 0; k < H; k++) {
      const left = Lr[k] ? Object.assign({}, Lr[k], { dualSide: 'left' }) : { blockIndex: -1, type: 'blank', runs: [], col: 0, dualSide: 'left' };
      if (Rr[k]) left.right = Object.assign({}, Rr[k], { dualSide: 'right' });
      rows[k] = left;
    }
    d.rows = rows;
    return d;
  }

  function groupHeight(g) {
    groupRows(g);
    return g.cue.length + g.body.length;
  }

  function minLead(idx, depth) {
    const e = els[idx];
    if (!e || e.kind === 'break') return 0;
    if (e.kind === 'flow') return e.lines.length >= 4 ? 2 : e.lines.length;
    if (e.kind === 'transition') return e.lines.length;
    if (e.kind === 'heading') {
      const nx = els[idx + 1];
      if (!nx || nx.kind === 'break' || depth > 2) return e.lines.length;
      return e.lines.length + nx.spaceBefore + minLead(idx + 1, depth + 1);
    }
    if (e.kind === 'group') {
      groupRows(e);
      const full = e.cue.length + e.body.length;
      return e.minK < 0 ? full : Math.min(full, e.cue.length + e.minK + 1);
    }
    if (e.kind === 'dual') {
      dualRows(e);
      return e.rows.length <= L ? e.rows.length : minLead2(e.left);
    }
    return 0;
  }
  function minLead2(g) {
    groupRows(g);
    const full = g.cue.length + g.body.length;
    return g.minK < 0 ? full : Math.min(full, g.cue.length + g.minK + 1);
  }

  // 2. Place.
  const pages = [];
  let cur = [];
  let last = null; // last flow element placed on the current page: { start, blankStart, count }
  const room = () => L - cur.length;
  const newPage = () => {
    pages.push({ number: pages.length + 1, lines: cur });
    cur = [];
    last = null;
  };
  const blanks = (n) => { for (let k = 0; k < n; k++) cur.push(BLANK); };

  function placeFlow(e) {
    const n = e.lines.length;
    let idx = 0;
    let first = true;
    while (idx < n) {
      const sp = first && cur.length ? e.spaceBefore : 0;
      const remaining = n - idx;
      const blankStart = cur.length;
      if (sp + remaining <= room()) {
        blanks(sp);
        const start = cur.length;
        for (let k = idx; k < n; k++) cur.push(e.lines[k]);
        last = { start, blankStart, count: remaining, type: e.type };
        return;
      }
      const avail = room() - sp;
      let k = Math.min(avail, remaining - 2);
      if (k >= 2) {
        blanks(sp);
        for (let m = idx; m < idx + k; m++) cur.push(e.lines[m]);
        idx += k;
        newPage();
      } else if (cur.length) {
        newPage();
      } else {
        k = Math.min(avail, remaining);
        for (let m = idx; m < idx + k; m++) cur.push(e.lines[m]);
        idx += k;
        if (idx < n) newPage();
      }
      first = false;
    }
  }

  function placeHeading(e, idx) {
    const sp = cur.length ? e.spaceBefore : 0;
    const nx = els[idx + 1];
    const follow = nx && nx.kind !== 'break' ? nx.spaceBefore + minLead(idx + 1, 1) : 0;
    if (cur.length && sp + e.lines.length + follow > room()) newPage();
    if (e.lines.length > room()) return placeFlow(e);
    blanks(cur.length ? e.spaceBefore : 0);
    for (const l of e.lines) cur.push(l);
    last = null;
  }

  function placeTransition(e) {
    const n = e.lines.length;
    const sp = cur.length ? e.spaceBefore : 0;
    if (sp + n <= room()) {
      blanks(sp);
      for (const l of e.lines) cur.push(l);
      last = null;
      return;
    }
    let carry = [];
    if (last && last.type === 'action' && last.start + last.count === cur.length) {
      if (last.count >= 4) {
        carry = cur.splice(cur.length - 2, 2);
      } else if (last.blankStart > 0) {
        const before = cur[last.blankStart - 1];
        if (before.type !== 'scene' && before.type !== 'shot') {
          carry = cur.slice(last.start);
          cur.length = last.blankStart;
        }
      }
    }
    if (cur.length) newPage();
    if (carry.length + 1 + n > L) carry = [];
    for (const l of carry) cur.push(l);
    if (n > room()) return placeFlow(e);
    blanks(cur.length ? e.spaceBefore : 0);
    for (const l of e.lines) cur.push(l);
    last = null;
  }

  const MORE = { blockIndex: -1, type: 'character', runs: [{ text: '(MORE)' }], col: MORE_COL, generated: 'more' };

  function placeGroup(g, spaceBefore) {
    groupRows(g);
    const M = g.body.length;
    let header = g.cue;
    let s = 0;
    let first = true;
    for (let guard = 0; guard < 100000; guard++) {
      const sp = first && cur.length ? spaceBefore : 0;
      if (sp + header.length + (M - s) <= room()) {
        blanks(sp);
        for (const l of header) cur.push(l);
        for (let k = s; k < M; k++) cur.push(g.body[k].line);
        last = null;
        return;
      }
      const avail = room() - sp - header.length - 1;
      let best = -1;
      let any = -1;
      for (let k = Math.min(s + avail, M - 2); k >= s + 2; k--) {
        if (!g.valid[k]) continue;
        if (any < 0) any = k;
        if (g.sentence[k]) { best = k; break; }
      }
      let kk = best >= 0 ? best : any;
      if (kk < 0) {
        if (cur.length) { newPage(); first = false; continue; }
        kk = Math.max(s + 1, Math.min(M - 1, s + avail)); // forced break on an over-full fresh page
        if (kk <= s || kk >= M) { // cannot split at all: dump what fits
          for (const l of header) cur.push(l);
          for (let k = s; k < M && cur.length < L; k++) { cur.push(g.body[k].line); s = k + 1; }
          if (s >= M) { last = null; return; }
          newPage(); header = [g.contd]; first = false; continue;
        }
      }
      blanks(sp);
      for (const l of header) cur.push(l);
      for (let k = s; k < kk; k++) cur.push(g.body[k].line);
      cur.push(MORE);
      newPage();
      header = [g.contd];
      s = kk;
      first = false;
    }
  }

  function placeDual(d) {
    dualRows(d);
    const H = d.rows.length;
    if (H > L) {
      placeGroup(d.left, d.spaceBefore);
      placeGroup(d.right, 1);
      return;
    }
    const sp = cur.length ? d.spaceBefore : 0;
    if (cur.length && sp + H > room()) newPage();
    blanks(cur.length ? d.spaceBefore : 0);
    for (const r of d.rows) cur.push(r);
    last = null;
  }

  for (let idx = 0; idx < els.length; idx++) {
    const e = els[idx];
    switch (e.kind) {
      case 'break': if (cur.length) newPage(); break;
      case 'heading': placeHeading(e, idx); break;
      case 'transition': placeTransition(e); break;
      case 'flow': placeFlow(e); break;
      case 'group': placeGroup(e, e.spaceBefore); break;
      case 'dual': placeDual(e); break;
    }
  }
  if (cur.length || !pages.length) newPage();

  // 3. blockPage.
  const blockPage = new Array(blocks.length);
  for (let p = 0; p < pages.length; p++) {
    const ls = pages[p].lines;
    for (let k = 0; k < ls.length; k++) {
      const l = ls[k];
      if (l.blockIndex >= 0 && blockPage[l.blockIndex] === undefined) blockPage[l.blockIndex] = p + 1;
      if (l.right && l.right.blockIndex >= 0 && blockPage[l.right.blockIndex] === undefined) blockPage[l.right.blockIndex] = p + 1;
    }
  }
  let nextPage = pages.length;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blockPage[i] === undefined) blockPage[i] = nextPage;
    else nextPage = blockPage[i];
  }

  return { pages, blockPage, pageCount: pages.length, paper, linesPerPage: L };
}

module.exports = { paginate, wrapRanges };
