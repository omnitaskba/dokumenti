'use strict';
// Imports legacy .xls and .csv/.tsv via SheetJS into an ExcelJS workbook.
const fs = require('fs');
const ExcelJS = require('exceljs');
const XLSX = require('xlsx');

/** sheetBase: the localised default sheet name stem; a CSV/TSV's one sheet becomes sheetBase + "1" (SheetJS says "Sheet1"). */
function importWithSheetJS(file, ext, { sheetBase = 'Sheet' } = {}) {
  let src;
  const delimited = ext === 'csv' || ext === 'tsv';
  if (delimited) {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    src = XLSX.read(text, { type: 'string', FS: ext === 'tsv' ? '\t' : undefined, cellNF: true });
  } else {
    src = XLSX.read(fs.readFileSync(file), { type: 'buffer', cellFormula: true, cellStyles: true, cellNF: true });
  }
  const wb = new ExcelJS.Workbook();
  for (const name of src.SheetNames) {
    const sh = src.Sheets[name];
    const ws = wb.addWorksheet(delimited && src.SheetNames.length === 1 ? sheetBase + '1' : name.slice(0, 31));
    for (const key of Object.keys(sh)) {
      if (key[0] === '!') continue;
      const c = sh[key];
      const cell = ws.getCell(key);
      let result;
      switch (c.t) {
        case 'n': result = c.v; break;
        case 'b': result = !!c.v; break;
        case 'd': result = c.v instanceof Date ? c.v : new Date(c.v); break;
        case 'e': result = { error: c.w || '#N/A' }; break;
        case 's': result = c.v; break;
        default: result = null;
      }
      if (c.f) cell.value = { formula: c.f, result: result && result.error ? result : result };
      else if (result !== null && result !== undefined) cell.value = result;
      if (c.z && c.z !== 'General' && typeof c.z === 'string') cell.numFmt = c.z;
    }
    for (const m of sh['!merges'] || []) {
      try { ws.mergeCells(m.s.r + 1, m.s.c + 1, m.e.r + 1, m.e.c + 1); } catch (e) { /* overlapping */ }
    }
    (sh['!cols'] || []).forEach((col, i) => {
      if (!col) return;
      const w = col.wch != null ? col.wch : col.wpx != null ? (col.wpx - 5) / 7 : col.width;
      if (w != null) ws.getColumn(i + 1).width = w;
      if (col.hidden) ws.getColumn(i + 1).hidden = true;
    });
    (sh['!rows'] || []).forEach((row, i) => {
      if (!row) return;
      if (row.hpt != null) ws.getRow(i + 1).height = row.hpt;
      else if (row.hpx != null) ws.getRow(i + 1).height = row.hpx * 0.75;
      if (row.hidden) ws.getRow(i + 1).hidden = true;
    });
  }
  if (wb.worksheets.length === 0) wb.addWorksheet(sheetBase + '1');
  return wb;
}

module.exports = { importWithSheetJS };
