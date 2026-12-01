# Self-hosting with Docker Compose

This guide installs Forge Sentinel on a Debian 13 server that already runs Docker, Cloudflare Tunnel and Restic, using the directory layout from the project brief. Nothing is exposed to the internet except through Cloudflare Tunnel.

| Path | Contents | Owner |
|---|---|---|
| `/srv/compose/forgesentinel` | `compose.yaml`, `.env` (secrets), scripts, `src/` (source checkout) | root, `.env` mode 600 |
| `/srv/databases/forgesentinel` | PostgreSQL 18 data (on the SSD) | uid 70, mode 700 |
| `/srv/appdata/forgesentinel` | Uploads, case evidence, ticket transcripts | uid 10001 |
| `/DATA/AppData/ForgeSentinel/backups` | Verified database dumps for Restic, `backup-status.json` | root |

**Resources.** The stack is capped at 512 MB RAM per container. Measured idle use, without a Discord connection: app about 90 MB, PostgreSQL about 50 MB (see [PERFORMANCE.md](PERFORMANCE.md)). Expect more with a connected bot and large member lists.

## 1. Prepare the host

See [debian.md](debian.md) for the host checklist. Then create the directories:

```bash
sudo install -d -m 755 /srv/compose/forgesentinel
sudo install -d -o 70 -g 70 -m 700 /srv/databases/forgesentinel
sudo install -d -o 10001 -g 10001 -m 750 /srv/appdata/forgesentinel
sudo install -d -m 755 /DATA/AppData/ForgeSentinel/backups
```

## 2. Get the source and the deployment files

```bash
cd /srv/compose/forgesentinel
sudo git clone <repository-url> src          # or copy the project folder to ./src
sudo cp src/deploy/compose.yaml src/deploy/*.sh .
sudo chmod 750 ./*.sh
sudo install -m 600 src/deploy/.env.example .env
```

## 3. Configure `.env`

Edit `/srv/compose/forgesentinel/.env`:

- `PUBLIC_URL=https://forge.yusuftoktas.com.tr`
- `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`: see [discord-setup.md](discord-setup.md).
- `SESSION_SECRET`: `openssl rand -hex 32`.
- `POSTGRES_PASSWORD`: `openssl rand -hex 24` (letters and digits only).
- Optional settings are documented in the file itself (Cloudflare Access, GitHub token, rate limits, port).

In production the app refuses to start if the Discord credentials are missing or `PUBLIC_URL` is not https.

## 4. Build and start

```bash
cd /srv/compose/forgesentinel
sudo docker compose build          # builds forgesentinel:local from ./src
sudo docker compose up -d
sudo docker compose ps             # both services should become "healthy"
sudo docker compose logs -f app    # migrations run automatically on start
```

The app listens on `127.0.0.1:3100` (change it with `FORGE_PORT`). The database has no published port.

## 5. Connect Cloudflare Tunnel

Point the hostname `forge.yusuftoktas.com.tr` at `http://localhost:3100`. Optionally protect the dashboard with Cloudflare Access. Details: [cloudflare.md](cloudflare.md).

## 6. First sign-in

1. Open `https://forge.yusuftoktas.com.tr` and sign in with Discord.
2. Use **Add the bot to a server**. The server owner automatically has full (Founder) access.
3. Move the bot role into place ([discord-setup.md](discord-setup.md#5-role-position)).
4. Open **Server builder**, preview the Survivor Forge template and apply it ([builder-guide.md](builder-guide.md)).
5. Under **Roles & permissions → Dashboard access**, bind your Administrator, Developer and Moderator roles.
6. Leave anti-raid in observe mode for a few days, review **Security incidents**, then switch to protective mode.

## 7. Backups

Configuration backups (structure and settings) are taken automatically inside the app; see [backup-restore.md](backup-restore.md). For the full database:

```bash
sudo cp src/deploy/systemd/forgesentinel-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now forgesentinel-backup.timer   # daily at 03:30
sudo systemctl start forgesentinel-backup.service        # run one now
cat /DATA/AppData/ForgeSentinel/backups/backup-status.json
```

Add `/DATA/AppData/ForgeSentinel/backups` and `/srv/appdata/forgesentinel` to your existing Restic job. **Exclude `/srv/databases/forgesentinel`**: copying live PostgreSQL files does not give a usable backup; the dumps do.

To test a dump without touching the live database:

```bash
sudo ./verify-backup.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp>.dump
```

## 8. Updating

```bash
cd /srv/compose/forgesentinel
sudo ./update.sh v1.1.0      # a git tag or commit in ./src
```

The script:
1. Takes a verified database dump.
2. Checks out the version.
3. Builds the image `forgesentinel:v1.1.0` and starts it.
4. Waits for the health check.

If the new version does not become healthy, it starts the previous image again automatically.

## 9. Rolling back

- **Same database schema** (no new migrations): set the previous image and restart.

  ```bash
  sudo sed -i 's|^FORGE_IMAGE=.*|FORGE_IMAGE=forgesentinel:v1.0.0|' .env
  sudo docker compose up -d app
  ```

- **New migrations already ran** (migrations only move forward): restore the dump taken by `update.sh` before the update, then start the previous image.

  ```bash
  sudo sed -i 's|^FORGE_IMAGE=.*|FORGE_IMAGE=forgesentinel:v1.0.0|' .env
  sudo ./restore.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp-before-update>.dump --yes
  ```

  `restore.sh` takes a safety dump first, stops the app, replaces the database and starts the app again.

## 10. Monitoring

- `docker compose ps` shows the health of both containers (Docker health checks).
- The dashboard's **System health** page shows the bot, gateway latency, database, job queue, rate limits, errors, host load, disk, backups and integrations.
- `docker compose logs --tail 200 app` for logs (JSON, rotated by Docker at 5 × 10 MB).

## Uninstalling

```bash
cd /srv/compose/forgesentinel && sudo docker compose down
```

Your data stays in the three data directories until you delete them.
