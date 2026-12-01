import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';

describe('boot + authentication', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.stop();
  });

  it('connects to the (fake) gateway, caches the guild and registers slash commands', () => {
    expect(h.app.core.client.isReady()).toBe(true);
    expect(h.app.core.client.guilds.cache.get(h.guild.id)?.members.cache.size).toBeGreaterThanOrEqual(5);
    expect(h.fake.globalCommands.map((c) => c.name)).toEqual(expect.arrayContaining(['ban', 'kick', 'timeout', 'warn', 'purge', 'case']));
  });

  it('reports health', async () => {
    const res = await h.app.http.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json().discord).toBe('ready');
  });

  it('logs in through Discord OAuth with state + PKCE and returns the session user', async () => {
    const s = await h.login(h.owner);
    const me = await s.request('GET', '/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.json.user.id).toBe(h.owner.id);
    expect(me.json.csrfToken).toBeTypeOf('string');
  });

  it('rejects a callback with a forged state', async () => {
    h.fake.oauthUser = h.owner;
    const start = await h.app.http.inject({ method: 'GET', url: '/api/auth/login' });
    const cookie = String(start.headers['set-cookie']).split(';')[0]!;
    const authorize = await fetch(String(start.headers.location), { redirect: 'manual' });
    const cb = new URL(authorize.headers.get('location')!);
    cb.searchParams.set('state', 'forged-state-value');
    const res = await h.app.http.inject({ method: 'GET', url: `/api/auth/callback${cb.search}`, headers: { cookie } });
    expect(res.headers.location).toBe('/login?error=state');
    expect(String(res.headers['set-cookie'] ?? '')).not.toContain('fs_session=');
  });

  it('requires CSRF token and same origin for mutations', async () => {
    const s = await h.login(h.owner);
    const noToken = await s.request('POST', '/api/auth/logout', {}, { 'x-csrf-token': 'wrong' });
    expect(noToken.status).toBe(403);
    const badOrigin = await s.request('POST', '/api/auth/logout', {}, { origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);
    const ok = await s.request('POST', '/api/auth/logout', {});
    expect(ok.status).toBe(200);
    const after = await s.request('GET', '/api/auth/me');
    expect(after.status).toBe(401);
  });

  it('lists only guilds where the user has Forge Sentinel access', async () => {
    const owner = await h.login(h.owner);
    expect((await owner.request('GET', '/api/guilds')).json.map((g: any) => g.id)).toEqual([h.guild.id]);
    const member = await h.login(h.member);
    expect((await member.request('GET', '/api/guilds')).json).toEqual([]);
    const outsider = await h.login(h.outsider);
    expect((await outsider.request('GET', '/api/guilds')).json).toEqual([]);
  });

  it('hides guilds from members without access (404, not 403)', async () => {
    const member = await h.login(h.member);
    expect((await member.request('GET', `/api/guilds/${h.guild.id}/context`)).status).toBe(404);
    const outsider = await h.login(h.outsider);
    expect((await outsider.request('GET', `/api/guilds/${h.guild.id}/cases`)).status).toBe(404);
  });
});

describe('serving the dashboard build', () => {
  let h: Harness;
  beforeAll(async () => {
    const web = await mkdtemp(path.join(tmpdir(), 'forge-web-'));
    await mkdir(path.join(web, 'assets'));
    await writeFile(path.join(web, 'index.html'), '<!doctype html><title>Forge Sentinel</title><div id="root"></div>');
    await writeFile(path.join(web, 'theme-init.js'), '/* theme */');
    await writeFile(path.join(web, 'assets', 'app-abc123.js'), 'console.log(1)');
    h = await startHarness({ env: { WEB_DIST_DIR: web, API_RATE_LIMIT_PER_MINUTE: '30' } });
  });
  afterAll(async () => h?.stop());

  it('serves the app for browser routes and JSON 404s for the API', async () => {
    const page = await h.app.http.inject({ method: 'GET', url: '/g/123456789012345678/members', headers: { accept: 'text/html' } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<div id="root">');
    expect(page.headers['cache-control']).toBe('no-cache');
    const api = await h.app.http.inject({ method: 'GET', url: '/api/nothing-here', headers: { accept: 'text/html' } });
    expect(api.statusCode).toBe(404);
    expect(api.json().error).toBe('not_found');
    const script = await h.app.http.inject({ method: 'GET', url: '/theme-init.js' });
    expect(script.statusCode).toBe(200);
    const asset = await h.app.http.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');
    expect((await h.app.http.inject({ method: 'GET', url: '/assets/missing.js' })).statusCode).toBe(404);
  });

  it('rate-limits the API per client but never the static files', async () => {
    const statuses = async (url: string) => Promise.all(Array.from({ length: 40 }, () => h.app.http.inject({ method: 'GET', url, remoteAddress: '203.0.113.7' }).then((r) => r.statusCode)));
    expect((await statuses('/theme-init.js')).every((s) => s === 200)).toBe(true);
    const api = await statuses('/api/auth/me');
    expect(api.filter((s) => s === 429).length).toBe(10);
    // Another client still has its own budget.
    expect((await h.app.http.inject({ method: 'GET', url: '/api/auth/me', remoteAddress: '203.0.113.8' })).statusCode).toBe(401);
  });
});

describe('Cloudflare Access in front of the dashboard', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ env: { CF_ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com', CF_ACCESS_AUD: 'a'.repeat(64) } });
  });
  afterAll(async () => h?.stop());

  it('requires an Access token for staff areas but keeps health checks, webhooks and ban appeals reachable', async () => {
    const get = (url: string) => h.app.http.inject({ method: 'GET', url });
    const staff = await get('/api/guilds');
    expect(staff.statusCode).toBe(403);
    expect(staff.json().error).toBe('cf_access');
    expect((await h.app.http.inject({ method: 'GET', url: '/api/ws' })).statusCode).toBe(403);
    expect((await get('/healthz')).statusCode).toBe(200);
    // Public appeal flow: reaches the app, which then asks for its own Discord sign-in.
    expect((await get('/api/appeals/mine')).statusCode).toBe(401);
    expect((await get('/api/auth/me')).statusCode).toBe(401);
    expect((await get('/api/auth/login?returnTo=/appeal/123456789012345678')).statusCode).toBe(302);
    expect((await h.app.http.inject({ method: 'POST', url: '/api/webhooks/github/1', payload: '{}', headers: { 'content-type': 'application/json' } })).statusCode).not.toBe(403);
  });
});
