'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['menu', 'settings:changed']);

contextBridge.exposeInMainWorld('xmlviewer', {
  platform: process.platform, // shortcut labels and keys differ on Windows (src/shared/shortcuts.js)
  // false only in a Microsoft Store or Mac App Store copy, which the store updates: the Help tab then has no "Check for updates…"
  // (answered by the shared updater, update-main.js 'update:in-app'; the decision is update-core.js isStoreCopy)
  updatesInApp: ipcRenderer.sendSync('update:in-app'),
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  // files dropped onto the window (an Array of File objects, app.js): their paths, opened by main (openPath -> open-file.js,
  // like every other route)
  openDropped: (files) => ipcRenderer.invoke('file:open-dropped', [...files].map(f => { try { return webUtils.getPathForFile(f); } catch (e) { return ''; } }).filter(Boolean)),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});
