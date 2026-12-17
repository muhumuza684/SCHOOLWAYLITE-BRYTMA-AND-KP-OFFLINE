'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// The ONLY doorway between the web page and the computer. Phase 2 adds API calls here.
contextBridge.exposeInMainWorld('schoolway', {
  loadDb: async () => { const s = await ipcRenderer.invoke('db:load'); return s; },
  saveDb: (json) => ipcRenderer.invoke('db:save', json),
  version: () => ipcRenderer.invoke('app:version'),
  hashPin: (pin) => ipcRenderer.invoke('pin:hash', String(pin)),
  verifyPin: (stored, pin) => ipcRenderer.invoke('pin:verify', String(stored), String(pin)),
  isDesktop: true,
});
