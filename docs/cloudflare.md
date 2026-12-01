# Cloudflare Tunnel and Zero Trust (Access)

Forge Sentinel needs no open ports on your router. Cloudflare Tunnel carries HTTPS traffic to the app, which listens only on `127.0.0.1:3100` on the server.

## Tunnel

### If `cloudflared` runs on the host (system service)

In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels →** your tunnel **→ Public Hostname → Add**:

- Subdomain `forge`, domain `yusuftoktas.com.tr`
- Service type **HTTP**, URL `localhost:3100`

For a locally managed tunnel (`config.yml`), add an ingress rule above the catch-all:

```yaml
ingress:
  - hostname: forge.yusuftoktas.com.tr
    service: http://127.0.0.1:3100
  - service: http_status:404
```

### If `cloudflared` runs in Docker

A container on a bridge network cannot reach the host's `127.0.0.1`. Either:
- run `cloudflared` with `network_mode: host` and use `http://127.0.0.1:3100`; or
- attach `cloudflared` to the Compose network `forgesentinel_edge` and use `http://app:3000`.

### Checks

- WebSockets must stay enabled (Cloudflare dashboard → your domain → Network → WebSockets; on by default). The dashboard's live updates use `/api/ws`.
- `TRUST_PROXY=1` (the Compose default) makes the app read the visitor's IP from the header `cloudflared` adds. This is safe because only local processes can reach the port.
- `PUBLIC_URL` must be exactly `https://forge.yusuftoktas.com.tr`.

## Zero Trust Access (optional extra layer)

The app's own Discord sign-in and permissions always apply. Access adds a second gate in front of the staff dashboard.

**Banned members must still reach the appeal page**, and GitHub must reach the webhook endpoint, so a few paths must bypass Access.

### 1. Main application (staff)

**Zero Trust → Access → Applications → Add an application → Self-hosted**:
- Application domain: `forge.yusuftoktas.com.tr`
- Policy: **Allow**, including your staff (emails, a GitHub organization, or another identity provider).
- After saving, copy the application's **Audience (AUD) tag**.

### 2. Bypass application (public paths)

Add a second self-hosted application for the same hostname with these paths, and a policy with action **Bypass** and include **Everyone**:

```
/appeal/*
/login
/assets/*
/theme-init.js
/favicon.svg
/robots.txt
/api/auth/*
/api/appeals/*
/api/webhooks/github/*
/healthz
/readyz
```

The more specific path wins, so everything else stays behind the staff policy.

### 3. Let the app verify Access tokens

In `/srv/compose/forgesentinel/.env`:

```
CF_ACCESS_TEAM_DOMAIN=<your-team>.cloudflareaccess.com
CF_ACCESS_AUD=<Audience tag from step 1>
```

Then run `sudo docker compose up -d app`.

The app then rejects requests without a valid Access token, except on the public paths above, which it recognizes by itself. Requests that bypass Cloudflare cannot skip the check.

If you set these variables but Access is not configured, staff requests fail with "Cloudflare Access authentication required". Remove the variables to turn the check off.
