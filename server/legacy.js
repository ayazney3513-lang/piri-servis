/* Piri Servis - eski PHP panelinin SQLite dosyası (veritabani.db) ile çalışma katmanı
 *
 * - Dosya ağ paylaşımında olabilir; birden çok bilgisayar ve PHP paneli aynı anda kullanır.
 * - journal_mode=DELETE (ağda WAL yok), busy_timeout=3000 (8 sn sunucuyu kilitliyordu).
 * - Her yazma BEGIN IMMEDIATE içinde: dosya değiştiyse önce yeniden yükle, CORE.run, sadece
 *   dokunulan cihazların satırlarını açık kimliklerle yaz, COMMIT. Hata olursa ROLLBACK + yeniden yükle.
 * - 2 sn'de bir PRAGMA data_version ile dış değişiklik (PHP veya başka bilgisayar) aranır.
 * - Saatler: cihazlar.kayit_tarihi/odeme_tarihi/fatura_tarihi yerel; islem_gecmisi.islem_tarihi ve
 *   kullanilan_parcalar.eklenme_tarihi UTC (okurken Europe/Istanbul'a çevrilir).
 */
'use strict';
process.env.TZ = process.env.TZ || 'Europe/Istanbul';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const EXTERNAL_BY = 'Eski panel veya başka bilgisayar';
const BUSY_MSG = 'Veritabanı meşgul, tekrar deneyin.';
const FATURA_COLS = ['fatura_kesildi', 'fatura_durumu', 'fatura', 'faturali'];
const OZEL_COLS = ['ozel_not', 'ozel_notlar', 'gizli_not'];

/* ---------- Saat dönüşümleri ---------- */
const p2 = n => String(n).padStart(2, '0');
const RX_DT = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/;
function localTs(d) { return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; }
function utcToLocal(s) {
  if (s == null || s === '') return '';
  const m = RX_DT.exec(String(s)); if (!m) return String(s);
  return localTs(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))));
}
function localToUtc(s) {
  const m = RX_DT.exec(String(s || '')); if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).toISOString().slice(0, 19).replace('T', ' ');
}
const nowish = utc => !!utc && Math.abs(Date.parse(utc.replace(' ', 'T') + 'Z') - Date.now()) <= 120e3;
const localStr = s => (s == null ? '' : String(s));
const sval = v => (v == null ? '' : String(v));

/* ---------- SQLite hata sınıfları ---------- */
const prim = e => (e && typeof e.errcode === 'number' ? e.errcode & 0xff : -1);
const isBusy = e => [5, 6].includes(prim(e));
const isIo = e => [10, 11, 13, 14, 22, 26].includes(prim(e)) || /ENOENT|EACCES|EIO|unable to open|disk I\/O|not a database|database is closed/i.test(String(e && e.message));
function userErr(m) { const e = new Error(m); e.userError = true; return e; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- Şema (dosya yoksa eski şema, eksikse ek tablolar) ---------- */
const LEGACY_DDL = `
CREATE TABLE IF NOT EXISTS teknisyenler (id INTEGER PRIMARY KEY AUTOINCREMENT, ad_soyad TEXT NOT NULL, aktif INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS servis_durumlari (id INTEGER PRIMARY KEY AUTOINCREMENT, durum_adi TEXT NOT NULL, renk TEXT DEFAULT 'secondary');
CREATE TABLE IF NOT EXISTS aksesuarlar (id INTEGER PRIMARY KEY AUTOINCREMENT, aksesuar_adi TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cihazlar (id INTEGER PRIMARY KEY AUTOINCREMENT, kayit_tarihi DATETIME DEFAULT CURRENT_TIMESTAMP, musteri_adi TEXT NOT NULL,
  musteri_tel TEXT NOT NULL, marka_model TEXT NOT NULL, cihaz_sn TEXT NOT NULL, musteri_sikayeti TEXT, ilk_gorus TEXT, teslim_alan_id INTEGER,
  son_durum_id INTEGER, son_fiyat REAL DEFAULT 0, odeme_durumu INTEGER DEFAULT 0, odeme_turu TEXT, odeme_aciklama TEXT, odeme_tarihi DATETIME,
  fatura_kesildi INTEGER DEFAULT 0, fatura_tarihi DATETIME, ozel_not TEXT,
  FOREIGN KEY (teslim_alan_id) REFERENCES teknisyenler(id), FOREIGN KEY (son_durum_id) REFERENCES servis_durumlari(id));
CREATE TABLE IF NOT EXISTS cihaz_aksesuar (cihaz_id INTEGER, aksesuar_id INTEGER, PRIMARY KEY (cihaz_id, aksesuar_id),
  FOREIGN KEY (cihaz_id) REFERENCES cihazlar(id) ON DELETE CASCADE, FOREIGN KEY (aksesuar_id) REFERENCES aksesuarlar(id));
CREATE TABLE IF NOT EXISTS islem_gecmisi (id INTEGER PRIMARY KEY AUTOINCREMENT, cihaz_id INTEGER NOT NULL, teknisyen_id INTEGER NOT NULL,
  islem_tarihi DATETIME DEFAULT CURRENT_TIMESTAMP, yapilan_islem TEXT NOT NULL, durum_id INTEGER,
  FOREIGN KEY (cihaz_id) REFERENCES cihazlar(id) ON DELETE CASCADE, FOREIGN KEY (teknisyen_id) REFERENCES teknisyenler(id),
  FOREIGN KEY (durum_id) REFERENCES servis_durumlari(id));
`;
const PARTS_DDL = `CREATE TABLE IF NOT EXISTS kullanilan_parcalar (id INTEGER PRIMARY KEY AUTOINCREMENT, cihaz_id INTEGER NOT NULL, urun_tipi TEXT NOT NULL,
  marka TEXT, model TEXT, seri_no TEXT, eklenme_tarihi DATETIME DEFAULT CURRENT_TIMESTAMP, cikarildi_mi INTEGER DEFAULT 0, notlar TEXT,
  FOREIGN KEY (cihaz_id) REFERENCES cihazlar(id));
CREATE INDEX IF NOT EXISTS idx_parca_sn ON kullanilan_parcalar(seri_no);`;
const PIRI_DDL = `
CREATE TABLE IF NOT EXISTS piri_users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT,
  pass TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created TEXT);
CREATE TABLE IF NOT EXISTS piri_tokens (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT);
CREATE TABLE IF NOT EXISTS piri_settings (key TEXT PRIMARY KEY, value TEXT);
`;

/**
 * @param {object} o  { Core, log, onExternal(diff), onState(state) }
 */
function createStore(o) {
  const Core = o.Core;
  const log = o.log || ((...a) => console.log(...a));
  const S = { sql: null, path: '', ok: false, error: 'Henüz açılmadı', ino: null, lastDV: null, retryT: null, opening: false,
    fcol: null, fdcol: null, ocol: null, pcik: false, pnot: false };
  // Bellekteki model: core.js'in beklediği şekil. Nesne sabit kalır, alanları yenilenir.
  const DB = Core.freshDB();
  DB.devices = []; DB.history = []; DB.parts = [];
  const core = Core.create(DB);
  // Diskteki son halin model karşılığı (neyin değiştiğini bulmak için)
  const base = { dev: new Map(), hist: new Map(), part: new Map(), acc: new Map(), row: new Map(), settings: '{}' };
  let allTechs = [];

  /* ---------- Açma / kapama ---------- */
  function state() { return { ok: S.ok, error: S.ok ? '' : S.error, path: S.path }; }
  function setDown(err) {
    const msg = typeof err === 'string' ? err : (err && err.message) || String(err);
    if (S.ok || S.error !== msg) log('Veritabanına ulaşılamıyor:', msg);
    S.ok = false; S.error = msg;
    try { if (S.sql) S.sql.close(); } catch (e) {}
    S.sql = null;
    scheduleRetry();
    if (o.onState) o.onState(state());
  }
  function scheduleRetry() {
    if (S.retryT || !S.path) return;
    S.retryT = setTimeout(() => { S.retryT = null; open(S.path).catch(() => {}); }, 5000);
  }
  async function statQuick(p, ms = 4000) {
    let t;
    try { return await Promise.race([fs.promises.stat(p), new Promise((_, no) => { t = setTimeout(() => no(new Error('Dosyaya erişim zaman aşımına uğradı: ' + p)), ms); })]); }
    finally { clearTimeout(t); }
  }

  /** Dosyayı açar (yoksa ve createIfMissing ise eski şemayla oluşturur) ve belleğe yükler */
  async function open(p, opts = {}) {
    if (S.opening) return state();
    S.opening = true;
    try {
      if (S.retryT) { clearTimeout(S.retryT); S.retryT = null; }
      if (S.sql) { try { S.sql.close(); } catch (e) {} S.sql = null; }
      S.path = p; S.ok = false;
      let st = null, created = false;
      try { st = await statQuick(p); } catch (e) {
        if (e.code === 'ENOENT' && opts.createIfMissing) { fs.mkdirSync(path.dirname(p), { recursive: true }); created = true; }
        else throw new Error(e.code === 'ENOENT' ? 'Veritabanı dosyası bulunamadı: ' + p : e.message);
      }
      if (st && st.isDirectory()) throw new Error('Bu yol bir klasör, veritabanı dosyası değil: ' + p);
      const sql = new DatabaseSync(p);
      S.sql = sql;
      sql.exec('PRAGMA busy_timeout=3000');
      const jm = String(Object.values(sql.prepare('PRAGMA journal_mode').get())[0]).toLowerCase();
      if (jm !== 'delete') sql.exec('PRAGMA journal_mode=DELETE');
      if (created) createLegacy(sql);
      ensureSchema(sql);
      S.ino = (st || fs.statSync(p)).ino || null;
      const old = snapshotKeys();
      readTx(() => { loadAll(); S.lastDV = dv(); });
      S.ok = true; S.error = '';
      log(`Veritabanı açıldı: ${p} (${DB.devices.length} cihaz)` + (created ? ' [yeni oluşturuldu]' : ''));
      if (o.onState) o.onState(state());
      if (old.size) emitDiff(old);
      return state();
    } catch (e) {
      setDown(e);
      return state();
    } finally { S.opening = false; }
  }
  function readTx(fn) { S.sql.exec('BEGIN'); try { return fn(); } finally { try { S.sql.exec('COMMIT'); } catch (e) {} } }

  function createLegacy(sql) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      sql.exec(LEGACY_DDL);
      const qs = sql.prepare('INSERT OR IGNORE INTO servis_durumlari(id,durum_adi,renk) VALUES(?,?,?)');
      Core.STATUS_SEED.forEach(x => qs.run(x[0], x[1], x[2]));
      const qt = sql.prepare('INSERT OR IGNORE INTO teknisyenler(id,ad_soyad,aktif) VALUES(?,?,1)');
      Core.TECH_SEED.forEach(x => qt.run(x[0], x[1]));
      const qa = sql.prepare('INSERT OR IGNORE INTO aksesuarlar(id,aksesuar_adi) VALUES(?,?)');
      Core.ACC_SEED.forEach(x => qa.run(x[0], x[1]));
      sql.exec('COMMIT');
    } catch (e) { try { sql.exec('ROLLBACK'); } catch (x) {} throw e; }
  }

  /** Eksik tablo/sütunları ekler. Var olan hiçbir şeyi silmez veya adını değiştirmez. */
  function ensureSchema(sql) {
    const has = t => !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    for (const t of ['cihazlar', 'islem_gecmisi', 'servis_durumlari', 'teknisyenler', 'aksesuarlar', 'cihaz_aksesuar'])
      if (!has(t)) throw new Error(`Bu dosya eski servis veritabanı değil ("${t}" tablosu yok).`);
    const cols = t => sql.prepare(`PRAGMA table_info(${t})`).all().map(r => r.name);
    const need = () => {
      const c = cols('cihazlar');
      const pc = has('kullanilan_parcalar') ? cols('kullanilan_parcalar') : null;
      return !FATURA_COLS.some(x => c.includes(x)) || !OZEL_COLS.some(x => c.includes(x)) || !pc || !pc.includes('cikarildi_mi') || !pc.includes('notlar')
        || !has('piri_users') || !has('piri_tokens') || !has('piri_settings');
    };
    if (need()) {
      sql.exec('BEGIN IMMEDIATE');
      try {
        sql.exec(PIRI_DDL);
        if (!has('kullanilan_parcalar')) sql.exec(PARTS_DDL);
        const pc = cols('kullanilan_parcalar');
        if (!pc.includes('cikarildi_mi')) sql.exec('ALTER TABLE kullanilan_parcalar ADD COLUMN cikarildi_mi INTEGER DEFAULT 0');
        if (!pc.includes('notlar')) sql.exec('ALTER TABLE kullanilan_parcalar ADD COLUMN notlar TEXT');
        const c = cols('cihazlar');
        if (!FATURA_COLS.some(x => c.includes(x))) { sql.exec('ALTER TABLE cihazlar ADD COLUMN fatura_kesildi INTEGER DEFAULT 0'); if (!c.includes('fatura_tarihi')) sql.exec('ALTER TABLE cihazlar ADD COLUMN fatura_tarihi DATETIME'); }
        if (!OZEL_COLS.some(x => c.includes(x))) sql.exec('ALTER TABLE cihazlar ADD COLUMN ozel_not TEXT');
        sql.exec('COMMIT');
      } catch (e) { try { sql.exec('ROLLBACK'); } catch (x) {} throw e; }
    }
    const c = cols('cihazlar');
    S.fcol = FATURA_COLS.find(x => c.includes(x));
    S.fdcol = c.includes('fatura_tarihi') ? 'fatura_tarihi' : null;
    S.ocol = OZEL_COLS.find(x => c.includes(x));
  }

  const dv = () => +Object.values(S.sql.prepare('PRAGMA data_version').get())[0];

  /* ---------- Okuma: satır -> model ---------- */
  const techName = id => { const t = allTechs.find(x => +x.id === +id); return t ? t.name : ''; };
  function invoiceOf(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number' || typeof v === 'bigint') return Number(v) ? 1 : 0;
    return ['', '0', 'hayir', 'yok', 'false', 'kesilmedi'].includes(Core.norm(v)) ? 0 : 1;
  }
  function payOf(r) {
    const n = Core.norm(r.odeme_turu);
    if (n === 'anlasmali') return 'agreed';   // odeme_turu, odeme_durumu'ndan önce gelir
    if (n === 'ucretsiz') return 'free';
    return +r.odeme_durumu === 1 ? 'paid' : 'unpaid';
  }
  function devFromRow(r, accIds) {
    const d = {
      id: +r.id, created: localStr(r.kayit_tarihi), created_by: '',
      customer: sval(r.musteri_adi), phone: sval(r.musteri_tel), model: sval(r.marka_model), sn: sval(r.cihaz_sn),
      complaint: sval(r.musteri_sikayeti), first_look: sval(r.ilk_gorus), technician: techName(r.teslim_alan_id),
      technician_id: r.teslim_alan_id == null ? null : +r.teslim_alan_id,
      accessories: (accIds || []).map(id => { const a = DB.accessories.find(x => +x.id === +id); return a ? a.name : null; }).filter(Boolean),
      status_id: r.son_durum_id == null ? null : +r.son_durum_id, price: +r.son_fiyat || 0,
      payment: payOf(r), payment_type: sval(r.odeme_turu), payment_note: sval(r.odeme_aciklama), payment_date: localStr(r.odeme_tarihi),
      invoice: S.fcol ? invoiceOf(r[S.fcol]) : 0, invoice_date: S.fdcol ? localStr(r[S.fdcol]) : '',
      private_note: S.ocol ? sval(r[S.ocol]) : '',
    };
    if (d.payment === 'agreed') d.payment_type = 'Anlaşmalı';
    if (d.payment === 'free') d.payment_type = 'Ücretsiz';
    return d;
  }
  function histFromRow(r) {
    const tech = techName(r.teknisyen_id);
    return { id: +r.id, device_id: +r.cihaz_id, date: utcToLocal(r.islem_tarihi), tech, tech_id: +r.teknisyen_id || null, status_id: +r.durum_id ? +r.durum_id : null, text: sval(r.yapilan_islem), by: tech };
  }
  function partFromRow(r) {
    return { id: +r.id, device_id: +r.cihaz_id, date: utcToLocal(r.eklenme_tarihi), type: sval(r.urun_tipi), brand: sval(r.marka), model: sval(r.model), sn: sval(r.seri_no), note: sval(r.notlar), by: '' };
  }
  const sortH = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
  function finishDevice(d, hs) {
    if (!d.status_id) { // durum boşsa son işlemin durumu; o da yoksa ilk durum
      const last = hs.filter(h => h.status_id).sort(sortH).pop();
      d.status_id = last ? last.status_id : (DB.statuses[0] ? DB.statuses[0].id : 1);
    }
    d.updated = hs.reduce((m, h) => (h.date > m ? h.date : m), d.created || '');
    d.updated_by = '';
    return d;
  }

  function loadMeta() {
    const sql = S.sql;
    allTechs = sql.prepare('SELECT id, ad_soyad, aktif FROM teknisyenler ORDER BY id').all()
      .map(r => ({ id: +r.id, name: sval(r.ad_soyad).trim(), active: r.aktif == null ? 1 : (+r.aktif ? 1 : 0) }));
    DB.technicians = allTechs.filter(t => t.active).map(t => ({ id: t.id, name: t.name, active: 1 }));
    DB.accessories = sql.prepare('SELECT id, aksesuar_adi FROM aksesuarlar ORDER BY id').all().map(r => ({ id: +r.id, name: sval(r.aksesuar_adi).trim() }));
    DB.statuses = sql.prepare('SELECT id, durum_adi, renk FROM servis_durumlari ORDER BY id').all().map((r, i) => Core.mkStatus(+r.id, sval(r.durum_adi).trim(), r.renk, i + 1));
    const st = Core.defaultSettings();
    for (const r of sql.prepare('SELECT key, value FROM piri_settings').all()) { try { st[r.key] = JSON.parse(r.value); } catch (e) {} }
    st.printers = {
      a4: Core.cleanPrinter(st.printers && st.printers.a4, Core.PRINTER_DEF.a4),
      receipt: Core.cleanPrinter(st.printers && st.printers.receipt, Core.PRINTER_DEF.receipt)
    };
    DB.settings = st; base.settings = JSON.stringify(st);
  }
  function loadSeq() {
    const seq = {};
    for (const r of S.sql.prepare('SELECT name, seq FROM sqlite_sequence').all()) seq[r.name] = +r.seq || 0;
    const mx = t => +Object.values(S.sql.prepare(`SELECT COALESCE(MAX(id),0) m FROM ${t}`).get())[0] || 0;
    DB.seq = {
      devices: Math.max(seq.cihazlar || 0, mx('cihazlar')),
      history: Math.max(seq.islem_gecmisi || 0, mx('islem_gecmisi')),
      parts: Math.max(seq.kullanilan_parcalar || 0, mx('kullanilan_parcalar')),
    };
  }
  const PART_WHERE = 'COALESCE(cikarildi_mi,0)=0';
  function putDevice(r, accIds, hs) {
    const d = finishDevice(devFromRow(r, accIds), hs);
    base.dev.set(d.id, JSON.parse(JSON.stringify(d))); base.row.set(d.id, r); base.acc.set(d.id, accIds);
    return d;
  }
  /** Tüm veriyi diskten yükler (bir okuma işlemi içinde çağrılmalı) */
  function loadAll() {
    loadMeta();
    const sql = S.sql;
    const accMap = new Map();
    for (const r of sql.prepare('SELECT cihaz_id, aksesuar_id FROM cihaz_aksesuar ORDER BY cihaz_id, aksesuar_id').all()) {
      if (!accMap.has(+r.cihaz_id)) accMap.set(+r.cihaz_id, []);
      accMap.get(+r.cihaz_id).push(+r.aksesuar_id);
    }
    base.dev.clear(); base.hist.clear(); base.part.clear(); base.acc.clear(); base.row.clear();
    DB.history = sql.prepare('SELECT * FROM islem_gecmisi ORDER BY id').all().map(r => { const h = histFromRow(r); base.hist.set(h.id, Object.assign({}, h)); return h; });
    DB.parts = sql.prepare(`SELECT * FROM kullanilan_parcalar WHERE ${PART_WHERE} ORDER BY id`).all().map(r => { const x = partFromRow(r); base.part.set(x.id, Object.assign({}, x)); return x; });
    const hb = new Map(); DB.history.forEach(h => { if (!hb.has(h.device_id)) hb.set(h.device_id, []); hb.get(h.device_id).push(h); });
    DB.devices = sql.prepare('SELECT * FROM cihazlar ORDER BY id').all().map(r => putDevice(r, accMap.get(+r.id) || [], hb.get(+r.id) || []));
    loadSeq();
  }
  /** Sadece verilen cihazları diskten yeniden okur */
  function loadDevices(ids) {
    const sql = S.sql;
    loadSeq();
    for (const id0 of ids) {
      const id = +id0;
      for (const [hid, h] of base.hist) if (h.device_id === id) base.hist.delete(hid);
      for (const [pid, p] of base.part) if (p.device_id === id) base.part.delete(pid);
      DB.history = DB.history.filter(h => +h.device_id !== id);
      DB.parts = DB.parts.filter(p => +p.device_id !== id);
      const hs = sql.prepare('SELECT * FROM islem_gecmisi WHERE cihaz_id=? ORDER BY id').all(id).map(histFromRow);
      hs.forEach(h => { DB.history.push(h); base.hist.set(h.id, Object.assign({}, h)); });
      sql.prepare(`SELECT * FROM kullanilan_parcalar WHERE cihaz_id=? AND ${PART_WHERE} ORDER BY id`).all(id).forEach(r => { const x = partFromRow(r); DB.parts.push(x); base.part.set(x.id, Object.assign({}, x)); });
      const r = sql.prepare('SELECT * FROM cihazlar WHERE id=?').get(id);
      const i = DB.devices.findIndex(d => +d.id === id);
      if (!r) { if (i >= 0) DB.devices.splice(i, 1); base.dev.delete(id); base.row.delete(id); base.acc.delete(id); continue; }
      const accIds = sql.prepare('SELECT aksesuar_id FROM cihaz_aksesuar WHERE cihaz_id=? ORDER BY aksesuar_id').all(id).map(x => +x.aksesuar_id);
      const d = putDevice(r, accIds, hs);
      if (i >= 0) DB.devices[i] = d; else { DB.devices.push(d); DB.devices.sort((a, b) => a.id - b.id); }
    }
    DB.history.sort((a, b) => a.id - b.id); DB.parts.sort((a, b) => a.id - b.id);
  }

  /* ---------- Fark bulma (dış değişiklik) ---------- */
  const bundle = id => ({ d: DB.devices.find(x => +x.id === +id), h: DB.history.filter(x => +x.device_id === +id), p: DB.parts.filter(x => +x.device_id === +id) });
  const metaKey = () => JSON.stringify([DB.statuses, DB.technicians, DB.accessories, DB.settings]);
  function snapshotKeys() {
    const m = new Map(), hb = new Map(), pb = new Map();
    DB.history.forEach(h => { if (!hb.has(+h.device_id)) hb.set(+h.device_id, []); hb.get(+h.device_id).push(h); });
    DB.parts.forEach(p => { if (!pb.has(+p.device_id)) pb.set(+p.device_id, []); pb.get(+p.device_id).push(p); });
    DB.devices.forEach(d => m.set(+d.id, { k: JSON.stringify([d, hb.get(+d.id) || [], pb.get(+d.id) || []]), st: d.status_id }));
    m.meta = metaKey();
    return m;
  }
  function emitDiff(old) {
    const now = snapshotKeys();
    const changed = [], deleted = [], notify = [];
    for (const [id, v] of now) {
      const ov = old.get(id);
      const d = () => DB.devices.find(x => +x.id === id);
      if (!ov) {
        changed.push(id);
        if (old.size) notify.push({ kind: 'new', id, title: 'Yeni kayıt #' + id, body: [d().customer, d().model].filter(Boolean).join(', '), by: EXTERNAL_BY });
      } else if (ov.k !== v.k) {
        changed.push(id);
        if (+ov.st !== +v.st) notify.push({ kind: 'status', id, title: '#' + id + ' ' + d().customer, body: core.stOf(d().status_id).name, by: EXTERNAL_BY });
      }
    }
    for (const id of old.keys()) if (!now.has(id)) deleted.push(id);
    const meta = old.meta !== undefined && old.meta !== now.meta;
    if (!changed.length && !deleted.length && !meta) return null;
    const diff = { changed, deleted, meta, notify, devs: changed.map(bundle).filter(b => b.d) };
    if (o.onExternal) { try { o.onExternal(diff); } catch (e) { log('onExternal hatası', e); } }
    return diff;
  }

  /** Dosya başka biri tarafından değiştiyse yeniden yükler ve farkı yayar */
  function refreshIfChanged(inTx) {
    if (!S.ok) return null;
    if (dv() === S.lastDV) return null;
    const old = snapshotKeys();
    if (inTx) { loadAll(); S.lastDV = dv(); } else readTx(() => { loadAll(); S.lastDV = dv(); });
    return emitDiff(old);
  }

  /* ---------- Yazma: model -> satır ---------- */
  function techIdByName(name) {
    const n = Core.norm(name); if (!n) return null;
    const hit = allTechs.find(t => Core.norm(t.name) === n) || allTechs.find(t => Core.norm(t.name).replace(/ /g, '') === n.replace(/ /g, ''));
    return hit ? hit.id : null;
  }
  const fallbackTech = () => { const a = allTechs.find(t => t.active) || allTechs[0]; return a ? a.id : 1; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function accIdsOf(names) {
    const out = new Set();
    for (const nm of names || []) { const n = Core.norm(nm); const a = DB.accessories.find(x => Core.norm(x.name) === n); if (a) out.add(+a.id); }
    return [...out].sort((a, b) => a - b);
  }
  const nullIfEmpty = v => (v == null || String(v) === '' ? null : String(v));
  function payCols(d) {
    switch (d.payment) {
      case 'paid': return { odeme_durumu: 1, odeme_turu: nullIfEmpty(d.payment_type) };
      case 'free': return { odeme_durumu: 1, odeme_turu: 'Ücretsiz' };
      case 'agreed': return { odeme_durumu: 1, odeme_turu: 'Anlaşmalı' };
      default: return { odeme_durumu: 0, odeme_turu: nullIfEmpty(d.payment_type) };
    }
  }

  function writeDevice(id, user) {
    const sql = S.sql;
    const d = DB.devices.find(x => +x.id === +id);
    if (!d) return;
    Core.normPay(d);
    const b = base.dev.get(+id), row = base.row.get(+id);
    // Sadece yeni kayıtta veya ödeme/ücret bu işlemde değiştiyse: PHP'nin yazdığı ödenmiş kayıtların çoğunda
    // odeme_tarihi boş ve 'Ücretsiz' kayıtta ücret olabilir; ilgisiz bir yazmada (not, parça) bunlara dokunulmaz.
    const payChanged = !b || !same(d.payment, b.payment) || !same(d.payment_type, b.payment_type);
    if (d.payment === 'free' && (payChanged || !same(+d.price || 0, b.price))) d.price = 0;
    if (payChanged && d.payment !== 'unpaid' && !d.payment_date) d.payment_date = localTs(new Date());
    const tid = techIdByName(d.technician);
    if (!b) {
      // Yeni kayıt: yeni_kayit.php'nin yazdığı sütunlar + açık kimlik
      const cols = { id: +d.id, musteri_adi: d.customer, musteri_tel: d.phone || '', marka_model: d.model || '', cihaz_sn: d.sn || '',
        musteri_sikayeti: d.complaint || '', ilk_gorus: d.first_look || '', teslim_alan_id: tid != null ? tid : techIdByName(user && user.name),
        son_durum_id: d.status_id, kayit_tarihi: d.created || localTs(new Date()) };
      if (+d.price) cols.son_fiyat = +d.price;
      if (d.payment !== 'unpaid' || d.payment_type) Object.assign(cols, payCols(d));
      if (d.payment_note) cols.odeme_aciklama = d.payment_note;
      if (d.payment_date && d.payment !== 'unpaid') cols.odeme_tarihi = d.payment_date;
      if (S.fcol && +d.invoice) { cols[S.fcol] = 1; if (S.fdcol) cols[S.fdcol] = d.invoice_date || localTs(new Date()); }
      if (S.ocol && d.private_note) cols[S.ocol] = d.private_note;
      const k = Object.keys(cols);
      sql.prepare(`INSERT INTO cihazlar (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map(x => cols[x] === undefined ? null : cols[x]));
    } else {
      const up = {};
      const set = (f, col, v) => { if (!same(d[f], b[f])) up[col] = v; };
      set('customer', 'musteri_adi', d.customer);
      set('phone', 'musteri_tel', d.phone || '');
      set('model', 'marka_model', d.model || '');
      set('sn', 'cihaz_sn', d.sn || '');
      set('complaint', 'musteri_sikayeti', d.complaint);
      set('first_look', 'ilk_gorus', d.first_look);
      if (!same(d.technician, b.technician) && tid != null) up.teslim_alan_id = tid;
      set('status_id', 'son_durum_id', d.status_id);
      set('price', 'son_fiyat', +d.price || 0);
      if (!same(d.payment, b.payment) || !same(d.payment_type, b.payment_type)) Object.assign(up, payCols(d));
      set('payment_note', 'odeme_aciklama', nullIfEmpty(d.payment_note));
      set('payment_date', 'odeme_tarihi', nullIfEmpty(d.payment_date));
      set('created', 'kayit_tarihi', d.created);
      if (S.fcol && !same(+d.invoice ? 1 : 0, b.invoice)) {
        up[S.fcol] = +d.invoice ? 1 : 0;
        if (S.fdcol) up[S.fdcol] = +d.invoice ? (d.invoice_date || localTs(new Date())) : null;
      } else if (S.fdcol) set('invoice_date', S.fdcol, nullIfEmpty(d.invoice_date));
      if (S.ocol) set('private_note', S.ocol, nullIfEmpty(d.private_note));
      const k = Object.keys(up);
      if (k.length) sql.prepare(`UPDATE cihazlar SET ${k.map(x => x + '=?').join(', ')} WHERE id=?`).run(...k.map(x => up[x]), +id);
    }
    // Aksesuarlar
    const want = accIdsOf(d.accessories), had = base.acc.get(+id) || [];
    // Aksesuar listesi değişmediyse dokunma (listede olmayan/aynı adlı aksesuar kimlikleri silinmesin)
    if (!b || !same(d.accessories, b.accessories)) for (const a of had) if (!want.includes(a)) sql.prepare('DELETE FROM cihaz_aksesuar WHERE cihaz_id=? AND aksesuar_id=?').run(+id, a);
    if (!b || !same(d.accessories, b.accessories)) for (const a of want) if (!had.includes(a)) sql.prepare('INSERT OR IGNORE INTO cihaz_aksesuar (cihaz_id, aksesuar_id) VALUES (?, ?)').run(+id, a);
    // İşlem geçmişi (teknisyen_id NOT NULL: ad eşleşmezse kaydı açan teknisyen)
    let devTid = tid != null ? tid : (row && row.teslim_alan_id != null ? +row.teslim_alan_id : null);
    if (devTid == null) devTid = techIdByName(user && user.name);
    const hs = DB.history.filter(h => +h.device_id === +id), keep = new Set(hs.map(h => +h.id));
    for (const [hid, h] of base.hist) if (+h.device_id === +id && !keep.has(hid)) sql.prepare('DELETE FROM islem_gecmisi WHERE id=? AND cihaz_id=?').run(hid, +id);
    for (const h of hs) {
      const bh = base.hist.get(+h.id);
      if (!bh) {
        let t = techIdByName(h.tech); if (t == null) t = devTid != null ? devTid : fallbackTech();
        const utc = localToUtc(h.date);
        if (!utc || nowish(utc)) // yeni işlemde tarih sütunu boş bırakılır (DEFAULT CURRENT_TIMESTAMP)
          sql.prepare('INSERT INTO islem_gecmisi (id, cihaz_id, teknisyen_id, yapilan_islem, durum_id) VALUES (?, ?, ?, ?, ?)').run(+h.id, +id, t, h.text || '', h.status_id || null);
        else
          sql.prepare('INSERT INTO islem_gecmisi (id, cihaz_id, teknisyen_id, islem_tarihi, yapilan_islem, durum_id) VALUES (?, ?, ?, ?, ?, ?)').run(+h.id, +id, t, utc, h.text || '', h.status_id || null);
      } else {
        const up = {};
        if (!same(h.tech, bh.tech)) { const t = techIdByName(h.tech); if (t != null) up.teknisyen_id = t; }
        if (!same(h.text, bh.text)) up.yapilan_islem = h.text || '';
        if (+h.status_id !== +bh.status_id) up.durum_id = h.status_id || null;
        if (!same(h.date, bh.date)) { const u = localToUtc(h.date); if (u) up.islem_tarihi = u; }
        const k = Object.keys(up);
        if (k.length) sql.prepare(`UPDATE islem_gecmisi SET ${k.map(x => x + '=?').join(', ')} WHERE id=?`).run(...k.map(x => up[x]), +h.id);
      }
    }
    // Kullanılan parçalar (silme = cikarildi_mi=1)
    const ps = DB.parts.filter(p => +p.device_id === +id), keepP = new Set(ps.map(p => +p.id));
    for (const [pid, p] of base.part) if (+p.device_id === +id && !keepP.has(pid)) sql.prepare('UPDATE kullanilan_parcalar SET cikarildi_mi=1 WHERE id=? AND cihaz_id=?').run(pid, +id);
    for (const p of ps) {
      const bp = base.part.get(+p.id);
      const vals = [p.type || '', nullIfEmpty(p.brand), nullIfEmpty(p.model), nullIfEmpty(p.sn), nullIfEmpty(p.note)];
      if (!bp) {
        const utc = localToUtc(p.date);
        if (!utc || nowish(utc)) sql.prepare('INSERT INTO kullanilan_parcalar (id, cihaz_id, urun_tipi, marka, model, seri_no, notlar) VALUES (?, ?, ?, ?, ?, ?, ?)').run(+p.id, +id, ...vals);
        else sql.prepare('INSERT INTO kullanilan_parcalar (id, cihaz_id, urun_tipi, marka, model, seri_no, notlar, eklenme_tarihi) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(+p.id, +id, ...vals, utc);
      } else if (['type', 'brand', 'model', 'sn', 'note'].some(k => !same(p[k], bp[k])))
        sql.prepare('UPDATE kullanilan_parcalar SET urun_tipi=?, marka=?, model=?, seri_no=?, notlar=? WHERE id=?').run(...vals, +p.id);
    }
  }
  function writeSettings() {
    const cur = JSON.stringify(DB.settings);
    if (cur === base.settings) return;
    const old = JSON.parse(base.settings || '{}');
    const st = S.sql.prepare('INSERT INTO piri_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    for (const k of Object.keys(DB.settings)) if (JSON.stringify(DB.settings[k]) !== JSON.stringify(old[k])) st.run(k, JSON.stringify(DB.settings[k]));
    base.settings = cur;
  }

  /** Bellek kopyasını diskten tamamen yeniler (hata sonrası) */
  function hardReload() {
    if (!S.ok || !S.sql) return;
    try { const old = snapshotKeys(); readTx(() => { loadAll(); S.lastDV = dv(); }); emitDiff(old); }
    catch (x) { if (isIo(x)) setDown(x); }
  }

  /**
   * Bir core işlemini veritabanına yazarak çalıştırır.
   * @returns {Promise<{result, ctx}>}
   */
  async function mutate(action, data, user) {
    const delays = [200, 500, 1000];
    for (let attempt = 0; ; attempt++) {
      if (!S.ok) throw userErr('Veritabanına ulaşılamıyor: ' + S.error);
      const sql = S.sql;
      let began = false;
      try {
        sql.exec('BEGIN IMMEDIATE'); began = true;
        refreshIfChanged(true);
        const out = core.run(action, data, user);
        for (const id of out.ctx.changed) if (!out.ctx.deleted.has(id)) writeDevice(id, user);
        writeSettings();
        loadDevices([...out.ctx.changed]); // diskteki son hali belleğe al (tarih varsayılanları vb.)
        S.lastDV = dv();
        sql.exec('COMMIT'); began = false;
        return out;
      } catch (e) {
        if (began) { try { sql.exec('ROLLBACK'); } catch (x) {} if (S.sql === sql) hardReload(); }
        if (e.userError) throw e;
        if (isBusy(e)) {
          if (attempt < delays.length) { await sleep(delays[attempt]); continue; }
          throw userErr(BUSY_MSG);
        }
        if (isIo(e)) { setDown(e); throw userErr('Veritabanına ulaşılamıyor: ' + e.message); }
        throw e;
      }
    }
  }

  /** Basit (tek ifadelik) okuma/yazma; meşgulse tekrar dener */
  function q(fn) {
    if (!S.ok || !S.sql) throw userErr('Veritabanına ulaşılamıyor: ' + S.error);
    for (let i = 0; ; i++) {
      try { return fn(S.sql); } catch (e) {
        if (isBusy(e) && i < 1) continue; // busy_timeout zaten 8 sn bekler
        if (isBusy(e)) throw userErr(BUSY_MSG);
        if (isIo(e)) { setDown(e); throw userErr('Veritabanına ulaşılamıyor: ' + e.message); }
        throw e;
      }
    }
  }

  /* ---------- Dış değişiklik izleyici ---------- */
  let ticking = false;
  async function tick() {
    if (ticking || S.opening) return;
    ticking = true;
    try {
      if (!S.ok) return;
      let st;
      try { st = await statQuick(S.path); } catch (e) { setDown(e.code === 'ENOENT' ? 'Veritabanı dosyası bulunamadı: ' + S.path : e); return; }
      if (!S.ok) return;
      if (S.ino && st.ino && st.ino !== S.ino) { log('Veritabanı dosyası değişti, yeniden açılıyor'); await open(S.path); return; }
      try { refreshIfChanged(false); } catch (e) {
        if (isBusy(e)) return; // yazan biri var, sonraki turda bakılır
        if (isIo(e)) setDown(e); else log('İzleme hatası:', e.message);
      }
    } finally { ticking = false; }
  }
  let watchT = null;
  function startWatch() { if (!watchT) watchT = setInterval(tick, 2000); }

  /* ---------- Yedek ---------- */
  function vacuumInto(file) { return q(sql => { sql.exec(`VACUUM INTO '${String(file).replace(/'/g, "''")}'`); return file; }); }
  function dailyBackup(dir) {
    if (!S.ok) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `veritabani-${localTs(new Date()).slice(0, 10)}.db`);
      if (!fs.existsSync(f)) { vacuumInto(f); log('Yedek alındı:', f); }
      fs.readdirSync(dir).filter(x => /^veritabani-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort().slice(0, -14).forEach(x => fs.unlinkSync(path.join(dir, x)));
      return true;
    } catch (e) { log('Yedek hatası:', e.message); return false; }
  }

  function getDevice(id) {
    try { return core.A.device({ id }).device; } catch (e) { return null; }
  }

  return {
    DB, core, state, open, mutate, q, refreshIfChanged, startWatch, tick, vacuumInto, dailyBackup, bundle, getDevice,
    get sql() { return S.sql; }, get cols() { return { fatura: S.fcol, fatura_tarihi: S.fdcol, ozel: S.ocol }; },
  };
}

module.exports = { createStore, utcToLocal, localToUtc, EXTERNAL_BY, BUSY_MSG };
