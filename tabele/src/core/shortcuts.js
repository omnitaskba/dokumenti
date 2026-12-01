'use strict';
/*
 * Keyboard shortcut labels per platform. Shared by the main process (require) and the renderer (<script>, exposes
 * window.TabeleShortcuts). The app's tooltips are written with macOS glyphs (data-kbd="⇧⌘S", kbd: '⌘U'); on macOS
 * they are shown as written, on Windows/Linux they become "Ctrl+Shift+S", "Ctrl+U".
 *
 * A few shortcuts differ on Windows, and the native menu (src/main/menu.js) uses the same table:
 *   Redo            ⇧⌘Z  -> Ctrl+Y        (Ctrl+Shift+Z still works, hidden)
 *   Replace         ⌥⌘F  -> Ctrl+H        (Ctrl+Alt+F is AltGr+F, which types "[" on Bosnian/Croatian keyboards)
 *   Actual size     ⌘0   -> none          (Ctrl+0 hides the column, as in Excel; ⌃0 on the Mac)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleShortcuts = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // mac label -> Windows label ('' = no shortcut on Windows)
  const WIN_OVERRIDES = { '⇧⌘Z': 'Ctrl+Y', '⌥⌘F': 'Ctrl+H', '⌘0': '' };
  const MODS = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
  const ORDER = ['Ctrl', 'Alt', 'Shift'];
  const KEYS = { '⌫': 'Del', '⌦': 'Del', '⏎': 'Enter', '↩': 'Enter', esc: 'Esc', '−': '-', '⇥': 'Tab' };

  const isMac = platform => platform === 'darwin';

  /** A macOS glyph label ("⇧⌘S", "⌃9", "esc") as shown on `platform`. */
  function label(mac, platform) {
    if (!mac || isMac(platform)) return mac || '';
    if (Object.prototype.hasOwnProperty.call(WIN_OVERRIDES, mac)) return WIN_OVERRIDES[mac];
    const mods = new Set();
    let i = 0;
    while (i < mac.length && MODS[mac[i]]) mods.add(MODS[mac[i++]]);
    const rest = mac.slice(i);
    const key = KEYS[rest] || (rest.length === 1 ? rest.toUpperCase() : rest);
    return [...ORDER.filter(m => mods.has(m)), key].join('+');
  }

  /** Electron accelerator ("Shift+CmdOrCtrl+S") -> the label `platform` shows ("⇧⌘S" / "Ctrl+Shift+S"). */
  function acceleratorLabel(accel, platform) {
    if (!accel) return '';
    const parts = accel.split('+').filter(Boolean);
    let key = parts.pop();
    if (accel.endsWith('++')) key = '+';
    const mods = new Set(parts.map(p => p.toLowerCase()));
    const has = (...names) => names.some(n => mods.has(n));
    if (key === 'Plus') key = '+';
    if (isMac(platform)) {
      // Apple's order: ⌃ ⌥ ⇧ ⌘
      return (has('ctrl', 'control') ? '⌃' : '') + (has('alt', 'option') ? '⌥' : '') + (has('shift') ? '⇧' : '') +
        (has('cmdorctrl', 'commandorcontrol', 'cmd', 'command') ? '⌘' : '') + (key === '-' ? '−' : key.length === 1 ? key.toUpperCase() : key);
    }
    const m = [];
    if (has('cmdorctrl', 'commandorcontrol', 'ctrl', 'control')) m.push('Ctrl');
    if (has('alt')) m.push('Alt');
    if (has('shift')) m.push('Shift');
    return [...m, key.length === 1 ? key.toUpperCase() : key].join('+');
  }

  return { label, acceleratorLabel, WIN_OVERRIDES };
}));
