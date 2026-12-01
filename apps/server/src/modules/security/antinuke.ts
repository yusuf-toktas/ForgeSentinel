import { DANGEROUS_PERMISSION_BITS, type ModuleConfig } from '@forge/shared';
import { AuditLogEvent, OverwriteType, Routes, type Guild, type GuildAuditLogsEntry } from 'discord.js';
import { fetchMember, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { ModerationService } from '../moderation/service';
import type { IncidentAction, IncidentService } from './incidents';
import type { QuarantineService } from './quarantine';

type LimitKey = keyof ModuleConfig<'antinuke'>['limits'];

const ACTION_LIMIT: Partial<Record<AuditLogEvent, LimitKey>> = {
  [AuditLogEvent.ChannelDelete]: 'channelDelete',
  [AuditLogEvent.ChannelCreate]: 'channelCreate',
  [AuditLogEvent.RoleDelete]: 'roleDelete',
  [AuditLogEvent.RoleCreate]: 'roleCreate',
  [AuditLogEvent.MemberBanAdd]: 'ban',
  [AuditLogEvent.MemberKick]: 'kick',
  [AuditLogEvent.WebhookCreate]: 'webhookCreate',
  [AuditLogEvent.WebhookDelete]: 'webhookDelete',
  [AuditLogEvent.GuildUpdate]: 'guildUpdate',
  [AuditLogEvent.EmojiDelete]: 'expressionDelete',
  [AuditLogEvent.StickerDelete]: 'expressionDelete',
  [AuditLogEvent.SoundboardSoundDelete]: 'expressionDelete',
};

interface ActorWindow {
  events: Map<LimitKey, { at: number; targetId: string | null; detail?: Record<string, unknown> }[]>;
  respondedAt: number;
  incidentId: number | null;
}

const RESPONSE_COOLDOWN_MS = 10 * 60_000;
const hasDangerous = (bits: bigint) => (bits & DANGEROUS_PERMISSION_BITS) !== 0n;
const big = (v: unknown) => {
  try {
    return BigInt(String(v ?? '0'));
  } catch {
    return 0n;
  }
};

/**
 * Anti-nuke: correlates audit-log entries by executor, counts destructive actions per window and
 * responds when a limit is exceeded. Unauthorized privilege grants are reverted immediately.
 * Limits: the bot can only act on members below its highest role and never on the owner.
 */
export class AntiNukeService {
  private windows = new Map<string, ActorWindow>();

  constructor(
    private readonly core: Core,
    private readonly incidents: IncidentService,
    private readonly quarantine: QuarantineService,
    private readonly mod: ModerationService,
  ) {}

  private async trusted(guild: Guild, executorId: string, cfg: ModuleConfig<'antinuke'>): Promise<boolean> {
    if (executorId === guild.ownerId || executorId === this.core.client.user?.id) return true;
    if (cfg.trustedUserIds.includes(executorId)) return true;
    if (cfg.trustedRoleIds.length) {
      const member = await fetchMember(guild, executorId);
      if (member && cfg.trustedRoleIds.some((id) => member.roles.cache.has(id))) return true;
    }
    return false;
  }

  async onAuditLogEntry(entry: GuildAuditLogsEntry, guild: Guild): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'antinuke');
    if (!cfg.enabled || !entry.executorId) return;
    const executorId = entry.executorId;

    // Founder role: only the server owner may hold it, whoever assigned it.
    if (entry.action === AuditLogEvent.MemberRoleUpdate && cfg.founderRoleId && entry.targetId && entry.targetId !== guild.ownerId) {
      const added = entry.changes.find((c) => c.key === '$add')?.new as { id: string }[] | undefined;
      if (added?.some((r) => r.id === cfg.founderRoleId)) await this.removeFounder(guild, entry.targetId, executorId, cfg);
    }
    if (await this.trusted(guild, executorId, cfg)) return;

    const now = Date.now();
    const reverted: IncidentAction[] = [];
    let dangerous = false;

    if (entry.action === AuditLogEvent.MemberRoleUpdate && entry.targetId) {
      const added = (entry.changes.find((c) => c.key === '$add')?.new as { id: string }[] | undefined) ?? [];
      const dangerousRoles = added.map((r) => guild.roles.cache.get(r.id)).filter((r) => r && hasDangerous(r.permissions.bitfield));
      if (dangerousRoles.length) {
        dangerous = true;
        if (cfg.revertDangerousGrants && !cfg.observeOnly) {
          const target = await fetchMember(guild, entry.targetId);
          for (const role of dangerousRoles) {
            const ok = await target?.roles.remove(role!, 'Anti-nuke: unauthorized privileged role grant').then(() => true, () => false);
            reverted.push({ action: 'revert_role_grant', target: `${entry.targetId}:${role!.id}`, ok: Boolean(ok), at: new Date().toISOString() });
          }
        }
      }
    }
    if (entry.action === AuditLogEvent.RoleUpdate && entry.targetId) {
      const change = entry.changes.find((c) => c.key === 'permissions');
      if (change) {
        const added = big(change.new) & ~big(change.old);
        if (hasDangerous(added)) {
          dangerous = true;
          if (cfg.revertDangerousGrants && !cfg.observeOnly) {
            const role = guild.roles.cache.get(entry.targetId);
            const ok = await role?.setPermissions(big(change.old), 'Anti-nuke: unauthorized permission escalation').then(() => true, () => false);
            reverted.push({ action: 'revert_role_permissions', target: entry.targetId, ok: Boolean(ok), at: new Date().toISOString() });
          }
        }
      }
    }
    if ((entry.action === AuditLogEvent.ChannelOverwriteCreate || entry.action === AuditLogEvent.ChannelOverwriteUpdate) && entry.targetId) {
      const allow = entry.changes.find((c) => c.key === 'allow');
      if (allow && hasDangerous(big(allow.new) & ~big(allow.old))) {
        dangerous = true;
        const extra = entry.extra as { id?: string } | null;
        if (cfg.revertDangerousGrants && !cfg.observeOnly && extra?.id) {
          const deny = entry.changes.find((c) => c.key === 'deny');
          const typeChange = entry.changes.find((c) => c.key === 'type');
          const route = Routes.channelPermission(entry.targetId, extra.id);
          const ok =
            entry.action === AuditLogEvent.ChannelOverwriteCreate
              ? await this.core.client.rest.delete(route, { reason: 'Anti-nuke: unauthorized overwrite' }).then(() => true, () => false)
              : await this.core.client.rest
                  .put(route, { body: { allow: String(allow.old ?? '0'), deny: String(deny?.old ?? deny?.new ?? '0'), type: Number(typeChange?.new ?? typeChange?.old ?? OverwriteType.Role) }, reason: 'Anti-nuke: unauthorized overwrite' })
                  .then(() => true, () => false);
          reverted.push({ action: 'revert_overwrite', target: `${entry.targetId}:${extra.id}`, ok, at: new Date().toISOString() });
        }
      }
    }
    if (entry.action === AuditLogEvent.BotAdd && entry.targetId) {
      await this.unauthorizedBot(guild, entry.targetId, executorId, cfg);
      return;
    }

    const limitKey: LimitKey | undefined = dangerous ? 'dangerousRoleChange' : ACTION_LIMIT[entry.action];
    const weight = entry.action === AuditLogEvent.MemberPrune ? Number((entry.extra as { removed?: number } | null)?.removed ?? 1) : 1;
    const key: LimitKey | undefined = entry.action === AuditLogEvent.MemberPrune ? 'kick' : limitKey;
    if (!key) return;

    const win: ActorWindow = this.windows.get(`${guild.id}:${executorId}`) ?? { events: new Map(), respondedAt: 0, incidentId: null };
    this.windows.set(`${guild.id}:${executorId}`, win);
    const limit = cfg.limits[key];
    type Ev = { at: number; targetId: string | null; detail?: Record<string, unknown> };
    const list: Ev[] = (win.events.get(key) ?? []).filter((e: Ev) => now - e.at <= limit.seconds * 1000);
    const detail = entry.action === AuditLogEvent.ChannelDelete || entry.action === AuditLogEvent.RoleDelete ? Object.fromEntries(entry.changes.map((c) => [c.key, c.old])) : undefined;
    for (let i = 0; i < weight; i++) list.push({ at: now, targetId: entry.targetId, detail });
    win.events.set(key, list);

    if (reverted.length && win.incidentId) await this.incidents.addActions(guild.id, win.incidentId, reverted);
    if (list.length <= limit.count && !(dangerous && reverted.length)) return;

    // Limit exceeded (or a privileged grant was reverted): open/extend an incident.
    const summary = `${userTag((await this.core.client.users.fetch(executorId).catch(() => null)) ?? { username: executorId, discriminator: '0' })} performed ${list.length}× ${key} within ${limit.seconds}s (limit ${limit.count}).`;
    const deleted = list.filter((e) => e.detail).map((e) => ({ id: e.targetId, ...e.detail }));
    if (!win.incidentId) {
      const row = await this.incidents.create(
        guild.id,
        {
          kind: dangerous ? 'permission_escalation' : 'nuke',
          severity: 'critical',
          title: dangerous ? 'Unauthorized privilege escalation' : `Possible nuke: mass ${key}`,
          summary,
          actorId: executorId,
          observeOnly: cfg.observeOnly,
          details: { key, count: list.length, limit, deleted },
        },
        { channelId: cfg.alertChannelId, roleIds: cfg.alertRoleIds },
      );
      win.incidentId = row.id;
      if (reverted.length) await this.incidents.addActions(guild.id, row.id, reverted);
    } else {
      await this.incidents.addActions(guild.id, win.incidentId, [], { summary, details: { key, count: list.length, deleted } });
    }
    if (cfg.observeOnly || now - win.respondedAt < RESPONSE_COOLDOWN_MS) return;
    win.respondedAt = now;
    const actions = await this.respond(guild, executorId, cfg.response, win.incidentId!);
    if (key === 'webhookCreate' && list.length > limit.count) {
      for (const e of list) {
        if (!e.targetId) continue;
        const ok = await this.core.client.deleteWebhook(e.targetId, { reason: 'Anti-nuke: webhook spam' }).then(() => true, () => false);
        actions.push({ action: 'delete_webhook', target: e.targetId, ok, at: new Date().toISOString() });
      }
    }
    await this.incidents.addActions(guild.id, win.incidentId!, actions);
  }

  private async respond(guild: Guild, executorId: string, response: ModuleConfig<'antinuke'>['response'], incidentId: number): Promise<IncidentAction[]> {
    const me = guild.members.me!;
    const at = () => new Date().toISOString();
    const member = await fetchMember(guild, executorId);
    if (!member) return [{ action: response, target: executorId, ok: false, error: 'Executor is no longer a member', at: at() }];
    const reason = `Anti-nuke (incident #${incidentId})`;
    const sys = { guild, member: me, source: 'antinuke' as const, reason };
    try {
      if (response === 'alert') return [];
      if (response === 'strip_roles' || response === 'quarantine') {
        const r = await this.quarantine.apply(guild, member, { reason, source: 'antinuke', incidentId, actor: me, onlyDangerous: response === 'strip_roles' });
        const actions: IncidentAction[] = [{ action: response, target: executorId, ok: r.ok, error: r.error, at: at() }];
        // A bot's privileges come from its managed role, which cannot be removed: kick instead.
        if (member.user.bot && (!r.ok || hasDangerous(member.permissions.bitfield))) {
          const ok = await this.mod.kick(sys, member).then(() => true, (err: Error) => err.message);
          actions.push({ action: 'kick_bot', target: executorId, ok: ok === true, error: ok === true ? undefined : String(ok), at: at() });
        }
        return actions;
      }
      if (response === 'kick') await this.mod.kick(sys, member);
      if (response === 'ban') await this.mod.ban(sys, member.id);
      return [{ action: response, target: executorId, ok: true, at: at() }];
    } catch (err) {
      return [{ action: response, target: executorId, ok: false, error: (err as Error).message, at: at() }];
    }
  }

  private async removeFounder(guild: Guild, targetId: string, executorId: string, cfg: ModuleConfig<'antinuke'>): Promise<void> {
    const member = await fetchMember(guild, targetId);
    const ok = cfg.observeOnly ? false : await member?.roles.remove(cfg.founderRoleId!, 'Founder role is reserved for the server owner').then(() => true, () => false);
    await this.incidents.create(
      guild.id,
      {
        kind: 'founder_role',
        severity: 'high',
        title: 'Founder role assigned to a non-owner',
        summary: `<@${executorId}> gave the Founder role to <@${targetId}>. ${ok ? 'The role was removed.' : cfg.observeOnly ? 'Observe mode: no action taken.' : 'The role could not be removed (check the bot role position).'}`,
        actorId: executorId,
        observeOnly: cfg.observeOnly,
        details: { targetId },
      },
      { channelId: cfg.alertChannelId, roleIds: cfg.alertRoleIds },
    );
  }

  private async unauthorizedBot(guild: Guild, botId: string, executorId: string, cfg: ModuleConfig<'antinuke'>): Promise<void> {
    const actions: IncidentAction[] = [];
    if (cfg.unauthorizedBot === 'kick' && !cfg.observeOnly) {
      const bot = await fetchMember(guild, botId);
      if (bot) {
        const ok = await this.mod.kick({ guild, member: guild.members.me!, source: 'antinuke', reason: 'Bot added by a non-trusted member' }, bot).then(() => true, (err: Error) => err.message);
        actions.push({ action: 'kick_bot', target: botId, ok: ok === true, error: ok === true ? undefined : String(ok), at: new Date().toISOString() });
      }
    }
    const row = await this.incidents.create(
      guild.id,
      {
        kind: 'suspicious_bot',
        severity: 'high',
        title: 'Bot added by a non-trusted member',
        summary: `<@${executorId}> added the bot <@${botId}>.`,
        actorId: executorId,
        observeOnly: cfg.observeOnly,
        details: { botId },
      },
      { channelId: cfg.alertChannelId, roleIds: cfg.alertRoleIds },
    );
    if (actions.length) await this.incidents.addActions(guild.id, row.id, actions);
  }

  /** Housekeeping: drop idle windows (called periodically). */
  prune(): void {
    const now = Date.now();
    for (const [k, w] of this.windows) {
      const latest = Math.max(0, ...[...w.events.values()].flat().map((e) => e.at));
      if (now - latest > 3_600_000) this.windows.delete(k);
    }
  }
}
