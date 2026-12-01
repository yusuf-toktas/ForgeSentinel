#!/usr/bin/env node
/**
 * HTTP load test for the dashboard API, against the sandbox (simulated Discord).
 *
 *   SANDBOX_DEMO_STATS=1 API_RATE_LIMIT_PER_MINUTE=100000 PORT=3080 npm run sandbox   (terminal 1)
 *   node scripts/load-test.mjs --url http://localhost:3080 --connections 20 --duration 30   (terminal 2)
 *
 * Signs in through the real OAuth flow (the simulated Discord approves "sandbox-owner"), then N
 * concurrent clients loop over a mix of dashboard reads. Reports throughput, latency percentiles,
 * status codes and the server's memory before and after (from System health).
 * The per-IP API limit must be raised for the run, or one client is capped at 600 requests/min.
 */
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split('--')
    .filter(Boolean)
    .map((p) => p.trim().split(/\s+/)),
);
const BASE = args.url ?? 'http://localhost:3080';
const CONNECTIONS = Number(args.connections ?? 20);
const DURATION = Number(args.duration ?? 30) * 1000;

async function signIn() {
  const start = await fetch(`${BASE}/api/auth/login?returnTo=/servers`, { redirect: 'manual' });
  const oauthCookie = start.headers.get('set-cookie').split(';')[0];
  const authorize = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const callback = new URL(authorize.headers.get('location'));
  const done = await fetch(`${BASE}/api/auth/callback${callback.search}`, { redirect: 'manual', headers: { cookie: oauthCookie } });
  const session = done.headers.getSetCookie().find((c) => c.startsWith('fs_session='));
  if (!session) throw new Error(`Sign-in failed (${done.status})`);
  return session.split(';')[0];
}

const cookie = await signIn();
const headers = { cookie, accept: 'application/json' };
const guilds = await (await fetch(`${BASE}/api/guilds`, { headers })).json();
const g = guilds[0]?.id;
if (!g) throw new Error('No server available to the sandbox user');
const routes = [
  '/api/auth/me',
  `/api/guilds/${g}/context`,
  `/api/guilds/${g}/security/overview`,
  `/api/guilds/${g}/modules/welcome`,
  `/api/guilds/${g}/members?pageSize=50`,
  `/api/guilds/${g}/cases?pageSize=25`,
  `/api/guilds/${g}/analytics/overview`,
  `/api/guilds/${g}/audit-logs?pageSize=50`,
];
const health = async () => {
  const res = await fetch(`${BASE}/api/guilds/${g}/system/health`, { headers });
  if (!res.ok) throw new Error(`System health returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).process;
};

const before = await health();
const latencies = [];
const statuses = new Map();
const samples = new Map();
let errors = 0;
const end = Date.now() + DURATION;
await Promise.all(
  Array.from({ length: CONNECTIONS }, async (_, worker) => {
    for (let i = worker; Date.now() < end; i++) {
      const t0 = performance.now();
      try {
        const route = routes[i % routes.length];
        const res = await fetch(BASE + route, { headers });
        const body = await res.text();
        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        if (res.status >= 400 && !samples.has(res.status)) samples.set(res.status, `${route} → ${body.slice(0, 160)}`);
      } catch {
        errors++;
      }
      latencies.push(performance.now() - t0);
    }
  }),
);
const after = await health();

latencies.sort((a, b) => a - b);
const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))].toFixed(1);
const mb = (n) => `${(n / 1024 / 1024).toFixed(0)} MB`;
console.log(`Load test: ${CONNECTIONS} connections for ${DURATION / 1000}s against ${BASE}`);
console.log(`Requests: ${latencies.length} (${(latencies.length / (DURATION / 1000)).toFixed(0)}/s), network errors: ${errors}`);
console.log(`Status codes: ${[...statuses].map(([s, n]) => `${s}×${n}`).join(', ')}`);
for (const [status, sample] of samples) console.log(`Sample ${status}: ${sample}`);
console.log(`Latency ms: p50 ${pct(50)}  p95 ${pct(95)}  p99 ${pct(99)}  max ${latencies.at(-1).toFixed(1)}`);
console.log(`Server memory (RSS): before ${mb(before.rssBytes)}, after ${mb(after.rssBytes)}; CPU sample ${after.cpuPercent}%`);
process.exit(errors || [...statuses.keys()].some((s) => s >= 500) ? 1 : 0);
