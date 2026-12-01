import { bitsToPermissions, normalizeName, type ServerTemplate } from '@forge/shared';
import { ChannelType, PermissionFlagsBits, type Guild, type GuildChannel } from 'discord.js';

/** Plain, serializable picture of a guild's structure (planner input and backup format). */
export interface SnapshotRole {
  id: string;
  name: string;
  color: number;
  hoist: boolean;
  mentionable: boolean;
  permissions: string;
  position: number;
  managed: boolean;
}

export interface SnapshotOverwrite {
  id: string;
  type: 0 | 1;
  allow: string;
  deny: string;
}

export interface SnapshotChannel {
  id: string;
  name: string;
  type: number;
  parentId: string | null;
  position: number;
  topic: string | null;
  nsfw: boolean;
  slowmode: number;
  userLimit: number;
  overwrites: SnapshotOverwrite[];
  tags: { id: string; name: string; emoji: string | null; moderated: boolean }[];
  requireTag: boolean;
  defaultReaction: string | null;
  defaultSortOrder: number | null;
  defaultLayout: number;
}

export interface GuildSnapshot {
  version: 1;
  takenAt: string;
  guild: {
    id: string;
    name: string;
    description: string | null;
    verificationLevel: number;
    explicitContentFilter: number;
    defaultNotifications: number;
    systemChannelId: string | null;
    systemChannelFlags: number;
    rulesChannelId: string | null;
    publicUpdatesChannelId: string | null;
    features: string[];
    preferredLocale: string;
    ownerId: string;
  };
  everyonePermissions: string;
  roles: SnapshotRole[];
  channels: SnapshotChannel[];
  bot: { userId: string; highestPosition: number; permissions: string; isAdmin: boolean };
}

const REQUIRE_TAG_FLAG = 1 << 4;

export function snapshotGuild(guild: Guild): GuildSnapshot {
  const me = guild.members.me!;
  return {
    version: 1,
    takenAt: new Date().toISOString(),
    guild: {
      id: guild.id,
      name: guild.name,
      description: guild.description,
      verificationLevel: guild.verificationLevel,
      explicitContentFilter: guild.explicitContentFilter,
      defaultNotifications: guild.defaultMessageNotifications,
      systemChannelId: guild.systemChannelId,
      systemChannelFlags: Number(guild.systemChannelFlags.bitfield),
      rulesChannelId: guild.rulesChannelId,
      publicUpdatesChannelId: guild.publicUpdatesChannelId,
      features: [...guild.features],
      preferredLocale: guild.preferredLocale,
      ownerId: guild.ownerId,
    },
    everyonePermissions: guild.roles.everyone.permissions.bitfield.toString(),
    roles: [...guild.roles.cache.values()]
      .filter((r) => r.id !== guild.id)
      .map((r) => ({ id: r.id, name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions.bitfield.toString(), position: r.position, managed: r.managed }))
      .sort((a, b) => b.position - a.position),
    channels: [...guild.channels.cache.values()]
      .filter((c) => !c.isThread())
      .map((raw) => {
        const c = raw as GuildChannel;
        const any = c as GuildChannel & Record<string, any>;
        return {
          id: c.id,
          name: c.name,
          type: c.type,
          parentId: c.parentId,
          position: c.rawPosition,
          topic: any.topic ?? null,
          nsfw: Boolean(any.nsfw),
          slowmode: any.rateLimitPerUser ?? 0,
          userLimit: any.userLimit ?? 0,
          overwrites: c.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type as 0 | 1, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() })),
          tags: (any.availableTags ?? []).map((t: any) => ({ id: t.id, name: t.name, emoji: t.emoji?.name ?? null, moderated: t.moderated })),
          requireTag: Boolean(Number(any.flags?.bitfield ?? 0) & REQUIRE_TAG_FLAG),
          defaultReaction: any.defaultReactionEmoji?.name ?? null,
          defaultSortOrder: any.defaultSortOrder ?? null,
          defaultLayout: any.defaultForumLayout ?? 0,
        };
      })
      .sort((a, b) => a.position - b.position),
    bot: { userId: me.id, highestPosition: me.roles.highest.position, permissions: me.permissions.bitfield.toString(), isAdmin: me.permissions.has(PermissionFlagsBits.Administrator) },
  };
}

const TYPE_NAME: Record<number, 'text' | 'voice' | 'announcement' | 'forum' | 'stage'> = {
  [ChannelType.GuildText]: 'text',
  [ChannelType.GuildVoice]: 'voice',
  [ChannelType.GuildAnnouncement]: 'announcement',
  [ChannelType.GuildForum]: 'forum',
  [ChannelType.GuildStageVoice]: 'stage',
};

/**
 * Convert a snapshot into a template. Keys are derived from the original IDs ("r<id>", "c<id>"),
 * so restoring a backup matches surviving entities by ID first and recreates only missing ones.
 * Overwrites for members (type 1) cannot be expressed in templates and are reported.
 */
export function snapshotToTemplate(s: GuildSnapshot, opts: { id: string; name: string; idKeys?: boolean } = { id: 'export', name: 'Export', idKeys: false }): { template: ServerTemplate; keys: Map<string, string>; skipped: string[] } {
  const keys = new Map<string, string>();
  const used = new Set<string>();
  const skipped: string[] = [];
  const keyFor = (prefix: string, id: string, name: string) => {
    if (opts.idKeys) return `${prefix}${id}`;
    const base = normalizeName(name).slice(0, 34) || prefix;
    let k = base;
    for (let i = 2; used.has(k); i++) k = `${base}-${i}`;
    used.add(k);
    return k;
  };
  const roles = s.roles.filter((r) => !r.managed);
  for (const r of roles) keys.set(r.id, keyFor('r', r.id, r.name));
  for (const c of s.channels) keys.set(c.id, keyFor('c', c.id, c.name));

  const overwrites = (list: SnapshotOverwrite[]) =>
    list.flatMap((o) => {
      if (o.type === 1) {
        if (o.id !== s.bot.userId) skipped.push(`member overwrite ${o.id}`);
        return o.id === s.bot.userId ? [{ target: '@bot', allow: bitsToPermissions(o.allow), deny: bitsToPermissions(o.deny) }] : [];
      }
      const target = o.id === s.guild.id ? '@everyone' : keys.get(o.id);
      if (!target) return [];
      return [{ target, allow: bitsToPermissions(o.allow), deny: bitsToPermissions(o.deny) }];
    });

  const toChannel = (c: SnapshotChannel) => {
    const type = TYPE_NAME[c.type];
    if (!type) {
      skipped.push(`channel ${c.name} (unsupported type ${c.type})`);
      return null;
    }
    return {
      key: keys.get(c.id)!,
      name: c.name,
      type,
      topic: c.topic ?? undefined,
      nsfw: c.nsfw,
      slowmode: c.slowmode,
      userLimit: c.userLimit,
      readOnly: false,
      writers: [],
      private: false,
      viewers: [],
      overwrites: overwrites(c.overwrites),
      ...(type === 'forum' ? { forum: { tags: c.tags.map((t) => ({ name: t.name, emoji: t.emoji ?? undefined, moderated: t.moderated })), requireTag: c.requireTag, defaultSortOrder: c.defaultSortOrder === 1 ? ('creation_date' as const) : ('latest_activity' as const), defaultLayout: c.defaultLayout === 2 ? ('gallery' as const) : ('list' as const), defaultReaction: c.defaultReaction ?? undefined } } : {}),
      messages: [],
    };
  };

  const categories = s.channels.filter((c) => c.type === ChannelType.GuildCategory);
  const orphanChannels = s.channels.filter((c) => c.type !== ChannelType.GuildCategory && !c.parentId).map(toChannel).filter((c) => c !== null);
  const template: ServerTemplate = {
    schemaVersion: 1,
    id: opts.id,
    name: opts.name,
    description: `Exported from ${s.guild.name} on ${s.takenAt.slice(0, 10)}`,
    locale: s.guild.preferredLocale,
    guild: {
      name: s.guild.name,
      description: s.guild.description ?? undefined,
      verificationLevel: (['none', 'low', 'medium', 'high', 'very_high'] as const)[s.guild.verificationLevel],
      explicitContentFilter: (['disabled', 'members_without_roles', 'all_members'] as const)[s.guild.explicitContentFilter],
      defaultNotifications: s.guild.defaultNotifications === 1 ? 'only_mentions' : 'all_messages',
      systemChannel: s.guild.systemChannelId ? keys.get(s.guild.systemChannelId) : undefined,
      suppressJoinNotifications: Boolean(s.guild.systemChannelFlags & 1),
      community:
        s.guild.features.includes('COMMUNITY') && s.guild.rulesChannelId && s.guild.publicUpdatesChannelId
          ? { rulesChannel: keys.get(s.guild.rulesChannelId)!, updatesChannel: keys.get(s.guild.publicUpdatesChannelId)! }
          : undefined,
    },
    everyonePermissions: bitsToPermissions(s.everyonePermissions),
    roles: roles.map((r) => ({
      key: keys.get(r.id)!,
      name: r.name,
      color: r.color ? `#${r.color.toString(16).padStart(6, '0').toUpperCase()}` : null,
      hoist: r.hoist,
      mentionable: r.mentionable,
      permissions: bitsToPermissions(r.permissions),
      assignment: 'staff' as const,
      description: '',
    })),
    categories: [
      ...categories.map((cat) => ({
        key: keys.get(cat.id)!,
        name: cat.name,
        private: false,
        viewers: [],
        overwrites: overwrites(cat.overwrites),
        channels: s.channels.filter((c) => c.parentId === cat.id).map(toChannel).filter((c) => c !== null),
      })),
    ],
    automod: [],
    rolePanels: [],
    ticketPanels: [],
    modules: {},
    accessPolicy: [],
    integrations: [],
    manualSteps: [],
  };
  if (orphanChannels.length) {
    // Channels outside categories are grouped under a synthetic, non-created container key.
    template.categories.unshift({ key: '__root', name: '(no category)', private: false, viewers: [], overwrites: [], channels: orphanChannels as any });
  }
  return { template, keys, skipped };
}
