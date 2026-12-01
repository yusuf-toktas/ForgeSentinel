import {
  clipMessage,
  formatDuration,
  renderMessage,
  toDiscordMessage,
  validateMessage,
  type MessageButton,
  type MessagePayload,
  type MessageSelect,
  type TemplateContext,
} from '@forge/shared';
import {
  type AttachmentBuilder,
  type Guild,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  type MessageMentionOptions,
  PermissionFlagsBits,
  type User,
} from 'discord.js';
import { customId } from './registry';

export const userTag = (u: Pick<User, 'username' | 'discriminator'>): string =>
  u.discriminator && u.discriminator !== '0' ? `${u.username}#${u.discriminator}` : u.username;

export async function fetchMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  if (!/^\d{15,21}$/.test(userId)) return null;
  return guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
}

/** A channel the bot can post to, or null. */
export function sendableChannel(guild: Guild, channelId: string | null | undefined): GuildTextBasedChannel | null {
  if (!channelId) return null;
  const channel = guild.channels.cache.get(channelId);
  if (!channel || !channel.isTextBased()) return null;
  const me = guild.members.me;
  if (!me) return null;
  const perms = channel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return null;
  return channel as GuildTextBasedChannel;
}

/** Template variables for a member (see VARIABLES in @forge/shared). */
export function memberVars(guild: Guild, member: GuildMember | null, user?: User | null, extra: TemplateContext = {}): TemplateContext {
  const u = member?.user ?? user ?? null;
  const now = new Date();
  return {
    user: u ? `<@${u.id}>` : undefined,
    'user.name': u?.username,
    'user.displayName': member?.displayName ?? u?.globalName ?? u?.username,
    'user.id': u?.id,
    'user.avatar': u?.displayAvatarURL({ size: 256, extension: 'png' }),
    'user.createdAt': u?.createdAt.toISOString().slice(0, 10),
    'user.accountAge': u ? formatDuration((now.getTime() - u.createdTimestamp) / 1000, 2) : undefined,
    server: guild.name,
    'server.id': guild.id,
    'server.icon': guild.iconURL({ size: 256, extension: 'png' }) ?? undefined,
    'server.memberCount': guild.memberCount,
    'server.rules': guild.rulesChannelId ? `<#${guild.rulesChannelId}>` : '#rules',
    date: now.toISOString().slice(0, 10),
    time: now.toISOString().slice(11, 16),
    ...extra,
  };
}

/** Custom IDs for actions inside generic messages (embed builder, templates, panels). */
export function defaultComponentId(component: MessageButton | MessageSelect): string | null {
  if (component.type === 'select') return customId('role', 'sel');
  const a = component.action;
  switch (a.kind) {
    case 'role':
      return customId('role', a.mode === 'toggle' ? 't' : a.mode === 'add' ? 'a' : 'r', a.roleId);
    case 'ticket':
      return customId('ticket', 'open', a.category);
    case 'verify':
      return customId('verify', 'start');
    case 'suggest':
      return customId('sugg', 'new');
    default:
      return null;
  }
}

export interface SendOptions {
  vars?: TemplateContext;
  files?: AttachmentBuilder[];
  allowedMentions?: MessageMentionOptions;
  componentId?: (component: MessageButton | MessageSelect, path: string) => string | null;
}

/** Render variables, clip to limits, validate, convert and build discord.js message options. */
export function buildMessage(payload: MessagePayload, opts: SendOptions = {}) {
  let p = opts.vars ? renderMessage(payload, opts.vars) : payload;
  // attachment:// images only make sense when a matching file is attached.
  const fileNames = new Set((opts.files ?? []).map((f) => f.name));
  p = {
    ...p,
    embeds: p.embeds.map((e) => ({
      ...e,
      imageUrl: e.imageUrl?.startsWith('attachment://') && !fileNames.has(e.imageUrl.slice(13)) ? undefined : e.imageUrl,
      thumbnailUrl: e.thumbnailUrl?.startsWith('attachment://') && !fileNames.has(e.thumbnailUrl.slice(13)) ? undefined : e.thumbnailUrl,
    })),
  };
  p = clipMessage(p);
  const issues = validateMessage(p);
  if (issues.length) throw new Error(`Message is invalid: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  const body = toDiscordMessage(p, opts.componentId ?? defaultComponentId);
  return {
    content: body.content ?? '',
    embeds: body.embeds as any[],
    components: body.components as any[],
    files: opts.files ?? [],
    allowedMentions: opts.allowedMentions ?? { parse: [] },
  };
}

export async function sendPayload(channel: GuildTextBasedChannel, payload: MessagePayload, opts: SendOptions = {}): Promise<Message> {
  return channel.send(buildMessage(payload, opts));
}

/** DM a user; returns false when DMs are closed (never throws). */
export async function tryDm(user: User, payload: MessagePayload, opts: SendOptions = {}): Promise<boolean> {
  try {
    await user.send(buildMessage(payload, opts));
    return true;
  } catch {
    return false;
  }
}

export const simpleEmbed = (title: string, description: string, color = 0xd4a853): MessagePayload => ({
  content: '',
  embeds: [{ title, description, color, fields: [] }],
  rows: [],
});

export const COLORS = { gold: 0xd4a853, olive: 0x8fb573, red: 0xe74c3c, orange: 0xe67e22, blue: 0x3498db, gray: 0x95a5a6, green: 0x2ecc71 };
