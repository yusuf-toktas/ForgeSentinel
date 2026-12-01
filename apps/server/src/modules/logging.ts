import type { Embed } from '@forge/shared';
import type { Core } from '../types';
import { buildMessage, sendableChannel } from '../discord/utils';

export type LogKind = 'mod' | 'security' | 'member' | 'server' | 'role' | 'message';

const CHANNEL_FIELD = {
  mod: 'modLogChannelId',
  security: 'securityLogChannelId',
  member: 'memberLogChannelId',
  server: 'serverLogChannelId',
  role: 'roleLogChannelId',
  message: 'messageLogChannelId',
} as const;

/** Sends structured log embeds to the guild's configured log channels. Never throws. */
export class LogService {
  constructor(private readonly core: Core) {}

  async send(guildId: string, kind: LogKind, embed: Omit<Embed, 'fields'> & { fields?: Embed['fields'] }, mentionRoleIds: string[] = []): Promise<boolean> {
    try {
      const guild = this.core.client.guilds.cache.get(guildId);
      if (!guild) return false;
      const cfg = await this.core.configs.get(guildId, 'logging');
      if (kind === 'message' && !cfg.messageLogEnabled) return false;
      const channel = sendableChannel(guild, cfg[CHANNEL_FIELD[kind]]);
      if (!channel) return false;
      await channel.send(
        buildMessage(
          {
            content: mentionRoleIds.map((id) => `<@&${id}>`).join(' '),
            embeds: [{ timestamp: true, ...embed, fields: (embed.fields ?? []).slice(0, 25) }],
            rows: [],
          },
          { allowedMentions: { roles: mentionRoleIds } },
        ),
      );
      return true;
    } catch (err) {
      this.core.log.warn({ err, guildId, kind }, 'Failed to send log message');
      return false;
    }
  }
}
