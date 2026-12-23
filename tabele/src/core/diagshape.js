'use strict';
// The workbook's SHAPE for an opt-in diagnostics error report (shared support module, opts.docContext): how many
// sheets, how big each used range is (as buckets), how many formulas, merges, validations, conditional formats,
// tables, images and defined names, hidden sheets; the active cell's KIND (empty / number / text / bool / date /
// formula / error) and, for a formula, the names of the functions it uses (only names HyperFormula knows; anything
// else counts as "other"). Never a value, a formula's references, a sheet name, a defined name or text.
// Bounded: at most CELL_LIMIT cells are looked at per report; never throws (a problem gives { error: <class> }).

const CELL_LIMIT = 200000;
const MAX_SHEETS = 30;

function bucket(n) {
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 1) return String(Math.floor(n));
  for (const [hi, label] of [[5, '2-5'], [20, '6-20'], [100, '21-100'], [1000, '101-1000'], [10000, '1001-10000'], [100000, '10001-100000']]) if (n <= hi) return label;
  return '100000+';
}

let known = null;
function knownFunctions() {
  if (known) return known;
  known = new Set();
  try {
    const { HyperFormula } = require('hyperformula');
    for (const lang of HyperFormula.getRegisteredLanguagesCodes ? HyperFormula.getRegisteredLanguagesCodes() : ['enGB']) {
      for (const f of HyperFormula.getRegisteredFunctionNames(lang)) known.add(String(f).toUpperCase());
    }
  } catch (e) { /* none: every name counts as "other" */ }
  return known;
}

/** '=SUM(A1:B2)+IFERROR(VLOOKUP(x,'Plate 2026'!A:B,2,0),0)' -> ['IFERROR', 'SUM', 'VLOOKUP'] (known names only) */
function functionNames(formula) {
  const names = new Set();
  const src = String(formula || '').replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''"); // strings and quoted sheet names out
  for (const m of src.matchAll(/(?:^|[^A-Za-z0-9_.])((?:_xlfn\.|_xlws\.)?[A-Za-z][A-Za-z0-9.]{0,40})\s*\(/g)) {
    const n = m[1].replace(/^_xl(?:fn|ws)\./i, '').toUpperCase();
    names.add(knownFunctions().has(n) ? n : 'other');
    if (names.size >= 20) break;
  }
  return [...names].sort();
}

function cellKind(book, si, r, c) {
  const input = book.getInput(si, r, c);
  if (input === '' || input == null) return { kind: 'empty' };
  if (typeof input === 'string' && input.startsWith('=')) {
    const v = book.getValue(si, r, c);
    const out = { kind: 'formula', functions: functionNames(input.slice(1)) };
    if (v && typeof v === 'object' && v.error) Object.assign(out, { kind: 'formula-error', errorValue: String(v.error).replace(/[^A-Z0-9#/!?]/g, '').slice(0, 12) });
    return out;
  }
  const v = book.getValue(si, r, c);
  if (v && typeof v === 'object' && v.error) return { kind: 'error' };
  if (typeof v === 'number') return { kind: 'number' };
  if (typeof v === 'boolean') return { kind: 'bool' };
  return { kind: 'text' };
}

function sheetShape(ws, budget) {
  const out = { rows: bucket(ws.actualRowCount != null ? ws.actualRowCount : ws.rowCount), cols: bucket(ws.actualColumnCount != null ? ws.actualColumnCount : ws.columnCount) };
  if (ws.state && ws.state !== 'visible') out.hidden = ws.state === 'veryHidden' ? 'very' : true;
  try { out.merges = Object.keys(ws._merges || {}).length; } catch (e) { /* none */ }
  try { out.validations = Object.keys((ws.dataValidations && ws.dataValidations.model) || {}).length; } catch (e) { /* none */ }
  try { out.conditionalFormats = (ws.conditionalFormattings || []).length; } catch (e) { /* none */ }
  try { out.tables = typeof ws.getTables === 'function' ? ws.getTables().length : Object.keys(ws.tables || {}).length; } catch (e) { /* none */ }
  try { out.images = typeof ws.getImages === 'function' ? ws.getImages().length : 0; } catch (e) { /* none */ }
  let formulas = 0, shared = 0, errors = 0, cells = 0;
  try {
    ws.eachRow({ includeEmpty: false }, row => {
      if (budget.left <= 0) return;
      row.eachCell({ includeEmpty: false }, cell => {
        if (--budget.left <= 0) return;
        cells++;
        const v = cell.value;
        if (v && typeof v === 'object') {
          if (v.formula !== undefined || v.sharedFormula !== undefined) { formulas++; if (v.sharedFormula !== undefined) shared++; }
          else if (v.error) errors++;
        }
      });
    });
  } catch (e) { out.scanError = true; }
  Object.assign(out, { cells: bucket(cells), formulas: bucket(formulas), sharedFormulas: bucket(shared), errorCells: bucket(errors) });
  if (budget.left <= 0) out.truncated = true;
  return out;
}

/**
 * bookShape(book, { sheet, row, col }?) -> { book: { … } }. book: a Book (src/core/book.js) or null (a new window
 * before its workbook exists).
 */
function bookShape(book, cellRef) {
  if (!book) return { book: null };
  const out = {};
  try {
    const sheets = book.sheets || [];
    out.sheets = sheets.length;
    out.hiddenSheets = sheets.filter(ws => ws.state && ws.state !== 'visible').length;
    out.state = book.filePath ? 'opened' : 'new';
    out.dirty = !!book.dirty;
    if (book.sourceFormat && /^[a-z0-9]{1,10}$/.test(book.sourceFormat)) out.format = book.sourceFormat;
    try { out.definedNames = ((book.wb && book.wb.definedNames && book.wb.definedNames.model) || []).length; } catch (e) { /* none */ }
    try { out.date1904 = !!(book.wb && book.wb.properties && book.wb.properties.date1904); } catch (e) { /* none */ }
    out.undo = bucket(book.undoStack ? book.undoStack.length : 0);
    const budget = { left: CELL_LIMIT };
    out.sheetShapes = sheets.slice(0, MAX_SHEETS).map(ws => sheetShape(ws, budget));
    if (cellRef && Number.isInteger(cellRef.sheet) && Number.isInteger(cellRef.row) && Number.isInteger(cellRef.col)) {
      out.activeSheet = cellRef.sheet;
      try { out.activeCell = cellKind(book, cellRef.sheet, cellRef.row, cellRef.col); } catch (e) { out.activeCell = { kind: 'unknown' }; }
    }
  } catch (e) {
    out.error = String(e && e.name || 'Error').slice(0, 40);
  }
  return { book: out };
}

module.exports = { bookShape, functionNames, bucket, CELL_LIMIT };
