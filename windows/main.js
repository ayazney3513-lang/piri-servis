// Piri Servis - Windows programı
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, nativeImage } = require('electron');
const path = require('path');

app.setAppUserModelId('com.piribilgisayar.servis');
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null, tray = null, quitting = false;
const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));

function show() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 420, minHeight: 600, icon, title: 'Piri Servis', backgroundColor: '#0f172a', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  // Dış bağlantılar (WhatsApp, tel:) varsayılan programda açılsın
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|tel|mailto):/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); } });
  // Kapatınca tepsiye küçül: bildirimler gelmeye devam etsin
  win.on('close', e => {
    if (!quitting) {
      e.preventDefault(); win.hide();
      if (!app._hintShown) { app._hintShown = true; new Notification({ title: 'Piri Servis arka planda çalışıyor', body: 'Bildirimler gelmeye devam edecek. Tamamen kapatmak için saat yanındaki simgeye sağ tıklayın.', icon }).show(); }
    }
  });
}

app.whenReady().then(() => {
  createWindow();
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Piri Servis');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Aç', click: show },
    { label: 'Windows açılınca başlat', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked }) },
    { type: 'separator' },
    { label: 'Çıkış', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', show);
});
app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });

ipcMain.on('notify', (_e, { title, body, id }) => {
  const n = new Notification({ title, body, icon });
  n.on('click', () => { show(); if (id) win.webContents.send('open-device', id); });
  n.show();
  if (win && !win.isFocused()) win.flashFrame(true);
});
