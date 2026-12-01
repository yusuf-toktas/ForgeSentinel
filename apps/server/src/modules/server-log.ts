import { AuditLogEvent, type Guild, type GuildAuditLogsEntry, type GuildMember, type GuildTextBasedChannel, type Message, type PartialGuildMember, type PartialMessage, type ReadonlyCollection, type Snowflake } from 'discord.js';
import type { Core } from '../types';
import type { LogService } from './logging';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const when = (ms: number | null | undefined) => (ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'unknown');
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : clip(typeof v === 'object' ? JSON.stringify(v) : String(v), 120));

type AuditKind = { kind: 'server' | 'role'; title: string; channel?: boolean; role?: boolean };
const AUDIT: Partial<Record<AuditLogEvent, AuditKind>> = {
  [AuditLogEvent.GuildUpdate]: { kind: 'server', title: 'Server settings changed' },
  [AuditLogEvent.ChannelCreate]: { kind: 'server', title: 'Channel created', channel: true },
  [AuditLogEvent.ChannelUpdate]: { kind: 'server', title: 'Channel updated', channel: true },
  [AuditLogEvent.ChannelDelete]: { kind: 'server', title: 'Channel deleted', channel: true },
  [AuditLogEvent.ChannelOverwriteCreate]: { kind: 'server', title: 'Channel permissions changed', channel: true },
  [AuditLogEvent.ChannelOverwriteUpdate]: { kind: 'server', title: 'Channel permissions changed', channel: true },
  [AuditLogEvent.ChannelOverwriteDelete]: { kind: 'server', title: 'Channel permissions changed', channel: true },
  [AuditLogEvent.WebhookCreate]: { kind: 'server', title: 'Webhook created' },
  [AuditLogEvent.WebhookDelete]: { kind: 'server', title: 'Webhook deleted' },
  [AuditLogEvent.RoleCreate]: { kind: 'role', title: 'Role created', role: true },
  [AuditLogEvent.RoleUpdate]: { kind: 'role', title: 'Role updated', role: true },
  [AuditLogEvent.RoleDelete]: { kind: 'role', title: 'Role deleted', role: true },
  [AuditLogEvent.MemberRoleUpdate]: { kind: 'role', title: 'Member roles changed' },
};

/**
 * Feeds the member, message, server and role log channels from Discord events. Structural changes
 * come from audit log entries, so each entry names who made it. Changes made by Forge Sentinel itself
 * are skipped here (builds and lockdowns would flood the channel); they are in the audit log, the
 * builder history and the moderation and security logs.
 */
export class ServerLog {
  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
  ) {}

  private async ignored(guildId: string, channelId: string | null): Promise<boolean> {
    if (!channelId) return false;
    return (await this.core.configs.get(guildId, 'logging')).ignoredChannelIds.includes(channelId);
  }

  async memberJoined(member: GuildMember): Promise<void> {
    const avatar = member.user.displayAvatarURL({ size: 64 });
    await this.logs.send(member.guild.id, 'member', {
      title: 'Member joined',
      color: 0x8fb573,
      description: `<@${member.id}> (${member.user.username})`,
      // Embed images must be https (always true for Discord's CDN; not for a local simulator).
      thumbnailUrl: avatar.startsWith('https://') ? avatar : undefined,
      fields: [
        { name: 'Account created', value: when(member.user.createdTimestamp), inline: true },
        { name: 'Members', value: String(member.guild.memberCount), inline: true },
      ],
      footer: { text: `ID ${member.id}` },
    });
  }

  async memberLeft(member: GuildMember | PartialGuildMember): Promise<void> {
    const roles = member.roles.cache.filter((r) => r.id !== member.guild.id).map((r) => `<@&${r.id}>`);
    await this.logs.send(member.guild.id, 'member', {
      title: 'Member left',
      color: 0xa5ad97,
      description: `<@${member.id}>${member.user ? ` (${member.user.username})` : ''}`,
      fields: [{ name: 'Joined', value: when(member.joinedTimestamp), inline: true }, ...(roles.length ? [{ name: 'Roles', value: clip(roles.join(' '), 1000), inline: false }] : [])],
      footer: { text: `ID ${member.id}` },
    });
  }

  async messageDeleted(message: Message | PartialMessage): Promise<void> {
    if (!message.guildId || message.author?.bot || message.webhookId) return;
    if (await this.ignored(message.guildId, message.channelId)) return;
    const content = message.partial ? null : message.content;
    await this.logs.send(message.guildId, 'message', {
      title: 'Message deleted',
      color: 0xee6a62,
      description: content ? clip(content, 3500) : '*Content unavailable: the message was not in the bot’s recent-message cache.*',
      fields: [
        { name: 'Author', value: message.author ? `<@${message.author.id}>` : 'unknown', inline: true },
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        ...(message.attachments?.size ? [{ name: 'Attachments', value: clip(message.attachments.map((a) => a.name).join(', '), 1000), inline: false }] : []),
      ],
      footer: { text: `Message ${message.id}` },
    });
  }

  async messageEdited(before: Message | PartialMessage, after: Message | PartialMessage): Promise<void> {
    if (after.partial || !after.guildId || after.author.bot || after.webhookId) return;
    // Embed previews also trigger updates; only text changes are logged.
    if (!before.partial && before.content === after.content) return;
    if (await this.ignored(after.guildId, after.channelId)) return;
    await this.logs.send(after.guildId, 'message', {
      title: 'Message edited',
      color: 0xef9a55,
      url: after.url,
      fields: [
        { name: 'Before', value: before.partial ? '*Not in the bot’s recent-message cache*' : clip(before.content || '*(empty)*', 1000), inline: false },
        { name: 'After', value: clip(after.content || '*(empty)*', 1000), inline: false },
        { name: 'Author', value: `<@${after.author.id}>`, inline: true },
        { name: 'Channel', value: `<#${after.channelId}>`, inline: true },
      ],
      footer: { text: `Message ${after.id}` },
    });
  }

  async messagesBulkDeleted(messages: ReadonlyCollection<Snowflake, Message | PartialMessage>, channel: GuildTextBasedChannel): Promise<void> {
    if (await this.ignored(channel.guildId, channel.id)) return;
    await this.logs.send(channel.guildId, 'message', { title: 'Messages bulk deleted', color: 0xee6a62, description: `${messages.size} message(s) in <#${channel.id}>` });
  }

  async auditEntry(entry: GuildAuditLogsEntry, guild: Guild): Promise<void> {
    const meta = AUDIT[entry.action];
    if (!meta || !entry.executorId || entry.executorId === guild.members.me?.id) return;
    const changes = entry.changes ?? [];
    const named = (key: string) => changes.find((c) => c.key === key);
    const nameOf = (show(named('name')?.new ?? named('name')?.old) as string).replace(/^—$/, '');
    let subject = '';
    if (meta.channel && entry.targetId) subject = guild.channels.cache.has(entry.targetId) ? `<#${entry.targetId}>` : `#${nameOf || entry.targetId}`;
    else if (meta.role && entry.targetId) subject = guild.roles.cache.has(entry.targetId) ? `<@&${entry.targetId}>` : `@${nameOf || entry.targetId}`;
    else if (entry.action === AuditLogEvent.MemberRoleUpdate && entry.targetId) subject = `<@${entry.targetId}>`;

    const fields = [{ name: 'By', value: `<@${entry.executorId}>`, inline: true }];
    if (entry.action === AuditLogEvent.MemberRoleUpdate) {
      const list = (key: string) => ((named(key)?.new as { id: string }[] | undefined) ?? []).map((r) => `<@&${r.id}>`).join(' ');
      if (list('$add')) fields.push({ name: 'Added', value: clip(list('$add'), 1000), inline: false });
      if (list('$remove')) fields.push({ name: 'Removed', value: clip(list('$remove'), 1000), inline: false });
    } else if (changes.length) {
      fields.push({ name: 'Changes', value: clip(changes.slice(0, 8).map((c) => `**${c.key}**: ${show(c.old)} → ${show(c.new)}`).join('\n'), 1000), inline: false });
    }
    if (entry.reason) fields.push({ name: 'Reason', value: clip(entry.reason, 500), inline: false });
    await this.logs.send(guild.id, meta.kind, { title: meta.title, color: meta.kind === 'role' ? 0xd4a853 : 0x86b0da, description: subject || undefined, fields });
  }
}
