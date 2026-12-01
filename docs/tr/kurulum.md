# Kurulum rehberi (Debian 13 + Docker Compose + Cloudflare Tunnel)

Bu rehber Forge Sentinel'i Docker, Cloudflare Tunnel ve Restic çalışan mevcut Debian 13 sunucuna, proje dokümanındaki dizin düzeniyle kurar. İnternete hiçbir port açılmaz; erişim yalnızca Cloudflare Tunnel üzerinden olur. Ayrıntılı İngilizce sürüm: [../self-hosting.md](../self-hosting.md).

| Dizin | İçerik | Sahibi |
|---|---|---|
| `/srv/compose/forgesentinel` | `compose.yaml`, `.env` (gizli bilgiler), betikler, `src/` (kaynak kod) | root, `.env` izni 600 |
| `/srv/databases/forgesentinel` | PostgreSQL 18 verisi (SSD) | uid 70, izin 700 |
| `/srv/appdata/forgesentinel` | Yüklemeler, vaka kanıtları, talep dökümleri | uid 10001 |
| `/DATA/AppData/ForgeSentinel/backups` | Restic için doğrulanmış veritabanı dökümleri | root |

**Kaynak kullanımı:** Her konteyner 512 MB RAM ile sınırlıdır. Discord bağlantısı olmadan boşta ölçülen kullanım: uygulama yaklaşık 90 MB, PostgreSQL yaklaşık 50 MB. Gerçek bot bağlantısıyla üye sayısına göre artar.

## 1. Discord uygulaması

1. <https://discord.com/developers/applications> → **New Application**.
2. **Bot** sayfası:
   - **Reset Token**, değeri `DISCORD_TOKEN` olarak kaydet.
   - **Public Bot**'u kapat.
   - **Server Members Intent** ve **Message Content Intent**'i aç.
3. **OAuth2** sayfası:
   - **Client ID** → `DISCORD_CLIENT_ID`.
   - **Reset Secret** → `DISCORD_CLIENT_SECRET`.
   - **Redirects** kısmına `https://forge.yusuftoktas.com.tr/api/auth/callback` ekle.

Bot, Yönetici (Administrator) izni olmadan çalışır. İzinlerin tam listesi: [../discord-setup.md](../discord-setup.md).

## 2. Dizinler

```bash
sudo install -d -m 755 /srv/compose/forgesentinel
sudo install -d -o 70 -g 70 -m 700 /srv/databases/forgesentinel
sudo install -d -o 10001 -g 10001 -m 750 /srv/appdata/forgesentinel
sudo install -d -m 755 /DATA/AppData/ForgeSentinel/backups
```

## 3. Kaynak kod ve dosyalar

```bash
cd /srv/compose/forgesentinel
sudo git clone <depo-adresi> src        # veya proje klasörünü ./src olarak kopyala
sudo cp src/deploy/compose.yaml src/deploy/*.sh .
sudo chmod 750 ./*.sh
sudo install -m 600 src/deploy/.env.example .env
```

## 4. `.env` dosyası

- `PUBLIC_URL=https://forge.yusuftoktas.com.tr`
- `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`
- `SESSION_SECRET`: `openssl rand -hex 32`
- `POSTGRES_PASSWORD`: `openssl rand -hex 24` (yalnızca harf ve rakam)

Discord bilgileri eksikse veya adres https değilse uygulama üretim modunda başlamayı reddeder; bu bilinçli bir güvenlik önlemidir.

## 5. Derleme ve başlatma

```bash
sudo docker compose build
sudo docker compose up -d
sudo docker compose ps          # iki servis de "healthy" olmalı
sudo docker compose logs -f app
```

Uygulama yalnızca `127.0.0.1:3100` adresini dinler; veritabanının dışarıya açık portu yoktur.

## 6. Cloudflare Tunnel

Zero Trust → Networks → Tunnels → tünelin → **Public Hostname**:
- `forge.yusuftoktas.com.tr`
- Servis: **HTTP** → `localhost:3100`

cloudflared Docker içinde çalışıyorsa `network_mode: host` kullan veya cloudflared'i `forgesentinel_edge` ağına bağlayıp `http://app:3000` adresini ver.

**İsteğe bağlı Zero Trust (Access):**
1. Personel için bir **Allow** uygulaması oluştur.
2. Herkese açık yollar için ayrı bir **Bypass** uygulaması ekle: itiraz sayfası, giriş, statik dosyalar, GitHub webhook'ları, sağlık kontrolleri.
3. `CF_ACCESS_TEAM_DOMAIN` ve `CF_ACCESS_AUD` değerlerini `.env`'ye yaz.

Yolların tam listesi: [../cloudflare.md](../cloudflare.md). Yasaklanan üyelerin itiraz edebilmesi için bypass gereklidir.

## 7. İlk giriş

1. Adresi aç ve Discord ile giriş yap. Sunucu sahibi otomatik olarak tam yetkilidir (Kurucu).
2. **Add the bot to a server** ile botu ekle.
3. Bot rolünü, dağıtacağı rollerin ve Unverified/Quarantine rollerinin üstüne taşı.
4. **Sunucu kurulumu** sayfasında Survivor Forge şablonunu önizle ve uygula.
5. **Roller ve izinler → Panel erişimi** bölümünden Yönetici, Geliştirici ve Moderatör rollerini bağla.
6. Baskın korumasını birkaç gün gözlem modunda tut, olayları incele, sonra koruma moduna geç.

## 8. Yedekleme

```bash
sudo cp src/deploy/systemd/forgesentinel-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now forgesentinel-backup.timer   # her gün 03:30
sudo systemctl start forgesentinel-backup.service        # hemen bir yedek al
```

Mevcut Restic görevine `/DATA/AppData/ForgeSentinel/backups` ve `/srv/appdata/forgesentinel` dizinlerini ekle. **`/srv/databases/forgesentinel` dizinini hariç tut**: çalışan PostgreSQL dosyalarının kopyası kullanılabilir bir yedek değildir; yedek, döküm dosyasıdır.

Canlı veritabanına dokunmadan bir dökümü test etmek için:

```bash
sudo ./verify-backup.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<zaman>.dump
```

## 9. Güncelleme ve geri dönüş

```bash
sudo ./update.sh v1.1.0
```

Betik:
1. Önce doğrulanmış bir yedek alır.
2. Sürümü çeker.
3. Yeni imajı derler ve başlatır.
4. Sağlık kontrolünü bekler.

Yeni sürüm sağlıklı hâle gelmezse önceki imaj otomatik olarak yeniden başlatılır.

Elle geri dönüş:
- **Veritabanı şeması değişmediyse:** `.env` içindeki `FORGE_IMAGE` değerini önceki sürüme çevir ve `sudo docker compose up -d app` çalıştır.
- **Yeni sürüm migration çalıştırdıysa:** güncellemeden önce alınan dökümü `sudo ./restore.sh <döküm> --yes` ile geri yükle. Bu işlem yıkıcıdır; önce güvenlik yedeği alır.

## 10. İzleme

- `docker compose ps`: Docker sağlık kontrolleri.
- Paneldeki **Sistem durumu** sayfası: bot, gateway gecikmesi, veritabanı, görev kuyruğu, hız sınırları, disk ve yedekler.

Sorun giderme: [../troubleshooting.md](../troubleshooting.md). İlk canlı çalıştırma kontrol listesi: [../MANUAL_ACCEPTANCE.md](../MANUAL_ACCEPTANCE.md).
