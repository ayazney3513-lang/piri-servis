/* Piri Servis - Sunucu (2.4: eski PHP panelinin veritabani.db dosyası ile ortak çalışır)
 * Node.js 22.5+ (önerilen 24 LTS). Bağımlılık: ws (yazdırma için pdfkit, printer.js kullanır)
 * Çalıştırma:  node server.js
 *   PORT      varsayılan 8091
 *   DB_PATH   eski şema dosyası, ör. \\192.168.1.199\Piri\veritabani.db (config.json'dan önce gelir)
 *   DATA_DIR  yerel klasör: config.json, backups/ (varsayılan ./data). DB_PATH yoksa DATA_DIR/veritabani.db
 */
'use strict';
process.env.TZ = process.env.TZ || 'Europe/Istanbul';
process.removeAllListeners('warning'); // node:sqlite deneysel uyarısını gizle

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const { createStore, EXTERNAL_BY } = require('./legacy');

const PORT = +process.env.PORT || 8091;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || path.join(__dirname, 'public'));
const Core = require(fs.existsSync(path.join(PUBLIC_DIR, 'core.js')) ? path.join(PUBLIC_DIR, 'core.js') : path.join(__dirname, '..', 'app', 'www', 'core.js'));
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(DATA_DIR, { recursive: true });

const now = () => Core.ts();
const log = (...a) => console.log(now(), ...a);

/* ---------- Veritabanı yolu ---------- */
function readConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (e) { return {}; } }
const DEFAULT_DB = path.join(DATA_DIR, 'veritabani.db');
function dbPathInfo() {
  const env = String(process.env.DB_PATH || '').trim();
  const cfg = String(readConfig().dbPath || '').trim();
  const p = env || cfg || DEFAULT_DB;
  return { path: p, source: env ? 'env' : cfg ? 'config' : 'default', config: cfg, env };
}

/* ---------- Canlı bağlantılar ---------- */
let VER = Date.now();
const clients = new Set(); // { ws, user }
function send(ws, obj) { try { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) {} }
function sendAll(obj) { const s = JSON.stringify(obj); for (const c of clients) { try { if (c.ws.readyState === 1) c.ws.send(s); } catch (e) {} } }
const metaOf = () => ({ seq: DB.seq, settings: DB.settings, technicians: DB.technicians, accessories: DB.accessories, statuses: DB.statuses });

const store = createStore({
  Core, log,
  onExternal(diff) { // eski panel veya başka bilgisayar dosyayı değiştirdi
    VER++;
    sendAll({ t: 'chg', ver: VER, devs: diff.devs, del: diff.deleted, meta: diff.meta ? metaOf() : null, by: EXTERNAL_BY, by_id: 0, notify: diff.notify, external: true });
  },
  onState(st) { sendAll({ t: 'db', db: { ok: st.ok, error: st.error } }); },
});
const DB = store.DB;
const core = store.core;

function changeMsg(ctx, user) {
  return {
    t: 'chg', ver: VER, devs: [...ctx.changed].filter(id => !ctx.deleted.has(id)).map(store.bundle).filter(b => b.d), del: [...ctx.deleted],
    meta: ctx.meta ? metaOf() : null, by: user ? user.name : '', by_id: user ? user.id : 0,
    notify: ctx.notify.map(n => Object.assign({ by: user ? user.name : '' }, n)) };
}
function broadcast(ctx, user) { VER++; const msg = changeMsg(ctx, user); sendAll(msg); return msg; }
function online() { const m = new Map(); for (const c of clients) m.set(c.user.id, c.user.name); return [...m.values()]; }
function broadcastPresence() { const o = online(); for (const c of clients) send(c.ws, { t: 'presence', online: o }); }

/* ---------- Kullanıcılar (piri_users / piri_tokens, ortak dosyada) ---------- */
function hashPw(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); }
function checkPw(pw, h) { const [salt, k] = String(h).split(':'); if (!salt || !k) return false; const a = crypto.scryptSync(pw, salt, 32); const b = Buffer.from(k, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const Q = fn => store.q(fn);
const userCount = () => Q(s => s.prepare('SELECT COUNT(*) c FROM piri_users').get().c);
const tokenCache = new Map(); // veritabanına ulaşılamazken açık oturumlar okumaya devam edebilsin
function userByToken(tok) {
  if (!tok) return null;
  tok = String(tok);
  if (!store.state().ok) return tokenCache.get(tok) || null;
  let u;
  try { u = Q(s => s.prepare('SELECT u.id,u.username,u.name,u.is_admin FROM piri_tokens t JOIN piri_users u ON u.id=t.user_id WHERE t.token=?').get(tok)) || null; }
  catch (e) { // dosya meşgul / ulaşılamıyor: oturumu düşürme, bilinen oturumla devam et
    if (tokenCache.has(tok)) return tokenCache.get(tok);
    e.code = 503; throw e;
  }
  if (u) tokenCache.set(tok, Object.assign({}, u)); else tokenCache.delete(tok);
  return u;
}
function newToken(uid) { const t = crypto.randomBytes(24).toString('hex'); Q(s => s.prepare('INSERT INTO piri_tokens(token,user_id,created) VALUES(?,?,?)').run(t, uid, now())); return t; }
const pubUser = u => ({ id: u.id, username: u.username, name: u.name, is_admin: +u.is_admin });

/** 2.3 sürümünün yerel servis.db dosyasındaki kullanıcıları (bir kez) taşır */
function importOldUsers() {
  try {
    const old = path.join(DATA_DIR, 'servis.db');
    if (!fs.existsSync(old) || userCount() > 0) return;
    const { DatabaseSync } = require('node:sqlite');
    const o = new DatabaseSync(old, { readOnly: true });
    const rows = o.prepare('SELECT username,name,pass,is_admin,created FROM users').all(); o.close();
    if (!rows.length) return;
    Q(s => { const st = s.prepare('INSERT OR IGNORE INTO piri_users(username,name,pass,is_admin,created) VALUES(?,?,?,?,?)'); rows.forEach(r => st.run(r.username, r.name, r.pass, r.is_admin, r.created)); });
    log(`${rows.length} kullanıcı eski servis.db dosyasından taşındı.`);
  } catch (e) { log('Eski kullanıcılar taşınamadı:', e.message); }
}

/* ---------- Yazdırma modülü için küçük arayüz ---------- */
const getDevice = id => store.getDevice(id);
const getSettings = () => DB.settings;

/* ---------- HTTP ---------- */
function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  res.end(b);
}
function readBody(req, limit = 60 * 1024 * 1024) {
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { no(new Error('Veri çok büyük')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const s = Buffer.concat(chunks).toString('utf8'); ok(s ? JSON.parse(s) : {}); } catch (e) { no(new Error('Geçersiz istek')); } });
    req.on('error', no);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  let f;
  try { f = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(p))); } catch (e) { res.writeHead(400); return res.end(); }
  if (!f.startsWith(PUBLIC_DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Bulunamadı'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(res);
}
const isLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
const dbState = () => { const s = store.state(); return { ok: s.ok, error: s.error }; };
// Sunucu kalıcı olarak reddeder (2.4): kayıt silme ve liste düzenleme
const REJECT = {
  device_delete: 'Kayıt silme kapalı.',
  list_save: 'Teknisyen ve aksesuar listeleri eski panelin veritabanından gelir, buradan değiştirilemez.',
  list_delete: 'Teknisyen ve aksesuar listeleri eski panelin veritabanından gelir, buradan değiştirilemez.',
  status_save: 'Servis durumları eski panelin veritabanından gelir, buradan değiştirilemez.',
  status_delete: 'Servis durumları eski panelin veritabanından gelir, buradan değiştirilemez.',
};

const failedLogins = new Map();
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Token', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' }); return res.end(); }
  if (!p.startsWith('/api/')) return serveStatic(req, res, p);
  const action = p.slice(5);
  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    const tok = req.headers['x-token'] || u.searchParams.get('token');
    if (action === 'ping') {
      let needs = false; try { needs = store.state().ok && userCount() === 0; } catch (e) {}
      return json(res, 200, { ok: true, app: 'piri-servis', version: '2.4', needs_setup: needs, ver: VER, db: dbState() });
    }
    const user = userByToken(tok);
    const need = () => { if (!user) { const e = new Error(store.state().ok ? 'Oturum süresi doldu, tekrar giriş yapın.' : 'Veritabanına ulaşılamıyor: ' + store.state().error); e.code = store.state().ok ? 401 : 503; throw e; } return user; };
    const admin = () => { need(); if (!user.is_admin) { const e = new Error('Bu işlem için yönetici yetkisi gerekir.'); e.code = 403; throw e; } return user; };

    // PRINT_ROUTE
    if (action === 'print') {
      const me = need();
      let P; try { P = require('./printer'); } catch (e) { if (e.code === 'MODULE_NOT_FOUND' && /printer/.test(e.message)) return json(res, 501, { ok: false, error: 'Yazdırma modülü bu sunucuda yok.' }); throw e; }
      try {
        const r = await P.handle(req, res, body, { getDevice, getSettings, user: me });
        if (!res.headersSent && !res.writableEnded) return json(res, 200, Object.assign({ ok: true }, r || {}));
      } catch (e) { if (!res.headersSent) return json(res, e.userError ? 400 : 500, { ok: false, error: e.message }); }
      return;
    }

    switch (action) {
      case 'setup': {
        if (userCount() > 0) return json(res, 400, { ok: false, error: 'Kurulum zaten yapılmış.' });
        const un = String(body.username || '').trim(), pw = String(body.password || ''), name = String(body.name || '').trim() || un;
        if (un.length < 3 || pw.length < 6) return json(res, 400, { ok: false, error: 'Kullanıcı adı en az 3, şifre en az 6 karakter olmalı.' });
        const r = Q(s => s.prepare('INSERT INTO piri_users(username,name,pass,is_admin,created) VALUES(?,?,?,1,?)').run(un, name, hashPw(pw), now()));
        const uu = Q(s => s.prepare('SELECT * FROM piri_users WHERE id=?').get(r.lastInsertRowid));
        return json(res, 200, { ok: true, token: newToken(uu.id), user: pubUser(uu) });
      }
      case 'login': {
        const ip = req.socket.remoteAddress || '';
        const f = failedLogins.get(ip) || { n: 0, t: 0 };
        if (f.n >= 8 && Date.now() - f.t < 5 * 60e3) return json(res, 429, { ok: false, error: 'Çok fazla hatalı deneme. 5 dakika sonra tekrar deneyin.' });
        const uu = Q(s => s.prepare('SELECT * FROM piri_users WHERE username=?').get(String(body.username || '').trim()));
        if (!uu || !checkPw(String(body.password || ''), uu.pass)) {
          failedLogins.set(ip, { n: f.n + 1, t: Date.now() });
          await new Promise(r => setTimeout(r, 700));
          return json(res, 401, { ok: false, error: 'Kullanıcı adı veya şifre hatalı.' });
        }
        failedLogins.delete(ip);
        return json(res, 200, { ok: true, token: newToken(uu.id), user: pubUser(uu) });
      }
      case 'logout': if (tok) { tokenCache.delete(String(tok)); Q(s => s.prepare('DELETE FROM piri_tokens WHERE token=?').run(String(tok))); } return json(res, 200, { ok: true });

      case 'snapshot': {
        const me = need();
        try { store.refreshIfChanged(false); } catch (e) {}
        return json(res, 200, { ok: true, ver: VER, user: pubUser(me), online: online(), db_state: dbState(),
          db: { seq: DB.seq, settings: DB.settings, technicians: DB.technicians, accessories: DB.accessories, statuses: DB.statuses, devices: DB.devices, history: DB.history, parts: DB.parts } });
      }
      case 'do': {
        const me = need();
        const a = String(body.action || '');
        if (core.READS.includes(a)) return json(res, 400, { ok: false, error: 'Okuma işlemleri uygulamada yapılır.' });
        if (REJECT[a]) return json(res, 400, { ok: false, error: REJECT[a] });
        if (a === 'settings_save' && !me.is_admin) return json(res, 403, { ok: false, error: 'Firma ayarlarını sadece yönetici değiştirebilir.' });
        let out;
        try { out = await store.mutate(a, body.data || {}, me); }
        catch (e) { if (e.userError) return json(res, store.state().ok ? 400 : 503, { ok: false, error: e.message }); throw e; }
        const chg = broadcast(out.ctx, me);
        return json(res, 200, Object.assign({ ok: true, ver: VER, chg }, out.result));
      }

      /* ---- Kullanıcı yönetimi ---- */
      case 'users': admin(); return json(res, 200, { ok: true, items: Q(s => s.prepare('SELECT id,username,name,is_admin,created FROM piri_users ORDER BY id').all()) });
      case 'user_save': {
        admin();
        const id = +body.id || 0, un = String(body.username || '').trim(), name = String(body.name || '').trim() || un, pw = String(body.password || ''), adm = body.is_admin ? 1 : 0;
        if (un.length < 3) return json(res, 400, { ok: false, error: 'Kullanıcı adı en az 3 karakter olmalı.' });
        if (Q(s => s.prepare('SELECT id FROM piri_users WHERE username=? AND id<>?').get(un, id))) return json(res, 400, { ok: false, error: 'Bu kullanıcı adı zaten var.' });
        if (id) {
          if (id === user.id && !adm) return json(res, 400, { ok: false, error: 'Kendi yönetici yetkinizi kaldıramazsınız.' });
          if (pw && pw.length < 6) return json(res, 400, { ok: false, error: 'Şifre en az 6 karakter olmalı.' });
          Q(s => s.prepare('UPDATE piri_users SET username=?, name=?, is_admin=? WHERE id=?').run(un, name, adm, id));
          if (pw) {
            Q(s => s.prepare('UPDATE piri_users SET pass=? WHERE id=?').run(hashPw(pw), id));
            Q(s => s.prepare('DELETE FROM piri_tokens WHERE user_id=? AND token<>?').run(id, String(tok)));
            tokenCache.clear();
          }
        } else {
          if (pw.length < 6) return json(res, 400, { ok: false, error: 'Şifre en az 6 karakter olmalı.' });
          Q(s => s.prepare('INSERT INTO piri_users(username,name,pass,is_admin,created) VALUES(?,?,?,?,?)').run(un, name, hashPw(pw), adm, now()));
        }
        return json(res, 200, { ok: true });
      }
      case 'user_delete': {
        admin();
        const id = +body.id;
        if (id === user.id) return json(res, 400, { ok: false, error: 'Kendi hesabınızı silemezsiniz.' });
        Q(s => { s.prepare('DELETE FROM piri_tokens WHERE user_id=?').run(id); s.prepare('DELETE FROM piri_users WHERE id=?').run(id); });
        tokenCache.clear();
        for (const c of clients) if (c.user.id === id) { send(c.ws, { t: 'logout' }); c.ws.close(); }
        return json(res, 200, { ok: true });
      }
      case 'password': {
        const me = need();
        const uu = Q(s => s.prepare('SELECT pass FROM piri_users WHERE id=?').get(me.id));
        if (!uu || !checkPw(String(body.old || ''), uu.pass)) return json(res, 400, { ok: false, error: 'Mevcut şifre hatalı.' });
        if (String(body.new || '').length < 6) return json(res, 400, { ok: false, error: 'Yeni şifre en az 6 karakter olmalı.' });
        Q(s => s.prepare('UPDATE piri_users SET pass=? WHERE id=?').run(hashPw(String(body.new)), me.id));
        return json(res, 200, { ok: true });
      }

      /* ---- Yedek: veritabanı dosyasının tutarlı kopyası ---- */
      case 'backup': {
        admin();
        const tmp = path.join(os.tmpdir(), `piri-yedek-${process.pid}-${Date.now()}.db`);
        try { store.vacuumInto(tmp); } catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} if (e.userError) return json(res, 503, { ok: false, error: e.message }); throw e; }
        const size = fs.statSync(tmp).size;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Content-Disposition': `attachment; filename="veritabani-yedek-${now().slice(0, 10)}.db"`, 'Access-Control-Allow-Origin': '*' });
        const rs = fs.createReadStream(tmp);
        rs.pipe(res);
        const rm = () => fs.unlink(tmp, () => {});
        rs.on('close', rm); rs.on('error', rm);
        return;
      }
      case 'import':
        admin();
        return json(res, 400, { ok: false, error: 'Eski JSON yedeğini içe aktarma 2.4 sürümünde kapalı. Veriler artık dükkandaki ortak veritabani.db dosyasında tutuluyor.' });

      /* ---- Veritabanı yolu (Windows programı kullanır; sadece bu bilgisayardan) ---- */
      case 'dbconfig': {
        if (!isLocal(req)) return json(res, 403, { ok: false, error: 'Veritabanı yolu sadece sunucunun çalıştığı bilgisayardan değiştirilebilir.' });
        // Veritabanı açıksa yönetici gerekir. Açılamıyorsa (yanlış yol, ağ yok) kullanıcı doğrulanamaz; o zaman yerel erişim yeterli.
        let hasUsers = false; try { hasUsers = store.state().ok && userCount() > 0; } catch (e) {}
        if (hasUsers) admin();
        const info = dbPathInfo();
        if (req.method === 'GET' || body.dbPath === undefined) {
          return json(res, 200, { ok: true, dbPath: info.path, source: info.source, configPath: info.config, envOverride: !!info.env, defaultPath: DEFAULT_DB, db: dbState() });
        }
        const np = String(body.dbPath || '').trim();
        if (np.length > 1024) return json(res, 400, { ok: false, error: 'Yol çok uzun.' });
        const cfg = readConfig(); cfg.dbPath = np;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
        if (info.env) return json(res, 200, { ok: true, saved: true, envOverride: true, dbPath: info.path, db: dbState(), warning: 'DB_PATH ortam değişkeni tanımlı olduğu için yeni yol sunucu yeniden başlatılınca ve DB_PATH kaldırılınca geçerli olur.' });
        await openDb();
        VER++; sendAll({ t: 'reload', ver: VER });
        const st = dbState();
        return json(res, 200, { ok: true, saved: true, dbPath: dbPathInfo().path, db: st });
      }
      default: return json(res, 404, { ok: false, error: 'Bilinmeyen işlem: ' + action });
    }
  } catch (e) {
    if (e.code === 401 || e.code === 403 || e.code === 503) return json(res, e.code, { ok: false, error: e.message });
    if (e.userError) return json(res, store.state().ok ? 400 : 503, { ok: false, error: e.message });
    console.error(now(), action, e);
    return json(res, 500, { ok: false, error: 'Sunucu hatası: ' + e.message });
  }
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/ws') return socket.destroy();
  let user = null; try { user = userByToken(u.searchParams.get('token')); } catch (e) {}
  if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => {
    const c = { ws, user, alive: true };
    clients.add(c);
    send(ws, { t: 'hello', ver: VER, db: dbState() });
    broadcastPresence();
    ws.on('pong', () => { c.alive = true; });
    ws.on('message', m => { try { const x = JSON.parse(m); if (x.t === 'ping') send(ws, { t: 'pong', ver: VER }); } catch (e) {} });
    ws.on('close', () => { clients.delete(c); broadcastPresence(); });
    ws.on('error', () => {});
  });
});
setInterval(() => { for (const c of clients) { if (!c.alive) { c.ws.terminate(); clients.delete(c); continue; } c.alive = false; try { c.ws.ping(); } catch (e) {} } }, 25000);

/* ---------- Açılış ---------- */
async function openDb() {
  const info = dbPathInfo();
  const st = await store.open(info.path, { createIfMissing: info.source === 'default' });
  if (st.ok) { importOldUsers(); store.dailyBackup(BACKUP_DIR); }
  return st;
}
process.on('uncaughtException', e => { console.error(now(), 'Beklenmeyen hata:', e); });
process.on('unhandledRejection', e => { console.error(now(), 'Beklenmeyen hata:', e); });

(async () => {
  await openDb();
  store.startWatch();
  setInterval(() => store.dailyBackup(BACKUP_DIR), 3600e3); // saatte bir bakar, günde bir yedek alır
  server.listen(PORT, '0.0.0.0', () => log(`Piri Servis sunucusu çalışıyor: http://0.0.0.0:${PORT}  (veritabanı: ${dbPathInfo().path})`));
})();

module.exports = { getDevice, getSettings };
