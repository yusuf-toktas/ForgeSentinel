<p align="center">
  <img src="img/sf_logo.png" alt="Forge Sentinel logo: a shield with a knight's helmet in gold, olive and black" width="220">
</p>

# Forge Sentinel

**Free, open-source, self-hosted Discord management**: a moderation and security bot with a web dashboard, built for the Survivor Forge community and usable by any server.

[Türkçe](README.tr.md) · [Self-hosting](docs/self-hosting.md) · [Discord setup](docs/discord-setup.md) · [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md) · [Privacy](PRIVACY.md)

<p align="center">
  <b>Join Our Official Community</b>
  <br>
  <i>Built by Survivors, for Survivors.</i>
</p>

<p align="center">
  <a href="https://discord.gg/64E36QMmmN">
    <img src="https://img.shields.io/badge/Discord-Survivor%20Forge-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join Survivor Forge on Discord">
  </a>
</p>

Forge Sentinel runs as **one Node.js process** (bot, API, scheduler and dashboard) plus **PostgreSQL**. No Redis, no paid services, no telemetry, no premium tier. Licensed under [Apache 2.0](LICENSE).

> **Status: 1.0.0 release candidate.** Everything below is implemented and covered by automated tests against a **simulated Discord** (`@forge/fake-discord`) and real PostgreSQL 18. It has **not yet been run against the real Discord API**, because that needs your bot credentials. [docs/MANUAL_ACCEPTANCE.md](docs/MANUAL_ACCEPTANCE.md) is the checklist for that first live run.

## What it does

**Server builder**: create or update channels, roles, permissions, forum tags, onboarding, AutoMod rules, panels and module settings from a template. It shows a full preview, reuses what already exists, never deletes unless you tick it, takes a backup first and respects rate limits. Includes the complete bilingual **Survivor Forge** template (8 categories, 35 channels, 17 roles).

**Security**
- **Anti-raid**: join-wave scoring and a watch level. It sends new members to verification or quarantine; members are never banned automatically.
- **Anti-nuke**: reads the audit log, sets limits per account, reverts dangerous permission grants and strips roles from the responsible account.
- **Anti-scam**: offline link analysis (look-alikes, punycode, brand bait, shorteners, feeds). It never opens links.
- **AutoMod**: flood, duplicates, caps, emoji, mentions, invites, links, word lists, plus Discord's native AutoMod sync.
- **Lockdown**: exact permission snapshot and conflict-aware restore.
- **Observe mode** for everything; incidents with review workflow and bulk actions.

**Moderation**
- Warn, timeout, kick, ban (including temporary bans), unban, notes, nicknames, temporary roles, purge, slowmode, lock.
- Cases with evidence files, warning escalation, ban appeals with a public appeal page, moderator statistics, audit log.

**Community**
- Welcome and goodbye with rendered image cards and DMs.
- Role panels (buttons, menus, reactions) that only ever hand out safe roles, plus automatic roles and role groups.
- Verification: rules button, risk signals, an accessible text challenge, manual review.
- Tickets: forms, claim, priorities, HTML transcripts, ratings, auto-close.
- Suggestions: votes, threads, forum tags. Levels and XP with seasons, birthdays and polls. Giveaways (secure draw, reroll) and scheduled events.

**Automation**
- Embed builder with live preview and editing of posted messages.
- Custom slash commands and text triggers.
- Scheduled and recurring messages.
- An automation builder (trigger → conditions → actions, with dry runs and loop protection).
- GitHub releases, issues and pull requests via signed webhooks or polling.

**Management**
- Analytics with CSV export.
- Configuration backups with verify, preview and selective restore.
- System health (bot, gateway, database, jobs, rate limits, host).
- Settings with revision history and data retention.

**Dashboard**
- Discord sign-in (`identify` scope only).
- Role-based access with Founder, Administrator, Developer and Moderator presets.
- Light and dark themes, English and Turkish (auto-detected), keyboard command palette, live updates, responsive down to phone size.
- Checked with axe for WCAG 2.1 AA on key pages in both themes.

**Not included:**
- **Nexus Mods notifications.** Nexus Mods offers its API to registered applications or with a personal API key, and this project does not scrape websites. It can be added through the official API once an application key is available.
- **Default phishing feed freshness.** The default phishing-domain feed (`nikolaischunk/discord-phishing-links`, MIT) is updated only occasionally, so the heuristics and your own block list do most of the work.

## Try it locally (no Discord account needed)

Requires Node.js 24.

```bash
npm ci
npm run build -w @forge/web
npm run sandbox          # serves the dashboard at http://localhost:3000 with a simulated Discord
```

The sandbox runs the real server, the real dashboard and an embedded PostgreSQL against a simulated Discord, and signs you in as "sandbox-owner". Nothing connects to discord.com.

Options:
- Add `--simulate` (`npm run sandbox -- --simulate`) for clearly marked fake chat activity.
- Set `SANDBOX_DEMO_STATS=1` for synthetic analytics.

## Run it for real

1. Create a Discord application and bot: [docs/discord-setup.md](docs/discord-setup.md).
2. Deploy with Docker Compose on your server: [docs/self-hosting.md](docs/self-hosting.md) (Debian 13, Cloudflare Tunnel, backups with Restic).
3. Sign in, invite the bot, and run the server builder: [docs/builder-guide.md](docs/builder-guide.md).

## Documentation

| Guide | For |
|---|---|
| [Self-hosting](docs/self-hosting.md) · [Debian 13](docs/debian.md) · [Cloudflare Tunnel and Access](docs/cloudflare.md) | Installing, updating, rolling back |
| [Discord setup](docs/discord-setup.md) | Developer Portal, intents, permissions |
| [Admin guide](docs/admin-guide.md) · [Security configuration](docs/security-guide.md) | Server owners and administrators |
| [Moderator guide](docs/moderator-guide.md) · [Turkish moderator guide](docs/tr/moderator-rehberi.md) | Moderators |
| [Server builder](docs/builder-guide.md) | Templates and the Survivor Forge build |
| [Backup and restore](docs/backup-restore.md) | Configuration backups and database dumps |
| [API](docs/api.md) | HTTP API and live events |
| [Troubleshooting](docs/troubleshooting.md) | Common problems |
| [Performance](docs/PERFORMANCE.md) · [Manual acceptance](docs/MANUAL_ACCEPTANCE.md) | Measurements and the first live run |
| [Turkish installation guide](docs/tr/kurulum.md) | Kurulum rehberi |
| [Final report](docs/REPORT.md) | What was built, verified and not verified |

## Development

```bash
npm ci
npm run check            # lint, typecheck, translations, tests, build
npm run test:e2e         # Playwright + axe against the sandbox (build the web app first)
npm run dev              # server with your own .env (see .env.example)
npm run dev:web          # dashboard with hot reload, proxied to the server
```

Repository layout:
- `apps/server`: bot, API and scheduler (Fastify, discord.js, Drizzle).
- `apps/web`: dashboard (React, Vite, Tailwind).
- `packages/shared`: schemas, permissions and templates.
- `packages/fake-discord`: the Discord simulator used by tests and the sandbox.
- `deploy`: Compose, environment template, backup, restore and update scripts.

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache License 2.0. See [LICENSE](LICENSE). Fonts: Barlow and Barlow Semi Condensed (SIL Open Font License), DejaVu (free license) in the Docker image.
