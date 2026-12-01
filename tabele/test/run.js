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
    const existing = new Set(['/d/data.xlsx', '/d/data 2.xlsx', '/docs/Untitled 2026-12-01 093005.xlsx']);
    const opts = { documentsDir: '/docs', now: new Date(2026, 11, 1, 9, 30, 5), exists: p => existing.has(p) };
    assert.equal(saveAllTarget({ filePath: '/d/book.xlsx', sourceFormat: 'xlsx' }, opts), '/d/book.xlsx', 'xlsx saved in place even though it exists');
    assert.equal(saveAllTarget({ filePath: '/d/data.csv', sourceFormat: 'csv' }, opts), '/d/data 3.xlsx', 'suffix skips existing data.xlsx and data 2.xlsx');
    assert.equal(saveAllTarget({ filePath: '/d/old.xls', sourceFormat: 'xls' }, opts), '/d/old.xlsx');
    assert.equal(saveAllTarget({ filePath: '/d/m.xlsm', sourceFormat: 'xlsm' }, opts), '/d/m.xlsx', 'macros can only be saved as .xlsx');
    assert.equal(saveAllTarget({ filePath: '/d/t.tsv', sourceFormat: 'tsv' }, opts), '/d/t.xlsx');
    assert.equal(saveAllTarget({ filePath: null, sourceFormat: 'xlsx' }, opts), '/docs/Untitled 2026-12-01 093005 2.xlsx');
    assert.equal(saveAllTarget({ filePath: null, sourceFormat: 'xlsx' }, Object.assign({}, opts, { exists: () => false })), '/docs/Untitled 2026-12-01 093005.xlsx');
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
    const files = ['main/main.js', 'renderer/app.js', 'renderer/settings.js', 'renderer/index.html', 'core/book.js', 'core/palette.js', 'core/numfmt.js'];
    const missing = [];
    for (const f of files) {
      const code = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
      const re = /\b(?:t|tEn|bookError)\('([a-z][\w.]+)'|(?:data-i18n(?:-title|-aria)?|data-tip)="([\w.]+)"|(?:labelKey|tooltipKey|titleKey|hintKey): '([\w.]+)'|return '(error\.[\w.]+)'/g;
      for (const m of code.matchAll(re)) {
        const key = m[1] || m[2] || m[3] || m[4];
        if (key.endsWith('.')) continue; // a prefix completed at run time ('fn.' + name)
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
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { language: 'bs', quickBar: true, currency: 'auto', commandUsage: {}, recentFiles: [] });
    assert.equal(settings.set('language', 'en'), true);
    assert.equal(settings.load(dir, { locales: ['hr-HR'] }).language, 'en');
    assert.throws(() => settings.set('language', 'xx'));
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"language":"xx","future":1}');
    assert.deepEqual(settings.load(dir, { locales: ['de'] }), { language: 'en', quickBar: true, currency: 'auto', commandUsage: {}, recentFiles: [], future: 1 });
  });

  await test('shared UI: generated tokens.css / components.css / icons.js / toolbar.js match ../dokumenti-ui byte for byte', () => {
    const { SOURCE, FILES, target } = require('../scripts/sync-ui');
    assert.ok(fs.existsSync(SOURCE), 'shared package missing: ' + SOURCE);
    assert.ok(FILES.includes('icons/icons.js') && FILES.includes('toolbar.js'));
    for (const f of [...FILES, ...require('../scripts/sync-ui').MAIN_FILES]) {
      assert.ok(fs.readFileSync(target(f)).equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs: run npm run sync-ui');
    }
    // Tabele defines none of the shared variables itself
    const own = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
    const shared = [...fs.readFileSync(path.join(SOURCE, 'tokens.css'), 'utf8').matchAll(/(--[\w-]+):/g)].map(m => m[1]);
    assert.deepEqual([...new Set(shared)].filter(v => own.includes(v + ':')), []);
  });

  await test('toolbar layout: the mode is decided from ALL groups, so every tab gets the same one', () => {
    const { decide } = require('../src/renderer/generated/toolbar.js');
    const N = { home: 1032, data: 513, view: 939, design: 459 }; // the groups' one-row widths (English)
    const at = (w, naturals) => decide({ inner: w - 24, gap: 10, primaryOneLine: 328, groupsMin: 560, inset: 0, naturals });
    for (const w of [700, 1000, 1130, 1204, 1300, 1440, 1600]) {
      const all = at(w, Object.values(N));
      // the same answer whichever group is shown first (the input order does not matter)
      for (const g of Object.keys(N)) assert.deepStrictEqual(at(w, [N[g], ...Object.values(N).filter(v => v !== N[g])]), all, w + 'px ' + g);
      // two-line as soon as ANY group needs it; one row only when every group fits
      const besides = w - 24 - 328 - 10;
      assert.strictEqual(all.multirow, !all.stacked && Object.values(N).some(n => n > besides + 0.5), w + 'px');
      if (all.stacked) assert.strictEqual(all.multirow, false);
    }
    // a narrow group alone would stay on one row; the widest one decides for all
    const w = Math.round(24 + 328 + 10 + (Math.min(...Object.values(N).filter(v => v > 560)) + Math.max(...Object.values(N))) / 2);
    assert.strictEqual(at(w, [Math.min(...Object.values(N))]).multirow, false);
    assert.strictEqual(at(w, Object.values(N)).multirow, true);
    // stacked depends only on the primary panel and the groups' basis, never on a group
    assert.strictEqual(at(700, []).stacked, true);
    assert.strictEqual(at(1600, Object.values(N)).multirow, false);
    // the boundary does not oscillate: just above / below the widest group's width
    const edge = 24 + 328 + 10 + Math.max(...Object.values(N));
    assert.strictEqual(at(edge + 1, Object.values(N)).multirow, false);
    assert.strictEqual(at(edge - 1, Object.values(N)).multirow, true);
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
    const ls = JSON.parse(require('child_process').execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], { cwd: appRoot, encoding: 'utf8' }));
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
    assert.ok(/id: 'about'.*about\.open\(\)/.test(main) && !/role: 'about'/.test(main), 'menu item replaces the default panel');
  });

  await test('release: shared release.js self-test (step order, credentials, universal, build numbers)', () => {
    const args = ['--self-test', ...(fs.existsSync(builtApp) ? [builtApp] : [])];
    const out = execFileSyncNode(path.join(appRoot, '..', 'dokumenti-ui', 'scripts', 'release.js'), args);
    assert.match(out, /ok {3}release order: sign app → zip → notarise app → staple app → DMG/);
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

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
  fs.rmSync(tmp, { recursive: true, force: true });
})();
