'use strict';
/*
 * Keyboard shortcuts per platform (XML Prikaz), as Skripta's src/shared/shortcuts.js. Shared by the main process
 * (menu), the renderer (bundled) and the tests. Labels are written with macOS glyphs ('⇧⌘E', '⌘1'); on Windows/Linux
 * they become 'Ctrl+Shift+E', 'Ctrl+1'. ⌘ is Ctrl, ⌥ is Alt.
 *
 * Shortcuts that differ on Windows (WIN_OVERRIDES; the native menu and the renderer use the same table):
 *   Copy Path            ⌥⌘C -> Ctrl+Shift+C   (Ctrl+Alt+… is AltGr on Bosnian/Croatian keyboards)
 *   Find next / previous ⌘G / ⇧⌘G -> F3 / Shift+F3 (Windows convention; Ctrl+G / Ctrl+Shift+G still work)
 * Copy (⌘C / Ctrl+C) is the Edit menu's copy role; the page answers its copy event (app.js).
 */
const WIN_OVERRIDES = { '⌥⌘C': 'Ctrl+Shift+C', '⌘G': 'F3', '⇧⌘G': 'Shift+F3' };
const WIN_ACCELERATORS = { 'Alt+CmdOrCtrl+C': 'Ctrl+Shift+C', 'CmdOrCtrl+G': 'F3', 'Shift+CmdOrCtrl+G': 'Shift+F3' };
const MODS = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
const ORDER = ['Ctrl', 'Alt', 'Shift'];
const KEYS = { '⌫': 'Backspace', '⌦': 'Del', '⏎': 'Enter', '↩': 'Enter', esc: 'Esc', '−': '-', '⇥': 'Tab' };

const isMac = platform => platform === 'darwin';

/** A macOS glyph label ('⇧⌘E', '⌘1', 'esc') as shown on `platform`. */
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
 * The window command for a keydown event, or null: find, findNext, findPrevious, expandAll, collapseAll, depth1…depth4,
 * copyPath. inField: a text field has focus (it keeps ⌘C, ⌘A and the like; the commands here still work there).
 */
function windowShortcut(e, platform) {
  const mac = isMac(platform);
  if (!mac && e.key === 'F3' && !e.ctrlKey && !e.altKey && !e.metaKey) return e.shiftKey ? 'findPrevious' : 'findNext';
  const mod = mac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
  if (!mod || (!mac && e.altKey)) return null;
  const digit = /^Digit([1-4])$/.exec(e.code || '') || /^([1-4])$/.exec(e.key || '');
  if (digit && !e.shiftKey && !e.altKey) return 'depth' + digit[1];
  let letter = (e.key || '').toLowerCase();
  if (!/^[a-z]$/.test(letter) && /^Key[A-Z]$/.test(e.code || '')) letter = e.code.slice(3).toLowerCase(); // ⌥ changes e.key on macOS
  const k = letter + (e.shiftKey ? '+shift' : '') + (e.altKey ? '+alt' : '');
  const table = { f: 'find', g: 'findNext', 'g+shift': 'findPrevious', e: 'expandAll', 'e+shift': 'collapseAll', [mac ? 'c+alt' : 'c+shift']: 'copyPath' };
  return table[k] || null;
}

/** ⌘ on macOS, Ctrl elsewhere (the command modifier of a keydown event). */
const isMod = (e, platform) => (isMac(platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

module.exports = { label, accelerator, windowShortcut, isMod, WIN_OVERRIDES, WIN_ACCELERATORS, isMac };
