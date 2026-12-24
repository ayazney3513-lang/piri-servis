/* Piri Servis - Barkod / QR etiket ayrıştırıcı
 * Okunan ham metinden Marka, Model ve Seri No çıkarır.
 */
(function (root) {
  'use strict';

  // Marka adı -> metinde geçebilecek yazılışlar (büyük harf)
  const BRANDS = [
    ['HP', ['HEWLETT-PACKARD', 'HEWLETT PACKARD', 'HP INC', 'HP']],
    ['Lenovo', ['LENOVO', 'THINKPAD', 'IDEAPAD', 'THINKCENTRE', 'LEGION']],
    ['Dell', ['DELL', 'LATITUDE', 'INSPIRON', 'VOSTRO', 'OPTIPLEX', 'ALIENWARE']],
    ['Asus', ['ASUSTEK', 'ASUS', 'ROG', 'VIVOBOOK', 'ZENBOOK']],
    ['Acer', ['ACER', 'ASPIRE', 'NITRO', 'PREDATOR', 'TRAVELMATE']],
    ['Apple', ['APPLE', 'MACBOOK', 'IMAC', 'IPHONE', 'IPAD']],
    ['Samsung', ['SAMSUNG']],
    ['MSI', ['MICRO-STAR', 'MSI']],
    ['Toshiba', ['TOSHIBA', 'DYNABOOK']],
    ['Huawei', ['HUAWEI', 'MATEBOOK']],
    ['Xiaomi', ['XIAOMI', 'REDMI', 'POCO']],
    ['Casper', ['CASPER']],
    ['Monster', ['MONSTER', 'ABRA', 'TULPAR']],
    ['Microsoft', ['MICROSOFT', 'SURFACE']],
    ['Fujitsu', ['FUJITSU']],
    ['Sony', ['SONY', 'VAIO']],
    ['LG', ['LG ELECTRONICS', 'LG']],
    ['Gigabyte', ['GIGABYTE', 'AORUS']],
    ['Kyocera', ['KYOCERA', 'ECOSYS', 'TASKALFA']],
    ['Canon', ['CANON', 'PIXMA', 'I-SENSYS', 'IMAGERUNNER']],
    ['Epson', ['EPSON']],
    ['Brother', ['BROTHER']],
    ['Xerox', ['XEROX']],
    ['Ricoh', ['RICOH']],
    ['Pantum', ['PANTUM']],
    ['Inform', ['INFORM']],
    ['APC', ['APC']],
    ['Tescom', ['TESCOM']],
    ['Hikvision', ['HIKVISION', 'HIK VISION', 'HIKROBOT']],
    ['Dahua', ['DAHUA']],
    ['TP-Link', ['TP-LINK', 'TPLINK', 'TP LINK']],
    ['Kingston', ['KINGSTON']],
    ['Western Digital', ['WESTERN DIGITAL', 'WDC']],
    ['Seagate', ['SEAGATE']],
    ['Crucial', ['CRUCIAL']],
    ['Posturk', ['POSTÜRK', 'POSTURK']],
  ];
  // Alan adından marka
  const HOSTS = [['hp.com', 'HP'], ['hpe.com', 'HP'], ['lenovo', 'Lenovo'], ['dell.com', 'Dell'], ['asus', 'Asus'], ['acer', 'Acer'], ['apple.com', 'Apple'],
    ['samsung', 'Samsung'], ['msi.com', 'MSI'], ['huawei', 'Huawei'], ['mi.com', 'Xiaomi'], ['xiaomi', 'Xiaomi'], ['casper', 'Casper'], ['monster', 'Monster'],
    ['kyocera', 'Kyocera'], ['canon', 'Canon'], ['epson', 'Epson'], ['brother', 'Brother'], ['hikvision', 'Hikvision'], ['dahua', 'Dahua'], ['tp-link', 'TP-Link'], ['microsoft', 'Microsoft']];

  const SN_KEYS = ['sn', 'serial', 'serialno', 'serialnumber', 'serial_number', 'serial-number', 'servicetag', 'service_tag', 'st', 'snr', 's'];
  const MODEL_KEYS = ['model', 'modelno', 'modelnumber', 'model_number', 'modelname', 'mtm', 'mt', 'machinetype', 'product', 'productid', 'productno', 'productnumber', 'pn', 'partnumber', 'pid', 'sku', 'm', 'p'];

  const RE_SN = /(?:^|[^A-Z0-9])(?:S\s*\/\s*N|SNID|SN|S\.N\.?|SER(?:IAL|İAL)?\s*(?:NO|NUMBER|NUM|#)?|SERI\s*NO|SERİ\s*NO|SERİ\s*NUMARASI|SERVICE\s*TAG|SVC\s*TAG)\s*[:#.\-=]?\s*([A-Z0-9][A-Z0-9\-]{3,30})/i;
  const RE_MODEL = /(?:^|[^A-Z0-9])(?:MODEL(?:\s*(?:NO|NAME|NUMBER|ADI))?|M\/N|MTM|MACHINE\s*TYPE|M\/T|TYPE)\s*[:#.\-=]?\s*([A-Z0-9][A-Z0-9\-\/\.\s]{1,30}?)(?=\s*(?:$|[\n;|,]|S\s*\/\s*N|SNID|SN\b|SER|P\s*\/\s*N|PN\b|PRODUCT|REV|MFG|MADE|DATE|\s{2,}))/i;
  const RE_PN = /(?:^|[^A-Z0-9])(?:P\s*\/\s*N|PN|PART\s*(?:NO|NUMBER)|PRODUCT\s*(?:NO|NUMBER|ID)?|PROD\.?\s*NO|REF|SKU)\s*[:#.\-=]?\s*([A-Z0-9][A-Z0-9\-\/\.#]{2,30})/i;

  // HP seri no önekleri (dizüstü, masaüstü, yazıcı)
  const HP_SN = /^(CND|CNU|CNF|CNC|CN[0-9]|5C[A-Z]|8C[A-Z]|CZC|MXL|2U[A-Z]|2M[0-9]|VN[A-Z]|PH[A-Z]|TH[A-Z]|JP[A-Z])[A-Z0-9]{5,8}$/;

  function luhn(n) { let s = 0; for (let i = 0; i < n.length; i++) { let d = +n[n.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; } return s % 10 === 0; }
  const clean = s => String(s || '').replace(/[\u0000-\u001F]+/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const cut = s => String(s || '').replace(/[\s,;:|]+$/, '').replace(/^[\s,;:|#]+/, '').trim();

  function findBrand(text) {
    const U = ' ' + text.toUpperCase().replace(/[_]/g, ' ') + ' ';
    let best = null;
    for (const [name, keys] of BRANDS) {
      for (const k of keys) {
        const re = new RegExp('(^|[^A-Z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Z0-9]|$)');
        const m = re.exec(U);
        if (m && (!best || m.index < best.idx)) best = { name, key: k, idx: m.index };
      }
    }
    return best;
  }

  function fromUrl(raw) {
    let u;
    try { u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : (/^(www\.|[a-z0-9-]+\.(com|net|org|tr|io)\/)/i.test(raw) ? 'https://' + raw : 'x')); } catch (e) { return null; }
    const r = {};
    const host = u.hostname.toLowerCase();
    for (const [h, b] of HOSTS) if (host.includes(h)) { r.brand = b; break; }
    u.searchParams.forEach((v, k) => {
      const kk = k.toLowerCase().replace(/[^a-z_-]/g, '');
      if (!r.sn && SN_KEYS.includes(kk) && v) r.sn = v.trim();
      else if (!r.model && MODEL_KEYS.includes(kk) && v) r.model = v.trim();
    });
    const segs = u.pathname.split('/').filter(Boolean);
    // Dell: qrl.dell.com/<ServiceTag>
    if (host.includes('dell.com') && !r.sn) { const s = segs.find(x => /^[A-Z0-9]{7}$/i.test(x)); if (s) r.sn = s.toUpperCase(); }
    // Lenovo: pcsupport.lenovo.com/.../products/<MTM> ... veya /<MTM>/<SN>
    if (host.includes('lenovo')) {
      const i = segs.findIndex(x => /^products$/i.test(x));
      const tail = i >= 0 ? segs.slice(i + 1) : segs;
      for (const s of tail) {
        if (!r.model && /^[0-9]{2}[A-Z0-9]{2}[A-Z0-9]{4,6}$/i.test(s)) r.model = s.toUpperCase();
        else if (!r.sn && r.model && /^[A-Z0-9]{8,10}$/i.test(s)) r.sn = s.toUpperCase();
      }
    }
    // Apple: checkcoverage / support linklerinde ?sn=
    if (!r.sn && segs.length) {
      const last = decodeURIComponent(segs[segs.length - 1]);
      if (/^[A-Z0-9]{8,20}$/.test(last) && /[0-9]/.test(last) && /[A-Z]/.test(last) && r.brand) r.sn = last;
    }
    r.isUrl = true;
    return r;
  }

  function parseLabel(raw) {
    raw = clean(raw);
    const out = { brand: '', model: '', sn: '', raw };
    if (!raw) return out;
    const U = raw.toUpperCase();

    // 1) Web adresi içeren QR
    const urlMatch = raw.match(/(https?:\/\/[^\s]+|www\.[^\s]+)/i);
    if (urlMatch) {
      const r = fromUrl(urlMatch[1]);
      if (r) { out.brand = r.brand || ''; out.model = r.model || ''; out.sn = r.sn || ''; }
      const rest = raw.replace(urlMatch[1], ' ').trim();
      if (rest) { const r2 = parseLabel(rest); ['brand', 'model', 'sn'].forEach(k => { if (!out[k]) out[k] = r2[k]; }); }
      return finish(out); // tanınmayan link: alanlar boş kalır, ham metin gösterilir
    }

    // 2) Lenovo "1S" + MTM(10) + SN(8)
    let m = U.replace(/\s/g, '').match(/^1S([0-9]{2}[A-Z0-9]{8})([A-Z0-9]{8,10})$/);
    if (m) { out.brand = 'Lenovo'; out.model = m[1]; out.sn = m[2]; return finish(out); }
    // Lenovo "SN:xxx MTM:xxx" tarzı da aşağıda yakalanır

    // 3) Anahtar: değer biçimi (S/N: ..., Model: ..., P/N: ...)
    m = RE_SN.exec(raw); if (m) out.sn = cut(m[1]);
    m = RE_MODEL.exec(raw); if (m) out.model = cut(m[1]);
    if (!out.model) { m = /(?:^|[^A-Z0-9])MODEL(?:\s*(?:NO|NAME|ADI))?\s*[:#.\-=]?\s*([A-Z0-9][A-Z0-9\-\/\.]{1,30})/i.exec(raw); if (m) out.model = cut(m[1]); }
    if (!out.model) { m = RE_PN.exec(raw); if (m && cut(m[1]) !== out.sn) out.model = cut(m[1]); }

    // 4) Marka
    const b = findBrand(raw);
    if (b) out.brand = b.name;

    // 5) Ayraçlı QR (HP;CND123;Model) veya çok satırlı metin
    const tokens = raw.split(/[\n;|\t]+|,(?=\S)/).map(cut).filter(Boolean);
    if (tokens.length > 1 && (!out.sn || !out.model)) {
      const used = new Set([out.sn, out.model].filter(Boolean).map(x => x.toUpperCase()));
      for (const t of tokens) {
        const T = t.toUpperCase();
        if (used.has(T) || /[:=]/.test(t)) continue;
        if (b && b.key === T) continue;
        if (findBrand(t) && findBrand(t).key === T) continue;
        if (!out.sn && /^[A-Z0-9\-]{6,25}$/.test(T) && /[0-9]/.test(T) && (/[A-Z]/.test(T) || T.length >= 8)) { out.sn = t; used.add(T); continue; }
        if (!out.model && /[A-Z0-9]/.test(T) && T.length <= 40) { out.model = t.replace(new RegExp('^' + (b ? b.key : '@@') + '\\s*', 'i'), ''); used.add(T); }
      }
    }

    // 6) "ASUS X551C" gibi: markadan sonra gelen kelimeler model olur
    if (b && !out.model) {
      const line = raw.split('\n').find(l => findBrand(l)) || raw;
      const after = line.toUpperCase().indexOf(b.key) >= 0 ? line.slice(line.toUpperCase().indexOf(b.key) + b.key.length) : '';
      const mm = cut(after.replace(RE_SN, ' ').split(/S\s*\/\s*N|SNID|SN\b|SERIAL|SERİ/i)[0]);
      if (mm && mm.length <= 40 && mm.toUpperCase() !== out.sn.toUpperCase()) out.model = mm;
    }

    // 7) Tek bir kod: seri no (veya IMEI)
    if (!out.sn && !out.model && tokens.length <= 1) {
      const t = U.trim();
      if (/^[0-9]{15}$/.test(t) && luhn(t)) { out.sn = t; out.imei = true; }
      else if (/^[A-Z0-9\-\/\.]{3,40}$/.test(t) && /[0-9]/.test(t) && !(b && b.key === t)) out.sn = t;
    }
    return finish(out);
  }

  function finish(o) {
    o.sn = cut(o.sn).toUpperCase();
    o.model = cut(o.model);
    if (!o.brand && o.sn && HP_SN.test(o.sn)) o.brand = 'HP';
    // Modelin başında marka tekrar ediyorsa at
    if (o.brand && o.model && o.model.toUpperCase().startsWith(o.brand.toUpperCase() + ' ')) o.model = cut(o.model.slice(o.brand.length));
    if (o.model.toUpperCase() === o.sn) o.model = '';
    return o;
  }

  /** Birden fazla okumayı birleştirir: boş alanları doldurur */
  function mergeLabels(a, b) {
    const r = Object.assign({}, a);
    ['brand', 'model', 'sn'].forEach(k => { if (!r[k] && b[k]) r[k] = b[k]; });
    r.raws = (a.raws || (a.raw ? [a.raw] : [])).concat(b.raw ? [b.raw] : []);
    return r;
  }

  /** Marka + Model -> "Cihaz Marka Model" alanı */
  function joinBrandModel(brand, model) {
    if (!brand) return model || '';
    if (!model) return brand;
    return model.toUpperCase().startsWith(brand.toUpperCase()) ? model : brand + ' ' + model;
  }

  const api = { parseLabel, mergeLabels, joinBrandModel, findBrand: t => (findBrand(t) || {}).name || '' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LabelParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
