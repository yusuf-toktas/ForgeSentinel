import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../../http/guards';
import { ctx } from '../../http/guards';
import { badRequest, forbidden, notFound } from '../../http/errors';
import { call, pageQuery, snowflake } from '../../http/validation';
import { fetchMember } from '../../discord/utils';
import type { Core } from '../../types';
import type { AppealService } from './appeals';
import type { TempRoleAssigner } from './commands';
import type { EvidenceService } from './evidence';
import { IMAGE_MIMES } from './evidence';
import { caseToDTO, ModerationError, type Actor, type ModerationService } from './service';

const reason = z.string().trim().max(1000).optional().nullable();

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ban'), userId: snowflake, reason, durationSeconds: z.number().int().min(60).max(31_536_000).optional(), deleteMessageSeconds: z.number().int().min(0).max(604_800).optional() }),
  z.object({ type: z.literal('unban'), userId: snowflake, reason }),
  z.object({ type: z.literal('kick'), userId: snowflake, reason }),
  z.object({ type: z.literal('timeout'), userId: snowflake, reason, durationSeconds: z.number().int().min(5).max(2_419_200) }),
  z.object({ type: z.literal('untimeout'), userId: snowflake, reason }),
  z.object({ type: z.literal('warn'), userId: snowflake, reason }),
  z.object({ type: z.literal('unwarn'), caseNumber: z.number().int().positive(), reason }),
  z.object({ type: z.literal('note'), userId: snowflake, text: z.string().trim().min(1).max(1000) }),
  z.object({ type: z.literal('nick'), userId: snowflake, nickname: z.string().trim().max(32).nullable(), reason }),
  z.object({ type: z.literal('role'), userId: snowflake, roleId: snowflake, add: z.boolean(), durationSeconds: z.number().int().min(60).max(31_536_000).optional(), reason }),
  z.object({ type: z.literal('purge'), channelId: snowflake, amount: z.number().int().min(1).max(100), userId: snowflake.optional(), contains: z.string().max(100).optional(), bots: z.boolean().optional(), reason }),
  z.object({ type: z.literal('slowmode'), channelId: snowflake, seconds: z.number().int().min(0).max(21600), reason }),
  z.object({ type: z.literal('lock'), channelId: snowflake, reason }),
  z.object({ type: z.literal('unlock'), channelId: snowflake, reason }),
]);

export function registerModerationRoutes(
  app: FastifyInstance,
  g: Guards,
  core: Core,
  deps: { mod: ModerationService; evidence: EvidenceService; appeals: AppealService; roles: TempRoleAssigner },
): void {
  const { mod, evidence, appeals } = deps;
  const base = '/api/guilds/:guildId';
  const view = { preHandler: [g.requireAuth, g.guildAccess('moderation.view')] };
  const act = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('moderation.act')] };

  app.get(`${base}/cases`, view, async (req) => {
    const q = pageQuery
      .extend({
        type: z.string().max(200).optional(),
        userId: snowflake.optional(),
        moderatorId: snowflake.optional(),
        status: z.enum(['active', 'expired', 'revoked', 'failed', 'completed']).optional(),
        q: z.string().max(100).optional(),
      })
      .parse(req.query);
    return mod.listCases(ctx(req).guild.id, {
      page: q.page,
      pageSize: q.pageSize,
      type: q.type?.split(',').filter(Boolean),
      targetId: q.userId,
      moderatorId: q.moderatorId,
      status: q.status,
      search: q.q,
    });
  });

  const caseParam = z.object({ guildId: snowflake, n: z.coerce.number().int().positive() });

  app.get(`${base}/cases/:n`, view, async (req) => {
    const { n } = caseParam.parse(req.params);
    const guildId = ctx(req).guild.id;
    const c = await mod.getCase(guildId, n);
    if (!c) throw notFound('Case');
    const ev = await mod.evidence(guildId, c.id);
    return {
      ...caseToDTO(c),
      metadata: c.metadata,
      evidence: ev.map((e) => ({ id: e.id, kind: e.kind, filename: e.filename, url: e.url, mime: e.mime, size: e.size, addedBy: e.addedBy, createdAt: e.createdAt.toISOString() })),
    };
  });

  app.patch(`${base}/cases/:n`, act, async (req) => {
    const { n } = caseParam.parse(req.params);
    const { reason: newReason } = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body);
    const c = ctx(req);
    const existing = await mod.getCase(c.guild.id, n);
    if (!existing) throw notFound('Case');
    if (existing.moderatorId !== c.userId && !c.permissions.has('moderation.manage')) throw forbidden('Only the original moderator or members with moderation.manage can edit this case');
    return caseToDTO(await mod.updateReason(c.guild.id, n, newReason, c.userId));
  });

  app.post(`${base}/cases/:n/evidence`, act, async (req) => {
    const { n } = caseParam.parse(req.params);
    const c = ctx(req);
    const existing = await mod.getCase(c.guild.id, n);
    if (!existing) throw notFound('Case');
    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) throw badRequest('No file uploaded');
      const data = await file.toBuffer();
      if (file.file.truncated) throw badRequest('File too large (max 8 MB)');
      return call(() => evidence.addFile(c.guild.id, existing.id, data, file.filename, c.userId).catch((e: Error) => Promise.reject(new ModerationError(e.message, 'invalid'))));
    }
    const { url } = z.object({ url: z.url().max(1000) }).parse(req.body);
    return evidence.addUrl(c.guild.id, existing.id, url, c.userId);
  });

  app.get(`${base}/cases/:n/evidence/:evidenceId`, view, async (req, reply) => {
    const { evidenceId } = z.object({ evidenceId: z.coerce.number().int().positive() }).parse(req.params);
    const { n } = caseParam.parse(req.params);
    const guildId = ctx(req).guild.id;
    const c = await mod.getCase(guildId, n);
    const row = await evidence.get(guildId, evidenceId);
    if (!c || !row || row.caseId !== c.id || row.kind !== 'file' || !row.storageKey) throw notFound('Evidence');
    const data = await core.storage.read('evidence', row.storageKey);
    const inline = IMAGE_MIMES.has(row.mime ?? '');
    return reply
      .header('content-type', row.mime ?? 'application/octet-stream')
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${(row.filename ?? 'evidence').replace(/"/g, '')}"`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, no-store')
      .send(data);
  });

  app.post(`${base}/actions`, act, async (req) => {
    const body = actionSchema.parse(req.body);
    const c = ctx(req);
    const actor: Actor = { guild: c.guild, member: c.member, source: 'dashboard', reason: 'reason' in body ? body.reason : null };
    const member = async (id: string) => {
      const m = await fetchMember(c.guild, id);
      if (!m) throw notFound('Member');
      return m;
    };
    const channel = (id: string) => {
      const ch = c.guild.channels.cache.get(id);
      if (!ch?.isTextBased()) throw notFound('Channel');
      return ch;
    };
    return call(async () => {
      switch (body.type) {
        case 'ban':
          return { case: caseToDTO(await mod.ban(actor, body.userId, { durationSeconds: body.durationSeconds, deleteMessageSeconds: body.deleteMessageSeconds })) };
        case 'unban':
          return { case: caseToDTO(await mod.unban(actor, body.userId)) };
        case 'kick':
          return { case: caseToDTO(await mod.kick(actor, await member(body.userId))) };
        case 'timeout':
          return { case: caseToDTO(await mod.timeout(actor, await member(body.userId), body.durationSeconds)) };
        case 'untimeout':
          return { case: caseToDTO(await mod.untimeout(actor, await member(body.userId))) };
        case 'warn': {
          const r = await mod.warn(actor, await member(body.userId));
          return { case: caseToDTO(r.case), escalation: r.escalation ? caseToDTO(r.escalation) : null, activeWarnings: r.activeWarnings };
        }
        case 'unwarn':
          return { case: caseToDTO(await mod.unwarn(actor, body.caseNumber)) };
        case 'note':
          return { case: caseToDTO(await mod.note(actor, body.userId, body.text)) };
        case 'nick':
          return { case: caseToDTO(await mod.setNickname(actor, await member(body.userId), body.nickname || null)) };
        case 'role': {
          const role = c.guild.roles.cache.get(body.roleId);
          if (!role) throw notFound('Role');
          const target = await member(body.userId);
          const result = await mod.changeRole(actor, target, role, body.add);
          if (body.add && body.durationSeconds) await deps.roles.addTemporary(actor, target, role, body.durationSeconds);
          return { case: caseToDTO(result) };
        }
        case 'purge': {
          const r = await mod.purge(actor, channel(body.channelId), body.amount, { userId: body.userId, contains: body.contains, bots: body.bots });
          return { case: caseToDTO(r.case), deleted: r.deleted };
        }
        case 'slowmode':
          return { case: caseToDTO(await mod.slowmode(actor, channel(body.channelId), body.seconds)) };
        case 'lock':
        case 'unlock':
          return { case: caseToDTO(await mod.lock(actor, channel(body.channelId), body.type === 'lock')) };
      }
    });
  });

  const banCache = new Map<string, { at: number; items: { userId: string; tag: string; reason: string | null }[] }>();
  app.get(`${base}/bans`, view, async (req) => {
    const q = pageQuery.extend({ q: z.string().max(100).optional(), refresh: z.enum(['1']).optional() }).parse(req.query);
    const guild = ctx(req).guild;
    let cached = banCache.get(guild.id);
    if (!cached || q.refresh || Date.now() - cached.at > 60_000) {
      const items: { userId: string; tag: string; reason: string | null }[] = [];
      let after: string | undefined;
      for (let i = 0; i < 20; i++) {
        const page = await guild.bans.fetch({ limit: 1000, after, cache: false });
        for (const b of page.values()) items.push({ userId: b.user.id, tag: b.user.username, reason: b.reason ?? null });
        if (page.size < 1000) break;
        after = page.lastKey();
      }
      cached = { at: Date.now(), items };
      banCache.set(guild.id, cached);
    }
    const s = q.q?.toLowerCase();
    const filtered = s ? cached.items.filter((b) => b.tag.toLowerCase().includes(s) || b.userId === s || (b.reason ?? '').toLowerCase().includes(s)) : cached.items;
    return { items: filtered.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total: filtered.length, page: q.page, pageSize: q.pageSize };
  });

  app.get(`${base}/moderators`, view, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const rows = await mod.moderatorStats(ctx(req).guild.id, days);
    const byMod = new Map<string, { moderatorId: string; moderatorTag: string; total: number; byType: Record<string, number> }>();
    for (const r of rows) {
      const e = byMod.get(r.moderatorId) ?? { moderatorId: r.moderatorId, moderatorTag: r.moderatorTag, total: 0, byType: {} };
      e.total += r.n;
      e.byType[r.type] = r.n;
      byMod.set(r.moderatorId, e);
    }
    return [...byMod.values()].sort((a, b) => b.total - a.total);
  });

  // ── Appeals: staff side ─────────────────────────────────────────────────────────────────
  app.get(`${base}/appeals`, { preHandler: [g.requireAuth, g.guildAccess('appeals.view')] }, async (req) => {
    const { status } = z.object({ status: z.enum(['pending', 'accepted', 'rejected']).optional() }).parse(req.query);
    return appeals.list(ctx(req).guild.id, status);
  });

  app.post(`${base}/appeals/:id/decision`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('appeals.manage')] }, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const body = z.object({ accept: z.boolean(), note: z.string().trim().max(1000).optional().nullable() }).parse(req.body);
    const c = ctx(req);
    return call(() => appeals.decide(c.guild.id, id, body.accept, body.note ?? null, c.member));
  });

  // ── Appeals: public side (any signed-in Discord user) ──────────────────────────────────
  app.get('/api/appeals/mine', { preHandler: g.requireAuth }, async (req) => appeals.mine(req.session!.userId));

  app.get('/api/appeals/:guildId', { preHandler: g.requireAuth }, async (req) => {
    const { guildId } = z.object({ guildId: snowflake }).parse(req.params);
    return appeals.eligibility(guildId, req.session!.userId);
  });

  app.post(
    '/api/appeals/:guildId',
    { preHandler: [g.requireAuth, g.requireCsrf], config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (req) => {
      const { guildId } = z.object({ guildId: snowflake }).parse(req.params);
      const { answers } = z.object({ answers: z.record(z.string().max(32), z.string().max(2000)) }).parse(req.body);
      const s = req.session!;
      const row = await call(() => appeals.submit(guildId, { id: s.userId, username: s.user.username }, answers));
      return { id: row.id, status: row.status };
    },
  );
}
