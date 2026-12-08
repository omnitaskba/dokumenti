'use strict';
// Keyboard shortcuts per platform (pure; tested by npm test). Used by the main process (menu.js) and the bundled
// renderer (app.js). Adapted from the sibling app Tabele (src/core/shortcuts.js); not shared code.
//
// Tekst's tooltips are written with macOS glyphs (<kbd>⇧⌘S</kbd>, kbd: '⌘↩'); on macOS they are shown as written,
// on Windows/Linux they become "Ctrl+Shift+S", "Ctrl+Enter". A few shortcuts differ on Windows, and the native menu
// (src/main/menu.js) and the renderer's key handling (commandForKey) use the same table:
//   Redo      ⇧⌘Z -> Ctrl+Y   (Ctrl+Shift+Z still works)
//   Replace   ⌥⌘F -> Ctrl+H   (Ctrl+Alt+F is AltGr+F, which types "[" on Bosnian/Croatian keyboards: Tekst never
//                              uses Ctrl+Alt combinations on Windows, so AltGr characters always reach the document)

// mac label -> Windows label ('' = no shortcut on Windows)
const WIN_OVERRIDES = { '⇧⌘Z': 'Ctrl+Y', '⌥⌘F': 'Ctrl+H' };
const MODS = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
const ORDER = ['Ctrl', 'Alt', 'Shift'];
const KEYS = { '⌫': 'Backspace', '⌦': 'Del', '⏎': 'Enter', '↩': 'Enter', esc: 'Esc', '−': '-', '⇥': 'Tab' };

const isMac = platform => platform === 'darwin';

/** A macOS glyph label ("⇧⌘S", "⌘↩", "esc") as shown on `platform`. */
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
    if (key === 'Enter' || key === 'Return') key = '↩';
    // Apple's order: ⌃ ⌥ ⇧ ⌘
    return (has('ctrl', 'control') ? '⌃' : '') + (has('alt', 'option') ? '⌥' : '') + (has('shift') ? '⇧' : '') +
      (has('cmdorctrl', 'commandorcontrol', 'cmd', 'command') ? '⌘' : '') + (key === '-' ? '−' : key.length === 1 ? key.toUpperCase() : key);
  }
  if (key === 'Return') key = 'Enter';
  const m = [];
  if (has('cmdorctrl', 'commandorcontrol', 'ctrl', 'control')) m.push('Ctrl');
  if (has('alt')) m.push('Alt');
  if (has('shift')) m.push('Shift');
  return [...m, key.length === 1 ? key.toUpperCase() : key].join('+');
}

// Letter shortcuts handled in the renderer (capture phase, before SuperDoc): key (+modifiers) -> command
const LETTER_KEYS = {
  b: 'bold', i: 'italic', u: 'underline', z: 'undo', 'z+shift': 'redo',
  'x+shift': 'strikethrough', e: 'alignCenter', l: 'alignLeft', r: 'alignRight', j: 'justify', k: 'link',
  f: 'find', g: 'findNext', 'g+shift': 'findPrevious',
};
// Paste and Match Style: ⌥⇧⌘V (macOS convention) and ⇧⌘V; Paste as Plain Text: Ctrl+Shift+V
const MAC_LETTERS = { ...LETTER_KEYS, 'f+alt': 'findReplace', 'v+shift': 'pastePlain', 'v+shift+alt': 'pastePlain' };
const WIN_LETTERS = { ...LETTER_KEYS, h: 'findReplace', y: 'redo', 'v+shift': 'pastePlain' };

/**
 * The Tekst command for a keydown event, or null. `e`: { key, code, metaKey, ctrlKey, altKey, shiftKey }.
 * macOS: ⌘ is the modifier (⌃ combinations are left alone). Windows/Linux: Ctrl, never with the Windows key, and never
 * with Alt (Ctrl+Alt is AltGr on Bosnian/Croatian keyboards: AltGr+F types "[").
 */
function commandForKey(e, platform) {
  const mac = isMac(platform);
  if (mac ? (!e.metaKey || e.ctrlKey) : (!e.ctrlKey || e.metaKey || e.altKey)) return null;
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) return 'pageBreak';
  if (e.code === 'Digit7' && e.shiftKey) return 'numberedList';
  if (e.code === 'Digit8' && e.shiftKey) return 'bulletList';
  if (!e.altKey && (e.key === '=' || e.key === '+')) return 'zoomIn';
  if (!e.shiftKey && !e.altKey && e.key === '-') return 'zoomOut';
  if (!e.shiftKey && !e.altKey && e.code === 'Digit0') return 'zoomReset';
  let letter = (e.key || '').toLowerCase();
  if (!/^[a-z]$/.test(letter) && /^Key[A-Z]$/.test(e.code || '')) letter = e.code.slice(3).toLowerCase(); // ⌥ changes e.key on macOS
  const mods = (e.shiftKey ? '+shift' : '') + (e.altKey ? '+alt' : '');
  return (mac ? MAC_LETTERS : WIN_LETTERS)[letter + mods] || null;
}

module.exports = { label, acceleratorLabel, commandForKey, WIN_OVERRIDES };
