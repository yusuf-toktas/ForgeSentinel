import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { backups, suggestionVotes, suggestions } from '../src/db/schema';
import { eq } from 'drizzle-orm';
import { ORIGIN, startHarness, sleep, type Harness } from './harness';

describe('platform: integrations, backups, analytics, health, live updates', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => h?.stop());

  it('GitHub webhooks: signature required, announcements posted once', async () => {
    const owner = await h.login(h.owner);
    const created = await owner.request('POST', `/api/guilds/${h.guild.id}/integrations`, { repo: 'example/project', channelId: h.general, events: ['release'], pollEnabled: false });
    expect(created.status).toBe(200);
    const secret = created.json.webhookSecret as string;
    const hookPath = new URL(created.json.integration.webhookUrl).pathname;
    const body = JSON.stringify({ action: 'published', repository: { full_name: 'example/project' }, release: { id: 42, name: 'v1.2.0', tag_name: 'v1.2.0', html_url: 'https://github.com/example/project/releases/tag/v1.2.0', body: 'Changes', prerelease: false, draft: false, author: { login: 'dev' } } });
    const sign = (s: string) => `sha256=${createHmac('sha256', s).update(body).digest('hex')}`;
    const send = (signature: string) => h.app.http.inject({ method: 'POST', url: hookPath, headers: { 'content-type': 'application/json', 'x-github-event': 'release', 'x-hub-signature-256': signature }, payload: body });
    expect((await send(sign('wrong-secret'))).statusCode).toBe(401);
    expect((await send(sign(secret))).statusCode).toBe(200);
    expect((await send(sign(secret))).json().delivered).toBe(0);
    const posts = h.fake.channelMessages(h.general).filter((m) => JSON.stringify(m.embeds).includes('v1.2.0'));
    expect(posts).toHaveLength(1);
  });

  it('backups: create, verify (and detect tampering), preview and restore a deleted role', async () => {
    const owner = await h.login(h.owner);
    const extra = h.fake.addRole(h.guild.id, 'Restorable', 0n, { position: 1, color: 0x123456 });
    await sleep(150);
    const created = await owner.request('POST', `/api/guilds/${h.guild.id}/backups`, { label: 'before' });
    expect(created.status).toBe(200);
    const verify = await owner.request('POST', `/api/guilds/${h.guild.id}/backups/${created.json.id}/verify`, {});
    expect(verify.json.ok).toBe(true);

    h.fake.actAs(h.owner.id).deleteRole(h.guild.id, extra.id);
    await sleep(150);
    const preview = await owner.request('POST', `/api/guilds/${h.guild.id}/backups/${created.json.id}/preview`, { roles: true, channels: true });
    expect(preview.status).toBe(200);
    expect(preview.json.plan.ops.some((o: any) => o.kind === 'role.create' && o.title.includes('Restorable'))).toBe(true);
    expect(preview.json.plan.ops.some((o: any) => o.kind === 'channel.delete' || o.kind === 'role.delete')).toBe(false);
    const restore = await owner.request('POST', `/api/guilds/${h.guild.id}/backups/${created.json.id}/restore`, { roles: true, channels: true });
    expect(restore.status).toBe(200);
    await h.fake.waitFor(() => [...h.fake.guild(h.guild.id).roles.values()].some((r) => r.name === 'Restorable' && r.color === 0x123456), 8000);

    const [row] = await h.app.core.db.select().from(backups).where(eq(backups.id, created.json.id));
    await h.app.core.db.update(backups).set({ data: { ...(row!.data as object), guildId: 'tampered' } }).where(eq(backups.id, created.json.id));
    expect((await owner.request('POST', `/api/guilds/${h.guild.id}/backups/${created.json.id}/verify`, {})).json.ok).toBe(false);
  });

  it('analytics: aggregated series and CSV export', async () => {
    for (let i = 0; i < 3; i++) h.fake.postMessage(h.general, h.member.id, `analytics message ${i} with enough text`);
    await sleep(300);
    await h.app.core.stats.flush();
    const owner = await h.login(h.owner);
    const overview = await owner.request('GET', `/api/guilds/${h.guild.id}/analytics/overview`);
    expect(overview.json.totals.messages).toBeGreaterThanOrEqual(3);
    expect(overview.json.series['active.users'][0].value).toBeGreaterThanOrEqual(1);
    const csv = await owner.request('GET', `/api/guilds/${h.guild.id}/analytics/export.csv`);
    expect(String(csv.headers['content-type'])).toContain('text/csv');
    expect(String(csv.json).split('\r\n')[0]).toContain('"date","members.join"');
  });

  it('system health reports bot, database and jobs', async () => {
    const owner = await h.login(h.owner);
    const res = await owner.request('GET', `/api/guilds/${h.guild.id}/system/health`);
    expect(res.status).toBe(200);
    expect(res.json.bot.online).toBe(true);
    expect(typeof res.json.database.pingMs).toBe('number');
    expect(res.json.process.rssBytes).toBeGreaterThan(0);
    const mod = await h.login(h.moderator);
    expect((await mod.request('GET', `/api/guilds/${h.guild.id}/system/health`)).status).toBe(403);
  });

  it('live updates over WebSocket respect origin and permissions', async () => {
    await h.app.http.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.http.server.address() as { port: number }).port;
    const owner = await h.login(h.owner);
    const bad = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, { headers: { cookie: owner.cookie, origin: 'https://evil.example' } });
    const rejected = await new Promise<boolean>((resolve) => {
      bad.on('unexpected-response', () => resolve(true));
      bad.on('open', () => resolve(false));
      bad.on('error', () => resolve(true));
    });
    expect(rejected).toBe(true);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, { headers: { cookie: owner.cookie, origin: ORIGIN } });
    const messages: any[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'subscribe', guildId: h.guild.id }));
    await h.fake.waitFor(() => messages.some((m) => m.type === 'subscribed'));
    await owner.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'note', userId: h.member.id, text: 'live test' });
    await h.fake.waitFor(() => messages.some((m) => m.type === 'event' && m.event === 'case.created'));
    ws.close();
  });
});

describe('privacy: deleting a member’s data stays inside one server', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => h?.stop());

  it('removes the member’s votes in this server only and recounts totals', async () => {
    const db = h.app.core.db;
    const other = '999999999999999999';
    const voter = h.member.id;
    const [mine, theirs] = await db
      .insert(suggestions)
      .values([
        { guildId: h.guild.id, number: 1, authorId: h.owner.id, authorTag: 'founder', content: 'Here', upvotes: 2, downvotes: 0 },
        { guildId: other, number: 1, authorId: h.owner.id, authorTag: 'founder', content: 'Elsewhere', upvotes: 1, downvotes: 0 },
      ])
      .returning();
    await db.insert(suggestionVotes).values([
      { suggestionId: mine!.id, userId: voter, value: 1 },
      { suggestionId: mine!.id, userId: h.owner.id, value: 1 },
      { suggestionId: theirs!.id, userId: voter, value: 1 },
    ]);
    const result = await h.app.modules.retention.deleteUser(h.guild.id, voter, h.owner.id, false);
    expect(result.votes).toBe(1);
    const left = await db.select().from(suggestionVotes).where(eq(suggestionVotes.userId, voter));
    expect(left.map((v) => v.suggestionId)).toEqual([theirs!.id]);
    const [after] = await db.select().from(suggestions).where(eq(suggestions.id, mine!.id));
    expect(after!.upvotes).toBe(1);
    const [untouched] = await db.select().from(suggestions).where(eq(suggestions.id, theirs!.id));
    expect(untouched!.upvotes).toBe(1);
  });
});
