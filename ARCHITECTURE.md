# Forge Sentinel — Architecture

Forge Sentinel is a self-hosted Discord management platform: a Discord bot, an HTTP/WebSocket API, a
React dashboard and a PostgreSQL database. It is designed to run 24/7 on a small home server next to
other services, so the guiding constraints are **few moving parts, low memory, no paid services, and
security by default**.

## 1. Runtime topology

```
 Discord Gateway (WSS) ─┐                          ┌─ Browser (dashboard SPA)
 Discord REST (HTTPS) ──┤                          │      ▲ HTTPS
                        ▼                          │      │
              ┌──────────────────────────────────────────────────┐
              │  forge-sentinel (one Node.js 24 process)         │
              │  ├─ discord.js client (gateway + REST queue)     │
              │  ├─ Fastify (REST API, WebSocket, static SPA)    │◄── cloudflared (Cloudflare Tunnel)
              │  ├─ Scheduler (durable jobs in PostgreSQL)       │     + optional Cloudflare Access
              │  └─ Feature modules (security, moderation, …)    │
              └───────────────┬──────────────────────────────────┘
                              │ private Docker network only
                      ┌───────▼────────┐
                      │ PostgreSQL 18  │  (no published port)
                      └────────────────┘
```

* **Two containers** (`app`, `db`). No Redis, no message broker, no microservices.
* The bot and the API share one process. The API reads live guild state straight from the
  discord.js cache, there is no IPC to keep in sync, and all Discord REST calls go through **one**
  rate-limit queue (two processes sharing a token would track buckets separately and hit 429s).
* Trade-off: restarting the API restarts the gateway connection. On a single small instance this
  takes seconds and durable state (jobs, temp bans, giveaways…) lives in PostgreSQL. More than ~2,000
  guilds would need sharding, which is out of scope for a self-hosted community bot.

## 2. Repository layout

```
apps/server            Bot + API + scheduler (TypeScript, bundled with esbuild)
  src/config.ts        Environment parsing/validation (zod); secrets never logged
  src/db/              Drizzle schema, migrations (SQL in apps/server/drizzle), DB factory
  src/core/            Event bus, scheduler, audit log, module config store, stats, permissions
  src/discord/         Client factory, slash command registry, interaction router
  src/modules/<name>/  One folder per feature: service + Discord handlers + HTTP routes
  src/http/            Fastify setup, OAuth2/session/CSRF, guards, WebSocket hub
apps/web               React 19 + Vite dashboard (Tailwind CSS 4, Radix primitives)
packages/shared        Code shared by server and web: zod schemas for every module config,
                       permission keys/presets, Discord limits, message/embed validation,
                       template engine, server templates (Survivor Forge), card renderer (SVG)
packages/fake-discord  In-memory Discord REST + Gateway + OAuth2 simulator for tests and the
                       local sandbox (never used in production)
deploy/                compose.yaml, .env.example, backup / verify / restore / update scripts, systemd timer
Dockerfile             Multi-stage image (non-root, read-only friendly, DejaVu fonts for cards)
e2e/                   Playwright + axe end-to-end tests against the sandbox
docs/                  Guides (installation, self-hosting, admin, moderator, security, …)
```

## 3. Data model

PostgreSQL is the only state store. Two storage styles are used deliberately:

* **Module configuration** — one JSONB document per `(guild, module)` in `module_configs`, validated
  by a zod schema from `@forge/shared` on every write. Every save writes a row to
  `config_revisions`, so any change can be reviewed and rolled back from the dashboard. One generic
  endpoint serves every module, which keeps the API small and uniform.
* **Entities** — relational tables for things with their own lifecycle: moderation cases, appeals,
  tickets, suggestions, giveaways, XP, automations, backups, security incidents, lockdowns,
  quarantines, jobs, audit log, aggregated statistics.

Every guild-scoped table has a `guild_id` column and every query filters by it (see §6).
Discord snowflakes are stored as `text`.

Privacy: message contents are **not** stored, except ticket transcripts, suggestions and appeal
answers. Edited/deleted message logs (off by default) are posted to a Discord channel only.
Statistics are aggregated per day (`stats_daily`) and per user per day (`activity_daily`, counts
only), both with retention limits.

## 4. Durable scheduling

`jobs` is a small PostgreSQL-backed queue (`SELECT … FOR UPDATE SKIP LOCKED`, exponential backoff,
`unique_key` for idempotency). Everything time-based is a job: temp bans/roles, giveaway ends,
scheduled/recurring messages (cron via `croner`), reminders, lockdown expiry, verification
timeouts, ticket auto-close, automatic backups, retention cleanup and GitHub polling. Because jobs
are rows, nothing is lost when the process restarts; overdue jobs run on startup.

## 5. Discord integration

* Official Bot API only (no self-bots, no user tokens). Gateway intents: Guilds, GuildMembers*,
  GuildModeration, GuildMessages, MessageContent*, GuildMessageReactions, GuildVoiceStates,
  GuildInvites, GuildWebhooks, GuildScheduledEvents, AutoModerationConfiguration,
  AutoModerationExecution (*privileged — enable in the Developer Portal).
* All REST traffic goes through discord.js' built-in rate limiter. Bulk work (Server Builder,
  lockdown, restores) runs sequentially through the same queue and reports progress.
* Slash commands are registered globally only when their definition hash changes; custom commands
  are registered per guild.
* The bot does **not** need the Administrator permission. A few one-time actions (enabling the
  Community feature) need Administrator or a manual step; the Server Builder explains both options.

## 6. Security model

**Authentication.** Discord OAuth2 authorization-code flow with `state` and PKCE (S256), scope
`identify` only. Sessions are server-side: a random 256-bit token in an `HttpOnly; Secure;
SameSite=Lax` cookie, only its SHA-256 hash is stored. Idle and absolute expiry, revocation
(logout, "log out everywhere", revoking individual sessions). Sensitive operations (restores, destructive builder
runs, access-policy and critical security changes) require a fresh re-authentication
(`reauth_at` within 10 minutes).

**CSRF.** Per-session synchronizer token in the `X-CSRF-Token` header for every state-changing
request, plus an `Origin` check. WebSocket upgrades check `Origin` (prevents cross-site WS
hijacking).

**Authorization (two layers, both enforced on the server for every request and every command):**

1. *Forge Sentinel policy* — fine-grained permission keys (e.g. `moderation.act`,
   `backups.restore`) granted to Discord **role IDs** (never role names) per guild. Presets mirror
   Founder / Administrator / Developer / Moderator and are editable. The guild owner always has
   everything. Effective permissions are recomputed on every request from the live member cache,
   so a role change in Discord takes effect immediately (and open WebSocket subscriptions are
   re-checked).
2. *Discord parity* — an action that has a Discord equivalent also requires the actor's real
   Discord permission and role hierarchy (actor above target, bot above target, actor above any
   role they assign). The dashboard can never do more than the user could do in Discord.

**Multi-tenancy.** Guild ID comes from the URL, access is checked for that guild, and every query is
`WHERE guild_id = $guild AND id = $id` — a valid ID from another guild returns 404.

**HTTP hardening.** Strict CSP (no inline scripts), HSTS, frame-ancestors none, nosniff,
referrer-policy, CORS disabled (same origin), a per-IP API rate limit (`API_RATE_LIMIT_PER_MINUTE`;
static files exempt) with stricter limits on sign-in, appeals, tests and uploads, body size limits, zod validation at every boundary, parameterized SQL only (Drizzle),
React output encoding, transcripts rendered with escaping and served under a sandboxed CSP.
`trustProxy` is off unless explicitly configured, and Cloudflare Access JWTs can be verified
(`CF_ACCESS_*`) as an independent second gate. Health probes, GitHub webhooks and the public
ban-appeal flow are exempt from that gate (banned members are not staff); they keep the app's own
authentication.

**SSRF.** The bot never opens URLs posted by users. Link analysis is purely lexical (parsing,
IDNA/punycode, homoglyph skeletons, public-suffix lookup, lists). Outbound HTTP is limited to
Discord, GitHub and configured blocklist feeds over HTTPS with fixed hosts, size and time limits.

**Automation safety.** Custom commands and automations are declarative (trigger → conditions →
predefined actions). No code, shell, regex or arbitrary HTTP. Per-automation rate limits, a global
action budget, causation depth tracking (bot-caused events never re-trigger automations) and
role-safety checks (no role with dangerous permissions can be assigned by automations, role
panels or custom commands).

## 7. Security engine (anti-raid, anti-nuke, anti-scam, auto-mod, lockdown)

* Signals are collected in memory with sliding windows; decisions combine several signals and
  thresholds. **Observe mode** logs what would happen without acting.
* Automatic responses are **reversible** only (quarantine with role snapshot, timeout, invite pause,
  lockdown with overwrite snapshot). Bans/kicks of raid waves require a human confirmation in the
  dashboard. No irreversible action is taken from a single signal.
* Anti-nuke correlates `GUILD_AUDIT_LOG_ENTRY_CREATE` events by executor. Limits are per action
  type and window; trusted users/roles are configurable. The bot can only act on members below its
  highest role and never on the owner — the dashboard states this clearly.
* Lockdown snapshots every overwrite it changes and restores only what it changed, skipping
  channels that staff modified during the lockdown (reported as conflicts).

## 8. Server Builder

Templates (JSON, schema in `@forge/shared`) describe roles, categories, channels, overwrites, forum
tags, info messages, community settings, AutoMod rules, onboarding and module defaults. The
**planner** diffs a template against the live guild and produces typed operations (create / update
/ adopt / manual), each with a risk level. Matching uses stored bindings (template key → Discord ID)
first, then exact names, so re-running never duplicates anything. Nothing is deleted unless the
user explicitly selects deletions and re-authenticates. A `pre_build` configuration backup is taken
before anything changes. The **executor** applies operations in
dependency order, streams progress over WebSocket, continues past independent failures and records
every operation. Backups reuse the same planner/executor for restore previews.

## 9. Testing strategy

* **Unit tests** for pure logic (risk scoring, planners, parsers, validators, permission maths).
* **Database tests** run in-process on PGlite with the same migrations. With `TEST_DATABASE_URL`
  set, every test harness instead creates its own database on a real PostgreSQL server and uses
  the production connection path; CI does this against PostgreSQL 18 (also verified locally on
  18.7).
* **Discord tests** run the real discord.js client against `@forge/fake-discord`, an in-memory
  simulator of the REST API, the Gateway and OAuth2. It validates payloads, applies role
  hierarchy/permission rules we rely on, simulates rate limits and lets tests inject raids, nukes
  and spam. It is a model of Discord, not Discord — behaviours that must be confirmed on a real
  server are listed in `docs/MANUAL_ACCEPTANCE.md`.
* **E2E**: Playwright drives the built dashboard against the sandbox (server + simulator), including
  the OAuth flow: every page without console or API errors, axe-core (WCAG 2.1 AA) in light and dark
  mode, real flows (settings, moderation, builder, welcome card), phone width without overflow.
* **Deployment**: the Docker image is built and smoke-tested with the Compose hardening in CI; the
  host backup, verify and restore scripts were exercised against a local PostgreSQL 18 stack.

## 10. Resource budget (targets)

| Component  | Memory (target) | Notes                                                        |
|------------|-----------------|--------------------------------------------------------------|
| app        | 150–300 MB      | small message cache, member cache only for configured guilds |
| PostgreSQL | 80–200 MB       | tuned `shared_buffers=128MB`, `max_connections=40`           |

Measured idle (no Discord connection): app about 92 MiB, PostgreSQL about 51 MiB; containers are
capped at 512 MB each. Details and the load test are in `docs/PERFORMANCE.md`.

## 11. Log channels

`modules/logging.ts` posts embeds to the configured channels; `modules/server-log.ts` feeds the
member, message, server and role logs. Structural changes come from audit log entry events, so each
entry names the responsible account; changes made by the bot itself are skipped there (they are in
the audit log, the build history and the security log) to avoid flooding during builds and
lockdowns.
