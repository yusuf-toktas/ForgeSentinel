import { ChannelType, GuildVerificationLevel, OverwriteType, PermissionFlagsBits, Routes, type Guild, type GuildBasedChannel } from 'discord.js';
import { and, desc, eq } from 'drizzle-orm';
import { lockdowns } from '../../db/schema';
import { buildMessage, COLORS, sendableChannel } from '../../discord/utils';
import type { Core } from '../../types';
import type { IncidentService } from './incidents';
import type { LogService } from '../logging';

export type LockdownRow = typeof lockdowns.$inferSelect;

interface ChannelSnapshot {
  name: string;
  before: { allow: string; deny: string } | null;
  applied: { allow: string; deny: string };
}
interface Snapshot {
  channels: Record<string, ChannelSnapshot>;
  invites?: { applied: string | null; previous: string | null };
  dms?: { applied: string | null; previous: string | null };
  verificationLevel?: { before: number; applied: number };
}
export interface LockdownResult {
  locked: string[];
  failed: { channelId: string; error: string }[];
  restored?: string[];
  conflicts?: string[];
}

const P = PermissionFlagsBits;
const TEXT_LOCK = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads | P.AddReactions;
const FORUM_LOCK = P.SendMessages | P.SendMessagesInThreads | P.AddReactions;
const VOICE_LOCK = P.Connect | P.SendMessages;

function lockBits(type: ChannelType): bigint | null {
  if (type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement) return TEXT_LOCK;
  if (type === ChannelType.GuildForum || type === ChannelType.GuildMedia) return FORUM_LOCK;
  if (type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice) return VOICE_LOCK;
  return null;
}

/**
 * Emergency lockdown. Every overwrite it changes is snapshotted; lifting restores exactly the
 * previous state and skips channels that staff changed during the lockdown (reported as
 * conflicts). Invite/DM pauses use Discord's incident actions (max 24h, refreshed while active).
 */
export class LockdownService {
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly core: Core,
    private readonly incidents: IncidentService,
    private readonly logs: LogService,
  ) {
    core.scheduler.register<{ guildId: string; lockdownId: number }>('lockdown.expire', async (job) => {
      const guild = core.client.guilds.cache.get(job.payload.guildId);
      if (!guild?.members.me) throw new Error('Guild unavailable');
      await this.lift(guild, guild.members.me.id, 'Automatic expiry', job.payload.lockdownId);
    });
    core.scheduler.register<{ guildId: string; lockdownId: number }>('lockdown.refresh', (job) => this.refreshIncidentActions(job.payload.guildId, job.payload.lockdownId));
  }

  /** Serialize lockdown operations per guild. */
  private exclusive<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(guildId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(guildId, next.catch(() => undefined));
    return next;
  }

  async current(guildId: string): Promise<LockdownRow | null> {
    const [row] = await this.core.db
      .select()
      .from(lockdowns)
      .where(and(eq(lockdowns.guildId, guildId), eq(lockdowns.status, 'active')))
      .orderBy(desc(lockdowns.id))
      .limit(1);
    return row ?? null;
  }

  async history(guildId: string) {
    return this.core.db.select().from(lockdowns).where(eq(lockdowns.guildId, guildId)).orderBy(desc(lockdowns.id)).limit(50);
  }

  /** Channels that a lockdown would touch (preview + activation). */
  async targetChannels(guild: Guild, channelIds?: string[]): Promise<GuildBasedChannel[]> {
    const cfg = await this.core.configs.get(guild.id, 'lockdown');
    const everyone = guild.roles.everyone;
    const explicit = channelIds?.length ? channelIds : cfg.channelMode === 'selected' ? cfg.channelIds : null;
    return [...guild.channels.cache.values()].filter((ch) => {
      if (cfg.excludedChannelIds.includes(ch.id) || lockBits(ch.type) === null) return false;
      if (explicit) return explicit.includes(ch.id);
      const perms = ch.permissionsFor(everyone);
      if (!perms?.has(P.ViewChannel)) return false;
      const isVoice = ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice;
      return perms.has(isVoice ? P.Connect : P.SendMessages);
    });
  }

  async activate(guild: Guild, opts: { reason: string; trigger: 'manual' | 'auto'; actorId: string; durationMinutes?: number; channelIds?: string[] }): Promise<{ lockdown: LockdownRow; result: LockdownResult; alreadyActive: boolean }> {
    return this.exclusive(guild.id, async () => {
      const active = await this.current(guild.id);
      if (active) return { lockdown: active, result: { locked: [], failed: [] }, alreadyActive: true };
      const cfg = await this.core.configs.get(guild.id, 'lockdown');
      const everyoneId = guild.roles.everyone.id;
      const snapshot: Snapshot = { channels: {} };
      const result: LockdownResult = { locked: [], failed: [] };
      const reason = `Lockdown: ${opts.reason}`.slice(0, 500);
      const channels = await this.targetChannels(guild, opts.channelIds);

      const me = guild.members.me!;
      for (const ch of channels) {
        // Discord rejects overwrites touching permissions the bot does not have: deny only those it holds.
        const bits = lockBits(ch.type)! & (me.permissionsIn(ch).bitfield);
        if (!bits) {
          result.failed.push({ channelId: ch.id, error: 'The bot lacks the permissions it would need to deny here' });
          continue;
        }
        const ow = 'permissionOverwrites' in ch ? ch.permissionOverwrites.cache.get(everyoneId) : undefined;
        const before = ow ? { allow: ow.allow.bitfield.toString(), deny: ow.deny.bitfield.toString() } : null;
        const applied = { allow: ((ow?.allow.bitfield ?? 0n) & ~bits).toString(), deny: ((ow?.deny.bitfield ?? 0n) | bits).toString() };
        try {
          await this.core.client.rest.put(Routes.channelPermission(ch.id, everyoneId), { body: { ...applied, type: OverwriteType.Role }, reason });
          snapshot.channels[ch.id] = { name: ch.name, before, applied };
          result.locked.push(ch.id);
        } catch (err) {
          result.failed.push({ channelId: ch.id, error: (err as Error).message });
        }
      }

      const hours = Math.min(24, Math.max(1, Math.ceil((opts.durationMinutes || 24 * 60) / 60)));
      const until = new Date(Date.now() + hours * 3_600_000).toISOString();
      if (cfg.pauseInvites || cfg.pauseDms) {
        const previous = guild.incidentsData;
        try {
          await guild.setIncidentActions({
            ...(cfg.pauseInvites ? { invitesDisabledUntil: until } : {}),
            ...(cfg.pauseDms ? { dmsDisabledUntil: until } : {}),
          });
          if (cfg.pauseInvites) snapshot.invites = { applied: until, previous: previous?.invitesDisabledUntil?.toISOString() ?? null };
          if (cfg.pauseDms) snapshot.dms = { applied: until, previous: previous?.dmsDisabledUntil?.toISOString() ?? null };
        } catch (err) {
          result.failed.push({ channelId: 'incident_actions', error: (err as Error).message });
        }
      }
      if (cfg.raiseVerificationLevel && guild.verificationLevel < GuildVerificationLevel.VeryHigh) {
        const before = guild.verificationLevel;
        try {
          await guild.setVerificationLevel(GuildVerificationLevel.VeryHigh, reason);
          snapshot.verificationLevel = { before, applied: GuildVerificationLevel.VeryHigh };
        } catch (err) {
          result.failed.push({ channelId: 'verification_level', error: (err as Error).message });
        }
      }

      const durationMinutes = opts.durationMinutes ?? cfg.autoExpireMinutes;
      const expiresAt = durationMinutes > 0 ? new Date(Date.now() + durationMinutes * 60_000) : null;
      const [row] = await this.core.db
        .insert(lockdowns)
        .values({ guildId: guild.id, status: 'active', trigger: opts.trigger, reason: opts.reason, activatedBy: opts.actorId, expiresAt, snapshot, options: { durationMinutes, channelIds: opts.channelIds ?? null }, result })
        .returning();
      if (expiresAt) await this.core.scheduler.schedule('lockdown.expire', { guildId: guild.id, lockdownId: row!.id }, { runAt: expiresAt, guildId: guild.id, uniqueKey: `lockdown-expire:${row!.id}` });
      if (snapshot.invites || snapshot.dms) {
        await this.core.scheduler.schedule('lockdown.refresh', { guildId: guild.id, lockdownId: row!.id }, { runAt: new Date(Date.now() + 23 * 3_600_000), guildId: guild.id, uniqueKey: `lockdown-refresh:${row!.id}` });
      }

      if (cfg.announce && guild.systemChannelId && result.locked.includes(guild.systemChannelId)) {
        const ch = sendableChannel(guild, guild.systemChannelId);
        await ch?.send(buildMessage({ content: '', embeds: [{ description: cfg.announcement, color: COLORS.orange, fields: [] }], rows: [] })).catch(() => undefined);
      }
      await this.incidents.create(
        guild.id,
        {
          kind: 'lockdown',
          severity: 'high',
          title: `Lockdown activated (${opts.trigger})`,
          summary: `${result.locked.length} channel(s) locked${snapshot.invites ? ', invites paused' : ''}${snapshot.dms ? ', DMs paused' : ''}. Reason: ${opts.reason}${result.failed.length ? `\nFailures: ${result.failed.length}` : ''}`,
          actorId: opts.actorId,
          details: { lockdownId: row!.id, failed: result.failed },
        },
        { roleIds: cfg.notifyRoleIds },
      );
      await this.core.audit.record({ guildId: guild.id, actorId: opts.actorId, actorType: opts.trigger === 'auto' ? 'bot' : 'user', source: opts.trigger === 'auto' ? 'security' : 'dashboard', action: 'lockdown.activate', details: { lockdownId: row!.id, locked: result.locked.length, failed: result.failed } });
      this.core.events.emit('lockdown.changed', { guildId: guild.id, active: true, lockdownId: row!.id });
      return { lockdown: row!, result, alreadyActive: false };
    });
  }

  async lift(guild: Guild, actorId: string, reason = 'Lockdown lifted', lockdownId?: number): Promise<{ lockdown: LockdownRow | null; result: LockdownResult }> {
    return this.exclusive(guild.id, async () => {
      const active = await this.current(guild.id);
      if (!active || (lockdownId && active.id !== lockdownId)) return { lockdown: null, result: { locked: [], failed: [] } };
      const snapshot = active.snapshot as Snapshot;
      const everyoneId = guild.roles.everyone.id;
      const result: LockdownResult = { locked: [], failed: [], restored: [], conflicts: [] };
      for (const [channelId, snap] of Object.entries(snapshot.channels)) {
        const ch = guild.channels.cache.get(channelId);
        if (!ch || !('permissionOverwrites' in ch)) {
          result.conflicts!.push(channelId);
          continue;
        }
        const ow = ch.permissionOverwrites.cache.get(everyoneId);
        const current = { allow: (ow?.allow.bitfield ?? 0n).toString(), deny: (ow?.deny.bitfield ?? 0n).toString() };
        if (current.allow !== snap.applied.allow || current.deny !== snap.applied.deny) {
          result.conflicts!.push(channelId);
          continue;
        }
        try {
          if (snap.before) await this.core.client.rest.put(Routes.channelPermission(channelId, everyoneId), { body: { ...snap.before, type: OverwriteType.Role }, reason });
          else await this.core.client.rest.delete(Routes.channelPermission(channelId, everyoneId), { reason });
          result.restored!.push(channelId);
        } catch (err) {
          result.failed.push({ channelId, error: (err as Error).message });
        }
      }
      if (snapshot.invites || snapshot.dms) {
        const data = guild.incidentsData;
        const sameInvites = snapshot.invites && data?.invitesDisabledUntil?.toISOString() === snapshot.invites.applied;
        const sameDms = snapshot.dms && data?.dmsDisabledUntil?.toISOString() === snapshot.dms.applied;
        try {
          await guild.setIncidentActions({
            ...(snapshot.invites ? { invitesDisabledUntil: sameInvites || !data?.invitesDisabledUntil ? null : data.invitesDisabledUntil } : {}),
            ...(snapshot.dms ? { dmsDisabledUntil: sameDms || !data?.dmsDisabledUntil ? null : data.dmsDisabledUntil } : {}),
          });
        } catch (err) {
          result.failed.push({ channelId: 'incident_actions', error: (err as Error).message });
        }
      }
      if (snapshot.verificationLevel && guild.verificationLevel === snapshot.verificationLevel.applied) {
        await guild.setVerificationLevel(snapshot.verificationLevel.before, reason).catch((err: Error) => result.failed.push({ channelId: 'verification_level', error: err.message }));
      }
      const [row] = await this.core.db
        .update(lockdowns)
        .set({ status: 'lifted', liftedAt: new Date(), liftedBy: actorId, result: { ...(active.result as object), lift: result } })
        .where(eq(lockdowns.id, active.id))
        .returning();
      await this.core.scheduler.cancel(`lockdown-expire:${active.id}`);
      await this.core.scheduler.cancel(`lockdown-refresh:${active.id}`);
      void this.logs.send(guild.id, 'security', {
        title: '🔓 Lockdown lifted',
        color: COLORS.green,
        description: `${result.restored!.length} channel(s) restored.${result.conflicts!.length ? `\n⚠️ ${result.conflicts!.length} channel(s) were changed during the lockdown and were left as they are: ${result.conflicts!.map((id) => `<#${id}>`).join(', ')}` : ''}${result.failed.length ? `\n❌ ${result.failed.length} failure(s).` : ''}`,
      });
      await this.core.audit.record({ guildId: guild.id, actorId, actorType: actorId === guild.members.me?.id ? 'bot' : 'user', source: 'security', action: 'lockdown.lift', details: { lockdownId: active.id, ...result } });
      this.core.events.emit('lockdown.changed', { guildId: guild.id, active: false, lockdownId: active.id });
      return { lockdown: row ?? null, result };
    });
  }

  /** Invite/DM pauses last at most 24h on Discord's side; extend them while the lockdown lasts. */
  private async refreshIncidentActions(guildId: string, lockdownId: number): Promise<void> {
    const active = await this.current(guildId);
    if (!active || active.id !== lockdownId) return;
    const guild = this.core.client.guilds.cache.get(guildId);
    if (!guild) throw new Error('Guild unavailable');
    const snapshot = active.snapshot as Snapshot;
    const until = new Date(Date.now() + 24 * 3_600_000).toISOString();
    await guild.setIncidentActions({
      ...(snapshot.invites ? { invitesDisabledUntil: until } : {}),
      ...(snapshot.dms ? { dmsDisabledUntil: until } : {}),
    });
    if (snapshot.invites) snapshot.invites.applied = until;
    if (snapshot.dms) snapshot.dms.applied = until;
    await this.core.db.update(lockdowns).set({ snapshot }).where(eq(lockdowns.id, active.id));
    await this.core.scheduler.schedule('lockdown.refresh', { guildId, lockdownId }, { runAt: new Date(Date.now() + 23 * 3_600_000), guildId, uniqueKey: `lockdown-refresh:${lockdownId}` });
  }
}
