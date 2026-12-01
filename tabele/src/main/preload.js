'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['menu', 'doc:reload', 'smoke:run', 'i18n:changed', 'settings:changed']);

contextBridge.exposeInMainWorld('tabele', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
  // {lang, strings, fallback} for the current language, fetched synchronously so the first paint is translated
  i18n: ipcRenderer.sendSync('i18n:sync'),
  // 'darwin' | 'win32' | 'linux': shortcut labels in tooltips (src/core/shortcuts.js)
  platform: process.platform,
});
