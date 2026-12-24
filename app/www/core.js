/* Piri Servis - ortak iş kuralları
 * Hem sunucu (Node) hem uygulama (tarayıcı) bu dosyayı kullanır.
 * Sunucu: tüm değişiklikleri yapar ve kaydeder.
 * Uygulama: elindeki anlık kopyadan okur (liste, arama, rapor) — bu yüzden ekranlar donmaz.
 */
(function (root) {
  'use strict';

  function ts(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function freshDB() {
    const st = STATUS_SEED.map(x => [x[1], x[2], x[3]]);
    const acc = ACC_SEED.map(x => x[1]);
    return {
      seq: {}, devices: [], history: [], parts: [], technicians: [],
      accessories: acc.map((n, i) => ({ id: i + 1, name: n })),
      statuses: st.map((s, i) => ({ id: i + 1, name: s[0], color: s[1], kind: s[2], sort: i + 1 })),
      settings: {
        shop_name: 'Piri Bilgisayar', shop_sub: 'Bilgisayar ve Güvenlik Sistemleri', shop_phone: '', shop_address: '',
        receipt_note: 'Teslim tarihinden itibaren 30 gün içinde alınmayan cihazlardan firmamız sorumlu değildir.',
        wa_template: 'Sayın {musteri}, {cihaz} cihazınızın durumu: {durum}. Ücret: {ucret}. {firma}'
      }
    };
  }
  /* Varsayılan durumlar: [eski ad, yeni ad, renk, grup, eski renk] */
  const STATUS_SEED = [
    ['Servise Giriş Yaptı', 'Servise giriş yaptı', '#6b7380', 'active', '#6c757d'],
    ['İnceleniyor', 'İnceleniyor', '#40618f', 'active', '#0d6efd'],
    ['Parça Bekleniyor', 'Parça bekleniyor', '#c76a12', 'waiting', '#fd7e14'],
    ['Müşteri Onayı Bekleniyor', 'Müşteri onayı bekleniyor', '#8a6d1d', 'active', '#ffc107'],
    ['Garantiye Gönderildi', 'Garantiye gönderildi', '#6a4bc4', 'warranty', '#6f42c1'],
    ['Onarım Tamamlandı', 'Onarım tamamlandı', '#1e7f4f', 'done', '#198754'],
    ['Teslim Edildi', 'Teslim edildi', '#0e6f7c', 'delivered', '#0dcaf0'],
    ['İade Edildi', 'İade edildi', '#8a5a44', 'returned', '#dc3545'],
  ];
  /* Varsayılan aksesuarlar: [eski ad, yeni ad] */
  const ACC_SEED = [
    ['Kablosuz Klavye', 'Kablosuz klavye'], ['Kablolu Klavye', 'Kablolu klavye'], ['Notebook Çantası', 'Notebook çantası'], ['Notebook Adaptörü', 'Notebook adaptörü'],
    ['Notebook Bataryası', 'Notebook bataryası'], ['Power Kablo', 'Güç kablosu'], ['Usb Kablo', 'USB kablo'], ['HDMI Kablo', 'HDMI kablo'], ['Vga Kablo', 'VGA kablo'],
    ['Saklama Poşeti', 'Saklama poşeti'], ['Adaptör', 'Adaptör'], ['Kulaklık', 'Kulaklık'], ['Hoparlör', 'Hoparlör'], ['USB Wifi Alıcı', 'USB Wi-Fi alıcı'],
    ['USB bluetooth Alıcı', 'USB Bluetooth alıcı'], ['Kablosuz Mouse', 'Kablosuz mouse'], ['Kablolu Mouse', 'Kablolu mouse'], ['USB Mouse Alıcı', 'USB mouse alıcı'],
  ];
  /** Eski varsayılan adları/renkleri yenilerine çevirir. Kullanıcının değiştirdiklerine dokunmaz. */
  function migrate(DB) {
    let changed = false;
    (DB.statuses || []).forEach(s => {
      const m = STATUS_SEED.find(x => x[0] === s.name);
      if (m) { s.name = m[1]; if (String(s.color).toLowerCase() === m[4]) s.color = m[2]; changed = true; }
    });
    // 2.1'deki "İnceleniyor" mavisi logodaki maviyle karışıyordu
    (DB.statuses || []).forEach(s => { if (s.name === 'İnceleniyor' && String(s.color).toLowerCase() === '#2b6cb0') { s.color = '#40618f'; changed = true; } if (s.name === 'İade edildi' && String(s.color).toLowerCase() === '#b3261e') { s.color = '#8a5a44'; changed = true; } });
    const accMap = {}; ACC_SEED.forEach(x => { if (x[0] !== x[1]) accMap[x[0]] = x[1]; });
    (DB.accessories || []).forEach(a => { if (accMap[a.name]) { a.name = accMap[a.name]; changed = true; } });
    (DB.devices || []).forEach(d => { if (Array.isArray(d.accessories) && d.accessories.some(x => accMap[x])) { d.accessories = d.accessories.map(x => accMap[x] || x); d._mig = 1; changed = true; } });
    return changed;
  }
  const num = v => { let t = String(v == null ? '' : v).trim().replace(/[^\d.,-]/g, ''); if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); return parseFloat(t) || 0; };
  const str = v => (v == null ? '' : String(v)).trim();
  function err(m) { const e = new Error(m); e.userError = true; throw e; }

  /** DB nesnesi üzerinde çalışan işlemler */
  function create(DB) {
    let ctx = null; // değişiklik kaydı (sunucu kaydetmek ve yaymak için kullanır)
    const touch = id => ctx && ctx.changed.add(+id);
    const metaChanged = () => { if (ctx) ctx.meta = true; };
    const notify = n => ctx && ctx.notify.push(n);

    function nextId(t) {
      const cur = DB.seq[t] || (DB[t] || []).reduce((m, x) => Math.max(m, +x.id), 0);
      DB.seq[t] = cur + 1;
      metaChanged();
      return DB.seq[t];
    }
    const stOf = id => DB.statuses.find(s => +s.id === +id) || { name: '', color: '#6c757d', kind: 'active' };
    function matchF(d, f) {
      const k = stOf(d.status_id).kind;
      switch (f) {
        case 'active': return k !== 'delivered' && k !== 'returned';
        case 'waiting': case 'done': case 'delivered': case 'returned': case 'warranty': return k === f;
        case 'unpaid': return d.payment === 'unpaid';
        case 'paid': return d.payment === 'paid';
        case 'invoice': return !!+d.invoice;
        default: return true;
      }
    }
    const withSt = d => { const s = stOf(d.status_id); return Object.assign({}, d, { status_name: s.name, status_color: s.color, status_kind: s.kind }); };
    function getDev(id) { const d = DB.devices.find(x => +x.id === +id); if (!d) err('Kayıt bulunamadı (silinmiş olabilir).'); return d; }
    const sortH = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
    function syncStatus(devId) {
      const h = DB.history.filter(x => +x.device_id === +devId && x.status_id).sort(sortH).pop();
      if (h) { const d = getDev(devId); d.status_id = +h.status_id; }
    }
    const sortedStatuses = () => DB.statuses.slice().sort((a, b) => (+a.sort) - (+b.sort) || a.id - b.id);
    const firstStatus = () => sortedStatuses()[0].id;
    const stamp = (d, u) => { d.updated = ts(); d.updated_by = u ? u.name : ''; touch(d.id); };

    const A = {
      /* ---------- Okuma ---------- */
      meta() { return { settings: DB.settings, technicians: DB.technicians.slice().sort((a, b) => a.name.localeCompare(b.name, 'tr')), accessories: DB.accessories, statuses: sortedStatuses() }; },
      stats() {
        const r = {};
        ['active', 'waiting', 'done', 'delivered', 'returned', 'unpaid', 'paid', 'invoice', 'warranty', 'all'].forEach(f => r[f] = DB.devices.filter(d => matchF(d, f)).length);
        return { stats: r };
      },
      devices({ f = 'active', q = '', offset = 0, limit = 30 }) {
        let list;
        q = str(q);
        if (q) {
          const ql = q.toLocaleLowerCase('tr');
          list = DB.devices.filter(d => String(d.id) === q || ['customer', 'phone', 'model', 'sn'].some(k => String(d[k] || '').toLocaleLowerCase('tr').includes(ql)));
        } else list = DB.devices.filter(d => matchF(d, f));
        list = list.slice().sort((a, b) => b.id - a.id);
        return { total: list.length, items: list.slice(offset, offset + limit).map(withSt) };
      },
      device({ id }) {
        const d = withSt(getDev(id));
        d.history = DB.history.filter(h => +h.device_id === +id).sort(sortH)
          .map(h => { const s = h.status_id ? stOf(h.status_id) : null; return Object.assign({}, h, { status_name: s ? s.name : '', status_color: s ? s.color : '' }); });
        d.parts = DB.parts.filter(p => +p.device_id === +id).sort((a, b) => a.id - b.id);
        return { device: d };
      },
      parts_search({ q }) {
        const ql = str(q).toLocaleLowerCase('tr');
        const items = DB.parts.filter(p => ['sn', 'brand', 'model', 'type', 'note'].some(k => String(p[k] || '').toLocaleLowerCase('tr').includes(ql)))
          .sort((a, b) => b.id - a.id).slice(0, 100)
          .map(p => { const d = DB.devices.find(d => +d.id === +p.device_id) || {}; return Object.assign({}, p, { customer: d.customer || '?', device_model: d.model || '' }); });
        return { items };
      },
      report({ month }) {
        const m = month || ts().slice(0, 7);
        const inM = d => (d.created || '').startsWith(m);
        const kindHist = k => new Set(DB.history.filter(h => (h.date || '').startsWith(m) && h.status_id && stOf(h.status_id).kind === k).map(h => h.device_id)).size;
        const sum = arr => arr.reduce((t, d) => t + (+d.price || 0), 0);
        const mDev = DB.devices.filter(inM);
        const byTech = {};
        mDev.forEach(d => { const n = d.technician || 'Belirtilmemiş'; byTech[n] = byTech[n] || { name: n, c: 0, total: 0 }; byTech[n].c++; if (d.payment === 'paid') byTech[n].total += +d.price || 0; });
        const months = {};
        const start = new Date(); start.setDate(1); start.setMonth(start.getMonth() - 11);
        const startS = ts(start).slice(0, 7);
        DB.devices.forEach(d => { const k = (d.created || '').slice(0, 7); if (k >= startS) { months[k] = months[k] || { m: k, c: 0, total: 0 }; months[k].c++; if (d.payment === 'paid') months[k].total += +d.price || 0; } });
        return { report: {
          month: m, new: mDev.length, delivered: kindHist('delivered'), done: kindHist('done'),
          paid_sum: sum(mDev.filter(d => d.payment === 'paid')), unpaid_sum: sum(mDev.filter(d => d.payment === 'unpaid')),
          unpaid_all: sum(DB.devices.filter(d => d.payment === 'unpaid' && stOf(d.status_id).kind !== 'returned')),
          by_tech: Object.values(byTech).sort((a, b) => b.c - a.c),
          by_status: sortedStatuses().map(s => ({ name: s.name, color: s.color, c: DB.devices.filter(d => +d.status_id === +s.id).length })),
          months: Object.values(months).sort((a, b) => a.m < b.m ? -1 : 1)
        } };
      },

      /* ---------- Değişiklik (sadece sunucuda çalışır) ---------- */
      device_save(x, u) {
        const f = { customer: str(x.customer), phone: str(x.phone), model: str(x.model), sn: str(x.sn), complaint: str(x.complaint),
          first_look: str(x.first_look), technician: str(x.technician), accessories: Array.isArray(x.accessories) ? x.accessories.map(String) : [], price: num(x.price) };
        if (!f.customer) err('Müşteri adı zorunlu.');
        if (+x.id) { const d = getDev(x.id); Object.assign(d, f); stamp(d, u); return { id: +x.id }; }
        const sid = firstStatus();
        const d = Object.assign({ id: nextId('devices'), created: ts(), created_by: u ? u.name : '', status_id: sid, payment: 'unpaid', payment_note: '', invoice: 0, private_note: '' }, f);
        DB.devices.push(d);
        let t = 'Cihaz servise giriş yaptı.';
        if (f.complaint) t += ' Müşteri şikayeti: ' + f.complaint + '.';
        if (f.first_look) t += ' İlk görüş: ' + f.first_look;
        DB.history.push({ id: nextId('history'), device_id: d.id, date: ts(), tech: f.technician || (u ? u.name : ''), status_id: sid, text: t, by: u ? u.name : '' });
        stamp(d, u);
        notify({ kind: 'new', id: d.id, title: 'Yeni kayıt #' + d.id, body: [d.customer, d.model].filter(Boolean).join(', ') });
        return { id: d.id };
      },
      device_patch(x, u) {
        const d = getDev(x.id);
        if ('private_note' in x) d.private_note = str(x.private_note);
        if ('payment' in x) d.payment = ['paid', 'unpaid', 'free'].includes(x.payment) ? x.payment : 'unpaid';
        if ('payment_note' in x) d.payment_note = str(x.payment_note);
        if ('invoice' in x) d.invoice = x.invoice ? 1 : 0;
        if ('price' in x) d.price = num(x.price);
        stamp(d, u); return {};
      },
      device_delete({ id }) {
        getDev(id);
        DB.devices = DB.devices.filter(d => +d.id !== +id);
        DB.history = DB.history.filter(h => +h.device_id !== +id);
        DB.parts = DB.parts.filter(p => +p.device_id !== +id);
        if (ctx) ctx.deleted.add(+id);
        return {};
      },
      device_copy({ id }, u) {
        const s = getDev(id), sid = firstStatus();
        const d = Object.assign({}, s, { id: nextId('devices'), created: ts(), created_by: u ? u.name : '', status_id: sid, payment: 'unpaid', payment_note: '', invoice: 0, private_note: '', accessories: (s.accessories || []).slice() });
        DB.devices.push(d);
        DB.history.push({ id: nextId('history'), device_id: d.id, date: ts(), tech: u ? u.name : '', status_id: sid, text: 'Cihaz servise giriş yaptı. (#' + s.id + ' kaydından kopyalandı)', by: u ? u.name : '' });
        stamp(d, u);
        notify({ kind: 'new', id: d.id, title: 'Yeni kayıt #' + d.id, body: [d.customer, d.model].filter(Boolean).join(', ') });
        return { id: d.id };
      },
      history_save(x, u) {
        let date = str(x.date).replace('T', ' ');
        if (!date) date = ts(); else if (date.length === 16) date += ':00';
        const sid = x.status_id ? +x.status_id : null;
        let dev = +x.device_id;
        if (+x.id) {
          const h = DB.history.find(h => +h.id === +x.id); if (!h) err('İşlem bulunamadı.');
          Object.assign(h, { date, tech: str(x.tech), status_id: sid, text: str(x.text) }); dev = +h.device_id;
        } else {
          getDev(dev);
          DB.history.push({ id: nextId('history'), device_id: dev, date, tech: str(x.tech), status_id: sid, text: str(x.text), by: u ? u.name : '' });
        }
        const d = getDev(dev), before = d.status_id;
        syncStatus(dev); stamp(d, u);
        if (+before !== +d.status_id) notify({ kind: 'status', id: d.id, title: '#' + d.id + ' ' + d.customer, body: stOf(d.status_id).name });
        return {};
      },
      history_delete({ id }, u) {
        const h = DB.history.find(h => +h.id === +id); if (!h) return {};
        DB.history = DB.history.filter(x => x !== h);
        syncStatus(h.device_id); stamp(getDev(h.device_id), u); return {};
      },
      part_save(x, u) {
        if (!str(x.type)) err('Parça tipi seçin.');
        const d = getDev(x.device_id);
        DB.parts.push({ id: nextId('parts'), device_id: +x.device_id, date: ts(), type: str(x.type), brand: str(x.brand), model: str(x.model), sn: str(x.sn), note: str(x.note), by: u ? u.name : '' });
        stamp(d, u); return {};
      },
      part_delete({ id }, u) {
        const p = DB.parts.find(p => +p.id === +id); if (!p) return {};
        DB.parts = DB.parts.filter(x => x !== p);
        stamp(getDev(p.device_id), u); return {};
      },
      list_save({ table, id, name }) {
        if (!['technicians', 'accessories'].includes(table)) err('Geçersiz liste');
        name = str(name); if (!name) err('Ad boş olamaz.');
        if (+id) { const it = DB[table].find(x => +x.id === +id); if (it) it.name = name; }
        else DB[table].push({ id: nextId(table), name });
        metaChanged(); return {};
      },
      list_delete({ table, id }) {
        if (!['technicians', 'accessories'].includes(table)) err('Geçersiz liste');
        DB[table] = DB[table].filter(x => +x.id !== +id); metaChanged(); return {};
      },
      status_save(x) {
        const kinds = ['active', 'waiting', 'done', 'delivered', 'returned', 'warranty'];
        const v = { name: str(x.name), color: str(x.color) || '#6c757d', kind: kinds.includes(x.kind) ? x.kind : 'active', sort: +x.sort || 0 };
        if (!v.name) err('Durum adı boş olamaz.');
        if (+x.id) { const s = DB.statuses.find(s => +s.id === +x.id); if (!s) err('Durum bulunamadı.'); Object.assign(s, v); }
        else DB.statuses.push(Object.assign({ id: nextId('statuses') }, v));
        metaChanged(); return {};
      },
      status_delete({ id }) {
        const used = new Set(DB.devices.filter(d => +d.status_id === +id).map(d => d.id).concat(DB.history.filter(h => +h.status_id === +id).map(h => h.device_id))).size;
        if (used) err(`Bu durum ${used} cihazda kullanılıyor, silinemez.`);
        if (DB.statuses.length <= 1) err('En az bir durum kalmalı.');
        DB.statuses = DB.statuses.filter(s => +s.id !== +id); metaChanged(); return {};
      },
      settings_save(x) {
        ['shop_name', 'shop_sub', 'shop_phone', 'shop_address', 'receipt_note', 'wa_template'].forEach(k => { if (k in x) DB.settings[k] = str(x[k]); });
        metaChanged(); return {};
      },
    };
    const READS = ['meta', 'stats', 'devices', 'device', 'parts_search', 'report'];

    /** Bir işlemi çalıştırır; sunucu değişen kayıtları ctx'ten öğrenir */
    function run(action, data, user) {
      const fn = A[action];
      if (!fn) err('Bilinmeyen işlem: ' + action);
      ctx = { changed: new Set(), deleted: new Set(), meta: false, notify: [] };
      try {
        const result = fn(data || {}, user) || {};
        return { result, ctx };
      } finally { const c = ctx; ctx = null; void c; }
    }
    return { A, run, READS, stOf, getDev, sortedStatuses };
  }

  const api = { ts, freshDB, create, num, migrate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PiriCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
