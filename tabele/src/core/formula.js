'use strict';
/*
 * Formula text helpers: tokenising (coloured references, point mode), inserting a pointed reference at the
 * caret, function-name autocomplete and argument hints, and shifting relative references (fill handle).
 * Shared by the main process (require) and the renderer (<script>, exposes window.TabeleFormula).
 * Formulas are always English with ',' between arguments, as stored in the file.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleFormula = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // the common functions that get a localised description (fn.<NAME>) and argument hint (fn.<NAME>.args)
  const COMMON = ['SUM', 'AVERAGE', 'COUNT', 'COUNTA', 'MIN', 'MAX', 'IF', 'IFERROR', 'AND', 'OR', 'NOT',
    'VLOOKUP', 'HLOOKUP', 'INDEX', 'MATCH', 'SUMIF', 'SUMIFS', 'COUNTIF', 'COUNTIFS', 'AVERAGEIF', 'ROUND',
    'ROUNDUP', 'ROUNDDOWN', 'INT', 'ABS', 'TODAY', 'NOW', 'DATE', 'YEAR', 'MONTH', 'DAY', 'LEFT', 'RIGHT',
    'MID', 'LEN', 'TRIM', 'UPPER', 'LOWER', 'CONCATENATE', 'TEXT', 'VALUE'];

  const MAX_ROW = 1048576;
  const MAX_COL = 16384;

  function colName(c) { // 0-based
    let s = '';
    c += 1;
    while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); }
    return s;
  }
  function colIndex(letters) {
    let c = 0;
    for (const ch of letters.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
    return c - 1;
  }

  const SHEET_Q = "'(?:[^']|'')+'!";
  const SHEET_U = '[\\p{L}_][\\p{L}\\p{N}_.]*!';
  const CELL = '(\\$?)([A-Za-z]{1,3})(\\$?)(\\d{1,7})';
  const END = '(?![\\p{L}\\p{N}_.(!$])';
  const RE_CELLS = new RegExp(`(${SHEET_Q}|${SHEET_U})?${CELL}(?::${CELL})?${END}`, 'uy');
  const RE_COLS = new RegExp(`(${SHEET_Q}|${SHEET_U})?(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3})${END}`, 'uy');
  const RE_ROWS = new RegExp(`(${SHEET_Q}|${SHEET_U})?(\\$?)(\\d{1,7}):(\\$?)(\\d{1,7})${END}`, 'uy');
  const RE_IDENT = /[\p{L}_][\p{L}\p{N}_.]*/uy;
  const RE_NUM = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const RE_ERR = /#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|SPILL!|CALC!)/y;

  function unquoteSheet(p) {
    if (!p) return null;
    const s = p.slice(0, -1);
    return s[0] === "'" ? s.slice(1, -1).replace(/''/g, "'") : s;
  }

  function at(re, text, i) { re.lastIndex = i; return re.exec(text); }

  /**
   * Tokens of a formula ("=..." or without '='): {type, text, start, end, ...}. Types: str, ref, func,
   * name, num, err, op, lp, rp, sep, ws, other. Ref tokens carry sheet (or null) and r0,c0,r1,c1
   * (0-based; r null for whole columns, c null for whole rows) plus the $ flags.
   */
  function tokenize(text) {
    const out = [];
    let i = 0;
    const push = (type, end, extra) => { out.push(Object.assign({ type, text: text.slice(i, end), start: i, end }, extra)); i = end; };
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < text.length) { if (text[j] === '"') { if (text[j + 1] === '"') j += 2; else { j++; break; } } else j++; }
        if (j > text.length) j = text.length;
        push('str', j);
        continue;
      }
      if (/\s/.test(ch)) { let j = i; while (j < text.length && /\s/.test(text[j])) j++; push('ws', j); continue; }
      const prev = out.length ? out[out.length - 1] : null;
      // a reference cannot follow a name/number directly (e.g. inside "LOG10")
      const canRef = !prev || !['name', 'num', 'ref', 'func'].includes(prev.type);
      let m;
      if (canRef && (m = at(RE_CELLS, text, i))) {
        const r0 = +m[5] - 1, c0 = colIndex(m[3]);
        const two = m[9] !== undefined;
        const r1 = two ? +m[9] - 1 : r0, c1 = two ? colIndex(m[7]) : c0;
        if (r0 >= 0 && r1 >= 0 && r0 < MAX_ROW && r1 < MAX_ROW && c0 < MAX_COL && c1 < MAX_COL) {
          push('ref', i + m[0].length, { sheet: unquoteSheet(m[1]), prefix: m[1] || '', r0, c0, r1, c1, range: two,
            abs: [!!m[4], !!m[2], two ? !!m[8] : !!m[4], two ? !!m[6] : !!m[2]] });
          continue;
        }
      }
      if (canRef && (m = at(RE_COLS, text, i))) {
        push('ref', i + m[0].length, { sheet: unquoteSheet(m[1]), prefix: m[1] || '', r0: null, r1: null, c0: colIndex(m[3]), c1: colIndex(m[5]), range: true, cols: true,
          abs: [false, !!m[2], false, !!m[4]] });
        continue;
      }
      if (canRef && (m = at(RE_ROWS, text, i))) {
        push('ref', i + m[0].length, { sheet: unquoteSheet(m[1]), prefix: m[1] || '', r0: +m[3] - 1, r1: +m[5] - 1, c0: null, c1: null, range: true, rows: true,
          abs: [!!m[2], false, !!m[4], false] });
        continue;
      }
      if ((m = at(RE_IDENT, text, i))) {
        const end = i + m[0].length;
        push(text[end] === '(' ? 'func' : 'name', end);
        continue;
      }
      if ((m = at(RE_NUM, text, i))) { push('num', i + m[0].length); continue; }
      if (ch === '#' && (m = at(RE_ERR, text, i))) { push('err', i + m[0].length); continue; }
      if (ch === '(') { push('lp', i + 1); continue; }
      if (ch === ')') { push('rp', i + 1); continue; }
      if (ch === ',' || ch === ';') { push('sep', i + 1); continue; }
      if ((ch === '<' || ch === '>') && (text[i + 1] === '=' || (ch === '<' && text[i + 1] === '>'))) { push('op', i + 2); continue; }
      if ('+-*/^&=<>%:'.includes(ch)) { push('op', i + 1); continue; }
      push('other', i + 1);
    }
    return out;
  }

  /** "A1", "A1:B5", or with a sheet prefix ("Sheet2!A1", "'My sheet'!A1:B2"). */
  function refText(sheet, r0, c0, r1 = r0, c1 = c0) {
    const a = colName(Math.min(c0, c1)) + (Math.min(r0, r1) + 1);
    const b = colName(Math.max(c0, c1)) + (Math.max(r0, r1) + 1);
    const body = a === b ? a : a + ':' + b;
    return sheet ? sheetPrefix(sheet) + body : body;
  }
  function sheetPrefix(sheet) {
    const plain = /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(sheet) && !/^[A-Za-z]{1,3}\d+$/.test(sheet) && !/^(TRUE|FALSE)$/i.test(sheet);
    return (plain ? sheet : "'" + sheet.replace(/'/g, "''") + "'") + '!';
  }

  const POINT_AFTER = new Set(['=', '(', ',', ';', '+', '-', '*', '/', '^', '&', '<', '>', '<=', '>=', '<>', ':']);

  const isFormula = text => typeof text === 'string' && text.length > 0 && text[0] === '=';

  /** True when a reference can be inserted at `pos` (right after '=', an operator, '(' or ','). */
  function canPointAt(text, pos) {
    if (!isFormula(text)) return false;
    const toks = tokenize(text);
    let prev = null;
    for (const tk of toks) {
      if (tk.start >= pos) break;
      if (tk.end > pos) return false; // inside a token (string, name...)
      if (tk.type !== 'ws') prev = tk;
    }
    if (!prev) return false;
    if (prev.start === 0 && prev.text === '=') return true;
    return (prev.type === 'op' && POINT_AFTER.has(prev.text) && prev.text !== ':') || prev.type === 'lp' || prev.type === 'sep';
  }

  /** The reference token touching the caret (ending at or containing pos), or null. */
  function refAt(text, pos) {
    if (!isFormula(text)) return null;
    return tokenize(text).find(tk => tk.type === 'ref' && tk.start < pos && pos <= tk.end) || null;
  }

  /** Inserts (or replaces [start,end)) a reference; returns {text, start, end} of the inserted reference. */
  function insertRef(text, start, end, ref) {
    return { text: text.slice(0, start) + ref + text.slice(end), start, end: start + ref.length };
  }

  /**
   * Function-name autocomplete: the identifier being typed right before `pos` when it is in a place where a
   * function can start. Returns {start, prefix} or null.
   */
  function funcPrefixAt(text, pos) {
    if (!isFormula(text)) return null;
    const m = /[A-Za-z_][A-Za-z0-9_.]*$/.exec(text.slice(0, pos));
    if (!m) return null;
    const start = pos - m[0].length;
    if (/[A-Za-z0-9_.(]/.test(text[pos] || '')) return null;
    if (start === 0) return null;
    // the character before must allow a function start
    const before = text.slice(0, start).replace(/\s+$/, '');
    if (!before.length) return null;
    const last = before[before.length - 1];
    if (!'=(,;+-*/^&<>'.includes(last)) return null;
    // not inside a string
    let q = false;
    for (let i = 0; i < start; i++) if (text[i] === '"') q = !q;
    if (q) return null;
    return { start, prefix: m[0] };
  }

  /** Function names matching a prefix: COMMON ones first, then the others alphabetically. */
  function matchFunctions(prefix, all, limit = 8) {
    const p = prefix.toUpperCase();
    const pool = [...new Set([...COMMON, ...(all || [])])];
    const hits = pool.filter(n => n.startsWith(p));
    hits.sort((a, b) => {
      const ca = COMMON.indexOf(a), cb = COMMON.indexOf(b);
      if ((ca >= 0) !== (cb >= 0)) return ca >= 0 ? -1 : 1;
      if (ca >= 0 && cb >= 0) return (a.length - b.length) || (ca - cb);
      return a.localeCompare(b);
    });
    return hits.slice(0, limit);
  }

  /** The innermost function call around `pos`: {name, arg (0-based), start} or null. */
  function callAt(text, pos) {
    if (!isFormula(text)) return null;
    const stack = [];
    let pendingFunc = null;
    for (const tk of tokenize(text)) {
      if (tk.start >= pos) break;
      if (tk.type === 'func') { pendingFunc = tk; continue; }
      if (tk.type === 'lp') { stack.push(pendingFunc && pendingFunc.end === tk.start ? { name: pendingFunc.text.toUpperCase().replace(/^_XLFN\.|^_XLWS\./, ''), arg: 0, start: pendingFunc.start } : null); pendingFunc = null; continue; }
      pendingFunc = null;
      if (tk.type === 'rp') { stack.pop(); continue; }
      if (tk.type === 'sep' && stack.length && stack[stack.length - 1]) stack[stack.length - 1].arg++;
      if (tk.type === 'str' && tk.end > pos) break;
    }
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
    return null;
  }

  /**
   * References to colour: [{start, end, sheet, r0,c0,r1,c1, color}] where colour indexes repeat for the
   * same reference text (case-insensitive), like spreadsheets do.
   */
  function highlightRefs(text, ncolors = 7) {
    if (!isFormula(text)) return [];
    const seen = new Map();
    const out = [];
    for (const tk of tokenize(text)) {
      if (tk.type !== 'ref') continue;
      const key = tk.text.replace(/\$/g, '').toUpperCase();
      if (!seen.has(key)) seen.set(key, seen.size % ncolors);
      out.push({ start: tk.start, end: tk.end, sheet: tk.sheet, r0: tk.r0, c0: tk.c0, r1: tk.r1, c1: tk.c1, color: seen.get(key) });
    }
    return out;
  }

  /**
   * Shifts the relative parts of every reference by (dr, dc), as copying a formula does. `formula` is
   * without '='. References that fall off the sheet become #REF!.
   */
  function shiftFormula(formula, dr, dc) {
    if (!dr && !dc) return formula;
    const text = '=' + formula;
    let out = '';
    let last = 0;
    for (const tk of tokenize(text)) {
      if (tk.type !== 'ref') continue;
      const [ar0, ac0, ar1, ac1] = tk.abs;
      const mv = (v, abs, d) => (v === null ? null : abs ? v : v + d);
      const r0 = mv(tk.r0, ar0, dr), r1 = mv(tk.r1, ar1, dr), c0 = mv(tk.c0, ac0, dc), c1 = mv(tk.c1, ac1, dc);
      const bad = [r0, r1].some(v => v !== null && (v < 0 || v >= MAX_ROW)) || [c0, c1].some(v => v !== null && (v < 0 || v >= MAX_COL));
      let body;
      if (bad) body = '#REF!';
      else if (tk.cols) body = (ac0 ? '$' : '') + colName(c0) + ':' + (ac1 ? '$' : '') + colName(c1);
      else if (tk.rows) body = (ar0 ? '$' : '') + (r0 + 1) + ':' + (ar1 ? '$' : '') + (r1 + 1);
      else {
        const cell = (c, r, absC, absR) => (absC ? '$' : '') + colName(c) + (absR ? '$' : '') + (r + 1);
        body = cell(c0, r0, ac0, ar0) + (tk.range ? ':' + cell(c1, r1, ac1, ar1) : '');
      }
      out += text.slice(last, tk.start) + (bad ? body : tk.prefix + body);
      last = tk.end;
    }
    out += text.slice(last);
    return out.slice(1);
  }

  return { COMMON, tokenize, refText, sheetPrefix, isFormula, canPointAt, refAt, insertRef, funcPrefixAt, matchFunctions, callAt, highlightRefs, shiftFormula, colName, colIndex };
}));
