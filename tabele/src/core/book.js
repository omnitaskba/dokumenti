'use strict';
// Workbook model for Tabele. Runs in plain Node (no Electron).
// The loaded ExcelJS workbook is the source of truth and is mutated in place;
// HyperFormula mirrors cell contents for formula evaluation.

const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { HyperFormula, DetailedCellError } = require('hyperformula');
const SSF = require('ssf');
const { describeStyle } = require('./style');
const autofit = require('./autofit');
const numfmt = require('./numfmt');
const formulaText = require('./formula');
const fillSeries = require('./fill');
const autosum = require('./autosum');
const sorting = require('./sort');
const csv = require('./csv');
const { readXlsx } = require('./xlsxread');
const { tEn } = require('../i18n');

/** Error whose message can be shown translated: main uses err.i18nKey / err.i18nVars. */
function bookError(key, vars) {
  const e = new Error(tEn(key, vars));
  e.i18nKey = key;
  e.i18nVars = vars;
  return e;
}

const VT = ExcelJS.ValueType;
const HF_CONFIG = {
  licenseKey: 'gpl-v3',
  maxRows: 1048576,
  maxColumns: 16384,
  evaluateNullToZero: true,
  useStats: false,
};
// HyperFormula error types for which we prefer the cached result stored in the file
// (unsupported function, unparsable formula, external refs, circular refs).
const FALLBACK_ERRORS = new Set(['NAME', 'ERROR', 'LIC', 'CYCLE', 'REF']);
const MAX_STYLE_CELLS = 250000;

// ---------------------------------------------------------------- helpers

function dateToSerial(d) {
  return d.getTime() / 86400000 + 25569;
}

function colName(c) { // 0-based -> "A"
  let s = '';
  c += 1;
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

function parseAddress(a) { // "B12" -> {r:11,c:1}
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(a).trim());
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  const r = parseInt(m[2], 10);
  if (r < 1 || c < 1) return null;
  return { r: r - 1, c: c - 1 };
}

function addr(r, c) { return colName(c) + (r + 1); }

function richToText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v.richText)) return v.richText.map(p => (p && p.text != null ? String(p.text) : '')).join('');
  if (typeof v === 'object' && !(v instanceof Date)) return typeof v.text === 'string' ? v.text : ''; // never "[object Object]"
  return String(v);
}

function isFormulaValue(v) {
  return v != null && typeof v === 'object' && (v.formula !== undefined || v.sharedFormula !== undefined);
}

function stripXlfn(f) {
  return f.replace(/_xlfn\.(_xlws\.)?|_xlws\./gi, '');
}

function restoreXlfn(newF, origF) {
  if (!origF || !/_xl(fn|ws)\./i.test(origF)) return newF;
  const prefixes = new Map();
  origF.replace(/((?:_xlfn\.)?(?:_xlws\.)?)([A-Za-z][A-Za-z0-9.]*)\(/g, (m, p, n) => {
    if (p) prefixes.set(n.toUpperCase(), p);
    return m;
  });
  return newF.replace(/(^|[^A-Za-z0-9_.])([A-Za-z][A-Za-z0-9.]*)\(/g, (m, pre, n) =>
    prefixes.has(n.toUpperCase()) ? pre + prefixes.get(n.toUpperCase()) + n + '(' : m);
}

/** ExcelJS cell value -> HyperFormula raw content */
function toHF(v) {
  if (v == null) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === '' ? null : "'" + v;
  if (v instanceof Date) return dateToSerial(v);
  if (typeof v === 'object') {
    if (v.formula !== undefined) return '=' + stripXlfn(String(v.formula));
    if (v.richText) return "'" + richToText(v);
    if (v.hyperlink !== undefined) return "'" + richToText(v.text);
    if (v.error) return "'" + v.error;
  }
  return null;
}

function normalizeResult(res) {
  if (res == null) return null;
  if (res instanceof Date) return dateToSerial(res);
  if (typeof res === 'object' && res.error) return { error: res.error };
  if (typeof res === 'object') return richToText(res);
  return res;
}

function findCell(ws, r, c) {
  const row = ws._rows[r];
  return row ? row._cells[c] : undefined;
}

function cloneJSON(o) { return o == null ? o : structuredClone(o); }

function formatNumber(v, fmt) {
  if (!Number.isFinite(v)) return String(v);
  try {
    return SSF.format(fmt || 'General', v);
  } catch (e) {
    // "dd.mm.yyyy" (common in Bosnian/European files; ExcelJS also drops "\." escapes when reading):
    // SSF rejects the bare dots, so quote them and try again
    if (fmt && /[dy]/i.test(fmt) && fmt.includes('.')) {
      try { return SSF.format(quoteDots(fmt), v); } catch (e2) { /* fall through */ }
    }
    return String(v);
  }
}

function quoteDots(fmt) {
  let out = '', q = false;
  for (const ch of fmt) {
    if (ch === '"') q = !q;
    out += !q && ch === '.' ? '"."' : ch;
  }
  return out;
}

function isDateFormat(fmt) {
  if (!fmt) return false;
  try { return SSF.is_date(fmt); } catch (e) { return false; }
}

/** Interprets user input as an ExcelJS value. Returns {value, numFmt?}. */
function parseInput(input) {
  if (input == null) return { value: null };
  const s = String(input);
  if (s === '') return { value: null };
  if (s[0] === "'") return { value: s.slice(1) };
  if (s[0] === '=' && s.length > 1) return { value: { formula: s.slice(1) } };
  const t = s.trim();
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(t)) return { value: Number(t) };
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(t)) return { value: Number(t.replace(/,/g, '')), numFmt: '#,##0.##' };
  const pm = /^([+-]?(\d+(\.\d*)?|\.\d+))\s*%$/.exec(t);
  if (pm) return { value: Number(pm[1]) / 100, numFmt: '0%' };
  if (/^(true|false)$/i.test(t)) return { value: t.toUpperCase() === 'TRUE' };
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (dm) {
    const d = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
    if (!isNaN(d)) return { value: d, numFmt: 'yyyy-mm-dd' };
  }
  return { value: s };
}

/** Make the sheet easy to edit: expand shared formulas into plain formulas. */
function normalizeSheet(ws) {
  const slaves = [];
  const masters = [];
  const orphans = [];
  ws.eachRow({ includeEmpty: false }, row => {
    row.eachCell({ includeEmpty: false }, cell => {
      if (cell.type !== VT.Formula) return;
      const v = cell.value;
      // <f t="shared" si="…"/> whose master is missing (or comes later in the file): ExcelJS keeps only the result
      if (v.formula === undefined && v.sharedFormula === undefined) orphans.push(cell);
      else if (v.sharedFormula !== undefined) slaves.push(cell);
      else if (v.shareType === 'shared') masters.push(cell);
    });
  });
  // translate children first (they need the master's formula), then demote masters. A child whose master is
  // missing or cannot be translated keeps its cached result as a plain value.
  const formulaOf = cell => { try { return cell.formula; } catch (e) { return undefined; } };
  const translated = slaves.map(cell => ({ cell, formula: formulaOf(cell), result: cell.value.result }));
  for (const t of translated) {
    t.cell.value = t.formula ? { formula: t.formula, result: t.result } : plainResult(t.result);
  }
  for (const cell of masters) {
    const v = cell.value;
    cell.value = { formula: v.formula, result: v.result };
  }
  for (const cell of orphans) cell.value = plainResult(cell.value.result);
}

// a formula's cached result as a cell value (rich text and dates as ExcelJS keeps them; nothing -> empty)
function plainResult(res) {
  if (res === undefined || res === null) return null;
  if (typeof res === 'object' && !(res instanceof Date) && !res.error && !res.richText) return null;
  return res;
}

function sheetToArray(ws) {
  const arr = [];
  ws.eachRow({ includeEmpty: false }, (row, rn) => {
    const ra = [];
    row.eachCell({ includeEmpty: false }, (cell, cn) => {
      if (cell.type === VT.Merge) return;
      const h = toHF(cell.value);
      if (h !== null) ra[cn - 1] = h;
    });
    arr[rn - 1] = ra;
  });
  for (let i = 0; i < arr.length; i++) {
    const ra = arr[i] || (arr[i] = []);
    for (let j = 0; j < ra.length; j++) if (ra[j] === undefined) ra[j] = null;
  }
  return arr;
}

const INVALID_SHEET_CHARS = /[\[\]:*?/\\]/;

// ---------------------------------------------------------------- Book

class Book {
  constructor(wb, info = {}) {
    this.wb = wb;
    this.filePath = info.filePath || null;
    this.sourceFormat = info.format || 'xlsx';
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    if (wb.worksheets.length === 0) wb.addWorksheet('Sheet1');
    this.sheets = wb.worksheets.slice();
    for (const ws of this.sheets) normalizeSheet(ws);
    this._styleIds = new WeakMap();
    this._styleKeys = new Map([['{}', 0]]);
    this._styleList = [{}];
    this._filterCriteria = new WeakMap(); // ws -> Map(col -> Set of allowed display texts)
    this._filterLegacy = new WeakMap();   // ws -> Set of rows a file arrived filtered with (criteria not readable)
    this._autoRows = new WeakMap();       // ws -> Set of rows whose height Tabele fitted (not set by hand)
    this.csvExport = null;                // {si} after "Save As CSV": Save keeps writing that CSV
    this.loadWarnings = (info.dropped || []).slice(); // features left out while reading (xlsxread FEATURES keys, 'formulas')
    this._buildHF();
  }

  /**
   * Opens an .xlsx/.xlsm/.xls/.csv/.tsv. sheetBase is the localised default sheet name stem (as in create()): a
   * CSV/TSV has no sheet names, so its one sheet is named sheetBase + "1" ("List1" in Bosnian).
   */
  static async open(file, opts = {}) {
    // a failure carries diagStage (read / import.sheetjs / parse.xlsx / model) for the opt-in error report
    const at = { stage: 'read' };
    try { return await Book._open(file, opts, at); } catch (e) {
      if (e && typeof e === 'object' && !e.diagStage) { try { e.diagStage = at.stage; } catch (x) { /* frozen */ } }
      throw e;
    }
  }

  static async _open(file, { sheetBase = 'Sheet' } = {}, at = {}) {
    const ext = path.extname(file).toLowerCase().slice(1);
    let wb;
    let dropped = [];
    let cause = null;
    if (ext === 'xls' || ext === 'csv' || ext === 'tsv') {
      at.stage = 'import.sheetjs';
      wb = require('./importers').importWithSheetJS(file, ext, { sheetBase });
    } else {
      // robust against files ExcelJS alone cannot read (see xlsxread.js); `dropped` lists what was left out
      const bytes = fs.readFileSync(file);
      at.stage = 'parse.xlsx';
      const r = await readXlsx(bytes);
      wb = r.wb;
      dropped = r.dropped;
      cause = r.cause || null;
      if (r.dropped.length) {
        console.error('[tabele] workbook read with repairs:', JSON.stringify({ dropped: r.dropped, repaired: r.repaired }),
          r.cause ? `${r.cause.name}: ${r.cause.message}` : '');
      }
    }
    at.stage = 'model';
    if (wb.worksheets.length === 0) wb.addWorksheet(sheetBase + '1');
    const book = new Book(wb, { filePath: file, format: ext || 'xlsx', dropped });
    book.loadCause = cause; // the error that made the reader leave features out (for the error report)
    return book;
  }

  /** New empty workbook. sheetBase is the localised default sheet name stem ("Sheet", "List"). */
  static create({ sheetBase = 'Sheet' } = {}) {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet(sheetBase + '1');
    return new Book(wb, { format: 'xlsx' });
  }

  /** true when Save can write back to the same path (native xlsx, or a CSV this document was saved as) */
  get canSaveInPlace() {
    return !!this.filePath && (this.sourceFormat === 'xlsx' || (this.sourceFormat === 'csv' && !!this.csvExport));
  }

  _buildHF() {
    const data = {};
    for (const ws of this.sheets) data[ws.name] = sheetToArray(ws);
    try {
      this.hf = HyperFormula.buildFromSheets(data, HF_CONFIG);
      return;
    } catch (e) {
      // HyperFormula refused the book (a formula nested deeper than its parser's stack, ...): the longest formulas,
      // then all of them, take part with their saved results; they keep their formula in the file.
      console.error('[tabele] calculation engine refused the workbook:', e && e.name, e && e.message);
      this.loadWarnings.push('formulas');
      this.hfError = e;
    }
    for (const limit of [1000, 0]) {
      for (const ws of this.sheets) {
        const arr = data[ws.name];
        ws.eachRow({ includeEmpty: false }, (row, rn) => {
          row.eachCell({ includeEmpty: false }, (cell, cn) => {
            const v = cell.value;
            if (!isFormulaValue(v) || String(v.formula || '').length < limit) return;
            const r = normalizeResult(v.result);
            arr[rn - 1][cn - 1] = r == null ? null : typeof r === 'object' ? "'" + r.error : typeof r === 'string' ? "'" + r : r;
          });
        });
      }
      try {
        this.hf = HyperFormula.buildFromSheets(data, HF_CONFIG);
        return;
      } catch (e) { if (limit === 0) throw this.hfError; }
    }
  }

  _hfId(ws) { return this.hf.getSheetId(ws.name); }

  _ws(si) {
    const ws = this.sheets[si];
    if (!ws) throw new Error(`No sheet at index ${si}`);
    return ws;
  }

  // ------------------------------------------------------------ reading

  sheetNames() { return this.sheets.map(ws => ws.name); }

  getSheetInfo(si) {
    const ws = this._ws(si);
    const defColChars = ws.properties.defaultColWidth || 8.43;
    const defaultColWidth = Book.charsToPx(defColChars);
    const defaultRowHeight = Math.round((ws.properties.defaultRowHeight || 15) * 4 / 3);
    const colWidths = {};
    (ws.columns || []).forEach((col, i) => {
      if (!col) return;
      if (col.hidden) colWidths[i] = 0;
      else if (col.width != null) colWidths[i] = Book.charsToPx(col.width);
    });
    const rowHeights = {};
    let rowCount = 0;
    let colCount = 0;
    const seen = new Map();
    ws._rows.forEach((row, i) => {
      if (!row) return;
      if (row.hidden) rowHeights[i] = 0;
      else if (row.height != null) rowHeights[i] = Math.round(row.height * 4 / 3);
      else {
        // no stored height: like Excel, a row grows with the largest font in it (15 pt for 11 pt)
        let fs = 0;
        for (const cell of row._cells) {
          const st = cell && cell.style;
          if (!st || !st.font || !st.font.size) continue;
          if (!seen.has(st)) seen.set(st, st.font.size);
          fs = Math.max(fs, seen.get(st));
        }
        if (fs > 11) rowHeights[i] = Math.round(fs * (15 / 11) * 4 / 3);
      }
      if (row._cells.length) {
        rowCount = Math.max(rowCount, i + 1);
        colCount = Math.max(colCount, row._cells.length);
      }
    });
    const merges = Object.values(ws._merges || {}).map(m => {
      const d = m.model;
      rowCount = Math.max(rowCount, d.bottom);
      colCount = Math.max(colCount, d.right);
      return [d.top - 1, d.left - 1, d.bottom - 1, d.right - 1];
    });
    const view = this.getView(si);
    const f = this._filterRange(ws);
    let filter = null;
    if (f) {
      const crit = this._filterCriteria.get(ws);
      let hidden = 0;
      for (let r = f.r0 + 1; r <= f.r1; r++) { const row = ws._rows[r]; if (row && row.hidden) hidden++; }
      filter = Object.assign({}, f, { cols: crit ? [...crit.keys()] : [], hidden });
      rowCount = Math.max(rowCount, f.r1 + 1);
      colCount = Math.max(colCount, f.c1 + 1);
    }
    return { name: ws.name, rowCount, colCount, defaultColWidth, defaultRowHeight, colWidths, rowHeights, merges,
      freeze: view.freeze, zoom: view.zoom, filter };
  }

  // ------------------------------------------------------------ views: frozen panes, zoom (worksheet `views`)

  /** {freeze: {rows, cols}, zoom (50–200)} from the sheet's first view. */
  getView(si) {
    const ws = this._ws(si);
    const v = (ws.views && ws.views[0]) || {};
    const frozen = v.state === 'frozen';
    const rows = frozen ? Math.max(0, Math.min(1048575, v.ySplit | 0)) : 0;
    const cols = frozen ? Math.max(0, Math.min(16383, v.xSplit | 0)) : 0;
    let zoom = Number(v.zoomScale) || 100;
    zoom = Math.max(50, Math.min(200, Math.round(zoom)));
    return { freeze: { rows, cols }, zoom };
  }

  /**
   * Changes the sheet's view: freeze {rows, cols} (0/0 unfreezes) and/or zoom (percent, 50–200). Stored in the
   * worksheet's first view (state 'frozen' + xSplit/ySplit, zoomScale), so Excel shows the same. Not undoable
   * (view settings, like Excel).
   */
  setView(si, { freeze, zoom } = {}) {
    const ws = this._ws(si);
    const views = Array.isArray(ws.views) ? ws.views.slice() : [];
    const v = Object.assign({}, views[0] || {});
    if (freeze) {
      const rows = Math.max(0, Math.min(1048575, freeze.rows | 0));
      const cols = Math.max(0, Math.min(16383, freeze.cols | 0));
      if (rows || cols) {
        v.state = 'frozen';
        v.ySplit = rows;
        v.xSplit = cols;
        v.topLeftCell = addr(rows, cols);
        if (!rows) delete v.ySplit;
        if (!cols) delete v.xSplit;
      } else {
        v.state = 'normal';
        delete v.xSplit; delete v.ySplit; delete v.topLeftCell; delete v.activePane;
      }
    }
    if (zoom != null) {
      const z = Math.max(50, Math.min(200, Math.round(Number(zoom) || 100)));
      v.zoomScale = z;
      v.zoomScaleNormal = z;
    }
    if (!v.state) v.state = 'normal';
    views[0] = v;
    ws.views = views;
    this.dirty = true;
    return this.getView(si);
  }

  static charsToPx(w) { return autofit.charsToPx(w); }
  static pxToChars(px) { return autofit.pxToChars(px); }

  _styleId(style) {
    if (!style) return 0;
    let id = this._styleIds.get(style);
    if (id !== undefined) return id;
    const desc = describeStyle(style);
    const key = JSON.stringify(desc);
    id = this._styleKeys.get(key);
    if (id === undefined) {
      id = this._styleList.length;
      this._styleList.push(desc);
      this._styleKeys.set(key, id);
    }
    this._styleIds.set(style, id);
    return id;
  }

  /** Style id for a merged area's master: its own style plus the right / bottom edges of the area. */
  _mergedStyleId(ws, cell, m) {
    const own = this._styleList[this._styleId(cell.style)];
    const right = findCell(ws, m.top - 1, m.right - 1);
    const bottom = findCell(ws, m.bottom - 1, m.left - 1);
    const rd = right ? this._styleList[this._styleId(right.style)] : {};
    const bd = bottom ? this._styleList[this._styleId(bottom.style)] : {};
    if (rd.br === own.br && bd.bb === own.bb) return this._styleId(cell.style);
    const desc = Object.assign({}, own);
    if (rd.br) desc.br = rd.br; else delete desc.br;
    if (bd.bb) desc.bb = bd.bb; else delete desc.bb;
    const key = JSON.stringify(desc);
    let id = this._styleKeys.get(key);
    if (id === undefined) {
      id = this._styleList.length;
      this._styleList.push(desc);
      this._styleKeys.set(key, id);
    }
    return id;
  }

  /** Computed value of a cell: number | string | boolean | {error} | null */
  getValue(si, r, c) {
    const ws = this._ws(si);
    const cell = findCell(ws, r, c);
    if (!cell || cell.type === VT.Merge) return null;
    return this._computed(ws, cell, r, c);
  }

  _computed(ws, cell, r, c) {
    const v = cell.value;
    if (isFormulaValue(v)) {
      const hv = this.hf.getCellValue({ sheet: this._hfId(ws), row: r, col: c });
      if (hv instanceof DetailedCellError) {
        if (FALLBACK_ERRORS.has(hv.type) && v.result != null) return normalizeResult(v.result);
        return { error: hv.value };
      }
      return hv;
    }
    if (v == null) return null;
    if (v instanceof Date) return dateToSerial(v);
    if (typeof v === 'object') {
      if (v.error) return { error: v.error };
      if (v.hyperlink !== undefined) return richToText(v.text);
      return richToText(v);
    }
    return v;
  }

  _display(ws, cell, r, c) {
    const v = this._computed(ws, cell, r, c);
    const fmt = cell.numFmt;
    if (v == null) return ['', ''];
    if (typeof v === 'number') return [numfmt.localizeDateText(formatNumber(v, fmt), fmt), 'n'];
    if (typeof v === 'boolean') return [v ? 'TRUE' : 'FALSE', 'b'];
    if (typeof v === 'object' && v.error) return [String(v.error), 'e'];
    const s = String(v);
    if (fmt && fmt.includes('@') && fmt !== '@') {
      try { return [SSF.format(fmt, s), 's']; } catch (e) { /* ignore */ }
    }
    return [s, 's'];
  }

  /** Display text for a cell (formatted). */
  getText(si, r, c) {
    const ws = this._ws(si);
    const cell = findCell(ws, r, c);
    if (!cell || cell.type === VT.Merge) return '';
    return this._display(ws, cell, r, c)[0];
  }

  /**
   * Cells in a block (0-based, inclusive). Returns {cells:[[r,c,text,kind,styleId]], styles:{id:desc}}.
   */
  getBlock(si, r0, r1, c0, c1) {
    const ws = this._ws(si);
    const cells = [];
    const styles = {};
    const rEnd = Math.min(r1, ws._rows.length - 1);
    for (let r = r0; r <= rEnd; r++) {
      const row = ws._rows[r];
      if (!row) continue;
      const cEnd = Math.min(c1, row._cells.length - 1);
      for (let c = c0; c <= cEnd; c++) {
        const cell = row._cells[c];
        if (!cell || cell.type === VT.Merge) continue;
        const merge = ws._merges && ws._merges[cell.address];
        const sid = merge ? this._mergedStyleId(ws, cell, merge.model) : this._styleId(cell.style);
        const [text, kind] = this._display(ws, cell, r, c);
        if (text === '' && sid === 0) continue;
        if (sid) styles[sid] = this._styleList[sid];
        cells.push([r, c, text, kind, sid]);
      }
    }
    return { cells, styles };
  }

  _master(ws, r, c) {
    const cell = findCell(ws, r, c);
    if (cell && cell.type === VT.Merge) {
      const m = cell.master;
      return { r: m.row - 1, c: m.col - 1 };
    }
    return { r, c };
  }

  /** What the formula bar shows for a cell. */
  getInput(si, r, c) {
    const ws = this._ws(si);
    ({ r, c } = this._master(ws, r, c));
    const cell = findCell(ws, r, c);
    if (!cell) return '';
    const v = cell.value;
    if (v == null) return '';
    if (isFormulaValue(v)) return '=' + v.formula;
    if (v instanceof Date) {
      const fmt = isDateFormat(cell.numFmt) ? cell.numFmt : 'yyyy-mm-dd';
      return formatNumber(dateToSerial(v), fmt);
    }
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'object' && v.error) return v.error;
    const s = typeof v === 'string' ? v : (v.hyperlink !== undefined ? richToText(v.text) : richToText(v));
    const parsed = parseInput(s).value;
    return (typeof parsed === 'string') ? s : "'" + s;
  }

  getCellMeta(si, r, c) {
    const ws = this._ws(si);
    const m = this._master(ws, r, c);
    const cell = findCell(ws, m.r, m.c);
    const style = (cell && cell.style) || {};
    const font = style.font || {};
    const al = style.alignment || {};
    const fmt = style.numFmt || 'General';
    const merge = Object.values(ws._merges || {}).find(x => x.model.top - 1 === m.r && x.model.left - 1 === m.c);
    return {
      r: m.r, c: m.c, address: addr(m.r, m.c), input: this.getInput(si, m.r, m.c),
      bold: !!font.bold, italic: !!font.italic, underline: !!font.underline && font.underline !== 'none', strike: !!font.strike,
      fontName: font.name || 'Calibri', fontSize: font.size || 11,
      hAlign: al.horizontal || null, vAlign: al.vertical || null, wrap: !!al.wrapText,
      numFmt: fmt, numPreset: numfmt.detect(fmt), thousands: numfmt.hasThousands(fmt), merged: !!merge,
    };
  }

  /**
   * Rows a copy of r0..r1 takes: on a filtered sheet only the visible ones (like Excel), otherwise null (all).
   */
  copyRows(si, r0, r1) {
    const ws = this._ws(si);
    const f = this._filterRange(ws);
    if (!f || r1 < f.r0 || r0 > f.r1) return null;
    const rows = [];
    let skipped = false;
    for (let r = r0; r <= r1; r++) {
      const row = ws._rows[r];
      if (row && row.hidden) { skipped = true; continue; }
      rows.push(r);
    }
    return skipped ? rows : null;
  }

  /** Tab-separated display text of a range, for the clipboard (`rows`: only these rows, see copyRows).
   *  `eol`: row separator ('\r\n' on Windows, where Excel and Notepad expect it). */
  getRangeTSV(si, r0, c0, r1, c1, rows = null, eol = '\n') {
    const ws = this._ws(si);
    const lines = [];
    const list = rows || Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i);
    for (const r of list) {
      const parts = [];
      for (let c = c0; c <= c1; c++) {
        const cell = findCell(ws, r, c);
        let t = (!cell || cell.type === VT.Merge) ? '' : this._display(ws, cell, r, c)[0];
        if (/[\t\n\r"]/.test(t)) t = '"' + t.replace(/"/g, '""') + '"';
        parts.push(t);
      }
      lines.push(parts.join('\t'));
    }
    return lines.join(eol);
  }

  // ------------------------------------------------------------ writing

  _snap(ws, r, c) {
    const cell = findCell(ws, r, c);
    if (!cell || cell.type === VT.Merge) return { v: null, s: cell ? cloneJSON(cell.style) : null };
    return { v: cloneJSON(cell.value), s: cloneJSON(cell.style) };
  }

  _write(ws, r, c, snap, withStyle, hf = true) {
    const cell = ws.getCell(r + 1, c + 1);
    if (cell.type === VT.Merge) return;
    cell.value = snap.v;
    if (withStyle) cell.style = snap.s ? cloneJSON(snap.s) : {};
    if (hf) this.hf.setCellContents({ sheet: this._hfId(ws), row: r, col: c }, [[toHF(snap.v)]]);
  }

  /**
   * Applies changes [{r,c,v?,s?}] (v = ExcelJS value, s = full style) as a single undoable step.
   */
  applyChanges(si, changes) {
    const ws = this._ws(si);
    const rec = { ws, cells: [] };
    this.hf.batch(() => {
      for (const ch of changes) {
        const before = this._snap(ws, ch.r, ch.c);
        const after = {
          v: ch.v !== undefined ? ch.v : before.v,
          s: ch.s !== undefined ? ch.s : before.s,
        };
        this._write(ws, ch.r, ch.c, after, ch.s !== undefined);
        rec.cells.push({ r: ch.r, c: ch.c, before, after: { v: cloneJSON(after.v), s: cloneJSON(after.s) } });
      }
    });
    this._pushUndo(rec);
    return rec.cells.length;
  }

  _pushUndo(rec) {
    if (!rec.cells.length && !rec.custom && !(rec.extra && rec.extra.some(p => p.cells.length)) &&
      !(rec.merges && (rec.merges.add.length || rec.merges.remove.length))) return;
    this.undoStack.push(rec);
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }

  _inputChange(ws, r, c, input) {
    const { value, numFmt } = parseInput(input);
    const ch = { r, c, v: value };
    if (numFmt) {
      const cell = findCell(ws, r, c);
      const cur = cell && cell.numFmt;
      if (!cur || cur === 'General') ch.s = Object.assign({}, cloneJSON(cell ? cell.style : {}) || {}, { numFmt });
    }
    return ch;
  }

  /** Sets a single cell from user input text ("=..." formula, number, or text). */
  setCellInput(si, r, c, input) {
    const ws = this._ws(si);
    ({ r, c } = this._master(ws, r, c));
    return this.applyChanges(si, [this._inputChange(ws, r, c, input)]);
  }

  /** Writes a 2D array of input strings starting at (r,c). */
  setInputs(si, r, c, matrix) {
    const ws = this._ws(si);
    const changes = [];
    matrix.forEach((line, i) => line.forEach((input, j) => {
      const cell = findCell(ws, r + i, c + j);
      if (cell && cell.type === VT.Merge) return;
      changes.push(this._inputChange(ws, r + i, c + j, input));
    }));
    return this.applyChanges(si, changes);
  }

  /** Clears values (not formatting) in a range. */
  clearRange(si, r0, c0, r1, c1) {
    const ws = this._ws(si);
    const changes = [];
    const rEnd = Math.min(r1, ws._rows.length - 1);
    for (let r = r0; r <= rEnd; r++) {
      const row = ws._rows[r];
      if (!row) continue;
      const cEnd = Math.min(c1, row._cells.length - 1);
      for (let c = c0; c <= cEnd; c++) {
        const cell = row._cells[c];
        if (cell && cell.type !== VT.Merge && cell.value != null) changes.push({ r, c, v: null });
      }
    }
    return this.applyChanges(si, changes);
  }

  /** Sets a font property (bold/italic/underline) over a range. */
  setFontProp(si, r0, c0, r1, c1, prop, value) {
    const ws = this._ws(si);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_STYLE_CELLS) throw bookError('error.selectionTooLarge');
    const changes = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = findCell(ws, r, c);
        if (cell && cell.type === VT.Merge) continue;
        const s = cloneJSON(cell ? cell.style : null) || {};
        s.font = Object.assign({}, s.font || {}, { [prop]: value });
        if (!value) delete s.font[prop];
        changes.push({ r, c, s });
      }
    }
    return this.applyChanges(si, changes);
  }

  /**
   * Sets the text colour (kind 'font') or background colour (kind 'fill') of every cell in a range,
   * empty cells included; argb null resets it (removes font.color, keeping the rest of the font, or
   * removes the fill). One undoable step. Only styles change, so HyperFormula is not touched.
   * Every cell gets a fresh style object: ExcelJS shares style objects between cells.
   * `coalesce` (any token): if the previous undo step was the same colour kind on the same range with
   * the same token, it is updated instead of pushing a new step (live "More colours…" picking).
   */
  setColor(si, r0, c0, r1, c1, kind, argb, coalesce = null) {
    if (kind !== 'font' && kind !== 'fill') throw new Error('Unknown colour kind ' + kind);
    if (argb != null && !/^[0-9A-Fa-f]{8}$/.test(argb)) throw new Error('Invalid colour ' + argb);
    if (argb != null) argb = argb.toUpperCase();
    return this._restyle(si, r0, c0, r1, c1, next => {
      if (kind === 'font') {
        const font = Object.assign({}, next.font || {});
        if (argb) font.color = { argb }; else delete font.color;
        if (Object.keys(font).length) next.font = font; else delete next.font;
      } else if (argb) next.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
      else delete next.fill;
    }, { kind, coalesce });
  }

  /**
   * Restyles every cell of a range (empty cells included) as one undoable, style-only step:
   * fn(next, r, c, cell) edits `next`, a fresh deep copy of the cell's style (ExcelJS shares style
   * objects between cells, so they are never mutated). `slaves`: include the hidden cells of merged
   * areas (borders). `coalesce`: see setColor.
   */
  _restyle(si, r0, c0, r1, c1, fn, { kind = 'style', coalesce = null, slaves = false } = {}) {
    const ws = this._ws(si);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_STYLE_CELLS) throw bookError('error.selectionTooLarge');
    const top = this.undoStack[this.undoStack.length - 1];
    const range = [r0, c0, r1, c1].join();
    const merge = coalesce != null && top && top.styleOnly && top.ws === ws && top.coalesce === coalesce &&
      top.kind === kind && top.range === range;
    const rec = merge ? top : { ws, cells: [], styleOnly: true, kind, range, coalesce };
    let i = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        // getCell creates missing cells with the row/column style they inherit
        const cell = ws.getCell(r + 1, c + 1);
        if (cell.type === VT.Merge && !slaves) continue;
        const style = cell.style;
        const next = cloneJSON(style) || {};
        fn(next, r, c, cell);
        if (merge) rec.cells[i++].after = { s: next };
        else rec.cells.push({ r, c, before: { s: cloneJSON(style) }, after: { s: next } });
        cell.style = cloneJSON(next);
      }
    }
    if (merge) this.dirty = true;
    else this._pushUndo(rec);
    return rec.cells.length;
  }

  /**
   * Formatting patch over a range, one undo step: {font: {underline, strike, name, size}, alignment:
   * {horizontal, vertical, wrapText}, numFmt}. A null value removes that key.
   */
  setStyle(si, r0, c0, r1, c1, patch) {
    const FONT = ['bold', 'italic', 'underline', 'strike', 'name', 'size'];
    const ALIGN = ['horizontal', 'vertical', 'wrapText'];
    const p = patch || {};
    if (p.font) for (const k of Object.keys(p.font)) if (!FONT.includes(k)) throw new Error('Unknown font property ' + k);
    if (p.alignment) for (const k of Object.keys(p.alignment)) if (!ALIGN.includes(k)) throw new Error('Unknown alignment property ' + k);
    if (p.font && p.font.size != null && !(p.font.size >= 1 && p.font.size <= 409)) throw new Error('Invalid font size ' + p.font.size);
    if (p.font && p.font.name != null && !(typeof p.font.name === 'string' && p.font.name.trim() && p.font.name.length <= 31)) throw new Error('Invalid font name');
    const merge = (obj, changes) => {
      const out = Object.assign({}, obj || {});
      for (const [k, v] of Object.entries(changes)) { if (v == null || v === false) delete out[k]; else out[k] = v; }
      return out;
    };
    return this._restyle(si, r0, c0, r1, c1, next => {
      if (p.font) {
        const f = merge(next.font, p.font);
        // a size without a name (or the reverse) can confuse Excel: fill in the workbook default
        if (f.size && !f.name) f.name = 'Calibri';
        if (f.name && !f.size) f.size = 11;
        if (Object.keys(f).length) next.font = f; else delete next.font;
      }
      if (p.alignment) {
        const a = merge(next.alignment, p.alignment);
        if (Object.keys(a).length) next.alignment = a; else delete next.alignment;
      }
      if ('numFmt' in p) {
        if (p.numFmt == null || p.numFmt === 'General') delete next.numFmt; else next.numFmt = String(p.numFmt);
      }
    });
  }

  /** Number-format buttons: op 'decimalsUp' | 'decimalsDown' | 'thousands', per cell from its own format. */
  adjustNumFmt(si, r0, c0, r1, c1, op) {
    if (!['decimalsUp', 'decimalsDown', 'thousands'].includes(op)) throw new Error('Unknown number format operation ' + op);
    const ws = this._ws(si);
    // thousands: one direction for the whole range, decided by the active (top-left) cell like spreadsheets
    const first = findCell(ws, r0, c0);
    const on = op === 'thousands' && numfmt.hasThousands((first && first.numFmt) || 'General');
    return this._restyle(si, r0, c0, r1, c1, (next, r, c, cell) => {
      const cur = next.numFmt || 'General';
      const v = cell.type === VT.Merge ? null : this._computed(ws, cell, r, c);
      let f;
      if (op === 'thousands') f = numfmt.hasThousands(cur) === on ? numfmt.toggleThousands(cur, v) : cur;
      else f = numfmt.adjustDecimals(cur, op === 'decimalsUp' ? 1 : -1, v);
      if (f === 'General') delete next.numFmt; else next.numFmt = f;
    });
  }

  /** Borders: kind all | outside | thickOutside | top | bottom | left | right | none, on the right edges. */
  setBorders(si, r0, c0, r1, c1, kind) {
    const KINDS = ['all', 'outside', 'thickOutside', 'top', 'bottom', 'left', 'right', 'none'];
    if (!KINDS.includes(kind)) throw new Error('Unknown border kind ' + kind);
    const thin = { style: 'thin', color: { argb: 'FF000000' } };
    const medium = { style: 'medium', color: { argb: 'FF000000' } };
    return this._restyle(si, r0, c0, r1, c1, (next, r, c) => {
      if (kind === 'none') { delete next.border; return; }
      const b = Object.assign({}, next.border || {});
      const edge = (side, line) => { b[side] = cloneJSON(line); };
      if (kind === 'all') for (const side of ['top', 'bottom', 'left', 'right']) edge(side, thin);
      else {
        const line = kind === 'thickOutside' ? medium : thin;
        const want = kind === 'outside' || kind === 'thickOutside' ? ['top', 'bottom', 'left', 'right'] : [kind];
        if (want.includes('top') && r === r0) edge('top', line);
        if (want.includes('bottom') && r === r1) edge('bottom', line);
        if (want.includes('left') && c === c0) edge('left', line);
        if (want.includes('right') && c === c1) edge('right', line);
      }
      next.border = b;
    }, { slaves: true });
  }

  // ------------------------------------------------------------ merging

  _mergesIn(ws, r0, c0, r1, c1) {
    return Object.values(ws._merges || {}).map(m => m.model)
      .filter(d => d.bottom - 1 >= r0 && d.top - 1 <= r1 && d.right - 1 >= c0 && d.left - 1 <= c1)
      .map(d => [d.top - 1, d.left - 1, d.bottom - 1, d.right - 1]);
  }

  /** How many values merging would discard (non-empty cells other than the top-left one). */
  mergeDiscards(si, r0, c0, r1, c1) {
    const ws = this._ws(si);
    let n = 0;
    const rEnd = Math.min(r1, ws._rows.length - 1);
    for (let r = r0; r <= rEnd; r++) {
      const row = ws._rows[r];
      if (!row) continue;
      for (let c = c0; c <= Math.min(c1, row._cells.length - 1); c++) {
        if (r === r0 && c === c0) continue;
        const cell = row._cells[c];
        if (cell && cell.type !== VT.Merge && cell.value != null && cell.value !== '') n++;
      }
    }
    return n;
  }

  /** Merges a range (one undo step); `center` also centres it. Values other than the top-left are dropped. */
  mergeCells(si, r0, c0, r1, c1, center = true) {
    const ws = this._ws(si);
    if (r0 === r1 && c0 === c1) return 0;
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_STYLE_CELLS) throw bookError('error.selectionTooLarge');
    const remove = this._mergesIn(ws, r0, c0, r1, c1);
    const rec = { ws, cells: [], merges: { add: [[r0, c0, r1, c1]], remove }, select: { r0, c0, r1, c1 } };
    const range = m => [m[0] + 1, m[1] + 1, m[2] + 1, m[3] + 1];
    for (const m of remove) ws.unMergeCells(...range(m));
    this.hf.batch(() => {
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const before = this._snap(ws, r, c);
          const isMaster = r === r0 && c === c0;
          const after = { v: isMaster ? before.v : null, s: before.s };
          if (isMaster && center) after.s = Object.assign({}, before.s || {}, { alignment: Object.assign({}, (before.s && before.s.alignment) || {}, { horizontal: 'center' }) });
          this._write(ws, r, c, after, true);
          rec.cells.push({ r, c, before, after: cloneJSON(after) });
        }
      }
    });
    ws.mergeCells(...range([r0, c0, r1, c1]));
    // the hidden cells now share the master's style object: give each its own copy
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r !== r0 || c !== c0) { const cell = ws.getCell(r + 1, c + 1); cell.style = cloneJSON(cell.style) || {}; }
    this._pushUndo(rec);
    return 1;
  }

  /** Unmerges every merged area touching the range (one undo step); the area's format stays on every cell. */
  unmergeCells(si, r0, c0, r1, c1) {
    const ws = this._ws(si);
    const remove = this._mergesIn(ws, r0, c0, r1, c1);
    if (!remove.length) return 0;
    const rec = { ws, cells: [], merges: { add: [], remove } };
    for (const m of remove) {
      const master = findCell(ws, m[0], m[1]);
      const ms = cloneJSON(master ? master.style : null) || {};
      const slaves = [];
      for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) if (r !== m[0] || c !== m[1]) slaves.push({ r, c, before: this._snap(ws, r, c) });
      ws.unMergeCells(m[0] + 1, m[1] + 1, m[2] + 1, m[3] + 1);
      for (const sl of slaves) {
        const after = { v: null, s: ms };
        this._write(ws, sl.r, sl.c, after, true, false);
        rec.cells.push({ r: sl.r, c: sl.c, before: sl.before, after: cloneJSON(after) });
      }
    }
    this._pushUndo(rec);
    return remove.length;
  }

  // ------------------------------------------------------------ fill handle

  _fillItem(ws, r, c) {
    const cell = findCell(ws, r, c);
    if (!cell || cell.type === VT.Merge) return { kind: 'empty', value: null, cell };
    const v = cell.value;
    if (v == null) return { kind: 'empty', value: null, cell };
    if (isFormulaValue(v)) return { kind: 'formula', value: v.formula, cell };
    if (v instanceof Date) return { kind: 'date', value: dateToSerial(v), isDate: true, cell };
    if (typeof v === 'number') return isDateFormat(cell.numFmt) ? { kind: 'date', value: v, cell } : { kind: 'number', value: v, cell };
    if (typeof v === 'string') return { kind: 'text', value: v, cell };
    if (typeof v === 'boolean') return { kind: 'bool', value: v, cell };
    return { kind: 'other', value: v, cell };
  }

  /**
   * Fill handle: extends the source range {r0,c0,r1,c1} by `count` rows/columns in direction
   * dir ('down' | 'up' | 'right' | 'left') with series / copies (see fill.js), formulas with their relative
   * references shifted, and the source formats. One undo step. Returns the whole filled range.
   */
  fill(si, src, dir, count, opts = {}) {
    const ws = this._ws(si);
    if (!['down', 'up', 'right', 'left'].includes(dir)) throw new Error('Unknown fill direction ' + dir);
    count = Math.floor(count);
    if (!(count > 0)) return null;
    const vertical = dir === 'down' || dir === 'up';
    const lines = vertical ? src.c1 - src.c0 + 1 : src.r1 - src.r0 + 1;
    const len = vertical ? src.r1 - src.r0 + 1 : src.c1 - src.c0 + 1;
    if (lines * count > MAX_STYLE_CELLS) throw bookError('error.selectionTooLarge');
    if (vertical ? (dir === 'up' ? src.r0 - count < 0 : src.r1 + count >= 1048576) : (dir === 'left' ? src.c0 - count < 0 : src.c1 + count >= 16384)) throw bookError('error.fillOutside');
    const changes = [];
    for (let l = 0; l < lines; l++) {
      const pos = k => (vertical ? { r: src.r0 + k, c: src.c0 + l } : { r: src.r0 + l, c: src.c0 + k });
      const items = [];
      for (let k = 0; k < len; k++) { const p = pos(k); items.push(this._fillItem(ws, p.r, p.c)); }
      const at = fillSeries.makeSeries(items, { lang: opts.lang });
      for (let j = 0; j < count; j++) {
        const k = dir === 'down' || dir === 'right' ? len + j : -1 - j;
        const t = pos(k);
        const res = at(k);
        const from = items[res.from];
        const fp = pos(res.from);
        let v;
        if (res.kind === 'formula') v = { formula: formulaText.shiftFormula(from.value, t.r - fp.r, t.c - fp.c) };
        else if (res.kind === 'date') v = from.isDate ? new Date(Math.round((res.value - 25569) * 86400000)) : res.value;
        else if (res.kind === 'other') v = cloneJSON(res.value);
        else v = res.value;
        changes.push({ r: t.r, c: t.c, v, s: cloneJSON(from.cell ? from.cell.style : null) || {} });
      }
    }
    this.applyChanges(si, changes);
    const out = { r0: src.r0, c0: src.c0, r1: src.r1, c1: src.c1 };
    if (dir === 'down') out.r1 += count; else if (dir === 'up') out.r0 -= count;
    else if (dir === 'right') out.c1 += count; else out.c0 -= count;
    return out;
  }

  /** Double-click on the fill handle: how many rows to fill down (to the end of the neighbouring data). */
  fillDownExtent(si, src) {
    const ws = this._ws(si);
    const filled = (r, c) => { const cell = findCell(ws, r, c); return !!cell && cell.type !== VT.Merge && cell.value != null && cell.value !== ''; };
    let last = -1;
    for (const adj of [src.c0 - 1, src.c1 + 1]) {
      if (adj < 0 || !filled(src.r1 + 1, adj)) continue;
      let r = src.r1 + 1;
      while (filled(r + 1, adj)) r++;
      last = r;
      break;
    }
    if (last < 0) return 0;
    // stop before data already below the source
    for (let r = src.r1 + 1; r <= last; r++) for (let c = src.c0; c <= src.c1; c++) if (filled(r, c)) return r - src.r1 - 1;
    return last - src.r1;
  }

  // ------------------------------------------------------------ AutoSum, status bar

  _kindAt(ws, r, c) {
    if (r < 0 || c < 0) return 't';
    const cell = findCell(ws, r, c);
    if (!cell || cell.value == null || cell.value === '') return cell && cell.type === VT.Merge ? 't' : 'e';
    if (cell.type === VT.Merge) return 't';
    const v = this._computed(ws, cell, r, c);
    return typeof v === 'number' ? 'n' : 't';
  }

  /**
   * AutoSum (fn SUM | AVERAGE | COUNT | MIN | MAX). A single cell: returns {edit: '=SUM(B2:B5)', r, c,
   * refStart, refEnd} (nothing written: the renderer opens the editor for confirmation). A range: writes
   * one formula per column below it (or to the right of a single row) in one undo step and returns
   * {r0, c0, r1, c1} of the new formulas.
   */
  autoSum(si, sel, fn = 'SUM') {
    if (!autosum.AUTOSUM_FUNCS.includes(fn)) throw new Error('Unknown AutoSum function ' + fn);
    const ws = this._ws(si);
    const kindAt = (r, c) => this._kindAt(ws, r, c);
    let s = sel;
    if (s.r0 === s.r1 && s.c0 === s.c1) {
      if (kindAt(s.r0, s.c0) !== 'n') {
        const g = autosum.guessRange(kindAt, s.r0, s.c0);
        const ref = g ? formulaText.refText(null, g.r0, g.c0, g.r1, g.c1) : '';
        const edit = `=${fn}(${ref})`;
        return { edit, r: s.r0, c: s.c0, refStart: fn.length + 2, refEnd: fn.length + 2 + ref.length };
      }
      // a number: total the run of numbers it belongs to
      let r0 = s.r0, r1 = s.r0;
      while (r0 > 0 && kindAt(r0 - 1, s.c0) === 'n') r0--;
      while (kindAt(r1 + 1, s.c0) === 'n') r1++;
      s = { r0, c0: s.c0, r1, c1: s.c0 };
      if (r0 === r1) { const target = { r: r1 + 1, c: s.c0, range: s }; return this._writeAutoSum(si, ws, [target], fn); }
    }
    return this._writeAutoSum(si, ws, autosum.placeFormulas(kindAt, s), fn);
  }

  _writeAutoSum(si, ws, targets, fn) {
    const changes = targets.map(t => {
      const ch = { r: t.r, c: t.c, v: { formula: `${fn}(${formulaText.refText(null, t.range.r0, t.range.c0, t.range.r1, t.range.c1)})` } };
      // the total takes the number format of the numbers it sums (not for COUNT)
      const cell = findCell(ws, t.r, t.c);
      if (fn !== 'COUNT' && !(cell && cell.numFmt)) {
        for (let r = t.range.r0; r <= t.range.r1; r++) for (let c = t.range.c0; c <= t.range.c1; c++) {
          const src = findCell(ws, r, c);
          if (!ch.s && src && src.numFmt && src.numFmt !== 'General') ch.s = Object.assign({}, cloneJSON(cell ? cell.style : null) || {}, { numFmt: src.numFmt });
        }
      }
      return ch;
    });
    this.applyChanges(si, changes);
    const rs = targets.map(t => t.r), cs = targets.map(t => t.c);
    return { r0: Math.min(...rs), c0: Math.min(...cs), r1: Math.max(...rs), c1: Math.max(...cs) };
  }

  /** Status bar: count / sum / average of a range, formatted with the active cell's number format. */
  getStats(si, r0, c0, r1, c1, ar = r0, ac = c0) {
    const ws = this._ws(si);
    const self = this;
    function* values() {
      const rEnd = Math.min(r1, ws._rows.length - 1);
      for (let r = r0; r <= rEnd; r++) {
        const row = ws._rows[r];
        if (!row) continue;
        const cEnd = Math.min(c1, row._cells.length - 1);
        for (let c = c0; c <= cEnd; c++) {
          const cell = row._cells[c];
          if (!cell || cell.type === VT.Merge) continue;
          yield self._computed(ws, cell, r, c);
        }
      }
    }
    const a = autosum.aggregate(values());
    const act = findCell(ws, ar, ac);
    let fmt = act && act.numFmt;
    if (!fmt || fmt === '@' || /^general$/i.test(fmt)) fmt = null;
    const show = v => (v == null ? '' : fmt ? numfmt.localizeDateText(formatNumber(v, fmt), fmt) : formatNumber(v, 'General'));
    return Object.assign(a, { sumText: show(a.sum), averageText: show(a.average), countText: String(a.count) });
  }

  /** Font names used anywhere in the workbook (for the font dropdown). */
  fontsUsed(limit = 300000) {
    const names = new Set();
    const seen = new WeakSet();
    let n = 0;
    for (const ws of this.sheets) {
      for (const row of ws._rows) {
        if (!row) continue;
        for (const cell of row._cells) {
          if (!cell || ++n > limit) continue;
          const st = cell.style;
          if (!st || seen.has(st)) continue;
          seen.add(st);
          if (st.font && st.font.name) names.add(st.font.name);
        }
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  _writeStyle(ws, r, c, s) {
    // merged (slave) cells too: Excel keeps an area's borders on every cell of it
    const cell = ws.getCell(r + 1, c + 1);
    cell.style = s ? cloneJSON(s) : {};
  }

  /**
   * Pastes cells copied from inside the app, translating relative references in formulas
   * (via HyperFormula's copy/paste) and copying styles. If cut, the source is cleared.
   */
  pasteCells(srcSi, r0, c0, r1, c1, dstSi, dr, dc, cut = false, rows = null) {
    const src = this._ws(srcSi);
    const dst = this._ws(dstSi);
    // `rows`: only these source rows (a copy from a filtered list), pasted one under the other
    const srcRows = rows || Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i);
    const h = srcRows.length;
    const w = c1 - c0 + 1;
    const srcSnaps = [];
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) srcSnaps.push(this._snap(src, srcRows[i], c0 + j));
    const rec = { ws: dst, cells: [], extra: [] };
    const before = new Map();
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) before.set(`${dr + i},${dc + j}`, this._snap(dst, dr + i, dc + j));

    const dstId = this._hfId(dst);
    if (!rows) {
      const srcId = this._hfId(src);
      this.hf.copy({ start: { sheet: srcId, row: r0, col: c0 }, end: { sheet: srcId, row: r1, col: c1 } });
      this.hf.paste({ sheet: dstId, row: dr, col: dc });
    }
    for (let i = 0; i < h; i++) {
      for (let j = 0; j < w; j++) {
        const s = srcSnaps[i * w + j];
        let v = s.v;
        if (isFormulaValue(v)) {
          if (rows) v = { formula: formulaText.shiftFormula(v.formula, dr + i - srcRows[i], dc - c0) };
          else {
            const f = this.hf.getCellFormula({ sheet: dstId, row: dr + i, col: dc + j });
            v = { formula: f ? restoreXlfn(f.slice(1), v.formula) : v.formula };
          }
        }
        const after = { v, s: s.s };
        this._write(dst, dr + i, dc + j, after, true, !!rows);
        rec.cells.push({ r: dr + i, c: dc + j, before: before.get(`${dr + i},${dc + j}`), after: cloneJSON(after) });
      }
    }
    if (cut) {
      const cutRec = [];
      this.hf.batch(() => {
        for (let i = 0; i < h; i++) {
          for (let j = 0; j < w; j++) {
            const r = srcRows[i];
            const c = c0 + j;
            if (src === dst && r >= dr && r < dr + h && c >= dc && c < dc + w) continue;
            const b = this._snap(src, r, c);
            const a = { v: null, s: null };
            this._write(src, r, c, a, true);
            cutRec.push({ r, c, before: b, after: a });
          }
        }
      });
      if (src === dst) rec.cells.push(...cutRec);
      else rec.extra.push({ ws: src, cells: cutRec });
    }
    this._pushUndo(rec);
    return rec.cells.length;
  }

  _applyRec(rec, which) {
    if (rec.custom) {
      // steps that are not plain cell snapshots (sort, filter, hide/unhide, row heights): undo/redo themselves
      const sel = rec.custom(which) || {};
      this.dirty = true;
      return Object.assign({ sheet: this.sheets.indexOf(rec.ws), r0: 0, c0: 0, r1: -1, c1: -1, merges: false, reload: true }, sel);
    }
    const parts = [{ ws: rec.ws, cells: rec.cells }, ...(rec.extra || [])];
    const mg = rec.merges;
    const range = m => [m[0] + 1, m[1] + 1, m[2] + 1, m[3] + 1];
    // merges: going 'after' removes `remove` and adds `add`; going 'before' the other way round
    if (mg) for (const m of (which === 'after' ? mg.remove : mg.add)) rec.ws.unMergeCells(...range(m));
    this.hf.batch(() => {
      for (const part of parts) {
        const list = which === 'before' ? part.cells.slice().reverse() : part.cells;
        for (const ch of list) {
          if (rec.styleOnly) this._writeStyle(part.ws, ch.r, ch.c, ch[which].s);
          else this._write(part.ws, ch.r, ch.c, ch[which], true);
        }
      }
    });
    if (mg) for (const m of (which === 'after' ? mg.add : mg.remove)) rec.ws.mergeCells(...range(m));
    let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
    const cover = (a, b, c, d) => { r0 = Math.min(r0, a); c0 = Math.min(c0, b); r1 = Math.max(r1, c); c1 = Math.max(c1, d); };
    for (const ch of rec.cells) cover(ch.r, ch.c, ch.r, ch.c);
    if (mg) for (const m of [...mg.add, ...mg.remove]) cover(...m);
    if (rec.select) ({ r0, c0, r1, c1 } = rec.select);
    this.dirty = true;
    return { sheet: this.sheets.indexOf(rec.ws), r0, c0, r1, c1, merges: !!mg };
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  undo() {
    const rec = this.undoStack.pop();
    if (!rec) return null;
    this.redoStack.push(rec);
    return this._applyRec(rec, 'before');
  }

  redo() {
    const rec = this.redoStack.pop();
    if (!rec) return null;
    this.undoStack.push(rec);
    return this._applyRec(rec, 'after');
  }

  setColumnWidth(si, c, px) {
    const ws = this._ws(si);
    const col = ws.getColumn(c + 1);
    col.width = Book.pxToChars(px);
    if (px > 0 && col.hidden) col.hidden = false;
    this.dirty = true;
  }

  /** Sets several column widths at once: entries [[c, px | null]] (null = back to default width). */
  setColumnWidths(si, entries) {
    const ws = this._ws(si);
    for (const [c, px] of entries) {
      const col = ws.getColumn(c + 1);
      if (px == null) col.width = undefined;
      else {
        col.width = Book.pxToChars(px);
        if (px > 0 && col.hidden) col.hidden = false;
      }
    }
    if (entries.length) this.dirty = true;
    return entries.length;
  }

  /**
   * Candidate texts for auto-fitting columns c0..c1 (0-based, inclusive): the displayed (formatted)
   * text of each cell, keeping only the longest few per style. Merged cells spanning several columns
   * are ignored. Rows beyond `fullRows` are sampled so huge sheets stay fast.
   * Returns { cols: { [c]: [[text, styleId], ...] }, styles: { [styleId]: desc }, hidden: [c...] }.
   */
  getColumnFitData(si, c0, c1, { fullRows = 5000, sampleRows = 5000, keep = 6 } = {}) {
    const ws = this._ws(si);
    const skip = new Set(); // "r,c" of masters of merges that span several columns
    for (const m of Object.values(ws._merges || {})) {
      const d = m.model;
      if (d.right > d.left && d.right - 1 >= c0 && d.left - 1 <= c1) skip.add((d.top - 1) + ',' + (d.left - 1));
    }
    const collectors = new Map();
    const styles = {};
    const hidden = [];
    for (let c = c0; c <= c1; c++) {
      const col = ws._columns && ws._columns[c];
      if (col && col.hidden) hidden.push(c);
      else collectors.set(c, autofit.makeCollector(keep));
    }
    const nRows = ws._rows.length;
    const stride = nRows > fullRows ? Math.max(1, Math.ceil((nRows - fullRows) / sampleRows)) : 1;
    for (let r = 0; r < nRows; r = r < fullRows ? r + 1 : r + stride) {
      const row = ws._rows[r];
      if (!row) continue;
      const cEnd = Math.min(c1, row._cells.length - 1);
      for (let c = c0; c <= cEnd; c++) {
        const cell = row._cells[c];
        if (!cell || cell.type === VT.Merge || cell.value == null) continue;
        const coll = collectors.get(c);
        if (!coll || (skip.size && skip.has(r + ',' + c))) continue;
        const text = this._display(ws, cell, r, c)[0];
        if (text === '') continue;
        const sid = this._styleId(cell.style);
        if (sid) styles[sid] = this._styleList[sid];
        coll.add(text, sid);
      }
    }
    const cols = {};
    for (const [c, coll] of collectors) cols[c] = coll.result();
    return { cols, styles, hidden };
  }

  // ------------------------------------------------------------ structure

  insertRows(si, at, n = 1) { this._restructure(si, 'row', at, n); }
  deleteRows(si, at, n = 1) { this._restructure(si, 'row', at, -n); }
  insertColumns(si, at, n = 1) { this._restructure(si, 'col', at, n); }
  deleteColumns(si, at, n = 1) { this._restructure(si, 'col', at, -n); }

  _restructure(si, axis, at, delta) {
    const ws = this._ws(si);
    const id = this._hfId(ws);
    if (axis === 'row') {
      if (delta > 0) this.hf.addRows(id, [at, delta]); else this.hf.removeRows(id, [at, -delta]);
    } else if (delta > 0) this.hf.addColumns(id, [at, delta]); else this.hf.removeColumns(id, [at, -delta]);

    const n = Math.abs(delta);
    const mapIdx = i => {
      if (i < at) return i;
      if (delta > 0) return i + n;
      return i < at + n ? -1 : i - n;
    };
    const mapRange = (a, b) => {
      if (delta > 0) return [a >= at ? a + n : a, b >= at ? b + n : b];
      const na = a < at ? a : (a >= at + n ? a - n : at);
      const nb = b < at ? b : (b >= at + n ? b - n : at - 1);
      return [na, nb];
    };

    // snapshot rows/cells/merges
    const rows = [];
    const cells = [];
    ws._rows.forEach((row, ri) => {
      if (!row) return;
      rows.push({ r: ri, height: row.height, hidden: row.hidden, outlineLevel: row.outlineLevel, style: cloneJSON(row.style) });
      row._cells.forEach((cell, ci) => {
        if (!cell) return;
        const merged = cell.type === VT.Merge;
        cells.push({ r: ri, c: ci, v: merged ? null : cell.value, s: cell.style, merged, note: cell.note });
      });
    });
    const merges = Object.values(ws._merges || {}).map(m => m.model);
    ws._rows = [];
    ws._merges = {};

    for (const rp of rows) {
      const nr = axis === 'row' ? mapIdx(rp.r) : rp.r;
      if (nr < 0) continue;
      const row = ws.getRow(nr + 1);
      if (rp.height != null) row.height = rp.height;
      if (rp.hidden) row.hidden = true;
      if (rp.outlineLevel) row.outlineLevel = rp.outlineLevel;
      if (rp.style && Object.keys(rp.style).length) row.style = rp.style;
    }
    for (const cp of cells) {
      const nr = axis === 'row' ? mapIdx(cp.r) : cp.r;
      const nc = axis === 'col' ? mapIdx(cp.c) : cp.c;
      if (nr < 0 || nc < 0) continue;
      const cell = ws.getCell(nr + 1, nc + 1);
      if (!cp.merged) cell.value = cp.v;
      if (cp.s) cell.style = cp.s;
      if (cp.note) cell.note = cp.note;
    }
    for (const m of merges) {
      let { top, left, bottom, right } = m;
      if (axis === 'row') [top, bottom] = mapRange(top - 1, bottom - 1).map(x => x + 1);
      else [left, right] = mapRange(left - 1, right - 1).map(x => x + 1);
      if (bottom < top || right < left || (top === bottom && left === right)) continue;
      ws.mergeCellsWithoutStyle(top, left, bottom, right);
    }

    if (axis === 'col') {
      const defs = (ws._columns || []).map(col => (col ? col.defn : null));
      ws._columns = null;
      defs.forEach((d, i) => {
        const ni = mapIdx(i);
        if (ni < 0 || !d) return;
        if (d.width == null && !d.hidden && !d.style) return;
        ws.getColumn(ni + 1).defn = d;
      });
      this.wb.definedNames.spliceColumns(ws.name, at + 1, delta < 0 ? n : 0, delta > 0 ? n : 0);
    } else {
      this.wb.definedNames.spliceRows(ws.name, at + 1, delta < 0 ? n : 0, delta > 0 ? n : 0);
    }
    // the filter range (and its criteria columns) follow the cells
    const f = this._filterRange(ws);
    if (f) {
      if (axis === 'row') [f.r0, f.r1] = mapRange(f.r0, f.r1);
      else {
        [f.c0, f.c1] = mapRange(f.c0, f.c1);
        const crit = this._filterCriteria.get(ws);
        if (crit) this._filterCriteria.set(ws, new Map([...crit].map(([c, v]) => [mapIdx(c), v]).filter(([c]) => c >= 0)));
      }
      this._setFilterRange(ws, f.r1 >= f.r0 && f.c1 >= f.c0 ? f : null);
    }
    this._autoRows.delete(ws);

    this._syncFormulas();
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = true;
  }

  /** After structural changes, copy HyperFormula's (reference-adjusted) formulas back into ExcelJS. */
  _syncFormulas() {
    for (const ws of this.sheets) {
      const id = this._hfId(ws);
      ws.eachRow({ includeEmpty: false }, (row, rn) => {
        row.eachCell({ includeEmpty: false }, (cell, cn) => {
          if (cell.type !== VT.Formula) return;
          const v = cell.value;
          let f;
          try { f = this.hf.getCellFormula({ sheet: id, row: rn - 1, col: cn - 1 }); } catch (e) { return; }
          if (!f) return;
          const nf = restoreXlfn(f.slice(1), v.formula);
          if (nf !== v.formula) cell.value = Object.assign({}, v, { formula: nf });
        });
      });
    }
  }

  validateSheetName(name, exceptIndex = -1) {
    name = String(name || '').trim();
    if (!name) return 'error.sheetName.empty';
    if (name.length > 31) return 'error.sheetName.tooLong';
    if (INVALID_SHEET_CHARS.test(name)) return 'error.sheetName.invalidChars';
    if (name.startsWith("'") || name.endsWith("'")) return 'error.sheetName.apostrophe';
    const lower = name.toLowerCase();
    if (this.sheets.some((ws, i) => i !== exceptIndex && ws.name.toLowerCase() === lower)) return 'error.sheetName.duplicate';
    return null;
  }

  /** Adds a sheet; without a name it is called <base><n> ("Sheet3", or "List3" in Bosnian). */
  addSheet(name, base = 'Sheet') {
    if (!name) {
      let i = this.sheets.length + 1;
      while (this.validateSheetName(base + i)) i++;
      name = base + i;
    }
    const err = this.validateSheetName(name);
    if (err) throw bookError(err);
    const ws = this.wb.addWorksheet(name);
    this.hf.addSheet(name);
    this.sheets.push(ws);
    this.dirty = true;
    return this.sheets.length - 1;
  }

  renameSheet(si, name) {
    name = String(name).trim();
    const ws = this._ws(si);
    if (ws.name === name) return;
    const err = this.validateSheetName(name, si);
    if (err) throw bookError(err);
    this.hf.renameSheet(this._hfId(ws), name);
    ws.name = name;
    this._syncFormulas();
    this.dirty = true;
  }

  deleteSheet(si) {
    if (this.sheets.length <= 1) throw bookError('error.lastSheet');
    const ws = this._ws(si);
    this.hf.removeSheet(this._hfId(ws));
    this.wb.removeWorksheet(ws.id);
    this.sheets.splice(si, 1);
    this._syncFormulas();
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = true;
  }

  // ------------------------------------------------------------ data: helpers

  _filled(ws, r, c) {
    const cell = findCell(ws, r, c);
    if (!cell) return false;
    if (cell.type === VT.Merge) return true;
    const v = cell.value;
    return v != null && v !== '';
  }

  /** Kind of a cell for sorting / header detection: {kind: n|t|b|e|blank, bold, fill}. */
  _cellInfo(ws, r, c) {
    const cell = findCell(ws, r, c);
    if (!cell || cell.type === VT.Merge) return { kind: 'blank' };
    const st = cell.style || {};
    const out = { kind: 'blank', bold: !!(st.font && st.font.bold), fill: !!(st.fill && st.fill.type === 'pattern' && st.fill.pattern && st.fill.pattern !== 'none') };
    const v = cell.value == null ? null : this._computed(ws, cell, r, c);
    if (v == null || v === '') return out;
    out.kind = typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : (typeof v === 'object' && v.error) ? 'e' : 't';
    return out;
  }

  /** The data block around (r, c) (Excel's current region), clamped to used cells. */
  currentRegion(si, r, c) {
    const ws = this._ws(si);
    return sorting.currentRegion((rr, cc) => this._filled(ws, rr, cc), r, c);
  }

  /** The used range of a sheet (cells with a value, a fill or a border; merged areas), or null when empty. */
  usedRange(si) {
    const ws = this._ws(si);
    let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
    const seen = new Map();
    const visible = st => {
      if (!st) return false;
      let v = seen.get(st);
      if (v === undefined) {
        const d = describeStyle(st);
        v = !!(d.bg || d.bt || d.bb || d.bl || d.br);
        seen.set(st, v);
      }
      return v;
    };
    ws._rows.forEach((row, r) => {
      if (!row) return;
      row._cells.forEach((cell, c) => {
        if (!cell) return;
        if ((cell.value != null && cell.value !== '' && cell.type !== VT.Merge) || visible(cell.style)) {
          if (r < r0) r0 = r; if (r > r1) r1 = r; if (c < c0) c0 = c; if (c > c1) c1 = c;
        }
      });
    });
    for (const m of Object.values(ws._merges || {})) {
      const d = m.model;
      r0 = Math.min(r0, d.top - 1); c0 = Math.min(c0, d.left - 1); r1 = Math.max(r1, d.bottom - 1); c1 = Math.max(c1, d.right - 1);
    }
    return r1 < 0 ? null : { r0, c0, r1, c1 };
  }

  // ------------------------------------------------------------ sort

  /**
   * What a sort of the selection would cover: the selection when it has more than one row, otherwise the data
   * block around the active cell (the filter range if the cell is inside one). Leading title rows made only of
   * merged cells and a trailing totals row (formulas over all the rows above) stay in place; the header row is
   * detected (or the filter's header). Returns {r0, c0, r1, c1, header, dataR0} or throws.
   */
  sortPlan(si, sel, act) {
    const ws = this._ws(si);
    const f = this._filterRange(ws);
    let reg, header;
    if (f && act.r >= f.r0 && act.r <= f.r1 && act.c >= f.c0 && act.c <= f.c1 && sel.r0 === sel.r1) {
      reg = { r0: f.r0, c0: f.c0, r1: f.r1, c1: f.c1 };
      header = true;
    } else {
      reg = sel.r1 > sel.r0 ? { r0: sel.r0, c0: sel.c0, r1: Math.min(sel.r1, ws._rows.length - 1), c1: sel.c1 } : this.currentRegion(si, act.r, act.c);
      if (sel.r1 > sel.r0 && sel.c1 - sel.c0 > 200) {
        // whole rows selected: only the used columns
        let maxC = 0;
        for (let r = reg.r0; r <= reg.r1; r++) { const row = ws._rows[r]; if (row) maxC = Math.max(maxC, row._cells.length - 1); }
        reg.c1 = Math.min(reg.c1, maxC);
      }
      // title rows above the list: rows whose filled cells are all merged across columns
      const titleRow = r => {
        let any = false;
        for (let c = reg.c0; c <= reg.c1; c++) {
          if (!this._filled(ws, r, c)) continue;
          any = true;
          const m = this._mergesIn(ws, r, c, r, c)[0];
          if (!m || m[3] === m[1]) return false;
        }
        return any;
      };
      while (reg.r0 < reg.r1 && titleRow(reg.r0)) reg.r0++;
      header = sorting.detectHeader((r, c) => this._cellInfo(ws, r, c), reg.r0, reg.c0, reg.r1, reg.c1);
    }
    let dataR0 = header ? reg.r0 + 1 : reg.r0;
    // a totals row at the bottom (a formula over every row above it) stays where it is
    if (reg.r1 > dataR0) {
      const last = reg.r1;
      for (let c = reg.c0; c <= reg.c1; c++) {
        const cell = findCell(ws, last, c);
        if (!cell || cell.type !== VT.Formula) continue;
        const total = formulaText.tokenize('=' + cell.value.formula).some(tk => tk.type === 'ref' && tk.r0 !== null &&
          (!tk.sheet || tk.sheet.toLowerCase() === ws.name.toLowerCase()) && Math.min(tk.r0, tk.r1) <= dataR0 && Math.max(tk.r0, tk.r1) === last - 1);
        if (total) { reg.r1 = last - 1; break; }
      }
    }
    if (reg.r1 < dataR0 || (reg.r0 === reg.r1 && reg.c0 === reg.c1 && !this._filled(ws, reg.r0, reg.c0))) throw bookError('error.sort.noData');
    return Object.assign(reg, { header, dataR0 });
  }

  /**
   * Sorts rows of a list by the active cell's column (dir 'asc' | 'desc'), see sortPlan. Whole rows of the list
   * move together with their formats; formulas that refer to their own row follow it (cut/paste semantics), other
   * references stay; a formula that refers to other rows of the list makes the sort refuse (error.sort.crossRow).
   * Merged cells inside the rows refuse too. One undo step. Returns {r0, c0, r1, c1, header, rows}.
   */
  sort(si, sel, act, dir = 'asc', { col = null } = {}) {
    const ws = this._ws(si);
    const plan = this.sortPlan(si, sel, act);
    const key = col != null ? col : act.c;
    const R0 = plan.dataR0, R1 = plan.r1, C0 = plan.c0, C1 = plan.c1;
    if (key < C0 || key > C1) throw bookError('error.sort.noData');
    if (this._mergesIn(ws, R0, C0, R1, C1).length) throw bookError('error.sort.merged');
    const n = R1 - R0 + 1;
    const keys = new Array(n);
    for (let i = 0; i < n; i++) {
      const cell = findCell(ws, R0 + i, key);
      keys[i] = sorting.sortKey(cell && cell.type !== VT.Merge && cell.value != null ? this._computed(ws, cell, R0 + i, key) : null);
    }
    const order = sorting.sortOrder(keys, dir === 'desc'); // order[k] = source index for destination k
    let moved = false;
    for (let k = 0; k < n; k++) if (order[k] !== k) { moved = true; break; }
    // formulas inside the sorted block: rewrite or refuse
    const before = new Map(), after = new Map();
    const dest = new Int32Array(n);
    for (let k = 0; k < n; k++) dest[order[k]] = k;
    for (let i = 0; i < n; i++) {
      const row = ws._rows[R0 + i];
      if (!row) continue;
      for (let c = C0; c <= Math.min(C1, row._cells.length - 1); c++) {
        const cell = row._cells[c];
        if (!cell || cell.type !== VT.Formula) continue;
        const v = cell.value;
        const nf = sorting.formulaMove(v.formula, R0 + i, dest[i] - i, { R0, R1, C0, C1, sheet: ws.name });
        if (nf === null) throw bookError('error.sort.crossRow', { cell: addr(R0 + i, c) });
        before.set((R0 + i) + ',' + c, v);
        after.set((R0 + dest[i]) + ',' + c, { formula: nf });
      }
    }
    const res = { r0: plan.r0, c0: C0, r1: R1, c1: C1, header: plan.header, rows: n };
    if (!moved) return res;
    const inverse = Array.from(dest);
    const apply = which => {
      const perm = which === 'after' ? order : inverse;
      this._permuteRows(ws, R0, C0, C1, perm, which === 'after' ? after : before);
      if (this._filterRange(ws)) {
        // rows hidden by a filter we cannot read travel with their content
        const legacy = this._legacyRows(ws);
        if (legacy.size) {
          const moved = new Set([...legacy].filter(r => r < R0 || r > R1));
          for (let k = 0; k < perm.length; k++) if (legacy.has(R0 + perm[k])) moved.add(R0 + k);
          this._filterLegacy.set(ws, moved);
        }
        this._refilter(ws);
      }
      return { r0: plan.r0, c0: C0, r1: R1, c1: C1 };
    };
    apply('after');
    this._pushUndo({ ws, cells: [], custom: apply, kind: 'sort' });
    return res;
  }

  /** Moves rows R0.. (columns C0..C1): destination row R0+k gets source row R0+order[k]. formulas: "r,c" -> value. */
  _permuteRows(ws, R0, C0, C1, order, formulas) {
    const n = order.length;
    const w = C1 - C0 + 1;
    const vals = new Array(n * w), sts = new Array(n * w), has = new Uint8Array(n * w);
    for (let i = 0; i < n; i++) {
      const row = ws._rows[R0 + i];
      if (!row) continue;
      for (let j = 0; j < w; j++) {
        const cell = row._cells[C0 + j];
        if (!cell) continue;
        has[i * w + j] = 1;
        vals[i * w + j] = cell.value;
        sts[i * w + j] = cell.style;
      }
    }
    // new HyperFormula contents per column; only runs that differ from what HF holds are sent (a column of
    // "=A5+C5"-style formulas that moved with their rows is unchanged for HF and costs nothing)
    const oldHF = new Array(n * w), newHF = new Array(n * w);
    for (let k = 0; k < n; k++) {
      const s = order[k];
      for (let j = 0; j < w; j++) {
        const idx = s * w + j;
        const r = R0 + k, c = C0 + j;
        oldHF[k * w + j] = has[k * w + j] ? toHF(vals[k * w + j]) : null;
        if (!has[idx]) {
          const cell = findCell(ws, r, c);
          if (cell) { cell.value = null; cell.style = {}; }
          newHF[k * w + j] = null;
          continue;
        }
        const cell = ws.getCell(r + 1, c + 1);
        let v = vals[idx];
        const f = formulas.get(r + ',' + c);
        if (f) v = Object.assign({}, f);
        else if (isFormulaValue(v)) v = { formula: v.formula, result: v.result };
        cell.value = v;
        cell.style = sts[idx]; // moved, never mutated (style objects can be shared)
        newHF[k * w + j] = toHF(v);
      }
    }
    const sheet = this._hfId(ws);
    this.hf.batch(() => {
      for (let j = 0; j < w; j++) {
        let k = 0;
        while (k < n) {
          if (oldHF[k * w + j] === newHF[k * w + j]) { k++; continue; }
          const start = k;
          const run = [];
          while (k < n && oldHF[k * w + j] !== newHF[k * w + j]) { run.push([newHF[k * w + j]]); k++; }
          this.hf.setCellContents({ sheet, row: R0 + start, col: C0 + j }, run);
        }
      }
    });
  }

  // ------------------------------------------------------------ filter (worksheet autoFilter + hidden rows)

  _filterRange(ws) {
    let af = ws.autoFilter;
    if (!af) return null;
    let ref = af;
    if (typeof af === 'object') {
      const a = typeof af.from === 'string' ? af.from : af.from && addr(af.from.row - 1, af.from.column - 1);
      const b = typeof af.to === 'string' ? af.to : af.to && addr(af.to.row - 1, af.to.column - 1);
      ref = a && b ? a + ':' + b : null;
    }
    if (typeof ref !== 'string') return null;
    const [a, b] = ref.split(':');
    const p = parseAddress(a), q = parseAddress(b || a);
    if (!p || !q) return null;
    return { r0: Math.min(p.r, q.r), c0: Math.min(p.c, q.c), r1: Math.max(p.r, q.r), c1: Math.max(p.c, q.c) };
  }

  _setFilterRange(ws, f) {
    ws.autoFilter = f ? addr(f.r0, f.c0) + ':' + addr(f.r1, f.c1) : null;
  }

  /** Snapshot of a sheet's filter state for undo: range, criteria and the hidden rows of the range. */
  _filterState(ws) {
    const f = this._filterRange(ws);
    if (f) this._legacyRows(ws);
    const crit = this._filterCriteria.get(ws);
    const hidden = [];
    if (f) for (let r = f.r0; r <= f.r1; r++) { const row = ws._rows[r]; if (row && row.hidden) hidden.push(r); }
    const legacy = this._filterLegacy.get(ws);
    return { f, crit: crit ? new Map([...crit].map(([k, v]) => [k, new Set(v)])) : null, hidden, legacy: legacy ? new Set(legacy) : null };
  }

  /** Rows hidden by a filter we cannot read (file opened filtered): they stay hidden until shown explicitly. */
  _legacyRows(ws) {
    let set = this._filterLegacy.get(ws);
    if (!set) {
      set = new Set();
      const f = this._filterRange(ws);
      if (f && !this._filterCriteria.get(ws)) for (let r = f.r0 + 1; r <= f.r1; r++) { const row = ws._rows[r]; if (row && row.hidden) set.add(r); }
      this._filterLegacy.set(ws, set);
    }
    return set;
  }

  _restoreFilterState(ws, st, span) {
    const cur = this._filterRange(ws);
    const lo = Math.min(span.r0, cur ? cur.r0 : Infinity, st.f ? st.f.r0 : Infinity);
    const hi = Math.max(span.r1, cur ? cur.r1 : -1, st.f ? st.f.r1 : -1);
    const hid = new Set(st.hidden);
    for (let r = lo; r <= hi; r++) {
      const row = ws._rows[r];
      const want = hid.has(r);
      if (want) ws.getRow(r + 1).hidden = true;
      else if (row && row.hidden) row.hidden = false;
    }
    this._setFilterRange(ws, st.f);
    if (st.crit && st.crit.size) this._filterCriteria.set(ws, new Map([...st.crit].map(([k, v]) => [k, new Set(v)])));
    else this._filterCriteria.delete(ws);
    this._filterLegacy.set(ws, new Set(st.legacy || []));
  }

  /** Records a filter change as one undo step (fn mutates). Returns fn's result. */
  _filterStep(ws, fn) {
    const before = this._filterState(ws);
    const out = fn();
    const after = this._filterState(ws);
    const span = { r0: Math.min(before.f ? before.f.r0 : Infinity, after.f ? after.f.r0 : Infinity), r1: Math.max(before.f ? before.f.r1 : -1, after.f ? after.f.r1 : -1) };
    const sel = (after.f || before.f) || { r0: 0, c0: 0, r1: -1, c1: -1 };
    this._pushUndo({ ws, cells: [], kind: 'filter', custom: which => {
      this._restoreFilterState(ws, which === 'after' ? after : before, span);
      return { r0: sel.r0, c0: sel.c0, r1: sel.r0, c1: sel.c0 };
    } });
    this.dirty = true;
    return out;
  }

  /** Recomputes which data rows of the filter range are hidden from the criteria. */
  _refilter(ws) {
    const f = this._filterRange(ws);
    if (!f) return 0;
    // the list may have grown below the range: take rows that continue it
    let r1 = f.r1;
    const rowFilled = r => { for (let c = f.c0; c <= f.c1; c++) if (this._filled(ws, r, c)) return true; return false; };
    while (r1 < 1048575 && rowFilled(r1 + 1)) r1++;
    if (r1 !== f.r1) { f.r1 = r1; this._setFilterRange(ws, f); }
    const legacy = this._legacyRows(ws);
    const crit = this._filterCriteria.get(ws);
    const cols = crit ? [...crit.entries()].filter(([c]) => c >= f.c0 && c <= f.c1) : [];
    let hidden = 0;
    for (let r = f.r0 + 1; r <= f.r1; r++) {
      let show = !legacy.has(r);
      if (show) for (const [c, allowed] of cols) {
        const cell = findCell(ws, r, c);
        const text = cell && cell.type !== VT.Merge ? this._display(ws, cell, r, c)[0] : '';
        if (!allowed.has(text)) { show = false; break; }
      }
      const row = ws._rows[r];
      if (!show) { ws.getRow(r + 1).hidden = true; hidden++; } else if (row && row.hidden) row.hidden = false;
    }
    return hidden;
  }

  /**
   * Filter on/off. On: dropdowns on the header row of the selection (more than one row selected) or of the data
   * block around the active cell. Off: every row of the range is shown again and the autoFilter removed.
   * One undo step. Returns the filter range or null.
   */
  toggleFilter(si, sel, act) {
    const ws = this._ws(si);
    if (this._filterRange(ws)) { this.removeFilter(si); return null; }
    let reg = sel.r1 > sel.r0 ? { r0: sel.r0, c0: sel.c0, r1: Math.min(sel.r1, Math.max(sel.r0, ws._rows.length - 1)), c1: sel.c1 } : this.currentRegion(si, act.r, act.c);
    if (sel.r1 > sel.r0 && sel.c1 - sel.c0 > 200) {
      let maxC = sel.c0;
      for (let r = reg.r0; r <= reg.r1; r++) { const row = ws._rows[r]; if (row) maxC = Math.max(maxC, row._cells.length - 1); }
      reg.c1 = Math.min(reg.c1, maxC);
    }
    if (reg.r0 === reg.r1 && reg.c0 === reg.c1 && !this._filled(ws, reg.r0, reg.c0)) throw bookError('error.filter.noData');
    // a title row of merged cells above the list is not the header
    while (reg.r0 < reg.r1 && this._mergesIn(ws, reg.r0, reg.c0, reg.r0, reg.c1).some(m => m[3] > m[1])) reg.r0++;
    return this._filterStep(ws, () => {
      this._filterCriteria.delete(ws);
      this._filterLegacy.set(ws, new Set());
      this._setFilterRange(ws, reg);
      return reg;
    });
  }

  /** Clears every criterion (all rows shown), keeping the dropdowns. One undo step. */
  clearFilter(si) {
    const ws = this._ws(si);
    if (!this._filterRange(ws)) return 0;
    return this._filterStep(ws, () => { this._filterCriteria.delete(ws); this._filterLegacy.set(ws, new Set()); return this._unhideFilterRows(ws); });
  }

  /** Removes the filter: all rows shown, no autoFilter. One undo step. */
  removeFilter(si) {
    const ws = this._ws(si);
    if (!this._filterRange(ws)) return 0;
    return this._filterStep(ws, () => {
      this._filterCriteria.delete(ws);
      this._filterLegacy.set(ws, new Set());
      const n = this._unhideFilterRows(ws);
      this._setFilterRange(ws, null);
      return n;
    });
  }

  _unhideFilterRows(ws) {
    const f = this._filterRange(ws);
    let n = 0;
    for (let r = f.r0 + 1; r <= f.r1; r++) { const row = ws._rows[r]; if (row && row.hidden) { row.hidden = false; n++; } }
    return n;
  }

  /**
   * Distinct display texts of a filter column (blanks as ''), ordered like an ascending sort, with whether each is
   * currently shown. Values of hidden rows only (when the file came filtered without criteria we can read) count
   * as unticked. Returns {values: [{text, checked}], active, truncated}.
   */
  filterValues(si, c, limit = 10000) {
    const ws = this._ws(si);
    const f = this._filterRange(ws);
    if (!f || c < f.c0 || c > f.c1) return { values: [], active: false, truncated: false };
    this._legacyRows(ws);
    const crit = this._filterCriteria.get(ws);
    const allowed = crit && crit.get(c);
    const seen = new Map(); // text -> {key, visible}
    for (let r = f.r0 + 1; r <= f.r1; r++) {
      const cell = findCell(ws, r, c);
      let text = '', key = sorting.sortKey(null);
      if (cell && cell.type !== VT.Merge && cell.value != null) {
        text = this._display(ws, cell, r, c)[0];
        if (text !== '') key = sorting.sortKey(this._computed(ws, cell, r, c));
      }
      const row = ws._rows[r];
      const vis = !(row && row.hidden);
      const e = seen.get(text);
      if (e) e.visible = e.visible || vis;
      else seen.set(text, { key, visible: vis });
    }
    const list = [...seen.entries()].sort((a, b) => sorting.compareKeys(a[1].key, b[1].key) || (a[0] < b[0] ? -1 : 1));
    const values = list.slice(0, limit).map(([text, e]) => ({ text, checked: allowed ? allowed.has(text) : e.visible }));
    return { values, active: !!allowed, truncated: list.length > limit };
  }

  /**
   * Sets which display texts of column c are shown (null = all). Rows failing any column's criterion are hidden.
   * One undo step. Returns the number of hidden rows.
   */
  setFilterValues(si, c, texts) {
    const ws = this._ws(si);
    const f = this._filterRange(ws);
    if (!f) throw bookError('error.filter.none');
    return this._filterStep(ws, () => {
      // a file opened filtered (hidden rows, criteria we cannot read): those rows stay hidden, except the ones
      // holding a value that is ticked now but was not before
      const legacy = this._legacyRows(ws);
      if (legacy.size) {
        const was = new Map(this.filterValues(si, c).values.map(v => [v.text, v.checked]));
        const now = texts == null ? null : new Set(texts.map(String));
        for (const r of [...legacy]) {
          const cell = findCell(ws, r, c);
          const text = cell && cell.type !== VT.Merge && cell.value != null ? this._display(ws, cell, r, c)[0] : '';
          if (was.get(text) === false && (!now || now.has(text))) legacy.delete(r);
        }
      }
      const crit = this._filterCriteria.get(ws) || new Map();
      if (texts == null) crit.delete(c); else crit.set(c, new Set(texts.map(String)));
      if (crit.size) this._filterCriteria.set(ws, crit); else this._filterCriteria.delete(ws);
      return this._refilter(ws);
    });
  }

  /** Sort from a filter dropdown: the filter's rows by column c. */
  sortFilter(si, c, dir) {
    const ws = this._ws(si);
    const f = this._filterRange(ws);
    if (!f) throw bookError('error.filter.none');
    return this.sort(si, { r0: f.r0, c0: c, r1: f.r0, c1: c }, { r: f.r0, c }, dir, { col: c });
  }

  // ------------------------------------------------------------ find and replace

  _matcher(query, { matchCase = false, wholeCell = false } = {}) {
    const q = String(query);
    if (!q) return null;
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = matchCase ? 'g' : 'gi';
    return { test: new RegExp(wholeCell ? '^' + esc + '$' : esc, matchCase ? '' : 'i'), all: new RegExp(wholeCell ? '^' + esc + '$' : esc, flags) };
  }

  /**
   * Finds cells whose text contains `query`. opts: {matchCase, wholeCell, lookIn: 'values' (displayed text) |
   * 'formulas' (what the formula bar shows), scope: 'sheet' | 'workbook'}. Hidden rows/columns count too.
   * Returns [[si, r, c], …] in sheet, row, column order (at most `limit`).
   */
  find(si, query, opts = {}, limit = 100000) {
    const m = this._matcher(query, opts);
    if (!m) return [];
    const out = [];
    const sheets = opts.scope === 'workbook' ? this.sheets.map((_, i) => i) : [si];
    for (const s of sheets) {
      const ws = this._ws(s);
      ws._rows.forEach((row, r) => {
        if (!row || out.length >= limit) return;
        row._cells.forEach((cell, c) => {
          if (!cell || cell.type === VT.Merge || cell.value == null || out.length >= limit) return;
          const text = opts.lookIn === 'formulas' ? this.getInput(s, r, c) : this._display(ws, cell, r, c)[0];
          if (text !== '' && m.test.test(text)) out.push([s, r, c]);
        });
      });
    }
    return out;
  }

  /**
   * Replaces `query` with `replacement` in the cells' contents (what the formula bar shows; with lookIn 'values'
   * formula cells are left alone). `only`: [[si, r, c]] limits it to those cells (Replace); otherwise every match
   * (Replace all). One undo step across sheets. Returns the number of cells changed.
   */
  replace(si, query, replacement, opts = {}, only = null) {
    const m = this._matcher(query, opts);
    if (!m) return 0;
    const targets = only || this.find(si, query, Object.assign({}, opts, { lookIn: 'formulas' }));
    const bySheet = new Map();
    for (const [s, r, c] of targets) {
      const ws = this._ws(s);
      const cell = findCell(ws, r, c);
      if (!cell || cell.type === VT.Merge) continue;
      if (opts.lookIn !== 'formulas' && isFormulaValue(cell.value)) continue;
      const input = this.getInput(s, r, c);
      if (!m.test.test(input)) continue;
      const rep = String(replacement == null ? '' : replacement).replace(/\$/g, '$$$$');
      const next = opts.wholeCell ? String(replacement == null ? '' : replacement) : input.replace(m.all, rep);
      if (next === input) continue;
      if (!bySheet.has(ws)) bySheet.set(ws, []);
      bySheet.get(ws).push(Object.assign(this._inputChange(ws, r, c, next), {}));
    }
    if (!bySheet.size) return 0;
    const parts = [];
    this.hf.batch(() => {
      for (const [ws, changes] of bySheet) {
        const cells = [];
        for (const ch of changes) {
          const before = this._snap(ws, ch.r, ch.c);
          const after = { v: ch.v !== undefined ? ch.v : before.v, s: ch.s !== undefined ? ch.s : before.s };
          this._write(ws, ch.r, ch.c, after, ch.s !== undefined);
          cells.push({ r: ch.r, c: ch.c, before, after: { v: cloneJSON(after.v), s: cloneJSON(after.s) } });
        }
        parts.push({ ws, cells });
      }
    });
    const first = parts.find(p => p.ws === this.sheets[si]) || parts[0];
    this._pushUndo({ ws: first.ws, cells: first.cells, extra: parts.filter(p => p !== first) });
    return parts.reduce((a, p) => a + p.cells.length, 0);
  }

  // ------------------------------------------------------------ hide / unhide, row heights

  _stateStep(ws, kind, snapshot, restore, fn, sel) {
    const before = snapshot();
    const out = fn();
    const after = snapshot();
    this._pushUndo({ ws, cells: [], kind, custom: which => { restore(which === 'after' ? after : before); return sel; } });
    this.dirty = true;
    return out;
  }

  /** Hides (or shows) rows r0..r1. Unhide shows every hidden row in the range. One undo step. */
  setRowsHidden(si, r0, r1, hidden) {
    const ws = this._ws(si);
    r1 = Math.min(r1, hidden ? 1048575 : Math.max(r0, ws._rows.length - 1));
    if (hidden && r1 - r0 > MAX_STYLE_CELLS) throw bookError('error.selectionTooLarge');
    const snap = () => { const s = []; for (let r = r0; r <= r1; r++) { const row = ws._rows[r]; s.push(!!(row && row.hidden)); } return s; };
    const restore = s => s.forEach((h, i) => { const row = ws._rows[r0 + i]; if (h) ws.getRow(r0 + i + 1).hidden = true; else if (row && row.hidden) row.hidden = false; });
    return this._stateStep(ws, 'rows', snap, restore, () => {
      let n = 0;
      for (let r = r0; r <= r1; r++) {
        const row = ws._rows[r];
        if (hidden) { if (!(row && row.hidden)) { ws.getRow(r + 1).hidden = true; n++; } } else if (row && row.hidden) { row.hidden = false; n++; }
      }
      return n;
    }, { r0, c0: 0, r1, c1: 0 });
  }

  /** Hides (or shows) columns c0..c1. One undo step. */
  setColsHidden(si, c0, c1, hidden) {
    const ws = this._ws(si);
    c1 = Math.min(c1, 16383);
    if (!hidden) c1 = Math.min(c1, Math.max(c0, (ws._columns || []).length - 1));
    const snap = () => { const s = []; for (let c = c0; c <= c1; c++) { const col = ws._columns && ws._columns[c]; s.push(!!(col && col.hidden)); } return s; };
    const restore = s => s.forEach((h, i) => { const col = ws._columns && ws._columns[c0 + i]; if (h) ws.getColumn(c0 + i + 1).hidden = true; else if (col && col.hidden) col.hidden = false; });
    return this._stateStep(ws, 'cols', snap, restore, () => {
      let n = 0;
      for (let c = c0; c <= c1; c++) {
        const col = ws._columns && ws._columns[c];
        if (hidden) { if (!(col && col.hidden)) { ws.getColumn(c + 1).hidden = true; n++; } } else if (col && col.hidden) { col.hidden = false; n++; }
      }
      return n;
    }, { r0: 0, c0, r1: 0, c1 });
  }

  /** Is the height of row r one Tabele may fit to its content (not set by hand)? */
  rowHeightIsAuto(si, r) {
    const ws = this._ws(si);
    const row = ws._rows[r];
    if (!row || row.height == null) return true;
    const auto = this._autoRows.get(ws);
    return !!(auto && auto.has(r));
  }

  /**
   * Row heights: entries [[r, px | null]] (null = default height). `auto`: fitted by Tabele (wrap text, AutoFit),
   * so they keep following their content; otherwise set by hand (row height dialog). `undo`: one undo step.
   */
  setRowHeights(si, entries, { auto = false, undo = true } = {}) {
    const ws = this._ws(si);
    if (!entries.length) return 0;
    let set = this._autoRows.get(ws);
    if (!set) { set = new Set(); this._autoRows.set(ws, set); }
    const snap = () => entries.map(([r]) => { const row = ws._rows[r]; return [r, row ? row.height : undefined, set.has(r)]; });
    const restore = s => { for (const [r, h, a] of s) { const row = ws.getRow(r + 1); row.height = h == null ? undefined : h; if (a) set.add(r); else set.delete(r); } };
    const doIt = () => {
      for (const [r, px] of entries) {
        const row = ws.getRow(r + 1);
        row.height = px == null ? undefined : Math.round(px * 0.75 * 4) / 4;
        if (auto) set.add(r); else set.delete(r);
      }
      return entries.length;
    };
    const rs = entries.map(e => e[0]);
    if (!undo) { const n = doIt(); this.dirty = true; return n; }
    return this._stateStep(ws, 'heights', snap, restore, doIt, { r0: Math.min(...rs), c0: 0, r1: Math.max(...rs), c1: 0 });
  }

  /**
   * What fitting rows r0..r1 needs (measured by the renderer): {rows: {r: [[text, styleId, widthPx, wrap, sizePt]]},
   * styles}. onlyAuto: skip rows whose height was set by hand. Hidden rows and cells merged over several rows
   * are skipped; at most `max` rows.
   */
  getRowFitData(si, r0, r1, { onlyAuto = false, max = 5000 } = {}) {
    const ws = this._ws(si);
    const info = this.getSheetInfo(si);
    const colPx = c => (info.colWidths[c] !== undefined ? info.colWidths[c] : info.defaultColWidth);
    const rows = {};
    const styles = {};
    const fitted = []; // rows whose current height Tabele fitted (they shrink back when the content no longer needs it)
    const auto = this._autoRows.get(ws);
    const end = Math.min(r1, ws._rows.length - 1, r0 + max - 1);
    for (let r = r0; r <= end; r++) {
      const row = ws._rows[r];
      if (!row || row.hidden) continue;
      if (onlyAuto && !this.rowHeightIsAuto(si, r)) continue;
      if (auto && auto.has(r) && row.height != null) fitted.push(r);
      const list = [];
      row._cells.forEach((cell, c) => {
        if (!cell || cell.type === VT.Merge) return;
        const merge = ws._merges && ws._merges[cell.address];
        let width = colPx(c);
        if (merge) {
          const d = merge.model;
          if (d.bottom > d.top) return;
          width = 0;
          for (let k = d.left - 1; k <= d.right - 1; k++) width += colPx(k);
        }
        const st = cell.style || {};
        const wrap = !!(st.alignment && st.alignment.wrapText);
        const size = (st.font && st.font.size) || 11;
        const text = cell.value == null ? '' : this._display(ws, cell, r, c)[0];
        if (text === '' && size <= 11) return;
        const sid = this._styleId(cell.style);
        if (sid) styles[sid] = this._styleList[sid];
        list.push([text, sid, width, wrap, size]);
      });
      rows[r] = list;
    }
    return { rows, styles, fitted };
  }

  // ------------------------------------------------------------ CSV

  /** CSV text (UTF-8 BOM, CRLF) of one sheet's used cells, as displayed. sep ',' or ';'. */
  toCSV(si, sep = ',') {
    const ws = this._ws(si);
    const lines = [];
    let maxC = -1;
    ws._rows.forEach((row, r) => {
      if (!row) return;
      row._cells.forEach((cell, c) => { if (cell && cell.type !== VT.Merge && cell.value != null && cell.value !== '') maxC = Math.max(maxC, c); });
    });
    let last = -1;
    ws._rows.forEach((row, r) => {
      if (!row) return;
      if (row._cells.some(cell => cell && cell.type !== VT.Merge && cell.value != null && cell.value !== '')) last = r;
    });
    for (let r = 0; r <= last; r++) {
      const line = [];
      for (let c = 0; c <= maxC; c++) {
        const cell = findCell(ws, r, c);
        line.push(!cell || cell.type === VT.Merge ? '' : this._display(ws, cell, r, c)[0]);
      }
      lines.push(line);
    }
    return csv.toCSV(lines, sep);
  }

  /** Saves sheet si as CSV; the document stays associated with the CSV (Save writes it again). */
  async saveCSV(file, si, sep, opts = {}) {
    this.csvExport = { si, sep };
    return this.save(file, opts);
  }

  // ------------------------------------------------------------ saving

  _updateCachedResults() {
    for (const ws of this.sheets) {
      ws.eachRow({ includeEmpty: false }, (row, rn) => {
        row.eachCell({ includeEmpty: false }, (cell, cn) => {
          if (cell.type !== VT.Formula) return;
          const v = cell.value;
          const res = this._computed(ws, cell, rn - 1, cn - 1);
          const next = Object.assign({}, v);
          if (res == null) delete next.result;
          else next.result = res;
          cell.value = next;
        });
      });
    }
  }

  /**
   * Writes the workbook (or, after Save As CSV, the CSV) to `file`. Normally through a hidden temporary file next to it
   * (`.name.tabele-tmp`), renamed over the target, so a failed write never leaves a half-written file.
   * inPlace (a Mac App Store copy): the App Sandbox grants the picked or opened file only, not its folder, so a file
   * next to it cannot be created. The whole file is built in memory first (an error there leaves the target
   * untouched), then written over the target in one call (same file: its bookmark, Finder tags and permissions stay).
   * Only a failure during that last write (disk full, the volume gone) can leave the target incomplete; the document
   * stays unsaved in the window then, so it can be saved again or elsewhere.
   */
  async save(file, { inPlace = false } = {}) {
    file = file || this.filePath;
    if (!file) throw new Error('No file path given');
    if (/\.csv$/i.test(file) && this.csvExport) {
      const si = Math.min(this.csvExport.si, this.sheets.length - 1);
      if (inPlace) {
        fs.writeFileSync(file, this.toCSV(si, this.csvExport.sep || ','), 'utf8');
        this.filePath = file;
        this.sourceFormat = 'csv';
        this.dirty = false;
        return file;
      }
      const tmpCsv = path.join(path.dirname(file), `.${path.basename(file)}.tabele-tmp`);
      try {
        fs.writeFileSync(tmpCsv, this.toCSV(si, this.csvExport.sep || ','), 'utf8');
        fs.renameSync(tmpCsv, file);
      } catch (e) {
        try { fs.unlinkSync(tmpCsv); } catch (e2) { /* ignore */ }
        throw e;
      }
      this.filePath = file;
      this.sourceFormat = 'csv';
      this.dirty = false;
      return file;
    }
    this.csvExport = null;
    this._updateCachedResults();
    this.wb.calcProperties = Object.assign({}, this.wb.calcProperties || {}, { fullCalcOnLoad: true });
    if (inPlace) {
      const bytes = Buffer.from(await this.wb.xlsx.writeBuffer());
      fs.writeFileSync(file, bytes);
      this.filePath = file;
      this.sourceFormat = 'xlsx';
      this.dirty = false;
      return file;
    }
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tabele-tmp`);
    try {
      await this.wb.xlsx.writeFile(tmp);
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
      throw e;
    }
    this.filePath = file;
    this.sourceFormat = 'xlsx';
    this.dirty = false;
    return file;
  }
}

module.exports = { Book, colName, parseAddress, addr, parseInput };
