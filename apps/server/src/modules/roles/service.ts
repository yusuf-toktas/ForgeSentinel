import { messagePayloadSchema, parseEmoji, snowflakeSchema, type MessagePayload } from '@forge/shared';
import { MessageFlags, type ButtonInteraction, type Guild, type GuildMember, type Role, type StringSelectMenuInteraction } from 'discord.js';
import { and, desc, eq, lte } from 'drizzle-orm';
import { z } from 'zod';
import { describeDenial, isSafeAssignableRole, actorCanManageRole } from '../../core/permissions';
import { rolePanels, tempRoles } from '../../db/schema';
import type { ComponentContext, InteractionRegistry } from '../../discord/registry';
import { fetchMember, sendableChannel, buildMessage, userTag, COLORS } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';
import { ModerationError, type Actor } from '../moderation/service';

export const panelSettingsSchema = z.object({
  /** Members need at least one of these roles to use the panel (e.g. Community Member). */
  requiredRoleIds: z.array(snowflakeSchema).max(20).default([]),
  /** Only one role from this panel at a time. */
  exclusive: z.boolean().default(false),
  /** Buttons only add (never remove) / only remove. */
  mode: z.enum(['toggle', 'add_only', 'remove_only']).default('toggle'),
});
export type PanelSettings = z.infer<typeof panelSettingsSchema>;

export const reactionEntrySchema = z.object({ emoji: z.string().min(1).max(64), roleId: snowflakeSchema });

export const panelInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['components', 'reactions']).default('components'),
  channelId: snowflakeSchema,
  payload: messagePayloadSchema,
  reactions: z.array(reactionEntrySchema).max(20).default([]),
  settings: panelSettingsSchema.prefault({}),
});
export type PanelInput = z.infer<typeof panelInputSchema>;
export type PanelRow = typeof rolePanels.$inferSelect;

/** Role IDs referenced by a panel. */
export function panelRoleIds(p: { kind: string; payload: MessagePayload; reactions: { roleId: string }[] }): string[] {
  if (p.kind === 'reactions') return p.reactions.map((r) => r.roleId);
  const ids = new Set<string>();
  for (const row of p.payload.rows) {
    for (const c of row.components) {
      if (c.type === 'select') c.options.forEach((o) => ids.add(o.roleId));
      else if (c.action.kind === 'role') ids.add(c.action.roleId);
    }
  }
  return [...ids];
}

/**
 * Self-assignable roles (button / select / reaction panels), automatic roles, temporary roles and
 * role groups. Only "safe" roles can ever be handed out by panels: no privileged permissions,
 * not managed, below the bot — checked when a panel is saved and again on every click.
 */
export class RoleService {
  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
  ) {
    core.scheduler.register<{ tempRoleId: number }>('role.expire', (job) => this.expireTempRole(job.payload.tempRoleId));
    core.scheduler.register<{ guildId: string; userId: string }>('role.auto', (job) => this.applyAutoRoles(job.payload.guildId, job.payload.userId, true));
  }

  registerComponents(registry: InteractionRegistry): void {
    for (const mode of ['t', 'a', 'r'] as const) {
      registry.onComponent<ButtonInteraction<'cached'>>('role', mode, (ctx) => this.onButton(ctx, mode));
    }
    registry.onComponent<StringSelectMenuInteraction<'cached'>>('role', 'sel', (ctx) => this.onSelect(ctx));
  }

  // ── Validation shared by API and templates ──────────────────────────────────────────────
  validateRoles(guild: Guild, roleIds: string[], actor: GuildMember | null): string[] {
    const me = guild.members.me;
    const problems: string[] = [];
    if (!me) return ['Bot member unavailable'];
    for (const id of roleIds) {
      const role = guild.roles.cache.get(id);
      if (!role) {
        problems.push(`Role ${id} does not exist`);
        continue;
      }
      const safe = isSafeAssignableRole(me, role);
      if (!safe.ok) problems.push(`${role.name}: ${describeDenial(safe)}`);
      if (actor) {
        const canManage = actorCanManageRole(actor, role);
        if (!canManage.ok) problems.push(`${role.name}: ${describeDenial(canManage)}`);
      }
    }
    return problems;
  }

  // ── Panels ──────────────────────────────────────────────────────────────────────────────
  async list(guildId: string): Promise<PanelRow[]> {
    return this.core.db.select().from(rolePanels).where(eq(rolePanels.guildId, guildId)).orderBy(desc(rolePanels.id));
  }

  async get(guildId: string, id: number): Promise<PanelRow | null> {
    const [row] = await this.core.db.select().from(rolePanels).where(and(eq(rolePanels.guildId, guildId), eq(rolePanels.id, id)));
    return row ?? null;
  }

  /** Create or update a panel and publish/edit its Discord message. */
  async save(guild: Guild, input: PanelInput, actor: GuildMember | null, id?: number): Promise<PanelRow> {
    const roleIds = panelRoleIds(input);
    if (!roleIds.length) throw new ModerationError('A role panel needs at least one role.', 'invalid');
    const problems = this.validateRoles(guild, roleIds, actor);
    if (problems.length) throw new ModerationError(problems.join('; '), 'denied');
    const channel = sendableChannel(guild, input.channelId);
    if (!channel) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    const existing = id ? await this.get(guild.id, id) : null;
    if (id && !existing) throw new ModerationError('Panel not found', 'not_found');

    const message = buildMessage(input.payload);
    let messageId = existing?.messageId ?? null;
    if (existing?.messageId && existing.channelId === input.channelId) {
      const msg = await channel.messages.fetch(existing.messageId).catch(() => null);
      if (msg) await msg.edit({ content: message.content, embeds: message.embeds, components: message.components });
      else messageId = null;
    } else if (existing?.messageId && existing.channelId) {
      const old = sendableChannel(guild, existing.channelId);
      await old?.messages.delete(existing.messageId).catch(() => undefined);
      messageId = null;
    }
    if (!messageId) messageId = (await channel.send(message)).id;
    if (input.kind === 'reactions') {
      const msg = await channel.messages.fetch(messageId);
      for (const r of input.reactions) await msg.react(r.emoji).catch(() => undefined);
    }
    const values = { name: input.name, kind: input.kind, channelId: input.channelId, messageId, payload: input.payload, reactions: input.reactions, settings: input.settings, updatedAt: new Date() };
    const [row] = existing
      ? await this.core.db.update(rolePanels).set(values).where(eq(rolePanels.id, existing.id)).returning()
      : await this.core.db.insert(rolePanels).values({ ...values, guildId: guild.id, createdBy: actor?.id ?? null }).returning();
    await this.core.audit.record({ guildId: guild.id, actorId: actor?.id ?? null, actorType: actor ? 'user' : 'system', source: actor ? 'dashboard' : 'builder', action: existing ? 'roles.panel_update' : 'roles.panel_create', targetType: 'role_panel', targetId: String(row!.id), details: { roleIds } });
    return row!;
  }

  async remove(guild: Guild, id: number, actorId: string): Promise<void> {
    const panel = await this.get(guild.id, id);
    if (!panel) throw new ModerationError('Panel not found', 'not_found');
    if (panel.channelId && panel.messageId) await sendableChannel(guild, panel.channelId)?.messages.delete(panel.messageId).catch(() => undefined);
    await this.core.db.delete(rolePanels).where(eq(rolePanels.id, panel.id));
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'roles.panel_delete', targetType: 'role_panel', targetId: String(id) });
  }

  private async panelForMessage(guildId: string, messageId: string): Promise<PanelRow | null> {
    const [row] = await this.core.db.select().from(rolePanels).where(and(eq(rolePanels.guildId, guildId), eq(rolePanels.messageId, messageId)));
    return row ?? null;
  }

  /** Apply groups (exclusive / max), panel exclusivity and requirements. Returns roles to remove too. */
  private async plan(member: GuildMember, panel: PanelRow | null, add: string[], remove: string[]): Promise<{ add: string[]; remove: string[]; error?: string }> {
    const settings = panel ? panelSettingsSchema.parse(panel.settings) : panelSettingsSchema.parse({});
    if (settings.requiredRoleIds.length && !settings.requiredRoleIds.some((id) => member.roles.cache.has(id))) {
      return { add: [], remove: [], error: 'required' };
    }
    if (settings.mode === 'add_only') remove = [];
    if (settings.mode === 'remove_only') add = [];
    const cfg = await this.core.configs.get(member.guild.id, 'roles');
    const removeSet = new Set(remove);
    if (settings.exclusive && panel && add.length) {
      for (const id of panelRoleIds({ kind: panel.kind, payload: panel.payload as MessagePayload, reactions: panel.reactions as { roleId: string }[] })) {
        if (!add.includes(id) && member.roles.cache.has(id)) removeSet.add(id);
      }
    }
    for (const group of cfg.groups) {
      const adding = add.filter((id) => group.roleIds.includes(id));
      if (!adding.length) continue;
      if (group.requiredRoleIds.length && !group.requiredRoleIds.some((id) => member.roles.cache.has(id))) return { add: [], remove: [], error: 'required' };
      if (group.exclusive) group.roleIds.filter((id) => !adding.includes(id) && member.roles.cache.has(id)).forEach((id) => removeSet.add(id));
      if (group.maxRoles > 0) {
        const after = group.roleIds.filter((id) => (member.roles.cache.has(id) && !removeSet.has(id)) || adding.includes(id));
        if (after.length > group.maxRoles) return { add: [], remove: [], error: `max:${group.maxRoles}:${group.name}` };
      }
    }
    return { add, remove: [...removeSet] };
  }

  private async apply(ctx: ComponentContext<ButtonInteraction<'cached'> | StringSelectMenuInteraction<'cached'>>, add: string[], remove: string[]): Promise<void> {
    const { interaction, guild, member, t } = ctx;
    const me = guild.members.me!;
    // Defence in depth: the click must come from a component that really exists on our message.
    if (interaction.message.author.id !== me.id) return;
    const panel = await this.panelForMessage(guild.id, interaction.message.id);
    const plan = await this.plan(member, panel, add, remove);
    if (plan.error) {
      const msg = plan.error === 'required' ? t('You need another role before you can pick this one.', 'Bu rolü seçmeden önce başka bir role sahip olmalısın.') : t(`You can have at most ${plan.error.split(':')[1]} roles from ${plan.error.split(':')[2]}.`, `${plan.error.split(':')[2]} grubundan en fazla ${plan.error.split(':')[1]} rol seçebilirsin.`);
      await interaction.reply({ content: `⛔ ${msg}`, flags: MessageFlags.Ephemeral });
      return;
    }
    const all = [...new Set([...plan.add, ...plan.remove])];
    const unsafe = all.map((id) => guild.roles.cache.get(id)).filter((r): r is Role => !r || !isSafeAssignableRole(me, r).ok);
    if (unsafe.length || all.some((id) => !guild.roles.cache.has(id))) {
      this.core.log.warn({ guildId: guild.id, roles: all }, 'Blocked unsafe role assignment from a panel');
      await interaction.reply({ content: t('⛔ This role can no longer be self-assigned. Staff has been notified.', '⛔ Bu rol artık kendi kendine alınamaz. Yetkililere bildirildi.'), flags: MessageFlags.Ephemeral });
      void this.logs.send(guild.id, 'security', { title: 'Blocked unsafe self-role', color: COLORS.red, description: `A role panel references a role that is privileged or above the bot: ${all.map((id) => `<@&${id}>`).join(', ')}. Fix the panel in the dashboard.` });
      return;
    }
    const toAdd = plan.add.filter((id) => !member.roles.cache.has(id));
    const toRemove = plan.remove.filter((id) => member.roles.cache.has(id));
    if (toAdd.length) await member.roles.add(toAdd, 'Self-assigned role');
    if (toRemove.length) await member.roles.remove(toRemove, 'Self-assigned role');
    const parts = [...toAdd.map((id) => `➕ <@&${id}>`), ...toRemove.map((id) => `➖ <@&${id}>`)];
    await interaction.reply({ content: parts.length ? parts.join('\n') : t('No changes.', 'Değişiklik yok.'), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (parts.length) await this.logAssignment(guild, member, toAdd, toRemove, 'self');
  }

  private async onButton(ctx: ComponentContext<ButtonInteraction<'cached'>>, mode: 't' | 'a' | 'r'): Promise<void> {
    const roleId = ctx.args[0];
    if (!roleId || !this.componentExists(ctx.interaction)) return;
    const has = ctx.member.roles.cache.has(roleId);
    const add = mode === 'a' || (mode === 't' && !has);
    await this.apply(ctx, add ? [roleId] : [], add ? [] : [roleId]);
  }

  private async onSelect(ctx: ComponentContext<StringSelectMenuInteraction<'cached'>>): Promise<void> {
    const i = ctx.interaction;
    if (!this.componentExists(i)) return;
    // Allowed values come from the message stored by Discord, never from the client payload alone.
    const component = i.message.components.flatMap((r: any) => r.components ?? []).find((c: any) => c.customId === i.customId) as { options?: { value: string }[] } | undefined;
    const allowed = new Set((component?.options ?? []).map((o) => o.value));
    const selected = i.values.filter((v) => allowed.has(v));
    const add = selected.filter((id) => !ctx.member.roles.cache.has(id));
    const remove = [...allowed].filter((id) => !selected.includes(id) && ctx.member.roles.cache.has(id));
    await this.apply(ctx, add, remove);
  }

  private componentExists(i: ButtonInteraction | StringSelectMenuInteraction): boolean {
    return i.message.components.some((row: any) => (row.components ?? []).some((c: any) => c.customId === i.customId));
  }

  async handleReaction(guild: Guild, messageId: string, emoji: { id: string | null; name: string | null }, userId: string, added: boolean): Promise<void> {
    const panel = await this.panelForMessage(guild.id, messageId);
    if (!panel || panel.kind !== 'reactions') return;
    const entry = (panel.reactions as { emoji: string; roleId: string }[]).find((r) => {
      const e = parseEmoji(r.emoji);
      return e?.id ? e.id === emoji.id : e?.name === emoji.name;
    });
    if (!entry) return;
    const member = await fetchMember(guild, userId);
    const me = guild.members.me;
    const role = guild.roles.cache.get(entry.roleId);
    if (!member || member.user.bot || !me || !role || !isSafeAssignableRole(me, role).ok) return;
    const plan = await this.plan(member, panel, added ? [role.id] : [], added ? [] : [role.id]);
    if (plan.error) return;
    if (plan.add.length) await member.roles.add(plan.add.filter((id) => !member.roles.cache.has(id)), 'Reaction role');
    if (plan.remove.length) await member.roles.remove(plan.remove.filter((id) => member.roles.cache.has(id)), 'Reaction role');
    await this.logAssignment(guild, member, plan.add, plan.remove, 'reaction');
  }

  private async logAssignment(guild: Guild, member: GuildMember, added: string[], removed: string[], via: string): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'roles');
    if (!cfg.logAssignments) return;
    await this.core.audit.record({ guildId: guild.id, actorId: member.id, actorType: 'user', source: 'component', action: 'roles.self_assign', targetType: 'user', targetId: member.id, details: { added, removed, via } });
    void this.logs.send(guild.id, 'role', {
      title: 'Role update',
      color: COLORS.blue,
      description: `<@${member.id}> (${userTag(member.user)}) via ${via}\n${[...added.map((id) => `➕ <@&${id}>`), ...removed.map((id) => `➖ <@&${id}>`)].join('\n')}`,
    });
  }

  // ── Automatic roles ─────────────────────────────────────────────────────────────────────
  async onMemberJoin(member: GuildMember): Promise<void> {
    const cfg = await this.core.configs.get(member.guild.id, 'roles');
    const verification = await this.core.configs.get(member.guild.id, 'verification');
    const gated = !member.user.bot && cfg.autoRoles.waitForVerification && verification.enabled && verification.mode === 'all';
    if (gated || member.pending) return;
    if (cfg.autoRoles.delaySeconds > 0) {
      await this.core.scheduler.schedule('role.auto', { guildId: member.guild.id, userId: member.id }, { runAt: new Date(Date.now() + cfg.autoRoles.delaySeconds * 1000), guildId: member.guild.id, uniqueKey: `autorole:${member.guild.id}:${member.id}` });
      return;
    }
    await this.applyAutoRoles(member.guild.id, member.id, false);
  }

  /** Grant automatic roles (also called after verification or when membership screening ends). */
  async applyAutoRoles(guildId: string, userId: string, _fromJob: boolean): Promise<void> {
    const guild = this.core.client.guilds.cache.get(guildId);
    const member = guild ? await fetchMember(guild, userId) : null;
    const me = guild?.members.me;
    if (!guild || !member || !me) return;
    const cfg = await this.core.configs.get(guildId, 'roles');
    const ids = member.user.bot ? cfg.autoRoles.bots : cfg.autoRoles.humans;
    const roles = ids.map((id) => guild.roles.cache.get(id)).filter((r): r is Role => Boolean(r) && isSafeAssignableRole(me, r!).ok && !member.roles.cache.has(r!.id));
    if (roles.length) await member.roles.add(roles, 'Automatic role');
  }

  // ── Temporary roles ─────────────────────────────────────────────────────────────────────
  async addTemporary(actor: Actor, target: GuildMember, role: Role, durationSeconds: number): Promise<void> {
    const expiresAt = new Date(Date.now() + durationSeconds * 1000);
    if (!target.roles.cache.has(role.id)) await target.roles.add(role, `Temporary role by ${userTag(actor.member.user)}`);
    const [row] = await this.core.db
      .insert(tempRoles)
      .values({ guildId: target.guild.id, userId: target.id, roleId: role.id, expiresAt, assignedBy: actor.member.id, reason: actor.reason ?? null })
      .returning();
    await this.core.scheduler.schedule('role.expire', { tempRoleId: row!.id }, { runAt: expiresAt, guildId: target.guild.id, uniqueKey: `temprole:${row!.id}` });
  }

  private async expireTempRole(id: number): Promise<void> {
    const [row] = await this.core.db.select().from(tempRoles).where(eq(tempRoles.id, id));
    if (!row || row.status !== 'active') return;
    const guild = this.core.client.guilds.cache.get(row.guildId);
    if (!guild) throw new Error('Guild unavailable');
    const member = await fetchMember(guild, row.userId);
    if (member?.roles.cache.has(row.roleId)) await member.roles.remove(row.roleId, 'Temporary role expired');
    await this.core.db.update(tempRoles).set({ status: 'expired' }).where(eq(tempRoles.id, id));
  }

  async activeTempRoles(guildId: string) {
    return this.core.db.select().from(tempRoles).where(and(eq(tempRoles.guildId, guildId), eq(tempRoles.status, 'active'))).orderBy(tempRoles.expiresAt);
  }

  async cancelTempRole(guild: Guild, id: number, actorId: string): Promise<void> {
    const [row] = await this.core.db.select().from(tempRoles).where(and(eq(tempRoles.guildId, guild.id), eq(tempRoles.id, id)));
    if (!row || row.status !== 'active') throw new ModerationError('Temporary role not found', 'not_found');
    await this.core.scheduler.cancel(`temprole:${id}`);
    const member = await fetchMember(guild, row.userId);
    if (member?.roles.cache.has(row.roleId)) await member.roles.remove(row.roleId, 'Temporary role removed early');
    await this.core.db.update(tempRoles).set({ status: 'removed' }).where(eq(tempRoles.id, id));
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'roles.temp_remove', targetType: 'user', targetId: row.userId, details: { roleId: row.roleId } });
  }

  /** Expired temp roles left over after downtime are removed by their jobs; this is a safety net. */
  async sweepExpired(): Promise<void> {
    const rows = await this.core.db.select({ id: tempRoles.id }).from(tempRoles).where(and(eq(tempRoles.status, 'active'), lte(tempRoles.expiresAt, new Date())));
    for (const r of rows) await this.expireTempRole(r.id).catch(() => undefined);
  }
}
