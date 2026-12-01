import { FakeDiscord, Permissions as P } from '@forge/fake-discord';
import { normalizeName } from '@forge/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { backups } from '../src/db/schema';
import { BOT_PERMS, startHarness, type Harness, type World } from './harness';

function adminWorld(fake: FakeDiscord, opts: { botAdmin: boolean; preexisting?: string[] }): World {
  const owner = fake.createUser('founder', { avatar: 'o' });
  const guild = fake.createGuild('Old Name', owner);
  const botRole = fake.addBot(guild.id, opts.botAdmin ? BOT_PERMS | P.Administrator : BOT_PERMS);
  const general = fake.addChannel(guild.id, 'general').id;
  for (const name of opts.preexisting ?? []) fake.addChannel(guild.id, name);
  const placeholder = fake.createUser('nobody');
  return { fake, guild, owner, admin: owner, moderator: owner, member: placeholder, outsider: placeholder, roles: { admin: botRole, moderator: botRole, bot: botRole }, general };
}

describe('Server Builder: Survivor Forge (bot with Administrator)', () => {
  let h: Harness;
  beforeAll(async () => {
    const fake = new FakeDiscord();
    await fake.start();
    h = await startHarness({ world: adminWorld(fake, { botAdmin: true, preexisting: ['rules'] }) });
  });
  afterAll(async () => h?.stop());

  it('previews the full template with a diff', async () => {
    const s = await h.login(h.owner);
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/builder/plan`, { templateId: 'survivor-forge', options: {} });
    expect(res.status).toBe(200);
    const ops = res.json.plan.ops as { id: string; kind: string }[];
    expect(ops.filter((o) => o.kind === 'role.create')).toHaveLength(17);
    expect(ops.filter((o) => o.kind === 'category.create')).toHaveLength(8);
    // "general" and "rules" already exist: they are adopted, not duplicated.
    expect(ops.filter((o) => o.kind === 'channel.create')).toHaveLength(33);
    expect(ops.some((o) => o.id === 'community.enable')).toBe(true);
  });

  it('builds 8 categories, 35 channels and 17 roles with the right permissions', async () => {
    const plan = await h.app.modules.builder.plan(h.app.core.client.guilds.cache.get(h.guild.id)!, await h.app.modules.builder.getTemplate(h.guild.id, 'survivor-forge'));
    const member = h.app.core.client.guilds.cache.get(h.guild.id)!.members.cache.get(h.owner.id)!;
    const { done } = await h.app.modules.builder.apply(member.guild, await h.app.modules.builder.getTemplate(h.guild.id, 'survivor-forge'), {}, null, member);
    const results = await done;
    const failed = results.filter((r) => r.status === 'failed');
    expect(failed).toEqual([]);
    expect(plan.ops.length).toBeGreaterThan(60);

    const g = h.fake.guild(h.guild.id);
    const channels = [...g.channels.values()];
    const categories = channels.filter((c) => c.type === 4);
    expect(categories.map((c) => normalizeName(c.name))).toEqual(
      expect.arrayContaining(['information', 'community', 'sod2modmanager', 'sod2fontpatch', 'sod2turkishlocalization', 'development', 'voicechannels', 'staff']),
    );
    expect(categories).toHaveLength(8);
    expect(channels.filter((c) => c.type !== 4)).toHaveLength(35);
    expect(channels.filter((c) => c.type === 15)).toHaveLength(5);
    expect(channels.find((c) => normalizeName(c.name) === 'announcements')!.type).toBe(5);
    expect(g.features).toContain('COMMUNITY');
    // No duplicate of pre-existing channels.
    expect(channels.filter((c) => c.type === 0 && normalizeName(c.name) === 'general')).toHaveLength(1);
    expect(channels.filter((c) => normalizeName(c.name) === 'rules')).toHaveLength(1);

    const roles = [...g.roles.values()];
    for (const name of ['Founder', 'Administrator', 'Developer', 'Moderator', 'Contributor', 'Translator', 'Beta Tester', 'Bot', 'Community Member', 'SoD2 Mod Manager', 'SoD2 Font Patch', 'SoD2 Turkish Localization', 'Release Notifications', 'English', 'Türkçe', 'Unverified', 'Quarantine']) {
      expect(roles.some((r) => r.name === name), name).toBe(true);
    }
    const role = (name: string) => roles.find((r) => r.name === name)!;
    expect(role('Administrator').color).toBe(0xe74c3c);
    expect(BigInt(role('Administrator').permissions) & P.Administrator).toBe(0n);
    expect(BigInt(role('Developer').permissions) & (P.BanMembers | P.KickMembers | P.ManageGuild)).toBe(0n);
    // Hierarchy: template roles sit below the bot, in template order.
    const botRole = roles.find((r) => r.managed)!;
    expect(role('Founder').position).toBeLessThan(botRole.position);
    expect(role('Founder').position).toBeGreaterThan(role('Administrator').position);
    expect(role('Moderator').position).toBeGreaterThan(role('Community Member').position);
    // Founder went to the owner only.
    expect(g.members.get(h.owner.id)!.roles).toContain(role('Founder').id);

    // Read-only info channel and private staff category.
    const rules = channels.find((c) => normalizeName(c.name) === 'rules')!;
    const everyoneOw = rules.permission_overwrites.find((o) => o.id === g.id)!;
    expect(BigInt(everyoneOw.deny) & P.SendMessages).toBe(P.SendMessages);
    const staff = categories.find((c) => normalizeName(c.name) === 'staff')!;
    expect(BigInt(staff.permission_overwrites.find((o) => o.id === g.id)!.deny) & P.ViewChannel).toBe(P.ViewChannel);
    expect(staff.permission_overwrites.some((o) => o.id === h.fake.bot.id && (BigInt(o.allow) & P.ViewChannel) !== 0n)).toBe(true);
    // Moderated status tags.
    const bugs = channels.find((c) => normalizeName(c.name) === 'managerbugs')!;
    expect(bugs.available_tags!.filter((t) => t.moderated).map((t) => t.name).sort()).toEqual(['Confirmed', 'Fixed']);
    // Onboarding with the three questions, info messages, panels.
    expect(g.onboarding.enabled).toBe(true);
    expect(g.onboarding.prompts).toHaveLength(3);
    const welcome = channels.find((c) => normalizeName(c.name) === 'welcome')!;
    expect(h.fake.channelMessages(welcome.id).length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(h.fake.channelMessages(welcome.id))).not.toMatch(/\{#[a-z-]+\}/);
    expect([...g.automod.values()].length).toBe(3);
    const verification = await h.app.core.configs.get(h.guild.id, 'verification');
    expect(verification.enabled).toBe(true);
    expect(verification.unverifiedRoleId).toBe(role('Unverified').id);
  });

  it('is idempotent: running it again creates nothing new', async () => {
    const g = h.fake.guild(h.guild.id);
    const before = { channels: g.channels.size, roles: g.roles.size, messages: [...h.fake.messages.values()].reduce((n, m) => n + m.size, 0), automod: g.automod.size };
    const guild = h.app.core.client.guilds.cache.get(h.guild.id)!;
    const template = await h.app.modules.builder.getTemplate(h.guild.id, 'survivor-forge');
    const plan = await h.app.modules.builder.plan(guild, template);
    expect(plan.summary.create).toBe(0);
    const { done } = await h.app.modules.builder.apply(guild, template, {}, null, guild.members.cache.get(h.owner.id)!);
    const results = await done;
    expect(results.filter((r) => r.status === 'failed')).toEqual([]);
    expect(g.channels.size).toBe(before.channels);
    expect(g.roles.size).toBe(before.roles);
    expect([...h.fake.messages.values()].reduce((n, m) => n + m.size, 0)).toBe(before.messages);
    expect(g.automod.size).toBe(before.automod);
  });
});

describe('Server Builder without Administrator', () => {
  let h: Harness;
  beforeAll(async () => {
    const fake = new FakeDiscord();
    await fake.start();
    h = await startHarness({ world: adminWorld(fake, { botAdmin: false }) });
  });
  afterAll(async () => h?.stop());

  it('degrades safely: Community becomes a manual step and announcements start as text', async () => {
    const guild = h.app.core.client.guilds.cache.get(h.guild.id)!;
    const template = await h.app.modules.builder.getTemplate(h.guild.id, 'survivor-forge');
    const plan = await h.app.modules.builder.plan(guild, template);
    expect(plan.ops.some((o) => o.id === 'manual:community')).toBe(true);
    expect(plan.ops.some((o) => o.id === 'manual:onboarding')).toBe(true);
    const { done } = await h.app.modules.builder.apply(guild, template, {}, null, guild.members.cache.get(h.owner.id)!);
    const results = await done;
    expect(results.filter((r) => r.status === 'failed').map((r) => `${r.opId}: ${r.error}`)).toEqual([]);
    const g = h.fake.guild(h.guild.id);
    expect([...g.channels.values()].filter((c) => c.type !== 4)).toHaveLength(35);
    expect([...g.channels.values()].find((c) => normalizeName(c.name) === 'announcements')!.type).toBe(0);
    expect(g.features).not.toContain('COMMUNITY');
    // Roles whose permissions the bot does not hold are created without them (reported as warnings).
    expect(plan.warnings.some((w) => w.includes('Administrator'))).toBe(true);
  });

  it('respects Discord rate limits while creating many channels', async () => {
    const g = h.fake.guild(h.guild.id);
    const guild = h.app.core.client.guilds.cache.get(h.guild.id)!;
    // Simulate Discord's channel-creation bucket and a fresh template run on new keys.
    h.fake.routeLimits = [{ method: 'POST', match: /^\/guilds\/\d+\/channels$/, limit: 5, windowMs: 1000 }];
    const template = await h.app.modules.builder.getTemplate(h.guild.id, 'survivor-forge');
    const copy = { ...template, id: 'rate-limit-copy', categories: template.categories.map((c) => ({ ...c, key: `rl-${c.key}`, name: `RL ${c.name}`, channels: c.channels.map((ch) => ({ ...ch, key: `rl-${ch.key}`, name: `rl-${ch.name}`, messages: [] })) })), roles: [], rolePanels: [], ticketPanels: [], modules: {}, accessPolicy: [], integrations: [], automod: [], onboarding: undefined, welcomeScreen: undefined, everyonePermissions: undefined, manualSteps: [] };
    copy.guild = {};
    const start = h.fake.requestLog.length;
    const { done } = await h.app.modules.builder.apply(guild, copy as any, { applyModules: false }, null, guild.members.cache.get(h.owner.id)!);
    const results = await done;
    expect(results.filter((r) => r.status === 'failed')).toEqual([]);
    expect([...g.channels.values()].filter((c) => c.name.includes('rl-')).length).toBe(35);
    const log = h.fake.requestLog.slice(start);
    const limited = log.filter((r) => r.status === 429).length;
    // discord.js honours the rate-limit headers, so at most a handful of requests hit 429.
    expect(limited).toBeLessThanOrEqual(3);
    // Global ceiling: never more than 50 requests in any one-second window.
    for (const r of log) expect(log.filter((x) => x.at >= r.at && x.at < r.at + 1000).length).toBeLessThanOrEqual(50);
    h.fake.routeLimits = [];
  }, 60_000);
});

describe('Server Builder over HTTP', () => {
  let h: Harness;
  beforeAll(async () => {
    const fake = new FakeDiscord();
    await fake.start();
    h = await startHarness({ world: adminWorld(fake, { botAdmin: true }) });
  });
  afterAll(async () => h?.stop());

  it('takes a restorable backup before a build changes anything', async () => {
    const s = await h.login(h.owner);
    const before = h.fake.requestLog.length;
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/builder/apply`, { templateId: 'survivor-forge', options: {}, opIds: null });
    expect(res.status).toBe(200);
    expect(res.json.runId).toBeGreaterThan(0);
    const rows = await h.app.core.db.select().from(backups).where(and(eq(backups.guildId, h.guild.id), eq(backups.kind, 'pre_build')));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toContain('Survivor Forge');
    await h.fake.waitFor(() => !h.app.modules.builder.isRunning(h.guild.id), 60_000);
    // The snapshot exists before the build's first write to Discord.
    const firstWrite = h.fake.requestLog.slice(before).find((r) => r.method !== 'GET');
    expect(firstWrite).toBeDefined();
    expect(firstWrite!.at).toBeGreaterThanOrEqual(rows[0]!.createdAt.getTime());
  }, 90_000);
});
