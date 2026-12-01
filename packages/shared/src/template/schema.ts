import { z } from 'zod';
import { permissionNameSchema, type DiscordPermissionName } from '../discord';
import { hexColorSchema } from '../configs';
import { messagePayloadSchema } from '../message';
import { BINDABLE_PRESETS } from '../permissions';

/**
 * Server template format (schema version 1). Templates reference their own roles and channels by
 * `key`; the Server Builder binds keys to Discord IDs so re-applying never duplicates anything.
 *
 * Text fields may contain `{#channel-key}` (channel mention) and `{@role-key}` (role mention).
 * Module configs may contain the strings "$role:key" / "$channel:key", replaced by Discord IDs.
 */

export const templateKeySchema = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Keys use a-z, 0-9 and -');
const key = templateKeySchema;
const perms = z.array(permissionNameSchema).default([]);

export const overwriteTemplateSchema = z.object({
  /** "@everyone", "@bot" (Forge Sentinel itself) or a role key. */
  target: z.string().regex(/^(@everyone|@bot|[a-z0-9-]{1,40})$/),
  allow: perms,
  deny: perms,
});
export type OverwriteTemplate = z.infer<typeof overwriteTemplateSchema>;

export const roleTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(100),
  color: hexColorSchema.nullable().default(null),
  hoist: z.boolean().default(false),
  mentionable: z.boolean().default(false),
  permissions: perms,
  /** Who may hold the role. Used by safety checks and documentation. */
  assignment: z.enum(['owner', 'staff', 'self', 'verification', 'bots', 'system']).default('staff'),
  description: z.string().max(300).default(''),
});
export type RoleTemplate = z.infer<typeof roleTemplateSchema>;

export const forumTagTemplateSchema = z.object({
  name: z.string().min(1).max(20),
  emoji: z.string().max(32).optional(),
  /** Only members with Manage Threads can add/remove the tag. */
  moderated: z.boolean().default(false),
});

export const channelMessageTemplateSchema = z.object({
  key,
  payload: messagePayloadSchema,
  pin: z.boolean().default(false),
});

export const channelTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(90),
  emoji: z.string().max(16).optional(),
  type: z.enum(['text', 'voice', 'announcement', 'forum', 'stage']),
  topic: z.string().max(4096).optional(),
  nsfw: z.boolean().default(false),
  slowmode: z.number().int().min(0).max(21600).default(0),
  userLimit: z.number().int().min(0).max(99).default(0),
  /** Shorthand: @everyone cannot post; `writers` (role keys) can. */
  readOnly: z.boolean().default(false),
  writers: z.array(key).default([]),
  /** Shorthand: hidden from @everyone; visible to `viewers` (role keys). */
  private: z.boolean().default(false),
  viewers: z.array(key).default([]),
  /** Extra overwrites merged on top of the category's overwrites. */
  overwrites: z.array(overwriteTemplateSchema).default([]),
  forum: z
    .object({
      tags: z.array(forumTagTemplateSchema).max(20).default([]),
      requireTag: z.boolean().default(false),
      defaultSortOrder: z.enum(['latest_activity', 'creation_date']).default('latest_activity'),
      defaultLayout: z.enum(['list', 'gallery']).default('list'),
      defaultReaction: z.string().max(16).optional(),
    })
    .optional(),
  messages: z.array(channelMessageTemplateSchema).default([]),
});
export type ChannelTemplate = z.infer<typeof channelTemplateSchema>;

export const categoryTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(90),
  emoji: z.string().max(16).optional(),
  private: z.boolean().default(false),
  viewers: z.array(key).default([]),
  overwrites: z.array(overwriteTemplateSchema).default([]),
  channels: z.array(channelTemplateSchema).max(50),
});
export type CategoryTemplate = z.infer<typeof categoryTemplateSchema>;

export const automodRuleTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(100),
  trigger: z.enum(['keyword', 'spam', 'keyword_preset', 'mention_spam']),
  keywords: z.array(z.string().max(60)).max(1000).default([]),
  allowList: z.array(z.string().max(60)).max(100).default([]),
  presets: z.array(z.enum(['profanity', 'sexual_content', 'slurs'])).default([]),
  mentionLimit: z.number().int().min(1).max(50).default(8),
  raidProtection: z.boolean().default(true),
  actions: z.array(z.enum(['block', 'alert', 'timeout'])).min(1).default(['block']),
  timeoutSeconds: z.number().int().min(60).max(2419200).default(600),
  alertChannel: key.optional(),
  exemptRoles: z.array(key).max(20).default([]),
  exemptChannels: z.array(key).max(50).default([]),
});

export const onboardingTemplateSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(['default', 'advanced']).default('default'),
  defaultChannels: z.array(key).default([]),
  prompts: z
    .array(
      z.object({
        key,
        title: z.string().min(1).max(100),
        type: z.enum(['multiple_choice', 'dropdown']).default('multiple_choice'),
        singleSelect: z.boolean().default(false),
        required: z.boolean().default(false),
        inOnboarding: z.boolean().default(true),
        options: z
          .array(
            z.object({
              key,
              title: z.string().min(1).max(50),
              description: z.string().max(100).optional(),
              emoji: z.string().max(16).optional(),
              roles: z.array(key).default([]),
              channels: z.array(key).default([]),
            }),
          )
          .min(1)
          .max(50),
      }),
    )
    .max(15)
    .default([]),
});

export const rolePanelTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(80),
  channel: key,
  title: z.string().max(256),
  description: z.string().max(4096).default(''),
  color: hexColorSchema.default('#D4A853'),
  buttons: z
    .array(z.object({ role: key, label: z.string().max(80), emoji: z.string().max(16).optional(), style: z.enum(['primary', 'secondary', 'success', 'danger']).default('secondary') }))
    .max(20)
    .default([]),
  select: z
    .object({
      placeholder: z.string().max(150).optional(),
      minValues: z.number().int().min(0).max(25).default(0),
      maxValues: z.number().int().min(1).max(25).default(1),
      options: z.array(z.object({ role: key, label: z.string().max(100), description: z.string().max(100).optional(), emoji: z.string().max(16).optional() })).min(1).max(25),
    })
    .optional(),
  requiredRoles: z.array(key).default([]),
});

export const ticketPanelTemplateSchema = z.object({
  key,
  name: z.string().min(1).max(80),
  channel: key,
  title: z.string().max(256),
  description: z.string().max(4096).default(''),
  style: z.enum(['buttons', 'select']).default('buttons'),
  categories: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).min(1).max(25),
});

export const serverTemplateSchema = z.object({
  schemaVersion: z.literal(1),
  id: templateKeySchema,
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(''),
  locale: z.string().max(10).default('en-US'),
  guild: z
    .object({
      name: z.string().min(2).max(100).optional(),
      description: z.string().max(300).optional(),
      verificationLevel: z.enum(['none', 'low', 'medium', 'high', 'very_high']).optional(),
      explicitContentFilter: z.enum(['disabled', 'members_without_roles', 'all_members']).optional(),
      defaultNotifications: z.enum(['all_messages', 'only_mentions']).optional(),
      systemChannel: key.optional(),
      suppressJoinNotifications: z.boolean().optional(),
      community: z.object({ rulesChannel: key, updatesChannel: key }).optional(),
    })
    .prefault({}),
  everyonePermissions: z.array(permissionNameSchema).optional(),
  roles: z.array(roleTemplateSchema).max(100).default([]),
  categories: z.array(categoryTemplateSchema).max(50).default([]),
  automod: z.array(automodRuleTemplateSchema).max(10).default([]),
  onboarding: onboardingTemplateSchema.optional(),
  welcomeScreen: z
    .object({
      description: z.string().max(140),
      channels: z.array(z.object({ channel: key, description: z.string().max(50), emoji: z.string().max(16).optional() })).max(5),
    })
    .optional(),
  rolePanels: z.array(rolePanelTemplateSchema).max(10).default([]),
  ticketPanels: z.array(ticketPanelTemplateSchema).max(5).default([]),
  modules: z.record(z.string(), z.unknown()).default({}),
  accessPolicy: z.array(z.object({ role: key, preset: z.enum(BINDABLE_PRESETS) })).default([]),
  integrations: z
    .array(
      z.object({
        type: z.literal('github'),
        repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
        channel: key,
        events: z.array(z.enum(['release', 'prerelease', 'issues', 'pull_requests'])).min(1),
        mentionRole: key.optional(),
      }),
    )
    .default([]),
  manualSteps: z
    .array(z.object({ id: key, title: z.string().max(120), description: z.string().max(2000) }))
    .default([]),
});
export type ServerTemplate = z.infer<typeof serverTemplateSchema>;
export type ServerTemplateInput = z.input<typeof serverTemplateSchema>;

/** Base permissions denied to everyone on read-only channels. */
export const READ_ONLY_DENY: DiscordPermissionName[] = [
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'CreatePrivateThreads',
  'SendPolls',
];

/** What Forge Sentinel needs on channels hidden from @everyone so it never locks itself out. */
export const BOT_CHANNEL_ALLOW: DiscordPermissionName[] = [
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'EmbedLinks',
  'AttachFiles',
  'ReadMessageHistory',
  'ManageMessages',
  'ManageChannels',
  'ManageRoles',
  'ManageThreads',
  'Connect',
];

/** Normalized comparison name: lower-case letters and digits only (emoji and separators removed). */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Display names used when creating channels from a template. */
export function formatChannelName(c: { name: string; emoji?: string; type: string }): string {
  if (c.type === 'voice' || c.type === 'stage') return c.emoji ? `${c.emoji} ${c.name}` : c.name;
  const slug = c.name.toLowerCase().replace(/\s+/g, '-');
  return c.emoji ? `${c.emoji}・${slug}` : slug;
}

export function formatCategoryName(c: { name: string; emoji?: string }): string {
  return c.emoji ? `${c.emoji} ${c.name}` : c.name;
}

/** Final overwrite list for a category (shorthands expanded). */
export function categoryOverwrites(cat: CategoryTemplate): OverwriteTemplate[] {
  const list: OverwriteTemplate[] = [];
  if (cat.private) {
    list.push({ target: '@everyone', allow: [], deny: ['ViewChannel'] });
    for (const v of cat.viewers) list.push({ target: v, allow: ['ViewChannel'], deny: [] });
    list.push({ target: '@bot', allow: [...BOT_CHANNEL_ALLOW], deny: [] });
  }
  return mergeOverwrites(list, cat.overwrites);
}

/** Final overwrite list for a channel: category overwrites + channel shorthands + extras. */
export function channelOverwrites(cat: CategoryTemplate | undefined, ch: ChannelTemplate): OverwriteTemplate[] {
  let list = cat ? categoryOverwrites(cat) : [];
  const extra: OverwriteTemplate[] = [];
  if (ch.private) {
    extra.push({ target: '@everyone', allow: [], deny: ['ViewChannel'] });
    for (const v of ch.viewers) extra.push({ target: v, allow: ['ViewChannel'], deny: [] });
    extra.push({ target: '@bot', allow: [...BOT_CHANNEL_ALLOW], deny: [] });
  }
  if (ch.readOnly) {
    extra.push({ target: '@everyone', allow: [], deny: [...READ_ONLY_DENY] });
    for (const w of ch.writers) extra.push({ target: w, allow: ['SendMessages', 'SendMessagesInThreads', 'EmbedLinks', 'AttachFiles'], deny: [] });
    extra.push({ target: '@bot', allow: ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'ManageMessages'], deny: [] });
  }
  list = mergeOverwrites(list, extra);
  return mergeOverwrites(list, ch.overwrites);
}

/** Merge overwrite lists; later entries add to (and win over) earlier ones for the same target. */
export function mergeOverwrites(base: OverwriteTemplate[], extra: OverwriteTemplate[]): OverwriteTemplate[] {
  const byTarget = new Map<string, { allow: Set<DiscordPermissionName>; deny: Set<DiscordPermissionName> }>();
  for (const o of [...base, ...extra]) {
    const entry = byTarget.get(o.target) ?? { allow: new Set(), deny: new Set() };
    for (const p of o.allow) {
      entry.allow.add(p);
      entry.deny.delete(p);
    }
    for (const p of o.deny) {
      entry.deny.add(p);
      entry.allow.delete(p);
    }
    byTarget.set(o.target, entry);
  }
  return [...byTarget].map(([target, e]) => ({ target, allow: [...e.allow].sort(), deny: [...e.deny].sort() }));
}

/** True when the channel's overwrites equal its category's, i.e. it can stay permission-synced. */
export function isSyncedWithCategory(cat: CategoryTemplate | undefined, ch: ChannelTemplate): boolean {
  if (!cat) return false;
  return JSON.stringify(channelOverwrites(cat, ch)) === JSON.stringify(categoryOverwrites(cat));
}

/** Replace {#key} and {@key} with Discord mentions. Unknown keys are left untouched. */
export function resolveTemplateMentions(text: string, channelIds: Map<string, string>, roleIds: Map<string, string>): string {
  return text
    .replace(/\{#([a-z0-9-]{1,40})\}/g, (m, k: string) => (channelIds.has(k) ? `<#${channelIds.get(k)}>` : m))
    .replace(/\{@([a-z0-9-]{1,40})\}/g, (m, k: string) => (roleIds.has(k) ? `<@&${roleIds.get(k)}>` : m));
}

/** Replace "$role:key"/"$channel:key" strings anywhere in a value. Reports unresolved refs. */
export function resolveRefs(value: unknown, channelIds: Map<string, string>, roleIds: Map<string, string>, missing: string[] = []): unknown {
  if (typeof value === 'string') {
    const m = /^\$(role|channel):([a-z0-9-]{1,40})$/.exec(value);
    if (!m) return value;
    const id = (m[1] === 'role' ? roleIds : channelIds).get(m[2]!);
    if (!id) missing.push(value);
    return id ?? null;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, channelIds, roleIds, missing)).filter((v) => v !== null);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, channelIds, roleIds, missing)]));
  }
  return value;
}

/** Static validation of cross references inside a template. Returns human-readable problems. */
export function lintTemplate(t: ServerTemplate): string[] {
  const problems: string[] = [];
  const roleKeys = new Set(t.roles.map((r) => r.key));
  const channelKeys = new Set<string>();
  const seen = new Set<string>();
  const dup = (k: string, what: string) => {
    if (seen.has(`${what}:${k}`)) problems.push(`Duplicate ${what} key "${k}"`);
    seen.add(`${what}:${k}`);
  };
  t.roles.forEach((r) => dup(r.key, 'role'));
  for (const c of t.categories) {
    dup(c.key, 'channel');
    channelKeys.add(c.key);
    for (const ch of c.channels) {
      dup(ch.key, 'channel');
      channelKeys.add(ch.key);
      if (ch.forum && ch.type !== 'forum') problems.push(`Channel "${ch.key}" has forum settings but is not a forum`);
    }
  }
  const checkRole = (k: string, where: string) => {
    if (!roleKeys.has(k)) problems.push(`${where}: unknown role "${k}"`);
  };
  const checkChannel = (k: string, where: string) => {
    if (!channelKeys.has(k)) problems.push(`${where}: unknown channel "${k}"`);
  };
  for (const c of t.categories) {
    c.viewers.forEach((v) => checkRole(v, `category ${c.key}`));
    c.overwrites.forEach((o) => !o.target.startsWith('@') && checkRole(o.target, `category ${c.key}`));
    for (const ch of c.channels) {
      [...ch.viewers, ...ch.writers].forEach((v) => checkRole(v, `channel ${ch.key}`));
      ch.overwrites.forEach((o) => !o.target.startsWith('@') && checkRole(o.target, `channel ${ch.key}`));
    }
  }
  t.onboarding?.defaultChannels.forEach((k) => checkChannel(k, 'onboarding'));
  t.onboarding?.prompts.forEach((p) =>
    p.options.forEach((o) => {
      o.roles.forEach((r) => checkRole(r, `onboarding ${p.key}`));
      o.channels.forEach((c) => checkChannel(c, `onboarding ${p.key}`));
    }),
  );
  t.rolePanels.forEach((p) => {
    checkChannel(p.channel, `role panel ${p.key}`);
    p.buttons.forEach((b) => checkRole(b.role, `role panel ${p.key}`));
    p.select?.options.forEach((o) => checkRole(o.role, `role panel ${p.key}`));
  });
  t.ticketPanels.forEach((p) => checkChannel(p.channel, `ticket panel ${p.key}`));
  t.accessPolicy.forEach((a) => checkRole(a.role, 'access policy'));
  t.integrations.forEach((i) => checkChannel(i.channel, `integration ${i.repo}`));
  if (t.guild.community) {
    checkChannel(t.guild.community.rulesChannel, 'community');
    checkChannel(t.guild.community.updatesChannel, 'community');
  }
  const missing: string[] = [];
  resolveRefs(t.modules, new Map([...channelKeys].map((k) => [k, k])), new Map([...roleKeys].map((k) => [k, k])), missing);
  missing.forEach((m) => problems.push(`modules: unresolved reference ${m}`));
  return problems;
}
