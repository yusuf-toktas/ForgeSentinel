# Debian 13 host checklist

Your server already runs Docker, Cloudflare Tunnel and Restic next to other services. This page lists what Forge Sentinel expects from the host so it does not disturb them.

## Software

```bash
docker version            # Docker Engine 25 or newer
docker compose version    # Compose v2 plugin
git --version             # for updates (deploy/update.sh)
```

If Docker is missing, install Docker Engine from Docker's official Debian repository (packages `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`, `docker-compose-plugin`), following Docker's documentation for Debian.

## Resources

- **Memory**: the Compose file caps each container at 512 MB. Idle use was measured at about 140 MB in total (without a Discord connection). With about 8 GB on the host shared with Nextcloud and Jellyfin, this leaves plenty of room.
- **CPU**: the app may use up to 1.5 cores in bursts (for example while the server builder runs). Database backups run with low CPU and I/O priority (`Nice=10`, idle I/O class).
- **Disk**: the image is about 500 MB. The database starts at a few MB; evidence files and transcripts grow with use and live in `/srv/appdata/forgesentinel`. Dumps go to the 1 TB data disk.

## Network

- No inbound ports are needed: Cloudflare Tunnel connects outward.
- The app publishes only `127.0.0.1:3100`; PostgreSQL publishes nothing.
- Outbound HTTPS is needed to Discord, GitHub (if you use integrations) and the phishing feed (`raw.githubusercontent.com` by default).

If you use a host firewall (nftables or ufw), keep its default deny for inbound traffic. Docker manages its own rules for the published loopback port.

## Time and updates

- Keep the clock in sync (`timedatectl status` should show "System clock synchronized: yes"). Session expiry, scheduled jobs and Discord rate limits rely on it.
- Security updates for the host (`unattended-upgrades`) are recommended. Forge Sentinel itself is updated with `deploy/update.sh`.

## Users and permissions

- The containers run as non-root users: the app as uid 10001, PostgreSQL as uid 70. The data directories must be owned accordingly (see [self-hosting.md](self-hosting.md#1-prepare-the-host)).
- Keep `/srv/compose/forgesentinel/.env` at mode 600, owned by root.
- Only administrators should be in the `docker` group, since it is equivalent to root.

## Logs

Docker rotates container logs (app: 5 × 10 MB, database: 3 × 10 MB). Application logs are JSON lines with secrets redacted.
