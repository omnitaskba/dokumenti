'use strict';
// AutoSum range guessing and status-bar aggregates (plain functions, used by book.js).

const AUTOSUM_FUNCS = ['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX'];

/**
 * Contiguous numbers directly above (r, c), else directly to the left. kindAt(r, c) -> 'n' (number),
 * 'e' (empty) or 't' (anything else). Returns {r0, c0, r1, c1} or null.
 */
function guessRange(kindAt, r, c) {
  if (r > 0 && kindAt(r - 1, c) === 'n') {
    let r0 = r - 1;
    while (r0 > 0 && kindAt(r0 - 1, c) === 'n') r0--;
    return { r0, c0: c, r1: r - 1, c1: c };
  }
  if (c > 0 && kindAt(r, c - 1) === 'n') {
    let c0 = c - 1;
    while (c0 > 0 && kindAt(r, c0 - 1) === 'n') c0--;
    return { r0: r, c0, r1: r, c1: c - 1 };
  }
  return null;
}

/**
 * Where AutoSum writes for a multi-cell selection {r0,c0,r1,c1}:
 *  - several rows: one formula per column, in the selection's last row when it is entirely empty,
 *    otherwise in the first row below the selection whose target cells are all empty;
 *  - a single row: one formula to the right (last column when empty, otherwise the next empty column).
 * Returns [{r, c, range: {r0,c0,r1,c1}}].
 */
function placeFormulas(kindAt, s) {
  const out = [];
  if (s.r1 > s.r0) {
    let rows = { a: s.r0, b: s.r1 };
    let target;
    const rowEmpty = r => { for (let c = s.c0; c <= s.c1; c++) if (kindAt(r, c) !== 'e') return false; return true; };
    if (s.r1 - s.r0 >= 2 && rowEmpty(s.r1)) { target = s.r1; rows = { a: s.r0, b: s.r1 - 1 }; }
    else { target = s.r1 + 1; while (!rowEmpty(target)) target++; }
    for (let c = s.c0; c <= s.c1; c++) out.push({ r: target, c, range: { r0: rows.a, c0: c, r1: rows.b, c1: c } });
    return out;
  }
  let cols = { a: s.c0, b: s.c1 };
  let target;
  const colEmpty = c => kindAt(s.r0, c) === 'e';
  if (s.c1 - s.c0 >= 2 && colEmpty(s.c1)) { target = s.c1; cols = { a: s.c0, b: s.c1 - 1 }; }
  else { target = s.c1 + 1; while (!colEmpty(target)) target++; }
  out.push({ r: s.r0, c: target, range: { r0: s.r0, c0: cols.a, r1: s.r0, c1: cols.b } });
  return out;
}

/** Status-bar numbers over computed values (number | string | boolean | {error} | null). */
function aggregate(values) {
  let count = 0, numCount = 0, sum = 0, min = Infinity, max = -Infinity;
  for (const v of values) {
    if (v == null || v === '') continue;
    count++;
    if (typeof v === 'number' && Number.isFinite(v)) {
      numCount++;
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  sum = numCount ? parseFloat(sum.toPrecision(15)) : 0;
  return { count, numCount, sum, average: numCount ? parseFloat((sum / numCount).toPrecision(15)) : null,
    min: numCount ? min : null, max: numCount ? max : null };
}

module.exports = { AUTOSUM_FUNCS, guessRange, placeFormulas, aggregate };
