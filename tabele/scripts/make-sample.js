'use strict';
// Builds a sample workbook with styles, merges, widths, number formats, formulas and two sheets.
// `node scripts/make-sample.js [out.xlsx] [--big N]` writes it to disk (default: sample.xlsx).
const path = require('path');
const ExcelJS = require('exceljs');

function buildSampleWorkbook({ bigRows = 0 } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tabele sample';
  const ws = wb.addWorksheet('Budget');
  ws.getColumn(1).width = 24;
  ws.getColumn(2).width = 14;
  ws.getColumn(3).width = 14;
  ws.getColumn(4).width = 16;

  ws.mergeCells('A1:D1');
  const title = ws.getCell('A1');
  title.value = 'Household budget';
  title.style = {
    font: { bold: true, size: 16, color: { argb: 'FF1F5F3F' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEFE3' } },
  };
  ws.getRow(1).height = 28;

  const header = ['Item', 'Amount', 'Share', 'Date'];
  header.forEach((h, i) => {
    const c = ws.getCell(2, i + 1);
    c.value = h;
    c.style = {
      font: { bold: true, color: { argb: 'FFFFFFFF' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E7D4F' } },
      border: { bottom: { style: 'medium', color: { argb: 'FF1F5F3F' } } },
      alignment: { horizontal: i === 0 ? 'left' : 'right' },
    };
  });
  const items = [['Rent', 1200, '2026-01-01'], ['Groceries', 450.5, '2026-01-03'], ['Transport', 89.99, '2026-01-07']];
  items.forEach(([name, amount, date], i) => {
    const r = 3 + i;
    ws.getCell(r, 1).value = name;
    ws.getCell(r, 2).value = amount;
    ws.getCell(r, 2).numFmt = '#,##0.00';
    ws.getCell(r, 3).value = { formula: `B${r}/$B$6`, result: 0 };
    ws.getCell(r, 3).numFmt = '0.0%';
    ws.getCell(r, 4).value = new Date(date + 'T00:00:00Z');
    ws.getCell(r, 4).numFmt = 'yyyy-mm-dd';
  });
  ws.getCell('A6').value = 'Total';
  ws.getCell('A6').font = { bold: true, italic: true };
  ws.getCell('B6').value = { formula: 'SUM(B3:B5)', result: 1740.49 };
  ws.getCell('B6').numFmt = '#,##0.00';
  ws.getCell('B6').style = Object.assign({}, ws.getCell('B6').style, {
    font: { bold: true },
    border: { top: { style: 'thin' }, bottom: { style: 'double' } },
  });
  ws.getCell('A8').value = 'Note: this cell wraps its text onto several lines because wrap text is enabled.';
  ws.getCell('A8').alignment = { wrapText: true, vertical: 'top' };
  ws.getRow(8).height = 45;
  ws.getCell('A9').value = 'Unsupported fn (cached)';
  ws.getCell('B9').value = { formula: '_xlfn.NOSUCHFUNCTION(B6)', result: 42 };

  const ws2 = wb.addWorksheet('Data');
  ws2.getCell('A1').value = 'Value';
  ws2.getCell('B1').value = 'Double';
  ws2.getCell('C1').value = 'From Budget';
  for (let i = 0; i < 10; i++) {
    ws2.getCell(i + 2, 1).value = i + 1;
    ws2.getCell(i + 2, 2).value = { formula: `A${i + 2}*2` };
  }
  ws2.getCell('C2').value = { formula: 'Budget!B6*2' };
  ws2.getColumn(3).width = 18;

  if (bigRows > 0) {
    const ws3 = wb.addWorksheet('Big');
    for (let r = 1; r <= bigRows; r++) {
      ws3.getRow(r).values = [r, `Row ${r}`, r * 1.5, { formula: `A${r}+C${r}` }];
    }
  }
  wb.definedNames.add('Budget!$B$6', 'GrandTotal');
  return wb;
}

module.exports = { buildSampleWorkbook };

if (require.main === module) {
  const args = process.argv.slice(2);
  const bigIdx = args.indexOf('--big');
  const bigRows = bigIdx >= 0 ? parseInt(args[bigIdx + 1], 10) : 0;
  if (bigIdx >= 0) args.splice(bigIdx, 2);
  const out = path.resolve(args[0] || path.join(__dirname, '..', 'sample.xlsx'));
  buildSampleWorkbook({ bigRows }).xlsx.writeFile(out).then(() => console.log('wrote', out));
}
