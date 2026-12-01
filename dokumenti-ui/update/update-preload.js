'use strict';
// Preload of the Dokumenti update window. Shared; copied into each app's src/main/generated/ by its scripts/sync-ui.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dokumentiUpdate', {
  info: () => ipcRenderer.invoke('update:info'),
  fit: height => ipcRenderer.invoke('update:fit', height),
  action: name => ipcRenderer.invoke('update:action', String(name)),
  onState: fn => ipcRenderer.on('update:state', (_e, v) => fn(v)),
  onChanged: fn => ipcRenderer.on('update:changed', () => fn()),
});
