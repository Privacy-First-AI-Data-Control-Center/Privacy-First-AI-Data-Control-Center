const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('agent', {
  send: (action, data) => ipcRenderer.send('action', action, data),
  listen: (handler) => {
    ipcRenderer.on('view', (_event, view) => handler(view));
  },
});

contextBridge.exposeInMainWorld('localRules', {invoke: request => ipcRenderer.invoke('rules', request)});
contextBridge.exposeInMainWorld('localVault', {
  invoke: (command) => ipcRenderer.invoke('vault', command),
  onClear: (clear) => ipcRenderer.on('vault-clear', () => clear()),
});
