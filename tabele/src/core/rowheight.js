'use strict';
/*
 * Row height maths (auto row height, wrap text): shared by the renderer (<script>, window.TabeleRowHeight,
 * measures with canvas) and plain Node (tests, with any measure function).
 *
 * Like Excel, a line of an 11 pt font takes 15 pt (20 px); a row is as tall as its tallest cell: wrapped cells
 * take as many lines as their text needs in the column width, other cells one line (plus explicit line breaks).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleRowHeight = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const PAD_X = 6;          // cell padding left + right (px), as drawn by the grid
  const DEFAULT_PX = 20;    // 15 pt
  const MAX_PX = 545;       // Excel's maximum row height, 409 pt

  /** Line height in px for a font size in pt (11 pt -> 20 px). */
  function lineHeightPx(sizePt) {
    return Math.round((sizePt || 11) * (15 / 11) * 4 / 3);
  }

  /** Greedy word wrap of `text` into lines no wider than `width` px; measure(str) -> px. Returns the line count. */
  function wrapLines(text, width, measure) {
    let n = 0;
    for (const para of String(text).split('\n')) {
      if (para === '') { n++; continue; }
      const words = para.split(/(\s+)/);
      let line = '';
      for (const w of words) {
        if (w === '') continue;
        const space = /^\s+$/.test(w);
        if (line === '') line = space ? '' : w;
        else if (measure((line + w).replace(/\s+$/, '')) <= width) line += w;
        else { n++; line = space ? '' : w; }
        // a single word wider than the column breaks inside the word
        while (line && measure(line.replace(/\s+$/, '')) > width && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && measure(line.slice(0, k)) > width) k--;
          n++;
          line = line.slice(k);
        }
      }
      n++;
    }
    return Math.max(1, n);
  }

  /**
   * Height in px for a row from its cells [{text, sizePt, wrap, width}] (width: px available to the cell);
   * measure(text, cell) -> px. Returns null when the row needs no more than the default height.
   */
  function fitRowHeight(cells, measure) {
    let px = 0;
    for (const cell of cells) {
      if (cell.text == null || cell.text === '') { px = Math.max(px, lineHeightPx(cell.sizePt)); continue; }
      const lh = lineHeightPx(cell.sizePt);
      const lines = cell.wrap
        ? wrapLines(cell.text, Math.max(1, (cell.width || 64) - PAD_X), s => measure(s, cell))
        : String(cell.text).split('\n').length;
      px = Math.max(px, lines * lh);
    }
    px = Math.min(MAX_PX, Math.round(px));
    return px <= DEFAULT_PX ? null : px;
  }

  return { PAD_X, DEFAULT_PX, MAX_PX, lineHeightPx, wrapLines, fitRowHeight };
}));
