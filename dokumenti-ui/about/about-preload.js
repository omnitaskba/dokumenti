'use strict';
// Preload of the Dokumenti About / licence viewer windows (shared; copied into each app's src/main/generated/).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dokumentiAbout', {
  info: () => ipcRenderer.invoke('about:info'),
  text: kind => ipcRenderer.invoke('about:text', kind),
  open: kind => ipcRenderer.invoke('about:open', kind),
  fit: height => ipcRenderer.invoke('about:fit', height),
  onChanged: fn => ipcRenderer.on('about:changed', () => fn()),
});
