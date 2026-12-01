'use strict';
// Preload of the Dokumenti support windows (report form, diagnostics prompt). Shared; copied into each app's
// src/main/generated/ by its scripts/sync-ui.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dokumentiSupport', {
  info: () => ipcRenderer.invoke('support:info'),
  fit: height => ipcRenderer.invoke('support:fit', height),
  close: () => ipcRenderer.invoke('support:close'),
  draft: form => ipcRenderer.invoke('support:draft', form),
  send: form => ipcRenderer.invoke('support:feedback:send', form),
  openInBrowser: form => ipcRenderer.invoke('support:feedback:browser', form),
  openExternal: url => ipcRenderer.invoke('support:open-external', url),
  privacyUrl: () => ipcRenderer.invoke('support:diag:get').then(d => d.privacyUrl),
  consent: yes => ipcRenderer.invoke('support:consent', !!yes),
  onChanged: fn => ipcRenderer.on('support:changed', () => fn()),
});
