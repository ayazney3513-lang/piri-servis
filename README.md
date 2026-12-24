# Piri Bilgisayar – Teknik Servis Takip

Dükkandaki herkesin aynı kayıtları **anlık** gördüğü teknik servis programı.

| Parça | Nerede çalışır |
|---|---|
| `server/` | VDS'te. Kayıtları saklar, değişiklikleri herkese anında iletir, her gün yedek alır. |
| `app/` | Android uygulaması (APK). |
| `windows/` | Windows programı (kurulum .exe). |

Her yüklemede GitHub üç dosyayı da derleyip **Releases** sayfasına koyar.

## VDS kurulumu
1. Releases sayfasından `PiriServis-Sunucu.zip` dosyasını VDS'e indirin ve çıkarın.
2. Windows: `KURULUM-Windows.bat` dosyasına çift tıklayın. Linux: `sudo bash kurulum/kurulum.sh`.
3. Ekranda yazan IP adresini uygulamaya girin.
