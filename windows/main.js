// Piri Servis - Windows programı
// Programın içinde gelen node.exe ile yerel sunucuyu (server/server.js) başlatır ve pencerede http://127.0.0.1:8091 adresini açar.
// Veritabanı dosyasını (dükkandaki ortak veritabani.db) her bilgisayar kendisi açar; yol ayarlardan gelir.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const PORT = 8091;
const ORIGIN = `http://127.0.0.1:${PORT}`;

app.setAppUserModelId('com.piribilgisayar.servis');
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null, tray = null, quitting = false;
const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));

/* ---------------- Ayarlar: %APPDATA%/PiriServis/config.json ---------------- */
const CONF_DIR = path.join(app.getPath('appData'), 'PiriServis');
const CONF_FILE = path.join(CONF_DIR, 'config.json');
const DATA_DIR = path.join(CONF_DIR, 'data');
const LOG_FILE = path.join(CONF_DIR, 'sunucu.log');
const CONF_DEF = { dbPath: '', printerA4: '', printerReceipt: '' };

function readConfig() {
  try { return Object.assign({}, CONF_DEF, JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'))); } catch (e) { return Object.assign({}, CONF_DEF); }
}
function writeConfig(c) {
  fs.mkdirSync(CONF_DIR, { recursive: true });
  const tmp = CONF_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2), 'utf8');
  fs.renameSync(tmp, CONF_FILE);
}
// "C:\yol\veritabani.db" gibi tırnaklı yapıştırmaları temizle
const cleanPath = p => String(p || '').trim().replace(/^"(.*)"$/, '$1').trim();

/* ---------------- Yerel sunucu ---------------- */
function paths() {
  if (app.isPackaged) {
    const r = process.resourcesPath;
    return { node: path.join(r, 'node', 'node.exe'), server: path.join(r, 'server', 'server.js'), cwd: path.join(r, 'server'), pub: path.join(r, 'server', 'public') };
  }
  // Geliştirme: depodaki sunucu ve uygulama dosyaları, sistemdeki node (Node 22.5+)
  const root = path.join(__dirname, '..');
  const localNode = path.join(__dirname, 'resources', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  return { node: process.env.PIRI_NODE || (fs.existsSync(localNode) ? localNode : 'node'), server: path.join(root, 'server', 'server.js'), cwd: path.join(root, 'server'), pub: path.join(root, 'app', 'www') };
}

let child = null, childExpected = false, crashTimes = [], starting = null, lastError = '';

function log(line) {
  try {
    fs.mkdirSync(CONF_DIR, { recursive: true });
    try { if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (e) {}
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch (e) {}
}
function logTail(n = 25) {
  try { return fs.readFileSync(LOG_FILE, 'utf8').split('\n').slice(-n - 1).join('\n'); } catch (e) { return ''; }
}

function ping(timeout = 1500) {
  return new Promise(resolve => {
    const req = http.get(ORIGIN + '/api/ping', { timeout }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', c => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function serverEnv(conf) {
  const p = paths();
  return Object.assign({}, process.env, {
    DB_PATH: cleanPath(conf.dbPath),
    DATA_DIR,
    PORT: String(PORT),
    PUBLIC_DIR: p.pub,
    TZ: process.env.TZ || 'Europe/Istanbul',
    ELECTRON_RUN_AS_NODE: ''
  });
}

function spawnServer() {
  const p = paths();
  const conf = readConfig();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (app.isPackaged && !fs.existsSync(p.node)) throw new Error('Program dosyaları eksik (node.exe bulunamadı). Programı yeniden kurun.');
  if (!fs.existsSync(p.server)) throw new Error('Program dosyaları eksik (server.js bulunamadı). Programı yeniden kurun.');
  log(`Sunucu başlatılıyor: ${p.node} ${p.server} DB_PATH=${conf.dbPath || '(yerel)'}`);
  const c = spawn(p.node, [p.server], { cwd: p.cwd, env: serverEnv(conf), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  childExpected = false;
  c.stdout.on('data', d => log(String(d).trimEnd()));
  c.stderr.on('data', d => { const s = String(d).trimEnd(); lastError = s.split('\n').slice(-3).join(' '); log('HATA: ' + s); });
  c.on('error', e => { lastError = e.message; log('Başlatılamadı: ' + e.message); });
  c.on('exit', (code, sig) => {
    log(`Sunucu kapandı (kod ${code}, sinyal ${sig})`);
    if (child === c) child = null;
    if (!childExpected && !quitting) onCrash();
  });
  child = c;
  return c;
}

async function waitReady(c, ms = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (c && c.exitCode !== null) return false;
    const r = await ping(1000);
    if (r && r.app === 'piri-servis') return true;
    await new Promise(r2 => setTimeout(r2, 300));
  }
  return false;
}

function stopServer() {
  return new Promise(resolve => {
    const c = child;
    if (!c || c.exitCode !== null) { child = null; return resolve(); }
    childExpected = true;
    const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (e) {} resolve(); }, 5000);
    c.once('exit', () => { clearTimeout(t); resolve(); });
    try { c.kill(); } catch (e) { clearTimeout(t); resolve(); }
  });
}

/** Sunucuyu (yeniden) başlatır ve hazır olunca true döner */
function startServer() {
  if (starting) return starting;
  starting = (async () => {
    try {
      await stopServer();
      // 8091'de başka bir Piri Servis kalmışsa (ör. program çökmüşse) önce onu kullan
      const pre = await ping(800);
      if (pre && pre.app === 'piri-servis') {
        log('Uyarı: 8091 portunda zaten çalışan bir Piri Servis sunucusu var, o kullanılıyor.');
        return true;
      }
      if (pre === null) {
        // Port başka bir program tarafından tutuluyor olabilir; spawn sonrası hata günlüğe düşer
      }
      lastError = '';
      const c = spawnServer();
      const ok = await waitReady(c);
      if (!ok) {
        if (!lastError) lastError = 'Sunucu zamanında açılmadı.';
        if (/EADDRINUSE/.test(lastError)) lastError = `${PORT} portu başka bir program tarafından kullanılıyor.`;
      }
      return ok;
    } catch (e) {
      lastError = e.message; log('HATA: ' + e.message);
      return false;
    } finally { starting = null; }
  })();
  return starting;
}

async function onCrash() {
  const now = Date.now();
  crashTimes = crashTimes.filter(t => now - t < 60000).concat(now);
  if (crashTimes.length > 4) {
    log('Sunucu 1 dakikada 5 kez kapandı, otomatik yeniden başlatma durduruldu.');
    showError();
    return;
  }
  await new Promise(r => setTimeout(r, 1000 * crashTimes.length));
  if (quitting) return;
  if (await startServer()) { if (win && !win.webContents.getURL().startsWith(ORIGIN)) loadApp(); }
  else showError();
}

/* ---------------- Pencere ---------------- */
function show() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

const page = (title, body) => 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Piri Servis</title>
<style>body{font-family:'Segoe UI',Arial,sans-serif;background:#f8f9fa;color:#212529;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.k{background:#fff;border:1px solid #dee2e6;border-radius:8px;padding:28px 32px;max-width:640px;width:90%}h1{font-size:20px;margin:0 0 12px}p{color:#6c757d;line-height:1.5}
pre{background:#f8f9fa;border:1px solid #dee2e6;padding:10px;font-size:12px;max-height:180px;overflow:auto;white-space:pre-wrap}
button{font:inherit;padding:10px 16px;border-radius:6px;border:1px solid #0d6efd;background:#0d6efd;color:#fff;cursor:pointer;margin:6px 8px 0 0;min-height:44px}
button.o{background:#fff;color:#0d6efd}code{background:#f1f3f5;padding:2px 4px;border-radius:4px}</style></head><body><div class="k"><h1>${title}</h1>${body}</div></body></html>`);
const escH = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function showLoading() {
  if (win) win.loadURL(page('Piri Servis açılıyor…', '<p>Yerel sunucu başlatılıyor, lütfen bekleyin.</p>'));
}
function showError() {
  if (!win) return;
  const conf = readConfig();
  win.loadURL(page('Sunucu başlatılamadı', `
<p>${escH(lastError || 'Bilinmeyen hata.')}</p>
<p>Veritabanı dosyası: <code>${escH(conf.dbPath || 'Bu bilgisayardaki yerel dosya')}</code></p>
<button onclick="piriDesktop.retryServer()">Tekrar dene</button>
<button class="o" onclick="piriDesktop.pickDbFile().then(p=>p&&piriDesktop.setConfig({dbPath:p}))">Veritabanı dosyasını seç</button>
<button class="o" onclick="piriDesktop.openLog()">Günlüğü aç</button>
<pre>${escH(logTail())}</pre>`));
}
function loadApp() { if (win) win.loadURL(ORIGIN + '/'); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 420, minHeight: 600, icon, title: 'Piri Servis', backgroundColor: '#f8f9fa', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  // Dış bağlantılar (WhatsApp, tel:) varsayılan programda açılsın
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|tel|mailto|whatsapp):/.test(url) && !url.startsWith(ORIGIN)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN + '/') || url === ORIGIN || url.startsWith('data:')) return;
    e.preventDefault();
    if (/^(https?|tel|mailto|whatsapp):/.test(url)) shell.openExternal(url);
  });
  // Sunucu sayfası yüklenemezse (sunucu kapandıysa) hata ekranı
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && url.startsWith(ORIGIN) && code !== -3) { lastError = lastError || ('Sayfa açılamadı: ' + desc); showError(); } });
  // Kapatınca tepsiye küçül: bildirimler gelmeye devam etsin
  win.on('close', e => {
    if (!quitting) {
      e.preventDefault(); win.hide();
      if (!app._hintShown) { app._hintShown = true; new Notification({ title: 'Piri Servis arka planda çalışıyor', body: 'Bildirimler gelmeye devam edecek. Tamamen kapatmak için saat yanındaki simgeye sağ tıklayın.', icon }).show(); }
    }
  });
}

async function boot() {
  showLoading();
  if (await startServer()) loadApp(); else showError();
}

app.whenReady().then(() => {
  createWindow();
  boot();
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Piri Servis');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Aç', click: show },
    { label: 'Windows açılınca başlat', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked }) },
    { label: 'Sunucuyu yeniden başlat', click: () => { crashTimes = []; boot(); } },
    { label: 'Veri ve yedek klasörünü aç', click: () => { fs.mkdirSync(DATA_DIR, { recursive: true }); shell.openPath(DATA_DIR); } },
    { type: 'separator' },
    { label: 'Çıkış', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', show);
});
app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', e => {
  if (child && child.exitCode === null) { e.preventDefault(); stopServer().then(() => app.quit()); }
});
process.on('exit', () => { try { if (child) child.kill(); } catch (e) {} });

/* ---------------- Köprü (preload) ---------------- */
ipcMain.on('notify', (_e, { title, body, id }) => {
  const n = new Notification({ title, body, icon });
  n.on('click', () => { show(); if (id && win) win.webContents.send('open-device', id); });
  n.show();
  if (win && !win.isFocused()) win.flashFrame(true);
});

ipcMain.handle('get-config', () => Object.assign(readConfig(), { dataDir: DATA_DIR, port: PORT, running: !!(child && child.exitCode === null) }));

ipcMain.handle('set-config', async (_e, patch) => {
  patch = patch || {};
  const cur = readConfig();
  const next = Object.assign({}, cur);
  if ('printerA4' in patch) next.printerA4 = String(patch.printerA4 || '');
  if ('printerReceipt' in patch) next.printerReceipt = String(patch.printerReceipt || '');
  if ('dbPath' in patch) {
    const p = cleanPath(patch.dbPath);
    if (p) {
      if (!/\.(db|sqlite|sqlite3)$/i.test(p)) return { ok: false, error: 'Veritabanı dosyası .db uzantılı olmalı (ör. \\\\192.168.1.199\\Piri\\veritabani.db).' };
      let st = null; try { st = fs.statSync(p); } catch (e) {}
      if (!st) return { ok: false, error: 'Bu yolda dosya bulunamadı: ' + p + '. Ağ paylaşımına bu bilgisayardan erişilebildiğinden emin olun.' };
      if (st.isDirectory()) return { ok: false, error: 'Seçilen yol bir klasör. veritabani.db dosyasının kendisini seçin.' };
      try { fs.accessSync(p, fs.constants.R_OK | fs.constants.W_OK); } catch (e) { return { ok: false, error: 'Dosyaya yazma izni yok: ' + p + '. Paylaşım izinlerini kontrol edin.' }; }
    }
    next.dbPath = p;
  }
  writeConfig(next);
  const restart = next.dbPath !== cur.dbPath;
  if (restart) {
    log('Veritabanı yolu değişti, sunucu yeniden başlatılıyor.');
    crashTimes = [];
    showLoading();
    const ok = await startServer();
    if (ok) loadApp(); else showError();
    return { ok, restarted: true, error: ok ? undefined : lastError };
  }
  return { ok: true, restarted: false };
});

ipcMain.handle('retry-server', async () => { crashTimes = []; await boot(); return true; });
ipcMain.handle('open-log', () => shell.openPath(LOG_FILE));

ipcMain.handle('pick-db-file', async () => {
  const cur = readConfig();
  const r = await dialog.showOpenDialog(win, {
    title: 'Veritabanı dosyasını seçin',
    defaultPath: cur.dbPath || undefined,
    properties: ['openFile', 'dontAddToRecent'],
    filters: [{ name: 'Veritabanı (*.db)', extensions: ['db', 'sqlite', 'sqlite3'] }, { name: 'Tüm dosyalar', extensions: ['*'] }]
  });
  return r.canceled || !r.filePaths.length ? '' : r.filePaths[0];
});

ipcMain.handle('list-printers', async () => {
  if (!win) return [];
  const list = await win.webContents.getPrintersAsync();
  return list.map(p => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault, description: p.description || '' }));
});

/** Gizli pencerede HTML'i açıp Windows yazıcısına gönderir */
ipcMain.handle('print', async (_e, opts) => {
  opts = opts || {};
  const html = String(opts.html || '');
  if (!html) return { ok: false, error: 'Yazdırılacak içerik boş.' };
  const silent = opts.silent !== false;
  const deviceName = String(opts.printer || '');
  if (silent && !deviceName) return { ok: false, error: 'Yazıcı seçilmemiş. Yazıcı ayarlarından bu bilgisayardaki yazıcıyı seçin.' };
  if (deviceName && win) {
    const list = await win.webContents.getPrintersAsync();
    if (!list.some(p => p.name === deviceName)) return { ok: false, error: `Seçili yazıcı bu bilgisayarda bulunamadı: "${deviceName}". Yazıcı ayarlarından yeniden seçin.` };
  }
  const tmp = path.join(os.tmpdir(), `piri-yazdir-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pw = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  try {
    await pw.loadFile(tmp);
    // Fiş: içerik yüksekliğine göre özel kağıt boyu (mikron)
    let pageSize = 'A4';
    const ps = opts.pageSize;
    if (ps && typeof ps === 'object') {
      const wmm = Math.max(40, Math.min(120, Number(ps.width_mm) || 55));
      const hpx = await pw.webContents.executeJavaScript('Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.getBoundingClientRect().bottom))', true).catch(() => 0);
      const hmm = hpx ? Math.ceil(hpx * 25.4 / 96) + 10 : 297;
      pageSize = { width: Math.round(wmm * 1000), height: Math.max(50, hmm) * 1000 };
    } else if (typeof ps === 'string' && ps) pageSize = ps;
    const doPrint = size => new Promise(resolve => {
      const o = { silent, printBackground: true, deviceName: deviceName || undefined, margins: { marginType: 'default' } };
      if (size) o.pageSize = size;
      pw.webContents.print(o, (success, reason) => resolve({ success, reason }));
    });
    let r = await doPrint(pageSize);
    // Sürücü özel kağıt boyunu kabul etmezse yazıcının kendi kağıt boyuyla dene
    if (!r.success && silent && typeof pageSize === 'object') { log('Özel kağıt boyu reddedildi (' + r.reason + '), varsayılan boyla deneniyor.'); r = await doPrint(null); }
    if (!r.success) {
      if (/cancel/i.test(r.reason || '')) return { ok: false, error: 'Yazdırma iptal edildi.' };
      return { ok: false, error: 'Yazıcıya gönderilemedi' + (r.reason ? ' (' + r.reason + ')' : '') + '. Yazıcı açık ve bağlı mı?' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Yazdırma hatası: ' + e.message };
  } finally {
    setTimeout(() => { try { pw.destroy(); } catch (e) {} try { fs.unlinkSync(tmp); } catch (e) {} }, 1000);
  }
});

module.exports = { readConfig, writeConfig, cleanPath, paths, serverEnv }; // test için
