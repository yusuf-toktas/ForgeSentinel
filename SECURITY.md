# Security policy

## Reporting a vulnerability

Please report security problems **privately**:

- On GitHub, use **Security → Report a vulnerability** (private vulnerability reporting) on the project repository.
- Or open a private ticket on the Survivor Forge Discord server and ask for a maintainer.

Include what you found, how to reproduce it and the impact you expect. Please give us reasonable time to fix it before you disclose it publicly. Do not test against servers you do not own: use the local sandbox (`npm run sandbox`), which simulates Discord.

## Supported versions

Security fixes go into the latest release. Self-hosters should update with `deploy/update.sh` (see [docs/self-hosting.md](docs/self-hosting.md)).

## Security model in short

**Sign-in and sessions**
- Discord OAuth2 with `state` and PKCE (S256).
- Scope `identify` only; the Discord access token is revoked immediately after the user is read.
- Server-side sessions: only a SHA-256 of the session token is stored.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` behind HTTPS. Idle and absolute expiry; "sign out everywhere".

**Requests**
- CSRF: synchronizer token on every state-changing request, plus an Origin/Referer check. The live WebSocket checks the Origin too.
- Re-authentication: these require a Discord sign-in from the last 10 minutes (`REAUTH_MINUTES`):
  - changes to the access policy, anti-nuke, privacy and backup settings;
  - restores and deletions in the server builder;
  - bans and kicks from an incident;
  - resetting all XP, and deleting a member's data.

**Authorization**, two layers:
1. Dashboard permissions bound to Discord roles (Founder, Administrator, Developer, Moderator presets, or custom).
2. Discord parity: the acting member must hold the matching Discord permission and outrank the target, and the bot's own role position is respected.

Servers you cannot access return 404, not 403.

**Safe roles**: panels, automatic roles, rewards, verification, automations and custom commands can only hand out roles without dangerous permissions, not managed by an integration, and below the bot. This is checked when saved and again on every use, including forged component IDs.

**Multi-tenancy**: every query is scoped to one Discord server; tests check that one server cannot read or change another's data.

**Automatic protection** never bans by default. Responses are reversible: quarantine with a role snapshot, timeouts, paused invites, lockdowns with a permission snapshot. Observe mode lets you tune before acting.

**Links are never opened.** Anti-scam analysis is purely lexical. Outbound HTTP goes only to fixed hosts (Discord, GitHub API, configured feed URLs) through a guarded client with size and time limits and no redirects to other hosts.

**Uploads**
- File type is detected from content, not from the file name.
- Evidence and transcripts are served with `Content-Security-Policy: sandbox` and `nosniff`.
- Files are only visible to staff of the same server.

**Secrets**
- Read only from the environment and never logged (log redaction).
- GitHub webhook secrets are encrypted at rest (AES-256-GCM, key derived from `SESSION_SECRET`).
- Incoming webhooks are verified with HMAC-SHA256.

**Browser hardening**: strict CSP (no inline scripts), HSTS behind HTTPS, `frame-ancestors 'none'`, a strict referrer policy.

**Rate limits**: per-IP API budget (`API_RATE_LIMIT_PER_MINUTE`) and tighter limits on sign-in, appeals, tests and uploads. Discord's rate limits are respected by one shared REST queue.

**Containers**
- Non-root, read-only root filesystem, all Linux capabilities dropped, `no-new-privileges`, memory and process limits.
- The database is only on an internal network.
- The app port is bound to `127.0.0.1` for Cloudflare Tunnel.
- No Docker socket access.

**Optional Cloudflare Access**: the app verifies the Access JWT itself. Health checks, GitHub webhooks and the public ban-appeal flow stay reachable (see [docs/cloudflare.md](docs/cloudflare.md)).

**No telemetry.** Nothing is sent to the authors or third parties.

## Operator checklist

- Generate long random values for `SESSION_SECRET` and `POSTGRES_PASSWORD` (`openssl rand -hex 32`). Keep `.env` at mode `600`.
- Never expose PostgreSQL or the app port directly; use Cloudflare Tunnel.
- Keep the bot role below your staff roles but above the roles it should manage, and do not give the bot Administrator.
- Turn on observe mode for anti-raid and anti-nuke for the first days, then review incidents and switch to protective mode.
- Schedule `deploy/backup.sh` and test a dump with `deploy/verify-backup.sh`.
- Changing `SESSION_SECRET` signs everyone out and requires new GitHub webhook secrets.
