# Performance and resource measurements

All numbers were measured on a Windows 11 development machine on 2026-12-01, using Docker Desktop 29.9 (WSL2 backend), Node.js 24.22 and PostgreSQL 18.7. They are **not** measurements on the production server, and **none include a connection to the real Discord gateway**, because no bot credentials were used. Treat them as a baseline, not a guarantee.

## Container memory (production image and Compose hardening)

Stack started with `deploy/compose.yaml` (read-only, no capabilities, 512 MB limits), app in development mode without Discord credentials, idle:

| Container | Memory |
|---|---|
| app (`forgesentinel:local`) | about 92 MiB (one sample right after start showed 293 MiB) |
| db (`postgres:18-alpine`, tuned for small servers) | about 51 MiB |
| Image size | 494 MB |

**Expect more in production.** The connected bot keeps Discord's member and role caches in memory, plus up to 50 recent messages per channel (swept after 30 minutes). Memory grows roughly with the number of members across your servers. The 512 MB container limits leave room for a few tens of thousands of members. Watch **System health → Process** after the first live days and adjust `mem_limit` if needed.

## HTTP load test

`scripts/load-test.mjs` signs in through the OAuth flow and loops over eight dashboard reads: identity, server context, security overview, a settings module, a members page, a cases page, analytics and the audit log.

It ran against the **sandbox** (`npm run sandbox`), which is slower than production:
- it runs TypeScript through `tsx`;
- it uses embedded PGlite (PostgreSQL compiled to WebAssembly, single connection) instead of PostgreSQL;
- it runs the Discord simulator in the same process.

The per-IP API limit was raised for the run (`API_RATE_LIMIT_PER_MINUTE=100000`).

| Connections | Duration | Requests | Throughput | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|---|
| 20 | 30 s | 27,013 | about 900 req/s | 21.4 ms | 29.8 ms | 33.9 ms | 0 (all 200) |

The sandbox process (including PGlite and the simulator) grew from 475 MB to 555 MB RSS during the run, with one CPU core saturated. A dashboard page makes about 5 to 10 requests, so this is far above what a staff team generates.

Reproduce:

```bash
SANDBOX_DEMO_STATS=1 API_RATE_LIMIT_PER_MINUTE=100000 PORT=3080 npm run sandbox
node scripts/load-test.mjs --url http://localhost:3080 --connections 20 --duration 30
```

## Discord-side behaviour (simulated)

Measured against the Discord simulator, which enforces Discord's permission and hierarchy rules and simulates per-route rate limits:
- **Survivor Forge build**: 95 steps (8 categories, 35 channels, 17 roles, messages, panels and settings) completed in about 3 seconds against the simulator. On real Discord it is bounded by Discord's rate limits; expect a few minutes.
- **Rate-limit test**: with channel creation limited to 5 per second, a 35-channel build hit at most 3 rate-limit responses, and never more than 50 requests in any second.
- **Raid simulation**: join waves are detected and handled within the configured window. See `apps/server/test/security.test.ts`.

## Dashboard bundle

| Asset | Size (gzip) |
|---|---|
| Main JavaScript (React, router, data layer, UI shell, Turkish dictionary) | 198 KB |
| Charts (loaded only on Overview and Analytics) | 127 KB |
| Largest page chunk (Community) | 15 KB |
| CSS | 9 KB |

## Not measured yet

- Memory and CPU with a real Discord connection and real member counts.
- Behaviour on the production server next to Nextcloud and Jellyfin.

Both are part of [MANUAL_ACCEPTANCE.md](MANUAL_ACCEPTANCE.md).
