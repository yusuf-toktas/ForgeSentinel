import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permissions as P } from '@forge/fake-discord';
import { eq } from 'drizzle-orm';
import { automationRuns, giveaways, jobs, memberXp, tickets } from '../src/db/schema';
import { startHarness, sleep, type Harness } from './harness';

describe('community modules', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => h?.stop());

  const customIds = (m: { components: any[] }) => m.components.flatMap((r: any) => r.components.map((c: any) => c.custom_id));

  it('tickets: panel → private channel → claim → close with a private transcript → rating', async () => {
    await h.app.core.configs.patch(h.guild.id, 'tickets', { enabled: true, maxOpenPerUser: 1, cooldownSeconds: 0, categories: [{ key: 'general', name: 'General help', staffRoleIds: [h.roles.moderator.id], questions: [] }] }, null);
    const owner = await h.login(h.owner);
    const panel = await owner.request('POST', `/api/guilds/${h.guild.id}/ticket-panels`, { name: 'Help', channelId: h.general, title: 'Need help?', categoryKeys: ['general'] });
    expect(panel.status).toBe(200);
    const msg = h.fake.messages.get(h.general)!.get(panel.json.messageId)!;
    h.fake.click(h.guild.id, h.general, h.member.id, msg.id, 'fs:ticket:open:general');
    const g = h.fake.guild(h.guild.id);
    const channel = await h.fake.waitFor(() => [...g.channels.values()].find((c) => c.name === 'ticket-0001'));
    const ow = (id: string) => channel.permission_overwrites.find((o) => o.id === id);
    expect(BigInt(ow(g.id)!.deny) & P.ViewChannel).toBe(P.ViewChannel);
    expect(BigInt(ow(h.member.id)!.allow) & P.ViewChannel).toBe(P.ViewChannel);
    expect(BigInt(ow(h.roles.moderator.id)!.allow) & P.ViewChannel).toBe(P.ViewChannel);
    // Limit: one open ticket per member (refused whether the first one is finished or still being created).
    const second = h.fake.click(h.guild.id, h.general, h.member.id, msg.id, 'fs:ticket:open:general');
    const reply = await h.fake.waitFor(() => {
      const text = JSON.stringify(h.fake.interactions.get(second));
      return /already (have|being created)/.test(text) ? text : null;
    });
    expect(reply).toMatch(/already (have|being created)/);

    h.fake.postMessage(channel.id, h.member.id, 'My game crashes <script>alert(1)</script>');
    const [ticket] = await h.app.core.db.select().from(tickets).where(eq(tickets.channelId, channel.id));
    const mod = await h.login(h.moderator);
    expect((await mod.request('POST', `/api/guilds/${h.guild.id}/tickets/${ticket!.id}/actions`, { action: 'claim' })).status).toBe(200);
    const closed = await mod.request('POST', `/api/guilds/${h.guild.id}/tickets/${ticket!.id}/actions`, { action: 'close', reason: 'Solved' });
    expect(closed.json.status).toBe('closed');
    expect(closed.json.transcriptMessages).toBeGreaterThan(0);
    const transcript = await mod.request('GET', `/api/guilds/${h.guild.id}/tickets/${ticket!.id}/transcript`);
    expect(transcript.status).toBe(200);
    expect(String(transcript.headers['content-security-policy'])).toContain('sandbox');
    expect(transcript.json).toContain('&lt;script&gt;');
    expect(transcript.json).not.toContain('<script>alert');
    // Members without access never see transcripts.
    const member = await h.login(h.member);
    expect((await member.request('GET', `/api/guilds/${h.guild.id}/tickets/${ticket!.id}/transcript`)).status).toBe(404);
    // Only the opener can rate.
    const closeMsg = h.fake.channelMessages(channel.id).find((m) => customIds(m).some((id: string) => id?.startsWith('fs:ticket:rate')))!;
    h.fake.click(h.guild.id, channel.id, h.member.id, closeMsg.id, `fs:ticket:rate:${ticket!.id}:5`);
    await h.fake.waitFor(async () => (await h.app.core.db.select().from(tickets).where(eq(tickets.id, ticket!.id)))[0]!.rating === 5);
  });

  it('tickets: a double click opens only one ticket', async () => {
    const owner = await h.login(h.owner);
    const panel = await owner.request('POST', `/api/guilds/${h.guild.id}/ticket-panels`, { name: 'Race', channelId: h.general, title: 'Help', categoryKeys: ['general'] });
    const msg = h.fake.messages.get(h.general)!.get(panel.json.messageId)!;
    const opener = h.admin.id;
    const count = () => h.app.core.db.select().from(tickets).where(eq(tickets.openerId, opener)).then((rows) => rows.length);
    // Two clicks before the first ticket exists in the database.
    const a = h.fake.click(h.guild.id, h.general, opener, msg.id, 'fs:ticket:open:general');
    const b = h.fake.click(h.guild.id, h.general, opener, msg.id, 'fs:ticket:open:general');
    await h.fake.waitFor(() => [a, b].every((id) => /Your ticket|already/.test(JSON.stringify(h.fake.interactions.get(id)))), 15_000);
    await sleep(200);
    expect(await count()).toBe(1);
  });

  it('welcome: posts a generated card for new members', async () => {
    await h.app.core.configs.patch(h.guild.id, 'welcome', { enabled: true, channelId: h.general }, null);
    const newbie = h.fake.createUser('newbie', { avatar: 'n1', createdAt: Date.now() - 500 * 86_400_000 });
    h.fake.join(h.guild.id, newbie);
    const welcome = await h.fake.waitFor(() => h.fake.channelMessages(h.general).find((m) => m.content.includes(newbie.id) && m.attachments.length));
    expect(welcome.attachments[0]!.filename).toBe('welcome.png');
  });

  it('leveling: XP with cooldown, level-up rewards with safe roles only', async () => {
    const reward = h.fake.addRole(h.guild.id, 'Level 1', 0n, { position: 1 });
    await sleep(100);
    await h.app.core.configs.patch(h.guild.id, 'leveling', { enabled: true, cooldownSeconds: 10, rewards: [{ level: 1, roleId: reward.id }] }, null);
    const talker = h.fake.createUser('talker', { avatar: 't', createdAt: Date.now() - 500 * 86_400_000 });
    h.fake.addMember(h.guild.id, talker.id);
    await sleep(100);
    h.fake.postMessage(h.general, talker.id, 'hello everyone, nice to meet you');
    const row = await h.fake.waitFor(async () => (await h.app.core.db.select().from(memberXp).where(eq(memberXp.userId, talker.id)))[0]);
    expect(row.xp).toBeGreaterThanOrEqual(15);
    expect(row.xp).toBeLessThanOrEqual(25);
    h.fake.postMessage(h.general, talker.id, 'another message right away');
    await sleep(400);
    expect((await h.app.core.db.select().from(memberXp).where(eq(memberXp.userId, talker.id)))[0]!.xp).toBe(row.xp);

    const climber = h.fake.createUser('climber', { avatar: 'c', createdAt: Date.now() - 500 * 86_400_000 });
    h.fake.addMember(h.guild.id, climber.id);
    await sleep(100);
    await h.app.modules.leveling.setXp(h.app.core.client.guilds.cache.get(h.guild.id)!, climber.id, 'set', 95, h.owner.id);
    h.fake.postMessage(h.general, climber.id, 'level me up please');
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).members.get(climber.id)!.roles.includes(reward.id));
    const card = await (await h.login(h.owner)).request('GET', `/api/guilds/${h.guild.id}/leveling/rank-card/${climber.id}`);
    expect(card.status).toBe(200);
    expect(card.headers['content-type']).toBe('image/png');
  });

  it('suggestions: post, vote (toggle), staff status', async () => {
    await h.app.core.configs.patch(h.guild.id, 'suggestions', { enabled: true, channelId: h.general, cooldownSeconds: 0, createThreads: false }, null);
    const id = h.fake.slash(h.guild.id, h.general, h.member.id, 'suggest', [{ name: 'idea', type: 3, value: 'Add a dark mode to the mod manager' }]);
    await h.fake.waitFor(() => h.fake.interactions.get(id)!.edits.length > 0);
    const post = h.fake.channelMessages(h.general).find((m) => JSON.stringify(m.embeds).includes('Suggestion #1'))!;
    const up = customIds(post).find((c: string) => c.startsWith('fs:sugg:up'));
    h.fake.click(h.guild.id, h.general, h.moderator.id, post.id, up);
    await h.fake.waitFor(() => h.fake.interactions.size > 0 && JSON.stringify(h.fake.messages.get(h.general)!.get(post.id)!.embeds).includes('👍 1'));
    const owner = await h.login(h.owner);
    const list = await owner.request('GET', `/api/guilds/${h.guild.id}/suggestions`);
    const s = list.json.items[0];
    expect(s.upvotes).toBe(1);
    const updated = await owner.request('PATCH', `/api/guilds/${h.guild.id}/suggestions/${s.id}`, { status: 'planned', note: 'On the roadmap' });
    expect(updated.json.status).toBe('planned');
    expect(JSON.stringify(h.fake.messages.get(h.general)!.get(post.id)!.embeds)).toContain('Planned');
  });

  it('giveaways: requirements, secure draw, reroll, and recovery after a restart', async () => {
    const owner = await h.login(h.owner);
    const created = await owner.request('POST', `/api/guilds/${h.guild.id}/giveaways`, { channelId: h.general, prize: 'Steam key', winnerCount: 1, durationSeconds: 3600 });
    expect(created.status).toBe(200);
    const entrants = [h.member, h.moderator, h.admin];
    for (const u of entrants) h.fake.click(h.guild.id, h.general, u.id, created.json.messageId, `fs:gw:join:${created.json.id}`);
    await h.fake.waitFor(async () => (await h.app.core.db.select().from(giveaways).where(eq(giveaways.id, created.json.id)))[0]!.entryCount === 3);
    const ended = await owner.request('POST', `/api/guilds/${h.guild.id}/giveaways/${created.json.id}/end`, {});
    expect(ended.json.winners).toHaveLength(1);
    expect(entrants.map((u) => u.id)).toContain(ended.json.winners[0]);
    const reroll = await owner.request('POST', `/api/guilds/${h.guild.id}/giveaways/${created.json.id}/reroll`, { count: 1 });
    expect(reroll.json.winners[0]).not.toBe(ended.json.winners[0]);

    const timed = await owner.request('POST', `/api/guilds/${h.guild.id}/giveaways`, { channelId: h.general, prize: 'Restart-safe prize', winnerCount: 1, durationSeconds: 120 });
    h = await h.restart();
    await h.app.core.db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(jobs.uniqueKey, `giveaway:${timed.json.id}`));
    await h.app.core.scheduler.poll();
    await h.fake.waitFor(async () => (await h.app.core.db.select().from(giveaways).where(eq(giveaways.id, timed.json.id)))[0]!.status === 'ended');
  });

  it('embed builder: validates, refuses unsafe role buttons, sends and edits', async () => {
    const owner = await h.login(h.owner);
    const invalid = await owner.request('POST', `/api/guilds/${h.guild.id}/embeds/validate`, { payload: { embeds: [{ title: 'x'.repeat(300) }] } });
    expect(invalid.json.issues.length).toBeGreaterThan(0);
    const unsafe = await owner.request('POST', `/api/guilds/${h.guild.id}/embeds/send`, {
      channelId: h.general,
      payload: { content: 'roles', embeds: [], rows: [{ components: [{ type: 'button', label: 'Admin', style: 'danger', action: { kind: 'role', roleId: h.roles.admin.id, mode: 'toggle' } }] }] },
    });
    expect(unsafe.status).toBe(403);
    const sent = await owner.request('POST', `/api/guilds/${h.guild.id}/embeds/send`, { channelId: h.general, payload: { content: '', embeds: [{ title: 'Patch notes', description: 'v1', fields: [] }], rows: [] } });
    expect(sent.status).toBe(200);
    const edited = await owner.request('PUT', `/api/guilds/${h.guild.id}/embeds/messages/${sent.json.id}`, { payload: { content: '', embeds: [{ title: 'Patch notes', description: 'v2', fields: [] }], rows: [] } });
    expect(edited.status).toBe(200);
    expect(JSON.stringify(h.fake.messages.get(h.general)!.get(sent.json.messageId)!.embeds)).toContain('v2');
  });

  it('custom commands: guild slash command with variables, and text triggers', async () => {
    const owner = await h.login(h.owner);
    const created = await owner.request('POST', `/api/guilds/${h.guild.id}/custom-commands`, { name: 'hello', kind: 'slash', description: 'Say hi', response: { content: 'Hi {user}!', embeds: [], rows: [] }, ephemeral: true });
    expect(created.status).toBe(200);
    expect(h.fake.guildCommands.get(h.guild.id)?.map((c) => c.name)).toEqual(['hello']);
    const id = h.fake.slash(h.guild.id, h.general, h.member.id, 'hello');
    await h.fake.waitFor(() => h.fake.interactions.get(id)!.responses.length > 0);
    expect(h.fake.interactions.get(id)!.responses[0]!.data.content).toBe(`Hi <@${h.member.id}>!`);
    await owner.request('POST', `/api/guilds/${h.guild.id}/custom-commands`, { name: '!rules', kind: 'text', matchType: 'exact', response: { content: 'Read the rules, {user.name}.', embeds: [], rows: [] } });
    h.fake.postMessage(h.general, h.member.id, '!rules');
    await h.fake.waitFor(() => h.fake.channelMessages(h.general).some((m) => m.content === 'Read the rules, member.'));
  });

  it('automations: run on events, never loop, and support dry-run tests', async () => {
    const owner = await h.login(h.owner);
    const r1 = h.fake.addRole(h.guild.id, 'R1', 0n, { position: 1 });
    const r2 = h.fake.addRole(h.guild.id, 'R2', 0n, { position: 1 });
    await sleep(100);
    const a = await owner.request('POST', `/api/guilds/${h.guild.id}/automations`, { name: 'R1 gives R2', trigger: { type: 'role_added', roleId: r1.id }, actions: [{ type: 'add_role', roleId: r2.id }] });
    const b = await owner.request('POST', `/api/guilds/${h.guild.id}/automations`, { name: 'R2 gives R1', trigger: { type: 'role_added', roleId: r2.id }, actions: [{ type: 'add_role', roleId: r1.id }] });
    expect(a.status).toBe(200);
    // A human gives R1 → A runs once; B must not be triggered by A's own change.
    h.fake.actAs(h.owner.id).addRoleToMember(h.guild.id, h.member.id, r1.id);
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).members.get(h.member.id)!.roles.includes(r2.id));
    await sleep(500);
    const runsA = await h.app.core.db.select().from(automationRuns).where(eq(automationRuns.automationId, a.json.id));
    const runsB = await h.app.core.db.select().from(automationRuns).where(eq(automationRuns.automationId, b.json.id));
    expect(runsA.filter((r) => r.status === 'success')).toHaveLength(1);
    expect(runsB).toHaveLength(0);

    const greet = await owner.request('POST', `/api/guilds/${h.guild.id}/automations`, { name: 'Greet', trigger: { type: 'member_join' }, actions: [{ type: 'send_message', target: 'channel', channelId: h.general, payload: { content: 'Automation hello {user}', embeds: [], rows: [] } }] });
    const dry = await owner.request('POST', `/api/guilds/${h.guild.id}/automations/${greet.json.id}/test`, {});
    expect(dry.json.status).toBe('dry_run');
    expect(h.fake.channelMessages(h.general).some((m) => m.content.startsWith('Automation hello'))).toBe(false);
    const joiner = h.fake.createUser('joiner', { avatar: 'j', createdAt: Date.now() - 500 * 86_400_000 });
    h.fake.join(h.guild.id, joiner);
    await h.fake.waitFor(() => h.fake.channelMessages(h.general).some((m) => m.content === `Automation hello <@${joiner.id}>`));
  });
});
