# Forge Sentinel 1.0.0: final report

Date: 2026-12-01.

**Status:** release candidate, complete and verified locally. Not yet run against the real Discord API and not deployed: both need your credentials and your approval.

## 1. What exists

| Area | Delivered |
|---|---|
| Architecture | One Node.js 24 process (bot, API, scheduler, dashboard) and PostgreSQL 18. No Redis, no paid services, no telemetry. Durable jobs in PostgreSQL survive restarts. |
| Server builder | Plan, preview with field-level diffs, opt-in deletions, idempotent re-runs, dependency ordering, rate-limit compliance, a backup before every build, import and export. Full bilingual Survivor Forge template: 8 categories, 35 channels, 17 roles, forum tags, panels, onboarding, AutoMod, module settings, access policy, 6 GitHub integrations. |
| Security | Anti-raid (watch levels, verification or quarantine, never automatic bans), anti-nuke (audit log, per-account limits, revert dangerous grants), anti-scam (lexical link analysis, never opens links), AutoMod with native sync, lockdown with exact restore and conflict detection, incidents with bulk actions, observe mode everywhere. |
| Moderation | Every common action; temporary bans and roles; cases with evidence; warning escalation; ban appeals with a public page; moderator statistics; audit log; 27 slash commands with Turkish descriptions. |
| Community | Welcome and goodbye with rendered cards, role panels limited to safe roles, automatic roles and groups, verification with risk signals and an accessible challenge, tickets with transcripts and ratings, suggestions, levels and seasons, birthdays, polls, giveaways (secure draw), scheduled events. |
| Automation | Embed builder with editing of posted messages, custom commands, scheduled and recurring messages, automation builder with dry runs and loop protection, GitHub (signed webhooks and polling). |
| Management | Analytics with CSV, configuration backups (verify, preview, selective restore), system health, settings with revision history, data retention, member data deletion, log channels (members, messages, server and role changes with the responsible account). |
| Dashboard | Every page of the spec's menu, wired to real routes. Discord sign-in (`identify`), role-based access with presets, English and Turkish (1,639 strings, auto-detected), light, dark and system themes, Ctrl+K palette, live updates, phone layout. |
| Delivery | Dockerfile (non-root, read-only, no capabilities); Compose with internal database network and a localhost-only port; `.env.example`; backup, verify, restore and update scripts with a systemd timer; GitHub Actions CI; SBOM. |
| Documentation | README (EN and TR), SECURITY, PRIVACY, CONTRIBUTING, CODE_OF_CONDUCT, CHANGELOG, ARCHITECTURE, and guides for self-hosting, Debian, Cloudflare, Discord setup, administrators, moderators (EN and TR), the builder, security, backup and restore, the API, troubleshooting, performance and manual acceptance; Turkish installation guide. |

## 2. Verification results

All of these were actually run on 2026-12-01.

| Check | Result |
|---|---|
| `npm run check` (lint, typecheck of 4 projects, translations, tests, build) | pass |
| Unit and integration tests (Vitest, PGlite, real discord.js against the Discord simulator) | 102/102 in 9 files |
| Server tests against **real PostgreSQL 18.7** (`TEST_DATABASE_URL`) | 78/78; all temporary databases dropped |
| End-to-end (Playwright, built dashboard plus sandbox) | 9/9: all 57 routes free of console and API errors; axe WCAG 2.1 AA on 8 key pages in light and dark; settings save and reload; warning a member; palette, theme and Turkish; welcome card PNG; full Survivor Forge build (95 steps, 0 failed); phone width on 14 pages |
| Load test (sandbox, 20 connections, 30 s) | 27,013 requests (about 900/s), 0 errors, p95 30 ms |
| Docker image | builds (494 MB); hardened stack healthy; migrations on PostgreSQL 18; card text renders with Turkish characters |
| Compose stack (local, named volumes) | PostgreSQL as uid 70 read-only with no capabilities: healthy. App as uid 10001 read-only, port on 127.0.0.1 only: healthy. Production mode refuses to start without Discord credentials. |
| Host scripts | backup (dump verified, status file), verify-backup (temporary database), restore (refuses without `--yes`, restores, app ready), retention: all pass |
| `npm audit --omit=dev` | 0 vulnerabilities |
| SBOM | CycloneDX 1.5, 224 components |
| shellcheck (4 scripts), actionlint (CI workflow) | clean |
| Idle memory (no Discord connection) | app about 92 MiB, PostgreSQL about 51 MiB |

## 3. Problems found and fixed during verification

**Security and data integrity**
1. Deleting a member's data removed their suggestion votes in **other servers** (cross-tenant). Fixed, with a regression test.
2. Opening tickets had a race: a double click could create two tickets despite the limit. Exposed by the real-PostgreSQL run. Fixed with a guard; the test fails without it.
3. Cloudflare Access would have locked banned members out of the public appeal page. The appeal flow, webhooks and health checks are now exempt in the app (tested) and in the documented Access setup.

**Production and runtime**
4. The server crashed on start whenever the dashboard build was present (duplicate 404 handler and static routes).
5. The global rate limit covered static files, so a 429 could break page loads. It now covers `/api` only, with a configurable budget.
6. Welcome and rank cards had **no text** in the Docker image: fonts were not discovered. Fixed, and covered by tests and a CI check.

**Settings that did nothing**
7. Message, member and server-change logs did nothing. Implemented, with the responsible account taken from Discord's audit log.
8. Three other settings had no effect (default embed colour, staff alert roles, rules-acceptance switch). Removed.

**Dashboard**
9. Accessibility: contrast of secondary, warning and error text in both themes; missing accessible names; overflow at phone width.
10. The dashboard showed wrong status values for giveaways and polls, and two misleading texts (anti-scam verdicts, members count).

## 4. Not verified, and limitations

- **Real Discord API.** Every Discord interaction is verified against a simulator that enforces Discord's permission, hierarchy and rate-limit rules, not against Discord itself. [MANUAL_ACCEPTANCE.md](MANUAL_ACCEPTANCE.md) is the checklist for the first live run (on a test server first).
- **Production server.** Nothing was installed or changed on your server, as you required. Cloudflare Tunnel and Access, Restic and the systemd timer are documented but untested in your environment.
- **`deploy/update.sh`.** Not executed: it needs a git checkout with tags, and nothing is committed yet.
- **GitHub Actions.** Validated with actionlint, and each step was run locally, but never on GitHub because nothing has been pushed.
- **Memory.** Usage with a live bot and real member counts is unknown; it grows with members.
- **Not included by design:** Nexus Mods notifications (official API access is required; no scraping). The default phishing feed is updated rarely; heuristics and block lists remain the main defence.
- **Load test.** It ran on the sandbox (PGlite and the simulator in one process), not on production hardware.

## 5. What needs your decision

1. **Git.** The repository is initialized but has no commits. Commit and create a GitHub repository only when you say so.
2. **Credentials.** Create the Discord application ([discord-setup.md](discord-setup.md)) and fill `deploy/.env.example` on the server.
3. **Deployment.** Together with you, following [self-hosting.md](self-hosting.md) or [tr/kurulum.md](tr/kurulum.md), then the manual acceptance checklist on a test server before the Survivor Forge server.
