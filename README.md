# Piri Bilgisayar – Teknik Servis Takip (Android)

Telefonda tek başına çalışan teknik servis takip uygulaması. Sunucu veya internet gerekmez, tüm kayıtlar telefonda saklanır.

## Kurulum
1. Bu deponun **Releases** sayfasından en son `PiriServis.apk` dosyasını telefona indirin.
2. "Bilinmeyen kaynaklardan yüklemeye izin ver" seçeneğini açıp kurun.

Yeni sürümler eski sürümün üzerine kurulur, kayıtlar silinmez.

## Yedekleme
Menü › **Yedek Al ve Gönder** ile bir `.json` dosyası oluşur. Bu dosyayı WhatsApp'ta kendinize veya Google Drive'a gönderin.
Yeni bir telefona geçerken uygulamayı kurun, ilk açılışta **Yedekten Geri Yükle** seçeneğine dokunun.

## Geliştirme
Uygulama kodu `app/www/index.html` dosyasındadır. `main` dalına her yüklemede GitHub Actions APK'yı derleyip yeni bir sürüm yayınlar.
