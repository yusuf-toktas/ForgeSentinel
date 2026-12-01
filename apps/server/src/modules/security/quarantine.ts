import { PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';
import { and, desc, eq } from 'drizzle-orm';
import { botCanTarget, describeDenial, isDangerousRole } from '../../core/permissions';
import { quarantines } from '../../db/schema';
import { COLORS, fetchMember, simpleEmbed, tryDm, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { ModerationService } from '../moderation/service';

export type QuarantineRow = typeof quarantines.$inferSelect;

export interface QuarantineResult {
  ok: boolean;
  error?: string;
  removedRoles: string[];
  skippedRoles: string[];
  quarantineId?: number;
}

/**
 * Reversible isolation. Quarantine saves the member's roles, removes every role the bot can
 * manage and adds the quarantine role. "Strip" removes only privileged roles (anti-nuke). Both
 * can be undone exactly from the saved snapshot, and quarantine survives leaving and rejoining.
 */
export class QuarantineService {
  constructor(
    private readonly core: Core,
    private readonly mod: ModerationService,
  ) {}

  async active(guildId: string, userId: string): Promise<QuarantineRow | null> {
    const [row] = await this.core.db
      .select()
      .from(quarantines)
      .where(and(eq(quarantines.guildId, guildId), eq(quarantines.userId, userId), eq(quarantines.status, 'active')))
      .orderBy(desc(quarantines.id))
      .limit(1);
    return row ?? null;
  }

  async apply(
    guild: Guild,
    member: GuildMember,
    opts: { reason: string; source: string; incidentId?: number | null; actor: GuildMember; onlyDangerous?: boolean },
  ): Promise<QuarantineResult> {
    const me = guild.members.me;
    if (!me) return { ok: false, error: 'Bot member unavailable', removedRoles: [], skippedRoles: [] };
    const check = botCanTarget(me, member);
    if (!check.ok) return { ok: false, error: describeDenial(check), removedRoles: [], skippedRoles: [] };
    const cfg = await this.core.configs.get(guild.id, 'verification');
    const quarantineRole = opts.onlyDangerous ? null : guild.roles.cache.get(cfg.quarantineRoleId ?? '');
    if (!opts.onlyDangerous && !quarantineRole) return { ok: false, error: 'No quarantine role configured (Verification settings)', removedRoles: [], skippedRoles: [] };

    const existing = await this.active(guild.id, member.id);
    const candidates = member.roles.cache.filter((r) => r.id !== guild.id && r.id !== quarantineRole?.id && (!opts.onlyDangerous || isDangerousRole(r)));
    const removable = candidates.filter((r) => !r.managed && me.roles.highest.comparePositionTo(r) > 0);
    const skipped = candidates.filter((r) => !removable.has(r.id)).map((r) => r.id);
    const removed = [...removable.keys()];
    try {
      if (removed.length) await member.roles.remove(removed, `Quarantine: ${opts.reason}`.slice(0, 500));
      if (quarantineRole && !member.roles.cache.has(quarantineRole.id)) await member.roles.add(quarantineRole, `Quarantine: ${opts.reason}`.slice(0, 500));
    } catch (err) {
      return { ok: false, error: (err as Error).message, removedRoles: [], skippedRoles: skipped };
    }
    let row: QuarantineRow;
    if (existing) {
      const merged = [...new Set([...(existing.rolesBefore as string[]), ...removed])];
      [row] = (await this.core.db.update(quarantines).set({ rolesBefore: merged }).where(eq(quarantines.id, existing.id)).returning()) as [QuarantineRow];
    } else {
      [row] = (await this.core.db
        .insert(quarantines)
        .values({ guildId: guild.id, userId: member.id, rolesBefore: removed, reason: opts.reason, source: opts.source, incidentId: opts.incidentId ?? null, createdBy: opts.actor.id, status: 'active' })
        .returning()) as [QuarantineRow];
    }
    await this.mod.createCase(
      { guild, member: opts.actor, source: opts.source as any, reason: opts.reason },
      { type: 'quarantine', target: { id: member.id, tag: userTag(member.user) }, reason: opts.reason, metadata: { onlyDangerous: Boolean(opts.onlyDangerous), removed, skipped, incidentId: opts.incidentId ?? null } },
    );
    if (!opts.onlyDangerous) {
      void tryDm(member.user, simpleEmbed(guild.name, `You were placed in quarantine by the security system while staff reviews recent activity.\nReason: ${opts.reason}\nIf this is a mistake, a staff member will release you.`, COLORS.orange));
    }
    return { ok: true, removedRoles: removed, skippedRoles: skipped, quarantineId: row.id };
  }

  /** Restore saved roles. Privileged roles are only restored when `allowDangerous` is true. */
  async release(guild: Guild, userId: string, actor: GuildMember, allowDangerous: boolean, reason = 'Released from quarantine'): Promise<{ restored: string[]; skipped: string[] }> {
    const row = await this.active(guild.id, userId);
    if (!row) throw new Error('This member is not quarantined');
    const me = guild.members.me!;
    const member = await fetchMember(guild, userId);
    const cfg = await this.core.configs.get(guild.id, 'verification');
    const restored: string[] = [];
    const skipped: string[] = [];
    if (member) {
      if (cfg.quarantineRoleId && member.roles.cache.has(cfg.quarantineRoleId)) await member.roles.remove(cfg.quarantineRoleId, reason);
      for (const id of row.rolesBefore as string[]) {
        const role = guild.roles.cache.get(id);
        if (!role || role.managed || me.roles.highest.comparePositionTo(role) <= 0 || (isDangerousRole(role) && !allowDangerous)) {
          skipped.push(id);
          continue;
        }
        restored.push(id);
      }
      if (restored.length) await member.roles.add(restored, reason);
    }
    await this.core.db.update(quarantines).set({ status: 'released', releasedAt: new Date(), releasedBy: actor.id }).where(eq(quarantines.id, row.id));
    await this.mod.createCase(
      { guild, member: actor, source: actor.id === me.id ? 'system' : 'dashboard', reason },
      { type: 'unquarantine', target: { id: userId, tag: member ? userTag(member.user) : userId }, reason, status: 'completed', metadata: { restored, skipped } },
    );
    return { restored, skipped };
  }

  /** Re-apply an active quarantine when the member rejoins (prevents evasion by rejoining). */
  async onMemberJoin(member: GuildMember): Promise<boolean> {
    const row = await this.active(member.guild.id, member.id);
    if (!row) return false;
    const cfg = await this.core.configs.get(member.guild.id, 'verification');
    const role = member.guild.roles.cache.get(cfg.quarantineRoleId ?? '');
    if (role && member.guild.members.me && member.guild.members.me.roles.highest.comparePositionTo(role) > 0) {
      await member.roles.add(role, 'Quarantine is still active (rejoined)').catch(() => undefined);
    }
    return true;
  }

  async list(guildId: string, status?: string) {
    return this.core.db
      .select()
      .from(quarantines)
      .where(and(eq(quarantines.guildId, guildId), status ? eq(quarantines.status, status) : undefined))
      .orderBy(desc(quarantines.id))
      .limit(300);
  }

  canReleaseDangerous(member: GuildMember): boolean {
    return member.id === member.guild.ownerId || member.permissions.has(PermissionFlagsBits.Administrator);
  }
}
