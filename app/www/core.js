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
  /* Eski panelle aynı listeler (veritabani.db). Kimlikler eski sistemle aynıdır. */
  const BS = { primary: '#0d6efd', secondary: '#6c757d', success: '#198754', danger: '#dc3545', warning: '#ffc107', info: '#0dcaf0', dark: '#212529', light: '#f8f9fa' };
  /* [kimlik, ad, Bootstrap rengi] */
  const STATUS_SEED = [
    [1, 'Servise Giriş Yaptı', 'secondary'], [9, 'Onarım Tamamlandı', 'success'], [10, 'Teslim edildi', 'success'],
    [11, 'Parça Bekliyor', 'warning'], [12, 'İade Edildi', 'danger'], [13, 'Garantiye Verildi', 'info'],
    [14, 'Uzmana Sevk Edildi', 'warning'], [16, 'Onay Bekliyor', 'primary'], [17, 'Elektronikçiye Verildi', 'warning'],
  ];
  const TECH_SEED = [[2, 'Muhammed Demir'], [3, 'Yunus AYDIN'], [4, 'İsmail AVCI'], [5, 'Yasir ÇAKICI'], [6, 'A. Hakan ÇAKICI'], [7, 'Emin TAN'], [12, 'M. Zahid ÇAKICI']];
  const ACC_SEED = [
    [3, 'Kablosuz Klavye'], [4, 'Kablolu Klavye'], [5, 'Notebook Çantası'], [6, 'Notebook Adaptörü'], [7, 'Notebook Bataryası'], [8, 'Power Kablo'],
    [9, 'Usb Kablo'], [10, 'HDMI Kablo'], [11, 'Vga Kablo'], [12, 'Saklama Poşeti'], [13, 'Adaptör'], [15, 'Kulaklık'], [16, 'Hoparlör'],
    [17, 'USB Wifi Alıcı'], [19, 'USB bluetooth Alıcı'], [21, 'Kablosuz Mouse'], [22, 'Kablolu Mouse'], [23, 'USB Mouse Alıcı'],
  ];
  /** Karşılaştırma için ad sadeleştirme: büyük/küçük harf ve Türkçe karakter farkı yok sayılır */
  function norm(v) {
    return String(v == null ? '' : v).toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  /* Durum adı -> grup. Ad tutmazsa kimlik yedek olarak kullanılır. */
  const KIND_BY_NAME = { 'servise giris yapti': 'active', 'onay bekliyor': 'active', 'elektronikciye verildi': 'active', 'parca bekliyor': 'waiting', 'onarim tamamlandi': 'done',
    'teslim edildi': 'delivered', 'iade edildi': 'returned', 'garantiye verildi': 'warranty', 'uzmana sevk edildi': 'expert' };
  const KIND_BY_ID = { 1: 'active', 9: 'done', 10: 'delivered', 11: 'waiting', 12: 'returned', 13: 'warranty', 14: 'expert', 16: 'active', 17: 'active' };
  const KINDS = ['active', 'waiting', 'done', 'delivered', 'returned', 'warranty', 'expert'];
  function kindOf(name, id) { return KIND_BY_NAME[norm(name)] || KIND_BY_ID[+id] || 'active'; }
  function bsColor(c) { c = String(c == null ? '' : c).trim(); if (/^#[0-9a-f]{3,8}$/i.test(c)) return c; return BS[c.toLowerCase()] || BS.secondary; }
  function mkStatus(id, name, renk, sort) { return { id, name, color: bsColor(renk), bs: BS[String(renk || '').toLowerCase()] ? String(renk).toLowerCase() : 'secondary', kind: kindOf(name, id), sort }; }
  const PRINTER_DEF = {
    a4: { ip: '', port: 9100, top: 10, right: 10, bottom: 10, left: 10, scale: 100 },
    receipt: { ip: '', port: 9100, top: 0, right: 0, bottom: 0, left: 0, scale: 100, width_mm: 55 }
  };
  function defaultSettings() {
    return {
      shop_name: 'Piri Bilgisayar', shop_sub: 'Bilgisayar ve Güvenlik Sistemleri', shop_phone: '', shop_address: '',
      receipt_note: 'Teslim tarihinden itibaren 30 gün içinde alınmayan cihazlardan firmamız sorumlu değildir.',
      wa_template: 'Sayın {musteri}, {cihaz} cihazınızın durumu: {durum}. Ücret: {ucret}. {firma}',
      printers: JSON.parse(JSON.stringify(PRINTER_DEF))
    };
  }
  function freshDB() {
    return {
      seq: {}, devices: [], history: [], parts: [],
      technicians: TECH_SEED.map(x => ({ id: x[0], name: x[1], active: 1 })),
      accessories: ACC_SEED.map(x => ({ id: x[0], name: x[1] })),
      statuses: STATUS_SEED.map((x, i) => mkStatus(x[0], x[1], x[2], i + 1)),
      settings: defaultSettings()
    };
  }
  /** 2.4'ten itibaren durum ve aksesuar listeleri eski veritabanından gelir; eski ad dönüştürmesi yapılmaz. */
  function migrate() { return false; }
  /** Ödeme alanlarını eski sistemin okuma kuralıyla tutarlı hale getirir */
  function normPay(d) {
    const t = str(d.payment_type), n = norm(t);
    if (d.payment === 'agreed' || n === 'anlasmali') { d.payment = 'agreed'; d.payment_type = 'Anlaşmalı'; }
    else if (d.payment === 'free' || n === 'ucretsiz') { d.payment = 'free'; d.payment_type = 'Ücretsiz'; }
    else if (!['paid', 'unpaid'].includes(d.payment)) d.payment = 'unpaid';
    return d;
  }
  const clampN = (v, lo, hi, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 10) / 10)) : def; };
  function cleanPrinter(x, def) {
    x = x && typeof x === 'object' ? x : {};
    const o = { ip: str(x.ip !== undefined ? x.ip : def.ip).slice(0, 100), port: Math.round(clampN(x.port !== undefined ? x.port : def.port, 1, 65535, def.port)) };
    ['top', 'right', 'bottom', 'left'].forEach(k => { o[k] = clampN(x[k] !== undefined ? x[k] : def[k], 0, 50, def[k]); });
    o.scale = clampN(x.scale !== undefined ? x.scale : def.scale, 50, 200, def.scale);
    if ('width_mm' in def) o.width_mm = clampN(x.width_mm !== undefined ? x.width_mm : def.width_mm, 40, 120, def.width_mm);
    return o;
  }
  const PAY_METHODS = ['Kredi Kartı', 'Havale', 'Nakit', 'Mail Order'];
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
    const stByName = n => DB.statuses.find(s => norm(s.name) === n);
    /* Anasayfa kutuları için ada göre filtreler (hepsinin grubu 'active') */
    const NAMED = { entry: 'servise giris yapti', approval: 'onay bekliyor', electronics: 'elektronikciye verildi' };
    function matchF(d, f) {
      const s = stOf(d.status_id), k = s.kind;
      switch (f) {
        case 'active': return k === 'active' || k === 'waiting' || k === 'done';
        case 'waiting': case 'done': case 'delivered': case 'returned': case 'warranty': case 'expert': return k === f;
        case 'entry': case 'approval': case 'electronics': return norm(s.name) === NAMED[f];
        case 'unpaid': case 'paid': case 'agreed': case 'free': return d.payment === f;
        case 'invoice': return !!+d.invoice;
        default:
          if (/^st:\d+$/.test(String(f))) return +d.status_id === +String(f).slice(3);
          return true;
      }
    }
    const ARCHIVES = ['delivered', 'warranty', 'returned', 'expert'];
    const withSt = d => { const s = stOf(d.status_id); return Object.assign({}, d, { status_name: s.name, status_color: s.color, status_kind: s.kind }); };
    function getDev(id) { const d = DB.devices.find(x => +x.id === +id); if (!d) err('Kayıt bulunamadı (silinmiş olabilir).'); return d; }
    const sortH = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
    function syncStatus(devId) {
      const h = DB.history.filter(x => +x.device_id === +devId && x.status_id).sort(sortH).pop();
      if (h) { const d = getDev(devId); d.status_id = +h.status_id; }
    }
    const sortedStatuses = () => DB.statuses.slice().sort((a, b) => (+a.sort) - (+b.sort) || a.id - b.id);
    const firstStatus = () => (stByName('servise giris yapti') || DB.statuses.find(s => +s.id === 1) || sortedStatuses()[0]).id;
    const isDone = sid => { const s = stOf(sid); return s.kind === 'done' || norm(s.name) === 'onarim tamamlandi'; };
    const entryText = (c, f) => 'Cihaz servise giriş yaptı. Müşteri Şikayeti: ' + c + '. İlk Görüş: ' + f; // eski panelle aynı metin
    const setInvoice = (d, v) => { d.invoice = +v ? 1 : 0; d.invoice_date = d.invoice ? (d.invoice_date || ts()) : ''; };
    const stamp = (d, u) => { d.updated = ts(); d.updated_by = u ? u.name : ''; touch(d.id); };

    const A = {
      /* ---------- Okuma ---------- */
      meta() { return { settings: DB.settings, technicians: DB.technicians.slice().sort((a, b) => a.name.localeCompare(b.name, 'tr')), accessories: DB.accessories, statuses: sortedStatuses() }; },
      stats() {
        const r = {};
        ['active', 'waiting', 'done', 'delivered', 'returned', 'warranty', 'expert', 'entry', 'approval', 'electronics', 'unpaid', 'paid', 'agreed', 'free', 'invoice', 'all']
          .forEach(f => r[f] = DB.devices.filter(d => matchF(d, f)).length);
        return { stats: r };
      },
      /* q verilince: f bir arşivse (delivered/warranty/returned/expert) ya da within=true ise yalnız o filtrede, değilse tüm kayıtlarda aranır */
      devices({ f = 'active', q = '', offset = 0, limit = 30, within = false }) {
        let list;
        q = str(q);
        if (q) {
          const ql = q.toLocaleLowerCase('tr');
          const scope = (within || ARCHIVES.includes(f)) ? DB.devices.filter(d => matchF(d, f)) : DB.devices;
          list = scope.filter(d => String(d.id) === q || ['customer', 'phone', 'model', 'sn'].some(k => String(d[k] || '').toLocaleLowerCase('tr').includes(ql)));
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
        const d = Object.assign({ id: nextId('devices'), created: ts(), created_by: u ? u.name : '', status_id: sid, payment: 'unpaid', payment_type: '', payment_note: '', payment_date: '', invoice: 0, invoice_date: '', private_note: '' }, f);
        DB.devices.push(d);
        DB.history.push({ id: nextId('history'), device_id: d.id, date: ts(), tech: f.technician || (u ? u.name : ''), status_id: sid, text: entryText(f.complaint, f.first_look), by: u ? u.name : '' });
        stamp(d, u);
        notify({ kind: 'new', id: d.id, title: 'Yeni kayıt #' + d.id, body: [d.customer, d.model].filter(Boolean).join(', ') });
        return { id: d.id };
      },
      device_patch(x, u) {
        const d = getDev(x.id);
        if ('private_note' in x) d.private_note = str(x.private_note);
        if ('payment_type' in x) d.payment_type = str(x.payment_type);
        if ('payment' in x) {
          const was = d.payment;
          d.payment = ['paid', 'unpaid', 'free', 'agreed'].includes(x.payment) ? x.payment : 'unpaid';
          if (d.payment === 'unpaid' && (was === 'free' || was === 'agreed') && !('payment_type' in x)) d.payment_type = '';
          if (d.payment === 'paid' && (was === 'free' || was === 'agreed') && !('payment_type' in x)) d.payment_type = '';
        }
        normPay(d);
        if (d.payment === 'unpaid') d.payment_date = '';
        else if (!d.payment_date) d.payment_date = ts();
        if ('payment_note' in x) d.payment_note = str(x.payment_note);
        if ('invoice' in x) setInvoice(d, x.invoice);
        if ('price' in x) d.price = num(x.price);
        if (d.payment === 'free') d.price = 0;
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
        const d = Object.assign({}, s, { id: nextId('devices'), created: ts(), created_by: u ? u.name : '', status_id: sid, price: 0, payment: 'unpaid', payment_type: '', payment_note: '', payment_date: '', invoice: 0, invoice_date: '', private_note: '', accessories: (s.accessories || []).slice() });
        DB.devices.push(d);
        DB.history.push({ id: nextId('history'), device_id: d.id, date: ts(), tech: d.technician || (u ? u.name : ''), status_id: sid, text: entryText(str(d.complaint), str(d.first_look)), by: u ? u.name : '' });
        stamp(d, u);
        notify({ kind: 'new', id: d.id, title: 'Yeni kayıt #' + d.id, body: [d.customer, d.model].filter(Boolean).join(', ') });
        return { id: d.id };
      },
      history_save(x, u) {
        let date = str(x.date).replace('T', ' ');
        if (!date) date = ts(); else if (date.length === 16) date += ':00';
        const sid = x.status_id ? +x.status_id : null;
        let dev = +x.device_id;
        const cur = +x.id ? DB.history.find(h => +h.id === +x.id) : null;
        if (+x.id && !cur) err('İşlem bulunamadı.');
        if (cur) dev = +cur.device_id; else getDev(dev);
        // Aynı cihazda aynı durum bir kez kullanılabilir (düzenlenen işlem hariç)
        if (sid && !(cur && +cur.status_id === sid) && DB.history.some(h => +h.device_id === dev && +h.status_id === sid && h !== cur)) err('Bu durum bu cihaz için daha önce eklenmiş.');
        if (cur) Object.assign(cur, { date, tech: str(x.tech), status_id: sid, text: str(x.text) });
        else DB.history.push({ id: nextId('history'), device_id: dev, date, tech: str(x.tech), status_id: sid, text: str(x.text), by: u ? u.name : '' });
        const d = getDev(dev), before = d.status_id;
        // Ücret yalnız "Onarım Tamamlandı" durumunda cihaza yazılır
        if ('price' in x && sid && isDone(sid) && str(x.price) !== '') d.price = num(x.price);
        syncStatus(dev); stamp(d, u);
        if (+before !== +d.status_id) notify({ kind: 'status', id: d.id, title: '#' + d.id + ' ' + d.customer, body: stOf(d.status_id).name });
        return {};
      },
      /* Hızlı kapatma: fatura, ödeme ve teslim eden; "Teslim edildi" işlemi eklenir */
      service_close(x, u) {
        const d = getDev(x.id);
        const tech = str(x.tech); if (!tech) err('Ürünü teslim eden teknisyeni seçin.');
        const paid = +x.paid ? 1 : 0, note = str(x.note);
        let sum;
        if (paid) {
          const m = PAY_METHODS.find(k => norm(k) === norm(x.method)); if (!m) err('Ödeme yöntemini seçin: ' + PAY_METHODS.join(', ') + '.');
          Object.assign(d, { payment: 'paid', payment_type: m, payment_date: ts() }); sum = 'Ödeme alındı: ' + m + '.';
        } else {
          const k = str(x.unpaid_kind);
          if (k === 'agreed') { Object.assign(d, { payment: 'agreed', payment_type: 'Anlaşmalı', payment_date: ts() }); sum = 'Ödeme: Anlaşmalı.'; }
          else if (k === 'free') { Object.assign(d, { payment: 'free', payment_type: 'Ücretsiz', payment_date: ts(), price: 0 }); sum = 'Ücretsiz.'; }
          else if (k === 'later') { Object.assign(d, { payment: 'unpaid', payment_type: '', payment_date: '', payment_note: note }); sum = 'Ödeme alınmadı, sonra ödeyecek.'; }
          else err('Ödeme alınmadıysa Anlaşmalı, Ücretsiz veya Sonra ödeyecek seçin.');
        }
        setInvoice(d, x.invoice);
        const del = DB.statuses.find(s => s.kind === 'delivered') || stByName('teslim edildi'); if (!del) err('"Teslim edildi" durumu bulunamadı.');
        const before = d.status_id;
        if (!DB.history.some(h => +h.device_id === +d.id && +h.status_id === +del.id)) {
          DB.history.push({ id: nextId('history'), device_id: +d.id, date: ts(), tech, status_id: +del.id, text: 'Teslim edildi. ' + sum + (note ? ' Not: ' + note : ''), by: u ? u.name : '' });
          syncStatus(d.id);
        }
        stamp(d, u);
        notify({ kind: 'status', id: d.id, title: '#' + d.id + ' ' + d.customer, body: stOf(d.status_id).name + (+before === +d.status_id ? ' (ödeme güncellendi)' : '') });
        return { id: +d.id };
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
        const kinds = KINDS;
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
        if (x.printers && typeof x.printers === 'object') {
          const cur = DB.settings.printers || {};
          DB.settings.printers = {
            a4: cleanPrinter(Object.assign({}, cur.a4, x.printers.a4), PRINTER_DEF.a4),
            receipt: cleanPrinter(Object.assign({}, cur.receipt, x.printers.receipt), PRINTER_DEF.receipt)
          };
        }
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
    return { A, run, READS, stOf, getDev, sortedStatuses, matchF };
  }

  const api = { ts, freshDB, create, num, migrate, norm, kindOf, bsColor, mkStatus, normPay, cleanPrinter, defaultSettings, PRINTER_DEF, PAY_METHODS, KINDS, BS, STATUS_SEED, TECH_SEED, ACC_SEED };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PiriCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
