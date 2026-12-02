/*
 * Dokumenti primary menu layout: the menu strip (options card) under the tab row. No dependencies.
 * Browser: <script src="generated/toolbar.js"> exposes window.DokumentiToolbar; Node: require() works.
 *
 *   const layout = DokumentiToolbar.attach(stripEl, { maxRows, moreLabel, icon, keepOpen });
 *   layout.refresh();   // after a tab switch or relabelling: re-evaluate now (synchronously)
 *   layout.rows         // rows in use now (1..maxRows); layout.hidden: groups in "More" now
 *   layout.closeMore(); layout.destroy();
 *   DokumentiToolbar.plan({ items, gap, available, maxRows, moreWidth }) // the pure decision (unit-tested)
 *
 * Terms: the FILE MENU is the File button's dropdown (filemenu.js). The PRIMARY MENU is the tab row plus the menu
 * strip the tabs are attached to. The strip shows the selected tab's controls in groups (.dk-cluster).
 *
 * The strip's height may differ per tab (one, two or three rows) and the content below follows it. What holds:
 * - a group never splits across rows (groups are flex:none items of a wrapping flex row);
 * - rows are balanced: the strip is filled at the narrowest width that still needs the same number of rows, so a row
 *   never holds a lone stray group when moving one more group down would even the rows out;
 * - more than maxRows (default 3) rows at this width: the lowest-priority groups go into a labelled "More" button at
 *   the end of the last row (a popover holding those groups, one per line), never a fourth row;
 * - for a given tab and width the layout is stable: the decision uses only the strip's own width and the groups'
 *   widths, never its own result, so applying it cannot flip it back (no feedback loop).
 * Priority: data-dk-drop="n" on a group: higher numbers go into More first; without it 0; ties: the later group first.
 *
 * What attach() owns (all inline / own elements, removed by destroy()):
 * - padding-right on the strip (inline), narrowing its content box to the balanced width (only when it wraps);
 * - .dk-eol on every group that ends a visual row: its separator turns transparent but keeps its width;
 * - data-rows="n" on the strip; data-more on it while groups are in More;
 * - the More element (.dk-more: button .dk-more__btn + popover .dk-more__pop), appended as the strip's last child
 *   while needed. The overflowing groups are MOVED into the popover (a comment marks their place) so the app's
 *   delegated event listeners on the strip keep working; they move back on the next evaluation.
 * Re-evaluated on window resize, size changes (ResizeObserver), content changes (MutationObserver: children, text,
 * `hidden`) and font loading, in the next animation frame (or after 100 ms where frames are throttled).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DokumentiToolbar = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const EPS = 0.5;

  // ---------------------------------------------------------------- the pure decision

  // greedy rows (what a wrapping flex row does): items [{ i, w }] -> [[i, …], …]
  function greedy(items, width, gap) {
    const rows = [];
    let row = null, used = 0;
    for (const it of items) {
      if (row && used + gap + it.w <= width + EPS) { row.push(it.i); used += gap + it.w; }
      else { row = [it.i]; rows.push(row); used = it.w; }
    }
    return rows;
  }
  const rowWidth = (row, byI, gap) => row.reduce((a, i) => a + byI.get(i).w, 0) + gap * Math.max(0, row.length - 1);

  /**
   * items: [{ w, sep = 0, drop = 0 }] in order: w = the group's box width INCLUDING its trailing separator (the
   *   separator is the group's ::after), sep = that separator's width with its margins (0 for the last group);
   *   the last visible group shows no separator, so it counts w - sep.
   * gap: the strip's column gap; available: its content width; moreWidth: the More button's width.
   * -> { rows: [[index, …], …] ('more' stands for the More button), hidden: [index, …] (in order),
   *      width: the content width to lay the rows out in (null: one row, use the full width) }
   */
  function plan({ items, gap = 0, available, maxRows = 3, moreWidth = 0 }) {
    const n = items.length;
    if (!n) return { rows: [], hidden: [], width: null };
    const order = items.map((it, i) => ({ i, drop: +it.drop || 0 })).sort((a, b) => b.drop - a.drop || b.i - a.i).map(x => x.i);
    const hidden = new Set();
    const seq = () => {
      const vis = items.map((it, i) => i).filter(i => !hidden.has(i));
      const out = vis.map((i, k) => ({ i, w: k === vis.length - 1 && !hidden.size ? items[i].w - (items[i].sep || 0) : items[i].w }));
      // with More after it, the last visible group's separator is hidden too (components.css)
      if (hidden.size) { const last = out[out.length - 1]; if (last) last.w -= items[last.i].sep || 0; out.push({ i: 'more', w: moreWidth }); }
      return out;
    };
    let s = seq();
    for (const i of order) {
      if (greedy(s, available, gap).length <= maxRows) break;
      if (hidden.size === n - 1) break; // keep at least one group in the strip
      hidden.add(i);
      s = seq();
    }
    const byI = new Map(s.map(it => [it.i, it]));
    let rows = greedy(s, available, gap);
    const hiddenList = [...hidden].sort((a, b) => a - b);
    if (rows.length <= 1) return { rows, hidden: hiddenList, width: null };
    // balance: the narrowest width that still gives this many rows (binary search; fewer px never means fewer rows)
    const k = rows.length;
    let lo = Math.max(...s.map(it => it.w)), hi = available;
    if (greedy(s, lo, gap).length === k) hi = lo;
    for (let step = 0; step < 40 && hi - lo > 0.01; step++) {
      const mid = (lo + hi) / 2;
      if (greedy(s, mid, gap).length <= k) hi = mid; else lo = mid;
    }
    rows = greedy(s, hi, gap);
    const used = Math.max(...rows.map(r => rowWidth(r, byI, gap)));
    // a little slack (so sub-pixel rounding cannot wrap differently), less than any row's room for its next group
    let room = Infinity;
    for (let r = 0; r < rows.length - 1; r++) room = Math.min(room, rowWidth(rows[r], byI, gap) + gap + byI.get(rows[r + 1][0]).w - used);
    const width = Math.min(available, used + Math.min(1, room / 2));
    return { rows, hidden: hiddenList, width };
  }

  // ---------------------------------------------------------------- the DOM side

  const px = v => parseFloat(v) || 0;
  const shown = el => !!el && el.isConnected && el.getClientRects().length > 0;
  const setStyle = (el, prop, value) => { if (el && el.style[prop] !== value) el.style[prop] = value; };

  // the space a group's trailing separator (its ::after) takes, including the gap before it
  function separatorWidth(el) {
    if (!el.classList.contains('dk-cluster')) return 0;
    const a = getComputedStyle(el, '::after');
    if (a.content === 'none' || a.content === 'normal' || a.display === 'none') return 0;
    return px(a.width) + px(a.marginLeft) + px(a.marginRight) + px(getComputedStyle(el).columnGap);
  }

  // a group ends a visual row when the next shown sibling starts left of its right edge (wrapped) or there is none
  function markRowEnds(strip) {
    for (const c of strip.querySelectorAll(':scope > .dk-cluster, .dk-more__pop > .dk-cluster')) {
      let eol = true;
      if (shown(c) && c.parentNode === strip) {
        let nx = c.nextElementSibling;
        while (nx && !shown(nx)) nx = nx.nextElementSibling;
        eol = !nx || nx.getBoundingClientRect().left < c.getBoundingClientRect().right - 1;
      }
      if (c.classList.contains('dk-eol') !== eol) c.classList.toggle('dk-eol', eol);
    }
  }

  function attach(strip, opts = {}) {
    if (!strip) throw new Error('DokumentiToolbar.attach: no strip element');
    const maxRows = opts.maxRows || 3;
    const keepOpen = opts.keepOpen || '[role="menu"], [role="listbox"], [role="dialog"]';
    let frame = 0, timer = 0, destroyed = false;
    let more = null;           // { wrap, btn, pop, label }
    const marks = new Map();   // moved group -> its placeholder comment
    let state = { rows: 1, hidden: [] };

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(() => schedule()) : null;

    function schedule() {
      if (destroyed || frame) return;
      frame = requestAnimationFrame(run);
      timer = setTimeout(run, 100); // rAF does not run while the window is hidden or occluded
    }
    function run() { cancel(); update(); }
    function cancel() {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      frame = timer = 0;
    }

    const label = () => (typeof opts.moreLabel === 'function' ? opts.moreLabel() : opts.moreLabel) || 'More';
    function iconHtml(name) {
      if (typeof opts.icon === 'function') return opts.icon(name);
      const I = typeof window !== 'undefined' && window.DokumentiIcons;
      return I && I.has && I.has(name) ? I.svg(name) : '';
    }

    function ensureMore() {
      if (more && more.wrap.parentNode === strip) {
        if (strip.lastElementChild !== more.wrap) strip.appendChild(more.wrap);
        if (more.text.textContent !== label()) more.text.textContent = label();
        return more;
      }
      const wrap = document.createElement('span');
      wrap.className = 'dk-more';
      wrap.innerHTML = `<button type="button" class="dk-more__btn" aria-haspopup="true" aria-expanded="false">${iconHtml('more')}<span></span>${iconHtml('chevron-down')}</button>` +
        '<div class="dk-more__pop" role="group" hidden></div>';
      const btn = wrap.firstElementChild, pop = wrap.lastElementChild, text = btn.querySelector('span');
      text.textContent = label();
      pop.setAttribute('aria-label', label());
      btn.addEventListener('mousedown', e => e.preventDefault()); // like the strip's other buttons: focus stays put
      btn.addEventListener('click', () => (pop.hidden ? openMore() : closeMore()));
      strip.appendChild(wrap);
      more = { wrap, btn, pop, text };
      return more;
    }

    function placePop() {
      if (!more || more.pop.hidden) return;
      const b = more.btn.getBoundingClientRect();
      const pop = more.pop;
      pop.style.left = '0px';
      pop.style.top = '0px';
      const w = pop.offsetWidth, vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      pop.style.left = Math.round(Math.max(4, Math.min(b.right - w, vw - w - 4))) + 'px';
      pop.style.top = Math.round(b.bottom + 4) + 'px';
      pop.style.maxHeight = Math.max(80, vh - b.bottom - 12) + 'px';
    }
    function openMore() {
      if (!more) return;
      more.pop.hidden = false;
      more.btn.setAttribute('aria-expanded', 'true');
      placePop();
      markRowEnds(strip);
      if (mo) mo.takeRecords();
      document.addEventListener('mousedown', outside, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', closeMore);
    }
    function closeMore() {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', closeMore);
      if (!more || more.pop.hidden) return;
      more.pop.hidden = true;
      more.btn.setAttribute('aria-expanded', 'false');
      if (mo) mo.takeRecords();
    }
    function outside(e) {
      const t = e.target;
      if (!more || more.wrap.contains(t)) return;
      if (t && t.closest && t.closest(keepOpen)) return; // an app popover opened from a control inside More
      closeMore();
    }
    function onKey(e) {
      if (e.key !== 'Escape' || !more) return;
      // an app popover opened from inside More closes first (it handles Escape itself)
      if (document.querySelector(keepOpen) && [...document.querySelectorAll(keepOpen)].some(el => !more.wrap.contains(el) && shown(el))) return;
      const inside = more.wrap.contains(document.activeElement);
      closeMore();
      if (inside) more.btn.focus();
    }

    // every group back in the strip, in its place; the More element out
    function restore() {
      for (const [el, mark] of marks) {
        if (mark.parentNode === strip) strip.replaceChild(el, mark);
        else if (mark.parentNode) mark.remove();
      }
      marks.clear();
      if (more && more.wrap.parentNode) more.wrap.remove();
    }

    function update() {
      if (destroyed) return;
      if (!shown(strip)) return; // hidden or not built yet: nothing to measure
      const active = document.activeElement;
      const popOpen = !!more && !more.pop.hidden && more.wrap.isConnected;
      restore();
      setStyle(strip, 'paddingRight', '');
      const cs = getComputedStyle(strip);
      const groups = [...strip.children].filter(el => !el.hidden && shown(el));
      const box = strip.getBoundingClientRect().width;
      const available = box - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
      const gap = px(cs.columnGap);
      const items = groups.map(el => ({ w: el.getBoundingClientRect().width, sep: el === groups[groups.length - 1] ? 0 : separatorWidth(el), drop: px(el.dataset.dkDrop) }));
      let decision = plan({ items, gap, available, maxRows, moreWidth: 0 });
      if (decision.hidden.length) {
        // it overflows: decide again with the More button's real width (its label depends on the language)
        const m = ensureMore();
        m.pop.hidden = true;
        const moreWidth = m.wrap.getBoundingClientRect().width;
        m.wrap.remove();
        decision = plan({ items, gap, available, maxRows, moreWidth });
      }
      if (decision.hidden.length) {
        const m = ensureMore();
        for (const k of decision.hidden) {
          const el = groups[k];
          const mark = document.createComment('dk-more');
          strip.replaceChild(mark, el);
          marks.set(el, mark);
          m.pop.appendChild(el);
        }
        if (popOpen) { m.pop.hidden = false; m.btn.setAttribute('aria-expanded', 'true'); } else closeMore();
      } else closeMore();
      if (decision.width !== null) {
        const extra = Math.max(0, available - decision.width);
        setStyle(strip, 'paddingRight', (px(cs.paddingRight) + extra).toFixed(2) + 'px');
      }
      const rows = Math.max(1, decision.rows.length);
      if (strip.dataset.rows !== String(rows)) strip.dataset.rows = String(rows);
      if (strip.hasAttribute('data-more') !== !!decision.hidden.length) strip.toggleAttribute('data-more', !!decision.hidden.length);
      state = { rows, hidden: decision.hidden.map(k => groups[k]) };
      markRowEnds(strip);
      placePop();
      if (active && active !== document.activeElement && active.isConnected && strip.contains(active)) active.focus({ preventScroll: true });
      if (mo) mo.takeRecords(); // our own moves are not content changes
    }

    function refresh() { cancel(); update(); }

    function destroy() {
      destroyed = true;
      cancel();
      closeMore();
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
      window.removeEventListener('resize', schedule);
      if (typeof document !== 'undefined' && document.fonts && document.fonts.removeEventListener) document.fonts.removeEventListener('loadingdone', schedule);
      restore();
      setStyle(strip, 'paddingRight', '');
      strip.removeAttribute('data-rows');
      strip.removeAttribute('data-more');
      for (const c of strip.querySelectorAll('.dk-cluster.dk-eol')) c.classList.remove('dk-eol');
    }

    if (ro) ro.observe(strip);
    // content changes (a tab re-rendered, labels, a group shown or hidden); inline styles and classes are not observed
    if (mo) mo.observe(strip, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', schedule);
    if (typeof document !== 'undefined' && document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', schedule);
    schedule();
    return {
      refresh, destroy, closeMore,
      get rows() { return state.rows; },
      get hidden() { return state.hidden.slice(); },
      get moreOpen() { return !!more && !more.pop.hidden && more.wrap.isConnected; },
    };
  }

  return { attach, plan, greedy };
}));
