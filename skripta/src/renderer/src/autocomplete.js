'use strict';
// Autocomplete for character names, scene headings (INT./EXT. → location → time) and transitions, from
// stats.suggest() of the script. The popup opens while the caret is at the end of such an element and the
// typed text matches; its first match is preselected (Final Draft's rule): Enter or Tab takes it, the arrow
// keys move, Esc closes it. Enter in a character cue, a transition or a heading's time also moves on to the
// next element, as a plain Enter would; with no popup Enter is never taken.
const { Plugin, PluginKey, TextSelection } = require('prosemirror-state');
const { schema } = require('./schema');
const { characterName } = require('../../shared/stats');

const key = new PluginKey('autocomplete');
const PREFIX_RE = /^(INT\.\/EXT\.|EXT\.\/INT\.|I\/E\.?|INT\.|EXT\.|EST\.|ENT\.|EKST\.)\s+/i;

// Speakers before block `index`, nearest first, each once: [last speaker, the one before, …].
function recentSpeakers(doc, index) {
  const out = [];
  for (let i = index - 1; i >= 0 && out.length < 2; i--) {
    const n = doc.child(i);
    if (n.type.name !== 'character') continue;
    const name = characterName(n.textContent);
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

const startsWith = (a, b) => a.toLocaleUpperCase().startsWith(b.toLocaleUpperCase());

// What to offer at the caret: { kind, from, to, typed, items } or null.
function context(state, sugg, prefixes) {
  const sel = state.selection;
  if (!sel.empty || !sugg) return null;
  const $h = sel.$head;
  if ($h.depth !== 1 || !$h.parent.isTextblock) return null;
  const node = $h.parent;
  if ($h.parentOffset !== node.content.size) return null; // only at the end of the element
  const type = node.type.name;
  const text = node.textContent;
  const start = $h.start();
  const end = $h.pos;
  if (type === 'character') {
    const typed = text.replace(/^\s+/, '');
    if (!typed || /\(|\^/.test(typed)) return null;
    const [last, beforeLast] = recentSpeakers(state.doc, $h.index(0));
    const names = sugg.characters.filter(n => startsWith(n, typed));
    const order = [];
    if (beforeLast && names.includes(beforeLast)) order.push(beforeLast);
    for (const n of names) if (n !== last && !order.includes(n)) order.push(n);
    if (last && names.includes(last) && !order.includes(last)) order.push(last);
    return { kind: 'character', from: end - typed.length, to: end, typed, items: order };
  }
  if (type === 'transition') {
    const typed = text.replace(/^\s+/, '');
    if (!typed) return null;
    return { kind: 'transition', from: end - typed.length, to: end, typed, items: sugg.transitions.filter(t => startsWith(t, typed)) };
  }
  if (type === 'scene') {
    const m = PREFIX_RE.exec(text);
    if (!m) {
      if (!text || /\s/.test(text)) return null;
      return { kind: 'prefix', from: start, to: end, typed: text, items: prefixes.filter(p => startsWith(p, text)).map(p => p + ' ') };
    }
    const rest = text.slice(m[0].length);
    const dash = rest.lastIndexOf(' - ');
    if (dash < 0) {
      if (!rest.trim()) return null;
      return { kind: 'location', from: end - rest.length, to: end, typed: rest, items: sugg.locations.filter(l => startsWith(l, rest)) };
    }
    const typed = rest.slice(dash + 3);
    return { kind: 'time', from: end - typed.length, to: end, typed, items: sugg.times.filter(t => startsWith(t, typed)) };
  }
  return null;
}

// options: { suggestions: () => stats.suggest result, prefixes: () => ['INT.', …], onEnterFlow: (state, dispatch) => bool }
function autocompletePlugin({ suggestions, prefixes, enterFlow }) {
  let popup = null;
  let current = null; // { ...context, index }
  let dismissed = null; // "from:text" of the element where Esc closed the popup
  let viewRef = null;

  const close = () => { current = null; if (popup) popup.hidden = true; };

  function render(view) {
    if (!popup) {
      popup = document.createElement('div');
      popup.id = 'autocomplete';
      popup.className = 'dk-panel';
      popup.setAttribute('role', 'listbox');
      popup.hidden = true;
      document.body.append(popup);
      popup.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const item = e.target.closest('[data-i]');
        if (item && current) { current.index = Number(item.dataset.i); accept(viewRef, false); }
      });
    }
    popup.replaceChildren();
    current.items.slice(0, 12).forEach((it, i) => {
      const d = document.createElement('div');
      d.className = 'ac-item';
      d.dataset.i = String(i);
      d.setAttribute('role', 'option');
      d.setAttribute('aria-selected', String(i === current.index));
      d.textContent = it.trimEnd();
      popup.append(d);
    });
    popup.hidden = false;
    const c = view.coordsAtPos(current.from);
    const w = popup.offsetWidth, h = popup.offsetHeight;
    let top = c.bottom + 4;
    if (top + h > innerHeight - 8) top = c.top - h - 4; // above the line near the bottom edge
    top = Math.max(8, Math.min(top, innerHeight - h - 8));
    popup.style.left = Math.max(8, Math.min(c.left - 6, innerWidth - w - 8)) + 'px';
    popup.style.top = top + 'px';
  }

  function refresh(view) {
    viewRef = view;
    const ctx = context(view.state, suggestions(), prefixes());
    const sig = ctx ? `${ctx.from}:${view.state.doc.textBetween(ctx.from, ctx.to)}` : null;
    if (!ctx || !ctx.items.length || (ctx.items.length === 1 && ctx.items[0].trimEnd().toLocaleUpperCase() === ctx.typed.trimEnd().toLocaleUpperCase()) || sig === dismissed || !view.hasFocus()) {
      if (sig !== dismissed) dismissed = null;
      close();
      return;
    }
    const keep = current && current.from === ctx.from && current.kind === ctx.kind ? current.items[current.index] : null;
    current = { ...ctx, index: Math.max(0, keep ? ctx.items.indexOf(keep) : 0) };
    render(view);
  }

  // Takes the highlighted item; withEnter: also go on to the next element where the element is complete.
  function accept(view, withEnter) {
    if (!current) return false;
    const item = current.items[current.index];
    const kind = current.kind;
    let text = item.toLocaleUpperCase();
    if (kind === 'location') text += ' - ';
    const tr = view.state.tr.replaceWith(current.from, current.to, schema.text(text));
    tr.setSelection(TextSelection.create(tr.doc, current.from + text.length));
    close();
    view.dispatch(tr.scrollIntoView());
    if (withEnter && (kind === 'character' || kind === 'transition' || kind === 'time')) enterFlow(view.state, view.dispatch, view);
    return true;
  }

  return new Plugin({
    key,
    props: {
      handleKeyDown(view, e) {
        if (!current || popup.hidden) return false;
        if (e.metaKey || e.ctrlKey || e.altKey) return false;
        const n = Math.min(current.items.length, 12);
        if (e.key === 'ArrowDown') { current.index = (current.index + 1) % n; render(view); return true; }
        if (e.key === 'ArrowUp') { current.index = (current.index - 1 + n) % n; render(view); return true; }
        if (e.key === 'Enter' && !e.shiftKey) return accept(view, true);
        if (e.key === 'Tab' && !e.shiftKey) return accept(view, false);
        if (e.key === 'Escape') { dismissed = `${current.from}:${view.state.doc.textBetween(current.from, current.to)}`; close(); return true; }
        return false;
      },
      handleDOMEvents: { blur: () => { close(); return false; } },
    },
    view(view) {
      viewRef = view;
      return {
        update: v => refresh(v),
        destroy: () => { if (popup) popup.remove(); popup = null; },
      };
    },
  });
}

module.exports = { autocompletePlugin, context, recentSpeakers, PREFIX_RE };
