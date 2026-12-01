import { PermissionFlagsBits } from 'discord-api-types/v10';
import { z } from 'zod';

/** Discord permission names, excluding deprecated aliases that share a bit with another name. */
const DEPRECATED_ALIASES = new Set(['ManageEmojisAndStickers']);
export type DiscordPermissionName = Exclude<keyof typeof PermissionFlagsBits, 'ManageEmojisAndStickers'>;
export const DISCORD_PERMISSION_NAMES = Object.keys(PermissionFlagsBits).filter(
  (k) => !DEPRECATED_ALIASES.has(k),
) as DiscordPermissionName[];

export const permissionNameSchema = z.enum(DISCORD_PERMISSION_NAMES as [DiscordPermissionName, ...DiscordPermissionName[]]);

export function permissionsToBits(names: readonly DiscordPermissionName[]): bigint {
  let bits = 0n;
  for (const name of names) bits |= PermissionFlagsBits[name];
  return bits;
}

export function bitsToPermissions(bits: bigint | string): DiscordPermissionName[] {
  const value = BigInt(bits);
  return DISCORD_PERMISSION_NAMES.filter((name) => (value & PermissionFlagsBits[name]) === PermissionFlagsBits[name]);
}

export function hasAllBits(bits: bigint | string, required: bigint): boolean {
  return (BigInt(bits) & required) === required;
}

/**
 * Permissions that make a role "privileged". Roles holding any of these can never be handed out by
 * self-assignable role panels, verification, automations or custom commands, and granting them is
 * watched by anti-nuke.
 */
export const DANGEROUS_PERMISSIONS: readonly DiscordPermissionName[] = [
  'Administrator',
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
  'ManageWebhooks',
  'ManageGuildExpressions',
  'ManageEvents',
  'ManageThreads',
  'ManageMessages',
  'ManageNicknames',
  'BanMembers',
  'KickMembers',
  'ModerateMembers',
  'MentionEveryone',
  'ViewAuditLog',
  'MuteMembers',
  'DeafenMembers',
  'MoveMembers',
  'ViewCreatorMonetizationAnalytics',
  'ViewGuildInsights',
  'PinMessages',
];
export const DANGEROUS_PERMISSION_BITS = permissionsToBits(DANGEROUS_PERMISSIONS);

export function isDangerousBits(bits: bigint | string): boolean {
  return (BigInt(bits) & DANGEROUS_PERMISSION_BITS) !== 0n;
}

/**
 * Permissions Forge Sentinel requests when it is invited. Administrator is intentionally absent;
 * see docs/DISCORD_SETUP.md for what each one is used for.
 */
export const BOT_REQUIRED_PERMISSIONS: readonly DiscordPermissionName[] = [
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'CreatePrivateThreads',
  'EmbedLinks',
  'AttachFiles',
  'ReadMessageHistory',
  'AddReactions',
  'UseExternalEmojis',
  'ManageMessages',
  'PinMessages',
  'ManageThreads',
  'ManageChannels',
  'ManageRoles',
  'ManageGuild',
  'ManageWebhooks',
  'ManageNicknames',
  'ManageEvents',
  'CreateEvents',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ViewAuditLog',
  'MentionEveryone',
  'SendPolls',
];

export const snowflakeSchema = z.string().regex(/^\d{15,21}$/, 'Invalid Discord ID');

/** Channel kinds the platform understands, mapped to Discord ChannelType numbers. */
export const CHANNEL_KINDS = {
  text: 0,
  voice: 2,
  category: 4,
  announcement: 5,
  stage: 13,
  forum: 15,
  media: 16,
} as const;
export type ChannelKind = keyof typeof CHANNEL_KINDS;

export function channelKindFromType(type: number): ChannelKind | 'other' {
  const entry = Object.entries(CHANNEL_KINDS).find(([, v]) => v === type);
  return (entry?.[0] as ChannelKind | undefined) ?? 'other';
}

/** Channels that can receive normal bot messages. */
export const MESSAGEABLE_CHANNEL_TYPES: readonly number[] = [0, 5, 2, 13];

/** Format a user mention / channel mention / role mention. */
export const mention = {
  user: (id: string) => `<@${id}>`,
  channel: (id: string) => `<#${id}>`,
  role: (id: string) => `<@&${id}>`,
};

/** Snowflake → creation timestamp (ms). */
export function snowflakeToTimestamp(id: string): number {
  return Number((BigInt(id) >> 22n) + 1420070400000n);
}
