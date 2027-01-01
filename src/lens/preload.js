const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('padboard', {
  onState: (fn) => ipcRenderer.on('lens-state', (_e, s) => fn(s)),
  ready: () => ipcRenderer.send('lens-ready'),
  shown: () => ipcRenderer.send('lens-shown'),
  recapture: () => ipcRenderer.send('lens-recapture'),
  command: (m) => ipcRenderer.send('lens-command', m),
});
