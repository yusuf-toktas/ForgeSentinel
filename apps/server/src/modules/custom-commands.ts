import { messagePayloadSchema, permissionNameSchema, permissionsToBits, type MessagePayload } from '@forge/shared';
import { MessageFlags, type ChatInputCommandInteraction, type Guild, type GuildMember, type Message } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isSafeAssignableRole } from '../core/permissions';
import { customCommands } from '../db/schema';
import type { InteractionRegistry } from '../discord/registry';
import type { Translate } from '../discord/i18n';
import { buildMessage, memberVars } from '../discord/utils';
import { badRequest, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { snowflake } from '../http/validation';
import type { Core } from '../types';
import type { RoleService } from './roles/service';

type CommandRow = typeof customCommands.$inferSelect;

export const commandInputSchema = z
  .object({
    name: z.string().trim().toLowerCase().min(1).max(60),
    description: z.string().trim().max(100).default('Custom command'),
    kind: z.enum(['slash', 'text']),
    matchType: z.enum(['exact', 'starts_with', 'contains', 'word']).default('exact'),
    response: messagePayloadSchema,
    ephemeral: z.boolean().default(false),
    actions: z.array(z.object({ type: z.enum(['add_role', 'remove_role', 'toggle_role']), roleId: snowflake })).max(5).default([]),
    allowedRoleIds: z.array(snowflake).max(25).default([]),
    allowedChannelIds: z.array(snowflake).max(50).default([]),
    requiredPermissions: z.array(permissionNameSchema).max(10).default([]),
    cooldownSeconds: z.number().int().min(0).max(86400).default(0),
    cooldownScope: z.enum(['user', 'guild']).default('user'),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, c) => {
    if (v.kind === 'slash' && !/^[a-z0-9_-]{1,32}$/.test(v.name)) c.addIssue({ code: 'custom', path: ['name'], message: 'Slash command names use 1–32 lowercase letters, digits, - or _' });
  });
export type CommandInput = z.infer<typeof commandInputSchema>;

export function textMatches(content: string, trigger: string, mode: CommandInput['matchType']): boolean {
  const c = content.trim().toLowerCase();
  const t = trigger.toLowerCase();
  if (mode === 'exact') return c === t;
  if (mode === 'starts_with') return c.startsWith(t);
  if (mode === 'contains') return c.includes(t);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(c);
}

/**
 * Custom commands without code: slash commands (registered per guild) and text triggers with
 * text/embed responses, safe role actions, role/channel/permission restrictions and cooldowns.
 */
export class CustomCommandService {
  private cache = new Map<string, CommandRow[]>();
  private cooldowns = new Map<string, number>();
  private channelBudget = new Map<string, number>();

  constructor(
    private readonly core: Core,
    private readonly roles: RoleService,
  ) {}

  private async commands(guildId: string): Promise<CommandRow[]> {
    const cached = this.cache.get(guildId);
    if (cached) return cached;
    const rows = await this.core.db.select().from(customCommands).where(eq(customCommands.guildId, guildId));
    this.cache.set(guildId, rows);
    return rows;
  }

  async save(guild: Guild, input: CommandInput, actor: GuildMember, id?: number): Promise<CommandRow> {
    if (input.kind === 'slash' && this.core.registry.commands.has(input.name)) throw badRequest(`/${input.name} is a built-in command`);
    const roleIds = input.actions.map((a) => a.roleId);
    const problems = roleIds.length ? this.roles.validateRoles(guild, roleIds, actor) : [];
    if (problems.length) throw badRequest(problems.join('; '));
    const existing = await this.commands(guild.id);
    if (input.kind === 'slash' && !id && existing.filter((c) => c.kind === 'slash').length >= 100) throw badRequest('Discord allows at most 100 guild slash commands');
    const values = { ...input, guildId: guild.id, updatedAt: new Date() };
    let row: CommandRow;
    try {
      [row] = id
        ? ((await this.core.db.update(customCommands).set(values).where(and(eq(customCommands.guildId, guild.id), eq(customCommands.id, id))).returning()) as [CommandRow])
        : ((await this.core.db.insert(customCommands).values({ ...values, createdBy: actor.id }).returning()) as [CommandRow]);
    } catch (err) {
      if (String((err as Error).message).includes('custom_commands_name')) throw badRequest('A command with this name already exists');
      throw err;
    }
    if (!row) throw notFound('Command');
    this.cache.delete(guild.id);
    await this.syncSlash(guild);
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'dashboard', action: id ? 'commands.update' : 'commands.create', targetType: 'custom_command', targetId: String(row.id), details: { name: row.name, kind: row.kind } });
    return row;
  }

  async remove(guild: Guild, id: number, actorId: string): Promise<void> {
    const rows = await this.core.db.delete(customCommands).where(and(eq(customCommands.guildId, guild.id), eq(customCommands.id, id))).returning();
    if (!rows.length) throw notFound('Command');
    this.cache.delete(guild.id);
    await this.syncSlash(guild);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'commands.delete', targetType: 'custom_command', targetId: String(id) });
  }

  /** Bulk-overwrite this guild's slash commands with the enabled custom ones. */
  async syncSlash(guild: Guild): Promise<void> {
    const slash = (await this.commands(guild.id)).filter((c) => c.kind === 'slash' && c.enabled);
    const saved = await guild.commands.set(slash.map((c) => ({ name: c.name, description: c.description || 'Custom command' })));
    for (const cmd of saved.values()) {
      const row = slash.find((c) => c.name === cmd.name);
      if (row) await this.core.db.update(customCommands).set({ discordCommandId: cmd.id }).where(eq(customCommands.id, row.id));
    }
  }

  private allowed(row: CommandRow, member: GuildMember, channelId: string): string | null {
    if ((row.allowedChannelIds as string[]).length && !(row.allowedChannelIds as string[]).includes(channelId)) return 'channel';
    if ((row.allowedRoleIds as string[]).length && !(row.allowedRoleIds as string[]).some((id) => member.roles.cache.has(id))) return 'role';
    const required = permissionsToBits(row.requiredPermissions as never[]);
    if (required && !member.permissions.has(required)) return 'permission';
    if (row.cooldownSeconds > 0) {
      const key = `${row.id}:${row.cooldownScope === 'guild' ? 'g' : member.id}`;
      if (Date.now() - (this.cooldowns.get(key) ?? 0) < row.cooldownSeconds * 1000) return 'cooldown';
      this.cooldowns.set(key, Date.now());
    }
    return null;
  }

  private async runActions(row: CommandRow, member: GuildMember): Promise<void> {
    const me = member.guild.members.me!;
    for (const a of row.actions as { type: string; roleId: string }[]) {
      const role = member.guild.roles.cache.get(a.roleId);
      if (!role || !isSafeAssignableRole(me, role).ok) continue;
      const has = member.roles.cache.has(role.id);
      if (a.type === 'add_role' || (a.type === 'toggle_role' && !has)) await member.roles.add(role, `Custom command ${row.name}`).catch(() => undefined);
      else if (a.type === 'remove_role' || (a.type === 'toggle_role' && has)) await member.roles.remove(role, `Custom command ${row.name}`).catch(() => undefined);
    }
    await this.core.db.update(customCommands).set({ uses: sql`${customCommands.uses} + 1` }).where(eq(customCommands.id, row.id));
    this.core.stats.inc(member.guild.id, 'commands', `custom:${row.name}`);
  }

  /** Hooked into the interaction registry for unknown slash command names. */
  async handleSlash(interaction: ChatInputCommandInteraction, t: Translate): Promise<boolean> {
    if (!interaction.inCachedGuild()) return false;
    const row = (await this.commands(interaction.guildId)).find((c) => c.kind === 'slash' && c.enabled && c.name === interaction.commandName);
    if (!row) return false;
    const denied = this.allowed(row, interaction.member, interaction.channelId);
    if (denied) {
      const msg = { channel: t('Not available in this channel.', 'Bu kanalda kullanılamaz.'), role: t('You do not have the required role.', 'Gerekli role sahip değilsin.'), permission: t('You lack the required permission.', 'Gerekli yetkin yok.'), cooldown: t('Slow down — this command is on cooldown.', 'Yavaş — bu komut beklemede.') }[denied]!;
      await interaction.reply({ content: `⛔ ${msg}`, flags: MessageFlags.Ephemeral });
      return true;
    }
    const built = buildMessage(row.response as MessagePayload, { vars: memberVars(interaction.guild, interaction.member, null, { channel: `<#${interaction.channelId}>` }), allowedMentions: { users: [interaction.user.id] } });
    await interaction.reply({ content: built.content || undefined, embeds: built.embeds, components: built.components, allowedMentions: built.allowedMentions, ...(row.ephemeral ? { flags: MessageFlags.Ephemeral } : {}) });
    await this.runActions(row, interaction.member);
    return true;
  }

  async onMessage(message: Message<true>): Promise<boolean> {
    if (!message.member || !message.content) return false;
    const rows = (await this.commands(message.guildId)).filter((c) => c.kind === 'text' && c.enabled);
    const row = rows.find((c) => textMatches(message.content, c.name, c.matchType as CommandInput['matchType']));
    if (!row || this.allowed(row, message.member, message.channelId)) return false;
    // At most one automatic reply per channel every 2 seconds.
    if (Date.now() - (this.channelBudget.get(message.channelId) ?? 0) < 2000) return false;
    this.channelBudget.set(message.channelId, Date.now());
    await message.reply(buildMessage(row.response as MessagePayload, { vars: memberVars(message.guild, message.member, null, { channel: `<#${message.channelId}>` }), allowedMentions: { users: [message.author.id] } })).catch(() => undefined);
    await this.runActions(row, message.member);
    return true;
  }

  register(registry: InteractionRegistry): void {
    registry.dynamicCommand = (interaction, t) => this.handleSlash(interaction, t);
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/custom-commands';
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('commands.manage')] };
    const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });
    app.get(base, { preHandler: [g.requireAuth, g.guildAccess('commands.manage')] }, async (req) => this.commands(ctx(req).guild.id));
    app.post(base, manage, async (req) => {
      const c = ctx(req);
      return this.save(c.guild, commandInputSchema.parse(req.body), c.member);
    });
    app.put(`${base}/:id`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      return this.save(c.guild, commandInputSchema.parse(req.body), c.member, id);
    });
    app.delete(`${base}/:id`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      await this.remove(c.guild, id, c.userId);
      return { ok: true };
    });
  }
}
