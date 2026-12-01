'use strict';
/*
 * Column auto-fit, pure parts. Shared by the core (require) and the renderer (<script>, exposes
 * window.TabeleAutofit). The main process collects candidate texts per column (Book.getColumnFitData);
 * the renderer measures them with canvas measureText in the cell's real font and calls fitWidth().
 *
 * Width units: Excel stores column widths in "characters" (max digit width of the default font,
 * 7px for Calibri 11). Tabele renders width w as round(w * 7 + 5) px, the same rule Excel uses on
 * macOS/Windows at 100% for Calibri 11.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleAutofit = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const CHAR_PX = 7;
  const EXTRA_PX = 5;

  function charsToPx(w) { return Math.round(w * CHAR_PX + EXTRA_PX); }
  function pxToChars(px) { return Math.max(0, Math.round(((px - EXTRA_PX) / CHAR_PX) * 100) / 100); }

  const FIT = {
    paddingPx: 10, // 3px cell padding each side, grid line, a little air
    minPx: charsToPx(1.5),
    maxPx: charsToPx(120),
    wrapCapPx: charsToPx(60), // wrapped cells count at most ~60 characters
    indentPx: 9, // per indent level, as rendered
  };

  function lines(text) { return String(text).split('\n'); }

  function longestLine(text) {
    let best = '';
    for (const l of lines(text)) if (l.length > best.length) best = l;
    return best;
  }

  /**
   * Fits one column.
   * cands: [{ text, style }] where style is the compact style description ({b,i,fs,ff,wrap,ind,…}).
   * measure(text, style) -> px width of a single line.
   * Returns the new width in px, or null when the column has no content (reset to default).
   */
  function fitWidth(cands, measure, opts) {
    const o = Object.assign({}, FIT, opts || {});
    let best = -1;
    for (const { text, style } of cands) {
      if (text == null || text === '') continue;
      const st = style || {};
      let w = 0;
      for (const l of lines(text)) w = Math.max(w, measure(l, st));
      if (st.wrap) w = Math.min(w, o.wrapCapPx);
      if (st.ind) w += st.ind * o.indentPx;
      best = Math.max(best, w);
    }
    if (best < 0) return null;
    return Math.max(o.minPx, Math.min(o.maxPx, Math.ceil(best + o.paddingPx)));
  }

  /**
   * Keeps the `keep` longest texts (by character count of the longest line) per style id, so the
   * renderer measures a handful of strings per column instead of every row.
   */
  function makeCollector(keep) {
    keep = keep || 6;
    const byStyle = new Map();
    return {
      add(text, sid) {
        if (text === '') return;
        const len = text.indexOf('\n') >= 0 ? longestLine(text).length : text.length;
        let list = byStyle.get(sid);
        if (!list) byStyle.set(sid, (list = []));
        if (list.length >= keep && len <= list[list.length - 1][0]) return;
        if (list.some(e => e[1] === text)) return;
        list.push([len, text]);
        list.sort((a, b) => b[0] - a[0]);
        if (list.length > keep) list.pop();
      },
      result() {
        const out = [];
        for (const [sid, list] of byStyle) for (const [, text] of list) out.push([text, sid]);
        return out;
      },
    };
  }

  return { CHAR_PX, EXTRA_PX, FIT, charsToPx, pxToChars, fitWidth, longestLine, makeCollector };
}));
