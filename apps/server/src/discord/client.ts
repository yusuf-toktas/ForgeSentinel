import { Client, GatewayIntentBits, Options, Partials } from 'discord.js';
import type { Config } from '../config';

export const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers, // privileged: joins/leaves, roles (anti-raid, verification, permissions)
  GatewayIntentBits.GuildModeration, // bans + audit log entry events (anti-nuke)
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent, // privileged: auto-mod, anti-scam, text triggers
  GatewayIntentBits.GuildMessageReactions, // reaction roles
  GatewayIntentBits.GuildVoiceStates, // voice XP and voice statistics
  GatewayIntentBits.GuildInvites,
  GatewayIntentBits.GuildWebhooks, // webhook changes (anti-nuke)
  GatewayIntentBits.GuildScheduledEvents,
  GatewayIntentBits.AutoModerationConfiguration,
  GatewayIntentBits.AutoModerationExecution,
  GatewayIntentBits.GuildMessagePolls,
];

/**
 * discord.js client tuned for low memory: small message cache with sweeping, no presences,
 * no thread-member cache. allowedMentions defaults to "nobody" — pings must be explicit.
 */
export function createDiscordClient(config: Config): Client {
  return new Client({
    intents: INTENTS,
    partials: [Partials.Message, Partials.Reaction, Partials.User, Partials.GuildMember, Partials.Channel],
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 50,
      PresenceManager: 0,
      ThreadMemberManager: 0,
      GuildStickerManager: 0,
      StageInstanceManager: 0,
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      messages: { interval: 600, lifetime: 1800 },
    },
    allowedMentions: { parse: [], repliedUser: false },
    failIfNotExists: false,
    rest: {
      api: config.discordApiBase,
      cdn: config.discordCdnBase,
      timeout: 15_000,
      retries: 3,
    },
  });
}
