# Piri Servis 2.4: eski sistemle ortak çalışma

Bu dosya üç geliştirici ajanın ortak sözleşmesidir. Burada yazmayan bir şeyi değiştirmeden önce sorun.
Kendi alanınızın dışındaki dosyalara dokunmayın. Commit atmayın; birleştirmeyi ana oturum yapar.

## Durum

- Dükkanda eski PHP paneli çalışıyor. Veri, ağdaki bir SQLite dosyasında: `\\192.168.1.199\...\veritabani.db`.
- Kullanıcı kararları:
  1. Yeni uygulama **aynı dosyayı** eski panelle birlikte kullanacak. Eski panel açık kalır. İki taraf birbirinin değişikliğini görür.
  2. **Her bilgisayar dosyayı kendisi açar.** Windows programı içinde yerel bir sunucu çalışır ve dosyayı ayarlardaki yoldan açar.
  3. Telefonlar sadece dükkan Wi-Fi'ından bağlanır. Bağlandıkları yer, bir bilgisayardaki yerel sunucudur (ör. `http://192.168.1.199:8091`).
  4. Servis sonlandırmada "Ödeme alındı mı? Hayır" seçeneklerinin hepsi: Anlaşmalı, Ücretsiz, Sonra ödeyecek.
- Eski PHP kodu ve örnek veri: `ref/`. Örnek veritabanı: `ref/legacy-sample.db`, gerçek verinin eski bir kopyası. **Müşteri verisidir:** repoya eklemeyin, dışarı göndermeyin, kopyasıyla test edin.
- Eski panelin kullandığı port 8090'dır (PHP masaüstü). Yeni sunucu **8091** portunu kullanır.

## Gerçek şema (kullanıcının gönderdiği en yeni dosya: ref/real-schema.db)

Bu bölüm aşağıdaki tahminlerin önüne geçer:
- `cihazlar` tablosunda şu sütunlar zaten var:
  - `fatura_kesildi INTEGER DEFAULT 0`, `fatura_tarihi DATETIME`, `ozel_not TEXT`
  - Bunlar kullanılır, yeni sütun eklenmez. Fatura "Evet" seçilince `fatura_tarihi` = yerel saat olur, "Hayır" seçilince NULL olur.
- `kullanilan_parcalar` var. Sütunları: `id, cihaz_id NOT NULL, urun_tipi NOT NULL, marka, model, seri_no, eklenme_tarihi DEFAULT CURRENT_TIMESTAMP (UTC), cikarildi_mi INTEGER DEFAULT 0, notlar`.
  - `eklenme_tarihi` UTC'dir, okurken +3 saat eklenir.
  - Silme, satırı silmek yerine `cikarildi_mi=1` yapar. `cikarildi_mi=1` olan parçalar listede gösterilmez.
- PHP, Anlaşmalı kayıtlarda `odeme_durumu=1` ve `odeme_turu='Anlaşmalı'` yazıyor (örnek: kayıt 158).
  - Okuma: `odeme_turu` 'Anlaşmalı' ise `agreed`, 'Ücretsiz' ise `free`. Bu kural `odeme_durumu` değerinden önce gelir.
  - Yazma: agreed → `odeme_durumu=1`, `odeme_turu='Anlaşmalı'`, `odeme_tarihi` = şimdi. free → `odeme_durumu=1`, `odeme_turu='Ücretsiz'`, `son_fiyat=0`.
  - `agreed` ve `free` kayıtlar "Ödenmedi" sayısına girmez.
- Bu dosyada `islem_gecmisi` boş ve sadece 6 cihaz var. Veri olarak `ref/legacy-sample.db` dosyasını kullanın; şemayı ikisinden de destekleyin.

## Eski şema (değiştirmeden kullanılacak)

Tablolar: `cihazlar`, `islem_gecmisi`, `cihaz_aksesuar`, `aksesuarlar`, `servis_durumlari`, `teknisyenler`, `kullanilan_parcalar`.

`kullanilan_parcalar` dökümde yok ama PHP kullanıyor. Yoksa şu sütunlarla oluşturulur: `id INTEGER PK AUTOINCREMENT, cihaz_id INTEGER, urun_tipi TEXT, marka TEXT, model TEXT, seri_no TEXT, notlar TEXT, eklenme_tarihi DATETIME DEFAULT (datetime('now','localtime'))`.

Kurallar:
- Var olan tablo veya sütun silinmez, adı değiştirilmez. Eksik sütun yalnızca `ALTER TABLE ... ADD COLUMN` ile eklenir. PHP `SELECT c.*` kullandığı için fazladan sütundan etkilenmez.
- Gerçek dosyada fatura ve özel not sütunları olabilir. Açılışta `PRAGMA table_info(cihazlar)` ile aranır.
  - Fatura sütunu adayları: `fatura_durumu`, `fatura_kesildi`, `fatura`, `faturali`.
  - Özel not sütunu adayları: `ozel_not`, `ozel_notlar`, `gizli_not`.
  - Aday yoksa `fatura_durumu INTEGER DEFAULT 0` ve `ozel_not TEXT` eklenir.
- Yeni uygulamanın kendi tabloları `piri_` önekiyle aynı dosyada durur: `piri_users`, `piri_tokens`, `piri_settings` (key/value JSON).
- **Saatler:**
  - `cihazlar.kayit_tarihi` ve `odeme_tarihi` yerel saattir (`datetime('now','localtime')`).
  - `islem_gecmisi.islem_tarihi` **UTC'dir** (`DEFAULT CURRENT_TIMESTAMP`). Okurken +3 saate (Europe/Istanbul) çevrilir. Yazarken UTC'ye geri çevrilir. Yeni işlemde sütun boş bırakılır, varsayılan değeri doldurur.
- `islem_gecmisi.teknisyen_id NOT NULL`. Teknisyen adı `teknisyenler.ad_soyad` ile eşlenir, büyük/küçük harf ve Türkçe karakter farkı gözetilmez. Eşleşme yoksa kaydı açan teknisyen kullanılır.
- Durum kimlikleri sabittir:
  - 1 Servise Giriş Yaptı, 9 Onarım Tamamlandı, 10 Teslim edildi, 11 Parça Bekliyor, 12 İade Edildi
  - 13 Garantiye Verildi, 14 Uzmana Sevk Edildi, 16 Onay Bekliyor, 17 Elektronikçiye Verildi
  - Kod yine de adla eşlesin, kimlik sadece yedek.
- `servis_durumlari.renk` Bootstrap adıdır. Renk karşılıkları:
  - primary #0d6efd, secondary #6c757d, success #198754, danger #dc3545
  - warning #ffc107, info #0dcaf0, dark #212529, light #f8f9fa

## Eşzamanlılık (sunucu ajanı)

- Journal modu DELETE kalır, ağ paylaşımında WAL kullanılmaz. Değeri `busy_timeout=8000`.
- Her yazma `BEGIN IMMEDIATE` içinde çalışır:
  1. Dosya başka biri tarafından değiştiyse (`PRAGMA data_version`), önce bellek kopyası yenilenir.
  2. `CORE.run` bellekte çalışır.
  3. Değişen satırlar açık kimliklerle yazılır (`INSERT ... ` / `UPDATE ...`).
  4. `COMMIT`. Hata olursa `ROLLBACK` ve kopya diskten yeniden yüklenir.
  5. `SQLITE_BUSY` durumunda 3 kez artan beklemeyle tekrar denenir. Yine olmazsa kullanıcıya "Veritabanı meşgul, tekrar deneyin" denir.
- Yeni kimlik: `max(sqlite_sequence.seq, max(id)) + 1`. Silinmiş kimlik tekrar kullanılmaz.
- 2 saniyede bir `PRAGMA data_version` kontrol edilir. Değiştiyse veri yeniden yüklenir, cihazlar karşılaştırılır.
  - Değişenler, mevcut `chg` mesajıyla yayılır.
  - Yeni kayıtlar ve durum değişiklikleri `notify` olarak gider. `by` = "Eski panel veya başka bilgisayar".
- Yedek: açılışta ve her gün bir kez `VACUUM INTO` ile yerel `DATA_DIR/backups/veritabani-YYYY-MM-DD.db` alınır. Son 14 yedek tutulur.
- Dosyaya ulaşılamazsa (ağ koptu) sunucu çökmez. `/api/ping` cevabına `db:{ok:false, error}` koyar ve 5 saniyede bir yeniden dener.
- Yol yapılandırması:
  - Ortam değişkeni `DB_PATH` (eski şema dosyası). Boşsa `DATA_DIR/veritabani.db` kullanılır; dosya yoksa eski şemayla boş olarak oluşturulur, durum ve teknisyen tohumları yukarıdaki listedir.
  - `PORT` varsayılanı 8091.
  - Ayrıca `GET/POST /api/dbconfig`. Sadece yönetici ve sadece 127.0.0.1'den çağrılabilir. Yolu `DATA_DIR/config.json` dosyasına yazar ve veritabanını yeniden açar. Windows programı bunu kullanır.

## İstemci veri modeli (core.js, değişmeyen alanlar + eklenenler)

Cihaz nesnesi bugünkü haliyle kalır. Ek alanlar:

- `payment`: `'paid' | 'unpaid' | 'free' | 'agreed'`
  - `odeme_durumu=1` ve `odeme_turu='Ücretsiz'` → `free`
  - `odeme_turu='Anlaşmalı'` → `agreed`
  - Diğer `odeme_durumu=1` → `paid`
  - Kalanı `unpaid`
- `payment_type`: `odeme_turu` metni, ör. "Nakit", "Kredi Kartı", "Havale", "Mail Order".
- `payment_note`: `odeme_aciklama`. `payment_date`: `odeme_tarihi`.
- `invoice`: 0 veya 1 (fatura sütunu). `private_note`: özel not sütunu.
- `technician`: teslim alan teknisyenin adı.
- İstatistik filtreleri (`matchF`), durum adına göre:
  - `active` (anasayfa): yalnız Parça Bekliyor, Onarım Tamamlandı, Servise Giriş Yaptı, Elektronikçiye Verildi, Onay Bekliyor.
  - Arşivler: `delivered` (Teslim edildi), `warranty` (Garantiye Verildi), `returned` (İade Edildi), `expert` (Uzmana Sevk Edildi).
  - `waiting` (Parça Bekliyor) ve `done` (Onarım Tamamlandı) aynı kalır.
  - `unpaid` ve `paid` aynı. `agreed` yeni.
  - Durumun `kind` değeri `active | waiting | done | delivered | returned | warranty | expert` değerlerinden biri olur ve sunucu bunu ada göre atar.

Yeni ve değişen kurallar (core.js, hem sunucuda hem test modunda geçerli):

1. `history_save`: Aynı cihazda aynı durum ikinci kez eklenemez. Hata metni: "Bu durum bu cihaz için daha önce eklenmiş." Düzenlemede, işlemin kendisi hariç tutulur. Durumsuz not serbesttir.
2. `history_save`: `x.price` yalnızca durum "Onarım Tamamlandı" ise cihaz ücretine yazılır. Diğer durumlarda yok sayılır.
3. Yeni işlem `service_close({ id, invoice: 0|1, paid: 0|1, method, unpaid_kind, note, tech })`:
   - `paid=1` olduğunda `method` şunlardan biri olmalı: Kredi Kartı, Havale, Nakit, Mail Order. Sonuç: `payment='paid'`, `payment_type=method`, `payment_date=şimdi`.
   - `paid=0` ve `unpaid_kind='agreed'` → `payment='agreed'`, `payment_type='Anlaşmalı'`.
   - `unpaid_kind='free'` → `payment='free'`, `payment_type='Ücretsiz'`, `price=0`.
   - `unpaid_kind='later'` → `payment='unpaid'`, `payment_type=''`, `payment_note=note`.
   - `tech` zorunlu: teslim eden teknisyen.
   - "Teslim edildi" durumuyla bir işlem eklenir. Metni: "Teslim edildi." + ödeme özeti + (varsa) not.
   - Bu durum daha önce eklendiyse yeni işlem eklenmez; son işlem güncellenmez, sadece ödeme ve fatura bilgisi yazılır.
   - `notify kind:'status'`.
4. `device_delete` istemciden kaldırılır. Sunucuda da reddedilir: "Kayıt silme kapalı."
5. Teknisyen, durum ve aksesuar düzenleme menüleri kaldırıldı. Bu listeler veritabanından okunur, `list_save` ve `status_save` sunucuda reddedilir.

Yazıcı ayarları sunucuda tutulur, herkes ortak kullanır. Yeri: `settings.printers`.

```
{ a4:      { ip:'', port:9100, top:10, right:10, bottom:10, left:10, scale:100 },
  receipt: { ip:'', port:9100, top:0,  right:0,  bottom:0,  left:0,  scale:100, width_mm:55 } }
```

`settings_save`, `printers` anahtarını da kabul eder. Sayılar sınırlanır: boşluk 0–50 mm, ölçek 50–200.

## Yazdırma (yazdırma ajanı)

- `app/www/print.js` dosyası `window.PiriPrint` nesnesini verir:
  - `receiptHtml(dev, settings)` ve `a4Html(dev, settings)` tam bir HTML belgesi döndürür. Boşluk ve ölçek ayarları uygulanmıştır.
  - Fişin içeriği `ref/yazdir.php` kurallarıyla aynıdır.
    - Ücret yalnız Onarım Tamamlandı, Teslim edildi ve İade Edildi durumlarında gösterilir.
    - Anlaşmalı ve Ücretsiz için büyük çerçeveli uyarı basılır.
    - "Yapılan işlemler" bölümüne son işlemin metni yazılır. Teknisyen olarak son işlemi yapan yazılır.
    - Tel: 0(242) 519 36 78.
  - A4 çıktısı `ref/a4_yazdir.php` düzeniyle aynıdır, emojiler çıkarılır. Logo `img/logo2.png`. Alt bilgi PHP'deki adres ve e-postadır.
  - `print(kind, dev, settings)`:
    - Windows programında (`window.piriDesktop.print`) varsa, ayarda seçilen Windows yazıcısına sessiz yazdırır.
    - Yoksa ve yazıcı IP'si doluysa sunucuya `POST /api/print {kind, id}` gönderir.
    - O da yoksa tarayıcı yazdırma penceresini açar.
- Sunucu tarafı `server/printer.js`, `/api/print` uç noktasında çalışır:
  - Fiş: ESC/POS, kod sayfası PC857 Türkçe (`ESC t 13`), 32 karakterlik satır, kesme komutu. `IP:port` adresine ham TCP ile gönderilir.
  - A4: `pdfkit` ile PDF üretilir (Türkçe karakter için TTF gömülür) ve `IP:port` adresine ham TCP ile gönderilir. Bunu destekleyen yazıcıda çalışır. Desteklemiyorsa kullanıcıya açık bir hata metni gösterilir.
  - Zaman aşımı 8 saniyedir. Hata metinleri Türkçe ve somut olur: "Yazıcıya ulaşılamadı (192.168.1.50:9100). Yazıcı açık mı, IP doğru mu?"
  - `server.js` içinde sadece route eklenir. Bu bir satırlık değişiklik, sunucu ajanıyla çakışmasın diye ana oturum birleştirir.
- Windows programı (`windows/`):
  - Kurulu Node yerine programın içinde gelen `node.exe` ile `server.js` başlatılır. Ortam değişkenleri: `DB_PATH` (ayarlardan), `DATA_DIR=%APPDATA%/PiriServis/data`, `PORT=8091`. Pencere `http://127.0.0.1:8091` adresini açar.
  - Program kapanınca sunucu da kapanır. Tepsiye küçültülünce açık kalır.
  - Preload köprüsü:
    - Mevcut `notify` ve `onOpenDevice`
    - Ek olarak `getConfig()`, `setConfig({dbPath, printerA4, printerReceipt})`, `pickDbFile()` (dosya seçme penceresi), `listPrinters()`, `print({html, printer, silent:true, pageSize})`
  - Ayar dosyası: `%APPDATA%/PiriServis/config.json`. Yol değişince sunucu yeniden başlatılır.
  - NSIS kurulumu Windows güvenlik duvarında 8091 TCP portunu açar.
  - GitHub iş akışındaki Windows işi, Node 24 win-x64 zip'ini indirip `resources/node/` altına koyar.

## Arayüz (arayüz ajanı, app/www/index.html)

- **Renkler:** Eski programla aynı açık tema, Bootstrap 5 paleti.
  - Zemin #f8f9fa, kart #fff, kenar #dee2e6, yazı #212529, ikincil yazı #6c757d
  - Ana renk #0d6efd, başarı #198754, uyarı #ffc107, tehlike #dc3545, bilgi #0dcaf0
  - Durum etiketleri veritabanındaki Bootstrap rengini kullanır. Sarı (warning) ve açık mavi (info) etiketlerde yazı #000, diğerlerinde #fff.
  - Koyu tema ve görünüm menüsü kaldırılır.
  - Logo: açık zeminde `img/logo-light.png`. Fişte `img/logo2.png`.
  - Erişilebilirlik kazanımları korunur: hedef boyutları, odak çizgisi, etiket bağlantıları, pencere davranışı.
- **Menüden kalkanlar:** Raporlar, Teknisyenler, Servis durumları, Görünüm. Alt gezinme çubuğundaki Raporlar da kalkar.
- **Menüye eklenenler:**
  - "Sunucu ayarları"
    - Telefonda: sunucu adresi, ör. `192.168.1.199:8091`, ve bağlantı testi.
    - Windows programında ayrıca veritabanı dosya yolu: metin kutusu, "Gözat" düğmesi ve kaydet. Kaydedilince yerel sunucu yeniden başlar. Kısa bir açıklama eklenir: "Dükkandaki ortak dosya, ör. \\192.168.1.199\Piri\veritabani.db".
  - "Yazıcı ayarları": A4 yazıcı ve fiş yazıcısı için ayrı bölümler.
    - Her bölümde IP adresi, port, üst/sağ/alt/sol boşluk (mm) ve ölçek (%).
    - Windows programında ek olarak "Bu bilgisayardaki yazıcı" seçimi (`listPrinters`).
    - "Deneme çıktısı" düğmesi.
- **Anasayfa:**
  - Yalnız `active` filtresi gösterilir.
  - İstatistik kutuları: Servise giriş, Parça bekleyen, Onay bekleyen, Elektronikçide, Onarımı biten, Ödenmedi.
  - Altında arşiv düğmeleri: **Teslim edilenler**, **Garantiye gidenler**, **İade edilenler**, **Uzmana sevk edilenler**. Her biri kendi listesini açar. Listelerin üstünde arama kutusu ve barkod okuma düğmesi bulunur; arama yalnız o arşivin içinde yapılır.
- **Servis detay sayfası:**
  - Sil düğmesi kalkar.
  - Düğmeler sırasıyla: WhatsApp, Ara, Fiş, A4, Düzenle, Kopyala.
  - "İşlem ekle" düğmesinin yanına **"Servis sonlandır"** düğmesi gelir. Cihaz zaten teslim edildiyse gizlenir.
  - Servis sonlandır, adım adım bir penceredir. Önceki adıma dönülebilir, son adımda özet gösterilir.
    1. Fatura kesildi mi? Evet / Hayır
    2. Ödeme alındı mı?
       - Evet → ödeme yöntemi: Kredi Kartı, Havale, Nakit, Mail Order
       - Hayır → Anlaşmalı, Ücretsiz veya Sonra ödeyecek. Sonra ödeyecek seçilirse not kutusu açılır.
    3. Ürünü teslim eden: aktif teknisyenler veritabanından gelir.
    4. "Teslim edildi olarak kaydet" → `service_close`.
  - İşlem ekleme formu:
    - Bu cihazda kullanılmış durumlar listede görünmez.
    - Ücret alanı yalnız "Onarım Tamamlandı" seçiliyken açıktır, değilse kilitli görünür ve şu açıklama yazar: "Fiyat sadece Onarım Tamamlandı durumunda değiştirilebilir."
  - Ödeme kartında Anlaşmalı ve Ücretsiz gösterilir. Ödeme türü listesi: Nakit, Kredi Kartı, Havale, Mail Order, Anlaşmalı, Ücretsiz.
- Fiş ve A4 düğmeleri `PiriPrint.print('receipt'|'a4', dev, settings)` çağırır.
