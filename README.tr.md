<p align="center">
  <img src="img/sf_logo.png" alt="Forge Sentinel logosu: altın, zeytin yeşili ve siyah renklerde şövalye miğferli bir kalkan" width="220">
</p>

# Forge Sentinel

**Ücretsiz, açık kaynak, kendi sunucunda çalışan Discord yönetimi**: web paneli olan bir moderasyon ve güvenlik botu. Survivor Forge topluluğu için geliştirildi, her sunucuda kullanılabilir.

[English](README.md) · [Kurulum rehberi](docs/tr/kurulum.md) · [Moderatör rehberi](docs/tr/moderator-rehberi.md) · [Mimari](ARCHITECTURE.md) · [Güvenlik](SECURITY.md) · [Gizlilik](PRIVACY.md)

<p align="center">
  <b>Resmî Topluluğumuza Katılın</b>
  <br>
  <i>Built by Survivors, for Survivors.</i>
</p>

<p align="center">
  <a href="https://discord.gg/64E36QMmmN">
    <img src="https://img.shields.io/badge/Discord-Survivor%20Forge-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Survivor Forge Discord topluluğuna katılın">
  </a>
</p>

Forge Sentinel **tek bir Node.js süreci** (bot, API, zamanlayıcı ve panel) ve **PostgreSQL** ile çalışır. Redis yok, ücretli servis yok, telemetri yok, premium üyelik yok. [Apache 2.0](LICENSE) lisanslıdır.

> **Durum: 1.0.0 sürüm adayı.** Aşağıdaki her şey uygulanmış ve **simüle edilmiş bir Discord** (`@forge/fake-discord`) ile gerçek PostgreSQL 18'e karşı otomatik testlerle doğrulanmıştır. Bot kimlik bilgileri gerektiği için **henüz gerçek Discord API'si ile çalıştırılmamıştır.** İlk canlı çalıştırma için kontrol listesi: [docs/MANUAL_ACCEPTANCE.md](docs/MANUAL_ACCEPTANCE.md).

## Neler yapar

**Sunucu kurulumu**: Kanalları, rolleri, izinleri, forum etiketlerini, karşılama akışını, AutoMod kurallarını, panelleri ve modül ayarlarını bir şablondan oluşturur veya günceller. Tam önizleme gösterir, var olanı yeniden kullanır, sen işaretlemedikçe hiçbir şeyi silmez, önce yedek alır ve hız sınırlarına uyar. İki dilli **Survivor Forge** şablonunun tamamı dahildir (8 kategori, 35 kanal, 17 rol).

**Güvenlik**
- **Baskın koruması**: katılım dalgası puanlaması ve alarm seviyesi. Yeni üyeleri doğrulamaya veya karantinaya gönderir; üyeleri asla otomatik yasaklamaz.
- **Yıkım koruması**: denetim kaydını okur, hesap başına sınırlar uygular, tehlikeli izin vermelerini geri alır ve sorumlu hesabın rollerini kaldırır.
- **Dolandırıcılık koruması**: çevrimdışı bağlantı analizi (taklitler, punycode, marka yemi, kısaltıcılar, listeler). Bağlantıları asla açmaz.
- **AutoMod**: flood, tekrar, büyük harf, emoji, etiketleme, davet, bağlantı ve kelime filtreleri, ayrıca Discord'un kendi AutoMod kurallarıyla eşitleme.
- **Kilitleme**: izinlerin birebir anlık görüntüsünü alır, çakışmaları dikkate alarak geri yükler.
- Hepsi için **gözlem modu**; inceleme akışı ve toplu işlemlerle olay yönetimi.

**Moderasyon**
- Uyarı, zaman aşımı, atma, yasaklama (süreli dahil), yasak kaldırma, notlar, takma adlar, süreli roller, toplu silme, yavaş mod, kanal kilitleme.
- Kanıt dosyalı vakalar, kademeli uyarı cezaları, herkese açık itiraz sayfalı yasak itirazları, moderatör istatistikleri, denetim kaydı.

**Topluluk**
- Görsel kartlı karşılama, veda ve özel mesajlar.
- Yalnızca güvenli rolleri dağıtan rol panelleri (buton, menü, tepki), otomatik roller ve rol grupları.
- Doğrulama: kurallar butonu, risk işaretleri, erişilebilir metin sorusu, yetkili incelemesi.
- Destek talepleri: formlar, üstlenme, öncelik, HTML dökümler, puanlama, otomatik kapanma.
- Öneriler: oylar, tartışma başlıkları, forum etiketleri. Sezonlu seviye ve XP sistemi, doğum günleri, anketler. Çekilişler (güvenli çekim, yeniden çekme) ve etkinlikler.

**Otomasyon**
- Canlı önizlemeli embed oluşturucu; paylaşılmış mesajları sonradan düzenleyebilirsin.
- Özel eğik çizgi komutları ve metin tetikleyicileri.
- Zamanlanmış ve tekrarlayan mesajlar.
- Otomasyon oluşturucu (tetikleyici → koşullar → işlemler; deneme çalıştırması ve döngü koruması ile).
- İmzalı webhook veya düzenli kontrol ile GitHub sürümleri, issue'lar ve pull request'ler.

**Yönetim**
- CSV dışa aktarımlı istatistikler.
- Doğrulama, önizleme ve seçmeli geri yükleme destekli ayar yedekleri.
- Sistem durumu (bot, gateway, veritabanı, görevler, hız sınırları, sunucu makinesi).
- Sürüm geçmişli ayarlar ve veri saklama süreleri.

**Panel**
- Discord ile giriş (yalnızca `identify` izni).
- Kurucu, Yönetici, Geliştirici ve Moderatör hazır setleriyle rol tabanlı erişim.
- Açık ve koyu tema, İngilizce ve Türkçe (otomatik algılama), komut paleti, canlı güncellemeler, telefon boyutuna kadar uyumlu tasarım.
- Temel sayfalar iki temada da axe ile WCAG 2.1 AA'ya göre denetlendi.

**Dahil olmayanlar:**
- **Nexus Mods bildirimleri.** Nexus Mods API'sini kayıtlı uygulamalara veya kişisel API anahtarıyla sunar ve bu proje web sitelerinden veri kazımaz. Bir uygulama anahtarı olduğunda resmî API ile eklenebilir.
- **Varsayılan oltalama listesinin güncelliği.** Varsayılan oltalama alan adı listesi (`nikolaischunk/discord-phishing-links`, MIT) seyrek güncelleniyor; bu yüzden asıl işi sezgisel kontroller ve senin engelleme listen yapar.

## Yerelde dene (Discord hesabı gerekmez)

Node.js 24 gerekir.

```bash
npm ci
npm run build -w @forge/web
npm run sandbox          # paneli simüle Discord ile http://localhost:3000 adresinde sunar
```

Sandbox; gerçek sunucuyu, gerçek paneli ve gömülü PostgreSQL'i simüle edilmiş bir Discord'a karşı çalıştırır ve seni "sandbox-owner" olarak giriş yaptırır. discord.com'a hiçbir bağlantı kurulmaz.

Seçenekler:
- Açıkça işaretlenmiş sahte sohbet etkinliği için `--simulate` ekle (`npm run sandbox -- --simulate`).
- Örnek istatistikler için `SANDBOX_DEMO_STATS=1` ayarla.

## Gerçek kurulum

1. Discord uygulamasını ve botu oluştur: [docs/discord-setup.md](docs/discord-setup.md).
2. Sunucuna Docker Compose ile kur: [docs/tr/kurulum.md](docs/tr/kurulum.md) (Debian 13, Cloudflare Tunnel, Restic ile yedekleme).
3. Giriş yap, botu davet et ve sunucu kurulumunu çalıştır: [docs/builder-guide.md](docs/builder-guide.md).

## Geliştirme

```bash
npm ci
npm run check            # lint, tip kontrolü, çeviriler, testler, derleme
npm run test:e2e         # sandbox'a karşı Playwright + axe (önce web uygulamasını derle)
```

Yeni bir arayüz metni eklediğinde Türkçesini `apps/web/src/lib/tr.ts` dosyasına ekle; `npm run i18n:check` eksikleri listeler. Ayrıntılar: [CONTRIBUTING.md](CONTRIBUTING.md).

## Lisans

Apache Lisansı 2.0. Bkz. [LICENSE](LICENSE).
