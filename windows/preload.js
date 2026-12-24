const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('piriDesktop', {
  notify: (title, body, id) => ipcRenderer.send('notify', { title, body, id }),
  onOpenDevice: cb => ipcRenderer.on('open-device', (_e, id) => cb(id)),
  /** { dbPath, printerA4, printerReceipt, dataDir, port, running } */
  getConfig: () => ipcRenderer.invoke('get-config'),
  /** Kısmi güncelleme. dbPath değişirse yerel sunucu yeniden başlar ve sayfa yeniden yüklenir. → { ok, restarted, error? } */
  setConfig: patch => ipcRenderer.invoke('set-config', patch),
  /** Dosya seçme penceresi → seçilen yol veya '' */
  pickDbFile: () => ipcRenderer.invoke('pick-db-file'),
  /** [{ name, displayName, isDefault, description }] */
  listPrinters: () => ipcRenderer.invoke('list-printers'),
  /** { html, printer, silent, pageSize: 'A4' | { width_mm } } → { ok, error? } */
  print: opts => ipcRenderer.invoke('print', opts),
  retryServer: () => ipcRenderer.invoke('retry-server'),
  openLog: () => ipcRenderer.invoke('open-log'),
  isDesktop: true
});
