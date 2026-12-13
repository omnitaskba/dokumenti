'use strict';
// XML Prikaz's tree operations over the model of ./xml.js (pure; used by the renderer and the tests). Behaviour follows
// the native Mac original (mac-native/Sources/XMLPrikaz/Node.swift and ViewerWindowController.swift).
//
// Rows: the visible rows are a flat Int32Array of node indexes, rebuilt from an expansion state (Uint8Array, one flag
// per node) in one pass over the pre-order arrays; a collapsed node's subtree is skipped with size[i]. While a search
// filters the tree, only nodes with inFilter[i] are walked (matches, their ancestors and everything under a match).
const { KIND, FLAG_CDATA } = require('./xml');

const hasChildren = (m, i) => m.size[i] > 1;

/** Indexes of i's children, in order. */
function children(m, i) {
  const out = [];
  const end = i + m.size[i];
  for (let j = i + 1; j < end; j += m.size[j]) out.push(j);
  return out;
}

/** The Element column's name: the element's name as written, #text, #comment or ?target. */
function displayName(m, i) {
  switch (m.kind[i]) {
    case KIND.TEXT: return '#text';
    case KIND.COMMENT: return '#comment';
    case KIND.PI: return '?' + m.name[i];
    default: return m.name[i];
  }
}

/** [[name, value], …] in the order written (namespace declarations included). */
function attributes(m, i) {
  const out = [];
  for (let k = m.attrStart[i]; k < m.attrStart[i + 1]; k++) out.push([m.attrNames[k], m.attrValues[k]]);
  return out;
}

/** The value shown and copied: a leaf's (or text, comment, PI node's) text without surrounding whitespace; '' for an element with children. */
function value(m, i) {
  if (m.kind[i] === KIND.ELEMENT && hasChildren(m, i)) return '';
  return m.value[i].trim();
}

/** Long values on one line: line breaks become " ⏎ ", tabs spaces. */
function singleLine(s) {
  if (!/[\n\r\t]/.test(s)) return s;
  return s.replace(/\r\n|\n|\r/g, ' ⏎ ').replace(/\t/g, ' ');
}

const DISPLAY_MAX = 1000;
/** The Value column's text: the first 1000 characters of the value, on one line. */
const displayValue = (m, i) => singleLine(value(m, i).slice(0, DISPLAY_MAX));

/** Whether the document has an attribute anywhere (decided once, at parse time): the Attributes column is shown only then. */
const hasAttributes = m => (m.hasAttributes !== undefined ? !!m.hasAttributes : m.attrStart[m.count] > 0);
const attrCount = (m, i) => m.attrStart[i + 1] - m.attrStart[i];

/** The Attributes column's text: `name="value"` for each, in document order, two spaces apart, on one line. */
function attributeText(m, i) {
  let s = '';
  for (let k = m.attrStart[i]; k < m.attrStart[i + 1]; k++) s += `${s ? '  ' : ''}${m.attrNames[k]}="${singleLine(m.attrValues[k])}"`;
  return s;
}

/**
 * The same text as runs for drawing: [{ text, dim }] where the name, `="`, the closing quote and the separators are
 * dim and the value is not. The runs' texts joined are exactly attributeText().
 */
function attributeRuns(m, i) {
  const runs = [];
  for (let k = m.attrStart[i]; k < m.attrStart[i + 1]; k++) {
    runs.push({ text: `${runs.length ? '  ' : ''}${m.attrNames[k]}="`, dim: true });
    runs.push({ text: singleLine(m.attrValues[k]), dim: false });
    runs.push({ text: '"', dim: true });
  }
  return runs;
}

/** Copy Attributes and the Attributes cell's tooltip: `name="value"`, one per line (values as written). */
function attributeLines(m, i) {
  const out = [];
  for (let k = m.attrStart[i]; k < m.attrStart[i + 1]; k++) out.push(`${m.attrNames[k]}="${m.attrValues[k]}"`);
  return out.join('\n');
}

/** XPath-like path, /report/transaction[3]/t_to/to_account/t_entity/name: [n] only among several same-named siblings. */
function path(m, i) {
  const parts = [];
  for (let n = i; n >= 0; n = m.parent[n]) parts.push(pathComponent(m, n));
  return '/' + parts.reverse().join('/');
}

function pathComponent(m, n) {
  switch (m.kind[n]) {
    case KIND.TEXT: return 'text()';
    case KIND.COMMENT: return 'comment()';
    case KIND.PI: return 'processing-instruction()';
    default: break;
  }
  const p = m.parent[n];
  if (p < 0) return m.name[n];
  const nm = m.name[n];
  let same = 0, index = 0;
  const end = p + m.size[p];
  for (let j = p + 1; j < end; j += m.size[j]) {
    if (m.kind[j] !== KIND.ELEMENT || m.name[j] !== nm) continue;
    same++;
    if (j === n) index = same;
  }
  return same > 1 ? `${nm}[${index}]` : nm;
}

// ------------------------------------------------------------------ copying

const escText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
const cdata = s => '<![CDATA[' + s.replace(/]]>/g, ']]]]><![CDATA[>') + ']]>';

/** The node as pretty-printed XML (4-space indent, as the Mac original's XMLNode prettyPrint), lines joined with \n. */
function toXml(m, i, indent = '    ') {
  const lines = [];
  const walk = (n, pad) => {
    const k = m.kind[n];
    if (k === KIND.TEXT) { lines.push(pad + (m.flags[n] & FLAG_CDATA ? cdata(m.value[n]) : escText(m.value[n].trim()))); return; }
    if (k === KIND.COMMENT) { lines.push(`${pad}<!--${m.value[n]}-->`); return; }
    if (k === KIND.PI) { lines.push(`${pad}<?${m.name[n]}${m.value[n] ? ' ' + m.value[n] : ''}?>`); return; }
    let open = '<' + m.name[n];
    for (let a = m.attrStart[n]; a < m.attrStart[n + 1]; a++) open += ` ${m.attrNames[a]}="${escAttr(m.attrValues[a])}"`;
    if (!hasChildren(m, n)) {
      const v = m.value[n];
      if (v === '') lines.push(pad + open + '/>');
      else lines.push(pad + open + '>' + (m.flags[n] & FLAG_CDATA ? cdata(v) : escText(v)) + '</' + m.name[n] + '>');
      return;
    }
    lines.push(pad + open + '>');
    const end = n + m.size[n];
    for (let j = n + 1; j < end; j += m.size[j]) walk(j, pad + indent);
    lines.push(pad + '</' + m.name[n] + '>');
  };
  walk(i, '');
  return lines.join('\n');
}

/** What Copy (⌘C) copies: a leaf's value, else (a node with children, or an empty element with attributes) its XML. */
function copyText(m, i) {
  const leaf = !hasChildren(m, i);
  const attrs = m.attrStart[i + 1] > m.attrStart[i];
  if (leaf && m.kind[i] !== KIND.ELEMENT) return value(m, i);
  if (leaf && !(value(m, i) === '' && attrs)) return value(m, i);
  return toXml(m, i);
}

// ------------------------------------------------------------------ expansion and rows

/** Expansion state with everything collapsed. */
const collapsedState = m => new Uint8Array(m.count);

/** Expanded to depth d: nodes at depth < d are open (d = 1: the root open, its children closed). */
function expandToDepth(m, expanded, d) {
  for (let i = 0; i < m.count; i++) expanded[i] = m.depth[i] < d ? 1 : 0;
  return expanded;
}

/** Opens (or closes) node i and its whole subtree. */
function setSubtree(m, expanded, i, open) {
  expanded.fill(open ? 1 : 0, i, i + m.size[i]);
  return expanded;
}

/** Opens every ancestor of i, so that i is visible. */
function revealIn(m, expanded, i) {
  for (let p = m.parent[i]; p >= 0; p = m.parent[p]) expanded[p] = 1;
}

/** The visible rows in order: Int32Array of node indexes. inFilter (optional): only those nodes are shown. */
function visibleRows(m, expanded, inFilter = null) {
  const out = new Int32Array(m.count);
  let n = 0, i = 0;
  const N = m.count;
  if (!inFilter) {
    while (i < N) { out[n++] = i; i = expanded[i] && m.size[i] > 1 ? i + 1 : i + m.size[i]; }
  } else {
    while (i < N) {
      if (!inFilter[i]) { i += m.size[i]; continue; }
      out[n++] = i;
      i = expanded[i] && m.size[i] > 1 ? i + 1 : i + m.size[i];
    }
  }
  return out.subarray(0, n);
}

// ------------------------------------------------------------------ search

/** The lower-cased text a node is searched in: name, each name="value", value (as the Mac original). */
function searchText(m, i) {
  let s = m.name[i];
  if (m.kind[i] !== KIND.ELEMENT) s = displayName(m, i);
  for (let k = m.attrStart[i]; k < m.attrStart[i + 1]; k++) s += ` ${m.attrNames[k]}="${m.attrValues[k]}"`;
  s += ' ' + value(m, i);
  return s.toLowerCase();
}

/** Lazily built search texts of all nodes (the first search builds them, or idle time after opening). */
function searchIndex(m) {
  const texts = new Array(m.count);
  for (let i = 0; i < m.count; i++) texts[i] = searchText(m, i);
  return texts;
}

/** Normalises what was typed: trimmed, lower case. */
const searchTerm = s => String(s || '').trim().toLowerCase();

/**
 * Case-insensitive search: { term, matches: Int32Array (document order), inFilter: Uint8Array } where inFilter marks the
 * matches, their ancestors and every node under a match (a matching node shows its whole subtree). term '' -> null.
 */
function search(m, term, index = null) {
  term = searchTerm(term);
  if (!term) return null;
  const texts = index || searchIndex(m);
  const N = m.count;
  const inFilter = new Uint8Array(N);
  const hits = [];
  let matchEnd = 0; // end of the subtree of the enclosing match
  for (let i = 0; i < N; i++) {
    if (i < matchEnd) inFilter[i] = 1;
    if (texts[i].indexOf(term) < 0) continue;
    hits.push(i);
    inFilter[i] = 1;
    if (i + m.size[i] > matchEnd) matchEnd = i + m.size[i];
    for (let p = m.parent[i]; p >= 0 && !inFilter[p]; p = m.parent[p]) inFilter[p] = 1;
  }
  return { term, matches: Int32Array.from(hits), inFilter };
}

/** Where `term` (lower case) occurs in `text`, case-insensitively: [[start, end], …] (none if lower-casing changes lengths). */
function highlightRanges(text, term) {
  if (!term) return [];
  const low = text.toLowerCase();
  if (low.length !== text.length) return [];
  const out = [];
  let at = low.indexOf(term);
  while (at >= 0) { out.push([at, at + term.length]); at = low.indexOf(term, at + term.length); }
  return out;
}

/**
 * Splits drawing runs ([{ text, dim }]) at highlight ranges over their joined text ([[start, end], …] in order):
 * [{ text, dim, mark }] (a match may span runs: each part is marked).
 */
function markRuns(runs, ranges) {
  const out = [];
  let pos = 0, ri = 0;
  for (const run of runs) {
    const end = pos + run.text.length;
    let at = pos;
    while (ri < ranges.length && ranges[ri][0] < end) {
      const a = Math.max(ranges[ri][0], at), b = Math.min(ranges[ri][1], end);
      if (b > a) {
        if (a > at) out.push({ text: run.text.slice(at - pos, a - pos), dim: run.dim, mark: false });
        out.push({ text: run.text.slice(a - pos, b - pos), dim: run.dim, mark: true });
        at = b;
      }
      if (ranges[ri][1] <= end) ri++; else break;
    }
    if (end > at) out.push({ text: run.text.slice(at - pos), dim: run.dim, mark: false });
    pos = end;
  }
  return out;
}

/** Index of the match at or after node `from` (wrapping), for continuing a search from the selection. */
function nextMatchIndex(matches, current, delta) {
  if (!matches.length) return -1;
  return ((current + delta) % matches.length + matches.length) % matches.length;
}

module.exports = {
  hasChildren, children, displayName, attributes, value, singleLine, displayValue, attributeText, attributeRuns, attributeLines,
  hasAttributes, attrCount, path, toXml, copyText,
  collapsedState, expandToDepth, setSubtree, revealIn, visibleRows, searchText, searchIndex, searchTerm, search,
  highlightRanges, markRuns, nextMatchIndex, DISPLAY_MAX,
};
