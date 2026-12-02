/*
 * Dokumenti file menu: the dropdown of the filled File button at the start of the tab row. No dependencies.
 * Browser: <script src="generated/filemenu.js"> exposes window.DokumentiFileMenu; Node: require() works (the pure
 * helpers only).
 *
 *   const fm = DokumentiFileMenu.attach(fileButton, {
 *     items,          // array or () => array of { id, icon, labelKey, shortcut?, disabled?, separatorBefore? }
 *                     //   (`cmd` is accepted for `id`; `label` for a ready string instead of labelKey;
 *                     //    disabled may be a function () => boolean, read each time the menu opens)
 *     t,              // labelKey -> text (the app's translator)
 *     onSelect,       // (id, item) => …: called after the menu has closed and focus is back
 *     icon,           // optional name -> svg markup (default: DokumentiIcons.svg)
 *     shortcutLabel,  // optional mac-glyph shortcut -> displayed text (e.g. "⇧⌘S" -> "Ctrl+Shift+S" on Windows)
 *     returnFocus,    // optional element or () => element focused after an item is chosen or the menu is closed
 *                     //   by a click outside it (default: whatever had focus before the menu opened); Escape and
 *                     //   Tab always return focus to the File button
 *     ariaLabel,      // optional () => text for the menu (default: the button's text)
 *   });
 *   fm.open({ focus: 'first' | 'last' | 'menu' }); fm.close(); fm.isOpen; fm.refresh(); fm.destroy();
 *
 * Markup the app provides (components.css .dk-filebtn): a <button class="dk-filebtn"> with an icon, its text and
 * a chevron. attach() sets aria-haspopup="menu", aria-expanded and aria-controls on it, and builds the menu
 * (<div class="dk-menu" role="menu">, appended to <body>, position: fixed) each time it opens.
 * Behaviour: opens on click and on Enter / Space / ArrowDown (ArrowUp: last item); ArrowUp / ArrowDown move (wrapping,
 * disabled items skipped), Home / End, Enter / Space activate, Escape or Tab close and return focus to the File
 * button; a click outside closes; a window blur or resize closes. The menu is kept inside the window: shifted left
 * when it would cross the right edge, and scrolls when the window is too short.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DokumentiFileMenu = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  /** Normalises the app's list: { id, icon, label, shortcut, disabled, separatorBefore }; drops leading separators. */
  function normalize(list, t = k => k) {
    const out = [];
    for (const it of list || []) {
      if (!it) continue;
      const id = it.id !== undefined ? it.id : it.cmd;
      if (id === undefined || id === null) throw new Error('DokumentiFileMenu: an item without id/cmd');
      const disabled = typeof it.disabled === 'function' ? !!it.disabled() : !!it.disabled;
      out.push({ id: String(id), icon: it.icon || null, label: it.label !== undefined ? String(it.label) : t(it.labelKey),
        shortcut: it.shortcut || '', disabled, separatorBefore: !!it.separatorBefore && out.length > 0, source: it });
    }
    return out;
  }

  /** The next enabled index from `from` in direction dir (+1 / -1), wrapping; -1 when none is enabled.
   *  from = -1 with dir +1 gives the first enabled item; from = items.length with dir -1 the last. */
  function nextIndex(items, from, dir) {
    const n = items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((from + dir * k) % n + n) % n;
      if (!items[i].disabled) return i;
    }
    return -1;
  }

  /** Where the menu goes: below the anchor, left-aligned, inside the viewport (pure; numbers in CSS px). */
  function place({ anchor, menu, viewport, margin = 4, offset = 4 }) {
    const left = Math.max(margin, Math.min(anchor.left, viewport.width - menu.width - margin));
    const top = anchor.bottom + offset;
    const maxHeight = Math.max(60, viewport.height - top - margin);
    return { left: Math.round(left), top: Math.round(top), maxHeight: Math.floor(maxHeight) };
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let uid = 0;

  function attach(button, opts = {}) {
    if (!button) throw new Error('DokumentiFileMenu.attach: no button');
    const id = 'dk-filemenu-' + (++uid);
    let menu = null, items = [], prevFocus = null, destroyed = false;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', id);

    const t = k => (typeof opts.t === 'function' ? opts.t(k) : k);
    const iconHtml = name => {
      if (!name) return '';
      if (typeof opts.icon === 'function') return opts.icon(name);
      const I = window.DokumentiIcons;
      return I ? I.svg(name) : '';
    };
    const kbd = s => (s && typeof opts.shortcutLabel === 'function' ? opts.shortcutLabel(s) : s || '');
    const list = () => normalize(typeof opts.items === 'function' ? opts.items() : opts.items, t);
    const elements = () => (menu ? [...menu.querySelectorAll('.dk-menu__item')] : []);

    function build() {
      items = list();
      const el = document.createElement('div');
      el.className = 'dk-menu';
      el.id = id;
      el.setAttribute('role', 'menu');
      el.setAttribute('tabindex', '-1');
      el.setAttribute('aria-label', typeof opts.ariaLabel === 'function' ? opts.ariaLabel() : button.textContent.trim());
      el.innerHTML = items.map((it, i) => (it.separatorBefore ? '<div class="dk-menu__sep" role="separator"></div>' : '') +
        `<button type="button" class="dk-menu__item" role="menuitem" tabindex="-1" data-id="${esc(it.id)}" data-i="${i}"` +
        `${it.disabled ? ' aria-disabled="true"' : ''}><span class="dk-menu__icon">${iconHtml(it.icon)}</span>` +
        `<span class="dk-menu__label">${esc(it.label)}</span>${it.shortcut ? `<kbd class="dk-menu__kbd">${esc(kbd(it.shortcut))}</kbd>` : ''}</button>`).join('');
      el.addEventListener('mousedown', e => e.preventDefault()); // focus stays on the item / menu
      el.addEventListener('click', e => {
        const b = e.target.closest('.dk-menu__item');
        if (b) activate(+b.dataset.i);
      });
      el.addEventListener('mousemove', e => {
        const b = e.target.closest('.dk-menu__item');
        if (b && b !== document.activeElement && b.getAttribute('aria-disabled') !== 'true') b.focus({ preventScroll: true });
      });
      el.addEventListener('keydown', onKey);
      return el;
    }

    function position() {
      if (!menu) return;
      menu.style.left = '0px';
      menu.style.top = '0px';
      menu.style.maxHeight = '';
      const r = button.getBoundingClientRect();
      const p = place({ anchor: { left: r.left, bottom: r.bottom }, menu: { width: menu.offsetWidth, height: menu.offsetHeight },
        viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight } });
      menu.style.left = p.left + 'px';
      menu.style.top = p.top + 'px';
      menu.style.maxHeight = p.maxHeight + 'px';
    }

    function focusItem(i) {
      const b = elements()[i];
      if (b) b.focus({ preventScroll: false });
    }
    const current = () => { const a = document.activeElement; return a && a.classList && a.classList.contains('dk-menu__item') && menu && menu.contains(a) ? +a.dataset.i : -1; };

    function open({ focus = 'first' } = {}) {
      if (destroyed) return;
      if (menu) close({ restore: false });
      prevFocus = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      menu = build();
      document.body.appendChild(menu);
      position();
      button.setAttribute('aria-expanded', 'true');
      button.classList.add('dk-open');
      if (focus === 'first') focusItem(nextIndex(items, -1, 1));
      else if (focus === 'last') focusItem(nextIndex(items, items.length, -1));
      else menu.focus({ preventScroll: true });
      document.addEventListener('mousedown', outside, true);
      window.addEventListener('blur', onBlur);
      window.addEventListener('resize', onBlur);
    }

    // restore: 'button' (Escape, Tab), 'previous' (chosen item, click outside), false (nothing)
    function close({ restore = 'previous' } = {}) {
      document.removeEventListener('mousedown', outside, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
      if (!menu) return;
      const hadFocus = menu.contains(document.activeElement);
      menu.remove();
      menu = null;
      button.setAttribute('aria-expanded', 'false');
      button.classList.remove('dk-open');
      if (restore === 'button') button.focus();
      else if (restore === 'previous' && hadFocus) {
        const back = typeof opts.returnFocus === 'function' ? opts.returnFocus() : opts.returnFocus || prevFocus;
        if (back && back.isConnected && typeof back.focus === 'function') back.focus(); else button.focus();
      }
    }

    function activate(i) {
      const it = items[i];
      if (!it || it.disabled) return;
      close({ restore: 'previous' });
      if (typeof opts.onSelect === 'function') opts.onSelect(it.id, it.source);
    }

    function onKey(e) {
      const n = items.length;
      const cur = current();
      switch (e.key) {
        case 'ArrowDown': focusItem(nextIndex(items, cur < 0 ? -1 : cur, 1)); break;
        case 'ArrowUp': focusItem(nextIndex(items, cur < 0 ? n : cur, -1)); break;
        case 'Home': focusItem(nextIndex(items, -1, 1)); break;
        case 'End': focusItem(nextIndex(items, n, -1)); break;
        case 'Enter': case ' ': if (cur >= 0) activate(cur); break;
        case 'Escape': close({ restore: 'button' }); break;
        case 'Tab': close({ restore: 'button' }); break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
    }

    function outside(e) {
      if (!menu || menu.contains(e.target) || button.contains(e.target)) return;
      close({ restore: false });
    }
    function onBlur() { close({ restore: false }); }

    function onButtonKey(e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        open({ focus: e.key === 'ArrowUp' ? 'last' : 'first' });
      } else if (e.key === 'Escape' && menu) {
        e.preventDefault();
        close({ restore: 'button' });
      }
    }
    function onButtonClick(e) {
      // a click from the keyboard (detail 0) was handled by keydown already
      if (e.detail === 0) return;
      if (menu) close({ restore: 'previous' }); else open({ focus: 'menu' });
    }
    function onButtonDown(e) { if (e.button === 0) e.preventDefault(); } // the click opens it; focus stays where it was

    button.addEventListener('keydown', onButtonKey);
    button.addEventListener('click', onButtonClick);
    button.addEventListener('mousedown', onButtonDown);

    return {
      open, close: () => close({ restore: 'previous' }),
      get isOpen() { return !!menu; },
      get element() { return menu; },
      refresh() { if (menu) { const i = current(), prev = prevFocus; open({ focus: 'menu' }); prevFocus = prev; if (i >= 0) focusItem(i); } },
      destroy() {
        close({ restore: false });
        destroyed = true;
        button.removeEventListener('keydown', onButtonKey);
        button.removeEventListener('click', onButtonClick);
        button.removeEventListener('mousedown', onButtonDown);
        button.removeAttribute('aria-expanded');
        button.removeAttribute('aria-controls');
      },
    };
  }

  return { attach, normalize, nextIndex, place };
}));
