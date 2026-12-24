/* Piri Servis - Yazdırma (fiş 55 mm ve A4)
 * Tarayıcıda: window.PiriPrint { receiptHtml, a4Html, print, receiptModel, a4Model, sampleDevice }
 * Sunucuda (server/printer.js): require('.../print.js') aynı veri modelini kullanır (ESC/POS ve PDF için).
 * İçerik kuralları eski panelin yazdir.php ve a4_yazdir.php dosyalarıyla aynıdır.
 */
(function (root) {
  'use strict';

  const SHOP = {
    name: 'Piri Bilgisayar',
    phone: '0(242) 519 36 78',
    fullName: 'Piri Bilgisayar ve Güvenlik Hizmetleri',
    address: 'Kadıpaşa Mah, Sugözü cad Alanay Apt No:80/B',
    email: 'hakancakici@piribilgisayar.com'
  };
  const DEF_PRINTERS = {
    a4: { ip: '', port: 9100, top: 10, right: 10, bottom: 10, left: 10, scale: 100 },
    receipt: { ip: '', port: 9100, top: 0, right: 0, bottom: 0, left: 0, scale: 100, width_mm: 55 }
  };
  // a4_yazdir.php rozet renkleri (Bootstrap adı → PHP'deki renk)
  const BADGE = { primary: '#2980b9', success: '#27ae60', warning: '#e67e22', danger: '#c0392b', info: '#16a085', secondary: '#7f8c8d', dark: '#2c3e50', light: '#7f8c8d' };

  const clamp = (v, lo, hi, d) => { v = Number(v); if (!isFinite(v)) v = d; return Math.min(hi, Math.max(lo, v)); };
  function printerCfg(settings, kind) {
    const src = (settings && settings.printers && settings.printers[kind]) || {};
    const d = DEF_PRINTERS[kind];
    const o = Object.assign({}, d, src);
    ['top', 'right', 'bottom', 'left'].forEach(k => o[k] = clamp(o[k], 0, 50, d[k]));
    o.scale = clamp(o.scale, 50, 200, 100);
    o.port = clamp(o.port, 1, 65535, 9100);
    o.ip = String(o.ip || '').trim();
    if (kind === 'receipt') o.width_mm = clamp(o.width_mm, 40, 120, 55);
    return o;
  }

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl2br = s => esc(s).replace(/\r?\n/g, '<br>');
  const pad2 = n => String(n).padStart(2, '0');
  function fmtDate(v) {
    if (!v) return '';
    if (v instanceof Date) return `${pad2(v.getDate())}.${pad2(v.getMonth() + 1)}.${v.getFullYear()} ${pad2(v.getHours())}:${pad2(v.getMinutes())}`;
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (m) return `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}`;
    const m2 = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m2 ? `${m2[3]}.${m2[2]}.${m2[1]} 00:00` : String(v);
  }
  // PHP number_format($x, 2) ile aynı biçim: 1,250.00
  function money(v) {
    const n = Number(v) || 0;
    const [i, f] = Math.abs(n).toFixed(2).split('.');
    return (n < 0 ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + f;
  }
  const fisNo = id => String(id == null ? '' : id).padStart(6, '0');
  // yazdir.php'deki durum adı sadeleştirmesi
  const norm = s => String(s || '').replace(/[İIı]/g, 'i').replace(/[Ğğ]/g, 'g').replace(/[Üü]/g, 'u').replace(/[Şş]/g, 's').replace(/[Öö]/g, 'o').replace(/[Çç]/g, 'c').toLowerCase();

  const isAgreed = d => d.payment === 'agreed' || d.payment_type === 'Anlaşmalı';
  // Anlaşmalı önce kontrol edilir: ücret 0 olsa bile "Anlaşmalı" görünür
  const isFree = d => !isAgreed(d) && (d.payment === 'free' || (Number(d.price) || 0) === 0);

  /** Fiş içeriği (yazdir.php kuralları) */
  function receiptModel(dev, now) {
    const d = dev || {};
    const hist = Array.isArray(d.history) ? d.history : [];
    // Durumu olan son işlem (eski panel: durum_id geçerli olan son kayıt)
    let last = null;
    for (const h of hist) if (h && h.status_name && (!last || String(h.date || '') >= String(last.date || ''))) last = h;
    const status = (last && last.status_name) || d.status_name || '';
    const sn = norm(status);
    const showPrice = sn.includes('onarim tamamland') || sn.includes('teslim edildi') || sn.includes('iade edildi');
    const agreed = isAgreed(d), free = isFree(d);
    return {
      date: fmtDate(now || new Date()),
      no: fisNo(d.id),
      customer: d.customer || '',
      phone: d.phone || '',
      model: d.model || '',
      sn: d.sn || '',
      status,
      showPrice,
      agreed, free,
      priceText: agreed ? 'ANLAŞMALI' : free ? 'ÜCRETSİZ' : money(d.price),
      warning: showPrice ? (agreed ? 'ANLAŞMALI MÜŞTERİ' : free ? 'ÜCRETSİZ' : '') : '',
      work: last ? (last.text || '') : (d.complaint || ''),
      tech: (last && last.tech) || d.technician || 'Belirtilmemiş'
    };
  }

  function receiptHtml(dev, settings) {
    const p = printerCfg(settings, 'receipt');
    const m = receiptModel(dev);
    const z = p.scale / 100;
    const bodyW = Math.max(20, p.width_mm - 5); // yazdir.php: 55 mm kağıt, 50 mm gövde
    const priceCell = m.agreed || m.free ? `<span class="badge">${esc(m.priceText)}</span>` : `${esc(m.priceText)} ₺`;
    return `<!DOCTYPE html>
<html lang="tr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Servis Fişi #${esc(dev && dev.id)}</title>
<style>
*{-webkit-text-size-adjust:100%;text-size-adjust:100%;box-sizing:border-box}
@page{size:${p.width_mm}mm auto;margin:${p.top}mm ${p.right}mm ${p.bottom}mm ${p.left}mm}
html,body{background:#fff}
body{font-family:Arial,Helvetica,sans-serif;width:${bodyW}mm;max-width:100%;margin:0 auto;padding:4px 2px;font-size:14px;line-height:1.35;font-weight:500;color:#000;zoom:${z}}
.baslik{text-align:center;font-weight:bold;font-size:17px;margin-bottom:3px;letter-spacing:.5px}
.firma{text-align:center;margin-bottom:6px;font-size:11px}
hr{border:none;border-top:1px dashed #000;margin:6px 0}
table{width:100%;border-collapse:collapse}
td{padding:2px 0;vertical-align:top;font-size:14px}
td:first-child{width:32%;white-space:nowrap;font-weight:bold}
td:last-child{width:68%;word-wrap:break-word;word-break:break-word}
.imza{margin-top:15px;text-align:center;font-size:13px}
.badge{display:inline-block;background:#000;color:#fff;padding:2px 8px;border-radius:3px;font-weight:bold;font-size:13px;letter-spacing:.5px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.buyuk-uyari{text-align:center;font-size:16px;font-weight:bold;padding:6px 0;border:2px solid #000;margin:8px 0;letter-spacing:1px}
.islem-kutu{font-size:14px;line-height:1.4}
.bosluk{height:90px}
@media print{body{padding:0}}
</style></head><body>
<div class="baslik">${esc(SHOP.name)}</div>
<div class="firma">Tel: ${esc(SHOP.phone)}</div>
<hr>
<table>
<tr><td>Tarih:</td><td>${esc(m.date)}</td></tr>
<tr><td>Fiş No:</td><td>#${esc(m.no)}</td></tr>
<tr><td>Müşteri:</td><td>${esc(m.customer)}</td></tr>
<tr><td>Tel:</td><td>${esc(m.phone)}</td></tr>
<tr><td>Cihaz:</td><td>${esc(m.model)}</td></tr>
<tr><td>SN:</td><td>${esc(m.sn)}</td></tr>
<tr><td>Durum:</td><td>${esc(m.status)}</td></tr>
${m.showPrice ? `<tr><td>Ücret:</td><td>${priceCell}</td></tr>` : ''}
</table>
<hr>
${m.warning ? `<div class="buyuk-uyari">${esc(m.warning)}</div>` : ''}
<div class="islem-kutu"><strong>Yapılan İşlemler:</strong><br>${nl2br(m.work)}</div>
<hr>
<div class="imza">Teknisyen: ${esc(m.tech)}</div>
<div class="bosluk"></div>
<hr>
<hr>
</body></html>`;
  }

  /** A4 içeriği (a4_yazdir.php düzeni) */
  function a4Model(dev) {
    const d = dev || {};
    const agreed = isAgreed(d), free = isFree(d);
    const paid = d.payment === 'paid';
    let payState;
    if (free) payState = { text: 'Ücretsiz', color: 'success' };
    else if (agreed) payState = { text: 'Anlaşmalı', color: 'info' };
    else if (paid) payState = { text: 'Yapıldı', color: 'success' };
    else payState = { text: 'Yapılmadı', color: 'danger' };
    const acc = Array.isArray(d.accessories) ? d.accessories.filter(Boolean) : [];
    return {
      no: fisNo(d.id),
      customer: d.customer || '', phone: d.phone || '', model: d.model || '', sn: d.sn || '',
      created: fmtDate(d.created),
      technician: d.technician || 'Belirtilmemiş',
      status: d.status_name || 'Belirsiz', statusColor: d.status_color || 'secondary',
      agreed, free,
      price: agreed ? { badge: 'ANLAŞMALI', color: '#17a2b8' } : free ? { badge: 'ÜCRETSİZ', color: '#28a745' } : { text: money(d.price) + ' ₺' },
      payState,
      paymentType: (d.payment_type && !free) ? d.payment_type : '',
      paymentNote: (!paid && d.payment_note) ? d.payment_note : '',
      complaint: d.complaint || '', firstLook: d.first_look || '',
      accessories: acc.length ? acc.join(', ') : 'Yok',
      parts: (Array.isArray(d.parts) ? d.parts : []).map((p, i) => ({
        n: i + 1, type: p.type || '', mm: [p.brand, p.model].filter(Boolean).join(' ').trim() || '-', sn: p.sn || '', note: p.note || '-'
      })),
      history: (Array.isArray(d.history) ? d.history : []).map(h => ({
        date: fmtDate(h.date), tech: h.tech || '', status: h.status_name || 'Belirsiz', color: h.status_color || 'secondary', text: h.text || ''
      })),
      shop: SHOP,
      year: new Date().getFullYear()
    };
  }
  /** Bootstrap adı veya #hex → { bg, fg } */
  function badgeColor(c) {
    c = String(c || '').trim();
    if (BADGE[c]) return { bg: BADGE[c], fg: '#fff' };
    if (/^#[0-9a-f]{6}$/i.test(c)) {
      const r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
      return { bg: c, fg: (r * 299 + g * 587 + b * 114) / 1000 > 160 ? '#000' : '#fff' };
    }
    return { bg: BADGE.secondary, fg: '#fff' };
  }

  function a4Html(dev, settings, opts) {
    const p = printerCfg(settings, 'a4');
    const m = a4Model(dev);
    const logo = (opts && opts.logo) || LOGO_DATA || 'img/logo2.png';
    const badge = (text, color, extra) => { const c = badgeColor(color); return `<span class="badge${extra ? ' ' + extra : ''}" style="background:${c.bg};color:${c.fg}">${esc(text)}</span>`; };
    const row = (k, v) => `<div class="bilgi-satir"><span class="bilgi-etiket">${esc(k)}:</span><span class="bilgi-deger">${v}</span></div>`;
    const priceHtml = m.price.badge ? badge(m.price.badge, m.price.color, 'big') : esc(m.price.text);
    const parts = m.parts.length ? `<table class="tablo-parca"><thead><tr><th>#</th><th>Tip</th><th>Marka / Model</th><th>Seri No</th><th>Not</th></tr></thead><tbody>${m.parts.map(x => `<tr><td>${x.n}</td><td>${badge(x.type, 'primary')}</td><td>${esc(x.mm)}</td><td>${x.sn ? `<strong>${esc(x.sn)}</strong>` : '<span style="color:#999">-</span>'}</td><td>${esc(x.note)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="parca-bos">Bu cihaza henüz parça eklenmemiş.</div>';
    const hist = m.history.length ? `<table class="tablo-islem"><thead><tr><th>Tarih</th><th>Teknisyen</th><th>Durum</th><th>Açıklama / Yapılan İşlem</th></tr></thead><tbody>${m.history.map(h => `<tr><td>${esc(h.date)}</td><td>${esc(h.tech)}</td><td>${badge(h.status, h.color)}</td><td>${nl2br(h.text)}</td></tr>`).join('')}</tbody></table>`
      : '<p>Henüz işlem kaydı bulunmuyor.</p>';
    return `<!DOCTYPE html>
<html lang="tr"><head><meta charset="UTF-8"><title>Servis Kayıt Detayı #${esc(dev && dev.id)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
@page{size:A4;margin:${p.top}mm ${p.right}mm ${p.bottom}mm ${p.left}mm}
html,body{background:#fff}
body{font-family:'Segoe UI',Arial,sans-serif;color:#222;font-size:13px;line-height:1.4;zoom:${p.scale / 100};-webkit-print-color-adjust:exact;print-color-adjust:exact}
.header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #2c3e50;padding-bottom:10px;margin-bottom:20px}
.logo img{height:80px;width:auto}
.form-baslik{text-align:right;font-size:20px;font-weight:bold;color:#2c3e50}
.form-baslik small{font-size:13px;font-weight:normal}
.bilgi-kutusu{border:1px solid #000;border-radius:8px;padding:15px 18px;margin-bottom:25px}
.bilgi-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 30px}
.bilgi-satir{display:flex;border-bottom:1px dotted #b0b0b0;padding:5px 0}
.bilgi-etiket{width:140px;flex:none;font-weight:600;color:#1e466e}
.bilgi-deger{flex:1;color:#1a1a1a;word-break:break-word}
.tam-genislik{grid-column:span 2;margin-top:8px}
.bolum-baslik{font-size:16px;font-weight:700;margin:20px 0 12px;padding-bottom:5px;border-bottom:1.5px solid #7f8c8d;color:#2c3e50;page-break-after:avoid}
table{width:100%;border-collapse:collapse;font-size:12.5px;table-layout:fixed;word-wrap:break-word}
th{background:#e0e0e0;color:#000;padding:9px 6px;font-weight:600;text-align:left;border:1px solid #333}
td{padding:8px 6px;border:1px solid #666;vertical-align:top}
tr:nth-child(even) td{background:#f9f9f9}
tr{page-break-inside:avoid}
.tablo-islem th:nth-child(1){width:15%}.tablo-islem th:nth-child(2){width:15%}.tablo-islem th:nth-child(3){width:18%}.tablo-islem th:nth-child(4){width:52%}
.tablo-parca th:nth-child(1){width:8%}.tablo-parca th:nth-child(2){width:13%}.tablo-parca th:nth-child(3){width:25%}.tablo-parca th:nth-child(4){width:25%}.tablo-parca th:nth-child(5){width:29%}
.badge{display:inline-block;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:bold}
.badge.big{font-size:13px;padding:4px 14px}
.parca-bos{padding:12px;background:#f9f9f9;border:1px dashed #ccc;border-radius:6px;color:#888;font-style:italic;text-align:center}
.firma-alt{margin-top:35px;text-align:center;font-size:12px;border-top:1px dashed #aaa;padding-top:18px;color:#2c3e50}
.footer-note{text-align:center;font-size:11px;color:#7f8c8d;margin-top:10px}
</style></head><body>
<div class="header">
<div class="logo"><img src="${esc(logo)}" alt="Logo"></div>
<div class="form-baslik">SERVİS KAYIT FORMU<br><small>Fiş No: #${esc(m.no)}</small></div>
</div>
<div class="bilgi-kutusu"><div class="bilgi-grid">
<div>
${row('Müşteri Adı', esc(m.customer))}
${row('Telefon', esc(m.phone))}
${row('Cihaz Marka/Model', esc(m.model))}
${row('Seri No (SN)', esc(m.sn))}
</div>
<div>
${row('Kayıt Tarihi', esc(m.created))}
${row('Teslim Alan', esc(m.technician))}
${row('Son Durum', badge(m.status, m.statusColor))}
${row('Toplam Ücret', priceHtml)}
${row('Ödeme Durumu', badge(m.payState.text, m.payState.color))}
${m.paymentType ? row('Ödeme Türü', esc(m.paymentType)) : ''}
${m.paymentNote ? row('Ödeme Açıklama', nl2br(m.paymentNote)) : ''}
</div>
<div class="tam-genislik">
${row('Müşteri Şikayeti', nl2br(m.complaint))}
${row('İlk Görüş', nl2br(m.firstLook))}
${row('Gelen Aksesuarlar', esc(m.accessories))}
</div>
</div></div>
<h3 class="bolum-baslik">Bu Cihaza Takılan Parçalar</h3>
${parts}
<h3 class="bolum-baslik">İşlem Geçmişi</h3>
${hist}
<div class="firma-alt"><strong>${esc(SHOP.fullName)}</strong><br>${esc(SHOP.address)} | Tel: ${esc(SHOP.phone)}<br>E-posta: ${esc(SHOP.email)}</div>
<div class="footer-note">Bu belge elektronik olarak oluşturulmuştur.<br>© ${m.year} ${esc(SHOP.name)} - Tüm Hakları Saklıdır.</div>
</body></html>`;
  }

  /** Deneme çıktısı için örnek kayıt */
  function sampleDevice() {
    const now = new Date();
    const t = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:00`;
    return {
      id: 0, created: t, customer: 'DENEME ÇIKTISI', phone: '0(242) 519 36 78', model: 'Yazıcı testi - ğüşıöç ĞÜŞİÖÇ', sn: 'TEST-123',
      complaint: 'Deneme çıktısı', first_look: 'Boşluk ve ölçek ayarlarını kontrol edin.', technician: 'Piri Bilgisayar', accessories: ['Şarj aleti'],
      price: 1250, payment: 'unpaid', payment_type: '', payment_note: '', invoice: 0,
      status_name: 'Onarım Tamamlandı', status_color: 'success',
      history: [{ date: t, tech: 'Piri Bilgisayar', status_name: 'Onarım Tamamlandı', status_color: 'success', text: 'Bu bir deneme çıktısıdır. Türkçe karakterler: ğüşıöç ĞÜŞİÖÇ' }],
      parts: [{ type: 'SSD', brand: 'Örnek', model: '512 GB', sn: 'SN0001', note: 'Deneme' }]
    };
  }

  const api = { SHOP, DEF_PRINTERS, printerCfg, receiptModel, a4Model, receiptHtml, a4Html, sampleDevice, fmtDate, money, badgeColor };

  /* ---------------- Tarayıcı tarafı: yazdırma ---------------- */
  let LOGO_DATA = '';
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    // Logoyu bir kez data: adresine çevir (gizli pencere ve iframe'de de görünsün)
    const loadLogo = () => new Promise(res => {
      if (LOGO_DATA) return res(LOGO_DATA);
      try {
        const img = new Image();
        img.onload = () => {
          try { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); LOGO_DATA = c.toDataURL('image/png'); } catch (e) {}
          res(LOGO_DATA);
        };
        img.onerror = () => res('');
        img.src = 'img/logo2.png';
      } catch (e) { res(''); }
    });

    const hasDesktop = () => !!(window.piriDesktop && typeof window.piriDesktop.print === 'function');
    const isLocalMode = () => { try { return typeof S !== 'undefined' && !!S.local; } catch (e) { return false; } }; // eslint-disable-line no-undef
    const httpFn = () => { try { return typeof http === 'function' ? http : null; } catch (e) { return null; } }; // eslint-disable-line no-undef

    function iframePrint(html) {
      return new Promise((resolve, reject) => {
        const f = document.createElement('iframe');
        f.setAttribute('aria-hidden', 'true');
        f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
        let done = false;
        const cleanup = () => setTimeout(() => f.remove(), 1500);
        f.onload = () => {
          if (done) return; done = true;
          const w = f.contentWindow;
          const go = () => {
            try { w.focus(); w.print(); resolve({ ok: true, via: 'browser' }); }
            catch (e) { reject(new Error('Yazdırma penceresi açılamadı.')); }
            cleanup();
          };
          // Resimlerin yüklenmesini bekle
          const imgs = Array.from(w.document.images || []).filter(i => !i.complete);
          if (!imgs.length) return setTimeout(go, 50);
          let n = imgs.length; const one = () => { if (--n <= 0) go(); };
          imgs.forEach(i => { i.onload = i.onerror = one; });
          setTimeout(go, 2000);
        };
        f.srcdoc = html;
        document.body.appendChild(f);
      });
    }

    /**
     * kind: 'receipt' | 'a4' | 'test-receipt' | 'test-a4'
     * Sıra: Windows programında seçili yazıcı → sunucu üzerinden ağ yazıcısı (IP) → tarayıcı yazdırma penceresi
     */
    async function print(kind, dev, settings) {
      const test = /^test-/.test(kind);
      const base = test ? kind.slice(5) : kind;
      if (base !== 'receipt' && base !== 'a4') throw new Error('Bilinmeyen çıktı türü.');
      if (!test && !(dev && dev.id != null)) throw new Error('Yazdırılacak kayıt bulunamadı.');
      const d = test ? sampleDevice() : dev;
      settings = settings || {};
      const cfg = printerCfg(settings, base);
      if (base === 'a4') await loadLogo();
      const html = base === 'a4' ? a4Html(d, settings) : receiptHtml(d, settings);

      // 1) Windows programı
      if (hasDesktop()) {
        let conf = {};
        try { conf = (window.piriDesktop.getConfig && await window.piriDesktop.getConfig()) || {}; } catch (e) {}
        const printer = base === 'a4' ? conf.printerA4 : conf.printerReceipt;
        if (printer) {
          const r = await window.piriDesktop.print({ html, printer, silent: true, pageSize: base === 'a4' ? 'A4' : { width_mm: cfg.width_mm } });
          if (r && r.ok === false) throw new Error(r.error || 'Yazıcıya gönderilemedi.');
          return { ok: true, via: 'desktop' };
        }
      }
      // 2) Ağ yazıcısı (sunucu gönderir)
      const h = httpFn();
      if (cfg.ip && h && !isLocalMode()) {
        const r = await h('print', { kind, id: test ? 0 : d.id }, { timeout: 25000 });
        return { ok: true, via: 'network', note: (r && r.note) || '' }; // A4'te kullanıcıya gösterilecek ipucu
      }
      // 3) Windows programında yazıcı seçili değilse sistem penceresiyle
      if (hasDesktop()) {
        const r = await window.piriDesktop.print({ html, silent: false, pageSize: base === 'a4' ? 'A4' : { width_mm: cfg.width_mm } });
        if (r && r.ok === false) throw new Error(r.error || 'Yazdırma iptal edildi.');
        return { ok: true, via: 'desktop-dialog' };
      }
      // 4) Tarayıcı / telefon yazdırma penceresi
      return iframePrint(html);
    }
    api.print = print;
    api.loadLogo = loadLogo;
    root.PiriPrint = api;
  } else {
    root.PiriPrint = api;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
