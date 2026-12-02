'use strict';
// Page view: paper-shaped pages on the desk, with the page breaks placed by src/shared/paginate.js.
//
// The editor is one ProseMirror column exactly one page wide (white). paginate() runs on the document
// (debounced while typing) and says where each page starts; a widget decoration is put there (between two
// elements, or inside a dialogue that continues on the next page). The widget draws the rest of the page
// (an empty "fill" whose height is measured), the bottom margin, the grey desk between the sheets, the
// next page's top margin with its page number, and the non-editable (MORE) / NAME (CONT'D) lines.
// After every view update a measuring pass (one layout read, then writes into the widgets' own DOM, which
// ProseMirror ignores) sets the fill heights so every page is exactly one sheet tall, and lines up the two
// columns of dual dialogue. Scene numbers are node attributes shown by CSS.
const { Plugin, PluginKey } = require('prosemirror-state');
const { Decoration, DecorationSet } = require('prosemirror-view');
const { fromPM, blockStarts } = require('./convert');
const { speechAt } = require('./flow');
const layout = require('../../shared/layout');

const key = new PluginKey('pages');
const PX_PER_IN = 96;
const LINE = PX_PER_IN / layout.LINES_PER_INCH; // 16 CSS px
const CH = PX_PER_IN / layout.CHARS_PER_INCH; // 9.6 CSS px
const DESK = 28; // grey gap between two sheets (CSS px)

function geometry(paperName) {
  const p = layout.PAPER[paperName] || layout.PAPER.letter;
  const lines = layout.linesPerPage(p);
  const top = p.top * PX_PER_IN;
  const pageH = p.height * PX_PER_IN;
  const contentH = lines * LINE;
  return { paper: p, lines, top, pageH, pageW: p.width * PX_PER_IN, contentH, foot: Math.max(0, pageH - top - contentH) };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function lineEl(cls, line) {
  const d = el('div', cls);
  d.style.paddingLeft = (line.col * CH) + 'px';
  for (const r of line.runs || []) {
    let s = el('span', null, r.text);
    if (r.bold) s.style.fontWeight = 'bold';
    if (r.italic) s.style.fontStyle = 'italic';
    if (r.underline) s.style.textDecoration = 'underline';
    d.append(s);
  }
  if (!(line.runs || []).length) d.append(el('span', null, line.text || ''));
  return d;
}

// The widget between page n-1 and page n.
function gapWidget({ number, more, contd, inline, blockCol, geo }) {
  return () => {
    const w = el(inline ? 'span' : 'div', 'pg-gap' + (inline ? ' pg-inline' : ''));
    w.contentEditable = 'false';
    w.dataset.page = String(number);
    if (inline) { w.style.marginLeft = (-blockCol * CH) + 'px'; w.style.width = geo.pageW + 'px'; }
    if (more) w.append(lineEl('pg-line pg-more', more));
    const fill = el('div', 'pg-fill');
    fill.style.height = '0px';
    const foot = el('div', 'pg-foot');
    foot.style.height = geo.foot + 'px';
    const desk = el('div', 'pg-desk');
    desk.style.height = DESK + 'px';
    const head = el('div', 'pg-head');
    head.style.height = geo.top + 'px';
    head.append(el('span', 'pg-num', number + '.'));
    w.append(fill, foot, desk, head);
    if (contd) w.append(lineEl('pg-line pg-contd', contd));
    return w;
  };
}

function endWidget(geo) {
  return () => {
    const w = el('div', 'pg-end');
    w.contentEditable = 'false';
    const fill = el('div', 'pg-fill');
    fill.style.height = '0px';
    const foot = el('div', 'pg-foot');
    foot.style.height = geo.foot + 'px';
    w.append(fill, foot);
    return w;
  };
}

function dualWidget(cls, group) {
  return () => {
    const w = el('div', cls);
    w.contentEditable = 'false';
    w.dataset.group = String(group);
    return w;
  };
}

const lineText = l => (l.runs || []).map(r => r.text).join('');

// Decorations for a pagination result on the ProseMirror document it was computed from.
function buildDecorations(pmDoc, result, opts) {
  const geo = geometry(opts.paper);
  const starts = blockStarts(pmDoc);
  const decos = [];
  const seenBlock = new Set();
  const consumed = new Map(); // blockIndex -> characters of its text already placed on earlier pages
  const blockText = i => pmDoc.child(i).textContent;
  const sceneNums = new Map();
  result.pages.forEach((page, pi) => {
    let first = null;
    let contd = null;
    for (const line of page.lines) {
      if (line.generated === 'contd' && !first) { contd = line; continue; }
      if (line.blockIndex == null || line.blockIndex < 0 || line.generated) continue;
      if (!first) first = line;
      if (line.sceneNumber && line.type === 'scene' && !sceneNums.has(line.blockIndex)) sceneNums.set(line.blockIndex, String(line.sceneNumber));
    }
    if (pi > 0 && first) {
      const prev = result.pages[pi - 1];
      const moreLine = prev.lines.filter(l => l.generated === 'more').pop() || null;
      const b = first.blockIndex;
      const split = seenBlock.has(b) && b < pmDoc.childCount && pmDoc.child(b).isTextblock;
      let pos;
      const node = b < pmDoc.childCount ? pmDoc.child(b) : null;
      if (split) {
        const text = blockText(b);
        let off = consumed.get(b) || 0;
        while (off < text.length && /\s/.test(text[off])) off++;
        pos = starts[b] + 1 + Math.min(off, node.content.size);
      } else {
        pos = b < starts.length ? starts[b] : pmDoc.content.size;
        if (node) decos.push(Decoration.node(starts[b], starts[b] + node.nodeSize, { class: 'page-top' }));
      }
      const type = node ? node.type.name : 'action';
      const spec = layout.ELEMENTS[type] || layout.ELEMENTS.action;
      decos.push(Decoration.widget(pos, gapWidget({ number: page.number, more: moreLine, contd, inline: split, blockCol: spec.col, geo }), {
        side: -1, key: `gap:${page.number}:${split ? 'i' : 'b'}:${moreLine ? lineText(moreLine) : ''}:${contd ? lineText(contd) : ''}:${opts.paper}`,
        ignoreSelection: true, stopEvent: () => true, marks: [],
      }));
    }
    // account the text of each block placed on this page (for a split further on)
    for (const line of page.lines) {
      if (line.blockIndex == null || line.blockIndex < 0 || line.generated) continue;
      seenBlock.add(line.blockIndex);
      const text = blockText(line.blockIndex);
      const lt = lineText(line);
      let off = consumed.get(line.blockIndex) || 0;
      if (lt) {
        const at = text.indexOf(lt, off);
        if (at >= 0) off = at + lt.length;
        else off += lt.length;
      }
      consumed.set(line.blockIndex, off);
    }
  });
  decos.push(Decoration.widget(pmDoc.content.size, endWidget(geo), { side: 1, key: 'end:' + opts.paper, ignoreSelection: true, stopEvent: () => true }));

  // scene numbers (shown left and right by CSS)
  if (opts.sceneNumbers) {
    pmDoc.forEach((node, offset, i) => {
      if (node.type.name !== 'scene') return;
      const num = node.attrs.sceneNumber || sceneNums.get(i);
      if (num) decos.push(Decoration.node(offset, offset + node.nodeSize, { 'data-num': String(num), class: 'numbered' }));
    });
  }
  // dual dialogue: left and right columns, lined up by the measuring pass
  let group = 0;
  pmDoc.forEach((node, offset, i) => {
    if (node.type.name !== 'character' || !node.attrs.dual) return;
    const right = speechAt(pmDoc, i);
    const left = speechAt(pmDoc, i - 1);
    if (!right || !left) return;
    group++;
    for (let j = left.start; j < left.end; j++) decos.push(Decoration.node(starts[j], starts[j] + pmDoc.child(j).nodeSize, { class: 'dual-l', 'data-dgl': String(group) }));
    for (let j = right.start; j < right.end; j++) decos.push(Decoration.node(starts[j], starts[j] + pmDoc.child(j).nodeSize, { class: 'dual-r', 'data-dgr': String(group) }));
    decos.push(Decoration.widget(starts[right.start], dualWidget('dual-pull', group), { side: -3, key: 'pull:' + group, ignoreSelection: true }));
    const after = right.end < starts.length ? starts[right.end] : pmDoc.content.size;
    decos.push(Decoration.widget(after, dualWidget('dual-push', group), { side: -2, key: 'push:' + group, ignoreSelection: true }));
  });
  return DecorationSet.create(pmDoc, decos);
}

// The measuring pass: dual columns first, then the page fills. All reads, then all writes.
function measure(view, opts) {
  const root = view.dom;
  const z = opts.zoom || 1;
  const geo = geometry(opts.paper);
  const rootTop = root.getBoundingClientRect().top;
  const y = r => (r - rootTop) / z;
  // dual dialogue
  const pulls = root.querySelectorAll('.dual-pull');
  if (pulls.length) {
    const writes = [];
    for (const pull of pulls) {
      const g = pull.dataset.group;
      const L = root.querySelectorAll(`[data-dgl="${g}"]`), R = root.querySelectorAll(`[data-dgr="${g}"]`);
      const push = root.querySelector(`.dual-push[data-group="${g}"]`);
      if (!L.length || !R.length) continue;
      const lTop = y(L[0].getBoundingClientRect().top), lBottom = y(L[L.length - 1].getBoundingClientRect().bottom);
      const rTop = y(R[0].getBoundingClientRect().top), rBottom = y(R[R.length - 1].getBoundingClientRect().bottom);
      const mt = parseFloat(getComputedStyle(R[0]).marginTop) || 0;
      // the right column's height does not depend on the pull; its top should equal the left's top
      const rh = rBottom - rTop;
      const pullPx = (lBottom - lTop) + mt;
      writes.push(() => { pull.style.marginBottom = (-pullPx) + 'px'; if (push) push.style.height = Math.max(0, (lBottom - lTop) - rh) + 'px'; });
    }
    for (const w of writes) w();
  }
  // page fills
  const gaps = [...root.querySelectorAll('.pg-gap, .pg-end')];
  if (!gaps.length) return;
  const rects = gaps.map(g => y(g.getBoundingClientRect().top));
  const pad = parseFloat(getComputedStyle(root).paddingTop) || geo.top;
  let delta = 0;
  let pageTop = pad; // content top of the current page
  const fills = [];
  gaps.forEach((g, i) => {
    const fill = g.querySelector(':scope > .pg-fill');
    const old = parseFloat(fill.style.height) || 0;
    const moreEl = g.querySelector(':scope > .pg-more');
    const moreH = moreEl ? LINE : 0;
    const t = rects[i] + delta;
    const h = Math.max(0, pageTop + geo.contentH - (t + moreH));
    fills.push([fill, h]);
    delta += h - old;
    pageTop = t + moreH + h + geo.foot + DESK + geo.top;
  });
  for (const [fill, h] of fills) { const v = h.toFixed(2) + 'px'; if (fill.style.height !== v) fill.style.height = v; }
}

// opts: () => { paper, sceneNumbers, zoom, titlePage }; onResult(result, blocks)
function pagesPlugin({ options, onResult, paginate, delay = 300 }) {
  return new Plugin({
    key,
    state: {
      init: () => ({ deco: DecorationSet.empty, result: null, version: 0, urgent: false }),
      apply(tr, prev) {
        const meta = tr.getMeta(key);
        if (meta) return { deco: meta.deco, result: meta.result, version: prev.version + 1, urgent: false };
        if (!tr.docChanged) return prev;
        return { ...prev, deco: prev.deco.map(tr.mapping, tr.doc), urgent: prev.urgent || !!tr.getMeta('layoutNow') };
      },
    },
    props: { decorations: state => key.getState(state).deco },
    view(view) {
      let timer = null;
      let frame = 0;
      const run = () => {
        timer = null;
        if (view.isDestroyed) return;
        const o = options();
        const blocks = fromPM(view.state.doc);
        let result;
        try { result = paginate({ titlePage: o.titlePage || {}, blocks }, { paper: o.paper, sceneNumbers: o.sceneNumbers }); } catch (e) { console.error('[skripta] pagination failed: ' + (e && e.stack || e)); return; }
        const deco = buildDecorations(view.state.doc, result, o);
        view.dispatch(view.state.tr.setMeta(key, { deco, result }).setMeta('addToHistory', false));
        if (onResult) onResult(result, blocks);
      };
      const schedule = (now) => {
        clearTimeout(timer);
        timer = setTimeout(run, now ? 0 : delay);
      };
      const remeasure = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; if (!view.isDestroyed) measure(view, options()); });
      };
      schedule(true);
      const api = { schedule, remeasure, runNow: run };
      view.__pages = api;
      return {
        update(v, prevState) {
          if (v.state.doc !== prevState.doc) schedule(!!key.getState(v.state).urgent);
          remeasure();
        },
        destroy() { clearTimeout(timer); if (frame) cancelAnimationFrame(frame); },
      };
    },
  });
}

function pagesState(state) { return key.getState(state); }

module.exports = { pagesPlugin, pagesState, buildDecorations, measure, geometry, key, LINE, CH, PX_PER_IN, DESK };
