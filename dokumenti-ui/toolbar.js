/*
 * Dokumenti toolbar layout: the two-line toolbar shared by the Dokumenti apps. No dependencies.
 * Browser: <script src="generated/toolbar.js"> exposes window.DokumentiToolbar; Node: require() works.
 *
 *   const layout = DokumentiToolbar.attach(toolbarEl, { primary, groups, options });
 *   layout.refresh();   // after a group switch or relabelling: re-evaluate now (synchronously)
 *   DokumentiToolbar.decide({ inner, gap, primaryOneLine, groupsMin, inset, naturals }) // -> { stacked, multirow }
 *   layout.destroy();
 *
 * Markup (components.css): .dk-toolbar > .dk-toolbar__primary (clusters) + .dk-toolbar__groups (tabs and a
 * card holding the options row, .dk-toolbar__options; several of them may exist, hidden ones are skipped).
 * primary / groups / options default to those classes; each may be an element, a selector (first visible
 * match inside the toolbar) or a function returning the element.
 *
 * opts.otherGroups(measure) (optional): calls measure(el) once for every group that is not shown, el being an
 * options element laid out with that group's content (for apps that render only the shown group). Default: the
 * toolbar's other options elements (hidden ones included) are measured, briefly shown out of flow and invisibly.
 *
 * What it owns (decided from ALL groups at once, so switching the tab never moves or resizes anything):
 * - data-multirow on the toolbar: set while ANY group's options need more than one row beside a ONE-line
 *   primary panel and the groups are not wrapped below it. Decided from widths that do not depend on the
 *   decision (the primary panel's one-line width = sum of its items, every group's max-content width, the
 *   toolbar's width and the groups' flex-basis), so switching it can never flip it back: no feedback loop.
 *   decide() is that rule as a pure function (exported for tests).
 * - in two-line mode: the primary panel's width (its widest line; line 1 = the first cluster, line 2 = the
 *   rest; a row-ending separator does not count) and height (= the options card).
 * - the options' min-height (inline): the tallest group at the current width, and at least the primary panel's
 *   two-line height in two-line mode, so the card (and everything below it) has the same height on every tab.
 *   Rows sit at the top of the card (components.css), level with the primary panel's first line.
 * - data-stacked on the toolbar while the groups are wrapped below the primary panel (same arithmetic; no
 *   shared CSS uses it, an app may restyle the stacked layout with it).
 * - .dk-eol on every cluster in the primary panel and the visible options that ends a visual row.
 * Re-evaluated on window resize, size changes (ResizeObserver) and content changes (MutationObserver:
 * children, text, `hidden`), always in the next animation frame (or after 100 ms where frames are throttled,
 * e.g. an occluded window), never inside an observer callback.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DokumentiToolbar = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const px = v => parseFloat(v) || 0;
  const shown = el => !!el && el.isConnected && el.getClientRects().length > 0;
  const width = el => el.getBoundingClientRect().width;
  const height = el => el.getBoundingClientRect().height;
  const setStyle = (el, prop, value) => { if (el && el.style[prop] !== value) el.style[prop] = value; };

  // the first match that is not hidden; `boxless` also accepts one without a box (display: contents)
  function resolve(toolbar, spec, fallback, boxless = false) {
    if (typeof spec === 'function') return spec() || null;
    if (spec && typeof spec === 'object') return spec;
    for (const el of toolbar.querySelectorAll(spec || fallback)) if (!el.hidden && (boxless || shown(el))) return el;
    return null;
  }

  // the space a cluster's trailing separator (its ::after) takes, including the gap before it
  function separatorWidth(el) {
    if (!el.nextElementSibling) return 0; // components.css: no separator after the last cluster
    const a = getComputedStyle(el, '::after');
    if (a.content === 'none' || a.content === 'normal' || a.display === 'none') return 0;
    return px(a.width) + px(a.marginLeft) + px(a.marginRight) + px(getComputedStyle(el).columnGap);
  }

  // a cluster ends a visual row when the next shown sibling starts left of its right edge (wrapped)
  function markRowEnds(panel) {
    for (const c of panel.querySelectorAll('.dk-cluster')) {
      let eol = false;
      if (shown(c)) {
        let n = c.nextElementSibling;
        while (n && !shown(n)) n = n.nextElementSibling;
        eol = !n || n.getBoundingClientRect().left < c.getBoundingClientRect().right - 1;
      }
      if (c.classList.contains('dk-eol') !== eol) c.classList.toggle('dk-eol', eol);
    }
  }

  // The layout mode, from widths that do not depend on it (so applying it can never flip it back). Pure.
  //   inner: the toolbar's content width; gap: its column gap; primaryOneLine: the primary panel's one-line width;
  //   groupsMin: the groups' flex-basis (or min-width) plus margins; inset: the groups' width minus the options';
  //   naturals: every group's options on one row (max-content), the shown group's and the hidden ones'.
  // stacked: the groups do not fit beside the one-line panel. multirow: not stacked and ANY group needs more
  // than one row beside the one-line panel, so every tab gets the same mode, panel width and positions.
  function decide({ inner, gap = 0, primaryOneLine, groupsMin, inset = 0, naturals = [] }) {
    const besides = inner - primaryOneLine - gap; // the groups' width beside a one-line panel
    const stacked = besides < groupsMin - 0.5;
    const multirow = !stacked && naturals.some(n => n > besides - inset + 0.5);
    return { stacked, multirow };
  }

  function attach(toolbar, opts = {}) {
    if (!toolbar) throw new Error('DokumentiToolbar.attach: no toolbar element');
    let frame = 0;
    let timer = 0;
    let destroyed = false;
    let lastOptions = null;
    const observed = new Set();

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
    const observe = el => { if (ro && el && !observed.has(el)) { observed.add(el); ro.observe(el); } };
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(() => schedule()) : null;

    function schedule() {
      if (destroyed || frame) return;
      frame = requestAnimationFrame(run);
      timer = setTimeout(run, 100); // rAF does not run while the window is hidden or occluded
    }
    function run() {
      cancel();
      update();
    }
    function cancel() {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      frame = timer = 0;
    }

    function oneLine(primary) {
      const items = [...primary.children].filter(shown);
      const cs = getComputedStyle(primary);
      const gap = px(cs.columnGap);
      const padX = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
      const sum = list => list.reduce((a, k) => a + width(k), 0) + Math.max(0, list.length - 1) * gap;
      return { items, padX, sum, width: sum(items) + padX };
    }

    // the shown options on one row (max-content) and at its width without our min-height
    function naturalWidth(el) {
      const prev = el.style.width;
      el.style.width = 'max-content';
      const w = width(el);
      el.style.width = prev;
      return w;
    }
    function naturalHeight(el) {
      const prev = el.style.minHeight;
      el.style.minHeight = '';
      const h = height(el);
      el.style.minHeight = prev;
      return h;
    }
    // every other group's options: opts.otherGroups(measure) calls measure(el) once per group that is not shown
    // (an app that renders only the shown group fills a probe element for the others); default: the toolbar's
    // other options elements (opts.options when it is a selector, else .dk-toolbar__options), hidden ones too
    function eachOther(shownEl, fn) {
      if (typeof opts.otherGroups === 'function') return opts.otherGroups(fn);
      const sel = typeof opts.options === 'string' ? opts.options : '.dk-toolbar__options';
      for (const el of toolbar.querySelectorAll(sel)) if (el !== shownEl) fn(el);
    }
    // a not-shown group's options laid out invisibly, out of flow: on one row (w omitted) or at width w;
    // restored before returning (all synchronous: nothing is painted, ResizeObserver never sees it)
    function probe(el, w) {
      const hidden = el.hidden, css = el.style.cssText;
      el.hidden = false;
      Object.assign(el.style, { position: 'absolute', visibility: 'hidden', left: '0px', top: '0px', minHeight: '', width: w ? w + 'px' : 'max-content' });
      const r = shown(el) ? (w ? height(el) : width(el)) : null;
      el.style.cssText = css;
      el.hidden = hidden;
      return r;
    }

    function update() {
      if (destroyed) return;
      const primary = resolve(toolbar, opts.primary, '.dk-toolbar__primary');
      const groups = resolve(toolbar, opts.groups, '.dk-toolbar__groups', true);
      const options = resolve(toolbar, opts.options, '.dk-toolbar__options');
      if (options !== lastOptions) {
        if (lastOptions) setStyle(lastOptions, 'minHeight', '');
        lastOptions = options;
      }
      [primary, groups, options].forEach(observe);
      if (!primary || !groups || !shown(toolbar) || !shown(primary)) return; // hidden or not built yet: nothing to measure

      // the decision: only widths that do not depend on it, and of EVERY group, so all tabs share one layout
      const tcs = getComputedStyle(toolbar);
      const gcs = getComputedStyle(groups);
      const line = oneLine(primary);
      const input = {
        inner: toolbar.clientWidth - px(tcs.paddingLeft) - px(tcs.paddingRight), gap: px(tcs.columnGap), primaryOneLine: line.width,
        groupsMin: Math.max(px(gcs.flexBasis), px(gcs.minWidth)) + px(gcs.marginLeft) + px(gcs.marginRight),
      };
      const stacked = decide(input).stacked;
      // data-stacked first: an app may lay the stacked groups out differently (e.g. tabs beside the panel)
      if (toolbar.hasAttribute('data-stacked') !== stacked) toolbar.toggleAttribute('data-stacked', stacked);
      let want = false;
      if (options && !stacked) {
        input.inset = width(groups) - width(options);                                 // groups' width minus the options' width
        input.naturals = [naturalWidth(options)];
        eachOther(options, el => { const w = probe(el); if (w !== null) input.naturals.push(w); });
        want = decide(input).multirow;
      }
      if (toolbar.hasAttribute('data-multirow') !== want) toolbar.toggleAttribute('data-multirow', want);

      let own = 0; // the primary panel's own two-line height
      if (want && line.items.length > 1) {
        const [first, ...rest] = line.items;
        const line1 = width(first) - separatorWidth(first);
        const line2 = line.sum(rest) - separatorWidth(rest[rest.length - 1]);
        setStyle(primary, 'width', Math.ceil(Math.max(line1, line2) + line.padX) + 'px');
        // padding, line 1, the line break (::after), line 2
        const cs = getComputedStyle(primary);
        const tallest = list => Math.max(0, ...list.map(height));
        own = px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth) +
          tallest([first]) + px(getComputedStyle(primary, '::after').height) + tallest(rest) + 2 * px(cs.rowGap);
      } else {
        setStyle(primary, 'width', '');
        setStyle(primary, 'height', '');
      }
      if (options) {
        // the card is as tall as the tallest group at this width (and the two-line panel): the same on every tab
        const w = width(options);
        let h = Math.max(own, naturalHeight(options));
        eachOther(options, el => { const v = probe(el, w); if (v !== null) h = Math.max(h, v); });
        setStyle(options, 'minHeight', Math.ceil(h) + 'px');
        if (own) setStyle(primary, 'height', height(options) + 'px');
      }
      if (mo) mo.takeRecords(); // the probes' own mutations (hidden, a probe element) are not content changes

      markRowEnds(primary);
      if (options) markRowEnds(options);
    }

    function refresh() {
      cancel();
      update();
    }

    function destroy() {
      destroyed = true;
      cancel();
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
      window.removeEventListener('resize', schedule);
      if (typeof document !== 'undefined' && document.fonts && document.fonts.removeEventListener) document.fonts.removeEventListener('loadingdone', schedule);
      toolbar.removeAttribute('data-multirow');
      toolbar.removeAttribute('data-stacked');
      const primary = resolve(toolbar, opts.primary, '.dk-toolbar__primary');
      setStyle(primary, 'width', '');
      setStyle(primary, 'height', '');
      if (lastOptions) setStyle(lastOptions, 'minHeight', '');
      for (const c of toolbar.querySelectorAll('.dk-cluster.dk-eol')) c.classList.remove('dk-eol');
    }

    observe(toolbar);
    // content changes (a group re-rendered, a third-party toolbar rebuilt, labels, a group shown or hidden);
    // inline styles and classes this script writes are not observed
    if (mo) mo.observe(toolbar, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', schedule); // the rAF still runs in the same frame, before layout
    if (typeof document !== 'undefined' && document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', schedule);
    schedule();
    return { refresh, destroy, get multirow() { return toolbar.hasAttribute('data-multirow'); } };
  }

  return { attach, decide };
}));
