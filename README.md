# Piri Bilgisayar – Teknik Servis Takip

İki parçadan oluşur:

| Klasör | Ne işe yarar |
|---|---|
| `server/` | VDS'e yüklenecek dosyalar (`api.php` + `index.html`). Veriler `server/data/servis.db` içinde tutulur. |
| `app/` | Android uygulaması (APK). GitHub'a her yüklemede otomatik derlenir. |

## 1) VDS kurulumu

### Windows VDS (XAMPP ile)
1. https://www.apachefriends.org adresinden XAMPP'ı kurun, Apache'yi başlatın.
2. `C:\xampp\php\php.ini` dosyasında `;extension=pdo_sqlite` satırının başındaki `;` işaretini silin ve Apache'yi yeniden başlatın.
3. `server` klasörünün içindekileri `C:\xampp\htdocs\servis\` klasörüne kopyalayın.
4. Windows Güvenlik Duvarı'nda 80 numaralı porta gelen bağlantılara izin verin.
5. Tarayıcıda `http://VDS-IP/servis/` adresini açın. İlk açılışta yönetici hesabınızı oluşturun.

### Linux VDS (Ubuntu/Debian)
```bash
sudo apt update && sudo apt install -y apache2 php libapache2-mod-php php-sqlite3
sudo mkdir -p /var/www/html/servis
# server/ içindekileri /var/www/html/servis/ klasörüne yükleyin, ardından:
sudo chown -R www-data:www-data /var/www/html/servis
sudo a2enmod rewrite && sudo sed -i 's/AllowOverride None/AllowOverride All/' /etc/apache2/apache2.conf && sudo systemctl restart apache2
```
Tarayıcıda `http://VDS-IP/servis/` adresini açın.

> `data/` klasörü otomatik oluşur ve içindeki `.htaccess` dosyası veritabanının dışarıdan indirilmesini engeller.
> Yedek almak için: uygulamada Menü › Veritabanı Yedeği İndir.

## 2) Telefona kurulum
1. GitHub'da bu deponun **Releases** bölümünden en son `PiriServis.apk` dosyasını telefona indirin.
2. Telefonda "Bilinmeyen kaynaklardan yüklemeye izin ver" seçeneğini açıp kurun.
3. Uygulama ilk açıldığında sunucu adresini girin, örneğin `http://VDS-IP/servis`.

Yeni sürüm derlendiğinde APK'yı aynı şekilde indirip kurun. Eski sürümün üzerine yüklenir ve verileriniz kaybolmaz.

## Bilgisayardan kullanım
Herhangi bir tarayıcıda `http://VDS-IP/servis/` adresini açmanız yeterli. Aynı panel aynı verilerle açılır.
