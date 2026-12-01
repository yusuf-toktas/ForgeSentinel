# Development progress (persistent task list)

This file is the single source of truth for what is done. Update it after every completed item so
work can resume after an interruption. Status: `[ ]` todo · `[~]` in progress · `[x]` done and
verified by tests/build · `[!]` blocked (reason noted).

Decisions log is at the bottom.

## 0. Foundation
- [x] Repository scaffold (npm workspaces, TS 6, ESLint, Vitest)
- [x] ARCHITECTURE.md (revisit at the end)
- [x] packages/shared: permissions, limits, schemas, message validation, template engine
- [x] packages/shared: Survivor Forge template (roles, 8 categories, 35 channels, tags, messages)
- [ ] card renderer (welcome / rank SVG) — moved to apps/server/src/modules/cards.ts (web uses server-rendered preview)
- [x] apps/server: config, logger (redaction), db schema + migrations (drizzle/0000_initial.sql), db factory
- [x] core: event bus, scheduler, audit log, config store, stats, storage, crypto, safe-fetch (scheduler restart test passes)
- [x] core: permission resolution (policy + parity + hierarchy; tested)
- [x] http: server, errors, guards (tested: CSRF, origin, 404 hiding)
- [x] http: OAuth state+PKCE, sessions, logout (tested)
- [x] http: live.ts (WS) origin + permission filtered (tested)
- [x] discord: client, registry, utils, i18n (slash + components tested)
- [x] packages/fake-discord: REST, Gateway, OAuth2, rate-limit simulation, event injection

## 1. Modules (server + bot + API)
- [x] Server Builder: planner, executor (topological), bindings, progress, run log, import/export, manual steps (35-channel build + idempotency + rate-limit tests)
- [x] Welcome & Goodbye (+ resvg cards, templates, preview, test send, uploads)
- [x] Role management: panels, auto/temp/exclusive roles, groups, requirements, logs (safety tested)
- [x] Verification: button, risk, challenge, manual approval, timeout (tested)
- [x] Moderation: service, commands, routes, appeals, evidence (7 integration tests)
- [x] Security: anti-raid, anti-nuke, anti-scam, auto-mod (+ native sync), lockdown, incidents (9 integration tests)
- [x] Tickets: panels, forms, claim, members, priority, transcripts, ratings, stats, auto-close, limits (tested)
- [x] Suggestions: votes, statuses, duplicates, stats, forum integration
- [x] Leveling: XP, voice XP, rewards, rank card, leaderboard, seasons, birthdays, polls
- [x] Giveaways & Events: requirements, secure draw, reroll, scheduled events, reminders
- [x] Embed Builder backend: templates, validation, send/edit, scheduled/recurring messages
- [x] Custom commands & Automation: triggers/conditions/actions, safety limits, loop guard, test mode, history
- [x] Integrations: GitHub webhook (HMAC) + ETag polling, dedupe, filters (webhook tested)
- [x] Analytics: aggregation, ranges, CSV export
- [x] Backup & Restore: snapshot, verify, export, selective restore with preview
- [x] System health: metrics, gateway/API latency, jobs, rate limits, integrations, backups
- [x] Members, Roles & Permissions (access policy via modules API), Audit log, Settings, Privacy/retention

## 2. Dashboard (apps/web)
- [x] Design system (tokens meet WCAG AA on every surface, dark/light/system, components, a11y)
- [x] i18n EN/TR with auto-detection: lib/tr.ts (1,642 strings), `npm run i18n:check` in `check`
- [x] Shell: sidebar (spec menu groups), server switcher, watch line, Ctrl+K palette, notifications, re-auth prompt
- [x] All pages (GENERAL / SECURITY / MODERATION / COMMUNITY / AUTOMATION / MANAGEMENT) wired to real routes
- [x] Public login, server list, appeal page
- [x] E2E (Playwright + axe) against the sandbox: e2e/dashboard.spec.ts, 9 tests + opt-in screenshots

## 3. Delivery
- [x] Dockerfile (non-root, read-only, fonts), deploy/compose.yaml, .env.example (root + deploy), health checks, volumes
- [x] Host scripts: backup.sh (pg_dump for Restic + status file), verify-backup.sh, restore.sh, update.sh (+ rollback), systemd timer
- [x] GitHub Actions: lint, typecheck, i18n, tests (PGlite + PostgreSQL 18 service), shellcheck, build, e2e, audit, SBOM, docker build + smoke
- [x] Docs: README (EN/TR), SECURITY, PRIVACY, CONTRIBUTING, CODE_OF_CONDUCT, CHANGELOG, ARCHITECTURE, docs/* guides, docs/tr/*
- [x] Tests: unit/integration 102, real PostgreSQL 78, e2e 9 (+axe), load test, resource measurement (idle)
- [x] Final report: docs/REPORT.md
- [ ] Manual acceptance on real Discord (needs credentials; docs/MANUAL_ACCEPTANCE.md)
- [ ] Commit / GitHub repository / deployment (only with explicit approval)

## Decisions log
- 2026-12-01: Dashboard strings use English source keys; Turkish uses informal "sen" (matches bot replies).
- 2026-12-01: Grids default to one minmax(0,1fr) column (styles.css) to prevent phone overflow.
- 2026-12-01: Node 24 LTS (installed locally; Docker image uses the same major).
- 2026-12-01: TypeScript 6.0.3, not 7.0 — typescript-eslint 8.x supports `<6.1`.
- 2026-12-01: npm workspaces instead of pnpm 12 (new CLI, unfamiliar config; npm needs no extra tooling).
- 2026-12-01: Single process for bot + API (shared cache and one REST rate-limit queue); PostgreSQL only.
- 2026-12-01: `pg` driver in production, PGlite for in-process DB tests (same Drizzle migrations).
- 2026-12-01: Module configuration as validated JSONB with revision history; entities relational.
- 2026-12-01: OAuth scope `identify` only; guild membership/roles are resolved through the bot.
- 2026-12-01: Unverified gating uses a *deny* role (compatible with Discord Onboarding constraints).

## File map (server)
- src/config.ts env · src/logger.ts · src/db/{schema,index}.ts · src/types.ts (Core interface)
- src/core/: events, scheduler, audit, configs, stats, storage, crypto, safe-fetch, permissions, counters
- src/http/: server, errors, guards (auth/csrf/guild/reauth), auth (OAuth), sessions, live (WS)
- src/discord/: client, registry (commands/components, customId), utils (buildMessage, memberVars), i18n
- src/modules/: logging, guild/routes (context, modules config, members, audit), moderation/*, roles/*, verification/*, security/*
- test/: harness.ts (FakeDiscord + PGlite + OAuth login helper), boot/moderation/security tests
- Tests: vitest (shared + server, incl. builder HTTP pre-build backup, privacy scoping, static/rate-limit) + Playwright e2e
- Fixed while wiring the UI: cross-guild vote deletion in privacy delete (retention.ts), duplicate 404 handler and
  duplicate static routes when the web build exists (server.ts), global rate limit hit static files (now /api only,
  API_RATE_LIMIT_PER_MINUTE), CSP blocked sandbox CDN, builder now takes a `pre_build` backup before applying.
- NEXT: waiting for the user's decision on commit/GitHub/deployment and Discord credentials; then MANUAL_ACCEPTANCE.md on a test server
