const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('padboard', {
  onInk: (fn) => ipcRenderer.on('ink', (_e, owner, msg) => fn(owner, msg)),
});
