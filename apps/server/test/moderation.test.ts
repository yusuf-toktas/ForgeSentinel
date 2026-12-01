import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permissions as P } from '@forge/fake-discord';
import { startHarness, sleep, type Harness } from './harness';

const reply = (h: Harness, id: string) => {
  const rec = h.fake.interactions.get(id)!;
  return JSON.stringify([...rec.edits, ...rec.responses.map((r) => r.data ?? {})]);
};

describe('moderation', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.stop();
  });

  it('bans through /ban, records a case and respects the reason', async () => {
    const target = h.fake.createUser('spammer');
    h.fake.join(h.guild.id, target);
    await sleep(50);
    const id = h.fake.slash(h.guild.id, h.general, h.moderator.id, 'ban', [
      { name: 'user', type: 6, value: target.id },
      { name: 'reason', type: 3, value: 'Spam links' },
    ]);
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).bans.has(target.id));
    await h.fake.waitFor(() => h.fake.interactions.get(id)!.edits.length > 0);
    expect(reply(h, id)).toContain('case #1');
    const s = await h.login(h.moderator);
    const cases = await s.request('GET', `/api/guilds/${h.guild.id}/cases`);
    expect(cases.json.items[0]).toMatchObject({ caseNumber: 1, type: 'ban', targetId: target.id, moderatorId: h.moderator.id, reason: 'Spam links', status: 'active', source: 'command' });
  });

  it('refuses to let a moderator act on someone above them (role hierarchy)', async () => {
    const id = h.fake.slash(h.guild.id, h.general, h.moderator.id, 'kick', [{ name: 'user', type: 6, value: h.admin.id }]);
    await h.fake.waitFor(() => h.fake.interactions.get(id)!.edits.length > 0);
    expect(reply(h, id)).toContain('⛔');
    expect(h.fake.guild(h.guild.id).members.has(h.admin.id)).toBe(true);
  });

  it('refuses commands from members without the policy permission', async () => {
    const id = h.fake.slash(h.guild.id, h.general, h.member.id, 'ban', [{ name: 'user', type: 6, value: h.moderator.id }]);
    await h.fake.waitFor(() => h.fake.interactions.get(id)!.responses.length > 0);
    expect(reply(h, id)).toContain('moderation.act');
    expect(h.fake.guild(h.guild.id).bans.has(h.moderator.id)).toBe(false);
  });

  it('times out from the dashboard with Discord parity checks', async () => {
    const s = await h.login(h.moderator);
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'timeout', userId: h.member.id, durationSeconds: 600, reason: 'Calm down' });
    expect(res.status).toBe(200);
    expect(res.json.case.type).toBe('timeout');
    expect(h.fake.guild(h.guild.id).members.get(h.member.id)!.communication_disabled_until).not.toBeNull();
    // A moderator without Ban Members in Discord cannot ban via the dashboard either.
    h.fake.guild(h.guild.id).roles.get(h.roles.moderator.id)!.permissions = (P.KickMembers | P.ModerateMembers).toString();
    h.fake.dispatch('GUILD_ROLE_UPDATE', { guild_id: h.guild.id, role: h.fake.guild(h.guild.id).roles.get(h.roles.moderator.id) });
    await sleep(50);
    const denied = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'ban', userId: h.member.id });
    expect(denied.status).toBe(403);
    h.fake.guild(h.guild.id).roles.get(h.roles.moderator.id)!.permissions = (P.KickMembers | P.BanMembers | P.ModerateMembers | P.ManageMessages).toString();
    h.fake.dispatch('GUILD_ROLE_UPDATE', { guild_id: h.guild.id, role: h.fake.guild(h.guild.id).roles.get(h.roles.moderator.id) });
    await sleep(50);
  });

  it('warns and escalates according to the warning ladder', async () => {
    await h.app.core.configs.patch(h.guild.id, 'moderation', { warnEscalation: [{ warnings: 2, action: 'timeout', durationMinutes: 5 }] }, null);
    const target = h.fake.createUser('repeat-offender');
    h.fake.join(h.guild.id, target);
    await sleep(50);
    const s = await h.login(h.moderator);
    const first = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'warn', userId: target.id, reason: 'one' });
    expect(first.json.escalation).toBeNull();
    const second = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'warn', userId: target.id, reason: 'two' });
    expect(second.json.activeWarnings).toBe(2);
    expect(second.json.escalation.type).toBe('timeout');
    const unwarn = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'unwarn', caseNumber: first.json.case.caseNumber });
    expect(unwarn.json.case.type).toBe('unwarn');
  });

  it('keeps temporary bans across a restart and lifts them when due', async () => {
    const target = h.fake.createUser('temp-banned');
    h.fake.join(h.guild.id, target);
    await sleep(50);
    const s = await h.login(h.moderator);
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/actions`, { type: 'ban', userId: target.id, durationSeconds: 60, reason: 'cool off' });
    expect(res.status).toBe(200);
    expect(h.fake.guild(h.guild.id).bans.has(target.id)).toBe(true);
    // Restart the whole application on the same database, then move the job into the past.
    h = await h.restart();
    const { jobs } = await import('../src/db/schema');
    const { eq } = await import('drizzle-orm');
    await h.app.core.db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(jobs.type, 'mod.unban'));
    await h.app.core.scheduler.poll();
    await h.fake.waitFor(() => !h.fake.guild(h.guild.id).bans.has(target.id));
    const cases = await (await h.login(h.moderator)).request('GET', `/api/guilds/${h.guild.id}/cases?userId=${target.id}`);
    expect(cases.json.items.map((c: any) => c.type)).toEqual(['unban', 'tempban']);
    expect(cases.json.items[1].status).toBe('expired');
  });

  it('isolates guilds: case numbers and data never leak across servers', async () => {
    const otherOwner = h.fake.createUser('other-owner');
    const other = h.fake.createGuild('Other Guild', otherOwner);
    h.fake.addBot(other.id, (1n << 53n) - 1n - P.Administrator);
    h.fake.addMember(other.id, h.member.id, { silent: true });
    h.fake.dispatch('GUILD_CREATE', { ...JSON.parse(JSON.stringify((h.fake as any).guildJson(other, true))) });
    await h.fake.waitFor(() => h.app.core.client.guilds.cache.has(other.id));
    await h.app.core.client.guilds.cache.get(other.id)!.members.fetch();
    const otherSession = await h.login(otherOwner);
    const created = await otherSession.request('POST', `/api/guilds/${other.id}/actions`, { type: 'note', userId: h.member.id, text: 'SECRET-OF-OTHER-GUILD' });
    expect(created.status).toBe(200);
    expect(created.json.case.caseNumber).toBe(1);
    const mod = await h.login(h.moderator);
    const own = await mod.request('GET', `/api/guilds/${h.guild.id}/cases/1`);
    expect(JSON.stringify(own.json)).not.toContain('SECRET-OF-OTHER-GUILD');
    const cross = await mod.request('GET', `/api/guilds/${other.id}/cases/1`);
    expect(cross.status).toBe(404);
    const search = await mod.request('GET', `/api/guilds/${h.guild.id}/cases?q=SECRET`);
    expect(search.json.total).toBe(0);
  });
});
