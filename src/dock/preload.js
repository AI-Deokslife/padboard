const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('padboard', {
  onState: (fn) => ipcRenderer.on('dock-state', (_e, s) => fn(s)),
  onSaved: (fn) => ipcRenderer.on('dock-saved', (_e, ok) => fn(ok)),
  ready: () => ipcRenderer.send('dock-ready'),
  drag: (dx, dy, dropped) => ipcRenderer.send('dock-drag', dx, dy, dropped),
  turn: (vertical) => ipcRenderer.send('dock-turn', vertical),
  size: (w, h) => ipcRenderer.send('dock-size', w, h),
  tool: (t) => ipcRenderer.send('dock-tool', t),
  command: (name, value) => ipcRenderer.send('dock-command', name, value),
});
