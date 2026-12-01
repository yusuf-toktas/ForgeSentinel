# Contributing

Thanks for helping. Forge Sentinel is Apache-2.0 licensed; by contributing you agree your work is released under the same license.

## Setup

Requires Node.js 24 (npm 11). No Discord account is needed for development: the sandbox and the tests use `@forge/fake-discord`, a simulated Discord API, gateway and OAuth server.

```bash
npm ci
npm run build -w @forge/web     # the dashboard build is served by the server
npm run sandbox                 # http://localhost:3000, signed in as "sandbox-owner"
npm run dev:web                 # optional: dashboard with hot reload (proxies /api to :3000)
```

## Checks (run before every pull request)

```bash
npm run check        # lint, typecheck, translations, unit + integration tests, build
npm run test:e2e     # Playwright + axe against the sandbox (after building the web app)
```

Server tests run on the embedded PGlite by default. To run them against a real PostgreSQL server, as CI does:

```bash
TEST_DATABASE_URL=postgres://forge:forge@localhost:5432/postgres npx vitest run --project server
```

Each test harness creates and drops its own database.

## Guidelines

- **No fake features.** Every setting must be read by the server, every button must call a real API, and anything not supported by Discord's API must not be presented as supported.
- **Safety first.** Destructive or irreversible Discord actions need a preview and an explicit confirmation. Automatic protection must stay reversible. New outbound HTTP calls go through `core/safe-fetch.ts` to fixed hosts only.
- **Scope every query to a guild.** Look rows up by `guildId` and the ID, never by ID alone from request input.
- **Tests with the change.** Discord behaviour is tested end to end against the simulator. If Discord enforces a rule that the simulator does not, add the rule to the simulator.
- **Database changes**: edit `apps/server/src/db/schema.ts`, then run `npm run db:generate` and commit the generated SQL in `apps/server/drizzle`. Migrations only move forward.
- **Dashboard text** is written in English inside `t('…')`. Add the Turkish translation to `apps/web/src/lib/tr.ts`; `npm run i18n:check` lists anything missing. Use sentence case and plain words, and say what a button does ("Save changes", not "Submit").
- **Accessibility**: every control needs a visible label or an accessible name; colour is never the only signal; keyboard use must work. The e2e suite runs axe in light and dark mode.
- **Line endings** are LF (`.gitattributes`).

## Commit messages and pull requests

Small, focused pull requests with a short description of what changed and how it was tested. Mention any change to permissions, data storage or outbound connections explicitly.
