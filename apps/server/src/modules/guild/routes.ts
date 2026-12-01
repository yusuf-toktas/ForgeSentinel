import {
  BOT_REQUIRED_PERMISSIONS,
  DASHBOARD_PERMISSIONS,
  MODULE_CONFIGS,
  MODULE_VIEW_PERMISSIONS,
  bitsToPermissions,
  isDangerousBits,
  isModuleKey,
  permissionsToBits,
  type GuildContext,
  type GuildSummary,
  type ModuleKey,
} from '@forge/shared';
import type { Guild, GuildMember } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, count, eq } from 'drizzle-orm';
import { memberXp, modCases, verifications, quarantines } from '../../db/schema';
import { badRequest, forbidden, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { pageQuery, snowflake } from '../../http/validation';
import { fetchMember } from '../../discord/utils';
import type { Core } from '../../types';
import type { RoleService } from '../roles/service';
import { assessRisk } from '../verification/risk';

/** Modules whose saves need a fresh Discord login (they change who can do what, or protection). */
const REAUTH_MODULES = new Set<ModuleKey>(['access', 'antinuke', 'privacy', 'backups']);

/** Role IDs a module config makes the bot hand out automatically — they must be "safe" roles. */
function autoAssignedRoles(module: ModuleKey, config: any): string[] {
  switch (module) {
    case 'roles':
      return [...config.autoRoles.humans, ...config.autoRoles.bots, ...config.groups.flatMap((g: any) => g.roleIds)];
    case 'verification':
      return [...config.verifiedRoleIds, config.unverifiedRoleId, config.quarantineRoleId].filter(Boolean);
    case 'leveling':
      return config.rewards.map((r: any) => r.roleId);
    case 'birthdays':
      return [config.roleId].filter(Boolean);
    default:
      return [];
  }
}

/** IDs that do not exist in the guild (warnings shown next to the save button). */
function referenceWarnings(guild: Guild, value: unknown, path = ''): string[] {
  const out: string[] = [];
  if (Array.isArray(value)) value.forEach((v, i) => out.push(...referenceWarnings(guild, v, `${path}.${i}`)));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      const isChannel = /channelIds?$|ForumIds$/i.test(k);
      const isRole = /roleIds?$/i.test(k);
      const ids = typeof v === 'string' ? [v] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
      if ((isChannel || isRole) && ids) {
        for (const id of ids) {
          if (!/^\d{15,21}$/.test(id)) continue;
          if (isChannel && !guild.channels.cache.has(id)) out.push(`${p}: channel ${id} does not exist`);
          if (isRole && !guild.roles.cache.has(id)) out.push(`${p}: role ${id} does not exist`);
        }
      } else out.push(...referenceWarnings(guild, v, p));
    }
  }
  return out;
}

export function buildContext(guild: Guild, member: GuildMember, permissions: Set<string>): GuildContext {
  const me = guild.members.me!;
  const required = permissionsToBits(BOT_REQUIRED_PERMISSIONS);
  const missing = required & ~me.permissions.bitfield;
  const counts = new Map<string, number>();
  for (const m of guild.members.cache.values()) for (const id of m.roles.cache.keys()) counts.set(id, (counts.get(id) ?? 0) + 1);
  return {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }),
      ownerId: guild.ownerId,
      memberCount: guild.memberCount,
      features: [...guild.features],
      verificationLevel: guild.verificationLevel,
      preferredLocale: guild.preferredLocale,
    },
    me: {
      isOwner: member.id === guild.ownerId,
      permissions: DASHBOARD_PERMISSIONS.filter((p) => permissions.has(p)),
      discordPermissions: member.permissions.bitfield.toString(),
      highestRolePosition: member.roles.highest.position,
    },
    bot: {
      userId: me.id,
      permissions: me.permissions.bitfield.toString(),
      highestRolePosition: me.roles.highest.position,
      missingPermissions: me.permissions.has('Administrator') ? [] : bitsToPermissions(missing),
    },
    channels: [...guild.channels.cache.values()]
      .filter((c) => !c.isThread())
      .map((c) => ({ id: c.id, name: c.name, type: c.type, parentId: c.parentId, position: 'rawPosition' in c ? (c as { rawPosition: number }).rawPosition : 0 }))
      .sort((a, b) => a.position - b.position),
    roles: [...guild.roles.cache.values()]
      .sort((a, b) => b.position - a.position)
      .map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        position: r.position,
        managed: r.managed,
        hoist: r.hoist,
        mentionable: r.mentionable,
        permissions: r.permissions.bitfield.toString(),
        dangerous: isDangerousBits(r.permissions.bitfield),
        botCanManage: !r.managed && r.id !== guild.id && me.roles.highest.comparePositionTo(r) > 0,
        memberCount: r.id === guild.id ? guild.memberCount : (counts.get(r.id) ?? 0),
      })),
  };
}

export function registerGuildRoutes(app: FastifyInstance, g: Guards, core: Core, roles: RoleService): void {
  const base = '/api/guilds/:guildId';

  app.get('/api/guilds', { preHandler: g.requireAuth }, async (req): Promise<GuildSummary[]> => {
    const userId = req.session!.userId;
    const out: GuildSummary[] = [];
    for (const guild of core.client.guilds.cache.values()) {
      const member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
      if (!member) continue;
      const perms = await core.permissions.resolve(member);
      if (!perms.size) continue;
      out.push({ id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), memberCount: guild.memberCount, isOwner: guild.ownerId === userId, permissions: [...perms] });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  });

  app.get(`${base}/context`, { preHandler: [g.requireAuth, g.guildAccess()] }, async (req) => {
    const c = ctx(req);
    return buildContext(c.guild, c.member, c.permissions);
  });

  // ── Generic module configuration ────────────────────────────────────────────────────────
  const moduleParam = z.object({ guildId: snowflake, module: z.string().max(32) });
  const resolveModule = (req: { params: unknown }) => {
    const { module } = moduleParam.parse(req.params);
    if (!isModuleKey(module)) throw notFound('Module');
    return module;
  };

  app.get(`${base}/modules/:module`, { preHandler: [g.requireAuth, g.guildAccess()] }, async (req) => {
    const module = resolveModule(req);
    const c = ctx(req);
    if (!c.permissions.has(MODULE_VIEW_PERMISSIONS[module]) && !c.permissions.has(MODULE_CONFIGS[module].permission)) throw forbidden();
    const meta = await core.configs.getMeta(c.guild.id, module);
    return { ...meta, canEdit: c.permissions.has(MODULE_CONFIGS[module].permission), warnings: referenceWarnings(c.guild, meta.config) };
  });

  app.put(`${base}/modules/:module`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess()] }, async (req) => {
    const module = resolveModule(req);
    const c = ctx(req);
    if (!c.permissions.has(MODULE_CONFIGS[module].permission)) throw forbidden(`Requires the "${MODULE_CONFIGS[module].permission}" permission`);
    if (REAUTH_MODULES.has(module)) g.assertRecentAuth(req);
    const body = z.object({ config: z.unknown(), version: z.number().int().min(0).optional() }).parse(req.body);
    const parsed = MODULE_CONFIGS[module].schema.parse(body.config);
    const roleIds = autoAssignedRoles(module, parsed);
    if (roleIds.length) {
      const before = new Set(autoAssignedRoles(module, await core.configs.get(c.guild.id, module)));
      // Only newly added roles need the actor's own authority; all must be safe for the bot.
      const problems = [...roles.validateRoles(c.guild, roleIds.filter((id) => before.has(id)), null), ...roles.validateRoles(c.guild, roleIds.filter((id) => !before.has(id)), c.member)];
      if (problems.length) throw badRequest('Some roles cannot be assigned automatically', problems.map((m) => ({ path: 'roles', message: m })));
    }
    const meta = await core.configs.set(c.guild.id, module, parsed, c.userId, body.version);
    await core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: `config.${module}.update`, targetType: 'module', targetId: module, details: { version: meta.version }, ip: req.ip });
    return { ...meta, canEdit: true, warnings: referenceWarnings(c.guild, meta.config) };
  });

  app.get(`${base}/modules/:module/revisions`, { preHandler: [g.requireAuth, g.guildAccess()] }, async (req) => {
    const module = resolveModule(req);
    const c = ctx(req);
    if (!c.permissions.has(MODULE_CONFIGS[module].permission)) throw forbidden();
    return core.configs.revisions(c.guild.id, module);
  });

  app.get(`${base}/modules/:module/revisions/:id`, { preHandler: [g.requireAuth, g.guildAccess()] }, async (req) => {
    const module = resolveModule(req);
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const c = ctx(req);
    if (!c.permissions.has(MODULE_CONFIGS[module].permission)) throw forbidden();
    const rev = await core.configs.revision(c.guild.id, module, id);
    if (!rev) throw notFound('Revision');
    return rev;
  });

  // ── Members ─────────────────────────────────────────────────────────────────────────────
  app.get(`${base}/members`, { preHandler: [g.requireAuth, g.guildAccess('members.view')] }, async (req) => {
    const q = pageQuery.extend({ q: z.string().max(100).optional(), roleId: snowflake.optional(), filter: z.enum(['all', 'new', 'timedout', 'bots']).default('all') }).parse(req.query);
    const { guild } = ctx(req);
    const s = q.q?.toLowerCase();
    const weekAgo = Date.now() - 7 * 86_400_000;
    let list = [...guild.members.cache.values()];
    if (s) list = list.filter((m) => m.id === s || m.user.username.toLowerCase().includes(s) || m.displayName.toLowerCase().includes(s));
    if (q.roleId) list = list.filter((m) => m.roles.cache.has(q.roleId!));
    if (q.filter === 'new') list = list.filter((m) => (m.joinedTimestamp ?? 0) > weekAgo);
    if (q.filter === 'timedout') list = list.filter((m) => m.isCommunicationDisabled());
    if (q.filter === 'bots') list = list.filter((m) => m.user.bot);
    list.sort((a, b) => (b.joinedTimestamp ?? 0) - (a.joinedTimestamp ?? 0));
    const items = list.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map((m) => ({
      id: m.id,
      username: m.user.username,
      displayName: m.displayName,
      avatar: m.user.displayAvatarURL({ size: 64 }),
      bot: m.user.bot,
      joinedAt: m.joinedAt?.toISOString() ?? null,
      createdAt: m.user.createdAt.toISOString(),
      roles: m.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id),
      timedOutUntil: m.communicationDisabledUntil?.toISOString() ?? null,
      pending: m.pending,
    }));
    return { items, total: list.length, page: q.page, pageSize: q.pageSize, cached: guild.members.cache.size, memberCount: guild.memberCount };
  });

  app.get(`${base}/members/:userId`, { preHandler: [g.requireAuth, g.guildAccess('members.view')] }, async (req) => {
    const { userId } = z.object({ guildId: snowflake, userId: snowflake }).parse(req.params);
    const { guild, permissions } = ctx(req);
    const member = await fetchMember(guild, userId);
    const user = member?.user ?? (await core.client.users.fetch(userId).catch(() => null));
    if (!user) throw notFound('User');
    const vcfg = await core.configs.get(guild.id, 'verification');
    const [cases, xp, verification, quarantine] = await Promise.all([
      permissions.has('moderation.view')
        ? core.db.select({ type: modCases.type, n: count() }).from(modCases).where(and(eq(modCases.guildId, guild.id), eq(modCases.targetId, userId))).groupBy(modCases.type)
        : Promise.resolve([]),
      core.db.select().from(memberXp).where(and(eq(memberXp.guildId, guild.id), eq(memberXp.userId, userId))),
      core.db.select().from(verifications).where(and(eq(verifications.guildId, guild.id), eq(verifications.userId, userId))).orderBy(verifications.id),
      core.db.select().from(quarantines).where(and(eq(quarantines.guildId, guild.id), eq(quarantines.userId, userId), eq(quarantines.status, 'active'))),
    ]);
    const risk = assessRisk({
      accountCreatedAt: user.createdTimestamp,
      hasAvatar: Boolean(user.avatar),
      username: user.username,
      globalName: user.globalName,
      isBot: user.bot,
      raidLevel: 'normal',
      minAccountAgeDays: vcfg.risk.minAccountAgeDays,
      flagDefaultAvatar: vcfg.risk.flagDefaultAvatar,
      previouslyQuarantined: quarantine.length > 0,
    });
    return {
      id: user.id,
      username: user.username,
      globalName: user.globalName,
      avatar: user.displayAvatarURL({ size: 128 }),
      bot: user.bot,
      createdAt: user.createdAt.toISOString(),
      member: member
        ? {
            displayName: member.displayName,
            nickname: member.nickname,
            joinedAt: member.joinedAt?.toISOString() ?? null,
            roles: member.roles.cache.filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position).map((r) => r.id),
            timedOutUntil: member.communicationDisabledUntil?.toISOString() ?? null,
            pending: member.pending,
          }
        : null,
      cases: Object.fromEntries(cases.map((c) => [c.type, c.n])),
      xp: xp[0] ?? null,
      verification: verification.at(-1) ?? null,
      quarantined: quarantine.length > 0,
      risk,
    };
  });

  // ── Audit log ───────────────────────────────────────────────────────────────────────────
  app.get(`${base}/audit-logs`, { preHandler: [g.requireAuth, g.guildAccess('auditlog.view')] }, async (req) => {
    const q = pageQuery
      .extend({ action: z.string().max(60).optional(), actorId: snowflake.optional(), q: z.string().max(100).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() })
      .parse(req.query);
    return core.audit.list(ctx(req).guild.id, { page: q.page, pageSize: q.pageSize, action: q.action, actorId: q.actorId, search: q.q, from: q.from, to: q.to });
  });
}
