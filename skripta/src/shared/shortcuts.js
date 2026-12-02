'use strict';
/*
 * Keyboard shortcuts per platform (Skripta). Shared by the main process (require), the renderer (bundled) and the
 * tests. Tooltips and menus are written with macOS glyphs ('⇧⌘S', '⌘1'); on macOS they are shown as written, on
 * Windows/Linux they become 'Ctrl+Shift+S', 'Ctrl+1'. ⌘ is Ctrl, ⌥ is Alt.
 *
 * Shortcuts that differ on Windows (WIN_OVERRIDES; the native menu and the renderer use the same table):
 *   Redo                 ⇧⌘Z -> Ctrl+Y            (Ctrl+Shift+Z still works)
 *   Find and replace     ⌥⌘F -> Ctrl+H            (Ctrl+Alt+… is AltGr on Bosnian/Croatian keyboards: AltGr+F types "[")
 *   Edit scene summary   ⌥⌘S -> Ctrl+Shift+Y      (AltGr+S types "đ" on the same keyboards)
 *   Find next / previous ⌘G / ⇧⌘G -> F3 / Shift+F3 (Windows convention; Ctrl+G / Ctrl+Shift+G still work)
 * Everything else maps one to one (⌘1…⌘7 elements, ⌘D dual dialogue, ⇧⌘T Treatment, ⌘↩ page break, ⇧⌘E PDF, …):
 * none of them is a Windows or Chromium default inside an Electron window.
 */
const WIN_OVERRIDES = { '⇧⌘Z': 'Ctrl+Y', '⌥⌘F': 'Ctrl+H', '⌥⌘S': 'Ctrl+Shift+Y', '⌘G': 'F3', '⇧⌘G': 'Shift+F3' };
// Electron accelerators on Windows for the same commands (macOS accelerator -> Windows accelerator)
const WIN_ACCELERATORS = {
  'Shift+CmdOrCtrl+Z': 'Ctrl+Y', 'Alt+CmdOrCtrl+F': 'Ctrl+H', 'Alt+CmdOrCtrl+S': 'Ctrl+Shift+Y',
  'CmdOrCtrl+G': 'F3', 'Shift+CmdOrCtrl+G': 'Shift+F3',
};
const MODS = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
const ORDER = ['Ctrl', 'Alt', 'Shift'];
const KEYS = { '⌫': 'Backspace', '⌦': 'Del', '⏎': 'Enter', '↩': 'Enter', esc: 'Esc', '−': '-', '⇥': 'Tab' };

const isMac = platform => platform === 'darwin';

/** A macOS glyph label ('⇧⌘S', '⌘1', 'esc') as shown on `platform`. */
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

/** The Electron accelerator of a menu item on `platform`. */
function accelerator(accel, platform) {
  if (!accel || isMac(platform)) return accel;
  return WIN_ACCELERATORS[accel] || accel;
}

/**
 * The window-wide shortcut command for a keydown event (find, replace, find next/previous, zoom, Treatment, scene
 * summary), or null. The editing shortcuts (⌘1…⌘7, ⌘B, ⌘D, ⌘↩, …) are ProseMirror's keymap (Mod = ⌘ / Ctrl).
 * On Windows Ctrl+Alt is never used (AltGr); F3 / Shift+F3 also find next / previous.
 *   inEditor: the script editor has focus (it handles the scene-summary key itself)
 */
function windowShortcut(e, platform, { inEditor = false, inField = false } = {}) {
  const mac = isMac(platform);
  if (!mac && e.key === 'F3' && !e.ctrlKey && !e.altKey && !e.metaKey) return e.shiftKey ? 'findPrevious' : 'findNext';
  const mod = mac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
  if (!mod || (!mac && e.altKey)) return null;
  if (!e.altKey && (e.key === '=' || e.key === '+')) return 'zoomIn';
  if (!e.shiftKey && !e.altKey && e.key === '-') return 'zoomOut';
  if (!e.shiftKey && !e.altKey && e.code === 'Digit0') return 'zoomReset';
  let letter = (e.key || '').toLowerCase();
  if (!/^[a-z]$/.test(letter) && /^Key[A-Z]$/.test(e.code || '')) letter = e.code.slice(3).toLowerCase(); // ⌥ changes e.key on macOS
  const k = letter + (e.shiftKey ? '+shift' : '') + (e.altKey ? '+alt' : '');
  if (k === (mac ? 's+alt' : 'y+shift')) return inEditor ? null : 'addSummary';
  // undo / redo act on the script from anywhere in the window (scene list, tabs, toolbar, Treatment view, nothing
  // focused); inside the editor ProseMirror's keymap handles them, inside a text field with its own undo the field does
  const undoKeys = mac ? { z: 'undo', 'z+shift': 'redo' } : { z: 'undo', y: 'redo', 'z+shift': 'redo' };
  if (undoKeys[k]) return inEditor || inField ? null : undoKeys[k];
  const table = mac
    ? { f: 'find', 'f+alt': 'findReplace', g: 'findNext', 'g+shift': 'findPrevious', 't+shift': 'toggleTreatment' }
    : { f: 'find', h: 'findReplace', g: 'findNext', 'g+shift': 'findPrevious', 't+shift': 'toggleTreatment' };
  return table[k] || null;
}

/** The ProseMirror key of the scene-summary command on `platform` (⌥⌘S / Ctrl+Shift+Y). */
const summaryKey = platform => (isMac(platform) ? 'Mod-Alt-s' : 'Mod-Shift-y');

/** ⌘ on macOS, Ctrl elsewhere (the editing modifier of a keydown event). */
const isMod = (e, platform) => (isMac(platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

module.exports = { label, accelerator, windowShortcut, summaryKey, isMod, WIN_OVERRIDES, WIN_ACCELERATORS, isMac };
