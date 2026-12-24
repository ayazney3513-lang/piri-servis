/* Piri Servis - Sunucu
 * Node.js 22.5+ (önerilen 24 LTS). Tek bağımlılık: ws
 * Çalıştırma:  node server.js      (PORT=8090, veriler ./data/servis.db)
 */
'use strict';
process.env.TZ = process.env.TZ || 'Europe/Istanbul';
process.removeAllListeners('warning'); // node:sqlite deneysel uyarısını gizle

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 8090;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(__dirname, 'public');
const Core = require(fs.existsSync(path.join(PUBLIC_DIR, 'core.js')) ? path.join(PUBLIC_DIR, 'core.js') : path.join(__dirname, '..', 'app', 'www', 'core.js'));

fs.mkdirSync(DATA_DIR, { recursive: true });
const sql = new DatabaseSync(path.join(DATA_DIR, 'servis.db'));
sql.exec(`
PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS parts (id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ih ON history(device_id);
CREATE INDEX IF NOT EXISTS ip ON parts(device_id);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT, pass TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created TEXT);
CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT);
`);

/* ---------- Veriyi belleğe yükle ---------- */
const META_KEYS = ['seq', 'settings', 'technicians', 'accessories', 'statuses'];
function loadDB() {
  const DB = Core.freshDB();
  const m = {}; for (const r of sql.prepare('SELECT key,data FROM meta').all()) m[r.key] = JSON.parse(r.data);
  META_KEYS.forEach(k => { if (m[k] !== undefined) DB[k] = m[k]; });
  DB.devices = sql.prepare('SELECT data FROM devices ORDER BY id').all().map(r => JSON.parse(r.data));
  DB.history = sql.prepare('SELECT data FROM history ORDER BY id').all().map(r => JSON.parse(r.data));
  DB.parts = sql.prepare('SELECT data FROM parts ORDER BY id').all().map(r => JSON.parse(r.data));
  return DB;
}
let DB = loadDB();
let core = Core.create(DB);
let VER = Date.now();

const qUpDev = sql.prepare('INSERT OR REPLACE INTO devices(id,data) VALUES(?,?)');
const qDelDev = sql.prepare('DELETE FROM devices WHERE id=?');
const qDelH = sql.prepare('DELETE FROM history WHERE device_id=?');
const qDelP = sql.prepare('DELETE FROM parts WHERE device_id=?');
const qInsH = sql.prepare('INSERT OR REPLACE INTO history(id,device_id,data) VALUES(?,?,?)');
const qInsP = sql.prepare('INSERT OR REPLACE INTO parts(id,device_id,data) VALUES(?,?,?)');
const qMeta = sql.prepare('INSERT OR REPLACE INTO meta(key,data) VALUES(?,?)');
function saveMeta() { META_KEYS.forEach(k => qMeta.run(k, JSON.stringify(DB[k]))); }
if (!sql.prepare("SELECT 1 FROM meta WHERE key='statuses'").get()) saveMeta();
// Eski varsayılan durum/aksesuar adlarını ve renklerini güncelle (bir kez)
if (Core.migrate && Core.migrate(DB)) {
  sql.exec('BEGIN');
  DB.devices.filter(d => d._mig).forEach(d => { delete d._mig; qUpDev.run(d.id, JSON.stringify(d)); });
  saveMeta(); sql.exec('COMMIT');
  console.log('Varsayılan durum ve aksesuar adları güncellendi.');
}
function devBundle(id) {
  return { d: DB.devices.find(x => +x.id === +id), h: DB.history.filter(x => +x.device_id === +id), p: DB.parts.filter(x => +x.device_id === +id) };
}
function persist(ctx) {
  sql.exec('BEGIN');
  try {
    for (const id of ctx.deleted) { qDelDev.run(id); qDelH.run(id); qDelP.run(id); }
    for (const id of ctx.changed) {
      if (ctx.deleted.has(id)) continue;
      const b = devBundle(id); if (!b.d) continue;
      qUpDev.run(id, JSON.stringify(b.d));
      qDelH.run(id); b.h.forEach(h => qInsH.run(h.id, id, JSON.stringify(h)));
      qDelP.run(id); b.p.forEach(p => qInsP.run(p.id, id, JSON.stringify(p)));
    }
    if (ctx.meta) saveMeta();
    sql.exec('COMMIT');
  } catch (e) { sql.exec('ROLLBACK'); DB = loadDB(); core = Core.create(DB); throw e; }
}

/* ---------- Kullanıcılar ---------- */
const now = () => Core.ts();
function hashPw(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); }
function checkPw(pw, h) { const [salt, k] = String(h).split(':'); if (!salt || !k) return false; const a = crypto.scryptSync(pw, salt, 32); const b = Buffer.from(k, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const userCount = () => sql.prepare('SELECT COUNT(*) c FROM users').get().c;
function userByToken(tok) {
  if (!tok) return null;
  return sql.prepare('SELECT u.id,u.username,u.name,u.is_admin FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token=?').get(String(tok)) || null;
}
function newToken(uid) { const t = crypto.randomBytes(24).toString('hex'); sql.prepare('INSERT INTO tokens(token,user_id,created) VALUES(?,?,?)').run(t, uid, now()); return t; }
function ensureTechnician(name) {
  name = String(name || '').trim(); if (!name) return;
  if (!DB.technicians.some(t => t.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'))) {
    const { ctx } = core.run('list_save', { table: 'technicians', name });
    persist(ctx); broadcast(ctx, null);
  }
}
const pubUser = u => ({ id: u.id, username: u.username, name: u.name, is_admin: +u.is_admin });

/* ---------- Canlı bağlantılar ---------- */
const clients = new Set(); // { ws, user }
function send(ws, obj) { try { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) {} }
function broadcast(ctx, user) {
  VER++;
  const msg = changeMsg(ctx, user);
  const s = JSON.stringify(msg);
  for (const c of clients) { try { if (c.ws.readyState === 1) c.ws.send(s); } catch (e) {} }
  return msg;
}
function changeMsg(ctx, user) {
  return {
    t: 'chg', ver: VER, devs: [...ctx.changed].filter(id => !ctx.deleted.has(id)).map(devBundle).filter(b => b.d), del: [...ctx.deleted],
    meta: ctx.meta ? { seq: DB.seq, settings: DB.settings, technicians: DB.technicians, accessories: DB.accessories, statuses: DB.statuses } : null,
    by: user ? user.name : '', by_id: user ? user.id : 0,
    notify: ctx.notify.map(n => Object.assign({ by: user ? user.name : '' }, n)) };
}
function online() { const m = new Map(); for (const c of clients) m.set(c.user.id, c.user.name); return [...m.values()]; }
function broadcastPresence() { const o = online(); for (const c of clients) send(c.ws, { t: 'presence', online: o }); }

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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(p)));
  if (!f.startsWith(PUBLIC_DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Bulunamadı'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(res);
}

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
    const user = userByToken(tok);
    const need = () => { if (!user) { const e = new Error('Oturum süresi doldu, tekrar giriş yapın.'); e.code = 401; throw e; } return user; };
    const admin = () => { need(); if (!user.is_admin) { const e = new Error('Bu işlem için yönetici yetkisi gerekir.'); e.code = 403; throw e; } return user; };

    switch (action) {
      case 'ping': return json(res, 200, { ok: true, app: 'piri-servis', needs_setup: userCount() === 0, ver: VER });

      case 'setup': {
        if (userCount() > 0) return json(res, 400, { ok: false, error: 'Kurulum zaten yapılmış.' });
        const un = String(body.username || '').trim(), pw = String(body.password || ''), name = String(body.name || '').trim() || un;
        if (un.length < 3 || pw.length < 6) return json(res, 400, { ok: false, error: 'Kullanıcı adı en az 3, şifre en az 6 karakter olmalı.' });
        const r = sql.prepare('INSERT INTO users(username,name,pass,is_admin,created) VALUES(?,?,?,1,?)').run(un, name, hashPw(pw), now());
        ensureTechnician(name);
        const uu = sql.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
        return json(res, 200, { ok: true, token: newToken(uu.id), user: pubUser(uu) });
      }
      case 'login': {
        const ip = req.socket.remoteAddress || '';
        const f = failedLogins.get(ip) || { n: 0, t: 0 };
        if (f.n >= 8 && Date.now() - f.t < 5 * 60e3) return json(res, 429, { ok: false, error: 'Çok fazla hatalı deneme. 5 dakika sonra tekrar deneyin.' });
        const uu = sql.prepare('SELECT * FROM users WHERE username=?').get(String(body.username || '').trim());
        if (!uu || !checkPw(String(body.password || ''), uu.pass)) {
          failedLogins.set(ip, { n: f.n + 1, t: Date.now() });
          await new Promise(r => setTimeout(r, 700));
          return json(res, 401, { ok: false, error: 'Kullanıcı adı veya şifre hatalı.' });
        }
        failedLogins.delete(ip);
        return json(res, 200, { ok: true, token: newToken(uu.id), user: pubUser(uu) });
      }
      case 'logout': if (tok) sql.prepare('DELETE FROM tokens WHERE token=?').run(String(tok)); return json(res, 200, { ok: true });

      case 'snapshot': {
        const me = need();
        return json(res, 200, { ok: true, ver: VER, user: pubUser(me), online: online(),
          db: { seq: DB.seq, settings: DB.settings, technicians: DB.technicians, accessories: DB.accessories, statuses: DB.statuses, devices: DB.devices, history: DB.history, parts: DB.parts } });
      }
      case 'do': {
        const me = need();
        const a = String(body.action || '');
        if (core.READS.includes(a)) return json(res, 400, { ok: false, error: 'Okuma işlemleri uygulamada yapılır.' });
        if (a === 'settings_save' && !me.is_admin) return json(res, 403, { ok: false, error: 'Firma ayarlarını sadece yönetici değiştirebilir.' });
        let out;
        try { out = core.run(a, body.data || {}, me); }
        catch (e) { if (e.userError) return json(res, 400, { ok: false, error: e.message }); throw e; }
        persist(out.ctx);
        const chg = broadcast(out.ctx, me);
        return json(res, 200, Object.assign({ ok: true, ver: VER, chg }, out.result));
      }

      /* ---- Kullanıcı yönetimi ---- */
      case 'users': admin(); return json(res, 200, { ok: true, items: sql.prepare('SELECT id,username,name,is_admin,created FROM users ORDER BY id').all() });
      case 'user_save': {
        admin();
        const id = +body.id || 0, un = String(body.username || '').trim(), name = String(body.name || '').trim() || un, pw = String(body.password || ''), adm = body.is_admin ? 1 : 0;
        if (un.length < 3) return json(res, 400, { ok: false, error: 'Kullanıcı adı en az 3 karakter olmalı.' });
        const dupe = sql.prepare('SELECT id FROM users WHERE username=? AND id<>?').get(un, id);
        if (dupe) return json(res, 400, { ok: false, error: 'Bu kullanıcı adı zaten var.' });
        if (id) {
          if (id === user.id && !adm) return json(res, 400, { ok: false, error: 'Kendi yönetici yetkinizi kaldıramazsınız.' });
          sql.prepare('UPDATE users SET username=?, name=?, is_admin=? WHERE id=?').run(un, name, adm, id);
          if (pw) {
            if (pw.length < 6) return json(res, 400, { ok: false, error: 'Şifre en az 6 karakter olmalı.' });
            sql.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPw(pw), id);
            sql.prepare('DELETE FROM tokens WHERE user_id=? AND token<>?').run(id, String(tok));
          }
        } else {
          if (pw.length < 6) return json(res, 400, { ok: false, error: 'Şifre en az 6 karakter olmalı.' });
          sql.prepare('INSERT INTO users(username,name,pass,is_admin,created) VALUES(?,?,?,?,?)').run(un, name, hashPw(pw), adm, now());
        }
        ensureTechnician(name);
        return json(res, 200, { ok: true });
      }
      case 'user_delete': {
        admin();
        const id = +body.id;
        if (id === user.id) return json(res, 400, { ok: false, error: 'Kendi hesabınızı silemezsiniz.' });
        sql.prepare('DELETE FROM tokens WHERE user_id=?').run(id);
        sql.prepare('DELETE FROM users WHERE id=?').run(id);
        for (const c of clients) if (c.user.id === id) { send(c.ws, { t: 'logout' }); c.ws.close(); }
        return json(res, 200, { ok: true });
      }
      case 'password': {
        const me = need();
        const uu = sql.prepare('SELECT pass FROM users WHERE id=?').get(me.id);
        if (!checkPw(String(body.old || ''), uu.pass)) return json(res, 400, { ok: false, error: 'Mevcut şifre hatalı.' });
        if (String(body.new || '').length < 6) return json(res, 400, { ok: false, error: 'Yeni şifre en az 6 karakter olmalı.' });
        sql.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPw(String(body.new)), me.id);
        return json(res, 200, { ok: true });
      }

      /* ---- Yedek ---- */
      case 'backup': {
        admin();
        const data = JSON.stringify(Object.assign({ app: 'piri-servis', exported: now() }, { seq: DB.seq, settings: DB.settings, technicians: DB.technicians, accessories: DB.accessories, statuses: DB.statuses, devices: DB.devices, history: DB.history, parts: DB.parts }));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="piri-servis-yedek-${now().slice(0, 10)}.json"`, 'Access-Control-Allow-Origin': '*' });
        return res.end(data);
      }
      case 'import': {
        admin();
        const d = body.data;
        if (!d || d.app !== 'piri-servis' || !Array.isArray(d.devices)) return json(res, 400, { ok: false, error: 'Bu bir Piri Servis yedek dosyası değil.' });
        const base = Core.freshDB();
        const n = Object.assign(base, {
          seq: d.seq || {}, settings: Object.assign(base.settings, d.settings || {}), technicians: d.technicians || [], accessories: d.accessories || base.accessories,
          statuses: (d.statuses && d.statuses.length) ? d.statuses : base.statuses, devices: d.devices, history: d.history || [], parts: d.parts || []
        });
        // Mevcut veriyi yedekle, sonra değiştir
        fs.copyFileSync(path.join(DATA_DIR, 'servis.db'), path.join(DATA_DIR, `once-ice-aktarma-${Date.now()}.db`));
        sql.exec('BEGIN');
        try {
          sql.exec('DELETE FROM devices; DELETE FROM history; DELETE FROM parts;');
          n.devices.forEach(x => qUpDev.run(+x.id, JSON.stringify(x)));
          n.history.forEach(x => qInsH.run(+x.id, +x.device_id, JSON.stringify(x)));
          n.parts.forEach(x => qInsP.run(+x.id, +x.device_id, JSON.stringify(x)));
          META_KEYS.forEach(k => qMeta.run(k, JSON.stringify(n[k])));
          sql.exec('COMMIT');
        } catch (e) { sql.exec('ROLLBACK'); throw e; }
        DB = loadDB(); core = Core.create(DB); VER++;
        for (const c of clients) send(c.ws, { t: 'reload', ver: VER });
        for (const uu of sql.prepare('SELECT name FROM users').all()) ensureTechnician(uu.name);
        return json(res, 200, { ok: true, count: DB.devices.length });
      }
      default: return json(res, 404, { ok: false, error: 'Bilinmeyen işlem: ' + action });
    }
  } catch (e) {
    if (e.code === 401 || e.code === 403) return json(res, e.code, { ok: false, error: e.message });
    console.error(now(), action, e);
    return json(res, 500, { ok: false, error: 'Sunucu hatası: ' + e.message });
  }
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/ws') return socket.destroy();
  const user = userByToken(u.searchParams.get('token'));
  if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => {
    const c = { ws, user, alive: true };
    clients.add(c);
    send(ws, { t: 'hello', ver: VER });
    broadcastPresence();
    ws.on('pong', () => { c.alive = true; });
    ws.on('message', m => { try { const x = JSON.parse(m); if (x.t === 'ping') send(ws, { t: 'pong', ver: VER }); } catch (e) {} });
    ws.on('close', () => { clients.delete(c); broadcastPresence(); });
    ws.on('error', () => {});
  });
});
setInterval(() => { for (const c of clients) { if (!c.alive) { c.ws.terminate(); clients.delete(c); continue; } c.alive = false; try { c.ws.ping(); } catch (e) {} } }, 25000);

/* ---------- Otomatik günlük yedek (son 14 gün) ---------- */
function dailyBackup() {
  try {
    const dir = path.join(DATA_DIR, 'yedekler'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `servis-${now().slice(0, 10)}.db`);
    if (!fs.existsSync(f)) { sql.exec('PRAGMA wal_checkpoint(FULL)'); fs.copyFileSync(path.join(DATA_DIR, 'servis.db'), f); }
    fs.readdirSync(dir).filter(x => x.endsWith('.db')).sort().slice(0, -14).forEach(x => fs.unlinkSync(path.join(dir, x)));
  } catch (e) { console.error('Yedek hatası', e.message); }
}
dailyBackup(); setInterval(dailyBackup, 3600e3);

server.listen(PORT, '0.0.0.0', () => console.log(`Piri Servis sunucusu çalışıyor: http://0.0.0.0:${PORT}  (${DB.devices.length} cihaz kaydı)`));
