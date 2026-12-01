/**
 * In-memory model of the Discord objects Forge Sentinel touches. Shapes follow the Discord API
 * (snake_case JSON) closely enough for discord.js to consume them.
 */

export const EPOCH = 1420070400000n;
let counter = 0n;
export function snowflake(at = Date.now()): string {
  counter = (counter + 1n) & 0xfffn;
  return (((BigInt(at) - EPOCH) << 22n) | (1n << 17n) | counter).toString();
}

export const P = {
  CreateInstantInvite: 1n << 0n,
  KickMembers: 1n << 1n,
  BanMembers: 1n << 2n,
  Administrator: 1n << 3n,
  ManageChannels: 1n << 4n,
  ManageGuild: 1n << 5n,
  AddReactions: 1n << 6n,
  ViewAuditLog: 1n << 7n,
  ViewChannel: 1n << 10n,
  SendMessages: 1n << 11n,
  ManageMessages: 1n << 13n,
  EmbedLinks: 1n << 14n,
  AttachFiles: 1n << 15n,
  ReadMessageHistory: 1n << 16n,
  MentionEveryone: 1n << 17n,
  Connect: 1n << 20n,
  ManageNicknames: 1n << 27n,
  ManageRoles: 1n << 28n,
  ManageWebhooks: 1n << 29n,
  ManageGuildExpressions: 1n << 30n,
  ManageEvents: 1n << 33n,
  ManageThreads: 1n << 34n,
  CreatePublicThreads: 1n << 35n,
  SendMessagesInThreads: 1n << 38n,
  ModerateMembers: 1n << 40n,
  PinMessages: 1n << 51n,
};
export const ALL_PERMISSIONS = (1n << 53n) - 1n;

export interface FakeUser {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
  bot: boolean;
  discriminator: string;
}

export interface Overwrite {
  id: string;
  type: 0 | 1;
  allow: string;
  deny: string;
}

export interface FakeRole {
  id: string;
  name: string;
  color: number;
  hoist: boolean;
  icon: null;
  unicode_emoji: null;
  position: number;
  permissions: string;
  managed: boolean;
  mentionable: boolean;
  flags: number;
  tags?: { bot_id?: string };
}

export interface FakeChannel {
  id: string;
  type: number;
  guild_id?: string;
  name: string;
  position: number;
  parent_id: string | null;
  permission_overwrites: Overwrite[];
  topic?: string | null;
  nsfw?: boolean;
  rate_limit_per_user?: number;
  bitrate?: number;
  user_limit?: number;
  available_tags?: { id: string; name: string; emoji_id: string | null; emoji_name: string | null; moderated: boolean }[];
  default_reaction_emoji?: { emoji_id: string | null; emoji_name: string | null } | null;
  default_sort_order?: number | null;
  default_forum_layout?: number;
  flags?: number;
  last_message_id?: string | null;
  recipients?: FakeUser[];
  owner_id?: string;
  thread_metadata?: Record<string, unknown>;
  applied_tags?: string[];
  message_count?: number;
  member_count?: number;
}

export interface FakeMember {
  user_id: string;
  nick: string | null;
  roles: string[];
  joined_at: string;
  communication_disabled_until: string | null;
  pending: boolean;
  flags: number;
}

export interface FakeMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: FakeUser;
  content: string;
  timestamp: string;
  edited_timestamp: string | null;
  tts: boolean;
  mention_everyone: boolean;
  mentions: FakeUser[];
  mention_roles: string[];
  attachments: { id: string; filename: string; size: number; url: string; proxy_url: string; content_type?: string }[];
  embeds: unknown[];
  components: unknown[];
  pinned: boolean;
  type: number;
  flags: number;
  webhook_id?: string;
  poll?: unknown;
  reactions?: { emoji: { id: string | null; name: string | null }; count: number; me: boolean }[];
}

export interface AuditEntry {
  id: string;
  action_type: number;
  user_id: string | null;
  target_id: string | null;
  changes?: { key: string; old_value?: unknown; new_value?: unknown }[];
  options?: Record<string, unknown>;
  reason?: string;
}

export interface FakeGuild {
  id: string;
  name: string;
  icon: string | null;
  owner_id: string;
  description: string | null;
  features: string[];
  verification_level: number;
  default_message_notifications: number;
  explicit_content_filter: number;
  system_channel_id: string | null;
  system_channel_flags: number;
  rules_channel_id: string | null;
  public_updates_channel_id: string | null;
  preferred_locale: string;
  roles: Map<string, FakeRole>;
  channels: Map<string, FakeChannel>;
  members: Map<string, FakeMember>;
  bans: Map<string, { user: FakeUser; reason: string | null }>;
  invites: Map<string, { code: string; channel_id: string; uses: number; max_uses: number; inviter_id: string | null; created_at: string }>;
  incidents_data: { invites_disabled_until: string | null; dms_disabled_until: string | null } | null;
  onboarding: { guild_id: string; prompts: unknown[]; default_channel_ids: string[]; enabled: boolean; mode: number };
  welcome_screen: { description: string | null; welcome_channels: unknown[] };
  automod: Map<string, Record<string, unknown>>;
  scheduledEvents: Map<string, Record<string, unknown>>;
  audit: AuditEntry[];
  webhooks: Map<string, { id: string; channel_id: string; name: string }>;
}

export function makeUser(partial: Partial<FakeUser> & { id?: string; username: string }): FakeUser {
  return { id: partial.id ?? snowflake(), username: partial.username, global_name: partial.global_name ?? null, avatar: partial.avatar ?? null, bot: partial.bot ?? false, discriminator: '0' };
}

/** Guild-level permissions of a member (owner and Administrator get everything). */
export function memberPermissions(guild: FakeGuild, userId: string): bigint {
  if (guild.owner_id === userId) return ALL_PERMISSIONS;
  const member = guild.members.get(userId);
  if (!member) return 0n;
  let bits = BigInt(guild.roles.get(guild.id)?.permissions ?? '0');
  for (const id of member.roles) bits |= BigInt(guild.roles.get(id)?.permissions ?? '0');
  return bits & P.Administrator ? ALL_PERMISSIONS : bits;
}

/** Discord's channel permission algorithm (everyone → roles → member overwrites). */
export function channelPermissions(guild: FakeGuild, channel: FakeChannel, userId: string): bigint {
  const base = memberPermissions(guild, userId);
  if (base === ALL_PERMISSIONS && (guild.owner_id === userId || base & P.Administrator)) return ALL_PERMISSIONS;
  const member = guild.members.get(userId);
  if (!member) return 0n;
  let bits = base;
  const ow = (id: string) => channel.permission_overwrites.find((o) => o.id === id);
  const everyone = ow(guild.id);
  if (everyone) bits = (bits & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const roleId of member.roles) {
    const o = ow(roleId);
    if (o) {
      allow |= BigInt(o.allow);
      deny |= BigInt(o.deny);
    }
  }
  bits = (bits & ~deny) | allow;
  const mine = ow(userId);
  if (mine) bits = (bits & ~BigInt(mine.deny)) | BigInt(mine.allow);
  return bits;
}

export function highestRolePosition(guild: FakeGuild, userId: string): number {
  if (guild.owner_id === userId) return Number.MAX_SAFE_INTEGER;
  const member = guild.members.get(userId);
  return Math.max(0, ...(member?.roles ?? []).map((id) => guild.roles.get(id)?.position ?? 0));
}
