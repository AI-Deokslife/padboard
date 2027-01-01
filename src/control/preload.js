const { contextBridge, ipcRenderer } = require('electron');
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));
const send = (channel) => (...args) => ipcRenderer.send(channel, ...args);
contextBridge.exposeInMainWorld('padboard', {
  onState: on('state'), onJoin: on('join'), onLeave: on('leave'), onRtc: on('rtc'),
  ready: send('ready'), sendRtc: send('rtc'), choose: send('choose'), renew: send('renew'),
  clear: send('clear'), undo: send('undo'), recapture: send('recapture'), openFolder: send('open-folder'),
});
