'use strict';
/*
 * Print / PDF: a print-clean HTML rendering of a sheet range, paginated here (not by the browser) so that rows
 * are never cut across pages, frozen top rows repeat on every page, and "page n of m" is exact.
 *
 *   paginate(rowHeights, colWidths, opts) -> pages [{rows: [i…], cols: [j…], n}] (down, then over)
 *   buildPrintHtml(book, si, opts)         -> { html, pages, scale }
 *
 * Units are CSS px (96 per inch). A4 = 210 × 297 mm.
 */
const { describeStyle } = require('./style');

const MM = 96 / 25.4;
const PAPER = { A4: [210, 297] };
const MARGIN_MM = 12;
const BAND_MM = 8; // header / footer band

/** Printable area in px for paper + orientation (+ header/footer bands). */
function pageBox({ paper = 'A4', landscape = false, headers = true } = {}) {
  let [w, h] = PAPER[paper] || PAPER.A4;
  if (landscape) [w, h] = [h, w];
  const contentW = (w - 2 * MARGIN_MM) * MM;
  const contentH = (h - 2 * MARGIN_MM - (headers ? 2 * BAND_MM : 0)) * MM;
  return { wMM: w, hMM: h, contentW: Math.floor(contentW), contentH: Math.floor(contentH) };
}

/** Splits sizes into consecutive groups whose sum fits `cap` (an item larger than cap gets a group of its own). */
function split(sizes, cap) {
  const groups = [];
  let cur = [], used = 0;
  sizes.forEach((s, i) => {
    if (cur.length && used + s > cap) { groups.push(cur); cur = []; used = 0; }
    cur.push(i);
    used += s;
  });
  if (cur.length) groups.push(cur);
  return groups;
}

/**
 * rowHeights / colWidths: px of the printed rows / columns (already without hidden ones), scaled.
 * repeat: how many of the first rows are a header repeated on every page (they are on page 1 anyway).
 * Rows are never split: a page holds whole rows only. Returns pages ordered down, then over.
 */
function paginate(rowHeights, colWidths, { contentW, contentH, repeat = 0 }) {
  const head = rowHeights.slice(0, repeat);
  const headH = head.reduce((a, b) => a + b, 0);
  const body = rowHeights.slice(repeat);
  const rowGroups = body.length ? split(body, Math.max(1, contentH - headH)).map(g => g.map(i => i + repeat)) : [[]];
  const colGroups = colWidths.length ? split(colWidths, Math.max(1, contentW)) : [[]];
  const headRows = head.map((_, i) => i);
  const pages = [];
  for (const cols of colGroups) for (const rows of rowGroups) pages.push({ rows: [...headRows, ...rows], cols });
  pages.forEach((p, i) => { p.n = i + 1; });
  return pages;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);

function cellCss(d) {
  let s = '';
  if (d.b) s += 'font-weight:700;';
  if (d.i) s += 'font-style:italic;';
  const deco = [d.u && 'underline', d.s && 'line-through'].filter(Boolean).join(' ');
  if (deco) s += `text-decoration:${deco};`;
  if (d.fs) s += `font-size:${d.fs}pt;`;
  if (d.ff) s += `font-family:'${String(d.ff).replace(/['"<>\\;]/g, '')}',Calibri,Carlito,Arial,sans-serif;`;
  if (d.fc) s += `color:${d.fc};`;
  if (d.bg) s += `background:${d.bg};`;
  if (d.bt) s += `border-top:${d.bt};`;
  if (d.bb) s += `border-bottom:${d.bb};`;
  if (d.bl) s += `border-left:${d.bl};`;
  if (d.br) s += `border-right:${d.br};`;
  if (d.va) s += `vertical-align:${d.va === 'top' ? 'top' : (d.va === 'middle' || d.va === 'center') ? 'middle' : 'bottom'};`;
  if (d.ind) s += `padding-left:${3 + d.ind * 9}px;`;
  return s;
}

/**
 * opts: { range: {r0,c0,r1,c1} | null (used range), landscape, fitWidth, gridlines, headers, title, pageLabel(n, m) }.
 * book: a Book. Returns { html, pages: count, scale }.
 */
function buildPrintHtml(book, si, opts = {}) {
  const ws = book._ws(si);
  const info = book.getSheetInfo(si);
  const range = opts.range || book.usedRange(si);
  const box = pageBox({ landscape: !!opts.landscape, headers: opts.headers !== false });
  const rows = [], cols = [];
  if (range) {
    for (let r = range.r0; r <= range.r1; r++) {
      const h = info.rowHeights[r] !== undefined ? info.rowHeights[r] : info.defaultRowHeight;
      if (h > 0) rows.push({ r, h });
    }
    for (let c = range.c0; c <= range.c1; c++) {
      const w = info.colWidths[c] !== undefined ? info.colWidths[c] : info.defaultColWidth;
      if (w > 0) cols.push({ c, w });
    }
  }
  // frozen top rows repeat on every page (when they are part of the printed range or above it)
  const fr = info.freeze ? info.freeze.rows : 0;
  let repeatRows = [];
  if (fr > 0 && range) {
    for (let r = 0; r < fr; r++) {
      const h = info.rowHeights[r] !== undefined ? info.rowHeights[r] : info.defaultRowHeight;
      if (h > 0) repeatRows.push({ r, h });
    }
  }
  const body = rows.filter(x => !repeatRows.some(y => y.r === x.r));
  const allRows = [...repeatRows, ...body];
  const totalW = cols.reduce((a, b) => a + b.w, 0);
  const scale = opts.fitWidth && totalW > box.contentW ? box.contentW / totalW : 1;
  const pages = paginate(allRows.map(x => x.h * scale), cols.map(x => x.w * scale),
    { contentW: box.contentW, contentH: box.contentH, repeat: repeatRows.length });

  // merged areas: master -> [r0,c0,r1,c1]
  const merges = info.merges;
  const mergeOf = new Map();
  for (const m of merges) for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) mergeOf.set(r * 16384 + c, m);

  const styleCache = new Map();
  const css = style => {
    if (!style) return '';
    let s = styleCache.get(style);
    if (s === undefined) { s = cellCss(describeStyle(style)); styleCache.set(style, s); }
    return s;
  };
  const cellAt = (r, c) => { const row = ws._rows[r]; return row ? row._cells[c] : undefined; };
  const label = opts.pageLabel || ((n, m) => `${n} / ${m}`);
  const m = pages.length;
  const gl = opts.gridlines !== false;
  let html = '';
  for (const p of pages) {
    const pr = p.rows.map(i => allRows[i]);
    const pc = p.cols.map(j => cols[j]);
    const rowPos = new Map(pr.map((x, i) => [x.r, i]));
    const colPos = new Map(pc.map((x, j) => [x.c, j]));
    let t = `<table class="${gl ? 'gl' : ''}" style="width:${pc.reduce((a, b) => a + b.w, 0)}px"><colgroup>` +
      pc.map(x => `<col style="width:${x.w}px">`).join('') + '</colgroup>';
    const covered = new Set();
    for (let i = 0; i < pr.length; i++) {
      const { r, h } = pr[i];
      t += `<tr style="height:${h}px">`;
      for (let j = 0; j < pc.length; j++) {
        const { c } = pc[j];
        if (covered.has(i * 100000 + j)) continue;
        const mg = mergeOf.get(r * 16384 + c);
        let rs = 1, cs = 1, src = { r, c };
        if (mg) {
          // the visible part of a merged area on this page: spans from here over its rows/columns on the page
          const firstRowHere = pr.findIndex(x => x.r >= mg[0] && x.r <= mg[2]);
          const firstColHere = pc.findIndex(x => x.c >= mg[1] && x.c <= mg[3]);
          if (firstRowHere !== i || firstColHere !== j) continue;
          for (let k = i + 1; k < pr.length && pr[k].r <= mg[2] && pr[k].r >= mg[0]; k++) rs++;
          for (let k = j + 1; k < pc.length && pc[k].c <= mg[3] && pc[k].c >= mg[1]; k++) cs++;
          for (let a = 0; a < rs; a++) for (let b = 0; b < cs; b++) if (a || b) covered.add((i + a) * 100000 + j + b);
          src = { r: mg[0], c: mg[1] };
        }
        const cell = cellAt(src.r, src.c);
        // a merged area's text prints in the page part that holds its top-left cell
        const showText = !mg || (rowPos.has(mg[0]) && colPos.has(mg[1]));
        let text = '', kind = '';
        if (cell && showText) {
          text = book.getText(si, src.r, src.c);
          const v = book.getValue(si, src.r, src.c);
          kind = typeof v === 'number' ? 'n' : (typeof v === 'boolean' || (v && v.error)) ? 'b' : 's';
        }
        const d = cell ? describeStyle(cell.style) : {};
        let ha = d.ha || (kind === 'n' ? 'right' : kind === 'b' ? 'center' : 'left');
        if (ha === 'centerContinuous') ha = 'center';
        if (!['left', 'center', 'right', 'justify'].includes(ha)) ha = 'left';
        const next = !mg && j + 1 < pc.length ? cellAt(r, pc[j + 1].c) : null;
        const overflow = text && !d.wrap && ha === 'left' && !mg && (!next || next.value == null || next.value === '');
        const cls = [d.wrap ? 'w' : '', overflow ? 'ov' : ''].filter(Boolean).join(' ');
        t += `<td${rs > 1 ? ` rowspan="${rs}"` : ''}${cs > 1 ? ` colspan="${cs}"` : ''}${cls ? ` class="${cls}"` : ''} style="text-align:${ha};${cell ? css(cell.style) : ''}">` +
          (text ? `<div>${esc(text)}</div>` : '') + '</td>';
      }
      t += '</tr>';
    }
    t += '</table>';
    html += `<section class="page">` +
      (opts.headers !== false ? `<header>${esc(opts.title || '')}</header>` : '') +
      `<div class="body"><div class="zoom" style="zoom:${scale}">${t}</div></div>` +
      (opts.headers !== false ? `<footer>${esc(label(p.n, m))}</footer>` : '') + '</section>';
  }
  const size = `${box.wMM}mm ${box.hMM}mm`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(opts.title || '')}</title><style>
@page { size: ${size}; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font: 11pt Calibri, Carlito, "Helvetica Neue", Arial, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: ${box.wMM}mm; height: ${box.hMM}mm; padding: ${MARGIN_MM}mm; overflow: hidden; break-after: page; page-break-after: always; display: flex; flex-direction: column; }
.page:last-child { break-after: auto; page-break-after: auto; }
header, footer { height: ${BAND_MM}mm; flex: none; display: flex; align-items: center; font: 9pt "Helvetica Neue", Arial, sans-serif; color: #555; }
header { justify-content: flex-start; align-items: flex-start; }
footer { justify-content: center; align-items: flex-end; }
.body { flex: none; height: ${box.contentH}px; width: ${box.contentW}px; overflow: hidden; }
table { border-collapse: collapse; table-layout: fixed; }
td { padding: 0 3px 1px; overflow: hidden; white-space: pre; vertical-align: bottom; line-height: 1.2; border: 0; }
td > div { overflow: hidden; }
td.ov, td.ov > div { overflow: visible; }
td.w { white-space: pre-wrap; word-break: break-word; }
table.gl td { border: 1px solid #c8c8c8; }
</style></head><body>${html}</body></html>`;
  return { html: doc, pages: pages.length, scale, box };
}

module.exports = { MM, pageBox, paginate, buildPrintHtml, MARGIN_MM, BAND_MM };
