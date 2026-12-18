'use strict';
// Hidden `--store-shots` mode: the store screenshots, PNG, captured from the app's own window
// (webContents.capturePage, never the screen), in English and Bosnian, into TABELE_STORE_SHOTS_DIR/<lang>/. The
// workbook is made up here (buildDemoWorkbook: invented products and figures, no real names). Runs as the smoke test
// does (main.js: a throwaway profile, windows shown inactive, input only through webContents.sendInputEvent, so nothing
// reaches the user's own windows). Per language:
//   1-sales     the sales table with a range selected: Sum, Average and Count in the status bar
//   2-formula   a formula being typed, with the function suggestions
//   3-freeze    the View tab, its Freeze panes menu open (the title and header rows are frozen)
//   4-filter    the Data tab, a filter on the header row, the Category filter open
// Size: 1920×1080 by default. TABELE_STORE_SHOTS_SIZE=<w>x<h> sets the window's content size and
// TABELE_STORE_SHOTS_OUT=<w>x<h> the PNG size (default: the content size). Mac App Store: SIZE=1280x800 OUT=2560x1600,
// captured at 2x on a Retina display (or scaled up to it on a 1x one).
const fs = require('fs');
const os = require('os');
const path = require('path');

const size = (v, d) => { const m = /^(\d+)x(\d+)$/.exec(v || ''); return m ? [+m[1], +m[2]] : d; };

const TEXT = {
  en: {
    file: 'Sales 2026.xlsx', sheet: 'Sales', sheet2: 'Monthly', title: 'Sales by product, 2026',
    head: ['Product', 'Category', 'Q1', 'Q2', 'Q3', 'Q4', 'Total', 'Share'], total: 'Total',
    head2: ['Month', 'Revenue', 'Costs', 'Profit'],
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    currency: '#,##0.00 "€"',
    rows: [['Office chair', 'Furniture'], ['Standing desk', 'Furniture'], ['Bookshelf', 'Furniture'], ['Desk lamp', 'Lighting'],
      ['Floor lamp', 'Lighting'], ['LED strip', 'Lighting'], ['Notebook A5', 'Stationery'], ['Fountain pen', 'Stationery'],
      ['Paper A4, 500 sheets', 'Stationery'], ['Wireless mouse', 'Electronics'], ['Keyboard', 'Electronics'], ['Monitor 27"', 'Electronics']],
  },
  bs: {
    file: 'Prodaja 2026.xlsx', sheet: 'Prodaja', sheet2: 'Mjesečno', title: 'Prodaja po proizvodima, 2026.',
    head: ['Proizvod', 'Kategorija', 'K1', 'K2', 'K3', 'K4', 'Ukupno', 'Udio'], total: 'Ukupno',
    head2: ['Mjesec', 'Prihod', 'Troškovi', 'Dobit'],
    months: ['januar', 'februar', 'mart', 'april', 'maj', 'juni', 'juli', 'august', 'septembar', 'oktobar', 'novembar', 'decembar'],
    currency: '#,##0.00 "KM"',
    rows: [['Kancelarijska stolica', 'Namještaj'], ['Radni sto', 'Namještaj'], ['Polica za knjige', 'Namještaj'], ['Stona lampa', 'Rasvjeta'],
      ['Podna lampa', 'Rasvjeta'], ['LED traka', 'Rasvjeta'], ['Bilježnica A5', 'Pribor'], ['Nalivpero', 'Pribor'],
      ['Papir A4, 500 listova', 'Pribor'], ['Bežični miš', 'Elektronika'], ['Tastatura', 'Elektronika'], ['Monitor 27"', 'Elektronika']],
  },
};
// invented quarterly figures, one row per product
const FIGURES = [[4180, 4620, 3950, 5210], [6890, 7420, 6310, 8150], [1840, 2010, 1720, 2290], [1260, 1180, 1340, 1610],
  [2150, 1980, 2240, 2730], [640, 710, 820, 1050], [890, 760, 1420, 980], [1120, 1040, 1190, 1680],
  [2310, 2180, 2560, 2270], [1470, 1530, 1390, 1820], [1980, 2040, 1870, 2460], [5340, 5880, 5120, 6950]];

/** The demo workbook (ExcelJS) for a language: a styled sales table with formulas and a second, monthly sheet. */
function buildDemoWorkbook(lang) {
  const ExcelJS = require('exceljs');
  const T = TEXT[lang];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tabele';
  const ws = wb.addWorksheet(T.sheet, { views: [{ state: 'frozen', ySplit: 3, xSplit: 0 }] });
  [26, 15, 13, 13, 13, 13, 15, 12].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.mergeCells('A1:H1');
  const title = ws.getCell('A1');
  title.value = T.title;
  title.style = { font: { bold: true, size: 16, color: { argb: 'FF1F3F6F' } }, alignment: { horizontal: 'left', vertical: 'middle' } };
  ws.getRow(1).height = 30;
  T.head.forEach((h, i) => {
    const c = ws.getCell(3, i + 1);
    c.value = h;
    c.style = {
      font: { bold: true, color: { argb: 'FFFFFFFF' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5B9A' } },
      alignment: { horizontal: i < 2 ? 'left' : 'center', vertical: 'middle' }, // centred: room for the filter buttons
    };
  });
  ws.getRow(3).height = 22;
  const first = 4, last = first + T.rows.length - 1, tot = last + 1;
  T.rows.forEach(([name, cat], i) => {
    const r = first + i;
    ws.getCell(r, 1).value = name;
    ws.getCell(r, 2).value = cat;
    FIGURES[i].forEach((v, q) => { ws.getCell(r, 3 + q).value = v; ws.getCell(r, 3 + q).numFmt = T.currency; });
    ws.getCell(r, 7).value = { formula: `SUM(C${r}:F${r})` };
    ws.getCell(r, 7).numFmt = T.currency;
    ws.getCell(r, 8).value = { formula: `G${r}/$G$${tot}` };
    ws.getCell(r, 8).numFmt = '0.0%';
    if (i % 2) for (let c = 1; c <= 8; c++) ws.getCell(r, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5FB' } };
  });
  ws.getCell(tot, 1).value = T.total;
  for (let c = 1; c <= 8; c++) {
    const cell = ws.getCell(tot, c);
    if (c >= 3 && c <= 7) { const L = String.fromCharCode(64 + c); cell.value = { formula: `SUM(${L}${first}:${L}${last})` }; cell.numFmt = T.currency; }
    if (c === 8) { cell.value = { formula: `SUM(H${first}:H${last})` }; cell.numFmt = '0.0%'; }
    cell.font = { bold: true };
    cell.border = { top: { style: 'thin', color: { argb: 'FF2F5B9A' } }, bottom: { style: 'double', color: { argb: 'FF2F5B9A' } } };
  }

  const m = wb.addWorksheet(T.sheet2);
  [16, 14, 14, 14].forEach((w, i) => { m.getColumn(i + 1).width = w; });
  T.head2.forEach((h, i) => { const c = m.getCell(1, i + 1); c.value = h; c.font = { bold: true }; });
  T.months.forEach((mo, i) => {
    const r = 2 + i;
    m.getCell(r, 1).value = mo;
    m.getCell(r, 2).value = 9800 + ((i * 1370) % 4100);
    m.getCell(r, 3).value = 6900 + ((i * 910) % 2300);
    m.getCell(r, 4).value = { formula: `B${r}-C${r}` };
    for (let c = 2; c <= 4; c++) m.getCell(r, c).numFmt = T.currency;
  });
  return wb;
}

async function runStoreShots({ openPath, setSetting, clickEl, sleep, until }) {
  const { app } = require('electron');
  const [W, H] = size(process.env.TABELE_STORE_SHOTS_SIZE, [1920, 1080]);
  const [OW, OH] = size(process.env.TABELE_STORE_SHOTS_OUT, [W, H]);
  const out = process.env.TABELE_STORE_SHOTS_DIR;
  let work = null;
  const done = (ok, msg) => {
    if (work) try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    console.log((ok ? 'SHOTS OK: ' : 'SHOTS FAIL: ') + msg);
    app.exit(ok ? 0 : 1);
  };
  if (!out) return done(false, 'usage: TABELE_STORE_SHOTS_DIR=<dir> --store-shots');
  setTimeout(() => done(false, 'timeout'), 180000);
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-store-shots-'));
  const written = [];
  try {
    setSetting('quickBar', false); // the floating quick bar would cover the header row
    for (const lang of ['en', 'bs']) {
      setSetting('language', lang);
      const T = TEXT[lang];
      const file = path.join(work, lang, T.file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await buildDemoWorkbook(lang).xlsx.writeFile(file);
      const dir = path.join(out, lang);
      fs.mkdirSync(dir, { recursive: true });

      const doc = await openPath(file);
      if (!doc || !(await Promise.race([doc.ready, sleep(30000).then(() => null)]))) throw new Error('could not open ' + file);
      doc.win.setContentSize(W, H);
      await sleep(800);
      const wc = doc.win.webContents;
      const js = c => wc.executeJavaScript(c);
      const settle = () => js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').then(() => sleep(400));
      const shot = async name => {
        await settle();
        let img = await wc.capturePage();
        const s = img.getSize();
        if (s.width !== OW || s.height !== OH) img = img.resize({ width: OW, height: OH, quality: 'best' });
        fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
        written.push(`${lang}/${name}.png (${s.width}×${s.height} captured)`);
      };
      // centre of a cell on screen (visible header cells; frozen panes have copies)
      const center = a => {
        const mm = /^([A-Z]+)(\d+)$/.exec(a);
        return js(`(() => { const h = [...document.querySelectorAll('.ch')].filter(e => e.textContent === ${JSON.stringify(mm[1])}).map(e => e.getBoundingClientRect()).filter(b => b.width).pop();
          const r = [...document.querySelectorAll('.rh')].filter(e => e.textContent === ${JSON.stringify(mm[2])}).map(e => e.getBoundingClientRect()).filter(b => b.height).pop();
          return h && r ? [Math.round(h.left + h.width / 2), Math.round(r.top + r.height / 2)] : null; })()`);
      };
      const mouse = (type, x, y, extra = {}) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra });
      const clickCell = async a => { const p = await center(a); if (!p) throw new Error('cell not on screen ' + a); mouse('mouseMove', p[0], p[1]); mouse('mouseDown', p[0], p[1]); mouse('mouseUp', p[0], p[1]); await sleep(200); };
      const drag = async (a, b) => {
        const [x0, y0] = await center(a); const [x1, y1] = await center(b);
        mouse('mouseMove', x0, y0); mouse('mouseDown', x0, y0);
        mouse('mouseMove', Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)); await sleep(50);
        mouse('mouseMove', x1, y1); await sleep(50);
        mouse('mouseUp', x1, y1); await sleep(300);
      };
      const key = async (keyCode, modifiers = []) => {
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        await sleep(60);
      };
      const type = async text => { for (const ch of text) await key(ch); };
      const group = async g => { await clickEl(wc, `.gtab[data-group=${g}]`); await sleep(300); };

      // 1. a range selected: Sum, Average and Count in the status bar
      await group('home');
      await drag('C4', 'F15');
      await until(() => js("!!document.querySelector('#status [data-k=sum], #status button')"), 3000);
      await shot('1-sales');

      // 2. a formula being typed, with the function suggestions
      await clickCell('C18');
      await type('=AVER');
      await until(() => js("!document.getElementById('aclist').hidden"), 3000);
      await shot('2-formula');
      await key('Escape');
      await key('Escape');
      await sleep(200);

      // 3. View tab: Freeze panes menu open over the table (the title and header rows are frozen)
      await group('view');
      await clickCell('G16');
      await clickEl(wc, '#options [data-cmd=freeze]');
      await sleep(400);
      await shot('3-freeze');
      await key('Escape');
      await sleep(200);

      // 4. Data tab: a filter on the header row, the Category column's filter open
      await group('data');
      await clickCell('B5');
      await clickEl(wc, '#options [data-cmd=filter]');
      await until(() => js("document.querySelectorAll('#cells .fbtn, .frz .fbtn').length > 0"), 3000);
      await clickEl(wc, '.fbtn[data-fcol="1"]');
      await until(() => js("!!document.querySelector('#filterpop .fp-list label')"), 3000);
      await shot('4-filter');

      // the window stays until the end: closing the last one would quit the app (window-all-closed in a smoke run)
      doc.win.hide();
    }
    done(true, written.join(', '));
  } catch (e) {
    done(false, (e && e.stack) || String(e));
  }
}

module.exports = { runStoreShots, buildDemoWorkbook, size, TEXT };
