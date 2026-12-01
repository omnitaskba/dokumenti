'use strict';
/*
 * Sorting helpers (plain functions, used by Book.sort and the filter dropdown):
 *  - compareKeys: Excel's order — numbers (dates are numbers) < text < TRUE/FALSE < errors, blanks always last;
 *    text by Intl.Collator('bs') (č ć dž đ š ž in their Bosnian places, case-insensitive, "Item 2" < "Item 10").
 *    Descending reverses everything except that blanks stay last.
 *  - currentRegion: the block of filled cells around a cell (Excel's Ctrl+*).
 *  - detectHeader: whether the first row of a block is a header row.
 *  - formulaMove: how a formula inside the sorted block changes when its row moves (or why it can't).
 */
const formulaText = require('./formula');

const collator = new Intl.Collator('bs', { sensitivity: 'accent', numeric: true });

// key: [rank, value]: 0 number, 1 text, 2 boolean, 3 error, 4 blank
function sortKey(v) {
  if (v == null || v === '') return [4, null];
  if (typeof v === 'number') return [0, v];
  if (typeof v === 'boolean') return [2, v ? 1 : 0];
  if (typeof v === 'object' && v.error) return [3, String(v.error)];
  return [1, String(v)];
}

function compareKeys(a, b, desc = false) {
  if (a[0] === 4 || b[0] === 4) return (a[0] === 4) - (b[0] === 4); // blanks last, both directions
  let d;
  if (a[0] !== b[0]) d = a[0] - b[0];
  else if (a[0] === 1 || a[0] === 3) d = collator.compare(a[1], b[1]);
  else d = a[1] - b[1];
  return desc ? -d : d;
}

/** Stable order of `keys` (array of sortKey results): returns indices. */
function sortOrder(keys, desc = false) {
  const idx = new Int32Array(keys.length);
  for (let i = 0; i < idx.length; i++) idx[i] = i;
  return Array.from(idx).sort((i, j) => compareKeys(keys[i], keys[j], desc) || i - j);
}

/**
 * The contiguous block of filled cells containing (r, c) (diagonal neighbours count), like Excel's
 * current region. filled(r, c) -> boolean. Returns {r0, c0, r1, c1}.
 */
function currentRegion(filled, r, c, maxRow = 1048575, maxCol = 16383) {
  let r0 = r, r1 = r, c0 = c, c1 = c;
  const rowHas = rr => { if (rr < 0 || rr > maxRow) return false; for (let cc = Math.max(0, c0 - 1); cc <= Math.min(maxCol, c1 + 1); cc++) if (filled(rr, cc)) return true; return false; };
  const colHas = cc => { if (cc < 0 || cc > maxCol) return false; for (let rr = Math.max(0, r0 - 1); rr <= Math.min(maxRow, r1 + 1); rr++) if (filled(rr, cc)) return true; return false; };
  let changed = true;
  while (changed) {
    changed = false;
    while (rowHas(r1 + 1)) { r1++; changed = true; }
    while (r0 > 0 && rowHas(r0 - 1)) { r0--; changed = true; }
    while (colHas(c1 + 1)) { c1++; changed = true; }
    while (c0 > 0 && colHas(c0 - 1)) { c0--; changed = true; }
  }
  return { r0, c0, r1, c1 };
}

/**
 * Header row detection for a block of at least two rows. cellInfo(r, c) -> {kind: 'n'|'t'|'b'|'e'|'blank',
 * bold, fill}. A header if some column has text over a number/date (or boolean) in the next row, or if the
 * first row is bold / filled while the second is not.
 */
function detectHeader(cellInfo, r0, c0, r1, c1) {
  if (r1 <= r0) return false;
  let typeHeader = false;
  let firstStyled = false, secondStyled = false, firstFilled = 0, firstText = 0, firstOther = 0;
  for (let c = c0; c <= c1; c++) {
    const a = cellInfo(r0, c), b = cellInfo(r0 + 1, c);
    if (a.kind === 't' && (b.kind === 'n' || b.kind === 'b')) typeHeader = true;
    if (a.kind !== 'blank') {
      firstFilled++;
      if (a.kind === 't') firstText++; else firstOther++;
      if (a.bold || a.fill) firstStyled = true;
    }
    if (b.kind !== 'blank' && (b.bold || b.fill)) secondStyled = true;
  }
  if (typeHeader && firstOther === 0) return true;
  return firstFilled > 0 && firstText === firstFilled && firstStyled && !secondStyled;
}

/**
 * A formula in row `row` of the sorted rows R0..R1 (columns C0..C1) moves by `dr` rows. References that keep
 * pointing at the same content are rewritten: a cell/range in the formula's own row and inside the sorted columns
 * moves with it; references outside the sorted rows, to other sheets, to whole columns, or covering every sorted
 * row stay as they are. Anything else (another sorted row, or the own row outside the sorted columns) would point
 * at different data after the sort: returns null (the caller refuses the sort).
 */
function formulaMove(formula, row, dr, { R0, R1, C0, C1, sheet }) {
  const text = '=' + formula;
  let out = '';
  let last = 0;
  for (const tk of formulaText.tokenize(text)) {
    if (tk.type !== 'ref') continue;
    if (tk.sheet && sheet && tk.sheet.toLowerCase() !== sheet.toLowerCase()) continue;
    if (tk.r0 === null) continue; // whole columns
    const a = Math.min(tk.r0, tk.r1), b = Math.max(tk.r0, tk.r1);
    if (b < R0 || a > R1) continue; // outside the sorted rows
    if (a <= R0 && b >= R1) continue; // covers every sorted row: order does not matter
    const cA = tk.c0 === null ? null : Math.min(tk.c0, tk.c1), cB = tk.c0 === null ? null : Math.max(tk.c0, tk.c1);
    if (a === row && b === row && cA !== null && cA >= C0 && cB <= C1) {
      if (!dr) continue;
      const cell = (c, r, absC, absR) => (absC ? '$' : '') + formulaText.colName(c) + (absR ? '$' : '') + (r + 1);
      const [ar0, ac0, ar1, ac1] = tk.abs;
      const body = cell(tk.c0, tk.r0 + dr, ac0, ar0) + (tk.range ? ':' + cell(tk.c1, tk.r1 + dr, ac1, ar1) : '');
      out += text.slice(last, tk.start) + tk.prefix + body;
      last = tk.end;
      continue;
    }
    return null;
  }
  out += text.slice(last);
  return out.slice(1);
}

module.exports = { collator, sortKey, compareKeys, sortOrder, currentRegion, detectHeader, formulaMove };
