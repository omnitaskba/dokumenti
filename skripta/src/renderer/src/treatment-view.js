'use strict';
// Treatment view: the same ProseMirror document shown as a column of scene cards (number, editable heading,
// length in eighths, editable summary). Every edit is a
// transaction on the script's document, so undo/redo, the dirty flag and the navigator work unchanged.
const { TextSelection } = require('prosemirror-state');
const { closeHistory } = require('prosemirror-history');
const { schema } = require('./schema');
const { sceneSummaries, setSummaryTr } = require('./summaries');

// opts: { root, getView, t, lengths: () => Map(blockIndex -> '1 3/8'), numbers: () => Map(blockIndex -> '7A'),
//         moveScene(from, to), jump(blockIndex), undo(), redo(),
//         ai: { status(pos) -> null | 'pending' | 'empty' | 'long' | 'failed', tip() -> string, suggest(k) } }
function createTreatment(opts) {
  const { root, t } = opts;
  let signature = null;
  let internal = false; // a transaction made by this view (do not rebuild the focused field)
  let dragFrom = null;

  const view = () => opts.getView();
  const dispatch = (tr) => { internal = true; try { view().dispatch(tr); } finally { internal = false; } };

  // the document's scenes (with their summary) in order
  function items() {
    const doc = view().state.doc;
    const sums = new Map(sceneSummaries(doc).map(s => [s.index, s]));
    const out = [];
    let k = 0;
    doc.forEach((node, offset, index) => {
      if (node.type.name === 'scene') out.push({ kind: 'scene', k: k++, index, pos: offset, heading: node.textContent, summary: (sums.get(index) || { paragraphs: [] }).paragraphs });
    });
    return out;
  }

  const sceneIndexOf = k => (items().find(x => x.kind === 'scene' && x.k === k) || {}).index;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight, 44) + 'px'; }

  function addButton(afterK) {
    const b = el('button', 'dk-btn tr-add');
    b.type = 'button';
    b.dataset.after = String(afterK);
    b.textContent = '+ ' + t('tr.addScene');
    return b;
  }

  function render(focus) {
    const list = items();
    const lengths = opts.lengths();
    const numbers = opts.numbers();
    root.replaceChildren();
    const col = el('div', 'tr-column');
    let lastK = -1;
    for (const it of list) {
      const card = el('article', 'tr-card dk-panel');
      card.dataset.scene = String(it.k);
      const head = el('div', 'tr-head');
      const grip = el('span', 'tr-grip');
      grip.draggable = true;
      grip.dataset.dkIcon = 'more-vertical';
      grip.title = t('nav.dragHint');
      const num = el('span', 'tr-num', numbers.get(it.index) || String(it.k + 1));
      const input = el('input', 'tr-heading');
      input.value = it.heading;
      input.spellcheck = true;
      input.setAttribute('aria-label', t('el.scene'));
      input.placeholder = t('tr.headingPlaceholder');
      const len = el('span', 'tr-len', lengths.get(it.index) || '');
      const jump = el('button', 'dk-iconbtn tr-jump');
      jump.type = 'button';
      jump.dataset.dkIcon = 'external-link';
      jump.setAttribute('aria-label', t('tr.jump'));
      jump.title = t('tr.jump');
      head.append(grip, num, input, len, jump);
      const ta = el('textarea', 'tr-summary');
      ta.value = it.summary.join('\n\n');
      ta.placeholder = t('tr.summaryPlaceholder');
      ta.spellcheck = true;
      ta.setAttribute('aria-label', t('tr.summary'));
      // AI: "Suggest summary" under an empty summary, and what became of the last suggestion
      const aiRow = el('div', 'tr-ai');
      const suggest = el('button', 'dk-btn tr-suggest');
      suggest.type = 'button';
      suggest.dataset.dkIcon = 'ai';
      suggest.append(el('span', 'label', t('ai.suggest')));
      const status = el('span', 'tr-ai-status');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      aiRow.append(suggest, status);
      card.dataset.pos = String(it.pos);
      card.append(head, ta, aiRow);
      col.append(card, addButton(it.k));
      lastK = it.k;
    }
    if (lastK < 0) col.append(addButton(-1));
    root.append(col);
    try { window.DokumentiIcons.hydrate(root); } catch (e) { /* icons */ }
    for (const ta of root.querySelectorAll('.tr-summary')) autosize(ta);
    refreshAi(list);
    signature = sig(list);
    if (focus) restoreFocus(focus);
  }

  const sig = list => list.map(() => 's').join('|');

  const AI_STATUS = { pending: 'ai.status.pending', empty: 'ai.status.empty', long: 'ai.status.long', failed: 'ai.status.failed' };
  // the AI row of every card: shown only while the summary is empty; the button hidden while its request is on its way
  function refreshAi(list = items()) {
    if (!opts.ai) return;
    const tip = opts.ai.tip();
    for (const it of list) {
      const card = root.querySelector(`.tr-card[data-scene="${it.k}"]`);
      if (!card) continue;
      card.dataset.pos = String(it.pos);
      const row = card.querySelector('.tr-ai');
      const ta = card.querySelector('.tr-summary');
      const empty = !(document.activeElement === ta ? ta.value : it.summary.join('\n')).trim();
      const st = empty ? opts.ai.status(it.pos) : null;
      row.hidden = !empty;
      const b = row.querySelector('.tr-suggest');
      b.hidden = st === 'pending';
      b.title = tip;
      const label = st ? t(AI_STATUS[st]) : '';
      const out = row.querySelector('.tr-ai-status');
      if (out.textContent !== label) out.textContent = label;
      out.classList.toggle('pending', st === 'pending');
    }
  }

  function currentFocus() {
    const a = document.activeElement;
    if (!a || !root.contains(a)) return null;
    const card = a.closest('.tr-card');
    if (!card) return null;
    return { k: Number(card.dataset.scene), field: a.classList.contains('tr-heading') ? 'heading' : 'summary', start: a.selectionStart, end: a.selectionEnd };
  }

  function restoreFocus(f) {
    const card = root.querySelector(`.tr-card[data-scene="${f.k}"]`);
    if (!card) return;
    const field = card.querySelector(f.field === 'heading' ? '.tr-heading' : '.tr-summary');
    field.focus();
    const n = field.value.length;
    try { field.setSelectionRange(Math.min(f.start == null ? n : f.start, n), Math.min(f.end == null ? n : f.end, n)); } catch (e) { /* not a text field */ }
    card.scrollIntoView({ block: 'nearest' });
  }

  // After any document change: rebuild when the structure changed or the change came from elsewhere;
  // for this view's own typing only refresh the other cards' fields.
  function sync() {
    if (root.hidden) return;
    const list = items();
    const focus = currentFocus();
    if (sig(list) !== signature || !internal) { render(focus); return; }
    const lengths = opts.lengths();
    for (const it of list) {
      if (it.kind !== 'scene') continue;
      const card = root.querySelector(`.tr-card[data-scene="${it.k}"]`);
      if (!card) continue;
      const len = card.querySelector('.tr-len');
      if (lengths.has(it.index)) len.textContent = lengths.get(it.index);
      if (focus && focus.k === it.k) continue;
      const h = card.querySelector('.tr-heading');
      if (h.value !== it.heading) h.value = it.heading;
    }
    refreshAi(list);
  }

  function setHeading(k, value) {
    const index = sceneIndexOf(k);
    if (index == null) return;
    const doc = view().state.doc;
    let pos = 0;
    for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
    const node = doc.child(index);
    const text = value.toLocaleUpperCase();
    const tr = view().state.tr;
    if (text) tr.replaceWith(pos + 1, pos + 1 + node.content.size, schema.text(text));
    else tr.delete(pos + 1, pos + 1 + node.content.size);
    dispatch(tr);
  }

  function setSummary(k, text) {
    const index = sceneIndexOf(k);
    if (index == null) return;
    dispatch(setSummaryTr(view().state.tr, index, text));
  }

  // A new empty scene heading after scene k (k = -1: at the end), focus in its heading.
  function addScene(k) {
    const doc = view().state.doc;
    const sums = sceneSummaries(doc);
    let at = doc.content.size;
    if (k >= 0 && k + 1 < sums.length) at = sums[k + 1].pos;
    const tr = view().state.tr.insert(at, schema.nodes.scene.create());
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
    view().dispatch(closeHistory(tr).setMeta('layoutNow', true));
    const newK = k >= 0 ? k + 1 : sceneSummaries(view().state.doc).length - 1;
    render({ k: newK, field: 'heading' });
    return newK;
  }

  function focusCard(k, field = 'heading', atEnd = false) {
    const card = root.querySelector(`.tr-card[data-scene="${k}"]`);
    if (!card) return false;
    const f = card.querySelector(field === 'heading' ? '.tr-heading' : '.tr-summary');
    f.focus();
    const n = atEnd ? f.value.length : (field === 'heading' ? f.value.length : f.value.length);
    f.setSelectionRange(n, n);
    card.scrollIntoView({ block: 'nearest' });
    return true;
  }

  root.addEventListener('input', (e) => {
    const card = e.target.closest('.tr-card');
    if (!card) return;
    const k = Number(card.dataset.scene);
    if (e.target.classList.contains('tr-heading')) {
      const { selectionStart: s, selectionEnd: en } = e.target;
      const up = e.target.value.toLocaleUpperCase();
      if (up !== e.target.value) { e.target.value = up; e.target.setSelectionRange(s, en); }
      setHeading(k, e.target.value);
    } else if (e.target.classList.contains('tr-summary')) {
      autosize(e.target);
      setSummary(k, e.target.value);
      refreshAi();
    }
  });

  root.addEventListener('keydown', (e) => {
    const card = e.target.closest && e.target.closest('.tr-card');
    if (opts.isMod(e) && !e.altKey && (e.key === 'z' || e.key === 'Z' || (e.key === 'y' && !opts.isMod({ metaKey: true, ctrlKey: false })))) {
      e.preventDefault();
      if (e.shiftKey || e.key === 'y') opts.redo(); else opts.undo();
      render(currentFocus());
      return;
    }
    if (!card) return;
    const k = Number(card.dataset.scene);
    const inHeading = e.target.classList.contains('tr-heading');
    if (e.key === 'Enter' && inHeading) { e.preventDefault(); focusCard(k, 'summary', true); return; }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (!e.shiftKey) { if (inHeading) focusCard(k, 'summary', true); else focusCard(k + 1, 'heading'); }
      else if (!inHeading) focusCard(k, 'heading');
      else focusCard(k - 1, 'summary', true);
    }
  });

  root.addEventListener('click', (e) => {
    const add = e.target.closest('.tr-add');
    if (add) { addScene(Number(add.dataset.after)); return; }
    const sug = e.target.closest('.tr-suggest');
    if (sug && opts.ai) { opts.ai.suggest(Number(sug.closest('.tr-card').dataset.scene)); return; }
    const jump = e.target.closest('.tr-jump');
    if (jump) { const card = jump.closest('.tr-card'); opts.jump(sceneIndexOf(Number(card.dataset.scene))); }
  });
  root.addEventListener('dblclick', (e) => {
    const card = e.target.closest('.tr-card');
    if (card && !e.target.closest('input, textarea')) opts.jump(sceneIndexOf(Number(card.dataset.scene)));
  });

  // drag a card (by its grip) to reorder: the navigator's scene move, one undo step
  root.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.tr-card');
    if (!card || !e.target.classList.contains('tr-grip')) return;
    dragFrom = Number(card.dataset.scene);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(dragFrom));
    e.dataTransfer.setDragImage(card, 20, 20);
    card.classList.add('dragging');
  });
  const target = (e) => {
    const card = e.target.closest('.tr-card');
    if (!card) return null;
    const r = card.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    return { card, to: Number(card.dataset.scene) + (after ? 1 : 0), after };
  };
  const clear = () => { for (const c of root.querySelectorAll('.drop-before, .drop-after, .dragging')) c.classList.remove('drop-before', 'drop-after', 'dragging'); };
  root.addEventListener('dragover', (e) => {
    if (dragFrom === null) return;
    e.preventDefault();
    for (const c of root.querySelectorAll('.drop-before, .drop-after')) c.classList.remove('drop-before', 'drop-after');
    const d = target(e);
    if (d) d.card.classList.add(d.after ? 'drop-after' : 'drop-before');
  });
  root.addEventListener('drop', (e) => {
    if (dragFrom === null) return;
    e.preventDefault();
    const d = target(e);
    const from = dragFrom;
    dragFrom = null;
    clear();
    if (d) opts.moveScene(from, d.to);
  });
  root.addEventListener('dragend', () => { dragFrom = null; clear(); });

  return { render, sync, addScene, focusCard, setHeading, setSummary, items, refreshAi: () => { if (!root.hidden) refreshAi(); } };
}

module.exports = { createTreatment };
