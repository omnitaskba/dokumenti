'use strict';
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const EVENTS = new Set(['menu', 'settings:changed']);

contextBridge.exposeInMainWorld('tekst', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
  // 'darwin' | 'win32' | 'linux': shortcut labels in tooltips and the key handling (src/shared/shortcuts.js)
  platform: process.platform,
  // false only in a Microsoft Store copy, which the Store updates: the Help tab then has no "Check for updates…"
  // (answered by the shared updater, update-main.js 'update:in-app'; the decision is update-core.js isStoreCopy)
  updatesInApp: ipcRenderer.sendSync('update:in-app'),
  // Electron's built-in spellchecker (on macOS the system checker and its languages)
  spell: {
    misspelled: (words) => words.map(w => { try { return webFrame.isWordMisspelled(w); } catch (e) { return false; } }),
    suggestions: (word) => { try { return webFrame.getWordSuggestions(word); } catch (e) { return []; } },
  },
});
