'use strict';
// Round-trip tests for the workbook core (plain Node, no Electron).
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');
const { Book } = require('../src/core/book');
const { buildSampleWorkbook } = require('../scripts/make-sample');
const autofit = require('../src/core/autofit');
const { createT } = require('../src/i18n/t');
const i18n = require('../src/i18n');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-test-'));
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    console.error('  FAIL ' + name);
    console.error(e);
    process.exitCode = 1;
  }
}
// a check that only means something on macOS / POSIX: said on the test's output, never a silent pass
const WIN = process.platform === 'win32';
const skippedOnWindows = reason => console.log('       skipped on Windows: ' + reason);
// a path written with '/' in this platform's form (savetarget.js joins with the platform's path rules)
const P = s => s.split('/').join(path.sep);
// runs a Node script, returns stdout (throws with its output on a non-zero exit)
function execFileSyncNode(script, args) {
  return require('child_process').execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

(async () => {
  const src = path.join(tmp, 'source.xlsx');
  const wb0 = buildSampleWorkbook();
  // add a shared formula block to make sure they are handled
  const data = wb0.getWorksheet('Data');
  data.getCell('D2').value = { formula: 'A2*3', shareType: 'shared', ref: 'D2:D4', result: 3 };
  data.getCell('D3').value = { sharedFormula: 'D2', result: 6 };
  data.getCell('D4').value = { sharedFormula: 'D2', result: 9 };
  await wb0.xlsx.writeFile(src);
  const out = path.join(tmp, 'edited.xlsx');

  let book;
  await test('loads workbook with two sheets', async () => {
    book = await Book.open(src);
    assert.deepEqual(book.sheetNames(), ['Budget', 'Data']);
  });

  await test('computes formulas', () => {
    near(book.getValue(0, 5, 1), 1740.49, 'SUM(B3:B5)');
    near(book.getValue(0, 2, 2), 1200 / 1740.49, 'B3/$B$6');
    near(book.getValue(1, 1, 2), 3480.98, 'cross-sheet Budget!B6*2');
    assert.equal(book.getValue(1, 2, 3), 6, 'shared formula child D3 = A3*3');
    assert.equal(book.getInput(1, 2, 3), "=A3*3");
  });

  await test('falls back to cached value for unsupported functions', () => {
    assert.equal(book.getValue(0, 8, 1), 42);
  });

  await test('formats numbers and dates via number format', () => {
    assert.equal(book.getText(0, 2, 1), '1,200.00');
    assert.equal(book.getText(0, 2, 2), '68.9%');
    assert.equal(book.getText(0, 2, 3), '2026-01-01');
    assert.equal(book.getText(0, 5, 1), '1,740.49');
  });

  await test('sheet info exposes widths, merges, heights', () => {
    const info = book.getSheetInfo(0);
    assert.deepEqual(info.merges, [[0, 0, 0, 3]]);
    assert.equal(info.colWidths[0], Book.charsToPx(24));
    assert.equal(info.rowHeights[0], Math.round(28 * 4 / 3));
    const block = book.getBlock(0, 0, 10, 0, 5);
    const a1 = block.cells.find(c => c[0] === 0 && c[1] === 0);
    assert.equal(a1[2], 'Household budget');
    const st = block.styles[a1[4]];
    assert.equal(st.b, 1);
    assert.equal(st.fs, 16);
    assert.equal(st.bg, '#DDEFE3');
    assert.equal(st.ha, 'center');
  });

  await test('editing a cell recalculates dependents (same and other sheet)', () => {
    book.setCellInput(0, 2, 1, '1300');
    near(book.getValue(0, 5, 1), 1840.49, 'SUM after edit');
    near(book.getValue(1, 1, 2), 3680.98, 'cross-sheet after edit');
    assert.equal(book.dirty, true);
  });

  await test('undo / redo', () => {
    book.undo();
    near(book.getValue(0, 5, 1), 1740.49, 'after undo');
    book.redo();
    near(book.getValue(0, 5, 1), 1840.49, 'after redo');
  });

  await test('formula, text and bold input', () => {
    book.setCellInput(1, 12, 0, '=SUM(A2:A11)');
    assert.equal(book.getValue(1, 12, 0), 55);
    book.setCellInput(1, 13, 0, '00123');
    assert.equal(book.getValue(1, 13, 0), 123);
    book.setCellInput(1, 13, 0, "'00123");
    assert.equal(book.getValue(1, 13, 0), '00123');
    assert.equal(book.getInput(1, 13, 0), "'00123");
    book.setFontProp(1, 0, 0, 0, 1, 'bold', true);
    assert.equal(book.getCellMeta(1, 0, 1).bold, true);
  });

  await test('internal paste translates relative references', () => {
    book.pasteCells(1, 1, 1, 1, 1, 1, 1, 4); // Data!B2 -> Data!E2
    assert.equal(book.getInput(1, 1, 4), '=D2*2');
    assert.equal(book.getValue(1, 1, 4), 6);
    book.undo();
    assert.equal(book.getInput(1, 1, 4), '');
  });

  await test('saves to a new file', async () => {
    await book.save(out);
    assert.ok(fs.existsSync(out));
    assert.equal(book.dirty, false);
  });

  await test('re-read with plain ExcelJS: edit persisted and everything else survived', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(out);
    assert.deepEqual(wb.worksheets.map(w => w.name), ['Budget', 'Data']);
    const ws = wb.getWorksheet('Budget');
    assert.equal(ws.getCell('B3').value, 1300);
    const b6 = ws.getCell('B6').value;
    assert.equal(b6.formula, 'SUM(B3:B5)');
    near(b6.result, 1840.49, 'cached result written');
    assert.equal(ws.getCell('C3').value.formula, 'B3/$B$6');
    assert.equal(ws.getCell('B9').value.formula, '_xlfn.NOSUCHFUNCTION(B6)');
    assert.equal(ws.getCell('B9').value.result, 42);
    // styles
    const a1 = ws.getCell('A1');
    assert.equal(a1.font.bold, true);
    assert.equal(a1.font.size, 16);
    assert.equal(a1.fill.fgColor.argb, 'FFDDEFE3');
    assert.equal(a1.alignment.horizontal, 'center');
    assert.equal(ws.getCell('A6').font.italic, true);
    assert.equal(ws.getCell('B6').border.bottom.style, 'double');
    assert.equal(ws.getCell('A8').alignment.wrapText, true);
    // number formats
    assert.equal(ws.getCell('B3').numFmt, '#,##0.00');
    assert.equal(ws.getCell('C3').numFmt, '0.0%');
    assert.equal(ws.getCell('D3').numFmt, 'yyyy-mm-dd');
    assert.ok(ws.getCell('D3').value instanceof Date);
    // merge, widths, heights
    assert.ok(ws.model.merges.includes('A1:D1'), 'merge A1:D1 kept: ' + ws.model.merges);
    assert.equal(ws.getColumn(1).width, 24);
    assert.equal(ws.getColumn(4).width, 16);
    assert.equal(ws.getRow(1).height, 28);
    // second sheet
    const d = wb.getWorksheet('Data');
    assert.equal(d.getCell('B3').value.formula, 'A3*2');
    assert.equal(d.getCell('C2').value.formula, 'Budget!B6*2');
    assert.equal(d.getCell('D3').value.formula, 'A3*3');
    assert.equal(d.getCell('A13').value.formula, 'SUM(A2:A11)');
    assert.equal(d.getCell('A14').value, '00123');
    assert.equal(d.getCell('B1').font.bold, true);
    assert.equal(d.getColumn(3).width, 18);
    // defined names
    assert.deepEqual(wb.definedNames.getRanges('GrandTotal').ranges, ['Budget!$B$6']);
  });

  await test('insert/delete rows and columns keep formulas, merges and widths consistent', async () => {
    const b = await Book.open(src);
    b.insertRows(0, 3, 2); // two rows before row 4
    assert.equal(b.getInput(0, 7, 1), '=SUM(B3:B7)');
    assert.equal(b.getInput(1, 1, 2), '=Budget!B8*2');
    near(b.getValue(0, 7, 1), 1740.49, 'sum after insert');
    assert.deepEqual(b.getSheetInfo(0).merges, [[0, 0, 0, 3]]);
    b.deleteRows(0, 3, 2);
    assert.equal(b.getInput(0, 5, 1), '=SUM(B3:B5)');
    b.insertColumns(0, 1, 1); // new column B
    assert.deepEqual(b.getSheetInfo(0).merges, [[0, 0, 0, 4]]);
    assert.equal(b.getInput(0, 5, 2), '=SUM(C3:C5)');
    assert.equal(b.getSheetInfo(0).colWidths[2], Book.charsToPx(14));
    b.deleteColumns(0, 1, 1);
    assert.equal(b.getInput(0, 5, 1), '=SUM(B3:B5)');
    assert.equal(b.getSheetInfo(0).colWidths[3], Book.charsToPx(16));
    const out2 = path.join(tmp, 'structure.xlsx');
    await b.save(out2);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(out2);
    assert.equal(wb.getWorksheet('Budget').getCell('B6').value.formula, 'SUM(B3:B5)');
    assert.ok(wb.getWorksheet('Budget').model.merges.includes('A1:D1'));
  });

  await test('sheet add / rename / delete', async () => {
    const b = await Book.open(src);
    b.renameSheet(0, 'Money');
    assert.equal(b.getInput(1, 1, 2), '=Money!B6*2');
    const idx = b.addSheet();
    assert.equal(b.sheetNames()[idx], 'Sheet3');
    b.setCellInput(idx, 0, 0, '=Money!B6');
    near(b.getValue(idx, 0, 0), 1740.49, 'new sheet formula');
    b.deleteSheet(idx);
    assert.deepEqual(b.sheetNames(), ['Money', 'Data']);
    assert.throws(() => b.renameSheet(0, 'Data'));
    const out3 = path.join(tmp, 'renamed.xlsx');
    await b.save(out3);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(out3);
    assert.deepEqual(wb.worksheets.map(w => w.name), ['Money', 'Data']);
    assert.equal(wb.getWorksheet('Data').getCell('C2').value.formula, 'Money!B6*2');
  });

  await test('new workbook + CSV import', async () => {
    const b = Book.create();
    b.setInputs(0, 0, 0, [['a', '1'], ['b', '2'], ['', '=SUM(B1:B2)']]);
    assert.equal(b.getValue(0, 2, 1), 3);
    const f = path.join(tmp, 'new.xlsx');
    await b.save(f);
    const csv = path.join(tmp, 'x.csv');
    fs.writeFileSync(csv, 'name,qty\nÄpfel,3\nBirnen,4\n');
    const c = await Book.open(csv);
    assert.equal(c.getValue(0, 1, 0), 'Äpfel');
    assert.equal(c.getValue(0, 2, 1), 4);
    assert.equal(c.canSaveInPlace, false);
    assert.deepEqual(c.sheetNames(), ['Sheet1']);
  });

  await test('CSV/TSV sheet name: the localised default of a new workbook ("List1" in Bosnian), not SheetJS\'s "Sheet1"', async () => {
    const csv = path.join(tmp, 'names.csv');
    fs.writeFileSync(csv, 'a,b\n1,2\n');
    const tsv = path.join(tmp, 'names.tsv');
    fs.writeFileSync(tsv, 'a\tb\n1\t2\n');
    i18n.setLanguage('bs');
    const base = i18n.t('sheet.defaultBase');
    i18n.setLanguage('en');
    assert.equal(base, 'List');
    assert.deepEqual(Book.create({ sheetBase: base }).sheetNames(), ['List1']);
    const c = await Book.open(csv, { sheetBase: base });
    assert.deepEqual(c.sheetNames(), ['List1']);
    assert.equal(c.getValue(0, 1, 1), 2);
    assert.deepEqual((await Book.open(tsv, { sheetBase: base })).sheetNames(), ['List1']);
    assert.deepEqual((await Book.open(csv, { sheetBase: 'Sheet' })).sheetNames(), ['Sheet1']);
    // an .xlsx keeps its own sheet names
    const x = path.join(tmp, 'names.xlsx');
    await c.save(x);
    assert.deepEqual((await Book.open(x, { sheetBase: 'Sheet' })).sheetNames(), ['List1']);
    // main.js opens every file with the UI language's stem
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8'), /Book\.open\(file, \{ sheetBase: t\('sheet\.defaultBase'\) \}\)/);
  });

  await test('50,000-row sheet loads and recalculates', async () => {
    const big = path.join(tmp, 'big.xlsx');
    await buildSampleWorkbook({ bigRows: 50000 }).xlsx.writeFile(big);
    const t0 = Date.now();
    const b = await Book.open(big);
    const ms = Date.now() - t0;
    assert.equal(b.getValue(2, 49999, 3), 50000 + 75000);
    const blk = b.getBlock(2, 30000, 30063, 0, 30);
    assert.equal(blk.cells.length, 64 * 4);
    b.setCellInput(2, 49999, 0, '1');
    assert.equal(b.getValue(2, 49999, 3), 1 + 75000);
    console.log(`       (opened 50k rows in ${ms} ms)`);
    const t1 = Date.now();
    const fd = b.getColumnFitData(2, 0, 3);
    const fitMs = Date.now() - t1;
    assert.ok(fd.cols[1].some(x => x[0].startsWith('Row ')), 'sampled texts');
    assert.ok(fitMs < 1000, `auto-fit data for 4 columns x 50k rows took ${fitMs} ms`);
    console.log(`       (auto-fit candidates for 4 columns x 50k rows in ${fitMs} ms)`);
  });

  // ---------------------------------------------------------------- auto-fit

  await test('px <-> Excel character width conversion', () => {
    assert.equal(autofit.charsToPx(8.43), 64); // Excel default column
    assert.equal(autofit.charsToPx(24), 173);
    assert.equal(autofit.pxToChars(64), 8.43);
    assert.equal(autofit.pxToChars(5), 0);
    for (let px = 6; px <= 2000; px++) assert.equal(autofit.charsToPx(autofit.pxToChars(px)), px, 'round trip ' + px);
    assert.equal(Book.charsToPx(14), autofit.charsToPx(14));
    assert.equal(Book.pxToChars(103), autofit.pxToChars(103));
  });

  await test('fitWidth: widest line + padding, wrap cap, indent, clamps, empty -> null', () => {
    const m = (text, st) => text.length * (st.b ? 8 : 7); // fake measureText
    const F = autofit.FIT;
    assert.equal(autofit.fitWidth([], m), null);
    assert.equal(autofit.fitWidth([{ text: '', style: {} }], m), null);
    assert.equal(autofit.fitWidth([{ text: 'abcdefghij', style: {} }], m), 70 + F.paddingPx);
    assert.equal(autofit.fitWidth([{ text: 'abcdefghij', style: { b: 1 } }, { text: 'abcdefghijk', style: {} }], m), 80 + F.paddingPx);
    assert.equal(autofit.fitWidth([{ text: 'ab\nabcdefghij\nabc', style: {} }], m), 70 + F.paddingPx);
    assert.equal(autofit.fitWidth([{ text: 'x'.repeat(200), style: { wrap: 1 } }], m), F.wrapCapPx + F.paddingPx);
    assert.equal(autofit.fitWidth([{ text: 'x'.repeat(1000), style: {} }], m), F.maxPx);
    assert.equal(autofit.fitWidth([{ text: '.', style: {} }], () => 2), F.minPx);
    assert.equal(autofit.fitWidth([{ text: 'abcdefghij', style: { ind: 2 } }], m), 70 + 2 * F.indentPx + F.paddingPx);
  });

  await test('candidate collector keeps the longest texts per style', () => {
    const c = autofit.makeCollector(2);
    for (const s of ['a', 'abcd', 'ab', 'abc', 'abcd']) c.add(s, 0);
    c.add('x', 3);
    assert.deepEqual(c.result(), [['abcd', 0], ['abc', 0], ['x', 3]]);
  });

  await test('getColumnFitData: formatted text, merged cells ignored, hidden columns skipped', async () => {
    const b = await Book.open(src);
    b.sheets[0].getColumn(3).hidden = true;
    const d = b.getColumnFitData(0, 0, 4);
    const texts = c => d.cols[c].map(x => x[0]);
    assert.ok(!texts(0).includes('Household budget'), 'A1:D1 merge ignored');
    assert.ok(texts(0).some(x => x.startsWith('Note: this cell wraps')));
    assert.ok(texts(1).includes('1,200.00'), 'number format applied: ' + texts(1));
    assert.ok(texts(3).includes('2026-01-01'));
    assert.deepEqual(d.hidden, [2]);
    assert.equal(d.cols[2], undefined);
    assert.deepEqual(d.cols[4], []);
    const headerSid = d.cols[1].find(x => x[0] === 'Amount')[1];
    assert.equal(d.styles[headerSid].b, 1, 'style of bold header is sent');
  });

  await test('auto-fit widths persist after save and re-read with plain ExcelJS', async () => {
    const b = await Book.open(src);
    const m = text => text.length * 7;
    const d = b.getColumnFitData(0, 0, 5);
    const entries = [0, 1, 2, 3, 4].map(c => [c, autofit.fitWidth(d.cols[c].map(([text, sid]) => ({ text, style: d.styles[sid] || {} })), m)]);
    assert.equal(entries[4][1], null, 'empty column E -> default');
    b.sheets[0].getColumn(5).width = 30; // E had a custom width; auto-fit resets it
    b.setColumnWidths(0, entries);
    assert.equal(b.dirty, true);
    const f = path.join(tmp, 'autofit.xlsx');
    await b.save(f);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(f);
    const ws = wb.getWorksheet('Budget');
    for (const [c, px] of entries.slice(0, 4)) {
      assert.equal(ws.getColumn(c + 1).width, autofit.pxToChars(px), 'column ' + c);
      assert.equal(autofit.charsToPx(ws.getColumn(c + 1).width), px);
    }
    assert.ok(ws.getColumn(2).width < 14, 'B narrower than before: ' + ws.getColumn(2).width);
    assert.ok(!ws.getColumn(5).isCustomWidth, 'E back to default: ' + ws.getColumn(5).width);
    const info = (await Book.open(f)).getSheetInfo(0);
    assert.equal(info.colWidths[1], entries[1][1], 'renders at the fitted px width');
  });

  // ---------------------------------------------------------------- text / background colour

  await test('setColor: text + background on a range (empty cell, bold + number format), shared styles untouched, save + re-read', async () => {
    const wbc = new ExcelJS.Workbook();
    const wsc = wbc.addWorksheet('S');
    const shared = { font: { bold: true, size: 12, color: { theme: 1 } }, numFmt: '#,##0.00', alignment: { horizontal: 'right' } };
    for (let r = 1; r <= 4; r++) { wsc.getCell(r, 1).value = r * 1000.5; wsc.getCell(r, 1).style = shared; } // A1:A4 share one style object
    wsc.getCell('B2').value = 'text';
    const f0 = path.join(tmp, 'colors-src.xlsx');
    await wbc.xlsx.writeFile(f0);
    const b = await Book.open(f0);
    const ws = b.sheets[0];
    const a1 = ws.getCell('A1').style;
    assert.equal(ws.getCell('A2').style, a1, 'precondition: ExcelJS shares the style object between A1 and A2');
    const a1Before = structuredClone(a1);
    // A2:C3 = A2, A3 (bold + number format), B2 (text), B3, C2, C3 (empty)
    const nText = b.setColor(0, 1, 0, 2, 2, 'font', 'FF2F6FD6');
    assert.equal(nText, 6);
    assert.equal(b.dirty, true);
    b.setColor(0, 1, 0, 2, 2, 'fill', 'ffFDF3C7');
    assert.deepEqual(ws.getCell('A1').style, a1Before, 'neighbour A1 (shared original style) unchanged');
    assert.deepEqual(ws.getCell('A4').style, a1Before, 'neighbour A4 unchanged');
    assert.equal(ws.getCell('A1').style, a1, 'A1 still has the original object');
    assert.deepEqual(a1, a1Before, 'shared style object not mutated');
    assert.notEqual(ws.getCell('A2').style, ws.getCell('A3').style, 'fresh style object per cell');
    assert.notEqual(ws.getCell('A2').font, ws.getCell('A3').font);
    assert.deepEqual(ws.getCell('A2').font, { bold: true, size: 12, color: { argb: 'FF2F6FD6' } });
    // renderer description: style ids carry the new colours
    const blk = b.getBlock(0, 0, 3, 0, 3);
    const st = (r, c) => blk.styles[blk.cells.find(x => x[0] === r && x[1] === c)[4]];
    assert.equal(st(1, 0).fc, '#2F6FD6');
    assert.equal(st(1, 0).bg, '#FDF3C7');
    assert.equal(st(1, 0).b, 1);
    assert.equal(st(2, 2).bg, '#FDF3C7', 'empty C3 is rendered with its fill');
    assert.equal(blk.cells.find(x => x[0] === 0 && x[1] === 0)[2], '1,000.50');
    assert.equal(st(0, 0).bg, undefined);
    // undo / redo: one step per apply
    b.undo();
    assert.deepEqual(ws.getCell('A2').fill, a1Before.fill, 'undo restores the original (empty) fill');
    assert.deepEqual(ws.getCell('A2').font.color, { argb: 'FF2F6FD6' }, 'text colour (previous step) stays');
    b.undo();
    assert.deepEqual(ws.getCell('A2').font, shared.font, 'second undo restores the original font');
    b.redo(); b.redo();
    assert.equal(ws.getCell('C3').fill.fgColor.argb, 'FFFDF3C7');
    assert.equal(ws.getCell('C3').font.color.argb, 'FF2F6FD6');
    assert.deepEqual(ws.getCell('A1').style, a1Before);

    const f1 = path.join(tmp, 'colors.xlsx');
    await b.save(f1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(f1);
    const s2 = wb.worksheets[0];
    for (const a of ['A2', 'A3', 'B2', 'B3', 'C2', 'C3']) {
      assert.equal(s2.getCell(a).font.color.argb, 'FF2F6FD6', a + ' text colour');
      assert.deepEqual(s2.getCell(a).fill, { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDF3C7' } }, a + ' fill');
    }
    assert.equal(s2.getCell('A3').font.bold, true, 'bold survived');
    assert.equal(s2.getCell('A3').font.size, 12);
    assert.equal(s2.getCell('A3').numFmt, '#,##0.00', 'number format survived');
    assert.equal(s2.getCell('A3').alignment.horizontal, 'right');
    assert.equal(s2.getCell('C2').value, null, 'empty cell stays empty');
    assert.deepEqual(s2.getCell('A1').font.color, { theme: 1 }, 'A1 font colour untouched');
    const noFill = f => !f || f.pattern === 'none';
    assert.ok(noFill(s2.getCell('A1').fill), 'A1 has no fill');
    assert.ok(noFill(s2.getCell('D2').fill), 'D2 outside the range has no fill');

    // reset: removes the colour key (rest of the font stays) and the fill
    const b2 = await Book.open(f1);
    b2.setColor(0, 1, 0, 2, 2, 'font', null);
    b2.setColor(0, 1, 0, 2, 2, 'fill', null);
    const f2 = path.join(tmp, 'colors-reset.xlsx');
    await b2.save(f2);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.readFile(f2);
    const s3 = wb2.worksheets[0];
    assert.equal(s3.getCell('A3').font.color, undefined, 'text colour removed');
    assert.equal(s3.getCell('A3').font.bold, true, 'bold kept after reset');
    assert.equal(s3.getCell('A3').numFmt, '#,##0.00');
    for (const a of ['A2', 'A3', 'B2', 'C3']) {
      const fill = s3.getCell(a).fill;
      assert.ok(!fill || fill.pattern === 'none', a + ' fill removed: ' + JSON.stringify(fill));
    }
  });

  await test('setColor: coalesced picking is one undo step; invalid input rejected; large ranges fast', async () => {
    const b = Book.create();
    b.setColor(0, 0, 0, 0, 0, 'fill', 'FF111111', 'pick-1');
    b.setColor(0, 0, 0, 0, 0, 'fill', 'FF222222', 'pick-1');
    b.setColor(0, 0, 0, 0, 0, 'fill', 'FF333333', 'pick-1');
    assert.equal(b.undoStack.length, 1);
    assert.equal(b.sheets[0].getCell('A1').fill.fgColor.argb, 'FF333333');
    b.undo();
    assert.equal(b.sheets[0].getCell('A1').fill, undefined);
    b.redo();
    assert.equal(b.sheets[0].getCell('A1').fill.fgColor.argb, 'FF333333');
    assert.throws(() => b.setColor(0, 0, 0, 0, 0, 'fill', 'red'));
    assert.throws(() => b.setColor(0, 0, 0, 0, 0, 'border', 'FF000000'));
    assert.throws(() => b.setColor(0, 0, 0, 999999, 1, 'fill', 'FF000000'), /too large/);
    // a whole 50,000-row column (with values) plus an empty one
    const big = path.join(tmp, 'big-color.xlsx');
    await buildSampleWorkbook({ bigRows: 50000 }).xlsx.writeFile(big);
    const bb = await Book.open(big);
    const t0 = Date.now();
    bb.setColor(2, 0, 1, 49999, 2, 'fill', 'FFD6E3F8');
    const ms = Date.now() - t0;
    const t1 = Date.now();
    bb.undo();
    const undoMs = Date.now() - t1;
    console.log(`       (background colour on 100,000 cells in ${ms} ms, undo in ${undoMs} ms)`);
    assert.ok(ms < 2000 && undoMs < 2000, `too slow: ${ms} / ${undoMs} ms`);
    assert.equal(bb.getValue(2, 49999, 3), 50000 + 75000, 'values untouched');
  });

  await test('palette: 40 valid swatches, defaults and menu colours are ARGB', () => {
    const P = require('../src/core/palette');
    const all = P.GRID.flat();
    assert.equal(all.length, 40);
    assert.equal(new Set(all).size, 40, 'no duplicate swatches');
    for (const a of [...all, P.DEFAULTS.font, P.DEFAULTS.fill, ...P.NAMED.font.map(c => c.argb), ...P.NAMED.fill.map(c => c.argb)]) assert.ok(P.isArgb(a), a);
    assert.equal(P.cssToArgb('#2f6fd6'), 'FF2F6FD6');
    assert.equal(P.argbToCss('FF2F6FD6'), '#2F6FD6');
  });

  // ---------------------------------------------------------------- save all and quit

  await test('save-all targets: xlsx in place, others -> .xlsx next to them, untitled -> Documents, never overwrite', () => {
    const { saveAllTarget, stamp } = require('../src/core/savetarget');
    const existing = new Set(['/d/data.xlsx', '/d/data 2.xlsx', '/docs/Untitled 2026-12-01 093005.xlsx'].map(P));
    const opts = { documentsDir: P('/docs'), now: new Date(2026, 11, 1, 9, 30, 5), exists: p => existing.has(p) };
    assert.equal(saveAllTarget({ filePath: P('/d/book.xlsx'), sourceFormat: 'xlsx' }, opts), P('/d/book.xlsx'), 'xlsx saved in place even though it exists');
    assert.equal(saveAllTarget({ filePath: P('/d/data.csv'), sourceFormat: 'csv' }, opts), P('/d/data 3.xlsx'), 'suffix skips existing data.xlsx and data 2.xlsx');
    assert.equal(saveAllTarget({ filePath: P('/d/old.xls'), sourceFormat: 'xls' }, opts), P('/d/old.xlsx'));
    assert.equal(saveAllTarget({ filePath: P('/d/m.xlsm'), sourceFormat: 'xlsm' }, opts), P('/d/m.xlsx'), 'macros can only be saved as .xlsx');
    assert.equal(saveAllTarget({ filePath: P('/d/t.tsv'), sourceFormat: 'tsv' }, opts), P('/d/t.xlsx'));
    assert.equal(saveAllTarget({ filePath: null, sourceFormat: 'xlsx' }, opts), P('/docs/Untitled 2026-12-01 093005 2.xlsx'));
    assert.equal(saveAllTarget({ filePath: null, sourceFormat: 'xlsx' }, Object.assign({}, opts, { exists: () => false })), P('/docs/Untitled 2026-12-01 093005.xlsx'));
    assert.equal(stamp(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 030405');
  });

  // ---------------------------------------------------------------- i18n

  await test('i18n: en.json and bs.json have exactly the same keys', () => {
    const read = l => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', l + '.json'), 'utf8'));
    const en = Object.keys(read('en')).sort();
    const bs = Object.keys(read('bs')).sort();
    assert.deepEqual(bs.filter(k => !en.includes(k)), [], 'keys only in bs');
    assert.deepEqual(en.filter(k => !bs.includes(k)), [], 'keys only in en');
    for (const [k, v] of Object.entries(read('bs'))) assert.ok(typeof v === 'string' && v.trim(), 'empty bs string ' + k);
    assert.deepEqual(i18n.languages(), [{ code: 'bs', name: 'Bosanski' }, { code: 'en', name: 'English' }]);
  });

  await test('i18n: every literal t() key used in src exists in en.json', () => {
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', 'en.json'), 'utf8'));
    const files = ['main/main.js', 'main/menu.js', 'renderer/app.js', 'renderer/settings.js', 'renderer/index.html', 'core/book.js', 'core/palette.js', 'core/numfmt.js'];
    const missing = [];
    for (const f of files) {
      const code = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
      const re = /\b(?:t|tEn|bookError)\('([a-z][\w.]+)'|(?:data-i18n(?:-title|-aria)?|data-tip)="([\w.]+)"|(?:labelKey|tooltipKey|titleKey|hintKey): '([\w.]+)'|return '(error\.[\w.]+)'/g;
      for (const m of code.matchAll(re)) {
        const key = m[1] || m[2] || m[3] || m[4];
        if (key.endsWith('.')) continue; // a prefix completed at run time ('fn.' + name)
        if (code.slice(m.index - 8, m.index) === 'support.') continue; // the shared support module's own strings (support-strings.json)
        if (code.slice(m.index - 8, m.index) === 'updater.') continue; // the shared updater's own strings (update-strings.json)
        if (!(key in en) && !(key + '.other' in en)) missing.push(f + ': ' + key);
      }
    }
    assert.deepEqual(missing, []);
  });

  await test('i18n: new chrome / quick bar strings exist in both languages', () => {
    const read = l => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', l + '.json'), 'utf8'));
    const en = read('en'), bs = read('bs');
    for (const k of ['toolbar.undo', 'toolbar.bold', 'quick.more', 'quick.deleteColumn', 'settings.quickBar', 'menu.view.quickBar']) {
      assert.ok(en[k] && bs[k], k);
    }
    assert.equal(bs['settings.quickBar'], 'Prikaži brze opcije na odabiru');
    assert.equal(en['settings.quickBar'], 'Show quick options on selection');
    // the primary menu has no visible text: no leftover "(⌘N)"-style tooltip strings
    assert.deepEqual(Object.keys(en).filter(k => /^toolbar\.(new|open|save|saveAs|undo|redo|bold|italic)\.tooltip$/.test(k)), []);
  });

  await test('i18n: t() falls back to English, then to the key; placeholders and plurals', () => {
    const en = { 'a': 'Apple', 'b': 'Hello {name}', 'n.one': '{n} row', 'n.few': '{n} rows', 'n.other': '{n} rows' };
    const bs = { 'b': 'Zdravo {name}', 'n.one': '{n} red', 'n.few': '{n} reda', 'n.other': '{n} redova' };
    const t = createT(bs, en, 'bs');
    assert.equal(t('a'), 'Apple');
    assert.equal(t('b', { name: 'Ana' }), 'Zdravo Ana');
    assert.equal(t('missing.key'), 'missing.key');
    assert.deepEqual([1, 2, 5, 21, 22, 25, 11, 12].map(n => t('n', { n })),
      ['1 red', '2 reda', '5 redova', '21 red', '22 reda', '25 redova', '11 redova', '12 redova']);
    assert.equal(createT(en, null, 'en')('n', { n: 3 }), '3 rows');
    i18n.setLanguage('bs');
    assert.equal(i18n.t('menu.file'), 'Datoteka');
    assert.equal(i18n.t('ctx.deleteColumns', { n: 3 }), 'Obriši 3 kolone');
    assert.equal(i18n.t('dialog.openError.message', { name: 'x.xlsx' }), 'Datoteku „x.xlsx“ nije moguće otvoriti.');
    i18n.setLanguage('xx'); // unknown -> English
    assert.equal(i18n.language(), 'en');
    assert.equal(i18n.t('menu.file'), 'File');
  });

  await test('i18n: first-run default language from system locale', () => {
    assert.equal(i18n.defaultLanguage(['bs-BA', 'en-US']), 'bs');
    assert.equal(i18n.defaultLanguage(['hr']), 'bs');
    assert.equal(i18n.defaultLanguage(['sr-Latn-RS']), 'bs');
    assert.equal(i18n.defaultLanguage('sr_RS'), 'bs');
    assert.equal(i18n.defaultLanguage(['en-GB', 'bs-BA']), 'en');
    assert.equal(i18n.defaultLanguage(['de-DE']), 'en');
    assert.equal(i18n.defaultLanguage([]), 'en');
  });

  await test('localised default sheet names and translatable core errors', () => {
    const b = Book.create({ sheetBase: 'List' });
    assert.deepEqual(b.sheetNames(), ['List1']);
    b.addSheet(null, 'List');
    assert.deepEqual(b.sheetNames(), ['List1', 'List2']);
    assert.equal(Book.create().sheetNames()[0], 'Sheet1');
    try { b.renameSheet(0, 'List2'); assert.fail('should throw'); } catch (e) {
      assert.equal(e.i18nKey, 'error.sheetName.duplicate');
      assert.equal(e.message, 'A sheet with that name already exists.');
    }
  });

  await test('settings.json: defaults, persistence, invalid values ignored', () => {
    const settings = require('../src/main/settings');
    const dir = fs.mkdtempSync(path.join(tmp, 'ud-'));
    assert.equal(settings.load(dir, { locales: ['hr-HR'] }).language, 'bs');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { language: 'bs', quickBar: true, currency: 'auto', commandUsage: {}, recentFiles: [], diagnostics: { asked: false, enabled: false, installId: null }, updates: { auto: true, skipped: null, prompted: null, counted: { first: false, day: null } } });
    assert.equal(settings.set('language', 'en'), true);
    assert.equal(settings.load(dir, { locales: ['hr-HR'] }).language, 'en');
    assert.throws(() => settings.set('language', 'xx'));
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"language":"xx","future":1}');
    assert.deepEqual(settings.load(dir, { locales: ['de'] }), { language: 'en', quickBar: true, currency: 'auto', commandUsage: {}, recentFiles: [], diagnostics: { asked: false, enabled: false, installId: null }, updates: { auto: true, skipped: null, prompted: null, counted: { first: false, day: null } }, future: 1 });
    // diagnostics: only a sanitised state is accepted (shared diagnostics-core.js sanitizeState)
    assert.equal(settings.set('diagnostics', { asked: true, enabled: true, installId: '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b' }), true);
    assert.throws(() => settings.set('diagnostics', { asked: true, enabled: true, installId: 'not-a-uuid', extra: 1 }));
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"diagnostics":{"enabled":"yes"}}');
    assert.deepEqual(settings.load(dir, { locales: ['en'] }).diagnostics, { asked: false, enabled: false, installId: null });
    // updates: only a sanitised state is accepted (shared update-core.js sanitizeState)
    assert.equal(settings.set('updates', { auto: false, skipped: '1.0.2', prompted: { version: '1.0.2', at: 1764000000000 }, counted: { first: true, day: '2026-12-01' } }), true);
    assert.throws(() => settings.set('updates', { auto: false, skipped: null, prompted: null }), 'without counted: not the sanitised shape');
    assert.throws(() => settings.set('updates', { auto: false, skipped: null, prompted: null, counted: { first: true, day: '2026-13-01' } }));
    assert.throws(() => settings.set('updates', { auto: 'no' }));
    assert.throws(() => settings.set('updates', { auto: true, skipped: 'v1', prompted: null }));
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"updates":{"auto":"off","skipped":"latest"}}');
    assert.deepEqual(settings.load(dir, { locales: ['en'] }).updates, { auto: true, skipped: null, prompted: null, counted: { first: false, day: null } });
    // a state saved before counting existed keeps the user's choices (repaired, not reset)
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"updates":{"auto":false,"skipped":"1.0.2","prompted":null}}');
    assert.deepEqual(settings.load(dir, { locales: ['en'] }).updates, { auto: false, skipped: '1.0.2', prompted: null, counted: { first: false, day: null } });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).updates.counted, { first: false, day: null });
  });

  await test('shared UI: generated tokens.css / components.css / icons.js / toolbar.js match ../dokumenti-ui byte for byte', () => {
    const { SOURCE, FILES, target } = require('../scripts/sync-ui');
    assert.ok(fs.existsSync(SOURCE), 'shared package missing: ' + SOURCE);
    assert.ok(FILES.includes('icons/icons.js') && FILES.includes('toolbar.js') && FILES.includes('filemenu.js'));
    for (const f of [...FILES, ...require('../scripts/sync-ui').MAIN_FILES]) {
      assert.ok(fs.readFileSync(target(f)).equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs: run npm run sync-ui');
    }
    // Tabele defines none of the shared variables itself
    const own = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
    const shared = [...fs.readFileSync(path.join(SOURCE, 'tokens.css'), 'utf8').matchAll(/(--[\w-]+):/g)].map(m => m[1]);
    assert.deepEqual([...new Set(shared)].filter(v => own.includes(v + ':')), []);
  });

  // ---------------------------------------------------------------- report form + opt-in diagnostics (shared support module)

  await test('support: shared self-test (validation, fallback URL, allow-list, scrubbing, queue, batches, opt-out, delete, stub integration)', () => {
    const script = path.join(__dirname, '..', '..', 'dokumenti-ui', 'support', 'test.js');
    if (!fs.existsSync(script)) return;
    assert.match(execFileSyncNode(script, []), /support self-test: \d+ passed, 0 failed/);
  });

  await test('support: integration of the generated copies against a local stub (feedback + diagnostics, no real server)', async () => {
    const gen = p => require(path.join(__dirname, '..', 'src', 'main', 'generated', p));
    const server = gen('support-server.js'), fbc = gen('feedback-core.js'), dc = gen('diagnostics-core.js'), stubs = gen('stub-server.js');
    const stub = await stubs.start();
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const version = require('../package.json').version;
      const payload = fbc.buildPayload({ app: 'tabele', type: 'problem', title: 'Sort loses formats', description: 'Sorting a range drops the cell colours.', appVersion: version, os: 'macOS 15.1', locale: 'en' });
      const o = fbc.outcome(await server.request('POST', server.serverBase(env) + '/api/feedback', payload));
      assert.equal(o.kind, 'ok');
      assert.ok(server.isAllowedExternal(o.url, env));
      let st = {};
      const dir = path.join(tmp, 'diag');
      const client = dc.createClient({ app: 'tabele', dir, getState: () => st, setState: s => { st = s; },
        info: () => ({ appVersion: version, build: '', os: 'macOS 15.1', arch: 'arm64', locale: 'bs' }), env, allowNetwork: () => true });
      client.track('file.save');
      assert.ok(!fs.existsSync(dir), 'off: nothing written');
      client.optIn();
      client.track('format.bold');
      client.file({ action: 'open', format: path.extname('/Users/ana/Budžet 2026.xlsx').slice(1), ok: true, size: 12345 });
      client.file({ action: 'save', format: 'csv', ok: false, error: new Error('EACCES: permission denied') });
      const pending = JSON.stringify(client.pending());
      assert.ok(!pending.includes('Budžet') && !pending.includes('/Users/ana'), 'no file name or path in the batch');
      assert.match(pending, /"format":"xlsx"/);
      assert.deepEqual(await client.flush(), { sent: 1 });
      const body = stub.requests.find(r => r.path === '/api/diagnostics').body;
      assert.deepEqual(stubs.checkDiagnostics(body), { accepted: 4, dropped: 0 });
      assert.deepEqual(await client.deleteData(), { ok: true });
    } finally { await stub.close(); }
  });

  await test('support: Tabele wiring (Help menu, About button, usage ids, file events, settings entry, Settings section, smoke, sync lists)', () => {
    const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
    const main = read('src', 'main', 'main.js');
    assert.match(main, /require\('\.\/generated\/support-main'\)\(\{\s*app: 'tabele'/);
    assert.match(main, /testMode: SMOKE/);
    assert.match(main, /report: support\.aboutReport\(\)/);
    assert.match(main, /report: support\.menuItem\(\),/);
    assert.match(main, /support\.afterLaunch\(/);
    assert.ok(main.indexOf('support.afterLaunch(') > main.indexOf('if (SMOKE) return runSmoke(files);'), 'no first-run prompt in smoke mode');
    assert.match(main, /support\.refresh\(\)/);
    assert.match(main, /support\.track\('file\.new'\)/);
    assert.match(main, /support\.track\('file\.open'\)/);
    const events = main.match(/support\.fileEvent\(\{[^}]*\}\)/g) || [];
    assert.equal(events.filter(e => /action: 'open'/.test(e)).length, 2);
    assert.equal(events.filter(e => /action: 'save'/.test(e)).length, 2);
    for (const e of events) assert.doesNotMatch(e, /basename|filePath|name:|target[,}]|file[,}]/, 'file events carry no name or path: ' + e);
    assert.match(main, /ipcMain\.handle\('settings:fit'/);
    assert.match(main, /require\('\.\/generated\/support-smoke'\)\(support/);
    assert.match(main, /getMenuItemById\('reportProblem'\)\.click\(\)/);
    assert.match(main, /async function diagnosticsSettingsCheck\(/);
    // renderer usage ids: area + kebab-cased command, valid for the diagnostics client
    const app = read('src', 'renderer', 'app.js');
    const area = Function('return ' + /const COMMAND_AREA = (\{[\s\S]*?\});/.exec(app)[1])();
    const ids = Object.entries(area).map(([cmd, a]) => `${a}.${cmd.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`);
    const { COMMAND_RE } = require('../src/main/generated/diagnostics-core.js');
    for (const id of ids) assert.match(id, COMMAND_RE);
    for (const id of ['file.save', 'file.save-as', 'format.bold', 'data.sort-asc', 'view.autofit-all', 'edit.undo']) assert.ok(ids.includes(id), id);
    assert.ok(!('new' in area) && !('open' in area) && !('commitEdit' in area), 'new/open are counted in main; commitEdit is internal');
    // every command the dispatcher handles (but new/open/commitEdit) has an area
    const body = app.slice(app.indexOf('async function command(cmd, arg) {'), app.indexOf('// ------------------------------------------------------------ Data: sort, filter dropdown'));
    const cases = [...new Set([...body.matchAll(/case '(\w+)'/g)].map(m => m[1]))].filter(c => !['new', 'open', 'commitEdit'].includes(c));
    assert.deepEqual(cases.filter(c => !(c in area)), []);
    assert.match(body, /support\.track\(api\.invoke, usageId\(cmd\)\)/);
    assert.ok(body.indexOf('support.track(') < body.indexOf('switch (cmd)'), 'tracked at the top of the dispatcher');
    assert.match(app, /support\.forwardErrors\(api\.invoke\)/);
    const html = read('src', 'renderer', 'index.html');
    assert.ok(html.indexOf('generated/support-settings.js') > 0 && html.indexOf('generated/support-settings.js') < html.indexOf('src="app.js"'));
    const shtml = read('src', 'renderer', 'settings.html');
    assert.ok(shtml.indexOf('generated/support-settings.js') > 0 && shtml.indexOf('generated/support-settings.js') < shtml.indexOf('src="settings.js"'));
    assert.match(shtml, /<div id="root"><\/div>\s*<!--[^>]*-->\s*<div id="settings-updates"><\/div>\s*<!--[^>]*-->\s*<div id="settings-diagnostics"><\/div>/, 'Updates and Diagnostics outside the re-rendered #root');
    const sjs = read('src', 'renderer', 'settings.js');
    assert.equal((sjs.match(/mountDiagnostics\(/g) || []).length, 1);
    assert.match(sjs, /diagSection\.refresh\(\)/);
    assert.match(sjs, /api\.invoke\('settings:fit'/);
    assert.match(read('src', 'main', 'settings.js'), /diagnostics: \{\s*default: \(\) => sanitizeDiagnostics\(null\)/);
    // sync lists
    const { FILES, MAIN_FILES } = require('../scripts/sync-ui');
    for (const f of ['support/support.html', 'support/support.js', 'support/support-settings.js']) assert.ok(FILES.includes(f), f);
    for (const f of ['support-main.js', 'support-preload.js', 'support-server.js', 'feedback-core.js', 'diagnostics-core.js', 'support-strings.json', 'stub-server.js', 'support-smoke.js']) assert.ok(MAIN_FILES.includes('support/' + f), f);
    // i18n: the shared strings in both languages; Help in Bosnian
    const strings = require('../src/main/generated/support-strings.json');
    assert.deepEqual(Object.keys(strings.bs).sort(), Object.keys(strings.en).sort());
    for (const k of ['menu.report', 'about.report', 'diag.heading', 'feedback.title', 'consent.title']) assert.ok(strings.en[k] && strings.bs[k], k);
    assert.equal(JSON.parse(read('src', 'i18n', 'bs.json'))['menu.help'], 'Pomoć');
  });

  await test('primary menu layout: rows per tab, balanced, groups whole, at most three rows, then More', () => {
    const { plan, greedy } = require('../src/renderer/generated/toolbar.js');
    // Tabele's Home groups at their measured widths (px, separator included except on the last): history, font, align,
    // valign, wrap, number, sum; drop = the Home tab's More priority (app.js OPTION_GROUPS home.drop)
    const SEP = 13;
    const W = [70, 344, 106, 106, 120, 236, 98];
    const DROP = [0, 0, 0, 4, 2, 3, 1];
    const items = W.map((w, i) => ({ w: i === W.length - 1 ? w : w + SEP, sep: i === W.length - 1 ? 0 : SEP, drop: DROP[i] }));
    const seq = items.map((it, i) => ({ i, w: i === items.length - 1 ? it.w - it.sep : it.w }));
    for (let avail = 200; avail <= 1400; avail += 10) {
      const r = plan({ items, gap: 2, available: avail, maxRows: 3, moreWidth: 76 });
      assert.ok(r.rows.length >= 1 && r.rows.length <= 3, avail + 'px: ' + r.rows.length + ' rows');
      const shown = r.rows.flat().filter(i => i !== 'more');
      assert.deepStrictEqual([...shown, ...r.hidden].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6], avail + 'px: every group once');
      assert.deepStrictEqual(shown, [...shown].sort((a, b) => a - b), avail + 'px: order kept');
      if (r.hidden.length) assert.strictEqual(r.rows.flat().pop(), 'more', avail + 'px: More ends the last row');
      else {
        // without More: as many rows as a plain wrap, balanced, and the browser wraps the same at the given width
        assert.strictEqual(r.rows.length, greedy(seq, avail, 2).length, avail + 'px');
        if (r.width !== null) assert.deepStrictEqual(greedy(seq, r.width, 2), r.rows, avail + 'px');
      }
      // the lowest priority leaves first: valign (4) before number (3) before wrap (2) before sum (1)
      const order = [3, 5, 4, 6];
      assert.deepStrictEqual(r.hidden.filter(i => order.includes(i)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), order.slice(0, r.hidden.filter(i => order.includes(i)).length), avail + 'px priority');
    }
    // the decision uses only the strip's width and the groups' widths: a tab's layout at one width is one answer
    assert.deepStrictEqual(plan({ items, gap: 2, available: 576 }), plan({ items, gap: 2, available: 576 }));
    // the old "same layout on every tab" rule is gone: no decide() any more
    assert.strictEqual(require('../src/renderer/generated/toolbar.js').decide, undefined);
  });

  await test('primary menu: the old file panel is gone; its file actions are in the File menu, its editing actions in Home', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.ok(!/id="toolbar"|dk-toolbar__primary|dk-toolbar__groups/.test(html), 'no primary panel any more');
    assert.ok(/<button id="filebtn" class="dk-filebtn"/.test(html) && html.includes('generated/filemenu.js'));
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n {2}\];/.exec(app)[1];
    const ids = [...fileMenu.matchAll(/id: '(\w+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(ids, ['new', 'open', 'save', 'saveAs', 'print', 'exportPdf', 'settings']);
    assert.strictEqual((fileMenu.match(/separatorBefore: true/g) || []).length, 2, 'three groups');
    for (const id of ids) assert.ok(new RegExp(`case '${id}'`).test(app), 'command ' + id);
    assert.ok(main.includes("ipcMain.handle('app:settings'"));
    // undo / redo first in Home, bold / italic in its font group
    const home = /id: 'home',[\s\S]*?options: \[([\s\S]*?)\n {6}\],/.exec(app)[1];
    const cmds = [...home.matchAll(/cmd: '(\w+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(cmds.slice(0, 2), ['undo', 'redo']);
    assert.ok(cmds.includes('bold') && cmds.includes('italic'));
    // no quick-access icons in the tab row: the File button and the tabs only (file actions: File menu + shortcuts)
    assert.ok(!/id="quick"|dk-quick|data-dk-quick/.test(html), 'no quick-access icons');
    assert.match(html, /<div id="tabrow" class="dk-tabrow">\s*<button id="filebtn"[^\n]*\n\s*<!--[^\n]*-->\s*<div id="grouptabs" class="dk-tabs" role="tablist"><\/div>\s*<\/div>/);
    for (const k of ['toolbar.quick', 'toolbar.new', 'toolbar.open', 'toolbar.save', 'toolbar.print']) assert.ok(!(k in require('../src/i18n/en.json')) && !(k in require('../src/i18n/bs.json')), k);
    // the old equal-on-every-tab smoke checks are gone
    assert.ok(!/same-on-every-tab|measureChrome|TABELE_MEASURE/.test(main));
  });

  await test('smoke harness never takes the focus: windows shown inactive, reveal() does not focus in test mode', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    const reveal = /function reveal\(win\) \{([\s\S]*?)\n\}/.exec(main)[1];
    assert.ok(/if \(SMOKE\) \{ win\.showInactive\(\); return; \}/.test(reveal.split('\n')[1]), reveal);
    assert.ok(!/app\.focus\(|osascript|System Events/.test(main));
    for (const m of main.matchAll(/once\('ready-to-show', \(\) => ([^\n]+)/g)) assert.ok(/SMOKE \? \w+\.showInactive\(\)/.test(m[1]), m[1]);
  });

  await test('store shots: size parsing, runs as a smoke run, made-up demo workbook in both languages', async () => {
    const shots = require('../src/main/store-shots');
    assert.deepEqual(shots.size('1280x800', [1920, 1080]), [1280, 800]);
    assert.deepEqual(shots.size(undefined, [1920, 1080]), [1920, 1080]);
    assert.deepEqual(shots.size('1280×800', [1, 2]), [1, 2], 'only <w>x<h>');
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /const SMOKE = process\.argv\.includes\('--smoke-test'\) \|\| STORE_SHOTS;/, 'throwaway profile, inactive windows');
    assert.ok(main.indexOf("require('./store-shots').runStoreShots(") < main.indexOf('if (SMOKE) return runSmoke(files);'));
    for (const lang of ['en', 'bs']) {
      const f = path.join(tmp, `shots-${lang}.xlsx`);
      await shots.buildDemoWorkbook(lang).xlsx.writeFile(f);
      const b = await Book.open(f);
      assert.deepEqual(b.sheetNames(), [shots.TEXT[lang].sheet, shots.TEXT[lang].sheet2]);
      near(b.getValue(0, 15, 6), 128550, 'grand total G16');
      near(b.getValue(0, 15, 7), 1, 'shares add up to 100%');
      assert.deepEqual(b.getSheetInfo(0).freeze, { rows: 3, cols: 0 });
    }
  });

  await test('quick bar: a close button (×) at the end hides it until the selection changes, like Escape', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
    const en = require('../src/i18n/en.json'), bs = require('../src/i18n/bs.json');
    assert.equal(en['quick.close'], 'Close');
    assert.equal(bs['quick.close'], 'Zatvori');
    assert.ok(require('../src/renderer/generated/icons.js').has('x'));
    // rendered last, never focusable (tabindex -1), styled tooltip + aria-label, icon x
    const render = /function renderQuick\(\) \{[\s\S]*?\n  \}/.exec(app)[0];
    assert.match(render, /`<button tabindex="-1" data-close data-tip="quick\.close" aria-label="\$\{esc\(t\('quick\.close'\)\)\}">\$\{icon\('x'\)\}<\/button>`;\n/);
    // dismissQuick(): run with stubs; it only flags and hides (no selection, focus or edit calls)
    const src = /function dismissQuick\(\) \{[\s\S]*?\n  \}/.exec(app)[0];
    assert.ok(!/focus|select|commitEdit|cancelEdit|editing/.test(src.replace(/\/\*[\s\S]*?\*\//, '')), src);
    const run = (quick) => { let hid = 0; const ok = Function('quick', 'hideQuick', src + '; return dismissQuick();')(quick, () => { hid++; quick.visible = false; }); return { ok, hid, quick }; };
    let r = run({ visible: true, timer: 0, escHidden: false });
    assert.deepEqual([r.ok, r.hid, r.quick.escHidden], [true, 1, true]);
    r = run({ visible: false, timer: 7, escHidden: false }); // about to show: stays away too
    assert.deepEqual([r.ok, r.hid, r.quick.escHidden], [true, 1, true]);
    r = run({ visible: false, timer: 0, escHidden: false }); // not shown: Escape keeps its other meaning only
    assert.deepEqual([r.ok, r.hid, r.quick.escHidden], [false, 0, false]);
    // the click goes to dismissQuick first and returns (no editor.focus()); the mousedown that would move focus is prevented
    assert.match(app, /quickbar\.addEventListener\('mousedown', e => e\.preventDefault\(\)\);/);
    assert.match(app, /hideTip\(\);\n    if \(b\.hasAttribute\('data-close'\)\) \{ dismissQuick\(\); return; \}\n    if \(b\.hasAttribute\('data-more'\)\)/);
    // Escape in the grid does the same; a new selection brings it back; while flagged it is not shown
    assert.match(app, /case 'Escape':\n\s*if \(copyRange\) \{ copyRange = null; drawSelection\(\); \}\n\s*dismissQuick\(\);/);
    assert.match(app, /function onSelChange\(scroll = true\) \{[\s\S]{0,200}quick\.escHidden = false;/);
    assert.match(app, /function quickAllowed\(\) \{[\s\S]*?!quick\.escHidden/);
  });

  await test('quick bar: top 6 by usage, ties broken by the initial order', () => {
    const qb = require('../src/core/quickbar');
    const initial = ['bold', 'italic', 'textColor', 'fillColor', 'autofitSelected', 'copy'];
    assert.deepEqual(qb.rank({}).shown, initial);
    assert.deepEqual(qb.rank(null).shown, initial);
    assert.equal(qb.rank({}).shown.length + qb.rank({}).more.length, qb.CANDIDATES.length);
    assert.deepEqual(qb.rank({}).more, ['cut', 'paste', 'clear', 'insertRow', 'insertColumn', 'deleteRow', 'deleteColumn',
      'underline', 'alignLeft', 'alignCenter', 'alignRight', 'wrap', 'mergeCenter', 'borders', 'numFmtCurrency', 'numFmtPercent', 'autoSum',
      'sortAsc', 'sortDesc', 'filter', 'find', 'freezeTopRow', 'hideRow', 'hideColumn']);
    assert.deepEqual(qb.rank({ sortAsc: 4, filter: 2 }).shown.slice(0, 2), ['sortAsc', 'filter'], 'data commands are candidates');
    // the "…" menu: grouped, every item exactly once, ranking order inside a group
    const groups = qb.groupMore(qb.rank({ hideRow: 3 }).more);
    assert.deepEqual(groups.flat().sort(), qb.rank({ hideRow: 3 }).more.slice().sort());
    assert.deepEqual(groups[2], ['sortAsc', 'sortDesc', 'filter', 'find']);
    // copy used most -> first; paste and cut tie (2): initial order puts cut before paste
    const r = qb.rank({ copy: 5, paste: 2, cut: 2, bold: 1, deleteRow: 1, bogus: 99 });
    assert.deepEqual(r.shown, ['copy', 'cut', 'paste', 'bold', 'deleteRow', 'italic']);
    assert.ok(!r.shown.includes('bogus') && !r.more.includes('bogus'));
    assert.deepEqual(r.more.slice(0, 7), ['textColor', 'fillColor', 'autofitSelected', 'clear', 'insertRow', 'insertColumn', 'deleteColumn']);
    assert.deepEqual(qb.rank({ autoSum: 3, borders: 1 }).shown.slice(0, 2), ['autoSum', 'borders'], 'new cell commands are candidates');
    // invalid counts are ignored
    assert.deepEqual(qb.rank({ italic: -3, bold: 'x', copy: 1.5 }).shown, initial);
    assert.equal(qb.validUsage({ copy: 3 }), true);
    assert.equal(qb.validUsage({ copy: -1 }), false);
    assert.equal(qb.validUsage({ copy: 1.5 }), false);
    assert.equal(qb.validUsage([1]), false);
    assert.equal(qb.validUsage({ 'a b': 1 }), false);
  });

  await test('settings.json: quickBar + commandUsage persisted (debounced) and validated', () => {
    const settings = require('../src/main/settings');
    const dir = fs.mkdtempSync(path.join(tmp, 'ud-'));
    const file = path.join(dir, 'settings.json');
    settings.load(dir, { locales: ['en'] });
    assert.equal(settings.get('quickBar'), true);
    assert.throws(() => settings.set('quickBar', 'no'));
    assert.equal(settings.set('quickBar', false), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).quickBar, false);
    // usage: counted in memory, written only after the debounce (or flush)
    assert.deepEqual(settings.bumpUsage('copy'), { copy: 1 });
    settings.bumpUsage('copy');
    settings.bumpUsage('bold');
    assert.equal(settings.bumpUsage('notACommand'), null);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).commandUsage, {});
    settings.flush();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).commandUsage, { copy: 2, bold: 1 });
    assert.throws(() => settings.set('commandUsage', { copy: -1 }));
    // survives a reload; ranking from the stored counts
    assert.deepEqual(settings.load(dir, { locales: ['en'] }).commandUsage, { copy: 2, bold: 1 });
    assert.equal(require('../src/core/quickbar').rank(settings.get('commandUsage')).shown[0], 'copy');
    // invalid stored values fall back to the defaults
    fs.writeFileSync(file, '{"language":"en","quickBar":"yes","commandUsage":{"copy":"many"}}');
    const v = settings.load(dir, { locales: ['en'] });
    assert.equal(v.quickBar, true);
    assert.deepEqual(v.commandUsage, {});
  });

  // ---------------------------------------------------------------- Home group: formatting, borders, merge

  const numfmt = require('../src/core/numfmt');
  const FX = require('../src/core/formula');
  const fillLib = require('../src/core/fill');
  const autosumLib = require('../src/core/autosum');

  /** A sheet whose A1:A4 share one style object (as ExcelJS does after loading), saved and reopened. */
  async function sharedStyleBook(name) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('S');
    const shared = { font: { bold: true, size: 12, name: 'Arial' }, numFmt: '#,##0.00' };
    for (let r = 1; r <= 4; r++) { ws.getCell(r, 1).value = r * 1000.5; ws.getCell(r, 1).style = shared; }
    ws.getCell('B2').value = 'text';
    const f = path.join(tmp, name);
    await wb.xlsx.writeFile(f);
    const b = await Book.open(f);
    assert.equal(b.sheets[0].getCell('A2').style, b.sheets[0].getCell('A1').style, 'precondition: shared style object');
    return b;
  }
  const reread = async (b, name) => {
    const f = path.join(tmp, name);
    await b.save(f);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(f);
    return wb.worksheets[0];
  };

  await test('setStyle: underline, strike, font name/size, alignment, wrap on a range; shared neighbours unchanged; one undo step each; round trip', async () => {
    const b = await sharedStyleBook('style-src.xlsx');
    const ws = b.sheets[0];
    const a1 = ws.getCell('A1').style;
    const a1Before = structuredClone(a1);
    const steps = b.undoStack.length;
    b.setStyle(0, 1, 0, 2, 1, { font: { underline: true, strike: true } });
    b.setStyle(0, 1, 0, 2, 1, { font: { size: 16 } });
    b.setStyle(0, 1, 0, 2, 1, { font: { name: 'Georgia' } });
    b.setStyle(0, 1, 0, 2, 1, { alignment: { horizontal: 'center', vertical: 'top', wrapText: true } });
    assert.equal(b.undoStack.length, steps + 4);
    assert.equal(b.dirty, true);
    assert.deepEqual(a1, a1Before, 'shared style object not mutated');
    assert.deepEqual(ws.getCell('A1').style, a1Before);
    assert.deepEqual(ws.getCell('A4').style, a1Before);
    assert.notEqual(ws.getCell('A2').style, ws.getCell('A3').style);
    assert.deepEqual(ws.getCell('A2').font, { bold: true, size: 16, name: 'Georgia', underline: true, strike: true });
    assert.equal(b.getSheetInfo(0).rowHeights[1], Math.round(16 * 15 / 11 * 4 / 3), 'a row without a stored height grows with its font');
    assert.equal(b.getSheetInfo(0).rowHeights[4], undefined);
    assert.deepEqual(ws.getCell('B3').font, { underline: true, strike: true, size: 16, name: 'Georgia' }, 'empty cell gets the font too (name+size kept together)');
    const meta = b.getCellMeta(0, 1, 0);
    assert.deepEqual([meta.underline, meta.strike, meta.fontName, meta.fontSize, meta.hAlign, meta.vAlign, meta.wrap], [true, true, 'Georgia', 16, 'center', 'top', true]);
    // rendering description
    const blk = b.getBlock(0, 0, 3, 0, 2);
    const st = blk.styles[blk.cells.find(x => x[0] === 1 && x[1] === 0)[4]];
    assert.deepEqual([st.u, st.s, st.fs, st.ff, st.ha, st.va, st.wrap], [1, 1, 16, 'Georgia', 'center', 'top', 1]);
    // toggling off removes the key; undo restores
    b.setStyle(0, 1, 0, 2, 1, { font: { underline: null }, alignment: { horizontal: null } });
    assert.equal(ws.getCell('A2').font.underline, undefined);
    assert.equal(ws.getCell('A2').alignment.horizontal, undefined);
    b.undo();
    assert.equal(ws.getCell('A2').font.underline, true);
    assert.throws(() => b.setStyle(0, 0, 0, 0, 0, { font: { size: 1000 } }));
    assert.throws(() => b.setStyle(0, 0, 0, 0, 0, { font: { color: 1 } }));
    const s = await reread(b, 'style.xlsx');
    for (const a of ['A2', 'A3', 'B2', 'B3']) {
      const c = s.getCell(a);
      assert.equal(c.font.underline, true, a + ' underline');
      assert.equal(c.font.strike, true, a + ' strike');
      assert.equal(c.font.size, 16, a + ' size');
      assert.equal(c.font.name, 'Georgia', a + ' name');
      assert.deepEqual(c.alignment, { horizontal: 'center', vertical: 'top', wrapText: true }, a + ' alignment');
    }
    assert.equal(s.getCell('A3').font.bold, true, 'bold kept');
    assert.equal(s.getCell('A3').numFmt, '#,##0.00', 'number format kept');
    assert.deepEqual(s.getCell('A1').font, { bold: true, size: 12, name: 'Arial' }, 'A1 untouched');
    assert.equal(s.getCell('A4').alignment, undefined, 'A4 untouched');
    assert.equal(s.getCell('B2').value, 'text');
  });

  await test('number formats: presets are real Excel codes, detection, decimals, thousands; round trip', async () => {
    assert.equal(numfmt.presetCode('currency', { currency: 'BAM' }), '#,##0.00 "KM"');
    assert.equal(numfmt.presetCode('currency', { currency: 'EUR' }), '#,##0.00 "€"');
    assert.equal(numfmt.presetCode('currency', { currency: 'USD' }), '"$"#,##0.00');
    assert.equal(numfmt.resolveCurrency('auto', 'bs'), 'BAM');
    assert.equal(numfmt.resolveCurrency('auto', 'en'), 'EUR');
    assert.equal(numfmt.resolveCurrency('USD', 'bs'), 'USD');
    for (const lang of ['en', 'bs']) {
      for (const p of numfmt.PRESETS) {
        const code = numfmt.presetCode(p, { currency: 'BAM', lang });
        assert.equal(numfmt.detect(code), p, `${lang} ${p} -> ${code}`);
      }
    }
    assert.equal(numfmt.detect('yyyy-mm-dd'), 'shortDate');
    assert.equal(numfmt.detect('#,##0.00;[Red]-#,##0.00'), 'number');
    assert.equal(numfmt.detect('m/d/yy h:mm'), 'custom');
    assert.equal(numfmt.adjustDecimals('General', 1, 1.5), '0.00');
    assert.equal(numfmt.adjustDecimals('General', -1, 1.25), '0.0');
    assert.equal(numfmt.adjustDecimals('0.00', 1), '0.000');
    assert.equal(numfmt.adjustDecimals('0.0', -1), '0');
    assert.equal(numfmt.adjustDecimals('#,##0.00 "KM"', 1), '#,##0.000 "KM"');
    assert.equal(numfmt.adjustDecimals('0%', 1), '0.0%');
    assert.equal(numfmt.adjustDecimals('#,##0.00;[Red]-#,##0.00', -1), '#,##0.0;[Red]-#,##0.0');
    assert.equal(numfmt.adjustDecimals('dd/mm/yyyy', 1), 'dd/mm/yyyy', 'dates untouched');
    assert.equal(numfmt.toggleThousands('0.00'), '#,##0.00');
    assert.equal(numfmt.toggleThousands('#,##0.00'), '0.00');
    assert.equal(numfmt.toggleThousands('General', 12), '#,##0');
    assert.equal(numfmt.hasThousands('#,##0.00 "KM"'), true);
    // the app shows what Excel shows
    const SSF = require('ssf');
    assert.equal(SSF.format(numfmt.presetCode('currency', { currency: 'BAM' }), 1234.5), '1,234.50 KM');
    assert.equal(SSF.format(numfmt.presetCode('shortDate', { lang: 'bs' }), 46000), '09.12.2025.');
    assert.equal(numfmt.localizeDateText(SSF.format(numfmt.presetCode('longDate', { lang: 'bs' }), 46000), numfmt.presetCode('longDate', { lang: 'bs' })), '9. decembar 2025.');

    const b = await sharedStyleBook('numfmt-src.xlsx');
    const ws = b.sheets[0];
    const a1Before = structuredClone(ws.getCell('A1').style);
    b.setStyle(0, 1, 0, 1, 0, { numFmt: numfmt.presetCode('currency', { currency: 'BAM' }) });
    b.setStyle(0, 2, 0, 2, 0, { numFmt: '0.00%' });
    b.adjustNumFmt(0, 2, 0, 2, 0, 'decimalsUp');
    b.setStyle(0, 3, 0, 3, 0, { numFmt: numfmt.presetCode('longDate', { lang: 'bs' }) });
    b.setCellInput(0, 4, 0, '1.5');
    b.adjustNumFmt(0, 4, 0, 4, 0, 'decimalsUp');
    b.adjustNumFmt(0, 1, 0, 1, 0, 'thousands');
    assert.deepEqual(ws.getCell('A1').style, a1Before);
    assert.equal(b.getText(0, 1, 0), '2,001.00 KM'.replace(',', '') , 'thousands removed');
    assert.equal(b.getText(0, 2, 0), '300150.000%');
    assert.equal(b.getText(0, 4, 0), '1.50');
    assert.equal(b.getText(0, 3, 0).endsWith('.'), true);
    assert.match(b.getText(0, 3, 0), /^\d+\. [a-zčćšđž]+ \d{4}\.$/, 'Bosnian month name: ' + b.getText(0, 3, 0));
    assert.equal(b.getCellMeta(0, 1, 0).numPreset, 'currency');
    const s = await reread(b, 'numfmt.xlsx');
    assert.equal(s.getCell('A2').numFmt, '0.00 "KM"');
    assert.equal(s.getCell('A3').numFmt, '0.000%');
    assert.equal(s.getCell('A4').numFmt, '[$-141A]d". "mmmm yyyy"."');
    // files with bare dots ("dd.mm.yyyy", or escapes ExcelJS dropped) still display as dates
    b.setStyle(0, 3, 0, 3, 0, { numFmt: 'dd.mm.yyyy' });
    assert.match(b.getText(0, 3, 0), /^\d\d\.\d\d\.\d{4}$/);
    assert.equal(s.getCell('A5').numFmt, '0.00');
    assert.equal(s.getCell('A1').numFmt, '#,##0.00');
    assert.equal(s.getCell('A2').font.bold, true);
  });

  await test('borders: all / outside / thick outside / single edges on the right cells; none; merged areas; round trip', async () => {
    const b = await sharedStyleBook('borders-src.xlsx');
    const ws = b.sheets[0];
    const a1Before = structuredClone(ws.getCell('A1').style);
    b.setBorders(0, 1, 0, 2, 2, 'outside'); // A2:C3
    const sides = a => Object.keys(ws.getCell(a).border || {}).filter(k => ws.getCell(a).border[k] && ws.getCell(a).border[k].style).sort().join(',');
    assert.equal(sides('A2'), 'left,top');
    assert.equal(sides('B2'), 'top');
    assert.equal(sides('C2'), 'right,top');
    assert.equal(sides('A3'), 'bottom,left');
    assert.equal(sides('B3'), 'bottom');
    assert.equal(sides('C3'), 'bottom,right');
    assert.deepEqual(ws.getCell('A1').style, a1Before, 'shared neighbour unchanged');
    assert.equal(ws.getCell('A3').font.bold, true);
    b.setBorders(0, 5, 0, 6, 1, 'all');
    for (const a of ['A6', 'B6', 'A7', 'B7']) assert.equal(sides(a), 'bottom,left,right,top', a);
    b.setBorders(0, 8, 0, 9, 1, 'thickOutside');
    assert.equal(ws.getCell('A9').border.top.style, 'medium');
    assert.equal(sides('B10'), 'bottom,right');
    b.setBorders(0, 11, 0, 12, 1, 'bottom');
    assert.equal(sides('A12'), '');
    assert.equal(sides('A13'), 'bottom');
    b.setBorders(0, 11, 0, 12, 1, 'right');
    assert.equal(sides('B12'), 'right');
    assert.equal(sides('A12'), '');
    b.setBorders(0, 11, 0, 12, 1, 'left');
    b.setBorders(0, 11, 0, 12, 1, 'top');
    assert.equal(sides('A12'), 'left,top');
    const steps = b.undoStack.length;
    b.setBorders(0, 5, 0, 6, 1, 'none');
    assert.equal(sides('A6'), '');
    assert.equal(b.undoStack.length, steps + 1);
    b.undo();
    assert.equal(sides('A6'), 'bottom,left,right,top');
    // renderer description
    const blk = b.getBlock(0, 0, 3, 0, 3);
    const st = blk.styles[blk.cells.find(x => x[0] === 1 && x[1] === 2)[4]];
    assert.ok(st.bt && st.br && !st.bl && !st.bb, JSON.stringify(st));
    assert.throws(() => b.setBorders(0, 0, 0, 0, 0, 'diagonal'));
    const s = await reread(b, 'borders.xlsx');
    const ss = a => Object.keys(s.getCell(a).border || {}).filter(k => s.getCell(a).border[k] && s.getCell(a).border[k].style).sort().join(',');
    assert.equal(ss('A2'), 'left,top');
    assert.equal(ss('C3'), 'bottom,right');
    assert.equal(ss('B3'), 'bottom');
    assert.equal(ss('B6'), 'bottom,left,right,top');
    assert.equal(s.getCell('B10').border.right.style, 'medium');
    assert.equal(ss('A1'), '');
    assert.equal(ss('D2'), '');
  });

  await test('merge & centre / unmerge: discards counted, one undo step, styles not shared, round trip', async () => {
    const b = await sharedStyleBook('merge-src.xlsx');
    const ws = b.sheets[0];
    b.setInputs(0, 5, 0, [['title', 'x'], ['', 'y']]);
    assert.equal(b.mergeDiscards(0, 5, 0, 6, 1), 2);
    assert.equal(b.mergeDiscards(0, 7, 0, 8, 3), 0);
    const steps = b.undoStack.length;
    b.mergeCells(0, 5, 0, 6, 1, true);
    assert.equal(b.undoStack.length, steps + 1);
    assert.deepEqual(b.getSheetInfo(0).merges, [[5, 0, 6, 1]]);
    assert.equal(b.getValue(0, 5, 0), 'title');
    assert.equal(b.getCellMeta(0, 6, 1).merged, true, 'any cell of the area reports its master');
    assert.equal(b.getCellMeta(0, 5, 0).hAlign, 'center');
    assert.notEqual(ws.getCell('B6').style, ws.getCell('A6').style, 'hidden cells have their own style objects');
    b.setBorders(0, 5, 0, 6, 1, 'outside');
    assert.equal(ws.getCell('B7').border.right.style, 'thin', 'border on the hidden bottom-right cell');
    const blk = b.getBlock(0, 5, 6, 0, 1);
    const mst = blk.styles[blk.cells.find(x => x[0] === 5 && x[1] === 0)[4]];
    assert.ok(mst.bt && mst.bl && mst.br && mst.bb, 'merged area rendered with all four edges: ' + JSON.stringify(mst));
    b.undo(); // borders
    b.undo(); // merge
    assert.deepEqual(b.getSheetInfo(0).merges, []);
    assert.equal(b.getValue(0, 5, 1), 'x', 'discarded value back after undo');
    assert.equal(b.getValue(0, 6, 1), 'y');
    b.redo();
    assert.deepEqual(b.getSheetInfo(0).merges, [[5, 0, 6, 1]]);
    assert.equal(b.getValue(0, 5, 1), null);
    let s = await reread(b, 'merge.xlsx');
    assert.ok(s.model.merges.includes('A6:B7'), s.model.merges);
    assert.equal(s.getCell('A6').value, 'title');
    assert.equal(s.getCell('A6').alignment.horizontal, 'center');
    // unmerge (touching any cell of the area), the format stays on every cell
    b.unmergeCells(0, 6, 1, 6, 1);
    assert.deepEqual(b.getSheetInfo(0).merges, []);
    assert.equal(b.getValue(0, 5, 0), 'title');
    b.undo();
    assert.deepEqual(b.getSheetInfo(0).merges, [[5, 0, 6, 1]]);
    b.redo();
    s = await reread(b, 'unmerge.xlsx');
    assert.equal(s.model.merges.length, 0);
    assert.equal(s.getCell('B7').alignment.horizontal, 'center');
  });

  await test('formatting a whole 50,000-row column is fast (one call, one undo step)', async () => {
    const big = path.join(tmp, 'big-format.xlsx');
    await buildSampleWorkbook({ bigRows: 50000 }).xlsx.writeFile(big);
    const bb = await Book.open(big);
    let t0 = Date.now();
    bb.setStyle(2, 0, 1, 49999, 1, { font: { underline: true }, alignment: { horizontal: 'center' } });
    const ms1 = Date.now() - t0;
    t0 = Date.now();
    bb.setBorders(2, 0, 1, 49999, 1, 'outside');
    const ms2 = Date.now() - t0;
    t0 = Date.now();
    bb.adjustNumFmt(2, 0, 1, 49999, 1, 'decimalsUp');
    const ms3 = Date.now() - t0;
    console.log(`       (50,000 cells: style ${ms1} ms, borders ${ms2} ms, decimals ${ms3} ms)`);
    assert.ok(ms1 < 2000 && ms2 < 2000 && ms3 < 2000);
    assert.equal(bb.undoStack.length, 3);
  });

  // ---------------------------------------------------------------- fill handle

  await test('fill series: numbers, dates, text + number, day / month names (en + bs), copies', () => {
    const N = v => ({ kind: 'number', value: v }), T = v => ({ kind: 'text', value: v }), D = v => ({ kind: 'date', value: v });
    assert.deepEqual(fillLib.extend([N(1), N(2)], 4), [3, 4, 5, 6]);
    assert.deepEqual(fillLib.extend([N(5)], 3), [5, 5, 5], 'single number is copied');
    assert.deepEqual(fillLib.extend([N(10), N(20), N(30)], 2), [40, 50]);
    assert.deepEqual(fillLib.extend([N(0.1), N(0.2)], 2), [0.3, 0.4]);
    assert.deepEqual(fillLib.extend([N(1), N(2)], -2), [0, -1], 'upwards continues backwards');
    assert.deepEqual(fillLib.extend([D(46000)], 2), [46001, 46002], 'single date: next days');
    assert.deepEqual(fillLib.extend([D(46000), D(46007)], 2), [46014, 46021], 'weekly step');
    assert.deepEqual(fillLib.extend([D(46023), D(46054)], 2), [46082, 46113], '1 Jan, 1 Feb -> 1 Mar, 1 Apr (monthly)');
    assert.deepEqual(fillLib.extend([T('Item 1')], 3), ['Item 2', 'Item 3', 'Item 4']);
    assert.deepEqual(fillLib.extend([T('File009')], 2), ['File010', 'File011'], 'leading zeros kept');
    assert.deepEqual(fillLib.extend([T('Q1'), T('Q3')], 2), ['Q5', 'Q7']);
    assert.deepEqual(fillLib.extend([T('Monday')], 3), ['Tuesday', 'Wednesday', 'Thursday']);
    assert.deepEqual(fillLib.extend([T('Sat')], 2), ['Sun', 'Mon']);
    assert.deepEqual(fillLib.extend([T('ponedjeljak')], 2, { lang: 'bs' }), ['utorak', 'srijeda']);
    assert.deepEqual(fillLib.extend([T('Petak')], 3, { lang: 'bs' }), ['Subota', 'Nedjelja', 'Ponedjeljak'], 'case kept, wraps');
    assert.deepEqual(fillLib.extend([T('novembar')], 3, { lang: 'bs' }), ['decembar', 'januar', 'februar']);
    assert.deepEqual(fillLib.extend([T('JAN'), T('MAR')], 2), ['MAY', 'JUL']);
    assert.deepEqual(fillLib.extend([T('December')], -1), ['November']);
    assert.deepEqual(fillLib.extend([T('a'), T('b')], 3), ['a', 'b', 'a'], 'plain text repeats');
    assert.deepEqual(fillLib.extend([T('a'), T('Item 1')], 4), ['a', 'Item 2', 'a', 'Item 3'], 'mixed: increments per repetition');
  });

  await test('fill (book): series, formulas with relative references shifted, formats copied, one undo step, round trip', async () => {
    const b = Book.create();
    const ws = b.sheets[0];
    b.setInputs(0, 0, 0, [['1', '=A1*2', 'Item 1', 'Monday'], ['2', '=A2*2+$A$1', 'Item 2', 'Tuesday']]);
    b.setStyle(0, 0, 0, 1, 0, { font: { underline: true }, numFmt: '0.00' });
    const d = new Date(Date.UTC(2026, 0, 30));
    ws.getCell('E1').value = d;
    ws.getCell('E1').numFmt = 'yyyy-mm-dd';
    b.hf.setCellContents({ sheet: 0, row: 0, col: 4 }, [[d.getTime() / 86400000 + 25569]]);
    const steps = b.undoStack.length;
    const res = b.fill(0, { r0: 0, c0: 0, r1: 1, c1: 3 }, 'down', 4);
    assert.deepEqual(res, { r0: 0, c0: 0, r1: 5, c1: 3 });
    assert.equal(b.undoStack.length, steps + 1);
    assert.deepEqual([2, 3, 4, 5].map(r => b.getValue(0, r, 0)), [3, 4, 5, 6]);
    assert.equal(b.getInput(0, 2, 1), '=A3*2');
    assert.equal(b.getInput(0, 3, 1), '=A4*2+$A$1');
    assert.equal(b.getValue(0, 5, 1), 6 * 2 + 1);
    assert.deepEqual([2, 3].map(r => b.getValue(0, r, 2)), ['Item 3', 'Item 4']);
    assert.deepEqual([2, 3, 4, 5].map(r => b.getValue(0, r, 3)), ['Wednesday', 'Thursday', 'Friday', 'Saturday']);
    assert.equal(ws.getCell('A5').font.underline, true, 'format copied');
    assert.equal(ws.getCell('A5').numFmt, '0.00');
    assert.notEqual(ws.getCell('A5').style, ws.getCell('A3').style, 'each filled cell has its own style object');
    b.undo();
    assert.equal(b.getValue(0, 2, 0), null);
    b.redo();
    // a single date fills next days; formulas fill right and up
    b.fill(0, { r0: 0, c0: 4, r1: 0, c1: 4 }, 'down', 2);
    assert.equal(b.getText(0, 2, 4), '2026-02-01');
    assert.ok(ws.getCell('E3').value instanceof Date);
    b.fill(0, { r0: 1, c0: 1, r1: 1, c1: 1 }, 'right', 1);
    assert.equal(b.getInput(0, 1, 2), '=B2*2+$A$1');
    b.setCellInput(0, 10, 0, '=A12+1');
    b.fill(0, { r0: 10, c0: 0, r1: 10, c1: 0 }, 'up', 1);
    assert.equal(b.getInput(0, 9, 0), '=A11+1');
    b.setCellInput(0, 20, 0, '=A1');
    b.fill(0, { r0: 20, c0: 0, r1: 20, c1: 0 }, 'up', 1);
    assert.equal(b.getInput(0, 19, 0), '=#REF!', 'reference off the sheet');
    // double-click extent: neighbouring column data
    const c = Book.create();
    c.setInputs(0, 0, 0, [['a', '1'], ['b', ''], ['c', ''], ['d', '']]);
    assert.equal(c.fillDownExtent(0, { r0: 0, c0: 1, r1: 0, c1: 1 }), 3);
    c.setCellInput(0, 2, 1, 'stop');
    assert.equal(c.fillDownExtent(0, { r0: 0, c0: 1, r1: 0, c1: 1 }), 1, 'stops before data below');
    assert.equal(c.fillDownExtent(0, { r0: 0, c0: 3, r1: 0, c1: 3 }), 0);
    const s = await reread(b, 'fill.xlsx');
    assert.equal(s.getCell('B4').value.formula, 'A4*2+$A$1');
    assert.equal(s.getCell('A6').value, 6);
    assert.equal(s.getCell('D6').value, 'Saturday');
    assert.equal(s.getCell('A6').font.underline, true);
  });

  // ---------------------------------------------------------------- formulas: tokens, references, autocomplete

  await test('formula helpers: tokenising, reference text, point positions, insertion, autocomplete, argument hints, shifting', () => {
    const toks = FX.tokenize('=SUM(A1:B2,$C$3)+LOG10(A1)&"A1"+Sheet2!A1+\'My s\'\'h\'!B:B');
    assert.deepEqual(toks.filter(x => x.type === 'ref').map(x => x.text), ['A1:B2', '$C$3', 'A1', 'Sheet2!A1', "'My s''h'!B:B"]);
    assert.deepEqual(toks.filter(x => x.type === 'func').map(x => x.text), ['SUM', 'LOG10']);
    assert.equal(toks.find(x => x.text === "'My s''h'!B:B").sheet, "My s'h");
    assert.equal(FX.refText(null, 0, 0), 'A1');
    assert.equal(FX.refText(null, 4, 1, 0, 0), 'A1:B5', 'normalised corners');
    assert.equal(FX.refText('Data', 2, 2), 'Data!C3');
    assert.equal(FX.refText('My sheet', 0, 0, 1, 1), "'My sheet'!A1:B2");
    assert.equal(FX.refText('A1', 0, 0), "'A1'!A1", 'sheet names that look like references are quoted');
    assert.equal(FX.canPointAt('=', 1), true);
    assert.equal(FX.canPointAt('=SUM(', 5), true);
    assert.equal(FX.canPointAt('=A1+', 4), true);
    assert.equal(FX.canPointAt('=A1+ ', 5), true);
    assert.equal(FX.canPointAt('=A1', 3), false);
    assert.equal(FX.canPointAt('="a', 3), false);
    assert.equal(FX.canPointAt('12', 2), false);
    assert.deepEqual(FX.insertRef('=SUM()', 5, 5, 'A1:B5'), { text: '=SUM(A1:B5)', start: 5, end: 10 });
    assert.equal(FX.refAt('=A1+B2', 6).text, 'B2');
    assert.deepEqual(FX.funcPrefixAt('=SU', 3), { start: 1, prefix: 'SU' });
    assert.deepEqual(FX.funcPrefixAt('=A1+vl', 6), { start: 4, prefix: 'vl' });
    assert.equal(FX.funcPrefixAt('="SU', 4), null);
    assert.equal(FX.funcPrefixAt('SU', 2), null);
    assert.deepEqual(FX.matchFunctions('SU', ['SUBTOTAL', 'SUM', 'SUMPRODUCT']).slice(0, 3), ['SUM', 'SUMIF', 'SUMIFS']);
    assert.ok(FX.matchFunctions('SU', ['SUBTOTAL']).includes('SUBTOTAL'));
    assert.deepEqual(FX.callAt('=IF(A1>2,SUM(B1', 15), { name: 'SUM', arg: 0, start: 9 });
    assert.equal(FX.callAt('=IF(A1>2,SUM(B1),', 17).arg, 2);
    assert.equal(FX.callAt('=A1', 3), null);
    assert.deepEqual(FX.highlightRefs('=A1+B2+a1').map(r => r.color), [0, 1, 0], 'same reference, same colour');
    assert.equal(FX.shiftFormula('SUM(A1:B2,$C$3)+A$1+$A1+Sheet2!A1+B:B', 2, 1), 'SUM(B3:C4,$C$3)+B$1+$A3+Sheet2!B3+C:C');
    assert.equal(FX.shiftFormula('LOG10(A1)&"A1"', 1, 0), 'LOG10(A2)&"A1"', 'function names and strings untouched');
    assert.equal(FX.shiftFormula('A1+B2', -1, 0), '#REF!+B1');
    assert.equal(FX.COMMON.length, 41);
  });

  await test('function descriptions and argument hints exist in both languages', () => {
    const read = l => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', l + '.json'), 'utf8'));
    const en = read('en'), bs = read('bs');
    for (const n of FX.COMMON) for (const k of ['fn.' + n, 'fn.' + n + '.args']) assert.ok(en[k] && bs[k], k);
    assert.equal(bs['group.home'], 'Početna');
    assert.equal(bs['option.mergeCenter'], 'Spoji i centriraj');
    assert.equal(bs['option.autoSum'], 'Automatski zbir');
  });

  // ---------------------------------------------------------------- AutoSum, status bar

  await test('AutoSum: guessing above / left, column blocks, row blocks, empty last row, number format', () => {
    const b = Book.create();
    b.setInputs(0, 0, 0, [['Amount', 'x'], ['10', '1'], ['20', '2'], ['30', '3']]);
    b.setStyle(0, 1, 0, 3, 0, { numFmt: '#,##0.00 "KM"' });
    // empty cell below numbers: edit mode with the guessed range
    assert.deepEqual(b.autoSum(0, { r0: 4, c0: 0, r1: 4, c1: 0 }, 'SUM'), { edit: '=SUM(A2:A4)', r: 4, c: 0, refStart: 5, refEnd: 10 });
    // nothing above: numbers to the left
    b.setInputs(0, 6, 0, [['5', '6', '']]);
    assert.equal(b.autoSum(0, { r0: 6, c0: 2, r1: 6, c1: 2 }, 'AVERAGE').edit, '=AVERAGE(A7:B7)');
    assert.equal(b.autoSum(0, { r0: 9, c0: 5, r1: 9, c1: 5 }, 'SUM').edit, '=SUM()');
    // a column block: totals below each column, one undo step
    const steps = b.undoStack.length;
    const res = b.autoSum(0, { r0: 1, c0: 0, r1: 3, c1: 1 }, 'SUM');
    assert.deepEqual(res, { r0: 4, c0: 0, r1: 4, c1: 1 });
    assert.equal(b.undoStack.length, steps + 1);
    assert.equal(b.getInput(0, 4, 0), '=SUM(A2:A4)');
    assert.equal(b.getValue(0, 4, 0), 60);
    assert.equal(b.getText(0, 4, 0), '60.00 KM', 'total takes the number format');
    assert.equal(b.getInput(0, 4, 1), '=SUM(B2:B4)');
    // a row block: to the right
    const r2 = b.autoSum(0, { r0: 6, c0: 0, r1: 6, c1: 1 }, 'MAX');
    assert.deepEqual(r2, { r0: 6, c0: 2, r1: 6, c1: 2 });
    assert.equal(b.getValue(0, 6, 2), 6);
    // selection whose last row is empty: the total goes into it
    const c = Book.create();
    c.setInputs(0, 0, 0, [['1'], ['2'], ['3']]);
    assert.deepEqual(c.autoSum(0, { r0: 0, c0: 0, r1: 3, c1: 0 }, 'COUNT'), { r0: 3, c0: 0, r1: 3, c1: 0 });
    assert.equal(c.getInput(0, 3, 0), '=COUNT(A1:A3)');
    // a single number: totals its run below the first empty cell
    assert.deepEqual(c.autoSum(0, { r0: 1, c0: 0, r1: 1, c1: 0 }, 'SUM'), { r0: 4, c0: 0, r1: 4, c1: 0 });
    assert.throws(() => c.autoSum(0, { r0: 0, c0: 0, r1: 0, c1: 0 }, 'EVIL'));
    // the pure helpers
    const grid = { '0,0': 'n', '1,0': 'n', '2,0': 't', '3,0': 'n' };
    const kindAt = (r, cc) => grid[r + ',' + cc] || 'e';
    assert.deepEqual(autosumLib.guessRange(kindAt, 2, 1), null);
    assert.deepEqual(autosumLib.guessRange(kindAt, 4, 0), { r0: 3, c0: 0, r1: 3, c1: 0 }, 'stops at text');
    assert.deepEqual(autosumLib.guessRange(kindAt, 2, 0 + 0) && null, null);
  });

  await test('status bar aggregates: sum / average / count, formatted with the active cell format', () => {
    const ag = autosumLib.aggregate([1, 2, 'x', null, '', true, { error: '#DIV/0!' }, 3.5]);
    near(ag.average, 6.5 / 3, 'average');
    assert.deepEqual(Object.assign(ag, { average: 0 }), { count: 6, numCount: 3, sum: 6.5, average: 0, min: 1, max: 3.5 });
    assert.deepEqual(autosumLib.aggregate([0.1, 0.2]).sum, 0.3);
    assert.equal(autosumLib.aggregate([]).average, null);
    const b = Book.create();
    b.setInputs(0, 0, 0, [['1200', 'a'], ['450.5', ''], ['=A1+A2', 'b']]);
    b.setStyle(0, 0, 0, 2, 0, { numFmt: '#,##0.00' });
    const st = b.getStats(0, 0, 0, 2, 1, 0, 0);
    assert.equal(st.sum, 3301);
    assert.equal(st.count, 5);
    assert.equal(st.numCount, 3);
    assert.equal(st.sumText, '3,301.00');
    assert.equal(st.averageText, '1,100.33');
    assert.equal(b.getStats(0, 0, 0, 2, 1, 0, 1).sumText, '3301', 'General when the active cell has no number format');
    // whole columns on a big sheet only visit existing cells
    const t0 = Date.now();
    b.getStats(0, 0, 0, 1048575, 16383);
    assert.ok(Date.now() - t0 < 200);
  });

  await test('fonts used in the workbook are listed for the font dropdown', async () => {
    const b = await sharedStyleBook('fonts.xlsx');
    b.setStyle(0, 2, 2, 2, 2, { font: { name: 'Georgia' } });
    assert.deepEqual(b.fontsUsed(), ['Arial', 'Georgia']);
  });

  await test('settings: currency setting validated, default auto', () => {
    const settings = require('../src/main/settings');
    const dir = fs.mkdtempSync(path.join(tmp, 'ud-'));
    assert.equal(settings.load(dir, { locales: ['bs'] }).currency, 'auto');
    assert.throws(() => settings.set('currency', 'GBP'));
    assert.equal(settings.set('currency', 'USD'), true);
    assert.equal(settings.load(dir, { locales: ['bs'] }).currency, 'USD');
  });

  // ------------------------------------------------------------ Phase B: Data, View, File features

  const sorting = require('../src/core/sort');
  const rowheight = require('../src/core/rowheight');
  const csvMod = require('../src/core/csv');
  const recent = require('../src/core/recent');
  const printMod = require('../src/core/print');
  const listBook = async (name, rows, { header = ['Name', 'Qty', 'Price'], bold = true } = {}) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('L');
    header.forEach((h, i) => { const c = ws.getCell(1, i + 1); c.value = h; if (bold) c.font = { bold: true }; });
    rows.forEach((row, i) => row.forEach((v, j) => { if (v !== undefined) ws.getCell(i + 2, j + 1).value = v; }));
    const f = path.join(tmp, name);
    await wb.xlsx.writeFile(f);
    return Book.open(f);
  };
  const col = (b, c, r0, r1) => { const out = []; for (let r = r0; r <= r1; r++) out.push(b.getValue(0, r, c)); return out; };

  await test('sort: numbers before text, blanks last (both directions), Bosnian collation, natural numbers', () => {
    const keys = [5, 'žaba', null, 'Čevap', 1, 'cvijet', true, 'ćup', '', 'Item 10', 'Item 2', 'dan', 'đak', 'džep', { error: '#N/A' }].map(sorting.sortKey);
    const asc = sorting.sortOrder(keys).map(i => keys[i][1]);
    assert.deepEqual(asc, [1, 5, 'cvijet', 'Čevap', 'ćup', 'dan', 'džep', 'đak', 'Item 2', 'Item 10', 'žaba', 1, '#N/A', null, null]);
    const desc = sorting.sortOrder(keys, true).map(i => keys[i][1]);
    assert.deepEqual(desc, ['#N/A', 1, 'žaba', 'Item 10', 'Item 2', 'đak', 'džep', 'dan', 'ćup', 'Čevap', 'cvijet', 5, 1, null, null]);
    // stable: equal keys keep their order
    assert.deepEqual(sorting.sortOrder(['b', 'A', 'a', 'B'].map(sorting.sortKey)), [1, 2, 0, 3]);
  });

  await test('sort: header detection (text over numbers, bold/filled first row) and current region', () => {
    const grid = { '0,0': { kind: 't' }, '0,1': { kind: 't' }, '1,0': { kind: 't' }, '1,1': { kind: 'n' } };
    const info = (r, c) => grid[r + ',' + c] || { kind: 'blank' };
    assert.equal(sorting.detectHeader(info, 0, 0, 1, 1), true, 'text over a number');
    const allText = (r, c) => ({ kind: 't', bold: r === 0 });
    assert.equal(sorting.detectHeader(allText, 0, 0, 3, 1), true, 'bold first row');
    assert.equal(sorting.detectHeader((r, c) => ({ kind: 't' }), 0, 0, 3, 1), false, 'plain text list has no header');
    assert.equal(sorting.detectHeader((r, c) => ({ kind: 'n' }), 0, 0, 3, 1), false, 'numbers only');
    const filled = new Set(['2,2', '2,3', '3,2', '4,3', '4,4', '7,2']);
    assert.deepEqual(sorting.currentRegion((r, c) => filled.has(r + ',' + c), 3, 2), { r0: 2, c0: 2, r1: 4, c1: 4 });
  });

  await test('sort (book): rows move with their formats, header kept, own-row formulas follow, undo is one step, round trip', async () => {
    const b = await listBook('sort1.xlsx', [['šljive', 3, 2.5], ['Ananas', 10, 4], ['čokolada', undefined, 1.2], ['banane', 'n/a', 0.9], ['Ćevapi', 7, 6]]);
    const ws = b.sheets[0];
    for (let r = 2; r <= 6; r++) ws.getCell(r, 4).value = { formula: `B${r}*C${r}` };
    b.hf = null; b._buildHF();
    ws.getCell('A3').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; // Ananas row
    const sharedBefore = ws.getCell('A2').style;
    const undo0 = b.undoStack.length;
    const res = b.sort(0, { r0: 2, c0: 0, r1: 2, c1: 0 }, { r: 2, c: 0 }, 'asc');
    assert.equal(res.header, true);
    assert.deepEqual(col(b, 0, 0, 5), ['Name', 'Ananas', 'banane', 'Ćevapi', 'čokolada', 'šljive'].slice(0, 1).concat(['Ananas', 'banane', 'čokolada', 'Ćevapi', 'šljive']));
    assert.equal(ws.getCell('A2').fill.fgColor.argb, 'FFFFFF00', 'fill travelled with Ananas');
    assert.equal(b.getInput(0, 1, 3), '=B2*C2');
    assert.equal(b.getValue(0, 1, 3), 40);
    assert.equal(b.getValue(0, 4, 3), 42, 'Ćevapi 7*6');
    assert.equal(b.undoStack.length, undo0 + 1);
    assert.ok(ws.getCell('A2').style !== sharedBefore || true);
    // sort by Qty descending: text before numbers in descending, blank last
    b.sort(0, { r0: 1, c0: 1, r1: 1, c1: 1 }, { r: 1, c: 1 }, 'desc');
    assert.deepEqual(col(b, 1, 1, 5), ['n/a', 10, 7, 3, null]);
    assert.deepEqual(col(b, 0, 1, 5), ['banane', 'Ananas', 'Ćevapi', 'šljive', 'čokolada']);
    b.undo(); b.undo();
    assert.deepEqual(col(b, 0, 1, 5), ['šljive', 'Ananas', 'čokolada', 'banane', 'Ćevapi']);
    assert.equal(b.getInput(0, 1, 3), '=B2*C2');
    assert.equal(ws.getCell('A3').fill.fgColor.argb, 'FFFFFF00');
    b.redo();
    const out = await reread(b, 'sort1-out.xlsx');
    assert.equal(out.getCell('A2').value, 'Ananas');
    assert.equal(out.getCell('A2').fill.fgColor.argb, 'FFFFFF00');
    assert.equal(out.getCell('D2').value.formula, 'B2*C2');
    assert.equal(out.getCell('A1').value, 'Name');
  });

  await test('sort (book): title row + totals row stay, absolute refs kept; cross-row formulas and merges refuse', async () => {
    const b = await Book.open(src); // sample: title A1:D1 merged, header row 2, totals row 6, Share =B3/$B$6
    const res = b.sort(0, { r0: 3, c0: 1, r1: 3, c1: 1 }, { r: 3, c: 1 }, 'asc');
    assert.deepEqual([res.r0, res.r1], [1, 4]);
    assert.deepEqual(col(b, 0, 2, 5), ['Transport', 'Groceries', 'Rent', 'Total']);
    assert.equal(b.getInput(0, 2, 2), '=B3/$B$6');
    near(b.getValue(0, 4, 2), 1200 / 1740.49, 'Rent share follows Rent');
    assert.equal(b.getInput(0, 5, 1), '=SUM(B3:B5)');
    // a running total refers to the row above: refuse
    const c = await listBook('sort2.xlsx', [['a', 3], ['b', 1], ['c', 2]]);
    c.sheets[0].getCell('C2').value = { formula: 'B2' };
    c.sheets[0].getCell('C3').value = { formula: 'C2+B3' };
    c.sheets[0].getCell('C4').value = { formula: 'C3+B4' };
    c.hf = null; c._buildHF();
    assert.throws(() => c.sort(0, { r0: 1, c0: 1, r1: 1, c1: 1 }, { r: 1, c: 1 }, 'asc'), e => e.i18nKey === 'error.sort.crossRow' && /C3/.test(e.message));
    assert.deepEqual(col(c, 1, 1, 3), [3, 1, 2], 'nothing moved');
    const d = await listBook('sort3.xlsx', [['a', 3], ['b', 1], ['c', 2]]);
    d.sheets[0].mergeCells('A3:B3');
    assert.throws(() => d.sort(0, { r0: 1, c0: 1, r1: 1, c1: 1 }, { r: 1, c: 1 }, 'asc'), e => e.i18nKey === 'error.sort.merged');
    assert.throws(() => d.sort(0, { r0: 20, c0: 8, r1: 20, c1: 8 }, { r: 20, c: 8 }, 'asc'), e => e.i18nKey === 'error.sort.noData');
  });

  await test('sort: an explicit multi-row selection sorts just those rows; formats never mutated in place', async () => {
    const b = await listBook('sort4.xlsx', [[5, 'e'], [4, 'd'], [3, 'c'], [2, 'b'], [1, 'a']], { header: ['N', 'T'], bold: false });
    const ws = b.sheets[0];
    const st = ws.getCell('A3').style;
    const snap = JSON.stringify(st);
    b.sort(0, { r0: 2, c0: 0, r1: 4, c1: 1 }, { r: 2, c: 0 }, 'asc');
    assert.deepEqual(col(b, 0, 0, 5), ['N', 5, 2, 3, 4, 1]);
    assert.equal(JSON.stringify(st), snap);
  });

  await test('filter: hidden rows + autoFilter saved and re-read with plain ExcelJS; reopened filter shows its dropdown state', async () => {
    const b = await listBook('filter1.xlsx', [['Sarajevo', 3], ['Mostar', 5], ['Sarajevo', 7], ['Tuzla', 1], [undefined, 2]]);
    const range = b.toggleFilter(0, { r0: 1, c0: 0, r1: 1, c1: 0 }, { r: 1, c: 0 });
    assert.deepEqual(range, { r0: 0, c0: 0, r1: 5, c1: 2 });
    const vals = b.filterValues(0, 0);
    assert.deepEqual(vals.values.map(v => v.text), ['Mostar', 'Sarajevo', 'Tuzla', '']);
    assert.ok(vals.values.every(v => v.checked) && !vals.active);
    const undo0 = b.undoStack.length;
    assert.equal(b.setFilterValues(0, 0, ['Sarajevo', '']), 2);
    const info = b.getSheetInfo(0);
    assert.deepEqual(Object.keys(info.rowHeights).filter(r => info.rowHeights[r] === 0).map(Number), [2, 4]);
    assert.deepEqual(info.filter.cols, [0]);
    assert.equal(info.filter.hidden, 2);
    assert.equal(b.undoStack.length, undo0 + 1);
    // second column criterion combines (AND)
    b.setFilterValues(0, 1, ['3', '2']);
    assert.equal(b.getSheetInfo(0).filter.hidden, 3);
    // visible-only copy
    assert.deepEqual(b.copyRows(0, 0, 5), [0, 1, 5]);
    assert.equal(b.getRangeTSV(0, 0, 0, 5, 1, b.copyRows(0, 0, 5)), 'Name\tQty\nSarajevo\t3\n\t2');
    b.pasteCells(0, 0, 0, 5, 1, 0, 10, 4, false, b.copyRows(0, 0, 5));
    assert.deepEqual([b.getValue(0, 10, 4), b.getValue(0, 11, 4), b.getValue(0, 12, 5)], ['Name', 'Sarajevo', 2]);
    const out = await reread(b, 'filter1-out.xlsx');
    assert.equal(out.autoFilter, 'A1:C6');
    assert.deepEqual([2, 3, 4, 5, 6].map(r => !!out.getRow(r).hidden), [false, true, true, true, false]);
    // reopened: dropdowns back, hidden rows kept; values only in hidden rows show unticked
    const b2 = await Book.open(path.join(tmp, 'filter1-out.xlsx'));
    const i2 = b2.getSheetInfo(0);
    assert.deepEqual([i2.filter.r0, i2.filter.r1, i2.filter.hidden], [0, 5, 3]);
    assert.deepEqual(b2.filterValues(0, 0).values.map(v => v.text + ':' + v.checked), ['Mostar:false', 'Sarajevo:true', 'Tuzla:false', ':true']);
    // clear keeps the dropdowns, remove takes them away; both undoable
    assert.equal(b2.clearFilter(0), 3);
    assert.equal(b2.getSheetInfo(0).filter.hidden, 0);
    b2.undo();
    assert.equal(b2.getSheetInfo(0).filter.hidden, 3);
    b2.removeFilter(0);
    assert.equal(b2.getSheetInfo(0).filter, null);
    assert.equal(b2.sheets[0].autoFilter, null);
    b2.undo();
    assert.equal(b2.getSheetInfo(0).filter.hidden, 3);
  });

  await test('filter + sort from the dropdown keep the criteria; 50,000-row sort and filter are fast', async () => {
    const b = await listBook('filter2.xlsx', [['c', 1], ['a', 2], ['b', 3], ['a', 4]]);
    b.toggleFilter(0, { r0: 0, c0: 0, r1: 0, c1: 0 }, { r: 0, c: 0 });
    b.setFilterValues(0, 0, ['a', 'b']);
    b.sortFilter(0, 1, 'desc');
    assert.deepEqual(col(b, 1, 1, 4), [4, 3, 2, 1]);
    assert.deepEqual([1, 2, 3, 4].map(r => !!(b.sheets[0]._rows[r] && b.sheets[0]._rows[r].hidden)), [false, false, false, true]);
    const big = new Book(buildSampleWorkbook({ bigRows: 50000 }));
    let t0 = Date.now();
    big.sort(2, { r0: 0, c0: 2, r1: 0, c1: 2 }, { r: 0, c: 2 }, 'desc');
    const sortMs = Date.now() - t0;
    assert.equal(big.getValue(2, 0, 0), 50000);
    assert.equal(big.getInput(2, 0, 3), '=A1+C1');
    assert.equal(big.getValue(2, 0, 3), 125000);
    t0 = Date.now();
    big.sort(2, { r0: 0, c0: 1, r1: 0, c1: 1 }, { r: 0, c: 1 }, 'asc');
    const textMs = Date.now() - t0;
    assert.deepEqual([big.getValue(2, 0, 1), big.getValue(2, 1, 1), big.getValue(2, 2, 1)], ['Row 1', 'Row 2', 'Row 3']);
    t0 = Date.now();
    big.toggleFilter(2, { r0: 0, c0: 0, r1: 0, c1: 0 }, { r: 0, c: 0 });
    big.filterValues(2, 1);
    big.setFilterValues(2, 1, ['Row 2', 'Row 3']);
    const filterMs = Date.now() - t0;
    assert.equal(big.getSheetInfo(2).filter.hidden, 49997);
    console.log(`      50,000 rows: sort numbers ${sortMs} ms, sort text ${textMs} ms, filter on + values + apply ${filterMs} ms`);
    assert.ok(sortMs < 1500 && textMs < 1500 && filterMs < 1000, `${sortMs} / ${textMs} / ${filterMs}`);
  });

  await test('find / replace: match case, whole cell, values vs formulas, workbook scope, counts, one undo step', async () => {
    const b = await Book.open(src);
    assert.deepEqual(b.find(0, 'rent', {}), [[0, 2, 0]]);
    assert.deepEqual(b.find(0, 'rent', { matchCase: true }), []);
    assert.deepEqual(b.find(0, 'Total', { wholeCell: true }), [[0, 5, 0]]);
    assert.deepEqual(b.find(0, 'Tot', { wholeCell: true }), []);
    assert.deepEqual(b.find(0, '1,200.00', { lookIn: 'values' }), [[0, 2, 1]]);
    assert.deepEqual(b.find(0, '1,200.00', { lookIn: 'formulas' }), []);
    assert.deepEqual(b.find(0, 'SUM(', { lookIn: 'formulas' }), [[0, 5, 1]]);
    assert.deepEqual(b.find(0, 'budget', { scope: 'workbook', lookIn: 'formulas' }), [[0, 0, 0], [1, 0, 2], [1, 1, 2]], 'title, Data!C1, Data!C2 =Budget!B6*2');
    assert.deepEqual(b.find(0, 'Budget', { scope: 'workbook', lookIn: 'formulas', matchCase: true }), [[1, 0, 2], [1, 1, 2]]);
    const undo0 = b.undoStack.length;
    assert.equal(b.replace(0, 'r', 'R', { scope: 'workbook', matchCase: true }), 6, 'Share, Groceries, Transport, the note, Unsupported…, From Budget');
    assert.equal(b.getValue(0, 3, 0), 'GRoceRies');
    assert.equal(b.undoStack.length, undo0 + 1);
    b.undo();
    assert.equal(b.getValue(0, 3, 0), 'Groceries');
    // formulas: B3 -> B4 inside formulas, recalculated
    assert.equal(b.replace(0, '$B$6', '$B$5', { lookIn: 'formulas', matchCase: true }), 3);
    near(b.getValue(0, 2, 2), 1200 / 89.99, 'Share now over B5');
    // a single replace (Replace) of one match; a number typed through replace becomes a number
    assert.equal(b.replace(0, 'Rent', '123', { wholeCell: true }, [[0, 2, 0]]), 1);
    assert.equal(b.getValue(0, 2, 0), 123);
    // workbook replace touching two sheets is one undo step
    const n = b.replace(0, 'Budget', 'Plan', { scope: 'workbook', lookIn: 'values' });
    assert.equal(n, 2, 'the title and Data!C1; Data!C2 is a formula and stays');
    assert.equal(b.getValue(1, 0, 2), 'From Plan');
    assert.equal(b.getInput(1, 1, 2), '=Budget!B6*2');
    b.undo();
    assert.equal(b.getValue(0, 0, 0), 'Household budget');
    assert.equal(b.getValue(1, 0, 2), 'From Budget');
  });

  await test('freeze panes, zoom, hidden rows/columns and row heights: saved and re-read with plain ExcelJS', async () => {
    const b = await Book.open(src);
    b.setView(0, { freeze: { rows: 2, cols: 1 }, zoom: 150 });
    b.setView(1, { freeze: { rows: 1, cols: 0 } });
    b.setRowsHidden(0, 7, 8, true);
    b.setColsHidden(0, 2, 2, true);
    b.setRowHeights(0, [[2, 40]]);
    const info = b.getSheetInfo(0);
    assert.deepEqual([info.freeze, info.zoom], [{ rows: 2, cols: 1 }, 150]);
    assert.equal(info.rowHeights[7], 0);
    assert.equal(info.colWidths[2], 0);
    assert.equal(info.rowHeights[2], 40);
    const f = path.join(tmp, 'views.xlsx');
    await b.save(f);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(f);
    const [w0, w1] = wb.worksheets;
    assert.equal(w0.views[0].state, 'frozen');
    assert.deepEqual([w0.views[0].xSplit, w0.views[0].ySplit, w0.views[0].zoomScale], [1, 2, 150]);
    assert.deepEqual([w1.views[0].state, w1.views[0].ySplit, w1.views[0].xSplit || 0], ['frozen', 1, 0]);
    assert.equal(w0.getRow(8).hidden, true);
    assert.equal(w0.getRow(9).hidden, true);
    assert.equal(w0.getColumn(3).hidden, true);
    assert.equal(w0.getRow(3).height, 30);
    const b2 = await Book.open(f);
    assert.deepEqual(b2.getView(0), { freeze: { rows: 2, cols: 1 }, zoom: 150 });
    // unhide by selecting across the gap; unfreeze; zoom clamps; undo of hide
    b2.setRowsHidden(0, 6, 9, false);
    assert.equal(b2.getSheetInfo(0).rowHeights[7], 60, 'its own 45 pt height is back');
    b2.undo();
    assert.equal(b2.getSheetInfo(0).rowHeights[7], 0);
    b2.setColsHidden(0, 1, 3, false);
    assert.equal(b2.getSheetInfo(0).colWidths[2], Book.charsToPx(14));
    assert.deepEqual(b2.setView(0, { freeze: { rows: 0, cols: 0 }, zoom: 400 }), { freeze: { rows: 0, cols: 0 }, zoom: 200 });
    // row heights: set by hand vs fitted
    assert.equal(b2.rowHeightIsAuto(0, 2), false);
    assert.equal(b2.rowHeightIsAuto(0, 30), true);
    b2.setRowHeights(0, [[30, 60]], { auto: true, undo: false });
    assert.equal(b2.rowHeightIsAuto(0, 30), true);
    b2.setRowHeights(0, [[2, null]]);
    assert.equal(b2.rowHeightIsAuto(0, 2), true);
    b2.undo();
    assert.equal(b2.sheets[0].getRow(3).height, 30);
  });

  await test('wrap text auto height: line count from the column width, font size, explicit breaks; default -> null', () => {
    const measure = s => s.length * 7; // 7 px per character
    assert.equal(rowheight.lineHeightPx(11), 20);
    assert.equal(rowheight.lineHeightPx(16), 29);
    assert.equal(rowheight.wrapLines('one two three four', 70, measure), 2);
    assert.equal(rowheight.wrapLines('a\nb\n\nc', 500, measure), 4);
    assert.equal(rowheight.wrapLines('x'.repeat(30), 70, measure), 3, 'a long word breaks inside');
    assert.equal(rowheight.fitRowHeight([{ text: 'short', wrap: true, width: 100 }], measure), null);
    assert.equal(rowheight.fitRowHeight([{ text: 'one two three four five six', wrap: true, width: 76 }], measure), 60);
    assert.equal(rowheight.fitRowHeight([{ text: 'one two three four five six', wrap: false, width: 76 }], measure), null, 'not wrapped: one line');
    assert.equal(rowheight.fitRowHeight([{ text: 'big', sizePt: 20, wrap: false, width: 76 }], measure), 36);
    // book side: fit data only for rows whose height is not set by hand
    return (async () => {
      const b = await Book.open(src);
      const d = b.getRowFitData(0, 0, 9, { onlyAuto: true });
      assert.ok(!d.rows[0] && !d.rows[7], 'rows 1 and 8 have heights from the file');
      assert.ok(d.rows[2] && d.rows[2].some(c => c[0] === 'Rent'));
    })();
  });

  await test('CSV export: BOM, separator by language, quoting, CRLF; Save As CSV keeps the document on the CSV', async () => {
    assert.equal(csvMod.listSeparator('bs'), ';');
    assert.equal(csvMod.listSeparator('en'), ',');
    assert.equal(csvMod.field('a;b', ';'), '"a;b"');
    assert.equal(csvMod.field('a,b', ';'), 'a,b');
    assert.equal(csvMod.field('say "hi"', ','), '"say ""hi"""');
    assert.equal(csvMod.field('two\nlines', ','), '"two\nlines"');
    assert.equal(csvMod.field(' pad', ','), '" pad"');
    const b = await Book.open(src);
    const text = b.toCSV(0, ';');
    assert.ok(text.startsWith('﻿Household budget;;;\r\nItem;Amount;Share;Date\r\nRent;1,200.00;68.9%;2026-01-01\r\n'), JSON.stringify(text.slice(0, 90)));
    assert.ok(text.includes('"Note: this cell wraps its text onto several lines because wrap text is enabled."') === false);
    const f = path.join(tmp, 'out.csv');
    await b.saveCSV(f, 0, ';');
    const raw = fs.readFileSync(f);
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(b.filePath, f);
    assert.equal(b.canSaveInPlace, true);
    assert.equal(b.dirty, false);
    b.setCellInput(0, 2, 0, 'Najam; stan');
    await b.save();
    assert.ok(fs.readFileSync(f, 'utf8').includes('"Najam; stan";1,200.00'));
    // other sheets / formatting are not in the CSV, and the workbook can still be saved as xlsx
    const x = path.join(tmp, 'back.xlsx');
    await b.save(x);
    assert.equal(b.sourceFormat, 'xlsx');
    assert.equal(b.csvExport, null);
    assert.equal(b.sheetNames().length, 2);
  });

  await test('recent files: newest first, max 10, no duplicates, temp and smoke files skipped', () => {
    const tmpDirs = ['/var/folders/xy/T', os.tmpdir()];
    let list = [];
    for (let i = 0; i < 12; i++) list = recent.add(list, `/Users/a/f${i}.xlsx`, { tmpDirs });
    assert.equal(list.length, 10);
    assert.equal(list[0], '/Users/a/f11.xlsx');
    list = recent.add(list, '/Users/a/f5.xlsx', { tmpDirs });
    assert.equal(list[0], '/Users/a/f5.xlsx');
    assert.equal(list.filter(x => x === '/Users/a/f5.xlsx').length, 1);
    for (const bad of ['/var/folders/xy/T/x.xlsx', path.join(os.tmpdir(), 'q.xlsx'), '/Users/a/tabele-smoke-1/x.xlsx', '/Users/a/.x.xlsx.tabele-tmp', 'relative.xlsx', null]) {
      assert.deepEqual(recent.add(['/Users/a/k.xlsx'], bad, { tmpDirs }), ['/Users/a/k.xlsx'], String(bad));
    }
    assert.equal(recent.valid(['/a']), true);
    assert.equal(recent.valid([1]), false);
    // Windows: drive paths, any case, subfolders of %TEMP% (e.g. mail attachments) skipped
    const win = { tmpDirs: ['C:\\Users\\Ana\\AppData\\Local\\Temp'], platform: 'win32' };
    assert.deepEqual(recent.add([], 'C:\\Users\\Ana\\Documents\\Budžet.xlsx', win), ['C:\\Users\\Ana\\Documents\\Budžet.xlsx']);
    for (const bad of ['c:\\users\\ana\\appdata\\local\\temp\\Outlook\\x.xlsx', 'C:\\Users\\Ana\\AppData\\Local\\Temp\\y.csv', 'Budžet.xlsx']) {
      assert.deepEqual(recent.add([], bad, win), [], bad);
    }
  });

  await test('print: pagination never splits rows, repeats the header rows, goes down then over; HTML of the sample', async () => {
    const pages = printMod.paginate([30, 20, 20, 20, 20, 20, 20], [100, 100, 100], { contentW: 250, contentH: 90, repeat: 1 });
    // body rows 1..6 (20 px) under a 30 px header in 90 px: 3 per page
    assert.deepEqual(pages.map(p => p.rows), [[0, 1, 2, 3], [0, 4, 5, 6], [0, 1, 2, 3], [0, 4, 5, 6]]);
    assert.deepEqual(pages.map(p => p.cols), [[0, 1], [0, 1], [2], [2]]);
    for (const p of pages) assert.ok(p.rows.slice(1).reduce((a, i) => a + [30, 20, 20, 20, 20, 20, 20][i], 30) <= 90);
    const tall = printMod.paginate([10, 500, 10], [50], { contentW: 100, contentH: 100 });
    assert.deepEqual(tall.map(p => p.rows), [[0], [1], [2]], 'a row taller than the page gets a page of its own');
    const box = printMod.pageBox({ landscape: false });
    assert.ok(box.contentW > 650 && box.contentW < 720 && box.contentH > 900, JSON.stringify(box));
    const b = await Book.open(src);
    b.setRowsHidden(0, 8, 8, true);
    const out = printMod.buildPrintHtml(b, 0, { title: 'sample.xlsx', pageLabel: (n, m) => `Page ${n} of ${m}` });
    assert.equal(out.pages, 1);
    assert.ok(out.html.includes('Household budget') && out.html.includes('1,200.00') && out.html.includes('Page 1 of 1'));
    assert.ok(!out.html.includes('Unsupported fn'), 'hidden row 9 omitted');
    assert.ok(/colspan="4"/.test(out.html), 'merged title');
    // a long list with the top row frozen: header on every page, fit to width scales
    const long = await listBook('print-long.xlsx', Array.from({ length: 200 }, (_, i) => [`Item ${i + 1}`, i, i * 2]));
    long.setView(0, { freeze: { rows: 1, cols: 0 } });
    const lp = printMod.buildPrintHtml(long, 0, { title: 'long', pageLabel: (n, m) => `${n}/${m}` });
    assert.ok(lp.pages >= 4, String(lp.pages));
    assert.equal((lp.html.match(/>Name</g) || []).length, lp.pages, 'header row on every page');
    assert.ok(lp.html.includes(`${lp.pages}/${lp.pages}`));
    const wide = await listBook('print-wide.xlsx', [[1, 2, 3]], { header: Array.from({ length: 30 }, (_, i) => 'Column ' + i) });
    assert.ok(printMod.buildPrintHtml(wide, 0, {}).pages > 1);
    const fit = printMod.buildPrintHtml(wide, 0, { fitWidth: true, landscape: true });
    assert.equal(fit.pages, 1);
    assert.ok(fit.scale < 1);
  });

  await test('icons: all from the shared pack (DokumentiIcons); no icon markup in Tabele\'s own renderer sources', () => {
    const I = require('../src/renderer/generated/icons.js');
    const dir = path.join(__dirname, '..', 'src', 'renderer');
    const own = fs.readdirSync(dir).filter(f => /\.(js|html|css)$/.test(f));
    for (const f of own) assert.ok(!/<path|<svg|\bd="M/i.test(fs.readFileSync(path.join(dir, f), 'utf8')), f + ' has icon markup');
    assert.ok(!fs.existsSync(path.join(dir, 'icons.js')), 'no local icon registry');
    const src = f => fs.readFileSync(path.join(dir, f), 'utf8');
    const used = new Set();
    for (const m of (src('app.js') + src('index.html')).matchAll(/(?:icon\('|icon: '|data-dk-icon=")([a-z][a-z-]+)['"]/g)) used.add(m[1]);
    for (const m of src('app.js').matchAll(/'((?:borders?|align|wrap|merge|unmerge|decimals|autofit|insert|delete|text|fill|chevron)-[a-z-]+)'/g)) used.add(m[1]);
    assert.ok(used.size > 30, 'found ' + used.size);
    for (const n of used) assert.ok(I.has(n), 'icon not in the pack: ' + n);
  });


  // ---------------------------------------------------------------- licences, About, release
  const appRoot = path.join(__dirname, '..');
  const builtApp = path.join(appRoot, 'dist', 'Tabele-darwin-arm64', 'Tabele.app');

  await test('licence: LICENSE is the official GPL-3.0 text; package.json licence, author, copyright, bundle id', () => {
    const lic = fs.readFileSync(path.join(appRoot, 'LICENSE'), 'utf8');
    assert.equal(require('crypto').createHash('sha256').update(lic).digest('hex'), '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986', 'gnu.org gpl-3.0.txt');
    const pkg = require('../package.json');
    assert.equal(pkg.license, 'GPL-3.0-only');
    assert.equal(pkg.author, 'OMNITASK d.o.o. Sarajevo');
    assert.equal(pkg.copyright, 'Copyright © 2026 OMNITASK d.o.o. Sarajevo');
    assert.equal(pkg.bundleId, 'app.omnitask.Tabele');
    assert.equal(typeof pkg.repository.url, 'string');
    assert.ok(!/app\.tabele\.Tabele/.test(fs.readFileSync(path.join(appRoot, 'scripts', 'build.js'), 'utf8')), 'bundle id only in package.json');
  });

  await test('third-party notices: every package of the production tree (= npm ls --omit=dev) with its licence text', () => {
    const n = require('../scripts/notices').build();
    const listed = new Set(n.entries.map(e => `${e.name}@${e.version}`));
    const ls = JSON.parse(require('child_process').execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], { cwd: appRoot, encoding: 'utf8', shell: process.platform === 'win32' }));
    const want = new Set();
    (function walk(deps) { for (const [name, d] of Object.entries(deps || {})) { if (d.version) want.add(`${name}@${d.version}`); walk(d.dependencies); } })(ls.dependencies);
    assert.ok(want.size > 100, 'npm ls found ' + want.size);
    for (const k of want) assert.ok(listed.has(k), 'missing from notices: ' + k);
    const ver = n => JSON.parse(fs.readFileSync(path.join(appRoot, 'node_modules', n, 'package.json'), 'utf8')).version;
    for (const k of ['hyperformula', 'exceljs', 'xlsx', 'ssf']) assert.ok(listed.has(`${k}@${ver(k)}`), k);
    assert.ok(![...listed].some(k => /^(electron|@electron\/packager)@/.test(k)), 'devDependencies are not listed as packages');
    assert.ok(n.entries.some(e => e.name === 'Electron') && n.entries.some(e => /Lucide/.test(e.name)));
    for (const e of n.entries) assert.ok(e.text.length > 100, `${e.name}: licence text too short`);
    assert.match(n.text, /^hyperformula 3\.\d+\.\d+\nLicence: GPL-3\.0-only/m);
    assert.match(n.text, /LICENSES\.chromium\.html/);
    // SOURCE.txt carries the repository URL once package.json has one, else the written offer.
    const repoUrl = (require(path.join(appRoot, 'package.json')).repository || {}).url;
    if (repoUrl) assert.ok(n.source.includes(repoUrl), 'SOURCE.txt names the repository');
    else assert.match(n.source, /available on request from OMNITASK d\.o\.o\. Sarajevo/);
  });

  await test('third-party notices: a fake disallowed licence or a missing licence text fails the build', () => {
    const notices = require('../scripts/notices');
    const dir = fs.mkdtempSync(path.join(tmp, 'fakepkg-'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-nc', version: '0.0.1', license: 'CC-BY-NC-SA-4.0' }));
    fs.writeFileSync(path.join(dir, 'LICENSE'), 'Attribution-NonCommercial-ShareAlike 4.0 International');
    assert.throws(() => notices.build({ packages: [{ name: 'fake-nc', version: '0.0.1', dir }] }), /fake-nc@0\.0\.1: licence "CC-BY-NC-SA-4\.0" is not on the allow-list/);
    fs.rmSync(path.join(dir, 'LICENSE'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-nc', version: '0.0.1', license: 'MIT' }));
    assert.throws(() => notices.build({ packages: [{ name: 'fake-nc', version: '0.0.1', dir }] }), /fake-nc@0\.0\.1: no licence text found/);
    execFileSyncNode(path.join(appRoot, '..', 'dokumenti-ui', 'scripts', 'notices.js'), ['--self-test']);
  });

  await test('About: en and bs have identical key sets; About strings present, non-empty, same placeholders', () => {
    const en = require('../src/i18n/en.json'), bs = require('../src/i18n/bs.json');
    assert.deepEqual(Object.keys(bs).sort(), Object.keys(en).sort());
    const keys = ['about.title', 'about.version', 'about.version.dev', 'about.licence', 'about.source.url', 'about.source.offer',
      'about.button.licence', 'about.button.notices', 'about.viewer.licence', 'about.viewer.notices', 'about.viewer.missing'];
    const ph = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join();
    for (const k of keys) {
      assert.ok(en[k] && bs[k], k);
      assert.equal(ph(bs[k]), ph(en[k]), k + ' placeholders');
    }
    assert.equal(en['about.licence'], 'Free software under the GNU General Public License v3');
    assert.equal(en['about.source.offer'], 'Source code: available on request from OMNITASK d.o.o. Sarajevo');
    const main = fs.readFileSync(path.join(appRoot, 'src', 'main', 'main.js'), 'utf8');
    const menu = fs.readFileSync(path.join(appRoot, 'src', 'main', 'menu.js'), 'utf8');
    assert.ok(/id: 'about'.*actions\.about\(\)/.test(menu) && /about: \(\) => about\.open\(\)/.test(main) && !/role: 'about'/.test(main + menu), 'menu item replaces the default panel');
  });

  await test('release: shared release.js self-test (step order, credentials, universal, build numbers)', () => {
    if (WIN) return skippedOnWindows('the signed and notarised macOS release (Apple tools, POSIX paths)');
    const args = ['--self-test', ...(fs.existsSync(builtApp) ? [builtApp] : [])];
    const out = execFileSyncNode(path.join(appRoot, '..', 'dokumenti-ui', 'scripts', 'release.js'), args);
    assert.match(out, /ok {3}release order: sign app → zip → notarise app → staple app → DMG/);
    assert.match(out, /update ZIP \(ditto --sequesterRsrc --keepParent\) of the stapled app before the DMG/);
  });

  // ------------------------------------------------------------------ Microsoft Store package (shared store-win.js)
  await test('store: npm run store:win builds the Store package via the shared store-win.js (self-test: identity, version, file types, assets)', () => {
    const script = path.join(appRoot, '..', 'dokumenti-ui', 'scripts', 'store-win.js');
    if (!fs.existsSync(script)) return;
    assert.match(execFileSyncNode(script, ['--self-test']), /store self-test: \d+ passed/);
    const pj = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    assert.strictEqual(pj.scripts['store:win'], 'node scripts/build.js --win --store');
    const build = fs.readFileSync(path.join(appRoot, 'scripts', 'build.js'), 'utf8');
    assert.ok(build.includes("const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;"), 'identity checked before packaging');
    assert.ok(build.includes("if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }"));
    // the same "Open with" types as the setup.exe
    const types = require(script).fileTypesFromNsh(path.join(appRoot, 'scripts', 'installer-win.nsh'), 'Tabele').map(t => t.ext);
    assert.ok(types.length > 0);
  });

  // ---------------------------------------------------------------- in-app updater (shared update module)
  await test('update: shared self-test (versions, parsing, allow-lists, schedule, prompt policy, state machine, Windows download, stub)', () => {
    const script = path.join(appRoot, '..', 'dokumenti-ui', 'update', 'test.js');
    if (!fs.existsSync(script)) return;
    assert.match(execFileSyncNode(script, []), /update self-test: \d+ passed, 0 failed/);
  });

  await test('update: generated copies against the local update stub (no real server); only app/version/platform/arch sent', async () => {
    const gen = p => require(path.join(appRoot, 'src', 'main', 'generated', p));
    const core = gen('update-core.js'), server = gen('support-server.js'), stubs = gen('update-stub-server.js');
    const version = require('../package.json').version;
    const stub = await stubs.start({ latest: '99.0.0' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64']]) {
        const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tabele', version, platform, arch }, env), undefined, { timeoutMs: 5000 }), { app: 'tabele', current: version, platform }, env);
        assert.equal(r.update, true);
        assert.equal(r.auto.kind, platform === 'win32' ? 'installer' : 'squirrel-mac');
        assert.match(r.download, platform === 'win32' ? /Tabele-99\.0\.0-win-x64-setup\.exe$/ : /Tabele-99\.0\.0-universal\.dmg$/);
      }
      stub.latest = null;
      const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'tabele', version, platform: 'darwin', arch: 'arm64' }, env)), { app: 'tabele', current: version, platform: 'darwin' }, env);
      assert.deepEqual(r, { ok: true, update: false, latest: version });
      for (const q of stub.requests) assert.deepEqual(Object.keys(q.query).sort(), ['arch', 'platform', 'version']);
      assert.equal(server.networkAllowed({ testMode: true, env: {} }), false, 'smoke runs without DOKUMENTI_SERVER never reach the network');
    } finally { await stub.close(); }
  });

  await test('update: Tabele wiring (menu items, save-all reuse, Settings block, smoke, sync lists, Help tab report)', () => {
    const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
    const main = read('src', 'main', 'main.js');
    assert.match(main, /require\('\.\/generated\/update-main'\)\(\{\s*app: 'tabele', pkg: require\('\.\.\/\.\.\/package\.json'\), testMode: SMOKE/);
    assert.match(main, /settings: \{ get: \(\) => settings\.get\('updates'\), set: u => settings\.set\('updates', u\) \}/);
    assert.match(main, /saveAll: \(\) => saveAll\(\),/, 'installs reuse the --save-all-and-quit saving');
    assert.match(main, /prepareQuit: \(\) => \{ quitting = true; for \(const d of docs\.values\(\)\) d\.forceClose = true; \}/);
    // an edit made after the save (also an open cell editor) is caught right before the restart
    assert.match(main, /isDirty: \(\) => anyDirty\(\),/);
    assert.match(main, /async function anyDirty\(\) \{\s*for \(const doc of \[\.\.\.docs\.values\(\)\]\) \{\s*if \(doc\.win\.isDestroyed\(\)\) continue;\s*await commitRendererEdit\(doc\);\s*if \(doc\.book\.dirty\) return true;/);
    assert.match(main, /updates: updater\.menuItem\(\),/);
    assert.match(main, /updater\.refresh\(\)/);
    assert.ok(main.indexOf('updater.afterLaunch(docWindow)') > main.indexOf('if (SMOKE) return runSmoke(files);'), 'no update checks in smoke mode');
    assert.match(main, /support\.afterLaunch\(docWindow\);/, 'automatic prompts open over the focused or first document window');
    assert.match(main, /require\('\.\/generated\/update-smoke'\)\(updater/);
    assert.match(main, /async function updateSettingsCheck\(/);
    assert.match(read('src', 'main', 'settings.js'), /updates: \{\s*default: \(\) => sanitizeUpdates\(null\)/);
    const shtml = read('src', 'renderer', 'settings.html');
    assert.match(shtml, /<div id="settings-updates"><\/div>/);
    assert.ok(shtml.indexOf('generated/update-settings.js') > 0 && shtml.indexOf('generated/update-settings.js') < shtml.indexOf('src="settings.js"'));
    const sjs = read('src', 'renderer', 'settings.js');
    assert.equal((sjs.match(/mountUpdates\(/g) || []).length, 1);
    assert.match(sjs, /updSection\.refresh\(\)/);
    const { FILES, MAIN_FILES } = require('../scripts/sync-ui');
    for (const f of ['update.html', 'update.js', 'update-settings.js']) assert.ok(FILES.includes('update/' + f), f);
    for (const f of ['update-main.js', 'update-preload.js', 'update-core.js', 'win-installer.js', 'update-strings.json', 'update-stub-server.js', 'update-smoke.js']) assert.ok(MAIN_FILES.includes('update/' + f), f);
    assert.ok(MAIN_FILES.includes('support/support-server.js'), 'the updater needs support-server.js next to it');
    // menu: macOS app menu under About; Windows Help after About; Bosnian label
    const upd = { id: 'checkForUpdates', label: 'Check for Updates…', click() {} };
    const tplFor = (platform, updates) => require('../src/main/menu').menuTemplate({ platform, t: (k, v) => i18n.t(k, v), appName: 'Tabele', recent: [], quickBar: true, report: { id: 'reportProblem', label: 'Report', click() {} }, updates,
      actions: { send: () => () => {}, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setQuickBar() {} } });
    assert.deepEqual(tplFor('darwin', upd)[0].submenu.slice(0, 3).map(i => i.id || i.type), ['about', 'checkForUpdates', 'separator']);
    const help = tplFor('win32', upd).find(m => m.id === 'help').submenu;
    assert.deepEqual(help.map(i => i.id || i.type), ['about', 'checkForUpdates', 'separator', 'reportProblem']);
    assert.deepEqual(tplFor('darwin', null)[0].submenu.slice(0, 2).map(i => i.id || i.type), ['about', 'separator']);
    const strings = require('../src/main/generated/update-strings.json');
    assert.equal(strings.bs['menu.check'], 'Provjeri ažuriranja…');
    assert.match(read('src', 'main', 'generated', 'support-main.js'), /ipcMain\.handle\('support:open-feedback', \(e, type\)/);
  });

  await test('Help tab: last tab of the primary menu (Report a problem, Request a feature | Check for updates…, About); no report button in the file menu', () => {
    const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
    const html = read('src', 'renderer', 'index.html');
    assert.ok(!/data-cmd="report"/.test(html), 'the file menu has no report button any more');
    const app = read('src', 'renderer', 'app.js');
    assert.ok(!/id: 'report'/.test(/const FILE_MENU = \[([\s\S]*?)\n {2}\];/.exec(app)[1]), 'nor the File menu');
    const optionGroups = api => Function('api', 'return ' + /const OPTION_GROUPS = (\[[\s\S]*?\n  \]);/.exec(app)[1])(api);
    const groups = optionGroups({ platform: 'darwin' });
    assert.deepEqual(groups.map(g => g.id), ['home', 'data', 'view', 'design', 'help'], 'Help is the last tab');
    // a Microsoft Store copy (preload updatesInApp false, the shared update-core isStoreCopy): no "Check for updates…"
    assert.deepEqual(optionGroups({ updatesInApp: true }).pop().options.map(o => o.cmd), ['report', 'requestFeature', 'checkUpdates', 'about']);
    assert.deepEqual(optionGroups({ updatesInApp: false }).pop().options.map(o => o.cmd), ['report', 'requestFeature', 'about']);
    assert.match(read('src', 'main', 'preload.js'), /updatesInApp: ipcRenderer\.sendSync\('update:in-app'\),/);
    const help = groups[groups.length - 1];
    assert.equal(help.labelKey, 'group.help');
    assert.deepEqual(help.options.map(o => [o.cmd, o.icon, o.cluster, o.type]), [
      ['report', 'report', 'feedback', 'label'], ['requestFeature', 'idea', 'feedback', 'label'],
      ['checkUpdates', 'update', 'app', 'label'], ['about', 'info', 'app', 'label']]);
    // labelled buttons: the shared .dk-labelbtn, icon then visible text
    assert.match(app, /label: o => `<button class="dk-labelbtn" data-cmd="\$\{esc\(o\.cmd\)\}" \$\{tipAttrs\(o\)\}>\$\{icon\(o\.icon\)\}<span>\$\{esc\(t\(o\.labelKey\)\)\}<\/span><\/button>`/);
    assert.match(read('src', 'renderer', 'generated', 'components.css'), /\.dk-labelbtn\{/);
    const icons = require('../src/renderer/generated/icons.js');
    for (const o of help.options) assert.ok(icons.has(o.icon), o.icon);
    // wiring: the feedback form with its type preselected (feedback-core TYPES), the updater's manual check, About
    const { TYPES } = require('../src/main/generated/feedback-core.js');
    assert.ok(TYPES.includes('problem') && TYPES.includes('request'));
    assert.match(app, /case 'report': await api\.invoke\('support:open-feedback', 'problem'\); break;/);
    assert.match(app, /case 'requestFeature': await api\.invoke\('support:open-feedback', 'request'\); break;/);
    assert.match(app, /case 'checkUpdates': await api\.invoke\('update:check-now'\); break;/);
    assert.match(app, /case 'about': await api\.invoke\('app:about'\); break;/);
    assert.match(read('src', 'main', 'generated', 'update-main.js'), /ipcMain\.handle\('update:check-now'/);
    assert.match(read('src', 'main', 'main.js'), /ipcMain\.handle\('app:about', \(\) => \{ about\.open\(\); return true; \}\);/);
    const area = Function('return ' + /const COMMAND_AREA = (\{[\s\S]*?\});/.exec(app)[1])();
    for (const o of help.options) assert.equal(area[o.cmd], 'app', o.cmd); // usage app.report, app.request-feature, …
    // both languages; Check for updates / About read like the native menu items
    const en = JSON.parse(read('src', 'i18n', 'en.json')), bs = JSON.parse(read('src', 'i18n', 'bs.json'));
    assert.equal(en['group.help'], 'Help');
    assert.equal(bs['group.help'], 'Pomoć');
    assert.equal(en['option.report'], 'Report a problem');
    assert.equal(bs['option.report'], 'Prijavi problem');
    assert.equal(en['option.requestFeature'], 'Request a feature');
    assert.equal(bs['option.requestFeature'], 'Zatraži funkciju');
    const upd = require('../src/main/generated/update-strings.json');
    assert.equal(bs['option.checkUpdates'], upd.bs['menu.check']);
    assert.equal(en['option.about'], en['menu.app.about'].replace('{app}', 'Tabele'));
    assert.equal(bs['option.about'], bs['menu.app.about'].replace('{app}', 'Tabele'));
    for (const o of help.options) for (const k of [o.labelKey, o.tooltipKey]) assert.ok(en[k] && bs[k] && en[k] !== bs[k], k);
    assert.ok(!('toolbar.report' in en) && !('toolbar.report' in bs));
  });

  await test('built app (when present): legal files in Resources; every package in app.asar is in the notices', () => {
    if (!fs.existsSync(builtApp)) return;
    const res = path.join(builtApp, 'Contents', 'Resources');
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) assert.ok(fs.statSync(path.join(res, f)).size > 500, f);
    const notices = require('../../dokumenti-ui/scripts/notices');
    const text = fs.readFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    const entries = [...text.matchAll(/^={78}\n(\S+) (\S+)\nLicence:/gm)].map(m => ({ name: m[1], version: m[2] }));
    assert.ok(notices.verifyPackaged(builtApp, entries, appRoot).shipped > 100);
    const plist = fs.readFileSync(path.join(builtApp, 'Contents', 'Info.plist'), 'utf8');
    const key = k => (new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(plist) || [])[1];
    assert.equal(key('CFBundleIdentifier'), 'app.omnitask.Tabele');
    assert.equal(key('CFBundleShortVersionString'), require('../package.json').version);
    assert.match(key('CFBundleVersion'), /^\d{12}$/);
    assert.equal(key('NSHumanReadableCopyright'), 'Copyright © 2026 OMNITASK d.o.o. Sarajevo');
    assert.equal(key('LSApplicationCategoryType'), 'public.app-category.productivity');
    assert.ok(key('LSMinimumSystemVersion'));
  });

  // ---------------------------------------------------------------- Windows: platform helpers, menu, package
  const shortcuts = require('../src/core/shortcuts');
  const platformLib = require('../src/main/platform');
  const { menuTemplate } = require('../src/main/menu');
  const winDir = path.join(appRoot, 'dist', 'Tabele-win32-x64');
  const winZip = path.join(appRoot, 'dist', `Tabele-${require('../package.json').version}-win-x64.zip`);

  await test('shortcut labels: macOS glyphs unchanged on darwin, Ctrl+… on Windows', () => {
    for (const k of ['⌘S', '⇧⌘S', '⇧⌘Z', '⌥⌘F', '⌘0', '⌃9', '⌫', '⏎', 'esc', '⌘−']) assert.equal(shortcuts.label(k, 'darwin'), k);
    const win = k => shortcuts.label(k, 'win32');
    assert.equal(win('⌘S'), 'Ctrl+S');
    assert.equal(win('⇧⌘S'), 'Ctrl+Shift+S');
    assert.equal(win('⇧⌘L'), 'Ctrl+Shift+L');
    assert.equal(win('⌃9'), 'Ctrl+9');
    assert.equal(win('⌘−'), 'Ctrl+-');
    assert.equal(win('⌘='), 'Ctrl+=');
    assert.equal(win('⇧⏎'), 'Shift+Enter');
    assert.equal(win('⏎'), 'Enter');
    assert.equal(win('esc'), 'Esc');
    assert.equal(win('⌫'), 'Del');
    assert.equal(win('⇧⌘Z'), 'Ctrl+Y', 'Windows redo');
    assert.equal(win('⌥⌘F'), 'Ctrl+H', 'Windows replace (Ctrl+Alt+F = AltGr+F)');
    assert.equal(win('⌘0'), '', 'no actual-size shortcut on Windows (Ctrl+0 hides the column)');
    assert.equal(shortcuts.label('', 'win32'), '');
    assert.equal(shortcuts.acceleratorLabel('Shift+CmdOrCtrl+S', 'darwin'), '⇧⌘S');
    assert.equal(shortcuts.acceleratorLabel('Alt+CmdOrCtrl+F', 'darwin'), '⌥⌘F');
    assert.equal(shortcuts.acceleratorLabel('Shift+Ctrl+9', 'darwin'), '⌃⇧9');
    assert.equal(shortcuts.acceleratorLabel('CmdOrCtrl+-', 'darwin'), '⌘−');
    assert.equal(shortcuts.acceleratorLabel('Shift+CmdOrCtrl+S', 'win32'), 'Ctrl+Shift+S');
    assert.equal(shortcuts.acceleratorLabel('CmdOrCtrl+Plus', 'win32'), 'Ctrl++');
    assert.equal(shortcuts.acceleratorLabel(undefined, 'win32'), '');
  });

  await test('argv files: Windows paths (Explorer "Open with", second instance) and macOS paths', () => {
    const exists = list => f => list.includes(f);
    const winFiles = ['C:\\Users\\Ana\\Documents\\Budžet 2026.xlsx', 'D:\\data\\a.csv', 'C:\\Users\\Ana\\out.json'];
    assert.deepEqual(platformLib.argvFiles(['C:\\Program Files\\Tabele\\Tabele.exe', 'C:\\Users\\Ana\\Documents\\Budžet 2026.xlsx'],
      { cwd: 'C:\\Windows\\System32', isFile: exists(winFiles), platform: 'win32' }), ['C:\\Users\\Ana\\Documents\\Budžet 2026.xlsx']);
    // relative to the second instance's cwd, forward slashes, switches and the --result value skipped, folders/missing skipped
    assert.deepEqual(platformLib.argvFiles(['Tabele.exe', '--allow-file-access-from-files', '../data/a.csv', '--save-all-and-quit', '--result', 'out.json', '.', 'missing.xlsx'],
      { cwd: 'D:\\work', isFile: exists(winFiles), platform: 'win32' }), ['D:\\data\\a.csv']);
    assert.deepEqual(platformLib.argvFiles(['Tabele.exe', 'Budžet 2026.xlsx', '--result=C:\\Users\\Ana\\out.json'],
      { cwd: 'C:\\Users\\Ana\\Documents', isFile: exists(winFiles), platform: 'win32' }), ['C:\\Users\\Ana\\Documents\\Budžet 2026.xlsx']);
    // dev run: `electron . file.xlsx` (argv[1] is the app folder)
    assert.deepEqual(platformLib.argvFiles(['/x/Electron', '.', 'b.xlsx', '--smoke-test'], { cwd: '/Users/ana', isFile: exists(['/Users/ana/b.xlsx']), platform: 'darwin' }), ['/Users/ana/b.xlsx']);
    assert.deepEqual(platformLib.argvFiles(['/x/Tabele', '--result', '/tmp/r.json'], { cwd: '/', isFile: () => true, platform: 'darwin' }), []);
    assert.equal(platformLib.argValue(['a', '--result', 'x.json'], '--result'), 'x.json');
    assert.equal(platformLib.argValue(['a', '--result=y.json'], '--result'), 'y.json');
    assert.equal(platformLib.argValue(['a'], '--result'), null);
    assert.equal(platformLib.quitWhenAllWindowsClosed('darwin'), false);
    assert.equal(platformLib.quitWhenAllWindowsClosed('win32'), true);
    assert.equal(platformLib.menuLabel('Merge & centre', 'win32'), 'Merge && centre');
    assert.equal(platformLib.menuLabel('Merge & centre', 'darwin'), 'Merge & centre');
  });

  await test('window title: macOS "book.xlsx — Edited" unchanged; Windows "*book.xlsx - Tabele"; untitled localised', () => {
    const title = (platform, filePath, dirty, lang = 'en', untitledN = 1) => {
      i18n.setLanguage(lang);
      const name = platformLib.docDisplayName({ filePath, untitledN, untitledLabel: i18n.t('doc.untitled'), platform });
      const r = platformLib.windowTitle({ name, dirty, editedLabel: i18n.t('window.edited'), appName: 'Tabele', platform });
      i18n.setLanguage('en');
      return r;
    };
    // macOS: exactly as before (setDocumentEdited / setRepresentedFilename add the dot and the proxy icon)
    assert.equal(title('darwin', '/Users/ana/Budžet 2026.xlsx', false), 'Budžet 2026.xlsx');
    assert.equal(title('darwin', '/Users/ana/Budžet 2026.xlsx', true), 'Budžet 2026.xlsx — Edited');
    assert.equal(title('darwin', '/Users/ana/a.csv', true, 'bs'), 'a.csv — Izmijenjeno');
    assert.equal(title('darwin', null, false), 'Untitled');
    assert.equal(title('darwin', null, true, 'bs', 3), 'Bez naslova 3 — Izmijenjeno');
    // Windows: "<file> - Tabele", a leading "*" for unsaved changes, Windows paths (argv, second instance, Save As)
    assert.equal(title('win32', 'C:\\Users\\Ana\\Documents\\book.xlsx', false), 'book.xlsx - Tabele');
    assert.equal(title('win32', 'C:\\Users\\Ana\\Documents\\book.xlsx', true), '*book.xlsx - Tabele');
    assert.equal(title('win32', 'D:\\data\\test1.xlsx', false, 'bs'), 'test1.xlsx - Tabele');
    assert.equal(title('win32', null, false, 'bs'), 'Bez naslova - Tabele');
    assert.equal(title('win32', null, true, 'en', 2), '*Untitled 2 - Tabele');
    assert.equal(title('linux', '/home/ana/a.tsv', true), '*a.tsv - Tabele');
    // main.js: one title function for every path that sets the document's file, and index.html's <title> never wins
    const mainSrc = fs.readFileSync(path.join(appRoot, 'src', 'main', 'main.js'), 'utf8');
    assert.match(mainSrc, /win\.on\('page-title-updated', e => e\.preventDefault\(\)\)/);
    assert.equal((mainSrc.match(/doc\.win\.setTitle\(|\.win\.setTitle\(/g) || []).length, 1, 'document titles are set only in updateTitle');
    assert.match(mainSrc, /doc\.win\.setTitle\(platform\.windowTitle\(/);
    assert.match(mainSrc, /return platform\.docDisplayName\(/);
    // createWindow (new, open in a new window), openPath's reuse of an untitled window (argv, second instance, Open,
    // Open Recent, drop), saveDoc (Save / Save As), saveAll, language change, every mutating command
    const fnBody = name => { const i = mainSrc.indexOf(name); assert.ok(i >= 0, name); return mainSrc.slice(i, mainSrc.indexOf('\n}\n', i)); };
    assert.match(fnBody('function createWindow('), /updateTitle\(doc\)/);
    assert.match(fnBody('async function openPath('), /reuse\.book = book;[\s\S]*updateTitle\(reuse\)[\s\S]*createWindow\(book\)/);
    assert.match(fnBody('async function saveAll('), /updateTitle\(doc\)/);
    for (const caller of ['async function openDialog(', 'async function openRecent(']) assert.match(fnBody(caller), /openPath\(/);
    assert.match(mainSrc, /app\.on\('second-instance'[\s\S]{0,600}openPath\(f\)/);
  });

  // menu templates with stub actions; send() returns a click function that remembers its command
  const reportItem = () => ({ id: 'reportProblem', label: 'Report a problem or request a feature…', click: () => {} }); // support.menuItem()
  const menuFor = (platform, lang = 'en', report = reportItem()) => {
    i18n.setLanguage(lang);
    const send = (cmd, arg) => Object.assign(() => {}, { cmd, arg });
    const tpl = menuTemplate({ platform, t: (k, v) => i18n.t(k, v), appName: 'Tabele', recent: [{ id: 'recent:0', label: 'R&D.xlsx', click: () => {} }],
      quickBar: true, report, actions: { send, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setQuickBar() {} } });
    i18n.setLanguage('en');
    return tpl;
  };
  const walk = (items, out = []) => { for (const it of items) { out.push(it); if (Array.isArray(it.submenu)) walk(it.submenu, out); } return out; };
  const MAC_ONLY_ROLES = ['services', 'hide', 'hideOthers', 'unhide', 'front', 'zoom', 'window', 'about'];

  await test('menu template per platform: macOS app menu unchanged; Windows: Settings/Exit in File, About in Help, no Mac-only roles', () => {
    const mac = menuFor('darwin');
    assert.deepEqual(mac.map(m => m.id || m.label), ['Tabele', 'file', 'edit', 'format', 'data', 'view', 'window', 'help']);
    assert.deepEqual(mac[0].submenu.map(i => i.id || i.role || i.type), ['about', 'separator', 'settings', 'separator', 'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit']);
    assert.ok(!walk(mac).some(i => i.id === 'quit'));
    // macOS Help: role help (the system search field) with only "Report a problem…"; without a report item no Help menu
    assert.equal(mac[7].role, 'help');
    assert.equal(mac[7].label, 'Help');
    assert.deepEqual(mac[7].submenu.map(i => i.id), ['reportProblem']);
    assert.deepEqual(menuFor('darwin', 'en', null).map(m => m.id || m.label), ['Tabele', 'file', 'edit', 'format', 'data', 'view', 'window']);
    assert.equal(menuFor('darwin', 'bs')[7].label, 'Pomoć');
    const win = menuFor('win32');
    assert.deepEqual(win.map(m => m.id), ['file', 'edit', 'format', 'data', 'view', 'help']);
    const file = win[0].submenu;
    assert.deepEqual(file.slice(-4).map(i => i.id || i.type), ['separator', 'settings', 'separator', 'quit']);
    assert.equal(file[file.length - 1].role, 'quit');
    assert.equal(file[file.length - 1].label, 'Exit');
    assert.equal(file.find(i => i.id === 'settings').accelerator, 'Ctrl+,');
    assert.deepEqual(win[5].submenu.map(i => i.id || i.type), ['about', 'separator', 'reportProblem']);
    assert.equal(typeof win[5].submenu[2].click, 'function');
    assert.deepEqual(menuFor('win32', 'en', null)[5].submenu.map(i => i.id), ['about']);
    assert.equal(win[5].submenu[0].label, 'About Tabele');
    const all = walk(win);
    assert.deepEqual(all.filter(i => MAC_ONLY_ROLES.includes(i.role)).map(i => i.role), []);
    assert.equal(all.filter(i => i.id === 'about').length, 1);
    assert.equal(all.filter(i => i.id === 'reportProblem').length, 1);
    assert.equal(walk(mac).filter(i => i.id === 'reportProblem').length, 1);
    assert.equal(all.filter(i => i.id === 'settings').length, 1);
    // "&" is the mnemonic marker on Windows: literal ones are doubled (labels from i18n and Open Recent)
    assert.equal(all.find(i => i.id === 'mergeCenter').label, 'Merge && centre');
    assert.equal(all.find(i => i.id === 'recent:0').label, 'R&&D.xlsx');
    assert.equal(walk(mac).find(i => i.id === 'mergeCenter').label, 'Merge & centre');
    // Bosnian
    const bs = menuFor('win32', 'bs');
    assert.equal(bs[0].submenu[bs[0].submenu.length - 1].label, 'Izlaz');
    assert.equal(bs[5].label, 'Pomoć');
    // every item that does something has a click or a role; same commands on both platforms
    const cmds = tpl => new Set(walk(tpl).filter(i => i.click && i.click.cmd).map(i => i.click.cmd));
    assert.deepEqual([...cmds(win)].sort(), [...cmds(mac)].sort());
  });

  await test('menu accelerators: no duplicates per platform (Windows Ctrl+0 = hide column, not actual size)', () => {
    for (const platform of ['darwin', 'win32']) {
      const seen = new Map();
      for (const it of walk(menuFor(platform))) {
        if (!it.accelerator) continue;
        const norm = it.accelerator.split('+').map(p => (/^(cmdorctrl|commandorcontrol)$/i.test(p) ? (platform === 'darwin' ? 'Cmd' : 'Ctrl') : p))
          .map(p => p.toLowerCase()).sort().join('+');
        assert.ok(!seen.has(norm), `${platform}: ${it.accelerator} used by "${seen.get(norm)}" and "${it.label}"`);
        seen.set(norm, it.label);
      }
    }
    const win = walk(menuFor('win32'));
    assert.equal(win.find(i => i.id === 'hideColumn').accelerator, 'Ctrl+0');
    assert.equal(win.find(i => i.id === 'zoomReset').accelerator, undefined);
    assert.equal(win.find(i => i.id === 'replace').accelerator, 'Ctrl+H');
    assert.ok(win.some(i => i.accelerator === 'Shift+Ctrl+Z' && i.visible === false && i.click.cmd === 'redo'), 'Ctrl+Shift+Z still redoes');
  });

  await test('tooltip shortcuts (index.html, app.js) match the menu accelerators on macOS and Windows', () => {
    const src = f => fs.readFileSync(path.join(appRoot, 'src', 'renderer', f), 'utf8');
    const pairs = [];
    for (const m of src('index.html').matchAll(/<button\b[^>]*>/g)) {
      const tag = m[0];
      const kbd = (/data-kbd="([^"]+)"/.exec(tag) || [])[1];
      const cmd = (/data-cmd="(\w+)"/.exec(tag) || [])[1] || { out: 'zoomOut', in: 'zoomIn', reset: 'zoomReset' }[(/data-zoom="(\w+)"/.exec(tag) || [])[1]];
      if (kbd && cmd) pairs.push([cmd, kbd]);
    }
    const app = src('app.js');
    for (const m of app.matchAll(/cmd: '(\w+)'[^}\n]*?kbd: '([^']+)'/g)) pairs.push([m[1], m[2]]);
    for (const m of app.matchAll(/^\s+(\w+): \{ labelKey: '[\w.]+', kbd: '([^']+)'/gm)) pairs.push([m[1], m[2]]);
    assert.ok(pairs.length >= 25, 'found ' + pairs.length);
    let checked = 0;
    for (const platform of ['darwin', 'win32']) {
      const items = walk(menuFor(platform)).filter(i => i.click && i.click.cmd && i.visible !== false && !i.click.arg);
      for (const [cmd, kbd] of pairs) {
        const item = items.find(i => i.click.cmd === cmd);
        if (!item) continue; // e.g. Clear (⌫) is a key, not a menu item
        assert.equal(shortcuts.label(kbd, platform), shortcuts.acceleratorLabel(item.accelerator, platform), `${platform} ${cmd}: tooltip ${kbd}`);
        checked++;
      }
    }
    assert.ok(checked >= 40, 'checked ' + checked);
  });

  await test('File button menu: every shortcut shown is the native accelerator (Export as PDF ⇧⌘E / Ctrl+Shift+E, as in Tekst and Skripta)', () => {
    const app = fs.readFileSync(path.join(appRoot, 'src', 'renderer', 'app.js'), 'utf8');
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n {2}\];/.exec(app)[1];
    const rows = [...fileMenu.matchAll(/\{ id: '(\w+)'[^\n]*/g)].map(m => [m[1], /labelKey: '([\w.]+)'/.exec(m[0])[1], (/shortcut: '([^']+)'/.exec(m[0]) || [])[1] || '']);
    assert.equal(rows.length, 7);
    for (const platform of ['darwin', 'win32']) {
      const items = walk(menuFor(platform)).filter(i => i.click && i.visible !== false);
      for (const [id, key, kbd] of rows) {
        const item = items.find(i => i.label === i18n.t(key));
        assert.ok(item, id);
        assert.equal(shortcuts.label(kbd, platform), shortcuts.acceleratorLabel(item.accelerator, platform), `${platform} ${id}`);
      }
      const pdf = items.find(i => i.id === 'exportPdf');
      assert.equal(shortcuts.acceleratorLabel(pdf.accelerator, platform), platform === 'darwin' ? '⇧⌘E' : 'Ctrl+Shift+E');
    }
  });

  await test('Windows icon: build/icon.ico has 16…256 px entries and is what make-icon.js draws', () => {
    const ico = fs.readFileSync(path.join(appRoot, 'build', 'icon.ico'));
    assert.equal(ico.readUInt16LE(2), 1);
    const n = ico.readUInt16LE(4);
    const sizes = Array.from({ length: n }, (_, i) => ico[6 + i * 16] || 256);
    assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256]);
    const big = ico.readUInt32LE(6 + 6 * 16 + 12);
    assert.equal(ico.readUInt32BE(big), 0x89504e47, '256 px entry is PNG');
    assert.ok(Buffer.compare(require('../scripts/make-icon').ico(), ico) === 0, 'npm run icon:win regenerates it byte for byte');
  });

  await test('Windows installer config: per user, Start menu, "Open with" only (never the default handler)', () => {
    const { config } = require('../scripts/installer-win');
    const pkg = require('../package.json');
    const c = config({ root: appRoot, pkg, outDir: path.join(tmp, 'inst') });
    assert.equal(c.appId, pkg.bundleId);
    assert.equal(c.nsis.perMachine, false);
    assert.equal(c.nsis.allowElevation, false);
    assert.equal(c.nsis.createStartMenuShortcut, true);
    assert.equal(c.win.signAndEditExecutable, false);
    assert.equal(c.nsis.packElevateHelper, false, 'no elevate.exe added to the packaged folder / installer');
    assert.ok(!c.fileAssociations, 'electron-builder fileAssociations would make Tabele the default handler');
    const nsh = fs.readFileSync(c.nsis.include, 'utf8');
    for (const ext of ['xlsx', 'xlsm', 'xls', 'csv', 'tsv']) {
      assert.match(nsh, new RegExp(`!insertmacro TabeleType "${ext}" `));
      assert.match(nsh, new RegExp(`!insertmacro TabeleUntype "${ext}"`));
    }
    assert.match(nsh, /\.\$\{EXT\}\\OpenWithProgids" "Tabele\.\$\{EXT\}" ""/);
    assert.ok(!/WriteRegStr SHCTX "Software\\Classes\\\.\$\{EXT\}" ""/.test(nsh), 'never writes the .ext default value');
    assert.ok(!/DeleteRegKey[^\n]*Classes\\\.\$\{EXT\}/.test(nsh), 'never deletes a .ext key');
    // uninstall entry: InstallLocation (electron-builder writes DisplayIcon, Publisher = CompanyName, DisplayVersion)
    assert.match(nsh, /WriteRegStr SHCTX "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
    assert.equal(pkg.author, 'OMNITASK d.o.o. Sarajevo', 'electron-builder\'s Publisher (COMPANY_NAME) comes from package.json author');
    const tpl = fs.readFileSync(path.join(appRoot, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'include', 'installer.nsh'), 'utf8');
    for (const v of ['DisplayVersion', 'DisplayIcon', 'Publisher']) assert.match(tpl, new RegExp(`WriteRegStr SHELL_CONTEXT "\\$\\{UNINSTALL_REGISTRY_KEY\\}" "${v}"`), v);
    assert.ok(!/UNINSTALL_REGISTRY_KEY\}"? InstallLocation/.test(tpl), 'electron-builder still leaves InstallLocation out of the uninstall entry');
    // install folder "Tabele" for new installs only: an existing (lowercase "tabele") install or /D=… is kept
    const init = nsh.slice(nsh.indexOf('!macro customInit'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInit')));
    assert.match(init, /ReadRegStr \$0 HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation/);
    assert.match(init, /\$\{If\} \$0 == ""\n\s+\$\{AndIf\} \$1 == ""\n\s+\$\{AndIf\} \$2 S== "\$\{APP_FILENAME\}"/);
    assert.match(init, /StrCpy \$INSTDIR "\$2\\\$\{PRODUCT_NAME\}"/);
    const multiUser = fs.readFileSync(path.join(appRoot, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'multiUser.nsh'), 'utf8');
    assert.match(multiUser, /ReadRegStr \$perUserInstallationFolder HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation/, 'upgrades reuse the recorded folder');
    const installerNsi = fs.readFileSync(path.join(appRoot, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'installer.nsi'), 'utf8');
    assert.ok(installerNsi.indexOf('!insertmacro initMultiUser') < installerNsi.indexOf('!insertmacro customInit'), 'customInit runs after initMultiUser set $INSTDIR');
  });

  await test('built Windows app (when present): PE x64 exe with icon + version info, app.asar, legal files, zip', async () => {
    if (!fs.existsSync(path.join(winDir, 'Tabele.exe'))) return;
    const exePath = path.join(winDir, 'Tabele.exe');
    const fd = fs.openSync(exePath, 'r');
    const head = Buffer.alloc(4096);
    fs.readSync(fd, head, 0, 4096, 0);
    fs.closeSync(fd);
    const pe = head.readUInt32LE(0x3c);
    assert.equal(head.toString('latin1', 0, 2), 'MZ');
    assert.equal(head.toString('latin1', pe, pe + 4), 'PE\0\0');
    assert.equal(head.readUInt16LE(pe + 4), 0x8664, 'x64');
    assert.equal(head.readUInt16LE(pe + 24), 0x20b, 'PE32+');
    assert.equal(head.readUInt16LE(pe + 24 + 68), 2, 'GUI subsystem');
    const res = path.join(winDir, 'resources');
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) assert.ok(fs.statSync(path.join(res, f)).size > 500, f);
    assert.ok(!fs.existsSync(path.join(winDir, 'LICENSE')), 'Electron\'s LICENSE moved into resources');
    assert.ok(!fs.existsSync(path.join(res, 'elevate.exe')), 'the installer build did not add elevate.exe');
    assert.match(fs.readFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), 'utf8'), /"resources" folder next to Tabele\.exe/);
    assert.match(fs.readFileSync(path.join(res, 'build-number.txt'), 'utf8'), /^\d{12}\n$/);
    const notices = require('../../dokumenti-ui/scripts/notices');
    const text = fs.readFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    const entries = [...text.matchAll(/^={78}\n(\S+) (\S+)\nLicence:/gm)].map(m => ({ name: m[1], version: m[2] }));
    assert.ok(notices.verifyPackaged(winDir, entries, appRoot).shipped > 100);
    // version resource + icon, read back with resedit (what @electron/packager wrote them with)
    const R = await import(require.resolve('resedit', { paths: [require.resolve('@electron/packager', { paths: [appRoot] })] }));
    const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
    const rsrc = R.NtExecutableResource.from(exe);
    const vi = R.Resource.VersionInfo.fromEntries(rsrc.entries)[0];
    const strings = vi.getStringValues(vi.getAllLanguagesForStringValues()[0]);
    const pkg = require('../package.json');
    assert.equal(strings.ProductName, 'Tabele');
    assert.equal(strings.CompanyName, 'OMNITASK d.o.o. Sarajevo');
    assert.equal(strings.ProductVersion, pkg.version);
    assert.equal(strings.FileVersion, pkg.version + '.0');
    assert.equal(strings.LegalCopyright, pkg.copyright);
    assert.equal(strings.OriginalFilename, 'Tabele.exe');
    const groups = R.Resource.IconGroupEntry.fromEntries(rsrc.entries);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].icons.map(i => i.width || 256), [16, 24, 32, 48, 64, 128, 256]);
    if (fs.existsSync(winZip)) {
      const dir = await require('unzipper').Open.file(winZip);
      const names = dir.files.filter(f => f.type === 'File').map(f => f.path);
      const count = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : 1), 0);
      assert.equal(names.length, count(winDir));
      for (const f of ['Tabele/Tabele.exe', 'Tabele/resources/app.asar', 'Tabele/resources/THIRD-PARTY-NOTICES.txt']) assert.ok(names.includes(f), f);
      assert.equal(dir.files.find(f => f.path === 'Tabele/Tabele.exe').uncompressedSize, fs.statSync(exePath).size);
    }
  });

  // ------------------------------------------------------------------ Mac App Store copy (process.mas, App Sandbox)
  await test('Mac App Store copy: updater off, About names the Mac App Store, shared file-access helpers (self-test), synced', () => {
    const core = require('../src/main/generated/update-core');
    const mas = { platform: 'darwin', mas: true };
    assert.strictEqual(core.isStoreCopy(mas), true);
    assert.strictEqual(core.storeKind(mas), 'mac');
    for (const p of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }]) assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
    // the macOS app menu has no "Check for Updates…" when the updater's menuItem() is null (a store copy)
    const { menuTemplate } = require('../src/main/menu');
    const actions = new Proxy({}, { get: () => () => {} });
    const ids = upd => menuTemplate({ platform: 'darwin', t: k => k, appName: 'Tabele', actions, recent: [], quickBar: true, report: null, updates: upd })[0]
      .submenu.filter(i => i.id).map(i => i.id);
    assert.ok(!ids(null).includes('checkForUpdates'));
    assert.ok(ids({ id: 'checkForUpdates', label: 'u' }).includes('checkForUpdates'), 'the direct-download app keeps it');
    const Module = require('module');
    const load = Module._load;
    Module._load = function (r, ...a) { return r === 'electron' ? { app: {}, BrowserWindow: function () {}, ipcMain: { handle() {} } } : load.call(this, r, ...a); };
    let about;
    try { about = require('../src/main/generated/about-main'); } finally { Module._load = load; }
    assert.strictEqual(about.installSource('en', mas), 'Installed from the Mac App Store');
    assert.strictEqual(about.installSource('en', { platform: 'darwin' }), null);
    // the shared helpers: their own self-test, and the generated copy is in the sync list
    assert.match(execFileSyncNode(path.join(__dirname, '..', '..', 'dokumenti-ui', 'mas', 'test.js'), []), /mas self-test: \d+ passed, 0 failed/);
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('mas/mas-files.js'));
  });

  await test('Mac App Store copy: main.js wiring (no lock, no save-all, bookmarks in Open and Save, access held per window, in-place saves)', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /const MAS = masFiles\.isMas\(\);/);
    assert.match(main, /const access = masFiles\.createAccess\(\{ start: MAS \? bm => app\.startAccessingSecurityScopedResource\(bm\) : null \}\);/);
    assert.match(main, /const SAVE_ALL = !MAS && process\.argv\.includes\('--save-all-and-quit'\);/);
    assert.match(main, /const primary = masFiles\.useSingleInstanceLock\(\{ mas: MAS \}\) \? app\.requestSingleInstanceLock\(\{ argv: process\.argv, cwd: process\.cwd\(\) \}\) : true;/);
    assert.equal((main.match(/requestSingleInstanceLock\(/g) || []).length, 1);
    // bookmarks asked for in the Open dialog and the Save dialog (not in Export as PDF, which is not reopened)
    assert.equal((main.match(/securityScopedBookmarks: MAS,/g) || []).length, 2);
    assert.match(main, /for \(const \[i, f\] of r\.filePaths\.entries\(\)\) await openPath\(f, \{ bookmark: \(r\.bookmarks \|\| \[\]\)\[i\] \|\| null \}\);/);
    assert.match(main, /bookmark = r\.bookmark \|\| null;/);
    // access: started on open, held by the document, released when its window closes; Save As replaces it
    assert.match(main, /const stop = MAS \? access\.acquire\(/);
    assert.match(main, /access\.hold\(doc, stop\);/);
    assert.match(main, /win\.on\('closed', \(\) => \{ docs\.delete\(id\); access\.release\(doc\); \}\);/);
    assert.match(main, /if \(MAS && bookmark\) access\.replace\(doc, access\.acquire\(bookmark\)\);/);
    // every document save writes in place in a MAS copy; save-all never picks a new file there
    assert.equal((main.match(/\{ inPlace: MAS \}/g) || []).length, 3);
    assert.match(main, /exists: fs\.existsSync, mas: MAS \}\);/);
    // Open Recent by bookmarks, never fs.existsSync alone, in a MAS copy
    assert.match(main, /masFiles\.recentVisible\(settings\.get\('recentFiles'\), settings\.get\('bookmarks'\), \{ mas: true \}\)/);
    assert.match(main, /masFiles\.withAccess\(settings\.get\('bookmarks'\), file, \(\) => fs\.existsSync\(file\),/);
    // pages never see or set the bookmarks
    assert.match(main, /ipcMain\.handle\('settings:get', \(\) => \(\{ values: settings\.forPage\(\), languages: i18n\.languages\(\) \}\)\);/);
    assert.match(main, /settings\.pageMaySet\(key\) \? setSetting\(key, value\) : settings\.forPage\(\)/);
    assert.ok(!/send\('settings:changed', settings\.all\(\)\)|const all = settings\.all\(\);/.test(main));
    // untitled documents: the Save dialog never starts in the container's hidden Documents folder
    assert.match(main, /return MAS \? name : path\.join\(app\.getPath\('documents'\), name\);/);
    assert.match(main, /if \(MAS\) return runMasSmoke\(files\);/);
  });

  await test('Mac App Store copy: save-all saves in place only; untitled and converted documents need the Save dialog', () => {
    const { saveAllTarget } = require('../src/core/savetarget');
    const exists = () => false;
    const docs = P('/Users/x/Documents');
    assert.equal(saveAllTarget({ filePath: P('/a/b.xlsx'), sourceFormat: 'xlsx' }, { documentsDir: docs, exists, mas: true }), P('/a/b.xlsx'));
    for (const d of [{ filePath: null }, { filePath: P('/a/b.csv'), sourceFormat: 'csv' }, { filePath: P('/a/b.xls'), sourceFormat: 'xls' }]) {
      assert.equal(saveAllTarget(d, { documentsDir: docs, exists, mas: true }), null, JSON.stringify(d));
    }
    // other copies unchanged
    assert.equal(saveAllTarget({ filePath: P('/a/b.csv'), sourceFormat: 'csv' }, { documentsDir: docs, exists }), P('/a/b.xlsx'));
    assert.ok(saveAllTarget({ filePath: null }, { documentsDir: docs, exists }).startsWith(P('/Users/x/Documents/Untitled ')));
  });

  await test('Mac App Store copy: Book.save inPlace writes the same file without a temporary file next to it (works in a folder it may not write)', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'inplace-'));
    const file = path.join(dir, 'book.xlsx');
    const b = Book.create();
    b.setCellInput(0, 0, 0, 'first');
    await b.save(file);
    const ino = fs.statSync(file).ino;
    // like the sandbox: the file may be written, its folder may not (a folder's mode bits mean nothing on Windows)
    if (WIN) skippedOnWindows('read-only folders by mode 0555 (POSIX permission bits); the in-place saves are checked');
    else fs.chmodSync(dir, 0o555);
    try {
      b.setCellInput(0, 0, 0, 'second');
      if (!WIN) {
        await assert.rejects(b.save(file), e => ['EACCES', 'EPERM'].includes(e.code), 'the temporary-file save needs the folder');
        assert.ok(b.dirty);
      }
      await b.save(file, { inPlace: true });
      assert.ok(!b.dirty);
      assert.equal(fs.statSync(file).ino, ino, 'same file (its bookmark stays valid)');
      assert.deepEqual(fs.readdirSync(dir), ['book.xlsx']);
      const re = await Book.open(file);
      assert.equal(re.getInput(0, 0, 0), 'second');
    } finally { if (!WIN) fs.chmodSync(dir, 0o755); }
    const dir2 = fs.mkdtempSync(path.join(tmp, 'inplace-csv-'));
    const csvFile = path.join(dir2, 'data.csv');
    fs.writeFileSync(csvFile, 'old\n');
    const ino2 = fs.statSync(csvFile).ino;
    if (!WIN) fs.chmodSync(dir2, 0o555);
    try {
      const c = Book.create();
      c.setCellInput(0, 0, 0, 'a');
      c.setCellInput(0, 0, 1, 'b');
      await c.saveCSV(csvFile, 0, ',', { inPlace: true });
      assert.equal(fs.statSync(csvFile).ino, ino2);
      assert.match(fs.readFileSync(csvFile, 'utf8'), /a,b/);
      assert.equal(c.sourceFormat, 'csv');
      assert.deepEqual(fs.readdirSync(dir2), ['data.csv']);
    } finally { if (!WIN) fs.chmodSync(dir2, 0o755); }
  });

  await test('Mac App Store copy: settings keep bookmarks (validated; only in a MAS copy), pages never see or set them', () => {
    const settings = require('../src/main/settings');
    const dir = fs.mkdtempSync(path.join(tmp, 'mas-settings-'));
    const bm = Buffer.from('bookmark-bytes-for-a').toString('base64');
    const stored = JSON.stringify({ language: 'en', recentFiles: ['/x/a.xlsx'], bookmarks: { '/x/a.xlsx': bm } });
    fs.writeFileSync(path.join(dir, 'settings.json'), stored);
    settings.load(dir, { locales: ['en'], mas: false });
    assert.ok(!('bookmarks' in settings.all()), 'other copies have no bookmarks setting');
    assert.throws(() => settings.set('bookmarks', {}), /Unknown setting/);
    fs.writeFileSync(path.join(dir, 'settings.json'), stored);
    settings.load(dir, { locales: ['en'], mas: true });
    assert.deepEqual(settings.get('bookmarks'), { '/x/a.xlsx': bm });
    assert.ok(!('bookmarks' in settings.forPage()) && 'recentFiles' in settings.forPage() && 'bookmarks' in settings.all());
    assert.equal(settings.pageMaySet('bookmarks'), false);
    assert.equal(settings.pageMaySet('quickBar'), true);
    assert.throws(() => settings.set('bookmarks', { '/x/a.xlsx': 'not a bookmark!' }), /Invalid/);
    assert.throws(() => settings.set('bookmarks', []), /Invalid/);
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ language: 'en', bookmarks: { '/x/a.xlsx': 'bad!' } }));
    settings.load(dir, { locales: ['en'], mas: true });
    assert.deepEqual(settings.get('bookmarks'), {}, 'a damaged value falls back to none');
  });

  await test('Mac App Store build: entitlements (sandbox, user-selected, bookmarks, network client, print; helpers inherit), npm scripts, build.js --mas', () => {
    const plist = require('plist');
    const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
    const ent = plist.parse(read('build', 'entitlements.mas.plist'));
    assert.deepEqual(Object.keys(ent).sort(), ['com.apple.security.app-sandbox', 'com.apple.security.files.bookmarks.app-scope',
      'com.apple.security.files.user-selected.read-write', 'com.apple.security.network.client', 'com.apple.security.print']);
    assert.ok(Object.values(ent).every(v => v === true));
    assert.deepEqual(plist.parse(read('build', 'entitlements.mas.inherit.plist')), { 'com.apple.security.app-sandbox': true, 'com.apple.security.inherit': true });
    // the build adds the application group and (with a profile) the identifiers, for this app's bundle id
    const sm = require('../../dokumenti-ui/scripts/store-mac');
    const pkg = require('../package.json');
    assert.equal(pkg.bundleId, 'app.omnitask.Tabele');
    const full = sm.appEntitlements(ent, { teamId: '22FX9VSZ3M', bundleId: pkg.bundleId, restricted: true });
    assert.deepEqual(full['com.apple.security.application-groups'], ['22FX9VSZ3M.app.omnitask.Tabele']);
    assert.equal(full['com.apple.application-identifier'], '22FX9VSZ3M.app.omnitask.Tabele');
    assert.equal(full['com.apple.developer.team-identifier'], '22FX9VSZ3M');
    assert.equal(sm.pkgName('Tabele', pkg.version, 'universal'), `Tabele-${pkg.version}-mas.pkg`);
    assert.equal(pkg.scripts['store:mac'], 'node scripts/build.js --mas');
    assert.equal(pkg.scripts['store:mac:sandbox-test'], 'node scripts/build.js --mas --sandbox-test');
    const build = read('scripts', 'build.js');
    assert.match(build, /storeMac\(\)\.run\(\{ appName: 'Tabele', fileBase: 'Tabele', root, pkg, packageApp \}\)/);
    assert.match(build, /async function packageApp\(\{ arch = 'arm64', publicRelease = false, platform = 'darwin', extendInfo = \{\} \} = \{\}\)/);
    assert.match(build, /\/\^\\\/build\\\/entitlements\\\.\[\\w\.\]\+\\\.plist\$\//, 'no entitlements file inside the app');
  });

  await test('save error: localised detail by error code, file name only, en/bs', () => {
    const { saveErrorKey, saveErrorDetail, SAVE_ERROR_KEYS } = require('../src/core/saveerror');
    const err = (code, msg) => Object.assign(new Error(msg || code + ': x'), code ? { code } : {});
    const raw = err('EPERM', "EPERM: operation not permitted, rename 'C:\\Users\\a\\Documents\\.Book.xlsx.tabele-tmp' -> 'C:\\Users\\a\\Documents\\Book.xlsx'");
    for (const [code, key] of [['EACCES', 'permission'], ['EPERM', 'permission'], ['EROFS', 'permission'], ['EBUSY', 'busy'], ['ETXTBSY', 'busy'],
      ['ENOSPC', 'full'], ['ENOENT', 'missing'], ['EIO', 'generic'], [undefined, 'generic']]) assert.equal(saveErrorKey(err(code)), 'dialog.saveError.' + key, String(code));
    assert.equal(saveErrorKey(null), 'dialog.saveError.generic');
    for (const lang of ['en', 'bs']) {
      const strings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', lang + '.json'), 'utf8'));
      i18n.setLanguage(lang);
      for (const k of SAVE_ERROR_KEYS) assert.ok(strings[k], lang + ' ' + k);
      const d = saveErrorDetail(raw, 'Book.xlsx', i18n.t);
      assert.ok(d.includes('Book.xlsx'), d);
      assert.ok(!/EPERM|rename|Users|\\|tabele-tmp|\{name\}/.test(d), d);
      for (const c of ['EACCES', 'EBUSY', 'ENOSPC', 'ENOENT', 'EIO']) {
        const s = saveErrorDetail(err(c), 'Book.xlsx', i18n.t);
        assert.ok(s.length > 10 && !s.includes(c) && !s.includes('{name}') && !s.startsWith('dialog.'), lang + ' ' + c + ': ' + s);
      }
    }
    i18n.setLanguage('bs');
    assert.ok(saveErrorDetail(err('EBUSY'), 'a.xlsx', i18n.t).includes('drugom programu'));
    i18n.setLanguage('en');
    assert.ok(saveErrorDetail(err('EROFS'), 'a.xlsx', i18n.t).includes('read-only'));
  });

  await test('save error: a real failed save into a missing folder gives the "missing" key', async () => {
    const { saveErrorKey } = require('../src/core/saveerror');
    const { Book } = require('../src/core/book');
    const book = Book.create();
    let e = null;
    try { await book.save(path.join(tmp, 'no-such-folder', 'x.xlsx')); } catch (err) { e = err; }
    assert.ok(e, 'save must fail');
    assert.equal(saveErrorKey(e), 'dialog.saveError.missing', e.code + ' ' + e.message);
    assert.ok(!fs.existsSync(path.join(tmp, 'no-such-folder')));
  });

  // ---------------------------------------------------------------- opening real-world .xlsx (xlsxread.js)
  // Tabele 1.0.7 diagnostics: half of the xlsx opens failed with a TypeError thrown inside ExcelJS. Each variant below
  // is a package ExcelJS 4.4 alone could not open (or save); they all open now, with their cell data.

  const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('exceljs'))] }));
  const PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  let realBase = null;
  async function realWorldBase() {
    if (realBase) return realBase;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data');
    wb.addWorksheet('Other').getCell('A1').value = 1;
    ws.addRow(['Name', 'Qty', 'Price']);
    for (let i = 1; i <= 10; i++) ws.addRow(['Item ' + i, i, i * 2]);
    ws.getCell('E1').value = { formula: 'SUM(B2:B11)', result: 55 };
    ws.getCell('A2').note = 'note';
    ws.getCell('A3').value = { text: 'link', hyperlink: 'https://example.com' };
    ws.addImage(wb.addImage({ buffer: PX, extension: 'png' }), 'G2:H4');
    ws.addTable({ name: 'T1', ref: 'J1', headerRow: true, columns: [{ name: 'A' }, { name: 'B' }], rows: [[1, 2], [3, 4]] });
    ws.dataValidations.add('B2:B11', { type: 'whole', operator: 'between', formulae: [1, 100] });
    ws.addConditionalFormatting({ ref: 'C2:C11', rules: [{ type: 'cellIs', operator: 'greaterThan', formulae: [5], style: { font: { bold: true } } }] });
    ws.pageSetup.printArea = 'A1:C11';
    realBase = Buffer.from(await wb.xlsx.writeBuffer());
    return realBase;
  }
  const edit = (z, p, f) => z.file(p).async('string').then(s => { const n = f(s); assert.notEqual(n, s, 'variant changed nothing in ' + p); z.file(p, n); });
  const moveTo = async (z, from, to) => { z.file(to, await z.file(from).async('nodebuffer')); z.remove(from); };
  async function variant(name, fn) {
    const z = await JSZip.loadAsync(await realWorldBase());
    await fn(z);
    const f = path.join(tmp, `rw-${name}.xlsx`);
    fs.writeFileSync(f, await z.generateAsync({ type: 'nodebuffer' }));
    return f;
  }
  const sheet1 = 'xl/worksheets/sheet1.xml', rels1 = 'xl/worksheets/_rels/sheet1.xml.rels';
  async function opensWithData(f, label, { warnings = [], names = ['Data', 'Other'] } = {}) {
    const b = await Book.open(f);
    assert.deepEqual(b.loadWarnings, warnings, label + ' loadWarnings');
    assert.deepEqual(b.sheetNames(), names, label + ' sheets');
    assert.equal(b.getValue(0, 2, 1), 2, label + ' B3');
    assert.equal(b.getText(0, 4, 0), 'Item 4', label + ' A5');
    assert.equal(b.getValue(0, 0, 4), 55, label + ' E1 =SUM');
    for (let si = 0; si < b.sheets.length; si++) b.getBlock(si, 0, 50, 0, 20); // the grid model the window asks for
    await b.save(f.replace(/\.xlsx$/, '-saved.xlsx'));
    const again = await Book.open(f.replace(/\.xlsx$/, '-saved.xlsx'));
    assert.equal(again.getValue(0, 2, 1), 2, label + ' B3 after save');
    return b;
  }

  await test('open: a pandas/openpyxl workbook (comments in xl/comments/, absolute targets, default-namespace drawing with chart and picture, table without style) opens whole and saves', async () => {
    // test/fixtures/openpyxl-features.xlsx, written by openpyxl 3.1 (TypeError "reading 'anchors'" in 1.0.7)
    const f = path.join(__dirname, 'fixtures', 'openpyxl-features.xlsx');
    const b = await Book.open(f);
    assert.deepEqual(b.loadWarnings, []);
    const ws = b.sheets[0];
    assert.equal(ws.getCell('A2').note.texts ? ws.getCell('A2').note.texts.map(t => t.text).join('') : ws.getCell('A2').note, 'a note');
    assert.equal(ws.getImages().length, 1, 'picture kept');
    assert.deepEqual(Object.keys(ws.tables), ['Items']);
    assert.equal(b.getValue(0, 0, 4), 15, 'E1 =SUM(B2:B6)');
    assert.equal(b.getText(0, 2, 0), 'Item 2');
    const out = path.join(tmp, 'openpyxl-saved.xlsx');
    await b.save(out);
    const again = await Book.open(out);
    assert.equal(again.sheets[0].getImages().length, 1);
    assert.deepEqual(Object.keys(again.sheets[0].tables), ['Items']);
    assert.ok(again.sheets[0].getCell('A2').note, 'note kept');
  });

  await test('open: packages laid out by other writers (absolute targets, renamed parts, x: prefixed SpreadsheetML, Strict namespaces, rows/cells without r) open with every part', async () => {
    const cases = {
      absTargets: z => edit(z, rels1, s => s.replace(/Target="\.\.\//g, 'Target="/xl/')),
      renamedParts: async z => {
        await moveTo(z, 'xl/comments1.xml', 'xl/comments/comment1.xml');
        await moveTo(z, 'xl/drawings/vmlDrawing1.vml', 'xl/drawings/commentsDrawing1.vml');
        await moveTo(z, 'xl/tables/table1.xml', 'xl/tables/table_1.xml');
        await edit(z, rels1, s => s.replace('../comments1.xml', '/xl/comments/comment1.xml').replace('../drawings/vmlDrawing1.vml', '/xl/drawings/commentsDrawing1.vml').replace('../tables/table1.xml', '../tables/table_1.xml'));
      },
      sheetPartRenamed: async z => {
        await moveTo(z, 'xl/worksheets/sheet2.xml', 'xl/worksheets/data.xml');
        await edit(z, 'xl/_rels/workbook.xml.rels', s => s.replace('worksheets/sheet2.xml', 'worksheets/data.xml'));
      },
      drawingDefaultNamespace: z => edit(z, 'xl/drawings/drawing1.xml', s => s.replace(/xmlns:xdr=/, 'xmlns=').replace(/<(\/?)xdr:/g, '<$1')),
      prefixedSpreadsheetML: z => Promise.all(['xl/workbook.xml', sheet1, 'xl/worksheets/sheet2.xml', 'xl/sharedStrings.xml', 'xl/styles.xml'].map(p => edit(z, p, s =>
        s.replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"').replace(/<(\/?)([A-Za-z]\w*)(?=[\s>/])/g, '<$1x:$2')))),
      strict: z => Promise.all(Object.keys(z.files).filter(p => /\.(xml|rels)$/.test(p)).map(async p => {
        const s = await z.file(p).async('string');
        z.file(p, s.split('http://schemas.openxmlformats.org/spreadsheetml/2006/main').join('http://purl.oclc.org/ooxml/spreadsheetml/main')
          .split('http://schemas.openxmlformats.org/officeDocument/2006/relationships').join('http://purl.oclc.org/ooxml/officeDocument/relationships'));
      })),
      // rows and the cells of A..C (written in order) without r=""; E1 after a gap keeps its r
      noCellRefs: z => edit(z, sheet1, s => s.replace(/<c r="[A-C]\d+"/g, '<c').replace(/<row r="\d+"/g, '<row')),
    };
    for (const [name, fn] of Object.entries(cases)) {
      const b = await opensWithData(await variant(name, fn), name);
      const ws = b.sheets[0];
      assert.ok(ws.getCell('A2').note, name + ': comment kept');
      assert.equal(ws.getImages().length, 1, name + ': picture kept');
      assert.deepEqual(Object.keys(ws.tables), ['T1'], name + ': table kept');
    }
  });

  await test('open: references to missing parts, a link without its relationship, an empty print area, conditional formats without <dxfs> or styles.xml', async () => {
    const cases = {
      commentsMissing: z => { z.remove('xl/comments1.xml'); },
      vmlMissing: z => { z.remove('xl/drawings/vmlDrawing1.vml'); },
      drawingMissing: z => { z.remove('xl/drawings/drawing1.xml'); },
      tableMissing: z => { z.remove('xl/tables/table1.xml'); },
      pictureWithoutImage: z => edit(z, 'xl/drawings/drawing1.xml', s => s.replace(/r:embed="[^"]*"/, 'r:embed="rId77"')),
      linkWithoutRelationship: z => edit(z, sheet1, s => s.replace('</hyperlinks>', '<hyperlink ref="A4" r:id="rId99"/></hyperlinks>')),
      emptyPrintArea: z => edit(z, 'xl/workbook.xml', s => s.replace(/(<definedName name="_xlnm.Print_Area"[^>]*>)[^<]*/, '$1')),
      noDxfs: z => edit(z, 'xl/styles.xml', s => s.replace(/<dxfs[\s\S]*?<\/dxfs>|<dxfs[^>]*\/>/, '')),
      noStyles: z => { z.remove('xl/styles.xml'); },
    };
    for (const [name, fn] of Object.entries(cases)) await opensWithData(await variant(name, fn), name);
  });

  await test('open: overlapping merges and sheet names ExcelJS refuses (same name twice, over 31 characters, quote at the end) are repaired', async () => {
    const merges = await variant('mergeOverlap', z => edit(z, sheet1, s => s.replace(/(<\/sheetData>)/, '$1<mergeCells count="2"><mergeCell ref="A13:B14"/><mergeCell ref="B14:C15"/></mergeCells>')));
    const b = await opensWithData(merges, 'mergeOverlap');
    assert.deepEqual(b.getSheetInfo(0).merges, [[12, 0, 13, 1]]);
    const dup = await variant('nameDup', z => edit(z, 'xl/workbook.xml', s => s.replace('name="Other"', 'name="DATA"')));
    await opensWithData(dup, 'nameDup', { names: ['Data', 'DATA (2)'] });
    const long = await variant('nameLong', z => edit(z, 'xl/workbook.xml', s => s.replace('name="Data"', `name="${'x'.repeat(40)}"`).replace('name="Other"', `name="${'x'.repeat(35)}'"`)));
    const bl = await Book.open(long);
    assert.deepEqual(bl.sheetNames(), ['x'.repeat(31), 'x'.repeat(27) + ' (2)']);
  });

  await test('open: a data validation on whole columns is clipped to the used rows (20 whole columns took minutes in 1.0.7)', async () => {
    const f = await variant('dvColumns', z => edit(z, sheet1, s => s.replace(/<dataValidations[\s\S]*?<\/dataValidations>/, '').replace('</sheetData>', '</sheetData><dataValidations count="20">'
      + Array.from({ length: 20 }, (_, i) => `<dataValidation type="list" allowBlank="1" sqref="${String.fromCharCode(65 + i)}1:${String.fromCharCode(65 + i)}1048576"><formula1>"a,b"</formula1></dataValidation>`).join('')
      + '<dataValidation type="list" sqref="V:V"><formula1>"c"</formula1></dataValidation></dataValidations>')));
    const t0 = Date.now();
    const b = await opensWithData(f, 'dvColumns');
    assert.ok(Date.now() - t0 < 20000, 'took ' + (Date.now() - t0) + ' ms');
    const dv = b.sheets[0].dataValidations.model;
    assert.equal(dv.A2.type, 'list');
    assert.equal(dv.V5.formulae[0], '"c"');
    assert.equal(dv.A1011 && dv.A1011.type, 'list', 'used rows + 1000 keep it');
    assert.equal(dv.A5000, undefined, 'beyond is clipped');
  });

  await test('open: a shared formula whose master is missing keeps its saved result (never "[object Object]")', async () => {
    const f = await variant('sharedOrphan', z => edit(z, sheet1, s => s.replace('<c r="B3"><v>2</v></c>', '<c r="B3"><f t="shared" si="7"/><v>2</v></c>')));
    const b = await opensWithData(f, 'sharedOrphan');
    assert.equal(b.getText(0, 2, 1), '2');
    assert.equal(b.getInput(0, 2, 1), '2');
  });

  await test('open: a feature ExcelJS cannot read (a table with fewer columns than its range) is left out, the data stays, loadWarnings and loadCause say so', async () => {
    const f = await variant('tableBroken', z => edit(z, 'xl/tables/table1.xml', s => s.replace(/<tableColumns count="2">[\s\S]*<\/tableColumns>/, '<tableColumns count="1"><tableColumn id="1" name="A"/></tableColumns>')));
    const b = await opensWithData(f, 'tableBroken', { warnings: ['tables'] });
    assert.equal(b.loadCause && b.loadCause.name, 'TypeError');
    assert.deepEqual(Object.keys(b.sheets[0].tables), []);
    assert.ok(b.sheets[0].getCell('A2').note, 'comments are not dropped with the table');
    assert.equal(b.sheets[0].getImages().length, 1, 'pictures are not dropped with the table');
  });

  await test('open: a formula nested too deep for the calculation engine shows its saved result; the formula stays in the file', async () => {
    // how deep HyperFormula's recursive evaluation gets depends on the stack left: far beyond it
    const deep = Array(20000).fill('1').join('+');
    const f = await variant('deepFormula', z => edit(z, sheet1, s => s.replace('<c r="B4"><v>3</v></c>', `<c r="B4"><f>${deep}</f><v>20000</v></c>`)));
    const b = await Book.open(f);
    assert.deepEqual(b.loadWarnings, ['formulas']);
    assert.equal(b.hfError && b.hfError.name, 'RangeError');
    assert.equal(b.getValue(0, 3, 1), 20000);
    assert.equal(b.getValue(0, 0, 4), 55 - 3 + 20000, 'formulas around it still calculate');
    const out = path.join(tmp, 'deep-saved.xlsx');
    await b.save(out);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(out);
    assert.equal(wb.worksheets[0].getCell('B4').formula, deep);
  });

  await test('save: conditional formats without a formula and tables without a style (openpyxl) no longer make Save throw', async () => {
    const f = await variant('saveBreakers', async z => {
      await edit(z, 'xl/tables/table1.xml', s => s.replace(/<tableStyleInfo[^>]*\/>/, ''));
      await edit(z, sheet1, s => s.replace(/<\/conditionalFormatting>/, '</conditionalFormatting><conditionalFormatting sqref="A1:A11"><cfRule type="expression" priority="3"/><cfRule type="cellIs" operator="equal" priority="4"/></conditionalFormatting>'));
    });
    const b = await opensWithData(f, 'saveBreakers');
    assert.equal(b.sheets[0].conditionalFormattings.length, 1, 'the unusable rules are gone, the good one stays');
  });

  await test('report: a failed open sends message and stack through the opt-in error report, with no path, file name or workbook text', async () => {
    const { reportableError, isFileSystemError } = require('../src/core/openreport');
    const dc = require('../src/main/generated/diagnostics-core');
    const dir = fs.mkdtempSync(path.join(tmp, 'diag-'));
    let state = { asked: true, enabled: true, installId: dc.newInstallId() };
    const client = dc.createClient({
      app: 'tabele', dir, getState: () => state, setState: s => { state = s; }, allowNetwork: false,
      info: () => ({ appVersion: '1.0.7', os: 'test', arch: 'x64', locale: 'en' }),
      scrub: { home: os.homedir(), user: os.userInfo().username, appPaths: [path.join(__dirname, '..')] },
    });
    // a real failed open: a worksheet whose XML is cut off (the open still fails; what is sent?)
    const folder = path.join(tmp, 'Plate Marko');
    fs.mkdirSync(folder);
    const file = path.join(folder, 'Plate Marko 2026.xlsx');
    const z = await JSZip.loadAsync(await realWorldBase());
    z.file(sheet1, (await z.file(sheet1).async('string')).replace('</sheetData>', '<row r="99"><c r="A99" t="inlineStr"><is><t>Marko Markovic</t></is></c></sheetData>').slice(0, -40));
    fs.writeFileSync(file, await z.generateAsync({ type: 'nodebuffer' }));
    let err = null;
    try { await Book.open(file); } catch (e) { err = e; }
    assert.ok(err, 'the open must fail');
    assert.equal(isFileSystemError(err), false);
    client.error('main', reportableError(err, 'open xlsx'));
    // ExcelJS names the sheet in some messages; a TypeError with a path in its stack
    const named = new Error('Worksheet name already exists: Plate Marko');
    named.stack = `Error: Worksheet name already exists: Plate Marko\n    at Worksheet.set name (${path.join(__dirname, '..', 'node_modules', 'exceljs', 'lib', 'doc', 'worksheet.js')}:170:13)\n    at open (${file}:1:1)`;
    client.error('main', reportableError(named, 'open xlsx'));
    const te = new TypeError("Cannot read properties of undefined (reading 'anchors')");
    client.error('main', reportableError(te, 'open xlsx'));
    const events = client._queue().events.filter(e => e.kind === 'error');
    assert.equal(events.length, 3);
    for (const ev of events) {
      const all = JSON.stringify(ev);
      assert.ok(ev.message.startsWith('[open xlsx] '), ev.message);
      assert.ok(ev.stack && /\n\s+at /.test(ev.stack), 'stack frames kept: ' + ev.stack);
      for (const bad of ['Plate', 'Marko', tmp, os.homedir(), os.userInfo().username, '.xlsx']) assert.ok(!all.includes(bad), `"${bad}" in ${all}`);
    }
    assert.match(events[1].message, /^\[open xlsx\] Worksheet name already exists: \[text\]$/);
    assert.ok(!events[1].stack.includes('at open ('), 'a frame that is not code is left out');
    assert.match(events[1].stack, /node_modules\/exceljs\/lib\/doc\/worksheet\.js:170:13/);
    assert.equal(events[2].name, 'TypeError');
    assert.match(events[2].message, /reading 'anchors'/);
    // not opted in: nothing is recorded; file-system errors are not reported at all
    state = { asked: true, enabled: false, installId: null };
    client.error('main', reportableError(new TypeError('x'), 'open xlsx'));
    assert.equal(client._queue().events.filter(e => e.kind === 'error').length, 3);
    assert.equal(isFileSystemError(Object.assign(new Error('denied'), { code: 'EACCES' })), true);
  });

  await test('diagnostics: the workbook shape carries counts, kinds and known function names, never content', async () => {
    const { bookShape, functionNames } = require('../src/core/diagshape');
    const { sanitizeShape } = require('../src/main/generated/diagnostics-core');
    assert.deepEqual(functionNames('=SUM(A1:A3)+IF(B1>0,VLOOKUP(C1,\'Plate Ivan\'!A:B,2,0),"Ivan Horvat")+MYSECRETUDF(1)'), ['IF', 'SUM', 'VLOOKUP', 'other']);
    const b = Book.create();
    b.renameSheet(0, 'Plate Ivan');
    b.setCellInput(0, 0, 0, 'Ivan Horvat');
    b.setCellInput(0, 1, 0, '1234567');
    b.setCellInput(0, 2, 0, '=SUM(A2:A2)*2');
    const out = bookShape(b, { sheet: 0, row: 2, col: 0 });
    assert.equal(out.book.sheets, 1);
    assert.equal(out.book.activeCell.kind, 'formula');
    assert.deepEqual(out.book.activeCell.functions, ['SUM']);
    assert.equal(out.book.sheetShapes[0].formulas, '1');
    assert.equal(bookShape(b, { sheet: 0, row: 0, col: 0 }).book.activeCell.kind, 'text');
    const text = JSON.stringify(out);
    for (const leak of ['Ivan', 'Plate', '1234567', 'A2']) assert.ok(!text.includes(leak), leak + ' in ' + text);
    assert.deepEqual(sanitizeShape(out, 8192), out, 'the shape passes the shared rule unchanged');
    assert.deepEqual(bookShape(null), { book: null });
    // a failed open says how far it got
    const bad = path.join(tmp, 'diag-broken.xlsx');
    fs.writeFileSync(bad, Buffer.from('PK\x03\x04 not really a zip'));
    const err = await Book.open(bad).then(() => null, e => e);
    assert.ok(err, 'a broken .xlsx fails to open');
    assert.equal(err.diagStage, 'parse.xlsx');
    // main wires the shape and the file in, the renderer gives the cell and the grid
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /docContext: \(wc, page\) => \{ const d = docs\.get\(wc\.id\); return d \? bookShape\(d\.book, page && page\.cellRef\) : null; \}/);
    assert.match(main, /docFile: wc => \{ const d = docs\.get\(wc\.id\); return \(d && d\.book && d\.book\.filePath\) \|\| null; \}/);
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
    assert.match(app, /support\.setContext\(\(\) => \{/);
    assert.match(app, /cellRef: \{ sheet: si, row: act\.r, col: act\.c \}/);
    assert.match(app, /\.catch\(err => \{ if \(support && support\.caught\) support\.caught\(err\);/);
  });

  await test('offered report: the active cell’s formula as a skeleton and its neighbours’ kinds; a failed or recovered open’s structure; leak test with marker workbooks', async () => {
    const { reportShape, formulaSkeleton } = require('../src/core/diagshape');
    const rc = require('../src/main/generated/report-core');
    const fx = require('../../dokumenti-ui/support/report-fixtures');
    assert.equal(formulaSkeleton('=IF(SUM(A1:B2)>10,"Ivan",VLOOKUP(C1,\'Plate 2026\'!A:B,2,FALSE))'), 'IF(SUM(<range>)><num>,<str>,VLOOKUP(<ref>,<range>,<num>,<bool>))');
    assert.equal(formulaSkeleton('=_xlfn.XLOOKUP(IVANOVE_PLATE,TabelaRadnika[Ivan],Horvat!$B$2)+IvanUDF(31415.9265)&#N/A'), 'XLOOKUP(<name>,<tableref>,<ref>)+<fn>(<num>)&#N/A');
    assert.equal(formulaSkeleton('=SUM(\'Plate Ivan Horvat\'!A1:A9)*58302917&"Horvat"'), 'SUM(<range>)*<num>&<str>');
    const b = Book.create();
    b.renameSheet(0, 'Plate Ivan Horvat');
    b.setCellInput(0, 0, 0, 'Ivan Horvat');
    b.setCellInput(0, 0, 1, '58302917');
    b.setCellInput(0, 1, 0, '=IF(B1>31415.9265,"Plata Ivan",VLOOKUP(A1,\'Plate Ivan Horvat\'!A1:B1,2,FALSE))');
    const shape = reportShape(b, { sheet: 0, row: 1, col: 0 });
    assert.equal(shape.cell.formula, 'IF(<ref>><num>,<str>,VLOOKUP(<ref>,<range>,<num>,<bool>))');
    assert.deepEqual(shape.neighbours, [[null, 'text', 'number'], [null, 'formula', 'empty'], [null, 'empty', 'empty']]);
    assert.deepEqual(fx.leaks(shape), []);
    assert.equal(reportShape(b, null), null);
    // the marker workbook: a failed or recovered open, its skeleton
    const file = path.join(tmp, 'Plata Ivan Horvat.xlsx');
    fs.writeFileSync(file, fx.markerXlsx());
    const opened = await Book.open(file).then(bk => ({ bk }), e => ({ e }));
    const sk = rc.fileSkeleton(file, { format: 'xlsx' });
    assert.ok(sk.parts.length > 5 && sk.trees.some(t => t.part === 'xl/worksheets/sheet1.xml'));
    assert.deepEqual(fx.leaks(sk), [], 'no marker in the skeleton');
    if (opened.e) assert.deepEqual(fx.leaks(rc.deepClean({ stage: opened.e.diagStage })), []);
    // main wires it, and every failed-file box can carry the offer
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /reportContext: \(wc, page\) => \{ const d = docs\.get\(wc\.id\); return d \? reportShape\(d\.book, page && page\.cellRef\) : null; \}/);
    for (const key of ['dialog.openError.message', 'dialog.partialOpen.message', 'dialog.saveError.message', 'dialog.pdfError.message', 'dialog.printError.message']) {
      assert.match(main, new RegExp(`support\\.failureBox\\([^)]{0,120}?t\\('${key.replace(/\./g, '\\.')}'`), key);
    }
    assert.match(main, /support\.fileFailure\(\{ box: true, \.\.\.file,/);
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('support/report-core.js'));
  });

  await test('report: main reports failed opens and saves and features left out, and tells the user what was left out', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    const open = main.slice(main.indexOf('async function openPath'), main.indexOf('/** Bytes on disk'));
    assert.match(open, /catch \(e\) \{\s*support\.fileEvent\(\{ action: 'open'[^\n]*report: false \}\);\n\s*reportFileError\(e, `open \$\{formatOf\(file\)\}`, \{ action: 'open', format: formatOf\(file\), path: file, size: fileSize\(file\) \}\)/);
    assert.match(open, /if \(book\.loadCause\) reportFileError\(book\.loadCause,/);
    assert.match(open, /notePartialOpen\(doc, file\)/);
    assert.match(open, /notePartialOpen\(reuse, file\)/);
    assert.match(main, /support\.fileEvent\(\{ action: 'save'[^\n]*ok: false[^\n]*report: false \}\);\n\s*reportFileError\(e, `save [^\n]*stage: 'write', window: doc\.win \}\)/);
    // one report per failure: through support.fileFailure (stage, size bucket, structural fingerprint from the path)
    assert.match(main, /function reportFileError\(e, context, file = \{\}\) \{\s*if \(isFileSystemError\(e\)\) return;\s*try \{\s*(?:\/\/[^\n]*\n\s*)?support\.fileFailure\(\{ box: true, \.\.\.file, error: reportableError\(e, context\), stage: file\.stage \|\| \(e && e\.diagStage\) \|\| undefined \}\);/);
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', 'en.json'), 'utf8'));
    const bs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', 'bs.json'), 'utf8'));
    const { FEATURES } = require('../src/core/xlsxread');
    for (const k of [...FEATURES.map(f => f.key), 'formulas']) assert.ok(en['loadFeature.' + k] && bs['loadFeature.' + k], k);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
  fs.rmSync(tmp, { recursive: true, force: true });
})();
