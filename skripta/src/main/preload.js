'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['menu', 'settings:changed']);

contextBridge.exposeInMainWorld('skripta', {
  platform: process.platform, // shortcut labels and keys differ on Windows (src/shared/shortcuts.js)
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  // files dropped onto the window: their paths, opened by main (openPath -> open-file.js, like every other route)
  openDropped: (files) => ipcRenderer.invoke('file:open-dropped', [...files].map(f => { try { return webUtils.getPathForFile(f); } catch (e) { return ''; } }).filter(Boolean)),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});
