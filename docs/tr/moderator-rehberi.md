# Moderatör rehberi

Forge Sentinel her moderasyon işlemini moderatör, üye, neden ve zamanla birlikte bir **vaka** olarak kaydeder. Discord'daki eğik çizgi komutlarıyla ve panelden yapılan işlemler aynı yerde toplanır.

## Eğik çizgi komutları

| Komut | Ne yapar |
|---|---|
| `/warn` | Üyeyi uyarır; yöneticilerin belirlediği kademeli ceza adımları (örneğin 3 uyarıda zaman aşımı) otomatik uygulanır |
| `/warnings` | Üyenin aktif uyarılarını gösterir |
| `/unwarn` | Bir uyarıyı kaldırır (artık kademeli cezaya sayılmaz) |
| `/timeout`, `/untimeout` | Zaman aşımı uygular (en fazla 28 gün) veya kaldırır |
| `/kick` | Üyeyi atar |
| `/ban`, `/unban` | Yasaklar (istersen süreli; süre dolunca yasak otomatik kalkar, yeniden başlatmadan etkilenmez) veya yasağı kaldırır |
| `/note` | Yalnızca yetkililerin görebileceği özel not ekler |
| `/history` | Üyenin ceza geçmişi |
| `/case` | Bir vakayı gösterir veya nedenini düzenler |
| `/nick` | Takma adı değiştirir veya sıfırlar |
| `/role` | Rol ekler veya kaldırır, istersen süreli |
| `/purge` | Son mesajları siler (en fazla 100; üyeye, metne veya botlara göre filtrelenebilir) |
| `/slowmode` | Kanala yavaş mod uygular |
| `/lock`, `/unlock` | Tek bir kanalı kilitler veya açar |
| `/modstats` | Moderatör istatistikleri |
| `/ticket close`, `claim`, `add`, `remove` | Bulunduğun destek talebini yönetir |
| `/suggestion` | Bir önerinin durumunu günceller |

Süreler `30m`, `2h`, `7d` veya `2h30m` gibi birleşik yazılabilir.

Yalnızca en yüksek rolü seninkinden düşük olan üyelere ve Discord'da sahip olduğun izinlerle işlem yapabilirsin. Forge Sentinel ikisini de kontrol eder.

## Panel

- **Üyeler**: ad veya ID ile ara. Üye sayfasında hesap yaşı, roller, risk işaretleri, vaka geçmişi, seviye ve doğrulama durumu görünür; uyarı, zaman aşımı, atma, yasaklama, not ve karantina butonları vardır.
- **Vakalar**: tür, durum veya üyeye göre filtrele. Vaka sayfasına 8 MB'a kadar ekran görüntüsü (PNG, JPEG, GIF, WEBP), PDF veya metin dosyası ya da bağlantı ekleyebilirsin. Kanıtları yalnızca yetkililer görür.
- **Uyarılar** ve **Yasaklar**: aktif uyarılar ve yasak listesi, hızlı yasak kaldırma ile.
- **İtirazlar**: yasaklanan üyeler, yasak mesajlarındaki bağlantıdan itiraz eder. Cevapları oku, not ekle, kabul et (yasak kalkar) veya reddet.
- **Güvenlik olayları**: korumaların tespit ettiklerini incele:
  - gördüm, çözüldü veya yanlış alarm olarak işaretle;
  - bir baskındaki üyelere toplu işlem uygula: doğrulamaya gönder, karantinaya al, serbest bırak, at veya yasakla (atma ve yasaklama Discord ile yeniden onay ister).
- **Talepler**: sorumlu olduğun kategorilerin talepleri; üstlen, öncelik ver, üye ekle, nedenle kapat, dökümleri oku.

## İyi uygulamalar

- Her zaman bir neden yaz; özel mesajlar açıksa üye nedeni görür.
- Üyeye gitmemesi gereken bilgiler için not kullan.
- Baskın sırasında zaman aşımı ve karantinayı tercih et: geri alınabilirler.
- Yetkili hesapları veya izinlerle ilgili her durumu bir yöneticiye ilet.
