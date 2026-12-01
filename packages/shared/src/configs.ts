import { z } from 'zod';
import { snowflakeSchema } from './discord';
import { messagePayloadSchema, type MessagePayload } from './message';
import { BINDABLE_PRESETS, DASHBOARD_PERMISSIONS, type DashboardPermission } from './permissions';

/**
 * Configuration schemas for every module. Stored as JSONB per (guild, module) and parsed with these
 * schemas on every read and write, so new fields get their defaults automatically.
 * Nested objects use `.prefault({})` so their inner defaults apply (zod 4 semantics).
 */

const id = snowflakeSchema;
const optId = snowflakeSchema.nullable().default(null);
const ids = z.array(snowflakeSchema).max(50).default([]);
export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB color');
const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/, 'Invalid domain');
const int = (min: number, max: number, def: number) => z.number().int().min(min).max(max).default(def);

const msg = (content: string, embed?: { title?: string; description: string; color?: number }): MessagePayload => ({
  content,
  embeds: embed ? [{ title: embed.title, description: embed.description, color: embed.color ?? 0xd4a853, fields: [] }] : [],
  rows: [],
});
const message = (def: MessagePayload) => messagePayloadSchema.default(def);

// ── General / logging / privacy ─────────────────────────────────────────────────────────────
export const generalConfigSchema = z.object({
  locale: z.enum(['en', 'tr']).default('en'),
  timezone: z
    .string()
    .max(64)
    .default('UTC')
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone'),
});

export const loggingConfigSchema = z.object({
  modLogChannelId: optId,
  securityLogChannelId: optId,
  memberLogChannelId: optId,
  serverLogChannelId: optId,
  roleLogChannelId: optId,
  /** Message edit/delete logs contain message text: off by default for privacy. */
  messageLogEnabled: z.boolean().default(false),
  messageLogChannelId: optId,
  ignoredChannelIds: ids,
});

export const privacyConfigSchema = z.object({
  collectActivity: z.boolean().default(true),
  activityRetentionDays: int(7, 730, 90),
  caseRetentionDays: int(0, 3650, 0),
  transcriptRetentionDays: int(1, 3650, 180),
  auditRetentionDays: int(30, 3650, 365),
  incidentRetentionDays: int(30, 3650, 365),
  verificationRetentionDays: int(7, 3650, 90),
});

// ── Access policy (dashboard + bot authorization) ───────────────────────────────────────────
const dashboardPermissionSchema = z.enum(DASHBOARD_PERMISSIONS as unknown as [DashboardPermission, ...DashboardPermission[]]);
export const accessConfigSchema = z.object({
  bindings: z
    .array(
      z.object({
        roleId: id,
        preset: z.enum(BINDABLE_PRESETS).default('custom'),
        permissions: z.array(dashboardPermissionSchema).max(DASHBOARD_PERMISSIONS.length).default([]),
      }),
    )
    .max(50)
    .default([]),
  userBindings: z
    .array(z.object({ userId: id, permissions: z.array(dashboardPermissionSchema).default([]) }))
    .max(50)
    .default([]),
  /** Members with Discord's Administrator permission receive the Administrator preset. */
  discordAdministratorsAreAdmins: z.boolean().default(true),
  /** Members with Ban/Kick/Timeout permissions receive the Moderator preset. */
  discordModeratorsAreModerators: z.boolean().default(true),
});

// ── Welcome & goodbye ───────────────────────────────────────────────────────────────────────
export const cardConfigSchema = z.object({
  enabled: z.boolean().default(true),
  background: z
    .object({
      type: z.enum(['solid', 'gradient', 'image']).default('gradient'),
      color1: hexColorSchema.default('#181B16'),
      color2: hexColorSchema.default('#2B3324'),
      uploadId: z.string().max(64).nullable().default(null),
      overlayOpacity: z.number().min(0).max(0.9).default(0.45),
    })
    .prefault({}),
  accentColor: hexColorSchema.default('#D4A853'),
  textColor: hexColorSchema.default('#F4F1E8'),
  mutedColor: hexColorSchema.default('#B9C2A8'),
  font: z.enum(['sans', 'serif', 'mono']).default('sans'),
  layout: z.enum(['left', 'center']).default('left'),
  avatarShape: z.enum(['circle', 'rounded']).default('circle'),
  title: z.string().max(80).default('Welcome, {user.displayName}!'),
  subtitle: z.string().max(120).default('Member #{server.memberCount} of {server}'),
});
export type CardConfig = z.infer<typeof cardConfigSchema>;

const welcomeTemplateSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,32}$/),
  name: z.string().min(1).max(60),
  message: message(msg('{user}', { title: 'Welcome to {server}!', description: 'Please read {server.rules} and enjoy your stay.' })),
  card: cardConfigSchema.prefault({}),
});

export const welcomeConfigSchema = z.object({
  enabled: z.boolean().default(false),
  channelId: optId,
  rulesChannelId: optId,
  templates: z
    .array(welcomeTemplateSchema)
    .min(1)
    .max(10)
    .default([{ id: 'default', name: 'Default', message: msg('{user}', { title: 'Welcome to {server}!', description: 'Please read {server.rules} and enjoy your stay.' }), card: cardConfigSchema.parse({}) }]),
  /** Template id, or "random" to rotate between templates. */
  activeTemplate: z.string().max(32).default('default'),
  dm: z
    .object({
      enabled: z.boolean().default(false),
      message: message(msg('', { title: 'Welcome to {server}', description: 'Thanks for joining! Start with {server.rules}.' })),
    })
    .prefault({}),
  goodbye: z
    .object({
      enabled: z.boolean().default(false),
      channelId: optId,
      message: message(msg('**{user.name}** left the server. We are now {server.memberCount} members.')),
    })
    .prefault({}),
  ignoreBots: z.boolean().default(true),
});

// ── Roles: automatic roles, groups ──────────────────────────────────────────────────────────
export const rolesConfigSchema = z.object({
  autoRoles: z
    .object({
      humans: ids,
      bots: ids,
      delaySeconds: int(0, 600, 0),
      /** When verification gates new members, auto roles are granted after verification. */
      waitForVerification: z.boolean().default(true),
    })
    .prefault({}),
  groups: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]{1,32}$/),
        name: z.string().min(1).max(60),
        roleIds: z.array(id).max(25).default([]),
        exclusive: z.boolean().default(false),
        maxRoles: int(0, 25, 0),
        requiredRoleIds: ids,
      }),
    )
    .max(25)
    .default([]),
  logAssignments: z.boolean().default(true),
});

// ── Verification ────────────────────────────────────────────────────────────────────────────
export const verificationConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** all: every new member must verify · suspicious: only members flagged by risk signals */
  mode: z.enum(['all', 'suspicious']).default('all'),
  channelId: optId,
  unverifiedRoleId: optId,
  /** Role used by the security system to isolate members (sees no channels). */
  quarantineRoleId: optId,
  verifiedRoleIds: ids,
  panel: message(
    msg('', {
      title: 'Verification',
      description: 'Press **Verify** to confirm you have read the rules and get access to the server.',
    }),
  ),
  risk: z
    .object({
      minAccountAgeDays: int(0, 365, 7),
      flagDefaultAvatar: z.boolean().default(true),
      /** Score (0–100) from which a member counts as suspicious. Several signals are needed. */
      suspiciousScore: int(10, 100, 50),
    })
    .prefault({}),
  challenge: z
    .object({
      /** Extra accessible text challenge for suspicious members. */
      enabled: z.boolean().default(true),
      type: z.enum(['math', 'word']).default('word'),
      maxAttempts: int(1, 10, 3),
    })
    .prefault({}),
  manualApproval: z
    .object({
      enabled: z.boolean().default(false),
      minScore: int(10, 100, 80),
      reviewChannelId: optId,
    })
    .prefault({}),
  timeout: z
    .object({
      minutes: int(0, 10080, 0),
      action: z.enum(['none', 'kick']).default('none'),
    })
    .prefault({}),
});

// ── Moderation ──────────────────────────────────────────────────────────────────────────────
export const moderationConfigSchema = z.object({
  requireReason: z.boolean().default(false),
  dmOnAction: z.boolean().default(true),
  showModeratorInDm: z.boolean().default(false),
  warnExpiryDays: int(0, 3650, 0),
  warnEscalation: z
    .array(
      z.object({
        warnings: int(1, 50, 3),
        action: z.enum(['timeout', 'kick', 'ban']),
        durationMinutes: int(0, 40320, 60),
      }),
    )
    .max(10)
    .default([]),
  appeals: z
    .object({
      enabled: z.boolean().default(false),
      cooldownDays: int(0, 365, 30),
      questions: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z0-9-]{1,32}$/),
            label: z.string().min(1).max(120),
            required: z.boolean().default(true),
            maxLength: int(10, 2000, 1000),
          }),
        )
        .max(5)
        .default([
          { id: 'why', label: 'Why should your ban be lifted?', required: true, maxLength: 1000 },
          { id: 'learned', label: 'What will you do differently?', required: false, maxLength: 1000 },
        ]),
      notifyChannelId: optId,
    })
    .prefault({}),
});

// ── Security ────────────────────────────────────────────────────────────────────────────────
const windowLimit = (count: number, seconds: number) =>
  z.object({ count: int(1, 200, count), seconds: int(5, 3600, seconds) }).prefault({});

export const antiRaidConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Observe mode records detections and alerts staff but takes no action. */
  observeOnly: z.boolean().default(true),
  windowSeconds: int(5, 600, 30),
  elevatedJoins: int(3, 500, 8),
  highJoins: int(5, 2000, 20),
  newAccountDays: int(0, 365, 7),
  /** Share of young accounts in a join wave that adds weight to the raid score. */
  newAccountRatio: z.number().min(0).max(1).default(0.6),
  actions: z
    .object({
      elevated: z.enum(['none', 'verify', 'quarantine']).default('verify'),
      high: z.enum(['none', 'verify', 'quarantine']).default('quarantine'),
      pauseInvites: z.boolean().default(true),
      autoLockdown: z.boolean().default(false),
    })
    .prefault({}),
  calmMinutes: int(1, 1440, 15),
  alertChannelId: optId,
  alertRoleIds: ids,
});

export const antiNukeConfigSchema = z.object({
  enabled: z.boolean().default(true),
  observeOnly: z.boolean().default(false),
  limits: z
    .object({
      channelDelete: windowLimit(3, 30),
      channelCreate: windowLimit(10, 30),
      roleDelete: windowLimit(3, 30),
      roleCreate: windowLimit(10, 30),
      dangerousRoleChange: windowLimit(2, 60),
      ban: windowLimit(5, 60),
      kick: windowLimit(5, 60),
      webhookCreate: windowLimit(3, 60),
      webhookDelete: windowLimit(5, 60),
      guildUpdate: windowLimit(3, 60),
      expressionDelete: windowLimit(5, 60),
    })
    .prefault({}),
  /** Applied to the executor when a limit is exceeded. Bans are never automatic by default. */
  response: z.enum(['alert', 'strip_roles', 'quarantine', 'kick', 'ban']).default('strip_roles'),
  /** Revert unauthorized grants of dangerous roles/permissions immediately. */
  revertDangerousGrants: z.boolean().default(true),
  /** Bots added by non-trusted members: alert, or kick the added bot. */
  unauthorizedBot: z.enum(['alert', 'kick']).default('alert'),
  /** Remove the Founder role from anyone except the server owner. */
  founderRoleId: optId,
  trustedUserIds: ids,
  trustedRoleIds: ids,
  alertChannelId: optId,
  alertRoleIds: ids,
});

export const DEFAULT_PROTECTED_DOMAINS = [
  'discord.com',
  'discord.gg',
  'discordapp.com',
  'discord.gift',
  'discord.media',
  'discordapp.net',
  'steamcommunity.com',
  'steampowered.com',
  'store.steampowered.com',
  'github.com',
  'nexusmods.com',
  'epicgames.com',
  'xbox.com',
  'microsoft.com',
];

export const antiScamConfigSchema = z.object({
  enabled: z.boolean().default(true),
  action: z.enum(['flag', 'delete', 'delete_timeout', 'delete_quarantine']).default('delete_timeout'),
  timeoutMinutes: int(1, 40320, 60),
  shorteners: z.enum(['allow', 'flag', 'delete']).default('flag'),
  lookalikeDetection: z.boolean().default(true),
  useFeeds: z.boolean().default(true),
  protectedDomains: z.array(domainSchema).max(200).default(DEFAULT_PROTECTED_DOMAINS),
  allowlist: z.array(domainSchema).max(1000).default([]),
  blocklist: z.array(domainSchema).max(5000).default([]),
  exemptRoleIds: ids,
  exemptChannelIds: ids,
  notifyChannelId: optId,
});

const autoModToggle = <T extends z.ZodRawShape>(shape: T, enabled = true) =>
  z.object({ enabled: z.boolean().default(enabled), ...shape }).prefault({} as never);

export const autoModConfigSchema = z.object({
  enabled: z.boolean().default(true),
  flood: autoModToggle({ messages: int(2, 50, 6), seconds: int(1, 120, 5) }),
  duplicates: autoModToggle({ count: int(2, 20, 3), seconds: int(5, 600, 30) }),
  emoji: autoModToggle({ max: int(1, 100, 12) }),
  caps: autoModToggle({ minLength: int(5, 500, 15), percent: int(50, 100, 75) }),
  mentions: autoModToggle({ maxUsers: int(1, 50, 6), maxRoles: int(1, 20, 3), blockEveryone: z.boolean().default(true) }),
  invites: autoModToggle({
    policy: z.enum(['allow', 'own_guild_only', 'block']).default('own_guild_only'),
    allowedGuildIds: ids,
  }),
  links: autoModToggle(
    {
      allowlist: z.array(domainSchema).max(500).default([]),
      allowedChannelIds: ids,
    },
    false,
  ),
  badWords: autoModToggle(
    {
      words: z.array(z.string().trim().min(1).max(60)).max(1000).default([]),
      /** word: whole words (supports * wildcard at ends) · contains: substring */
      match: z.enum(['word', 'contains']).default('word'),
    },
    false,
  ),
  exemptRoleIds: ids,
  exemptChannelIds: ids,
  deleteMessage: z.boolean().default(true),
  notifyUser: z.boolean().default(true),
  strikeWindowMinutes: int(1, 1440, 60),
  punishments: z
    .array(
      z.object({
        strikes: int(1, 50, 3),
        action: z.enum(['warn', 'timeout', 'kick', 'ban']),
        durationMinutes: int(0, 40320, 10),
      }),
    )
    .max(10)
    .default([
      { strikes: 3, action: 'timeout', durationMinutes: 10 },
      { strikes: 5, action: 'timeout', durationMinutes: 60 },
    ]),
  /** Discord's built-in AutoMod rules managed by Forge Sentinel. */
  native: z
    .object({
      syncBadWords: z.boolean().default(false),
      spam: z.boolean().default(false),
      mentionSpam: z.object({ enabled: z.boolean().default(false), limit: int(1, 50, 8), raidProtection: z.boolean().default(true) }).prefault({}),
      presets: z.object({ profanity: z.boolean().default(false), sexualContent: z.boolean().default(false), slurs: z.boolean().default(false) }).prefault({}),
      alertChannelId: optId,
    })
    .prefault({}),
});

export const lockdownConfigSchema = z.object({
  channelMode: z.enum(['all_public', 'selected']).default('all_public'),
  channelIds: ids,
  excludedChannelIds: ids,
  pauseInvites: z.boolean().default(true),
  pauseDms: z.boolean().default(false),
  raiseVerificationLevel: z.boolean().default(false),
  autoExpireMinutes: int(0, 10080, 60),
  announce: z.boolean().default(true),
  announcement: z.string().max(1000).default('🔒 This channel is temporarily locked by the security team. Thanks for your patience.'),
  notifyRoleIds: ids,
});

// ── Tickets ─────────────────────────────────────────────────────────────────────────────────
export const ticketQuestionSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,32}$/),
  label: z.string().min(1).max(45),
  placeholder: z.string().max(100).optional(),
  style: z.enum(['short', 'paragraph']).default('paragraph'),
  required: z.boolean().default(true),
  maxLength: int(1, 4000, 1000),
});

export const ticketCategorySchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{1,32}$/),
  name: z.string().min(1).max(80),
  emoji: z.string().max(64).optional(),
  description: z.string().max(100).default(''),
  staffRoleIds: ids,
  parentChannelId: optId,
  questions: z.array(ticketQuestionSchema).max(5).default([]),
  welcomeMessage: z.string().max(2000).default('Thanks {user}! A team member will be with you shortly.'),
  pingStaff: z.boolean().default(false),
});

export const ticketsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  categories: z
    .array(ticketCategorySchema)
    .max(25)
    .default([{ key: 'general', name: 'General support', description: 'Questions and help', staffRoleIds: [], parentChannelId: null, questions: [], welcomeMessage: 'Thanks {user}! A team member will be with you shortly.', pingStaff: false }]),
  transcriptChannelId: optId,
  logChannelId: optId,
  maxOpenPerUser: int(1, 10, 2),
  cooldownSeconds: int(0, 86400, 120),
  autoClose: z.object({ enabled: z.boolean().default(false), inactiveHours: int(1, 720, 48), warnHours: int(0, 168, 12) }).prefault({}),
  ratings: z.boolean().default(true),
  deleteClosedAfterHours: int(0, 720, 24),
  namePattern: z.string().regex(/^[a-z0-9{}.-]{1,60}$/).default('ticket-{number}'),
});

// ── Suggestions ─────────────────────────────────────────────────────────────────────────────
export const SUGGESTION_STATUSES = ['pending', 'under_review', 'planned', 'accepted', 'rejected', 'implemented', 'duplicate'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const suggestionsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Text or forum channel where new suggestions are posted. */
  channelId: optId,
  /** Existing forum channels whose new posts are tracked as suggestions. */
  watchedForumIds: ids,
  forumTagMap: z.partialRecord(z.enum(SUGGESTION_STATUSES), z.string().max(20)).default({ planned: 'Planned', implemented: 'Implemented' }),
  cooldownSeconds: int(0, 86400, 300),
  minLength: int(1, 1000, 10),
  anonymous: z.boolean().default(false),
  createThreads: z.boolean().default(true),
  dmAuthorOnUpdate: z.boolean().default(true),
});

// ── Leveling ────────────────────────────────────────────────────────────────────────────────
export const levelingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  xpMin: int(1, 500, 15),
  xpMax: int(1, 1000, 25),
  cooldownSeconds: int(10, 3600, 60),
  minMessageLength: int(0, 200, 3),
  voice: z
    .object({
      enabled: z.boolean().default(false),
      xpPerMinute: int(1, 100, 4),
      minMembers: int(1, 10, 2),
      ignoreMutedDeafened: z.boolean().default(true),
    })
    .prefault({}),
  multipliers: z
    .array(z.object({ type: z.enum(['role', 'channel']), id, multiplier: z.number().min(0).max(5) }))
    .max(50)
    .default([]),
  noXpChannelIds: ids,
  noXpRoleIds: ids,
  levelUp: z
    .object({
      mode: z.enum(['current', 'channel', 'dm', 'off']).default('current'),
      channelId: optId,
      message: z.string().max(500).default('🎉 {user} reached **level {level}**!'),
    })
    .prefault({}),
  rewards: z.array(z.object({ level: int(1, 1000, 5), roleId: id })).max(50).default([]),
  stackRewards: z.boolean().default(true),
  card: z
    .object({
      accentColor: hexColorSchema.default('#D4A853'),
      color1: hexColorSchema.default('#181B16'),
      color2: hexColorSchema.default('#2B3324'),
    })
    .prefault({}),
});

export const birthdaysConfigSchema = z.object({
  enabled: z.boolean().default(false),
  channelId: optId,
  roleId: optId,
  hour: int(0, 23, 9),
  message: z.string().max(500).default('🎂 Happy birthday {user}!'),
});

// ── Giveaways / events ──────────────────────────────────────────────────────────────────────
export const giveawaysConfigSchema = z.object({
  dmWinners: z.boolean().default(true),
  buttonLabel: z.string().max(40).default('Join'),
  buttonEmoji: z.string().max(64).default('🎉'),
});

export const eventsConfigSchema = z.object({
  announceChannelId: optId,
  announceOnCreate: z.boolean().default(true),
  remindersMinutes: z.array(z.number().int().min(1).max(10080)).max(5).default([60, 10]),
  pingRoleId: optId,
});

// ── Backups / integrations ──────────────────────────────────────────────────────────────────
export const backupsConfigSchema = z.object({
  autoEnabled: z.boolean().default(true),
  intervalHours: int(1, 720, 24),
  keep: int(1, 100, 14),
});

export const integrationsConfigSchema = z.object({
  github: z.object({ pollMinutes: int(5, 1440, 15) }).prefault({}),
});

// ── Registry ────────────────────────────────────────────────────────────────────────────────
export const MODULE_CONFIGS = {
  general: { schema: generalConfigSchema, permission: 'settings.manage' },
  logging: { schema: loggingConfigSchema, permission: 'settings.manage' },
  privacy: { schema: privacyConfigSchema, permission: 'system.manage' },
  access: { schema: accessConfigSchema, permission: 'access.manage' },
  welcome: { schema: welcomeConfigSchema, permission: 'community.manage' },
  roles: { schema: rolesConfigSchema, permission: 'community.manage' },
  verification: { schema: verificationConfigSchema, permission: 'community.manage' },
  moderation: { schema: moderationConfigSchema, permission: 'moderation.manage' },
  antiraid: { schema: antiRaidConfigSchema, permission: 'security.manage' },
  antinuke: { schema: antiNukeConfigSchema, permission: 'security.critical' },
  antiscam: { schema: antiScamConfigSchema, permission: 'security.manage' },
  automod: { schema: autoModConfigSchema, permission: 'security.manage' },
  lockdown: { schema: lockdownConfigSchema, permission: 'lockdown.manage' },
  tickets: { schema: ticketsConfigSchema, permission: 'tickets.config' },
  suggestions: { schema: suggestionsConfigSchema, permission: 'community.manage' },
  leveling: { schema: levelingConfigSchema, permission: 'community.manage' },
  birthdays: { schema: birthdaysConfigSchema, permission: 'community.manage' },
  giveaways: { schema: giveawaysConfigSchema, permission: 'community.manage' },
  events: { schema: eventsConfigSchema, permission: 'community.manage' },
  backups: { schema: backupsConfigSchema, permission: 'backups.manage' },
  integrations: { schema: integrationsConfigSchema, permission: 'integrations.manage' },
} as const satisfies Record<string, { schema: z.ZodType; permission: DashboardPermission }>;

export type ModuleKey = keyof typeof MODULE_CONFIGS;
export type ModuleConfig<K extends ModuleKey> = z.infer<(typeof MODULE_CONFIGS)[K]['schema']>;
export const MODULE_KEYS = Object.keys(MODULE_CONFIGS) as ModuleKey[];

export function isModuleKey(value: string): value is ModuleKey {
  return Object.hasOwn(MODULE_CONFIGS, value);
}

export function defaultModuleConfig<K extends ModuleKey>(key: K): ModuleConfig<K> {
  return MODULE_CONFIGS[key].schema.parse({}) as ModuleConfig<K>;
}

/** Read permission for a module's settings page (writes need MODULE_CONFIGS[k].permission). */
export const MODULE_VIEW_PERMISSIONS: Record<ModuleKey, DashboardPermission> = {
  general: 'settings.manage',
  logging: 'settings.manage',
  privacy: 'system.view',
  access: 'access.manage',
  welcome: 'community.view',
  roles: 'community.view',
  verification: 'community.view',
  moderation: 'moderation.view',
  antiraid: 'security.view',
  antinuke: 'security.view',
  antiscam: 'security.view',
  automod: 'security.view',
  lockdown: 'security.view',
  tickets: 'tickets.view',
  suggestions: 'community.view',
  leveling: 'community.view',
  birthdays: 'community.view',
  giveaways: 'community.view',
  events: 'community.view',
  backups: 'backups.view',
  integrations: 'integrations.manage',
};
