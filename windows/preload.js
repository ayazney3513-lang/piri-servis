const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('piriDesktop', {
  notify: (title, body, id) => ipcRenderer.send('notify', { title, body, id }),
  onOpenDevice: cb => ipcRenderer.on('open-device', (_e, id) => cb(id))
});
