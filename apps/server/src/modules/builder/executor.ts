import {
  isModuleKey,
  permissionsToBits,
  resolveRefs,
  resolveTemplateMentions,
  type MessagePayload,
  type ModuleKey,
  type ServerTemplate,
} from '@forge/shared';
import {
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  ChannelFlags,
  ChannelType,
  GuildExplicitContentFilter,
  GuildSystemChannelFlags,
  GuildVerificationLevel,
  Routes,
  SortOrderType,
  ForumLayoutType,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import { and, eq } from 'drizzle-orm';
import { builderBindings, managedMessages } from '../../db/schema';
import { sha256Json } from '../../core/crypto';
import { buildMessage, sendableChannel } from '../../discord/utils';
import type { Core } from '../../types';
import type { PanelInput } from '../roles/service';
import { desiredOverwritesFor, findTemplateChannel, resolveOverwrites, type Plan, type PlanOp } from './planner';
import type { GuildSnapshot } from './snapshot';

export interface OpResult {
  opId: string;
  title: string;
  status: 'done' | 'failed' | 'skipped' | 'manual';
  error?: string;
  targetId?: string;
}

export interface BuilderPorts {
  saveRolePanel(guild: Guild, input: PanelInput, actor: GuildMember | null, id?: number): Promise<{ id: number }>;
  publishVerificationPanel(guild: Guild, existingMessageId: string | undefined): Promise<{ channelId: string; messageId: string }>;
  saveTicketPanel?(guild: Guild, input: { name: string; channelId: string; title: string; description: string; style: 'buttons' | 'select'; categoryKeys: string[] }, actorId: string, id?: number): Promise<{ id: number }>;
  createGithubIntegration?(guildId: string, input: { repo: string; channelId: string; events: string[]; mentionRoleId: string | null }, actorId: string): Promise<{ id: number }>;
}

const VERIFICATION = ['none', 'low', 'medium', 'high', 'very_high'];
const FILTER = ['disabled', 'members_without_roles', 'all_members'];
const PRESET = { profanity: AutoModerationRuleKeywordPresetType.Profanity, sexual_content: AutoModerationRuleKeywordPresetType.SexualContent, slurs: AutoModerationRuleKeywordPresetType.Slurs };
const TRIGGER = { keyword: AutoModerationRuleTriggerType.Keyword, spam: AutoModerationRuleTriggerType.Spam, keyword_preset: AutoModerationRuleTriggerType.KeywordPreset, mention_spam: AutoModerationRuleTriggerType.MentionSpam };

/**
 * Applies a plan in dependency order. Every operation is idempotent: created entities are bound
 * to template keys immediately, so an interrupted run resumes cleanly when started again.
 */
export class BuilderExecutor {
  constructor(
    private readonly core: Core,
    private readonly ports: BuilderPorts,
  ) {}

  private async bind(guildId: string, scope: string, key: string, kind: string, discordId: string): Promise<void> {
    await this.core.db
      .insert(builderBindings)
      .values({ guildId, scope, key, kind, discordId })
      .onConflictDoUpdate({ target: [builderBindings.guildId, builderBindings.scope, builderBindings.key], set: { discordId, kind, updatedAt: new Date() } });
  }

  async execute(
    guild: Guild,
    template: ServerTemplate,
    plan: Plan,
    selected: Set<string> | null,
    actor: GuildMember,
    onProgress: (done: number, total: number, current: string) => void,
  ): Promise<OpResult[]> {
    const scope = template.id;
    const roleIds = new Map(Object.entries(plan.matches.roles));
    const channelIds = new Map(Object.entries(plan.matches.channels));
    const results = new Map<string, OpResult>();
    const runnable = plan.ops.filter((op) => op.kind !== 'manual');
    const actorPerms = await this.core.permissions.resolve(actor);
    const me = guild.members.me!;
    const grantable = me.permissions.has('Administrator') ? (1n << 53n) - 1n : me.permissions.bitfield;
    const snapLike = { guild: { id: guild.id }, bot: { userId: me.id } } as GuildSnapshot;
    const reason = `Server Builder (${template.name}) by ${actor.user.username}`.slice(0, 500);
    let done = 0;

    for (const op of topoSort(plan.ops)) {
      if (op.kind === 'manual') {
        results.set(op.id, { opId: op.id, title: op.title, status: 'manual' });
        continue;
      }
      if (selected && !selected.has(op.id)) {
        results.set(op.id, { opId: op.id, title: op.title, status: 'skipped', error: 'Not selected' });
        continue;
      }
      // Deliberately unselected operations do not block their dependents (e.g. restore channels only).
      const blocked = op.dependsOn.find((d) => {
        const r = results.get(d);
        return r && r.status !== 'done' && !(r.status === 'skipped' && r.error === 'Not selected');
      });
      if (blocked) {
        results.set(op.id, { opId: op.id, title: op.title, status: 'skipped', error: `Depends on "${results.get(blocked)!.title}" which did not complete` });
        continue;
      }
      onProgress(done, runnable.length, op.title);
      try {
        const targetId = await this.apply(op, { guild, template, scope, roleIds, channelIds, actor, actorPerms, grantable, snapLike, reason });
        results.set(op.id, { opId: op.id, title: op.title, status: 'done', targetId: targetId ?? undefined });
      } catch (err) {
        this.core.log.warn({ err, opId: op.id, guildId: guild.id }, 'Builder operation failed');
        results.set(op.id, { opId: op.id, title: op.title, status: 'failed', error: (err as Error).message.slice(0, 500) });
      }
      done++;
    }
    onProgress(done, runnable.length, 'Finished');
    return [...results.values()];
  }

  private async apply(
    op: PlanOp,
    c: {
      guild: Guild;
      template: ServerTemplate;
      scope: string;
      roleIds: Map<string, string>;
      channelIds: Map<string, string>;
      actor: GuildMember;
      actorPerms: Set<string>;
      grantable: bigint;
      snapLike: GuildSnapshot;
      reason: string;
    },
  ): Promise<string | null> {
    const { guild, template, scope, roleIds, channelIds, reason } = c;
    const roleTpl = (key: string) => template.roles.find((r) => r.key === key)!;
    const overwritesFor = (key: string) =>
      resolveOverwrites(desiredOverwritesFor(template, key) ?? [], c.snapLike, roleIds, c.grantable).filter((o) => !o.pendingRoleKey);
    const upsertOverwrites = async (channelId: string, key: string) => {
      for (const o of overwritesFor(key)) {
        await this.core.client.rest.put(Routes.channelPermission(channelId, o.id), { body: { allow: o.allow.toString(), deny: o.deny.toString(), type: o.type }, reason });
      }
    };
    const mention = (text: string) => resolveTemplateMentions(text, channelIds, roleIds).replaceAll('{dashboard}', this.core.config.publicUrl.origin);

    switch (op.kind) {
      case 'role.create': {
        const d = op.data as { name: string; color: number; hoist: boolean; mentionable: boolean; permissions: string };
        const role = await guild.roles.create({ name: d.name, colors: { primaryColor: d.color }, hoist: d.hoist, mentionable: d.mentionable, permissions: BigInt(d.permissions), reason });
        roleIds.set(op.key!, role.id);
        await this.bind(guild.id, scope, `role:${op.key}`, 'role', role.id);
        return role.id;
      }
      case 'role.update': {
        const role = guild.roles.cache.get(op.targetId!);
        if (!role) throw new Error('Role no longer exists');
        const t = roleTpl(op.key!);
        const fields = new Set(op.changes?.map((ch) => ch.field));
        const wanted = permissionsToBits(t.permissions);
        await role.edit({
          ...(fields.has('name') ? { name: t.name } : {}),
          ...(fields.has('color') ? { colors: { primaryColor: t.color ? Number.parseInt(t.color.slice(1), 16) : 0 } } : {}),
          ...(fields.has('hoist') ? { hoist: t.hoist } : {}),
          ...(fields.has('mentionable') ? { mentionable: t.mentionable } : {}),
          ...(fields.has('permissions') ? { permissions: (wanted & c.grantable) | (role.permissions.bitfield & ~c.grantable & wanted) } : {}),
          reason,
        });
        await this.bind(guild.id, scope, `role:${op.key}`, 'role', role.id);
        return role.id;
      }
      case 'role.adopt': {
        const isChannel = Boolean((op.data as { channel?: boolean } | undefined)?.channel);
        await this.bind(guild.id, scope, `${isChannel ? 'channel' : 'role'}:${op.key}`, isChannel ? 'channel' : 'role', op.targetId!);
        if (!isChannel) roleIds.set(op.key!, op.targetId!);
        else channelIds.set(op.key!, op.targetId!);
        return op.targetId!;
      }
      case 'role.reorder': {
        const keys = (op.data as { keys: string[] }).keys;
        const me = guild.members.me!;
        const top = me.roles.highest.position;
        const templateRoles = keys.map((k) => guild.roles.cache.get(roleIds.get(k) ?? '')).filter((r) => r && r.position < top);
        const templateSet = new Set(templateRoles.map((r) => r!.id));
        const others = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id && r.position < top && !templateSet.has(r.id)).sort((a, b) => b.position - a.position);
        const order = [...templateRoles, ...others];
        await guild.roles.setPositions(order.map((r, i) => ({ role: r!.id, position: top - 1 - i })).filter((p) => p.position >= 1));
        return null;
      }
      case 'everyone.update': {
        await guild.roles.everyone.setPermissions(BigInt((op.data as { permissions: string }).permissions), reason);
        return guild.id;
      }
      case 'category.create': {
        const ch = await guild.channels.create({
          name: (op.data as { name: string }).name,
          type: ChannelType.GuildCategory,
          permissionOverwrites: overwritesFor(op.key!).map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })),
          reason,
        });
        channelIds.set(op.key!, ch.id);
        await this.bind(guild.id, scope, `channel:${op.key}`, 'category', ch.id);
        return ch.id;
      }
      case 'category.update': {
        const ch = guild.channels.cache.get(op.targetId!);
        if (!ch) throw new Error('Category no longer exists');
        const cat = template.categories.find((x) => x.key === op.key)!;
        const fields = new Set(op.changes?.map((x) => x.field));
        if (fields.has('name')) await ch.edit({ name: `${cat.emoji ? `${cat.emoji} ` : ''}${cat.name}`, reason });
        if (fields.has('permissions')) await upsertOverwrites(ch.id, op.key!);
        await this.bind(guild.id, scope, `channel:${op.key}`, 'category', ch.id);
        return ch.id;
      }
      case 'channel.create': {
        const d = op.data as { name: string; type: number; parentKey: string | null };
        const found = findTemplateChannel(template, op.key!)!;
        const t = found.channel;
        const parent = d.parentKey ? channelIds.get(d.parentKey) : undefined;
        const ch = await guild.channels.create({
          name: d.name,
          type: d.type as ChannelType.GuildText,
          parent: parent ?? null,
          topic: t.topic,
          nsfw: t.nsfw,
          ...(t.slowmode ? { rateLimitPerUser: t.slowmode } : {}),
          ...(t.userLimit ? { userLimit: t.userLimit } : {}),
          permissionOverwrites: overwritesFor(op.key!).map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })),
          ...(t.forum
            ? {
                availableTags: t.forum.tags.map((tag) => ({ name: tag.name, emoji: tag.emoji ? { id: null, name: tag.emoji } : null, moderated: tag.moderated })),
                defaultSortOrder: t.forum.defaultSortOrder === 'creation_date' ? SortOrderType.CreationDate : SortOrderType.LatestActivity,
                defaultForumLayout: t.forum.defaultLayout === 'gallery' ? ForumLayoutType.GalleryView : ForumLayoutType.ListView,
                ...(t.forum.defaultReaction ? { defaultReactionEmoji: { id: null, name: t.forum.defaultReaction } } : {}),
              }
            : {}),
          reason,
        } as any);
        if (t.forum?.requireTag) await (ch as any).edit({ flags: ChannelFlags.RequireTag, reason });
        channelIds.set(op.key!, ch.id);
        await this.bind(guild.id, scope, `channel:${op.key}`, 'channel', ch.id);
        return ch.id;
      }
      case 'channel.update': {
        const ch = guild.channels.cache.get(op.targetId!) as (GuildBasedChannel & Record<string, any>) | undefined;
        if (!ch) throw new Error('Channel no longer exists');
        const { category, channel: t } = findTemplateChannel(template, op.key!)!;
        const fields = new Set(op.changes?.map((x) => x.field));
        const edit: Record<string, unknown> = {};
        if (fields.has('name')) edit.name = op.changes!.find((x) => x.field === 'name')!.to;
        if (fields.has('topic')) edit.topic = t.topic ?? null;
        if (fields.has('nsfw')) edit.nsfw = t.nsfw;
        if (fields.has('slowmode')) edit.rateLimitPerUser = t.slowmode;
        if (fields.has('userLimit')) edit.userLimit = t.userLimit;
        if (fields.has('parent')) edit.parent = category.key === '__root' ? null : (channelIds.get(category.key) ?? null);
        if (fields.has('parent')) edit.lockPermissions = false;
        if (fields.has('tags') && t.forum) {
          const existing = (ch.availableTags ?? []) as { id: string; name: string }[];
          edit.availableTags = t.forum.tags.map((tag) => ({ id: existing.find((e) => e.name === tag.name)?.id, name: tag.name, emoji: tag.emoji ? { id: null, name: tag.emoji } : null, moderated: tag.moderated }));
        }
        if (fields.has('requireTag') && t.forum) edit.flags = t.forum.requireTag ? ChannelFlags.RequireTag : 0;
        if (fields.has('type')) edit.type = ChannelType.GuildAnnouncement;
        if (Object.keys(edit).length) await (ch as TextChannel).edit({ ...edit, reason } as any);
        if (fields.has('permissions')) await upsertOverwrites(ch.id, op.key!);
        await this.bind(guild.id, scope, `channel:${op.key}`, 'channel', ch.id);
        channelIds.set(op.key!, ch.id);
        return ch.id;
      }
      case 'channel.delete': {
        await guild.channels.delete(op.targetId!, reason);
        return op.targetId!;
      }
      case 'role.delete': {
        await guild.roles.delete(op.targetId!, reason);
        return op.targetId!;
      }
      case 'guild.update': {
        const g = template.guild;
        if ((op.data as { communityChannels?: boolean } | undefined)?.communityChannels) {
          await guild.edit({ rulesChannel: channelIds.get(g.community!.rulesChannel) ?? null, publicUpdatesChannel: channelIds.get(g.community!.updatesChannel) ?? null, reason });
          return guild.id;
        }
        const fields = new Set(op.changes?.map((x) => x.field));
        let flags = guild.systemChannelFlags.bitfield;
        if (fields.has('suppressJoinNotifications')) {
          flags = g.suppressJoinNotifications ? flags | GuildSystemChannelFlags.SuppressJoinNotifications : flags & ~GuildSystemChannelFlags.SuppressJoinNotifications;
        }
        await guild.edit({
          ...(fields.has('name') ? { name: g.name } : {}),
          ...(fields.has('description') ? { description: g.description } : {}),
          ...(fields.has('verificationLevel') ? { verificationLevel: VERIFICATION.indexOf(g.verificationLevel!) as GuildVerificationLevel } : {}),
          ...(fields.has('explicitContentFilter') ? { explicitContentFilter: FILTER.indexOf(g.explicitContentFilter!) as GuildExplicitContentFilter } : {}),
          ...(fields.has('defaultNotifications') ? { defaultMessageNotifications: g.defaultNotifications === 'only_mentions' ? 1 : 0 } : {}),
          ...(fields.has('systemChannel') ? { systemChannel: channelIds.get(g.systemChannel!) ?? null } : {}),
          ...(fields.has('suppressJoinNotifications') ? { systemChannelFlags: flags } : {}),
          reason,
        });
        return guild.id;
      }
      case 'community.enable': {
        const g = template.guild.community!;
        await guild.edit({
          features: [...new Set([...guild.features, 'COMMUNITY'])] as any,
          rulesChannel: channelIds.get(g.rulesChannel) ?? null,
          publicUpdatesChannel: channelIds.get(g.updatesChannel) ?? null,
          verificationLevel: Math.max(guild.verificationLevel, GuildVerificationLevel.Low),
          explicitContentFilter: GuildExplicitContentFilter.AllMembers,
          reason,
        });
        return guild.id;
      }
      case 'message.post':
      case 'message.sync': {
        const d = op.data as { channelKey: string; messageKey: string; pin: boolean };
        const { channel: t } = findTemplateChannel(template, d.channelKey)!;
        const tplMessage = t.messages.find((m) => m.key === d.messageKey)!;
        const payload = mapPayloadStrings(tplMessage.payload, mention);
        const channel = sendableChannel(guild, channelIds.get(d.channelKey));
        if (!channel) throw new Error(`Cannot post in #${d.channelKey} (missing channel or permissions)`);
        const bindingKey = op.key!;
        const hash = sha256Json(payload);
        if (op.kind === 'message.sync' && op.targetId) {
          const existing = await channel.messages.fetch(op.targetId).catch(() => null);
          if (existing) {
            const [row] = await this.core.db.select().from(managedMessages).where(and(eq(managedMessages.guildId, guild.id), eq(managedMessages.messageId, existing.id)));
            if (row && sha256Json(row.payload) === hash) return existing.id;
            const built = buildMessage(payload);
            await existing.edit({ content: built.content, embeds: built.embeds, components: built.components });
            await this.trackMessage(guild.id, channel.id, existing.id, bindingKey, payload);
            return existing.id;
          }
        }
        const message = await channel.send(buildMessage(payload));
        if (d.pin) await message.pin(reason).catch(() => undefined);
        await this.bind(guild.id, scope, bindingKey, 'message', message.id);
        await this.trackMessage(guild.id, channel.id, message.id, bindingKey, payload);
        return message.id;
      }
      case 'automod.upsert': {
        const rule = template.automod.find((r) => r.key === op.key)!;
        const triggerType = TRIGGER[rule.trigger];
        const existing = await guild.autoModerationRules.fetch();
        const botId = guild.members.me!.id;
        const single = rule.trigger !== 'keyword';
        const match = existing.find((r) => r.name === rule.name) ?? (single ? existing.find((r) => r.triggerType === triggerType && r.creatorId === botId) : undefined);
        const alertChannel = rule.alertChannel ? channelIds.get(rule.alertChannel) : undefined;
        const actions = rule.actions.flatMap((a) => {
          if (a === 'block') return [{ type: AutoModerationActionType.BlockMessage }];
          if (a === 'alert' && alertChannel) return [{ type: AutoModerationActionType.SendAlertMessage, metadata: { channel: alertChannel } }];
          if (a === 'timeout' && (rule.trigger === 'keyword' || rule.trigger === 'mention_spam')) return [{ type: AutoModerationActionType.Timeout, metadata: { durationSeconds: rule.timeoutSeconds } }];
          return [];
        });
        const data = {
          name: rule.name,
          eventType: AutoModerationRuleEventType.MessageSend,
          triggerMetadata: {
            ...(rule.trigger === 'keyword' ? { keywordFilter: rule.keywords, allowList: rule.allowList } : {}),
            ...(rule.trigger === 'keyword_preset' ? { presets: rule.presets.map((p) => PRESET[p]), allowList: rule.allowList } : {}),
            ...(rule.trigger === 'mention_spam' ? { mentionTotalLimit: rule.mentionLimit, mentionRaidProtectionEnabled: rule.raidProtection } : {}),
          },
          actions,
          enabled: true,
          exemptRoles: rule.exemptRoles.map((k) => roleIds.get(k)).filter((x): x is string => Boolean(x)),
          exemptChannels: rule.exemptChannels.map((k) => channelIds.get(k)).filter((x): x is string => Boolean(x)),
          reason,
        };
        const saved = match ? await match.edit(data) : await guild.autoModerationRules.create({ ...data, triggerType });
        await this.bind(guild.id, scope, `automod:${rule.key}`, 'automod', saved.id);
        return saved.id;
      }
      case 'onboarding.update': {
        const o = template.onboarding!;
        const current = await guild.fetchOnboarding().catch(() => null);
        const prompts = o.prompts.map((p) => {
          const existing = current?.prompts.find((e) => e.title === p.title);
          return {
            ...(existing ? { id: existing.id } : {}),
            title: p.title,
            singleSelect: p.singleSelect,
            required: p.required,
            inOnboarding: p.inOnboarding,
            type: p.type === 'dropdown' ? 1 : 0,
            options: p.options.map((opt) => ({
              ...(existing?.options.find((e) => e.title === opt.title) ? { id: existing.options.find((e) => e.title === opt.title)!.id } : {}),
              title: opt.title,
              description: opt.description ?? null,
              emoji: opt.emoji ?? null,
              roles: opt.roles.map((k) => roleIds.get(k)).filter((x): x is string => Boolean(x)),
              channels: opt.channels.map((k) => channelIds.get(k)).filter((x): x is string => Boolean(x)),
            })),
          };
        });
        await guild.editOnboarding({
          prompts: prompts as any,
          defaultChannels: o.defaultChannels.map((k) => channelIds.get(k)).filter((x): x is string => Boolean(x)),
          enabled: o.enabled,
          mode: o.mode === 'advanced' ? 1 : 0,
          reason,
        });
        return guild.id;
      }
      case 'welcome_screen.update': {
        const w = template.welcomeScreen!;
        await guild.editWelcomeScreen({
          enabled: true,
          description: w.description,
          welcomeChannels: w.channels.filter((x) => channelIds.has(x.channel)).map((x) => ({ channel: channelIds.get(x.channel)!, description: x.description, emoji: x.emoji })),
        });
        return guild.id;
      }
      case 'modules.apply': {
        const missing: string[] = [];
        const resolved = resolveRefs(template.modules, channelIds, roleIds, missing) as Record<string, unknown>;
        const errors: string[] = [];
        for (const [key, value] of Object.entries(resolved)) {
          if (!isModuleKey(key) || key === 'access') continue;
          try {
            await this.core.configs.patch(guild.id, key as ModuleKey, value as Record<string, unknown>, c.actor.id);
          } catch (err) {
            errors.push(`${key}: ${(err as Error).message.slice(0, 200)}`);
          }
        }
        await this.bind(guild.id, scope, 'modules', 'modules', '1');
        if (errors.length) throw new Error(`Some module settings were rejected: ${errors.join(' | ')}`);
        if (missing.length) this.core.log.warn({ guildId: guild.id, missing }, 'Template module references could not be resolved');
        return null;
      }
      case 'access.apply': {
        if (!c.actorPerms.has('access.manage')) throw new Error('Binding dashboard permissions requires the access.manage permission (Founder)');
        const access = await this.core.configs.get(guild.id, 'access');
        const bindings = [...access.bindings];
        for (const a of template.accessPolicy) {
          const roleId = roleIds.get(a.role);
          if (!roleId || bindings.some((b) => b.roleId === roleId)) continue;
          bindings.push({ roleId, preset: a.preset, permissions: [] });
        }
        await this.core.configs.patch(guild.id, 'access', { bindings }, c.actor.id);
        await this.bind(guild.id, scope, 'access', 'access', '1');
        return null;
      }
      case 'role_panel.upsert': {
        const p = template.rolePanels.find((x) => x.key === op.key)!;
        const channelId = channelIds.get(p.channel);
        if (!channelId) throw new Error(`Channel ${p.channel} not available`);
        const buttons = p.buttons
          .filter((b) => roleIds.has(b.role))
          .map((b) => ({ type: 'button' as const, label: b.label, emoji: b.emoji, style: b.style, action: { kind: 'role' as const, roleId: roleIds.get(b.role)!, mode: 'toggle' as const } }));
        const rows: MessagePayload['rows'] = [];
        for (let i = 0; i < buttons.length; i += 5) rows.push({ components: buttons.slice(i, i + 5) });
        if (p.select) {
          const options = p.select.options.filter((o) => roleIds.has(o.role)).map((o) => ({ label: o.label, description: o.description, emoji: o.emoji, roleId: roleIds.get(o.role)! }));
          if (options.length) rows.push({ components: [{ type: 'select', placeholder: p.select.placeholder, minValues: Math.min(p.select.minValues, options.length), maxValues: Math.min(p.select.maxValues, options.length), options }] });
        }
        const input: PanelInput = {
          name: p.name,
          kind: 'components',
          channelId,
          payload: { content: '', embeds: [{ title: mention(p.title), description: mention(p.description), color: Number.parseInt(p.color.slice(1), 16), fields: [] }], rows: rows.slice(0, 5) },
          reactions: [],
          settings: { requiredRoleIds: p.requiredRoles.map((k) => roleIds.get(k)).filter((x): x is string => Boolean(x)), exclusive: false, mode: 'toggle' },
        };
        const existingId = op.targetId ? Number(op.targetId) : undefined;
        const saved = await this.ports.saveRolePanel(guild, input, c.actor, existingId).catch(async (err) => {
          if (existingId && /not found/i.test((err as Error).message)) return this.ports.saveRolePanel(guild, input, c.actor);
          throw err;
        });
        await this.bind(guild.id, scope, `panel:${p.key}`, 'role_panel', String(saved.id));
        return String(saved.id);
      }
      case 'ticket_panel.upsert': {
        if (!this.ports.saveTicketPanel) throw new Error('Tickets module unavailable');
        const p = template.ticketPanels.find((x) => x.key === op.key)!;
        const channelId = channelIds.get(p.channel);
        if (!channelId) throw new Error(`Channel ${p.channel} not available`);
        const saved = await this.ports.saveTicketPanel(guild, { name: p.name, channelId, title: mention(p.title), description: mention(p.description), style: p.style, categoryKeys: p.categories }, c.actor.id, op.targetId ? Number(op.targetId) : undefined);
        await this.bind(guild.id, scope, `ticketpanel:${p.key}`, 'ticket_panel', String(saved.id));
        return String(saved.id);
      }
      case 'verification_panel.upsert': {
        const r = await this.ports.publishVerificationPanel(guild, op.targetId);
        await this.bind(guild.id, scope, 'verification-panel', 'message', r.messageId);
        return r.messageId;
      }
      case 'integration.upsert': {
        if (!this.ports.createGithubIntegration) throw new Error('Integrations module unavailable');
        const [repo, channelKey, events] = op.key!.split('>') as [string, string, string];
        const def = template.integrations.find((i) => i.repo === repo && i.channel === channelKey && i.events.join('+') === events)!;
        const channelId = channelIds.get(channelKey);
        if (!channelId) throw new Error(`Channel ${channelKey} not available`);
        const saved = await this.ports.createGithubIntegration(guild.id, { repo, channelId, events: def.events, mentionRoleId: def.mentionRole ? (roleIds.get(def.mentionRole) ?? null) : null }, c.actor.id);
        await this.bind(guild.id, scope, `integration:${op.key}`, 'integration', String(saved.id));
        return String(saved.id);
      }
      case 'founder.assign': {
        const roleId = roleIds.get(op.key!);
        const owner = await guild.members.fetch(guild.ownerId).catch(() => null);
        if (!roleId || !owner) throw new Error('Owner or role unavailable');
        if (!owner.roles.cache.has(roleId)) await owner.roles.add(roleId, reason);
        return roleId;
      }
      case 'botrole.assign': {
        const roleId = roleIds.get(op.key!);
        if (!roleId) throw new Error('Role unavailable');
        for (const m of guild.members.cache.filter((x) => x.user.bot && !x.roles.cache.has(roleId)).values()) {
          await m.roles.add(roleId, reason).catch(() => undefined);
        }
        return roleId;
      }
      default:
        return null;
    }
  }

  private async trackMessage(guildId: string, channelId: string, messageId: string, key: string, payload: MessagePayload): Promise<void> {
    await this.core.db
      .insert(managedMessages)
      .values({ guildId, channelId, messageId, source: 'builder', sourceId: key, payload })
      .onConflictDoUpdate({ target: managedMessages.messageId, set: { payload, updatedAt: new Date() } });
  }
}

/** Stable topological order: an operation runs only after everything it depends on. */
export function topoSort(ops: PlanOp[]): PlanOp[] {
  const ids = new Set(ops.map((o) => o.id));
  const remaining = new Map(ops.map((o) => [o.id, new Set(o.dependsOn.filter((d) => ids.has(d) && d !== o.id))]));
  const out: PlanOp[] = [];
  const placed = new Set<string>();
  while (out.length < ops.length) {
    const next = ops.find((o) => !placed.has(o.id) && [...remaining.get(o.id)!].every((d) => placed.has(d)));
    if (!next) {
      // Cycle (should not happen): fall back to plan order for the rest.
      for (const o of ops) if (!placed.has(o.id)) out.push(o);
      break;
    }
    placed.add(next.id);
    out.push(next);
  }
  return out;
}

function mapPayloadStrings(payload: MessagePayload, fn: (s: string) => string): MessagePayload {
  return {
    content: fn(payload.content),
    embeds: payload.embeds.map((e) => ({
      ...e,
      title: e.title ? fn(e.title) : e.title,
      description: e.description ? fn(e.description) : e.description,
      fields: e.fields.map((f) => ({ ...f, name: fn(f.name), value: fn(f.value) })),
      footer: e.footer ? { ...e.footer, text: fn(e.footer.text) } : undefined,
    })),
    rows: payload.rows,
  };
}
