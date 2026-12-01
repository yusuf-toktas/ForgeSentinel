import { PERMISSION_PRESETS, DANGEROUS_PERMISSION_BITS, type DashboardPermission } from '@forge/shared';
import { PermissionFlagsBits, type GuildMember, type Role } from 'discord.js';
import type { ConfigStore } from './configs';

export type Denial =
  | 'self'
  | 'target_owner'
  | 'actor_hierarchy'
  | 'bot_hierarchy'
  | 'missing_discord_permission'
  | 'managed_role'
  | 'dangerous_role'
  | 'everyone_role';

export type Check = { ok: true } | { ok: false; reason: Denial; detail?: string };
const ok: Check = { ok: true };
const deny = (reason: Denial, detail?: string): Check => ({ ok: false, reason, detail });

/**
 * Authorization rules shared by the dashboard API and the bot.
 *
 *  1. Policy: Forge Sentinel permission keys granted to Discord role IDs (never names).
 *  2. Discord parity: an action with a Discord equivalent also needs the member's real Discord
 *     permission and must respect role hierarchy for both the actor and the bot.
 */
export class PermissionService {
  constructor(private readonly configs: ConfigStore) {}

  async resolve(member: GuildMember): Promise<Set<DashboardPermission>> {
    const guild = member.guild;
    if (guild.ownerId === member.id) return new Set(PERMISSION_PRESETS.founder);
    const access = await this.configs.get(guild.id, 'access');
    const granted = new Set<DashboardPermission>();
    const has = (id: string) => member.roles.cache.has(id);

    for (const binding of access.bindings) {
      if (!has(binding.roleId)) continue;
      if (binding.preset !== 'custom') for (const p of PERMISSION_PRESETS[binding.preset]) granted.add(p);
      for (const p of binding.permissions) granted.add(p);
    }
    for (const binding of access.userBindings) {
      if (binding.userId === member.id) for (const p of binding.permissions) granted.add(p);
    }
    const discord = member.permissions;
    if (access.discordAdministratorsAreAdmins && discord.has(PermissionFlagsBits.Administrator)) {
      for (const p of PERMISSION_PRESETS.administrator) granted.add(p);
    }
    if (
      access.discordModeratorsAreModerators &&
      discord.any([PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.ModerateMembers])
    ) {
      for (const p of PERMISSION_PRESETS.moderator) granted.add(p);
    }
    return granted;
  }
}

/** Actor may act on target (owner is untouchable; strict role hierarchy). */
export function actorCanTarget(actor: GuildMember, target: GuildMember): Check {
  if (actor.id === target.id) return deny('self');
  if (target.id === target.guild.ownerId) return deny('target_owner');
  if (actor.id === actor.guild.ownerId) return ok;
  if (actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) return deny('actor_hierarchy');
  return ok;
}

/** The bot can act on target. */
export function botCanTarget(me: GuildMember, target: GuildMember): Check {
  if (target.id === target.guild.ownerId) return deny('target_owner');
  if (me.roles.highest.comparePositionTo(target.roles.highest) <= 0) return deny('bot_hierarchy');
  return ok;
}

export function requireDiscordPermission(member: GuildMember, bit: bigint, name: string): Check {
  return member.permissions.has(bit) ? ok : deny('missing_discord_permission', name);
}

/** Member (actor) may hand out / remove this role. */
export function actorCanManageRole(actor: GuildMember, role: Role): Check {
  if (role.id === role.guild.id) return deny('everyone_role');
  if (role.managed) return deny('managed_role');
  if (actor.id === actor.guild.ownerId) return ok;
  if (!actor.permissions.has(PermissionFlagsBits.ManageRoles)) return deny('missing_discord_permission', 'ManageRoles');
  if (actor.roles.highest.comparePositionTo(role) <= 0) return deny('actor_hierarchy');
  return ok;
}

export function botCanManageRole(me: GuildMember, role: Role): Check {
  if (role.id === role.guild.id) return deny('everyone_role');
  if (role.managed) return deny('managed_role');
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return deny('missing_discord_permission', 'ManageRoles');
  if (me.roles.highest.comparePositionTo(role) <= 0) return deny('bot_hierarchy');
  return ok;
}

export function isDangerousRole(role: Role): boolean {
  return (role.permissions.bitfield & DANGEROUS_PERMISSION_BITS) !== 0n;
}

/**
 * Roles that members can give themselves (panels, onboarding helpers), automations and custom
 * commands: never privileged, never managed, never @everyone, and manageable by the bot.
 */
export function isSafeAssignableRole(me: GuildMember, role: Role): Check {
  if (isDangerousRole(role)) return deny('dangerous_role');
  return botCanManageRole(me, role);
}

export const DENIAL_MESSAGES: Record<Denial, string> = {
  self: 'You cannot do this to yourself.',
  target_owner: 'The server owner cannot be targeted.',
  actor_hierarchy: 'Your highest role must be above the target’s highest role.',
  bot_hierarchy: 'Forge Sentinel’s role must be above the target. Move the bot role higher in Server Settings → Roles.',
  missing_discord_permission: 'You do not have the required Discord permission.',
  managed_role: 'This role is managed by an integration and cannot be assigned.',
  dangerous_role: 'This role has privileged permissions and cannot be assigned this way.',
  everyone_role: '@everyone cannot be assigned.',
};

export function describeDenial(check: Check): string {
  if (check.ok) return '';
  return check.detail ? `${DENIAL_MESSAGES[check.reason]} (${check.detail})` : DENIAL_MESSAGES[check.reason];
}
