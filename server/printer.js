/* Piri Servis - Ağ yazıcısına doğrudan çıktı (POST /api/print)
 * Fiş: ESC/POS (PC857 Türkçe kod sayfası), A4: PDF (pdfkit). Ham TCP ile ip:port (varsayılan 9100).
 * Kullanım (server.js): case 'print': return require('./printer').handle(req, res, body, { getDevice, getSettings, user });
 */
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');

const TIMEOUT = 8000;
// Birçok Samsung/HP lazer yazıcı 9100 portunda PDF kabul etmez (yalnız PCL/PostScript). O durumda Windows'a kurulu yazıcı kullanılmalı.
const A4_HINT = 'Kağıt çıkmazsa yazıcınız IP üzerinden PDF kabul etmiyor demektir: Windows programında Yazıcı ayarları → "Bu bilgisayardaki yazıcı" bölümünden A4 yazıcıyı seçin.';

/* ---------- Ortak içerik modeli (app/www/print.js) ---------- */
function findWww(file) {
  const c = [process.env.PUBLIC_DIR, path.join(__dirname, 'public'), path.join(__dirname, '..', 'app', 'www')].filter(Boolean);
  for (const d of c) { const f = path.join(d, file); if (fs.existsSync(f)) return f; }
  return null;
}
const PP = require(findWww('print.js') || path.join(__dirname, '..', 'app', 'www', 'print.js'));

/* ---------- Hata ---------- */
class PrintError extends Error { constructor(msg, code) { super(msg); this.code = code || 400; } }

/* ---------- PC857 kodlama ---------- */
const CP857 = {
  'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'å': 0x86, 'ç': 0x87, 'ê': 0x88, 'ë': 0x89, 'è': 0x8A, 'ï': 0x8B, 'î': 0x8C,
  'ı': 0x8D, 'Ä': 0x8E, 'Å': 0x8F, 'É': 0x90, 'æ': 0x91, 'Æ': 0x92, 'ô': 0x93, 'ö': 0x94, 'ò': 0x95, 'û': 0x96, 'ù': 0x97, 'İ': 0x98,
  'Ö': 0x99, 'Ü': 0x9A, 'ø': 0x9B, '£': 0x9C, 'Ø': 0x9D, 'Ş': 0x9E, 'ş': 0x9F, 'á': 0xA0, 'í': 0xA1, 'ó': 0xA2, 'ú': 0xA3, 'ñ': 0xA4,
  'Ñ': 0xA5, 'Ğ': 0xA6, 'ğ': 0xA7, '¿': 0xA8, 'Á': 0xB5, 'Â': 0xB6, 'À': 0xB7, '©': 0xB8, 'ã': 0xC6, 'Ã': 0xC7, 'Ê': 0xD2, 'Ë': 0xD3,
  'È': 0xD4, '€': 0xD5, 'Í': 0xD6, 'Î': 0xD7, 'Ï': 0xD8, 'Ó': 0xE0, 'ß': 0xE1, 'Ô': 0xE2, 'Ò': 0xE3, 'õ': 0xE4, 'Õ': 0xE5, 'µ': 0xE6,
  'Ú': 0xE9, 'Û': 0xEA, 'Ù': 0xEB, '×': 0xE8, '÷': 0xF6, '°': 0xF8, '·': 0xFA, '±': 0xF1
};
const REPL = { '₺': 'TL', '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '\t': ' ', '\u00a0': ' ' };
function encode857(s) {
  const out = [];
  for (const ch of String(s).normalize('NFC')) {
    const c = ch.codePointAt(0);
    if (c >= 0x20 && c < 0x7f) out.push(c);
    else if (CP857[ch] !== undefined) out.push(CP857[ch]);
    else if (REPL[ch]) for (const r of REPL[ch]) out.push(r.charCodeAt(0));
    else if (ch === '\n') out.push(0x0a);
    else out.push(0x3f); // ?
  }
  return Buffer.from(out);
}

/* ---------- Satır kaydırma ---------- */
function wrap(text, width) {
  const lines = [];
  for (const para of String(text == null ? '' : text).replace(/\r/g, '').split('\n')) {
    let line = '';
    for (let word of para.split(/ +/)) {
      while ([...word].length > width) { // çok uzun kelime: böl
        const room = width - (line ? [...line].length + 1 : 0);
        if (room <= 0) { lines.push(line); line = ''; continue; }
        const w = [...word];
        line = (line ? line + ' ' : '') + w.slice(0, room).join('');
        lines.push(line); line = ''; word = w.slice(room).join('');
      }
      if (!word) continue;
      if (!line) line = word;
      else if ([...line].length + 1 + [...word].length <= width) line += ' ' + word;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

/* ---------- ESC/POS fiş ---------- */
const ESC = 0x1b, GS = 0x1d;
const DOTS_PER_MM = 8; // 203 dpi
function receiptBytes(dev, cfg, opts = {}) {
  const m = PP.receiptModel(dev, opts.now);
  // 58 mm yazıcıda yazdırılabilir alan 48 mm = 384 nokta = 32 karakter (12 nokta/karakter)
  const lr = Math.round(((cfg.left || 0) + (cfg.right || 0)) * DOTS_PER_MM / 12);
  const W = Math.max(16, 32 - lr);
  const parts = [];
  const raw = (...b) => parts.push(Buffer.from(b));
  const txt = s => parts.push(encode857(s));
  const ln = (s = '') => { txt(s); raw(0x0a); };
  const center = s => wrap(s, W).forEach(l => ln(' '.repeat(Math.max(0, Math.floor((W - [...l].length) / 2))) + l));
  const bold = on => raw(ESC, 0x45, on ? 1 : 0);
  const size = n => raw(ESC, 0x21, n); // 0 normal, 0x10 iki kat yükseklik, 0x30 iki kat yükseklik+genişlik
  const dash = () => ln('-'.repeat(W));
  const feedMm = mm => { let d = Math.round(mm * DOTS_PER_MM); while (d > 0) { const n = Math.min(255, d); raw(ESC, 0x4a, n); d -= n; } };
  const LBL = 9; // "Müşteri: " genişliği
  const pair = (k, v) => {
    const ls = wrap(v, W - LBL);
    ls.forEach((l, i) => {
      if (i === 0) { bold(true); txt(k.padEnd(LBL)); bold(false); ln(l); }
      else ln(' '.repeat(LBL) + l);
    });
  };

  raw(ESC, 0x40);            // ESC @ başlat
  raw(ESC, 0x74, 13);        // ESC t 13 → PC857 Türkçe
  raw(ESC, 0x32);            // varsayılan satır aralığı
  if (cfg.left) { const n = Math.min(65535, Math.round(cfg.left * DOTS_PER_MM)); raw(GS, 0x4c, n & 255, n >> 8); } // GS L sol boşluk
  if (cfg.top) feedMm(cfg.top);

  bold(true); size(0x10); center(PP.SHOP.name); size(0); bold(false);
  center('Tel: ' + PP.SHOP.phone);
  dash();
  pair('Tarih:', m.date);
  pair('Fiş No:', '#' + m.no);
  pair('Müşteri:', m.customer);
  pair('Tel:', m.phone);
  pair('Cihaz:', m.model);
  pair('SN:', m.sn);
  pair('Durum:', m.status);
  if (m.showPrice) pair('Ücret:', m.agreed || m.free ? m.priceText : m.priceText + ' TL');
  dash();
  if (m.warning) {
    ln('='.repeat(W));
    bold(true); size(0x10); center(m.warning); size(0); bold(false);
    ln('='.repeat(W));
  }
  bold(true); ln('Yapılan İşlemler:'); bold(false);
  wrap(m.work, W).forEach(l => ln(l));
  dash();
  ln();
  center('Teknisyen: ' + m.tech);
  for (let i = 0; i < 5; i++) ln();
  dash();
  dash();
  feedMm(Math.max(3, cfg.bottom || 0) + 12); // kesiciye kadar besle
  raw(GS, 0x56, 0x42, 0x00); // GS V B 0 → besle ve kes
  return Buffer.concat(parts);
}

function testReceiptBytes(cfg) {
  return receiptBytes(PP.sampleDevice(), cfg);
}

/* ---------- PDF (A4) ---------- */
function fontPath(name) {
  const c = [path.join(__dirname, 'fonts', name), path.join(process.resourcesPath || '', 'server', 'fonts', name)];
  for (const f of c) if (fs.existsSync(f)) return f;
  throw new PrintError('PDF yazı tipi bulunamadı (server/fonts/' + name + ').', 500);
}

function a4Pdf(dev, cfg) {
  let PDFDocument;
  try { PDFDocument = require('pdfkit'); } catch (e) { throw new PrintError('A4 çıktı modülü (pdfkit) kurulu değil. Sunucu klasöründe "npm install" çalıştırın.', 500); }
  const m = PP.a4Model(dev);
  const MM = 72 / 25.4;
  const s = (cfg.scale || 100) / 100;
  const px = v => v * 0.75 * s; // CSS px → pt, ölçekli
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, info: { Title: 'Servis Kayıt Formu #' + m.no, Author: PP.SHOP.name } });
  doc.registerFont('R', fontPath('DejaVuSans.ttf'));
  doc.registerFont('B', fontPath('DejaVuSans-Bold.ttf'));
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });

  const X0 = cfg.left * MM, Y0 = cfg.top * MM;
  const W = doc.page.width - (cfg.left + cfg.right) * MM;
  const YMAX = doc.page.height - cfg.bottom * MM;
  if (W < 100 || YMAX - Y0 < 100) throw new PrintError('A4 boşlukları çok büyük, sayfada yer kalmıyor.');
  let y = Y0;
  const newPage = () => { doc.addPage({ size: 'A4', margin: 0 }); y = Y0; };
  const ensure = h => { if (y + h > YMAX && y > Y0 + 1) newPage(); };
  const th = (t, font, size, w) => doc.font(font).fontSize(size).heightOfString(String(t || ' '), { width: w, lineGap: 0 });
  const text = (t, x, yy, font, size, color, w, opts = {}) => {
    doc.font(font).fontSize(size).fillColor(color);
    const h = th(t, font, size, w);
    doc.text(String(t == null ? '' : t), x, yy, Object.assign({ width: w, height: h + 2, lineGap: 0 }, opts));
    return h;
  };
  // Rozet: sığmazsa (HTML'deki gibi) satır kaydırır
  const badgeBox = (t, big, maxW) => {
    const f = px(big ? 13 : 11), padX = px(big ? 14 : 10), padY = px(big ? 4 : 3);
    doc.font('B').fontSize(f);
    const one = doc.widthOfString(String(t));
    const tw = maxW ? Math.min(one, Math.max(10, maxW - padX * 2)) : one;
    const th2 = one > tw ? doc.heightOfString(String(t), { width: tw }) : doc.currentLineHeight();
    return { f, padX, padY, tw, w: tw + padX * 2, h: th2 + padY * 2, multi: one > tw };
  };
  const badge = (t, color, x, yy, big, maxW) => {
    const c = PP.badgeColor(color), b = badgeBox(t, big, maxW);
    doc.roundedRect(x, yy, b.w, b.h, b.multi ? px(8) : b.h / 2).fill(c.bg);
    doc.font('B').fontSize(b.f).fillColor(c.fg).text(String(t), x + b.padX, yy + b.padY, b.multi ? { width: b.tw + 1, height: b.h, align: 'center' } : { lineBreak: false });
    return b;
  };
  const badgeH = (t, big, maxW) => badgeBox(t, big, maxW).h;

  /* Başlık */
  const logoF = findWww(path.join('img', 'logo2.png'));
  const logoH = px(80);
  let headH = logoH;
  if (logoF) { try { doc.image(logoF, X0, y, { height: logoH }); } catch (e) { /* logo yoksa geç */ } }
  const tW = W * 0.5;
  const t1 = px(20), t2 = px(13);
  const titleH = th('SERVİS KAYIT FORMU', 'B', t1, tW) + th('X', 'R', t2, tW);
  const ty = y + Math.max(0, (headH - titleH) / 2);
  text('SERVİS KAYIT FORMU', X0 + W - tW, ty, 'B', t1, '#2c3e50', tW, { align: 'right' });
  text('Fiş No: #' + m.no, X0 + W - tW, ty + th('SERVİS KAYIT FORMU', 'B', t1, tW), 'R', t2, '#2c3e50', tW, { align: 'right' });
  y += headH + px(10);
  doc.moveTo(X0, y).lineTo(X0 + W, y).lineWidth(px(2)).strokeColor('#2c3e50').stroke();
  y += px(20);

  /* Bilgi kutusu */
  const F = px(13), pad = px(15), padX = px(18), gap = px(30), LBLW = px(140);
  const innerW = W - padX * 2, colW = (innerW - gap) / 2;
  // satır: {k, v, badge?, big?}
  const leftRows = [
    { k: 'Müşteri Adı', v: m.customer }, { k: 'Telefon', v: m.phone }, { k: 'Cihaz Marka/Model', v: m.model }, { k: 'Seri No (SN)', v: m.sn }
  ];
  const rightRows = [
    { k: 'Kayıt Tarihi', v: m.created }, { k: 'Teslim Alan', v: m.technician },
    { k: 'Son Durum', badge: m.status, color: m.statusColor },
    m.price.badge ? { k: 'Toplam Ücret', badge: m.price.badge, color: m.price.color, big: true } : { k: 'Toplam Ücret', v: m.price.text },
    { k: 'Ödeme Durumu', badge: m.payState.text, color: m.payState.color }
  ];
  if (m.paymentType) rightRows.push({ k: 'Ödeme Türü', v: m.paymentType });
  if (m.paymentNote) rightRows.push({ k: 'Ödeme Açıklama', v: m.paymentNote });
  const fullRows = [{ k: 'Müşteri Şikayeti', v: m.complaint }, { k: 'İlk Görüş', v: m.firstLook }, { k: 'Gelen Aksesuarlar', v: m.accessories }];
  const rp = px(5);
  const rowH = (r, w) => Math.max(th(r.k + ':', 'B', F, LBLW - px(4)), r.badge ? badgeH(r.badge, r.big, w - LBLW) : th(r.v, 'R', F, w - LBLW)) + rp * 2;
  const colH = (rows, w) => rows.reduce((t, r) => t + rowH(r, w), 0);
  const drawRows = (rows, x, yy, w) => {
    for (const r of rows) {
      const h = rowH(r, w);
      text(r.k + ':', x, yy + rp, 'B', F, '#1e466e', LBLW - px(4));
      if (r.badge) badge(r.badge, r.color, x + LBLW, yy + rp, r.big, w - LBLW);
      else text(r.v, x + LBLW, yy + rp, 'R', F, '#1a1a1a', w - LBLW);
      doc.moveTo(x, yy + h).lineTo(x + w, yy + h).lineWidth(0.5).dash(1, { space: 1.5 }).strokeColor('#b0b0b0').stroke().undash();
      yy += h;
    }
    return yy;
  };
  const gridH = Math.max(colH(leftRows, colW), colH(rightRows, colW));
  const fullH = colH(fullRows, innerW);
  const boxH = pad * 2 + gridH + px(10) + px(8) + fullH;
  if (y + boxH <= YMAX || y <= Y0 + 1) {
    doc.roundedRect(X0, y, W, Math.min(boxH, YMAX - y), px(8)).lineWidth(0.75).strokeColor('#000').stroke();
  }
  let by = y + pad;
  drawRows(leftRows, X0 + padX, by, colW);
  drawRows(rightRows, X0 + padX + colW + gap, by, colW);
  by += gridH + px(10) + px(8);
  drawRows(fullRows, X0 + padX, by, innerW);
  y += boxH + px(5); // kutunun alt boşluğu (25) bölüm başlığının üst boşluğuyla (20) birleşir

  /* Bölüm başlığı */
  const section = t => {
    const h = th(t, 'B', px(16), W);
    ensure(px(20) + h + px(17) + px(110)); // başlık sayfa sonunda yalnız kalmasın
    y += px(20);
    text(t, X0, y, 'B', px(16), '#2c3e50', W);
    y += h + px(5);
    doc.moveTo(X0, y).lineTo(X0 + W, y).lineWidth(px(1.5)).strokeColor('#7f8c8d').stroke();
    y += px(12);
  };
  /* Tablo */
  const table = (cols, rows) => {
    const T = px(12.5), cp = px(6), rpy = px(8);
    const ws = cols.map(c => c.w * W);
    const head = () => {
      const h = Math.max(...cols.map((c, i) => th(c.t, 'B', T, ws[i] - cp * 2))) + px(9) * 2;
      let x = X0;
      cols.forEach((c, i) => {
        doc.rect(x, y, ws[i], h).fillAndStroke('#e0e0e0', '#333');
        text(c.t, x + cp, y + px(9), 'B', T, '#000', ws[i] - cp * 2);
        x += ws[i];
      });
      y += h;
    };
    ensure(px(40) * 2);
    head();
    rows.forEach((r, ri) => {
      const h = Math.max(...r.map((cell, i) => cell.badge ? badgeH(cell.badge, false, ws[i] - cp * 2) : th(cell.t, cell.bold ? 'B' : 'R', T, ws[i] - cp * 2))) + rpy * 2;
      if (y + h > YMAX) { newPage(); head(); }
      let x = X0;
      r.forEach((cell, i) => {
        doc.rect(x, y, ws[i], h).lineWidth(0.5);
        if (ri % 2 === 1) doc.fillAndStroke('#f9f9f9', '#666'); else doc.strokeColor('#666').stroke();
        if (cell.badge) badge(cell.badge, cell.color, x + cp, y + rpy, false, ws[i] - cp * 2);
        else text(cell.t, x + cp, y + rpy, cell.bold ? 'B' : 'R', T, cell.muted ? '#999' : '#222', ws[i] - cp * 2);
        x += ws[i];
      });
      y += h;
    });
  };

  section('Bu Cihaza Takılan Parçalar');
  if (!m.parts.length) {
    const h = th('Bu cihaza henüz parça eklenmemiş.', 'R', F, W) + px(12) * 2;
    ensure(h);
    doc.roundedRect(X0, y, W, h, px(6)).lineWidth(0.75).dash(3, { space: 2 }).fillAndStroke('#f9f9f9', '#ccc').undash();
    text('Bu cihaza henüz parça eklenmemiş.', X0, y + px(12), 'R', F, '#888', W, { align: 'center' });
    y += h;
  } else {
    table([{ t: '#', w: .08 }, { t: 'Tip', w: .13 }, { t: 'Marka / Model', w: .25 }, { t: 'Seri No', w: .25 }, { t: 'Not', w: .29 }],
      m.parts.map(p => [{ t: String(p.n) }, { badge: p.type || '-', color: 'primary' }, { t: p.mm }, p.sn ? { t: p.sn, bold: true } : { t: '-', muted: true }, { t: p.note }]));
  }

  section('İşlem Geçmişi');
  if (!m.history.length) {
    ensure(th('X', 'R', F, W));
    y += text('Henüz işlem kaydı bulunmuyor.', X0, y, 'R', F, '#222', W);
  } else {
    table([{ t: 'Tarih', w: .15 }, { t: 'Teknisyen', w: .15 }, { t: 'Durum', w: .18 }, { t: 'Açıklama / Yapılan İşlem', w: .52 }],
      m.history.map(h => [{ t: h.date }, { t: h.tech }, { badge: h.status, color: h.color }, { t: h.text }]));
  }

  /* Alt bilgi */
  const fs1 = px(12), fs2 = px(11);
  const l1 = m.shop.fullName, l2 = m.shop.address + ' | Tel: ' + m.shop.phone, l3 = 'E-posta: ' + m.shop.email;
  const n1 = 'Bu belge elektronik olarak oluşturulmuştur.', n2 = '© ' + m.year + ' ' + m.shop.name + ' - Tüm Hakları Saklıdır.';
  const footH = px(35) + px(18) + th(l1, 'B', fs1, W) + th(l2, 'R', fs1, W) + th(l3, 'R', fs1, W) + px(10) + th(n1, 'R', fs2, W) + th(n2, 'R', fs2, W);
  ensure(footH);
  y += px(35);
  doc.moveTo(X0, y).lineTo(X0 + W, y).lineWidth(0.75).dash(3, { space: 2 }).strokeColor('#aaa').stroke().undash();
  y += px(18);
  y += text(l1, X0, y, 'B', fs1, '#2c3e50', W, { align: 'center' });
  y += text(l2, X0, y, 'R', fs1, '#2c3e50', W, { align: 'center' });
  y += text(l3, X0, y, 'R', fs1, '#2c3e50', W, { align: 'center' });
  y += px(10);
  y += text(n1, X0, y, 'R', fs2, '#7f8c8d', W, { align: 'center' });
  y += text(n2, X0, y, 'R', fs2, '#7f8c8d', W, { align: 'center' });

  doc.end();
  return done;
}

/** PDF'i PJL ile sar: 9100 portunda PDF kabul eden yazıcılar dili buradan anlar */
function pjlWrap(pdf) {
  const UEL = '\x1b%-12345X';
  return Buffer.concat([
    Buffer.from(UEL + '@PJL\r\n@PJL JOB NAME="PiriServis"\r\n@PJL ENTER LANGUAGE=PDF\r\n', 'latin1'),
    pdf,
    Buffer.from(UEL + '@PJL EOJ NAME="PiriServis"\r\n' + UEL, 'latin1')
  ]);
}

/* ---------- Ham TCP gönderimi ---------- */
function sendRaw(ip, port, data, timeout = TIMEOUT) {
  const where = ip + ':' + port;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = msg => { if (settled) return; settled = true; sock.destroy(); reject(new PrintError(msg, 502)); };
    const sock = net.createConnection({ host: ip, port });
    const timer = setTimeout(() => fail(`Yazıcı ${timeout / 1000} saniyede yanıt vermedi (${where}). Yazıcı açık mı, IP doğru mu?`), timeout);
    sock.on('connect', () => {
      // Veri işletim sistemine teslim edilince tamam say; bazı yazıcılar bağlantıyı kendisi kapatmaz
      sock.end(data, () => {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve({ bytes: data.length }); }
        setTimeout(() => sock.destroy(), 2000);
      });
    });
    sock.on('error', e => {
      clearTimeout(timer);
      if (e.code === 'ECONNREFUSED') fail(`Yazıcı bağlantıyı reddetti (${where}). Port numarası doğru mu? Çoğu yazıcıda 9100'dür.`);
      else fail(`Yazıcıya ulaşılamadı (${where}). Yazıcı açık mı, IP doğru mu?` + (/^E(HOSTUNREACH|NETUNREACH|TIMEDOUT|NOTFOUND)$/.test(e.code) ? '' : ` (${e.code || e.message})`));
    });
  });
}

function validIp(ip) {
  return /^(\d{1,3})(\.\d{1,3}){3}$/.test(ip) ? ip.split('.').every(n => +n <= 255) : /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(ip);
}

/* ---------- Uç nokta ---------- */
function reply(res, code, obj) {
  if (res.headersSent) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

async function build(kind, body, ctx) {
  const settings = (typeof ctx.getSettings === 'function' ? await ctx.getSettings() : ctx.settings) || {};
  const base = kind.replace(/^test-/, '');
  const cfg = PP.printerCfg(settings, base);
  if (!cfg.ip) throw new PrintError(base === 'a4' ? 'A4 yazıcının IP adresi girilmemiş. Yazıcı ayarlarından girin.' : 'Fiş yazıcısının IP adresi girilmemiş. Yazıcı ayarlarından girin.');
  if (!validIp(cfg.ip)) throw new PrintError(`Yazıcı IP adresi geçersiz: "${cfg.ip}".`);
  let dev;
  if (/^test-/.test(kind)) dev = PP.sampleDevice();
  else {
    const id = Number(body.id);
    if (!id && id !== 0) throw new PrintError('Kayıt numarası eksik.');
    let d;
    try { d = await ctx.getDevice(id); } catch (e) { throw new PrintError(e.message || 'Kayıt bulunamadı.', 404); }
    if (d && d.device) d = d.device;
    if (!d) throw new PrintError('Kayıt bulunamadı (silinmiş olabilir).', 404);
    dev = d;
  }
  const data = base === 'a4' ? pjlWrap(await a4Pdf(dev, cfg)) : receiptBytes(dev, cfg);
  return { cfg, data };
}

async function handle(req, res, body, ctx = {}) {
  try {
    if (!ctx.user) throw new PrintError('Oturum süresi doldu, tekrar giriş yapın.', 401);
    body = body || {};
    const kind = String(body.kind || '');
    if (!['receipt', 'a4', 'test-receipt', 'test-a4'].includes(kind)) throw new PrintError('Bilinmeyen çıktı türü.');
    const { cfg, data } = await build(kind, body, ctx);
    const isA4 = /a4$/.test(kind);
    try { await sendRaw(cfg.ip, cfg.port, data); }
    catch (e) { if (isA4 && e instanceof PrintError) e.message += ' ' + A4_HINT; throw e; }
    const out = { ok: true, bytes: data.length, printer: cfg.ip + ':' + cfg.port };
    // Yazıcı PDF'i anlamazsa hata vermeden hiçbir şey basmaz; bunu kullanıcıya söyle
    if (isA4) out.note = 'A4 çıktısı yazıcıya gönderildi. ' + A4_HINT;
    return reply(res, 200, out);
  } catch (e) {
    const code = e instanceof PrintError ? e.code : 500;
    return reply(res, code, { ok: false, error: e instanceof PrintError ? e.message : 'Yazdırma hatası: ' + (e && e.message || e) });
  }
}

module.exports = { handle, receiptBytes, testReceiptBytes, a4Pdf, pjlWrap, sendRaw, encode857, wrap, PrintError };
