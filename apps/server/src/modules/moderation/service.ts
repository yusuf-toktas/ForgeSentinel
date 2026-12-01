import { formatDuration, LIMITS, type CaseDTO } from '@forge/shared';
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type GuildTextBasedChannel,
  type Role,
  type TextChannel,
  type User,
} from 'discord.js';
import { and, count, desc, eq, gte, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { caseEvidence, modCases } from '../../db/schema';
import { nextCounter } from '../../core/counters';
import {
  actorCanManageRole,
  actorCanTarget,
  botCanManageRole,
  botCanTarget,
  describeDenial,
  isDangerousRole,
  type Check,
} from '../../core/permissions';
import { COLORS, fetchMember, simpleEmbed, tryDm, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';

export type CaseType =
  | 'ban'
  | 'tempban'
  | 'unban'
  | 'kick'
  | 'timeout'
  | 'untimeout'
  | 'warn'
  | 'unwarn'
  | 'note'
  | 'purge'
  | 'slowmode'
  | 'lock'
  | 'unlock'
  | 'nick'
  | 'role_add'
  | 'role_remove'
  | 'quarantine'
  | 'unquarantine';

export type ActionSource = 'command' | 'dashboard' | 'automod' | 'antiraid' | 'antinuke' | 'antiscam' | 'verification' | 'escalation' | 'appeal' | 'system';

export interface Actor {
  guild: Guild;
  /** The member who requested the action. For automatic actions: the bot itself. */
  member: GuildMember;
  source: ActionSource;
  reason?: string | null;
}

export class ModerationError extends Error {
  constructor(
    message: string,
    readonly code: 'denied' | 'invalid' | 'not_found' | 'discord',
  ) {
    super(message);
  }
}

const TYPE_COLORS: Partial<Record<CaseType, number>> = {
  ban: COLORS.red,
  tempban: COLORS.red,
  kick: COLORS.orange,
  timeout: COLORS.orange,
  warn: 0xf1c40f,
  quarantine: COLORS.red,
  unban: COLORS.green,
  untimeout: COLORS.green,
  unwarn: COLORS.green,
  unquarantine: COLORS.green,
};

const isAutomatic = (source: ActionSource) => !['command', 'dashboard'].includes(source);

export type CaseRow = typeof modCases.$inferSelect;

export function caseToDTO(row: CaseRow): CaseDTO {
  const expired = row.expiresAt && row.expiresAt.getTime() < Date.now() && row.status === 'active';
  return {
    id: row.id,
    caseNumber: row.caseNumber,
    type: row.type,
    targetId: row.targetId,
    targetTag: row.targetTag,
    moderatorId: row.moderatorId,
    moderatorTag: row.moderatorTag,
    reason: row.reason,
    durationSeconds: row.durationSeconds,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    status: expired ? 'expired' : row.status,
    source: row.source,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * All moderation actions. Every action records a case (who, whom, why, when, result), checks
 * Discord permission parity and role hierarchy, and posts to the moderation log.
 */
export class ModerationService {
  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
  ) {
    core.scheduler.register<{ guildId: string; userId: string; caseId: number }>('mod.unban', (job) => this.expireTempBan(job.payload));
  }

  private assert(check: Check): void {
    if (!check.ok) throw new ModerationError(describeDenial(check), 'denied');
  }

  private requirePerm(actor: Actor, bit: bigint, name: string, channel?: GuildTextBasedChannel): void {
    if (isAutomatic(actor.source)) return;
    const perms = channel ? channel.permissionsFor(actor.member) : actor.member.permissions;
    if (!perms?.has(bit)) throw new ModerationError(`You need the Discord permission "${name}" for this.`, 'denied');
  }

  private me(guild: Guild): GuildMember {
    const me = guild.members.me;
    if (!me) throw new ModerationError('The bot member is not available', 'discord');
    return me;
  }

  private checkTarget(actor: Actor, target: GuildMember): void {
    if (!isAutomatic(actor.source)) this.assert(actorCanTarget(actor.member, target));
    this.assert(botCanTarget(this.me(actor.guild), target));
  }

  private async reasonFor(actor: Actor): Promise<string | null> {
    const cfg = await this.core.configs.get(actor.guild.id, 'moderation');
    const reason = actor.reason?.trim() || null;
    if (!reason && cfg.requireReason && !isAutomatic(actor.source)) throw new ModerationError('A reason is required on this server.', 'invalid');
    return reason ? reason.slice(0, 1000) : null;
  }

  private auditReason(actor: Actor, reason: string | null): string {
    return `${userTag(actor.member.user)}: ${reason ?? 'No reason'}`.slice(0, LIMITS.auditLogReason);
  }

  async createCase(
    actor: Actor,
    data: {
      type: CaseType;
      target: { id: string; tag: string };
      reason: string | null;
      durationSeconds?: number | null;
      status?: string;
      error?: string | null;
      refCaseId?: number | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<CaseRow> {
    const guildId = actor.guild.id;
    const caseNumber = await nextCounter(this.core.db, guildId, 'case');
    const expiresAt = data.durationSeconds ? new Date(Date.now() + data.durationSeconds * 1000) : null;
    const [row] = await this.core.db
      .insert(modCases)
      .values({
        guildId,
        caseNumber,
        type: data.type,
        targetId: data.target.id,
        targetTag: data.target.tag,
        moderatorId: actor.member.id,
        moderatorTag: userTag(actor.member.user),
        reason: data.reason,
        durationSeconds: data.durationSeconds ?? null,
        expiresAt,
        status: data.status ?? (data.error ? 'failed' : 'active'),
        source: actor.source,
        error: data.error ?? null,
        refCaseId: data.refCaseId ?? null,
        metadata: data.metadata ?? {},
      })
      .returning();
    const c = row!;
    this.core.stats.inc(guildId, 'mod.actions', c.type);
    this.core.events.emit('case.created', { guildId, caseId: c.id, caseNumber, type: c.type, targetId: c.targetId, moderatorId: c.moderatorId });
    await this.core.audit.record({
      guildId,
      actorId: actor.member.id,
      actorType: actor.member.user.bot ? 'bot' : 'user',
      source: actor.source === 'dashboard' ? 'dashboard' : actor.source === 'command' ? 'command' : 'security',
      action: `moderation.${c.type}`,
      targetType: 'user',
      targetId: c.targetId,
      details: { caseNumber, reason: c.reason, durationSeconds: c.durationSeconds, error: c.error },
    });
    void this.logs.send(guildId, 'mod', {
      title: `Case #${caseNumber} · ${c.type.replace('_', ' ')}`,
      color: c.error ? COLORS.gray : (TYPE_COLORS[data.type] ?? COLORS.blue),
      fields: [
        { name: 'Target', value: data.target.id.length > 15 && /^\d+$/.test(data.target.id) ? `<@${data.target.id}> · ${data.target.tag}\n\`${data.target.id}\`` : data.target.tag, inline: true },
        { name: 'Moderator', value: `<@${actor.member.id}> · ${c.moderatorTag}`, inline: true },
        { name: 'Source', value: actor.source, inline: true },
        ...(c.durationSeconds ? [{ name: 'Duration', value: formatDuration(c.durationSeconds), inline: true }] : []),
        { name: 'Reason', value: (c.reason ?? '—').slice(0, 1024), inline: false },
        ...(c.error ? [{ name: 'Result', value: `Failed: ${c.error}`.slice(0, 1024), inline: false }] : []),
      ],
    });
    return c;
  }

  private async notify(guild: Guild, user: User, type: CaseType, reason: string | null, actor: Actor, durationSeconds?: number | null): Promise<boolean> {
    const cfg = await this.core.configs.get(guild.id, 'moderation');
    if (!cfg.dmOnAction || user.bot) return false;
    const verbs: Partial<Record<CaseType, string>> = {
      ban: 'You were banned from',
      tempban: 'You were temporarily banned from',
      kick: 'You were kicked from',
      timeout: 'You were timed out in',
      warn: 'You received a warning in',
      quarantine: 'You were placed in quarantine in',
    };
    const verb = verbs[type];
    if (!verb) return false;
    const lines = [`**${verb} ${guild.name}.**`, `Reason: ${reason ?? 'No reason given'}`];
    if (durationSeconds) lines.push(`Duration: ${formatDuration(durationSeconds)}`);
    if (cfg.showModeratorInDm && !isAutomatic(actor.source)) lines.push(`Moderator: ${userTag(actor.member.user)}`);
    if ((type === 'ban' || type === 'tempban') && cfg.appeals.enabled) lines.push(`You can appeal here: ${new URL(`/appeal/${guild.id}`, this.core.config.publicUrl)}`);
    return tryDm(user, simpleEmbed(guild.name, lines.join('\n'), TYPE_COLORS[type] ?? COLORS.gold));
  }

  // ── Member actions ──────────────────────────────────────────────────────────────────────
  async ban(actor: Actor, userId: string, opts: { durationSeconds?: number | null; deleteMessageSeconds?: number } = {}): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.BanMembers, 'Ban Members');
    const guild = actor.guild;
    const reason = await this.reasonFor(actor);
    const member = await fetchMember(guild, userId);
    if (member) this.checkTarget(actor, member);
    else if (userId === guild.ownerId) throw new ModerationError('The server owner cannot be banned.', 'denied');
    const user = member?.user ?? (await this.core.client.users.fetch(userId).catch(() => null));
    if (!user) throw new ModerationError('Unknown user.', 'not_found');
    const temp = Boolean(opts.durationSeconds && opts.durationSeconds > 0);
    const type: CaseType = temp ? 'tempban' : 'ban';
    if (member) await this.notify(guild, user, type, reason, actor, opts.durationSeconds);
    let error: string | null = null;
    try {
      await guild.bans.create(userId, {
        reason: this.auditReason(actor, reason),
        deleteMessageSeconds: Math.min(opts.deleteMessageSeconds ?? 0, LIMITS.banDeleteMaxSeconds),
      });
    } catch (err) {
      error = (err as Error).message;
    }
    const c = await this.createCase(actor, { type, target: { id: userId, tag: userTag(user) }, reason, durationSeconds: temp ? opts.durationSeconds : null, error });
    if (temp && !error) {
      await this.core.scheduler.schedule(
        'mod.unban',
        { guildId: guild.id, userId, caseId: c.id },
        { runAt: c.expiresAt!, guildId: guild.id, uniqueKey: `unban:${guild.id}:${userId}`, replace: true },
      );
    }
    if (error) throw new ModerationError(`Discord refused the ban: ${error}`, 'discord');
    return c;
  }

  private async expireTempBan(p: { guildId: string; userId: string; caseId: number }): Promise<void> {
    const guild = this.core.client.guilds.cache.get(p.guildId);
    if (!guild?.members.me) throw new Error('Guild not available yet');
    const ban = await guild.bans.fetch(p.userId).catch(() => null);
    await this.core.db.update(modCases).set({ status: 'expired', updatedAt: new Date() }).where(and(eq(modCases.id, p.caseId), eq(modCases.guildId, p.guildId)));
    if (!ban) return;
    await guild.bans.remove(p.userId, 'Temporary ban expired');
    await this.createCase(
      { guild, member: guild.members.me, source: 'system', reason: 'Temporary ban expired' },
      { type: 'unban', target: { id: p.userId, tag: userTag(ban.user) }, reason: 'Temporary ban expired', refCaseId: p.caseId },
    );
  }

  async unban(actor: Actor, userId: string): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.BanMembers, 'Ban Members');
    const reason = await this.reasonFor(actor);
    const ban = await actor.guild.bans.fetch(userId).catch(() => null);
    if (!ban) throw new ModerationError('That user is not banned.', 'not_found');
    await actor.guild.bans.remove(userId, this.auditReason(actor, reason));
    await this.core.scheduler.cancel(`unban:${actor.guild.id}:${userId}`);
    await this.core.db
      .update(modCases)
      .set({ status: 'revoked', updatedAt: new Date() })
      .where(and(eq(modCases.guildId, actor.guild.id), eq(modCases.targetId, userId), inArray(modCases.type, ['ban', 'tempban']), eq(modCases.status, 'active')));
    return this.createCase(actor, { type: 'unban', target: { id: userId, tag: userTag(ban.user) }, reason });
  }

  async kick(actor: Actor, target: GuildMember): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.KickMembers, 'Kick Members');
    this.checkTarget(actor, target);
    const reason = await this.reasonFor(actor);
    await this.notify(actor.guild, target.user, 'kick', reason, actor);
    let error: string | null = null;
    await target.kick(this.auditReason(actor, reason)).catch((err: Error) => (error = err.message));
    const c = await this.createCase(actor, { type: 'kick', target: { id: target.id, tag: userTag(target.user) }, reason, error, status: 'completed' });
    if (error) throw new ModerationError(`Discord refused the kick: ${error}`, 'discord');
    return c;
  }

  async timeout(actor: Actor, target: GuildMember, durationSeconds: number): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ModerateMembers, 'Timeout Members');
    this.checkTarget(actor, target);
    if (durationSeconds < 5 || durationSeconds > LIMITS.timeoutMaxSeconds) throw new ModerationError('Timeouts must be between 5 seconds and 28 days.', 'invalid');
    if (target.permissions.has(PermissionFlagsBits.Administrator)) throw new ModerationError('Discord does not allow timing out administrators.', 'denied');
    const reason = await this.reasonFor(actor);
    await target.timeout(durationSeconds * 1000, this.auditReason(actor, reason));
    await this.notify(actor.guild, target.user, 'timeout', reason, actor, durationSeconds);
    return this.createCase(actor, { type: 'timeout', target: { id: target.id, tag: userTag(target.user) }, reason, durationSeconds });
  }

  async untimeout(actor: Actor, target: GuildMember): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ModerateMembers, 'Timeout Members');
    this.checkTarget(actor, target);
    if (!target.isCommunicationDisabled()) throw new ModerationError('That member is not timed out.', 'invalid');
    const reason = await this.reasonFor(actor);
    await target.timeout(null, this.auditReason(actor, reason));
    return this.createCase(actor, { type: 'untimeout', target: { id: target.id, tag: userTag(target.user) }, reason });
  }

  async warn(actor: Actor, target: GuildMember): Promise<{ case: CaseRow; escalation: CaseRow | null; activeWarnings: number }> {
    this.requirePerm(actor, PermissionFlagsBits.ModerateMembers, 'Timeout Members');
    if (!isAutomatic(actor.source)) this.assert(actorCanTarget(actor.member, target));
    if (target.user.bot) throw new ModerationError('Bots cannot be warned.', 'invalid');
    const reason = await this.reasonFor(actor);
    const c = await this.createCase(actor, { type: 'warn', target: { id: target.id, tag: userTag(target.user) }, reason });
    await this.notify(actor.guild, target.user, 'warn', reason, actor);
    const activeWarnings = await this.activeWarnings(actor.guild.id, target.id);
    const cfg = await this.core.configs.get(actor.guild.id, 'moderation');
    const step = cfg.warnEscalation.find((s) => s.warnings === activeWarnings);
    let escalation: CaseRow | null = null;
    if (step) {
      const me = this.me(actor.guild);
      const sys: Actor = { guild: actor.guild, member: me, source: 'escalation', reason: `Automatic: ${activeWarnings} active warnings` };
      try {
        if (step.action === 'timeout') escalation = await this.timeout(sys, target, Math.max(60, step.durationMinutes * 60));
        if (step.action === 'kick') escalation = await this.kick(sys, target);
        if (step.action === 'ban') escalation = await this.ban(sys, target.id, { durationSeconds: step.durationMinutes ? step.durationMinutes * 60 : null });
      } catch (err) {
        this.core.log.warn({ err, guildId: actor.guild.id }, 'Warning escalation failed');
      }
    }
    return { case: c, escalation, activeWarnings };
  }

  async activeWarnings(guildId: string, userId: string): Promise<number> {
    const cfg = await this.core.configs.get(guildId, 'moderation');
    const where: SQL[] = [eq(modCases.guildId, guildId), eq(modCases.targetId, userId), eq(modCases.type, 'warn'), eq(modCases.status, 'active')];
    if (cfg.warnExpiryDays > 0) where.push(gte(modCases.createdAt, new Date(Date.now() - cfg.warnExpiryDays * 86_400_000)));
    const [row] = await this.core.db.select({ n: count() }).from(modCases).where(and(...where));
    return row?.n ?? 0;
  }

  async unwarn(actor: Actor, caseNumber: number): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ModerateMembers, 'Timeout Members');
    const warnCase = await this.getCase(actor.guild.id, caseNumber);
    if (!warnCase || warnCase.type !== 'warn') throw new ModerationError(`Case #${caseNumber} is not a warning.`, 'not_found');
    if (warnCase.status !== 'active') throw new ModerationError(`Warning #${caseNumber} is already removed.`, 'invalid');
    const reason = await this.reasonFor(actor);
    await this.core.db.update(modCases).set({ status: 'revoked', updatedAt: new Date() }).where(eq(modCases.id, warnCase.id));
    this.core.events.emit('case.updated', { guildId: actor.guild.id, caseId: warnCase.id });
    return this.createCase(actor, { type: 'unwarn', target: { id: warnCase.targetId, tag: warnCase.targetTag }, reason, refCaseId: warnCase.id });
  }

  async note(actor: Actor, userId: string, text: string): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ModerateMembers, 'Timeout Members');
    const user = await this.core.client.users.fetch(userId).catch(() => null);
    if (!user) throw new ModerationError('Unknown user.', 'not_found');
    return this.createCase({ ...actor, reason: text }, { type: 'note', target: { id: userId, tag: userTag(user) }, reason: text.slice(0, 1000), status: 'completed' });
  }

  async setNickname(actor: Actor, target: GuildMember, nickname: string | null): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ManageNicknames, 'Manage Nicknames');
    if (actor.member.id !== target.id) this.checkTarget(actor, target);
    else this.assert(botCanTarget(this.me(actor.guild), target));
    if (nickname && nickname.length > LIMITS.nickname) throw new ModerationError('Nicknames can be at most 32 characters.', 'invalid');
    const reason = await this.reasonFor(actor);
    const before = target.nickname;
    await target.setNickname(nickname, this.auditReason(actor, reason));
    return this.createCase(actor, { type: 'nick', target: { id: target.id, tag: userTag(target.user) }, reason, status: 'completed', metadata: { before, after: nickname } });
  }

  async changeRole(actor: Actor, target: GuildMember, role: Role, add: boolean): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ManageRoles, 'Manage Roles');
    const me = this.me(actor.guild);
    if (!isAutomatic(actor.source)) {
      this.assert(actorCanManageRole(actor.member, role));
      const isOwner = actor.member.id === actor.guild.ownerId;
      if (actor.member.id === target.id && !isOwner) throw new ModerationError('You cannot change your own roles through Forge Sentinel.', 'denied');
      // Privileged roles through the bot would hide the real actor from anti-nuke: owner/admins only.
      if (isDangerousRole(role) && !isOwner && !actor.member.permissions.has(PermissionFlagsBits.Administrator)) {
        throw new ModerationError('Only administrators can assign roles with privileged permissions.', 'denied');
      }
    }
    this.assert(botCanManageRole(me, role));
    const reason = await this.reasonFor(actor);
    if (add) await target.roles.add(role, this.auditReason(actor, reason));
    else await target.roles.remove(role, this.auditReason(actor, reason));
    return this.createCase(actor, {
      type: add ? 'role_add' : 'role_remove',
      target: { id: target.id, tag: userTag(target.user) },
      reason,
      status: 'completed',
      metadata: { roleId: role.id, roleName: role.name },
    });
  }

  // ── Channel actions ─────────────────────────────────────────────────────────────────────
  async purge(
    actor: Actor,
    channel: GuildTextBasedChannel,
    amount: number,
    filter: { userId?: string; contains?: string; bots?: boolean } = {},
  ): Promise<{ deleted: number; case: CaseRow }> {
    this.requirePerm(actor, PermissionFlagsBits.ManageMessages, 'Manage Messages', channel);
    if (amount < 1 || amount > LIMITS.bulkDeleteMax) throw new ModerationError('Purge between 1 and 100 messages.', 'invalid');
    const reason = await this.reasonFor(actor);
    const fetched = await channel.messages.fetch({ limit: 100 });
    const cutoff = Date.now() - LIMITS.bulkDeleteMaxAgeMs + 60_000;
    const contains = filter.contains?.toLowerCase();
    const targets = [...fetched.values()]
      .filter((m) => m.createdTimestamp > cutoff && !m.pinned)
      .filter((m) => (filter.userId ? m.author.id === filter.userId : true))
      .filter((m) => (filter.bots ? m.author.bot : true))
      .filter((m) => (contains ? m.content.toLowerCase().includes(contains) : true))
      .slice(0, amount);
    const deleted = targets.length ? await channel.bulkDelete(targets, true) : null;
    const n = deleted?.size ?? 0;
    const c = await this.createCase(actor, {
      type: 'purge',
      target: { id: channel.id, tag: `#${channel.name}` },
      reason,
      status: 'completed',
      metadata: { deleted: n, requested: amount, filter },
    });
    return { deleted: n, case: c };
  }

  async slowmode(actor: Actor, channel: GuildTextBasedChannel, seconds: number): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ManageChannels, 'Manage Channels', channel);
    if (seconds < 0 || seconds > 21600) throw new ModerationError('Slowmode must be between 0 seconds and 6 hours.', 'invalid');
    if (!('setRateLimitPerUser' in channel)) throw new ModerationError('Slowmode is not supported in this channel.', 'invalid');
    const reason = await this.reasonFor(actor);
    await (channel as TextChannel).setRateLimitPerUser(seconds, this.auditReason(actor, reason));
    return this.createCase(actor, {
      type: 'slowmode',
      target: { id: channel.id, tag: `#${channel.name}` },
      reason,
      status: 'completed',
      metadata: { seconds },
    });
  }

  /** Lock a channel for @everyone, remembering the previous overwrite so unlock restores it exactly. */
  async lock(actor: Actor, channel: GuildTextBasedChannel, lock: boolean): Promise<CaseRow> {
    this.requirePerm(actor, PermissionFlagsBits.ManageChannels, 'Manage Channels', channel);
    this.requirePerm(actor, PermissionFlagsBits.ManageRoles, 'Manage Roles', channel);
    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) throw new ModerationError('Only text channels can be locked.', 'invalid');
    const reason = await this.reasonFor(actor);
    const everyone = actor.guild.roles.everyone;
    const tc = channel as TextChannel;
    const current = tc.permissionOverwrites.cache.get(everyone.id);
    const state = (bit: bigint) => (current?.allow.has(bit) ? true : current?.deny.has(bit) ? false : null);
    const bits = { SendMessages: PermissionFlagsBits.SendMessages, SendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads, CreatePublicThreads: PermissionFlagsBits.CreatePublicThreads, AddReactions: PermissionFlagsBits.AddReactions };
    if (lock) {
      const previous = Object.fromEntries(Object.entries(bits).map(([k, b]) => [k, state(b)]));
      await tc.permissionOverwrites.edit(everyone, { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, AddReactions: false }, { reason: this.auditReason(actor, reason) });
      return this.createCase(actor, { type: 'lock', target: { id: channel.id, tag: `#${channel.name}` }, reason, status: 'active', metadata: { previous } });
    }
    const [lastLock] = await this.core.db
      .select()
      .from(modCases)
      .where(and(eq(modCases.guildId, actor.guild.id), eq(modCases.targetId, channel.id), eq(modCases.type, 'lock'), eq(modCases.status, 'active')))
      .orderBy(desc(modCases.id))
      .limit(1);
    const previous = ((lastLock?.metadata as { previous?: Record<string, boolean | null> } | undefined)?.previous ?? {
      SendMessages: null,
      SendMessagesInThreads: null,
      CreatePublicThreads: null,
      AddReactions: null,
    }) as Record<keyof typeof bits, boolean | null>;
    await tc.permissionOverwrites.edit(everyone, previous, { reason: this.auditReason(actor, reason) });
    if (lastLock) await this.core.db.update(modCases).set({ status: 'completed', updatedAt: new Date() }).where(eq(modCases.id, lastLock.id));
    return this.createCase(actor, { type: 'unlock', target: { id: channel.id, tag: `#${channel.name}` }, reason, status: 'completed', refCaseId: lastLock?.id ?? null });
  }

  // ── Queries ─────────────────────────────────────────────────────────────────────────────
  async getCase(guildId: string, caseNumber: number): Promise<CaseRow | null> {
    const [row] = await this.core.db
      .select()
      .from(modCases)
      .where(and(eq(modCases.guildId, guildId), eq(modCases.caseNumber, caseNumber)));
    return row ?? null;
  }

  async listCases(
    guildId: string,
    q: { page: number; pageSize: number; type?: string[]; targetId?: string; moderatorId?: string; status?: string; search?: string },
  ) {
    const where: SQL[] = [eq(modCases.guildId, guildId)];
    if (q.type?.length) where.push(inArray(modCases.type, q.type));
    if (q.targetId) where.push(eq(modCases.targetId, q.targetId));
    if (q.moderatorId) where.push(eq(modCases.moderatorId, q.moderatorId));
    if (q.status) where.push(eq(modCases.status, q.status));
    if (q.search) {
      const s = `%${q.search.replace(/[%_]/g, '')}%`;
      const asNumber = Number(q.search.replace('#', ''));
      where.push(
        or(ilike(modCases.reason, s), ilike(modCases.targetTag, s), eq(modCases.targetId, q.search), ...(Number.isInteger(asNumber) ? [eq(modCases.caseNumber, asNumber)] : []))!,
      );
    }
    const cond = and(...where);
    const [items, [total]] = await Promise.all([
      this.core.db.select().from(modCases).where(cond).orderBy(desc(modCases.caseNumber)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.core.db.select({ n: count() }).from(modCases).where(cond),
    ]);
    return { items: items.map(caseToDTO), total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
  }

  async updateReason(guildId: string, caseNumber: number, reason: string, actorId: string): Promise<CaseRow> {
    const c = await this.getCase(guildId, caseNumber);
    if (!c) throw new ModerationError(`Case #${caseNumber} not found.`, 'not_found');
    const [row] = await this.core.db
      .update(modCases)
      .set({ reason: reason.slice(0, 1000), updatedAt: new Date(), metadata: { ...(c.metadata as object), previousReason: c.reason, editedBy: actorId } })
      .where(eq(modCases.id, c.id))
      .returning();
    this.core.events.emit('case.updated', { guildId, caseId: c.id });
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'moderation.case_edit', targetType: 'case', targetId: String(caseNumber), details: { from: c.reason, to: reason } });
    return row!;
  }

  async evidence(guildId: string, caseId: number) {
    return this.core.db.select().from(caseEvidence).where(and(eq(caseEvidence.guildId, guildId), eq(caseEvidence.caseId, caseId)));
  }

  async moderatorStats(guildId: string, sinceDays: number) {
    const since = new Date(Date.now() - sinceDays * 86_400_000);
    return this.core.db
      .select({ moderatorId: modCases.moderatorId, moderatorTag: sql<string>`max(${modCases.moderatorTag})`, type: modCases.type, n: count() })
      .from(modCases)
      .where(and(eq(modCases.guildId, guildId), gte(modCases.createdAt, since)))
      .groupBy(modCases.moderatorId, modCases.type);
  }
}
