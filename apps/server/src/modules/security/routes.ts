import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { call, pageQuery, snowflake } from '../../http/validation';
import { fetchMember } from '../../discord/utils';
import type { Core } from '../../types';
import type { ModerationService } from '../moderation/service';
import type { VerificationService } from '../verification/service';
import type { AntiRaidService } from './antiraid';
import type { AntiScamService } from './antiscam';
import type { AutoModService } from './automod';
import { incidentToDTO, type IncidentAction, type IncidentService } from './incidents';
import type { LockdownService } from './lockdown';
import type { QuarantineService } from './quarantine';

export interface SecurityDeps {
  incidents: IncidentService;
  lockdown: LockdownService;
  quarantine: QuarantineService;
  antiraid: AntiRaidService;
  antiscam: AntiScamService;
  automod: AutoModService;
  mod: ModerationService;
  verification: VerificationService;
}

export function registerSecurityRoutes(app: FastifyInstance, g: Guards, core: Core, d: SecurityDeps): void {
  const base = '/api/guilds/:guildId';
  const view = { preHandler: [g.requireAuth, g.guildAccess('security.view')] };
  const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('security.manage')] };

  app.get(`${base}/security/overview`, view, async (req) => {
    const { guild } = ctx(req);
    const [antiraid, antinuke, antiscam, automod, lockdownCfg, lockdown, openIncidents, recent] = await Promise.all([
      core.configs.get(guild.id, 'antiraid'),
      core.configs.get(guild.id, 'antinuke'),
      core.configs.get(guild.id, 'antiscam'),
      core.configs.get(guild.id, 'automod'),
      core.configs.get(guild.id, 'lockdown'),
      d.lockdown.current(guild.id),
      d.incidents.openCount(guild.id),
      d.incidents.list(guild.id, { page: 1, pageSize: 8 }),
    ]);
    const me = guild.members.me!;
    // Members the bot cannot protect against: anyone at or above its highest role.
    const aboveBot = guild.members.cache
      .filter((m) => m.id !== guild.ownerId && !m.user.bot && m.roles.highest.comparePositionTo(me.roles.highest) >= 0)
      .map((m) => ({ id: m.id, tag: m.user.username }));
    return {
      level: d.antiraid.snapshot(guild.id).level,
      lockdown: lockdown ? { id: lockdown.id, reason: lockdown.reason, trigger: lockdown.trigger, activatedAt: lockdown.activatedAt, expiresAt: lockdown.expiresAt } : null,
      openIncidents,
      recentIncidents: recent.items,
      protections: {
        antiraid: { enabled: antiraid.enabled, observeOnly: antiraid.observeOnly },
        antinuke: { enabled: antinuke.enabled, observeOnly: antinuke.observeOnly, response: antinuke.response },
        antiscam: { enabled: antiscam.enabled, action: antiscam.action },
        automod: { enabled: automod.enabled },
        lockdown: { pauseInvites: lockdownCfg.pauseInvites, autoExpireMinutes: lockdownCfg.autoExpireMinutes },
      },
      botHighestRole: { id: me.roles.highest.id, name: me.roles.highest.name, position: me.roles.highest.position },
      membersAboveBot: aboveBot.slice(0, 50),
      feeds: d.antiscam.feeds.status,
    };
  });

  app.get(`${base}/antiraid/state`, view, async (req) => d.antiraid.snapshot(ctx(req).guild.id));

  app.post(`${base}/antiraid/level`, manage, async (req) => {
    const { level } = z.object({ level: z.enum(['normal', 'elevated', 'high']) }).parse(req.body);
    const c = ctx(req);
    d.antiraid.setLevel(c.guild.id, level);
    await core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'antiraid.set_level', details: { level } });
    return { ok: true };
  });

  // ── Incidents ───────────────────────────────────────────────────────────────────────────
  app.get(`${base}/incidents`, { preHandler: [g.requireAuth, g.guildAccess('incidents.view')] }, async (req) => {
    const q = pageQuery.extend({ status: z.string().max(80).optional(), kind: z.string().max(200).optional() }).parse(req.query);
    return d.incidents.list(ctx(req).guild.id, { page: q.page, pageSize: q.pageSize, status: q.status?.split(','), kind: q.kind?.split(',') });
  });

  app.get(`${base}/incidents/:id`, { preHandler: [g.requireAuth, g.guildAccess('incidents.view')] }, async (req) => {
    const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
    const row = await d.incidents.get(ctx(req).guild.id, id);
    if (!row) throw notFound('Incident');
    return incidentToDTO(row);
  });

  app.patch(`${base}/incidents/:id`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('incidents.manage')] }, async (req) => {
    const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
    const body = z.object({ status: z.enum(['open', 'acknowledged', 'resolved', 'false_positive']), note: z.string().max(1000).optional() }).parse(req.body);
    const c = ctx(req);
    const row = await d.incidents.setStatus(c.guild.id, id, body.status, c.userId, body.note);
    if (!row) throw notFound('Incident');
    return incidentToDTO(row);
  });

  /** Bulk actions on members from an incident (e.g. a raid wave). Irreversible ones need re-auth. */
  app.post(`${base}/incidents/:id/actions`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('moderation.act')] }, async (req) => {
    const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
    const body = z
      .object({ action: z.enum(['ban', 'kick', 'quarantine', 'release', 'verify']), userIds: z.array(snowflake).min(1).max(200), reason: z.string().trim().max(500).optional() })
      .parse(req.body);
    const c = ctx(req);
    if (body.action === 'ban' || body.action === 'kick') g.assertRecentAuth(req);
    if ((body.action === 'quarantine' || body.action === 'release') && !c.permissions.has('security.manage')) throw forbidden('Requires security.manage');
    const incident = await d.incidents.get(c.guild.id, id);
    if (!incident) throw notFound('Incident');
    const reason = body.reason || `Incident #${id}`;
    const actor = { guild: c.guild, member: c.member, source: 'dashboard' as const, reason };
    const results: IncidentAction[] = [];
    const vcfg = await core.configs.get(c.guild.id, 'verification');
    for (const userId of body.userIds) {
      const at = new Date().toISOString();
      try {
        if (body.action === 'ban') await d.mod.ban(actor, userId);
        else {
          const member = await fetchMember(c.guild, userId);
          if (body.action === 'release') {
            await d.quarantine.release(c.guild, userId, c.member, d.quarantine.canReleaseDangerous(c.member) && c.permissions.has('security.critical'));
          } else if (!member) throw new Error('Not a member');
          else if (body.action === 'kick') await d.mod.kick(actor, member);
          else if (body.action === 'quarantine') {
            const r = await d.quarantine.apply(c.guild, member, { reason, source: 'dashboard', incidentId: id, actor: c.member });
            if (!r.ok) throw new Error(r.error);
          } else if (body.action === 'verify') {
            if (!vcfg.unverifiedRoleId) throw new Error('No unverified role configured');
            await d.verification.gate(member, vcfg.unverifiedRoleId, 60, ['manual_from_incident'], true);
          }
        }
        results.push({ action: body.action, target: userId, ok: true, at });
      } catch (err) {
        results.push({ action: body.action, target: userId, ok: false, error: (err as Error).message, at });
      }
    }
    await d.incidents.addActions(c.guild.id, id, results);
    return { results };
  });

  // ── Lockdown ────────────────────────────────────────────────────────────────────────────
  app.get(`${base}/lockdown`, view, async (req) => {
    const { guild } = ctx(req);
    const [current, history, preview] = await Promise.all([d.lockdown.current(guild.id), d.lockdown.history(guild.id), d.lockdown.targetChannels(guild)]);
    return { current, history, preview: preview.map((ch) => ({ id: ch.id, name: ch.name, type: ch.type })) };
  });

  app.post(`${base}/lockdown`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('lockdown.manage')] }, async (req) => {
    const body = z
      .object({ reason: z.string().trim().min(1).max(500), durationMinutes: z.number().int().min(0).max(10080).optional(), channelIds: z.array(snowflake).max(500).optional() })
      .parse(req.body);
    const c = ctx(req);
    return d.lockdown.activate(c.guild, { reason: body.reason, trigger: 'manual', actorId: c.userId, durationMinutes: body.durationMinutes, channelIds: body.channelIds });
  });

  app.post(`${base}/lockdown/lift`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('lockdown.manage')] }, async (req) => {
    const c = ctx(req);
    const r = await d.lockdown.lift(c.guild, c.userId, `Lifted by ${c.session.user.username}`);
    if (!r.lockdown) throw badRequest('No active lockdown');
    return r;
  });

  // ── Quarantine ──────────────────────────────────────────────────────────────────────────
  app.get(`${base}/quarantines`, view, async (req) => {
    const { status } = z.object({ status: z.enum(['active', 'released']).optional() }).parse(req.query);
    return d.quarantine.list(ctx(req).guild.id, status);
  });

  app.post(`${base}/quarantines`, manage, async (req) => {
    const body = z.object({ userId: snowflake, reason: z.string().trim().min(1).max(500) }).parse(req.body);
    const c = ctx(req);
    const member = await fetchMember(c.guild, body.userId);
    if (!member) throw notFound('Member');
    if (member.roles.highest.comparePositionTo(c.member.roles.highest) >= 0 && c.member.id !== c.guild.ownerId) throw forbidden('You can only quarantine members below your highest role');
    const r = await d.quarantine.apply(c.guild, member, { reason: body.reason, source: 'dashboard', actor: c.member });
    if (!r.ok) throw badRequest(r.error ?? 'Quarantine failed');
    return r;
  });

  app.post(`${base}/quarantines/:userId/release`, manage, async (req) => {
    const { userId } = z.object({ guildId: snowflake, userId: snowflake }).parse(req.params);
    const c = ctx(req);
    return call(async () => {
      try {
        return await d.quarantine.release(c.guild, userId, c.member, d.quarantine.canReleaseDangerous(c.member) && c.permissions.has('security.critical'));
      } catch (err) {
        throw badRequest((err as Error).message);
      }
    });
  });

  // ── Tools ───────────────────────────────────────────────────────────────────────────────
  app.post(`${base}/antiscam/test`, view, async (req) => {
    const { text } = z.object({ text: z.string().max(4000) }).parse(req.body);
    const cfg = await core.configs.get(ctx(req).guild.id, 'antiscam');
    const r = d.antiscam.check(text, cfg);
    return { verdict: r.verdict, textScore: r.textScore, hits: r.hits.map((h) => ({ host: h.link.host, domain: h.link.domain, verdict: h.verdict, reason: h.reason, detail: h.detail })) };
  });

  app.post(`${base}/automod/test`, view, async (req) => {
    const { content } = z.object({ content: z.string().max(4000) }).parse(req.body);
    const cfg = await core.configs.get(ctx(req).guild.id, 'automod');
    return { rules: d.automod.testContent(cfg, content) };
  });

  app.post(`${base}/automod/native-sync`, manage, async (req) => {
    const c = ctx(req);
    return d.automod.syncNative(c.guild, c.userId);
  });

  app.get(`${base}/automod/native`, view, async (req) => {
    const rules = await ctx(req).guild.autoModerationRules.fetch();
    return rules.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, triggerType: r.triggerType, managed: r.creatorId === core.client.user?.id }));
  });
}
