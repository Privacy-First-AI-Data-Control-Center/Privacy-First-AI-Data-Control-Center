const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('agent', {
  send: (action, data) => ipcRenderer.send('action', action, data),
  listen: (handler) => {
    ipcRenderer.on('view', (_event, view) => handler(view));
  },
});
