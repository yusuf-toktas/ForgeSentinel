import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permissions as P, type FakeRole } from '@forge/fake-discord';
import { eq } from 'drizzle-orm';
import { securityIncidents, verifications } from '../src/db/schema';
import { startHarness, sleep, type Harness } from './harness';

describe('security engine', () => {
  let h: Harness;
  let unverified: FakeRole;
  let quarantine: FakeRole;
  let community: FakeRole;

  beforeAll(async () => {
    h = await startHarness();
    unverified = h.fake.addRole(h.guild.id, 'Unverified', 0n, { position: 1 });
    quarantine = h.fake.addRole(h.guild.id, 'Quarantine', 0n, { position: 1 });
    community = h.fake.addRole(h.guild.id, 'Community Member', 0n, { position: 1 });
    await sleep(100);
    await h.app.core.configs.patch(h.guild.id, 'verification', { unverifiedRoleId: unverified.id, quarantineRoleId: quarantine.id, verifiedRoleIds: [community.id] }, null);
  });
  afterAll(async () => {
    await h?.stop();
  });

  const incidents = (kind: string) => h.app.core.db.select().from(securityIncidents).where(eq(securityIncidents.kind, kind));

  it('detects a raid wave, quarantines it reversibly and never bans automatically', async () => {
    await h.app.core.configs.patch(h.guild.id, 'antiraid', { observeOnly: false, elevatedJoins: 4, highJoins: 8, windowSeconds: 60 }, null);
    const raiders = Array.from({ length: 9 }, (_, i) => h.fake.createUser(`raider${1000 + i}`));
    for (const u of raiders) h.fake.join(h.guild.id, u);
    await h.fake.waitFor(async () => (await incidents('raid')).length > 0);
    await sleep(1500);
    const [incident] = await incidents('raid');
    expect(incident!.severity).toBe('critical');
    expect(incident!.observeOnly).toBe(false);
    const g = h.fake.guild(h.guild.id);
    const quarantined = raiders.filter((u) => g.members.get(u.id)?.roles.includes(quarantine.id));
    expect(quarantined.length).toBeGreaterThan(0);
    expect(g.bans.size).toBe(0);
    expect(g.incidents_data?.invites_disabled_until).toBeTruthy();
    // Staff can release them (safe recovery).
    const s = await h.login(h.owner);
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/incidents/${incident!.id}/actions`, { action: 'release', userIds: quarantined.map((u) => u.id) });
    expect(res.json.results.every((r: any) => r.ok)).toBe(true);
    expect(g.members.get(quarantined[0]!.id)!.roles).not.toContain(quarantine.id);
    h.app.modules.antiraid.setLevel(h.guild.id, 'normal');
  });

  it('in observe mode it only records and alerts', async () => {
    await h.app.core.configs.patch(h.guild.id, 'antiraid', { observeOnly: true }, null);
    await h.app.core.db.delete(securityIncidents);
    const wave = Array.from({ length: 9 }, (_, i) => h.fake.createUser(`observer${2000 + i}`));
    for (const u of wave) h.fake.join(h.guild.id, u);
    await h.fake.waitFor(async () => (await incidents('raid')).length > 0);
    await sleep(500);
    const [incident] = await incidents('raid');
    expect(incident!.observeOnly).toBe(true);
    const g = h.fake.guild(h.guild.id);
    expect(wave.every((u) => g.members.get(u.id)!.roles.length === 0)).toBe(true);
    h.app.modules.antiraid.setLevel(h.guild.id, 'normal');
  });

  it('stops a nuke: mass channel deletion by an untrusted manager strips their privileges', async () => {
    const manager = h.fake.createUser('rogue-manager');
    const managerRole = h.fake.addRole(h.guild.id, 'Manager', P.ManageChannels | P.ManageRoles, { position: 2 });
    h.fake.addMember(h.guild.id, manager.id, { roles: [managerRole.id] });
    const channels = Array.from({ length: 5 }, (_, i) => h.fake.addChannel(h.guild.id, `victim-${i}`));
    await sleep(150);
    for (const ch of channels) h.fake.actAs(manager.id).deleteChannel(h.guild.id, ch.id);
    await h.fake.waitFor(async () => (await incidents('nuke')).length > 0);
    await h.fake.waitFor(() => !h.fake.guild(h.guild.id).members.get(manager.id)!.roles.includes(managerRole.id), 5000);
    const [incident] = await incidents('nuke');
    expect(incident!.actorId).toBe(manager.id);
    expect((incident!.details as any).deleted.length).toBeGreaterThanOrEqual(4);
  });

  it('reverts an unauthorized privileged role grant immediately', async () => {
    const granter = h.fake.createUser('granter');
    const granterRole = h.fake.addRole(h.guild.id, 'Role Manager', P.ManageRoles, { position: 2 });
    const powerful = h.fake.addRole(h.guild.id, 'Power', P.BanMembers, { position: 1 });
    h.fake.addMember(h.guild.id, granter.id, { roles: [granterRole.id] });
    await sleep(100);
    h.fake.actAs(granter.id).addRoleToMember(h.guild.id, h.member.id, powerful.id);
    await h.fake.waitFor(
      () => !h.fake.guild(h.guild.id).members.get(h.member.id)!.roles.includes(powerful.id),
      5000,
    );

    await h.fake.waitFor(async () => {
      const rows = await incidents('permission_escalation');

      return rows.some(
        (row) =>
          row.guildId === h.guild.id &&
          row.actorId === granter.id &&
          (row.actions as Array<{ action: string; target?: string; ok: boolean }>).some(
            (action) =>
              action.action === 'revert_role_grant' &&
              action.target === `${h.member.id}:${powerful.id}` &&
              action.ok === true,
          ),
      );
    }, 5000);  });

  it('locks down and restores exactly, reporting channels changed meanwhile', async () => {
    const g = h.fake.guild(h.guild.id);
    const chat = h.fake.addChannel(h.guild.id, 'chat-two', 0, { permission_overwrites: [{ id: g.id, type: 0, allow: P.AddReactions.toString(), deny: '0' }] });
    await sleep(100);
    const s = await h.login(h.owner);
    const res = await s.request('POST', `/api/guilds/${h.guild.id}/lockdown`, { reason: 'drill', durationMinutes: 0 });
    expect(res.status).toBe(200);
    expect(res.json.result.locked).toEqual(expect.arrayContaining([h.general, chat.id]));
    const generalOw = g.channels.get(h.general)!.permission_overwrites.find((o) => o.id === g.id)!;
    expect(BigInt(generalOw.deny) & P.SendMessages).toBe(P.SendMessages);
    // Staff edits chat-two by hand during the lockdown.
    const chatOw = g.channels.get(chat.id)!.permission_overwrites.find((o) => o.id === g.id)!;
    chatOw.deny = (BigInt(chatOw.deny) | P.AttachFiles).toString();
    h.fake.dispatch('CHANNEL_UPDATE', g.channels.get(chat.id));
    await sleep(100);
    const lift = await s.request('POST', `/api/guilds/${h.guild.id}/lockdown/lift`, {});
    expect(lift.status).toBe(200);
    expect(lift.json.result.restored).toContain(h.general);
    expect(lift.json.result.conflicts).toContain(chat.id);
    expect(g.channels.get(h.general)!.permission_overwrites.find((o) => o.id === g.id)).toBeUndefined();
    expect(g.incidents_data?.invites_disabled_until ?? null).toBeNull();
  });

  it('removes phishing links (lookalike domain) and times out the sender', async () => {
    const victim = h.fake.createUser('compromised', { avatar: 'x', createdAt: Date.now() - 900 * 86_400_000 });
    h.fake.addMember(h.guild.id, victim.id);
    await sleep(100);
    const msg = h.fake.postMessage(h.general, victim.id, 'Free nitro for everyone: https://dlscord-gift.com/claim');
    await h.fake.waitFor(() => !h.fake.messages.get(h.general)!.has(msg.id));
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).members.get(victim.id)!.communication_disabled_until !== null);
    const safe = h.fake.postMessage(h.general, victim.id, 'Docs: https://discord.com/developers/docs');
    await sleep(300);
    expect(h.fake.messages.get(h.general)!.has(safe.id)).toBe(true);
  });

  it('auto-mod: flooding gets messages removed and escalates to a timeout', async () => {
    const flooder = h.fake.createUser('flooder', { avatar: 'f', createdAt: Date.now() - 900 * 86_400_000 });
    h.fake.addMember(h.guild.id, flooder.id);
    await sleep(100);
    for (let i = 0; i < 12; i++) h.fake.postMessage(h.general, flooder.id, `message number ${i}`);
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).members.get(flooder.id)!.communication_disabled_until !== null, 8000);
  });

  it('role panels refuse privileged roles but hand out safe ones', async () => {
    const s = await h.login(h.owner);
    const base = { name: 'Roles', channelId: h.general, payload: { content: 'Pick roles', embeds: [], rows: [] as any[] } };
    const bad = await s.request('POST', `/api/guilds/${h.guild.id}/role-panels`, {
      ...base,
      payload: { ...base.payload, rows: [{ components: [{ type: 'button', label: 'Admin', action: { kind: 'role', roleId: h.roles.admin.id } }] }] },
    });
    expect(bad.status).toBe(403);
    const pingRole = h.fake.addRole(h.guild.id, 'Ping', 0n, { position: 1 });
    await sleep(100);
    const good = await s.request('POST', `/api/guilds/${h.guild.id}/role-panels`, {
      ...base,
      payload: { ...base.payload, rows: [{ components: [{ type: 'button', label: 'Ping', action: { kind: 'role', roleId: pingRole.id } }] }] },
    });
    expect(good.status).toBe(200);
    const message = h.fake.messages.get(h.general)!.get(good.json.messageId)!;
    const customId = (message.components[0] as any).components[0].custom_id;
    h.fake.click(h.guild.id, h.general, h.member.id, message.id, customId);
    await h.fake.waitFor(() => h.fake.guild(h.guild.id).members.get(h.member.id)!.roles.includes(pingRole.id));
    // A forged custom_id (not present on the message) is ignored.
    h.fake.click(h.guild.id, h.general, h.member.id, message.id, `fs:role:t:${h.roles.admin.id}`);
    await sleep(300);
    expect(h.fake.guild(h.guild.id).members.get(h.member.id)!.roles).not.toContain(h.roles.admin.id);
  });

  it('verification: new members are gated, verify with a button, suspicious ones get a challenge', async () => {
    await h.app.core.configs.patch(h.guild.id, 'verification', { enabled: true, mode: 'all', channelId: h.general }, null);
    await h.app.core.configs.patch(h.guild.id, 'antiraid', { enabled: false }, null);
    const trusted = h.fake.createUser('oldtimer', { avatar: 'z', createdAt: Date.now() - 1000 * 86_400_000, global_name: 'Old Timer' });
    h.fake.join(h.guild.id, trusted);
    const g = h.fake.guild(h.guild.id);
    await h.fake.waitFor(() => g.members.get(trusted.id)?.roles.includes(unverified.id));
    const s = await h.login(h.owner);
    const panel = await s.request('POST', `/api/guilds/${h.guild.id}/verification/panel`, {});
    expect(panel.status).toBe(200);
    const msg = h.fake.messages.get(h.general)!.get(panel.json.messageId)!;
    const verifyId = (msg.components.at(-1) as any).components[0].custom_id;
    h.fake.click(h.guild.id, h.general, trusted.id, msg.id, verifyId);
    await h.fake.waitFor(() => g.members.get(trusted.id)!.roles.includes(community.id));
    expect(g.members.get(trusted.id)!.roles).not.toContain(unverified.id);

    const fresh = h.fake.createUser('user98127365');
    h.fake.join(h.guild.id, fresh);
    await h.fake.waitFor(() => g.members.get(fresh.id)?.roles.includes(unverified.id));
    const clickId = h.fake.click(h.guild.id, h.general, fresh.id, msg.id, verifyId);
    await h.fake.waitFor(() => h.fake.interactions.get(clickId)!.responses.length > 0);
    const [row] = await h.app.core.db.select().from(verifications).where(eq(verifications.userId, fresh.id));
    expect(row!.status).toBe('challenge');
    expect(row!.riskScore).toBeGreaterThanOrEqual(50);
    const answer = (row!.challenge as { answer: number }).answer;
    h.fake.click(h.guild.id, h.general, fresh.id, '1', `fs:verify:ans:${row!.id}:${answer}`);
    await h.fake.waitFor(() => g.members.get(fresh.id)!.roles.includes(community.id));
  });
});
