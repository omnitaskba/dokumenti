'use strict';
/*
 * Quick options bar (floating bar above the selection): which cell commands it can show and in what
 * order. Shared by the main process (require: validating usage counts) and the renderer (<script>,
 * exposes window.TabeleQuickbar). Usage counts live in settings.json under `commandUsage`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleQuickbar = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // initial order (used when there is no history, and to break ties)
  const CANDIDATES = ['bold', 'italic', 'textColor', 'fillColor', 'autofitSelected', 'copy',
    'cut', 'paste', 'clear', 'insertRow', 'insertColumn', 'deleteRow', 'deleteColumn',
    'underline', 'alignLeft', 'alignCenter', 'alignRight', 'wrap', 'mergeCenter', 'borders', 'numFmtCurrency', 'numFmtPercent', 'autoSum',
    'sortAsc', 'sortDesc', 'filter', 'find', 'freezeTopRow', 'hideRow', 'hideColumn'];
  // the "…" menu lists the rest grouped (separators between groups), most used first inside each group
  const GROUPS = {
    format: ['bold', 'italic', 'underline', 'textColor', 'fillColor', 'borders', 'alignLeft', 'alignCenter', 'alignRight', 'wrap', 'mergeCenter', 'numFmtCurrency', 'numFmtPercent'],
    edit: ['copy', 'cut', 'paste', 'clear', 'autoSum'],
    data: ['sortAsc', 'sortDesc', 'filter', 'find'],
    structure: ['insertRow', 'insertColumn', 'deleteRow', 'deleteColumn', 'hideRow', 'hideColumn', 'autofitSelected', 'freezeTopRow'],
  };
  const SHOWN = 6;

  const isCandidate = cmd => CANDIDATES.includes(cmd);
  const validCount = n => Number.isSafeInteger(n) && n >= 0;

  /** True for a plain {cmd: count} object with non-negative integer counts (unknown command names allowed). */
  function validUsage(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    return Object.entries(v).every(([k, n]) => /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(k) && validCount(n));
  }

  /** Top `n` candidates by count (ties: initial order) and the rest, in the same ranking. */
  function rank(counts, n = SHOWN) {
    const c = counts && typeof counts === 'object' ? counts : {};
    const score = k => (validCount(c[k]) ? c[k] : 0);
    const order = CANDIDATES.map((k, i) => [k, i])
      .sort((a, b) => score(b[0]) - score(a[0]) || a[1] - b[1])
      .map(x => x[0]);
    return { shown: order.slice(0, n), more: order.slice(n) };
  }

  /** The "…" items in groups: [[cmd…], …] (group order fixed, ranking order inside each group). */
  function groupMore(more) {
    const out = [];
    for (const list of Object.values(GROUPS)) {
      const g = more.filter(cmd => list.includes(cmd));
      if (g.length) out.push(g);
    }
    const rest = more.filter(cmd => !Object.values(GROUPS).some(l => l.includes(cmd)));
    if (rest.length) out.push(rest);
    return out;
  }

  return { CANDIDATES, SHOWN, GROUPS, isCandidate, validUsage, rank, groupMore };
}));
