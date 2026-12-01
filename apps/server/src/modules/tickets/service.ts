import type { DashboardPermission, ModuleConfig } from '@forge/shared';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  OverwriteType,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Guild,
  type GuildMember,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from 'discord.js';
import { and, avg, count, desc, eq, gte, ilike, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { nextCounter } from '../../core/counters';
import { randomToken } from '../../core/crypto';
import { systemState, ticketPanels, tickets } from '../../db/schema';
import { command, d } from '../../discord/builders';
import { customId, type ComponentContext, type InteractionRegistry } from '../../discord/registry';
import { buildMessage, COLORS, fetchMember, memberVars, sendableChannel, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';
import { ModerationError } from '../moderation/service';
import { renderTranscriptHtml, type TranscriptMessage } from './transcript';

export type TicketRow = typeof tickets.$inferSelect;
type Category = ModuleConfig<'tickets'>['categories'][number];
const P = PermissionFlagsBits;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

export const panelInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  channelId: z.string().regex(/^\d{15,21}$/),
  title: z.string().max(256).default('Support'),
  description: z.string().max(4096).default(''),
  style: z.enum(['buttons', 'select']).default('buttons'),
  categoryKeys: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).min(1).max(25),
});
export type TicketPanelInput = z.infer<typeof panelInputSchema>;

/**
 * Support tickets: private channels per request with forms, claiming, priorities, members,
 * transcripts (stored privately, served only to authorized staff), ratings, auto-close and
 * anti-spam limits.
 */
export class TicketService {
  private open = new Map<string, number>();

  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
  ) {
    core.scheduler.register<{ ticketId: number }>('ticket.delete', (job) => this.deleteChannelJob(job.payload.ticketId));
    core.scheduler.register('tickets.autoclose', async () => {
      await this.autoCloseSweep();
      await core.scheduler.schedule('tickets.autoclose', {}, { runAt: new Date(Date.now() + 15 * 60_000), uniqueKey: 'system:tickets-autoclose' });
    });
  }

  async start(): Promise<void> {
    const rows = await this.core.db.select({ id: tickets.id, channelId: tickets.channelId }).from(tickets).where(inArray(tickets.status, ['open', 'claimed', 'closed']));
    for (const r of rows) if (r.channelId) this.open.set(r.channelId, r.id);
    await this.core.scheduler.schedule('tickets.autoclose', {}, { uniqueKey: 'system:tickets-autoclose' });
  }

  // ── Panels ──────────────────────────────────────────────────────────────────────────────
  async listPanels(guildId: string) {
    return this.core.db.select().from(ticketPanels).where(eq(ticketPanels.guildId, guildId)).orderBy(desc(ticketPanels.id));
  }

  async savePanel(guild: Guild, input: TicketPanelInput, actorId: string, id?: number): Promise<{ id: number; messageId: string }> {
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const categories = input.categoryKeys.map((k) => cfg.categories.find((c) => c.key === k)).filter((c): c is Category => Boolean(c));
    if (!categories.length) throw new ModerationError('None of the selected ticket categories exist. Configure categories first.', 'invalid');
    const channel = sendableChannel(guild, input.channelId);
    if (!channel) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    const rows =
      input.style === 'select'
        ? [{ type: 1, components: [{ type: 3, custom_id: customId('ticket', 'sel'), placeholder: 'Choose a topic', options: categories.map((c) => ({ label: c.name, value: c.key, description: c.description || undefined, emoji: c.emoji ? { name: c.emoji } : undefined })) }] }]
        : chunk(categories, 5).map((group) => ({ type: 1, components: group.map((c) => ({ type: 2, style: ButtonStyle.Secondary, label: c.name.slice(0, 80), emoji: c.emoji ? { name: c.emoji } : undefined, custom_id: customId('ticket', 'open', c.key) })) }));
    const body = { embeds: [{ title: input.title, description: input.description || undefined, color: COLORS.gold }], components: rows.slice(0, 5) as any[], allowedMentions: { parse: [] as never[] } };
    const [existing] = id ? await this.core.db.select().from(ticketPanels).where(and(eq(ticketPanels.guildId, guild.id), eq(ticketPanels.id, id))) : [];
    if (id && !existing) throw new ModerationError('Panel not found', 'not_found');
    let messageId = existing?.messageId ?? null;
    if (existing?.messageId && existing.channelId === channel.id) {
      const msg = await channel.messages.fetch(existing.messageId).catch(() => null);
      if (msg) await msg.edit(body);
      else messageId = null;
    } else messageId = null;
    if (!messageId) messageId = (await channel.send(body)).id;
    const values = { name: input.name, channelId: channel.id, messageId, payload: { title: input.title, description: input.description }, style: input.style, categoryKeys: input.categoryKeys, updatedAt: new Date() };
    const [row] = existing
      ? await this.core.db.update(ticketPanels).set(values).where(eq(ticketPanels.id, existing.id)).returning()
      : await this.core.db.insert(ticketPanels).values({ ...values, guildId: guild.id }).returning();
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: existing ? 'tickets.panel_update' : 'tickets.panel_create', targetType: 'ticket_panel', targetId: String(row!.id) });
    return { id: row!.id, messageId };
  }

  async deletePanel(guild: Guild, id: number, actorId: string): Promise<void> {
    const [row] = await this.core.db.delete(ticketPanels).where(and(eq(ticketPanels.guildId, guild.id), eq(ticketPanels.id, id))).returning();
    if (!row) throw new ModerationError('Panel not found', 'not_found');
    if (row.channelId && row.messageId) await sendableChannel(guild, row.channelId)?.messages.delete(row.messageId).catch(() => undefined);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'tickets.panel_delete', targetType: 'ticket_panel', targetId: String(id) });
  }

  // ── Interactions ────────────────────────────────────────────────────────────────────────
  registerInteractions(registry: InteractionRegistry): void {
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'open', (ctx) => this.startOpen(ctx, ctx.args[0]!));
    registry.onComponent<StringSelectMenuInteraction<'cached'>>('ticket', 'sel', (ctx) => this.startOpen(ctx, ctx.interaction.values[0]!));
    registry.onComponent<ModalSubmitInteraction<'cached'>>('ticket', 'form', (ctx) => this.onForm(ctx));
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'claim', (ctx) => this.button(ctx, (t, m) => this.claim(ctx.guild, t, m)));
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'close', (ctx) => this.button(ctx, (t, m) => this.close(ctx.guild, t, m, null)));
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'reopen', (ctx) => this.button(ctx, (t, m) => this.reopen(ctx.guild, t, m)));
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'delete', (ctx) => this.button(ctx, (t, m) => this.deleteTicket(ctx.guild, t, m)));
    registry.onComponent<ButtonInteraction<'cached'>>('ticket', 'rate', (ctx) => this.onRate(ctx));

    const sub = (name: string, en: string, tr: string) => (s: any) => d(s.setName(name), en, tr);
    registry.addCommand({
      data: command('ticket', 'Manage the current support ticket', 'Bu destek talebini yönet')
        .addSubcommand((s) => sub('close', 'Close this ticket', 'Bu talebi kapat')(s).addStringOption((o: any) => d(o.setName('reason').setMaxLength(500), 'Reason', 'Sebep')))
        .addSubcommand(sub('claim', 'Claim this ticket', 'Bu talebi üstlen'))
        .addSubcommand((s) => sub('add', 'Add a member', 'Üye ekle')(s).addUserOption((o: any) => d(o.setName('user').setRequired(true), 'Member', 'Üye')))
        .addSubcommand((s) => sub('remove', 'Remove a member', 'Üyeyi çıkar')(s).addUserOption((o: any) => d(o.setName('user').setRequired(true), 'Member', 'Üye')))
        .addSubcommand((s) =>
          sub('priority', 'Set priority', 'Önceliği ayarla')(s).addStringOption((o: any) =>
            d(o.setName('level').setRequired(true), 'Priority', 'Öncelik').addChoices(...PRIORITIES.map((p) => ({ name: p, value: p }))),
          ),
        )
        .addSubcommand((s) => sub('rename', 'Rename the channel', 'Kanalı yeniden adlandır')(s).addStringOption((o: any) => d(o.setName('name').setRequired(true).setMaxLength(90), 'New name', 'Yeni ad')))
        .toJSON(),
      execute: async ({ interaction, guild, member, t }) => {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const ticketId = this.open.get(interaction.channelId);
        if (!ticketId) {
          await interaction.editReply(t('This is not a ticket channel.', 'Bu bir destek talebi kanalı değil.'));
          return;
        }
        try {
          const sub = interaction.options.getSubcommand();
          if (sub === 'close') await this.close(guild, ticketId, member, interaction.options.getString('reason'));
          if (sub === 'claim') await this.claim(guild, ticketId, member);
          if (sub === 'add') await this.setMember(guild, ticketId, member, interaction.options.getUser('user', true).id, true);
          if (sub === 'remove') await this.setMember(guild, ticketId, member, interaction.options.getUser('user', true).id, false);
          if (sub === 'priority') await this.setPriority(guild, ticketId, member, interaction.options.getString('level', true) as (typeof PRIORITIES)[number]);
          if (sub === 'rename') await this.rename(guild, ticketId, member, interaction.options.getString('name', true));
          await interaction.editReply('✅');
        } catch (err) {
          await interaction.editReply(`⛔ ${(err as Error).message}`);
        }
      },
    });
  }

  private async button(ctx: ComponentContext<ButtonInteraction<'cached'>>, fn: (ticketId: number, member: GuildMember) => Promise<unknown>): Promise<void> {
    await ctx.interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await fn(Number(ctx.args[0]), ctx.member);
      await ctx.interaction.editReply('✅');
    } catch (err) {
      await ctx.interaction.editReply(`⛔ ${(err as Error).message}`);
    }
  }

  /**
   * Members with a ticket being created right now. The limit check reads the database, but the row
   * is written only after Discord creates the channel; this guard (one process runs the bot) stops a
   * double click from opening two tickets in that window.
   */
  private readonly opening = new Set<string>();

  private async withOpenGuard(interaction: ButtonInteraction<'cached'> | StringSelectMenuInteraction<'cached'> | ModalSubmitInteraction<'cached'>, t: (en: string, tr: string) => string, fn: () => Promise<void>): Promise<void> {
    const key = `${interaction.guildId}:${interaction.user.id}`;
    if (this.opening.has(key)) {
      await interaction.reply({ content: `⏳ ${t('Your ticket is already being created.', 'Destek talebin zaten oluşturuluyor.')}`, flags: MessageFlags.Ephemeral });
      return;
    }
    this.opening.add(key);
    try {
      await fn();
    } finally {
      this.opening.delete(key);
    }
  }

  private async startOpen(ctx: ComponentContext<ButtonInteraction<'cached'> | StringSelectMenuInteraction<'cached'>>, key: string): Promise<void> {
    await this.withOpenGuard(ctx.interaction, ctx.t, () => this.startOpenGuarded(ctx, key));
  }

  private async startOpenGuarded(ctx: ComponentContext<ButtonInteraction<'cached'> | StringSelectMenuInteraction<'cached'>>, key: string): Promise<void> {
    const { interaction, guild, member, t } = ctx;
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const category = cfg.categories.find((c) => c.key === key);
    if (!cfg.enabled || !category) {
      await interaction.reply({ content: t('Tickets are not available right now.', 'Destek talepleri şu anda kullanılamıyor.'), flags: MessageFlags.Ephemeral });
      return;
    }
    const limit = await this.limitError(guild.id, member.id, cfg, t);
    if (limit) {
      await interaction.reply({ content: `⛔ ${limit}`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (category.questions.length) {
      const modal = new ModalBuilder().setCustomId(customId('ticket', 'form', category.key)).setTitle(category.name.slice(0, 45));
      for (const q of category.questions.slice(0, 5)) {
        const input = new TextInputBuilder()
          .setCustomId(q.id)
          .setLabel(q.label.slice(0, 45))
          .setStyle(q.style === 'short' ? TextInputStyle.Short : TextInputStyle.Paragraph)
          .setRequired(q.required)
          .setMaxLength(q.maxLength);
        if (q.placeholder) input.setPlaceholder(q.placeholder);
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
      }
      await interaction.showModal(modal);
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const ticket = await this.open_(guild, member, category, []);
      await interaction.editReply(t(`🎫 Your ticket: <#${ticket.channelId}>`, `🎫 Destek talebin: <#${ticket.channelId}>`));
    } catch (err) {
      await interaction.editReply(`⛔ ${(err as Error).message}`);
    }
  }

  private async onForm(ctx: ComponentContext<ModalSubmitInteraction<'cached'>>): Promise<void> {
    await this.withOpenGuard(ctx.interaction, ctx.t, () => this.onFormGuarded(ctx));
  }

  private async onFormGuarded(ctx: ComponentContext<ModalSubmitInteraction<'cached'>>): Promise<void> {
    const { interaction, guild, member, t, args } = ctx;
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const category = cfg.categories.find((c) => c.key === args[0]);
    if (!category) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const read = (id: string) => {
      try {
        return interaction.fields.getTextInputValue(id);
      } catch {
        return '';
      }
    };
    const answers = category.questions.map((q) => ({ question: q.label, answer: read(q.id).slice(0, q.maxLength) }));
    const limit = await this.limitError(guild.id, member.id, cfg, t);
    if (limit) {
      await interaction.editReply(`⛔ ${limit}`);
      return;
    }
    try {
      const ticket = await this.open_(guild, member, category, answers);
      await interaction.editReply(t(`🎫 Your ticket: <#${ticket.channelId}>`, `🎫 Destek talebin: <#${ticket.channelId}>`));
    } catch (err) {
      await interaction.editReply(`⛔ ${(err as Error).message}`);
    }
  }

  private async limitError(guildId: string, userId: string, cfg: ModuleConfig<'tickets'>, t: (en: string, tr: string) => string): Promise<string | null> {
    const [open] = await this.core.db
      .select({ n: count() })
      .from(tickets)
      .where(and(eq(tickets.guildId, guildId), eq(tickets.openerId, userId), inArray(tickets.status, ['open', 'claimed'])));
    if ((open?.n ?? 0) >= cfg.maxOpenPerUser) return t(`You already have ${open!.n} open ticket(s).`, `Zaten ${open!.n} açık talebin var.`);
    if (cfg.cooldownSeconds > 0) {
      const [last] = await this.core.db.select({ at: tickets.createdAt }).from(tickets).where(and(eq(tickets.guildId, guildId), eq(tickets.openerId, userId))).orderBy(desc(tickets.id)).limit(1);
      const wait = last ? cfg.cooldownSeconds - (Date.now() - last.at.getTime()) / 1000 : 0;
      if (wait > 0) return t(`Please wait ${Math.ceil(wait)}s before opening another ticket.`, `Yeni talep açmadan önce ${Math.ceil(wait)} sn bekle.`);
    }
    return null;
  }

  private async parentCategory(guild: Guild, category: Category): Promise<string> {
    if (category.parentChannelId && guild.channels.cache.has(category.parentChannelId)) return category.parentChannelId;
    const key = `tickets-parent:${guild.id}`;
    const [row] = await this.core.db.select().from(systemState).where(eq(systemState.key, key));
    const saved = (row?.value as { id?: string } | undefined)?.id;
    if (saved && guild.channels.cache.has(saved)) return saved;
    const me = guild.members.me!;
    const created = await guild.channels.create({
      name: '🎫 Tickets',
      type: ChannelType.GuildCategory,
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: me.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels, P.ManageMessages, P.EmbedLinks, P.AttachFiles] },
      ],
      reason: 'Ticket category',
    });
    await this.core.db.insert(systemState).values({ key, value: { id: created.id } }).onConflictDoUpdate({ target: systemState.key, set: { value: { id: created.id }, updatedAt: new Date() } });
    return created.id;
  }

  private async open_(guild: Guild, member: GuildMember, category: Category, answers: { question: string; answer: string }[]): Promise<TicketRow> {
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const number = await nextCounter(this.core.db, guild.id, 'ticket');
    const padded = String(number).padStart(4, '0');
    const name = cfg.namePattern.replace('{number}', padded).replace('{user}', member.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user').slice(0, 90);
    const parent = await this.parentCategory(guild, category);
    const me = guild.members.me!;
    const staffAllow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.ManageMessages];
    const channel = (await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent,
      topic: `Ticket #${padded} · ${category.name} · ${userTag(member.user)}`,
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: me.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels, P.ManageMessages, P.EmbedLinks, P.AttachFiles, P.ManageRoles] },
        { id: member.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] },
        ...category.staffRoleIds.filter((id) => guild.roles.cache.has(id)).map((id) => ({ id, type: OverwriteType.Role, allow: staffAllow })),
      ],
      reason: `Ticket #${padded} by ${userTag(member.user)}`,
    })) as TextChannel;
    const [row] = await this.core.db
      .insert(tickets)
      .values({ guildId: guild.id, number, categoryKey: category.key, openerId: member.id, openerTag: userTag(member.user), channelId: channel.id, answers, subject: answers[0]?.answer.slice(0, 200) ?? null })
      .returning();
    const ticket = row!;
    this.open.set(channel.id, ticket.id);
    const vars = memberVars(guild, member, null, { 'ticket.number': padded, 'ticket.category': category.name });
    const welcome = category.welcomeMessage.replace(/\{([a-zA-Z.]+)\}/g, (m, k: string) => String(vars[k] ?? m));
    await channel.send({
      content: `<@${member.id}>${category.pingStaff ? ` ${category.staffRoleIds.map((id) => `<@&${id}>`).join(' ')}` : ''}`,
      embeds: [
        {
          title: `${category.emoji ? `${category.emoji} ` : ''}${category.name} · #${padded}`,
          description: welcome,
          color: COLORS.gold,
          fields: answers.filter((a) => a.answer).map((a) => ({ name: a.question.slice(0, 256), value: a.answer.slice(0, 1024) })),
        },
      ],
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: ButtonStyle.Primary, label: 'Claim', emoji: { name: '🙋' }, custom_id: customId('ticket', 'claim', ticket.id) },
            { type: 2, style: ButtonStyle.Danger, label: 'Close', emoji: { name: '🔒' }, custom_id: customId('ticket', 'close', ticket.id) },
          ],
        },
      ] as any,
      allowedMentions: { users: [member.id], roles: category.pingStaff ? category.staffRoleIds : [] },
    });
    this.core.stats.inc(guild.id, 'tickets.opened', category.key);
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: 'open' });
    this.core.live.notify(guild.id, { level: 'info', title: `Ticket #${padded} opened`, body: `${category.name} · ${userTag(member.user)}`, link: `/community/tickets/${ticket.id}` }, 'tickets.view');
    await this.log(guild, ticket, `🎫 Opened by <@${member.id}> in <#${channel.id}>`);
    return ticket;
  }

  // ── Staff actions ───────────────────────────────────────────────────────────────────────
  async get(guildId: string, id: number): Promise<TicketRow | null> {
    const [row] = await this.core.db.select().from(tickets).where(and(eq(tickets.guildId, guildId), eq(tickets.id, id)));
    return row ?? null;
  }

  async isStaff(member: GuildMember, categoryKey: string, perms?: Set<DashboardPermission>): Promise<boolean> {
    const p = perms ?? (await this.core.permissions.resolve(member));
    if (p.has('tickets.manage')) return true;
    const cfg = await this.core.configs.get(member.guild.id, 'tickets');
    const cat = cfg.categories.find((c) => c.key === categoryKey);
    return Boolean(cat?.staffRoleIds.some((id) => member.roles.cache.has(id)));
  }

  private async requireStaff(guild: Guild, ticketId: number, member: GuildMember, allowOpener = false): Promise<TicketRow> {
    const ticket = await this.get(guild.id, ticketId);
    if (!ticket) throw new ModerationError('Ticket not found', 'not_found');
    if (allowOpener && ticket.openerId === member.id) return ticket;
    if (!(await this.isStaff(member, ticket.categoryKey))) throw new ModerationError('Only the support team for this category can do this.', 'denied');
    return ticket;
  }

  private channelOf(guild: Guild, ticket: TicketRow): TextChannel | null {
    return (ticket.channelId ? guild.channels.cache.get(ticket.channelId) : null) as TextChannel | null;
  }

  async claim(guild: Guild, ticketId: number, member: GuildMember): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, member);
    if (ticket.status === 'closed' || ticket.status === 'deleted') throw new ModerationError('This ticket is closed.', 'invalid');
    await this.core.db
      .update(tickets)
      .set({ claimedBy: member.id, status: 'claimed', firstResponseAt: ticket.firstResponseAt ?? new Date() })
      .where(eq(tickets.id, ticket.id));
    await this.channelOf(guild, ticket)?.send({ content: `🙋 <@${member.id}> claimed this ticket.`, allowedMentions: { parse: [] } });
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: 'claimed' });
  }

  async close(guild: Guild, ticketId: number, actor: GuildMember, reason: string | null): Promise<TicketRow> {
    const ticket = await this.requireStaff(guild, ticketId, actor, true);
    if (ticket.status === 'closed' || ticket.status === 'deleted') throw new ModerationError('This ticket is already closed.', 'invalid');
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const channel = this.channelOf(guild, ticket);
    let transcriptKey: string | null = null;
    let transcriptMessages = 0;
    if (channel) {
      const messages = await this.collect(channel);
      transcriptMessages = messages.length;
      const category = cfg.categories.find((c) => c.key === ticket.categoryKey);
      const html = renderTranscriptHtml(
        { guildName: guild.name, ticketNumber: ticket.number, category: category?.name ?? ticket.categoryKey, openerTag: ticket.openerTag, openedAt: ticket.createdAt.toISOString(), closedAt: new Date().toISOString(), closedBy: userTag(actor.user), reason },
        messages,
      );
      transcriptKey = `${randomToken(18)}.html`;
      await this.core.storage.write('transcripts', transcriptKey, html);
      await channel.permissionOverwrites.edit(ticket.openerId, { SendMessages: false }, { reason: 'Ticket closed' }).catch(() => undefined);
      for (const id of ticket.addedMembers as string[]) await channel.permissionOverwrites.edit(id, { SendMessages: false }).catch(() => undefined);
      await channel.setName(`closed-${String(ticket.number).padStart(4, '0')}`).catch(() => undefined);
      const rows: any[] = [
        { type: 1, components: [
          { type: 2, style: ButtonStyle.Secondary, label: 'Reopen', emoji: { name: '🔓' }, custom_id: customId('ticket', 'reopen', ticket.id) },
          { type: 2, style: ButtonStyle.Danger, label: 'Delete', emoji: { name: '🗑️' }, custom_id: customId('ticket', 'delete', ticket.id) },
        ] },
      ];
      if (cfg.ratings) {
        rows.push({ type: 1, components: [1, 2, 3, 4, 5].map((n) => ({ type: 2, style: ButtonStyle.Secondary, label: '⭐'.repeat(n), custom_id: customId('ticket', 'rate', ticket.id, n) })) });
      }
      await channel.send({
        embeds: [{ title: '🔒 Ticket closed', description: `Closed by <@${actor.id}>${reason ? `\nReason: ${reason}` : ''}${cfg.ratings ? `\n\n<@${ticket.openerId}>, how was your support? Rate it below.` : ''}`, color: COLORS.gray }],
        components: rows,
        allowedMentions: { users: [ticket.openerId] },
      });
      const transcriptChannel = sendableChannel(guild, cfg.transcriptChannelId);
      if (transcriptChannel) {
        await transcriptChannel
          .send({
            content: `📄 Transcript of ticket #${String(ticket.number).padStart(4, '0')} (${ticket.openerTag}) — ${transcriptMessages} messages`,
            files: [new AttachmentBuilder(Buffer.from(html), { name: `ticket-${ticket.number}.html` })],
            allowedMentions: { parse: [] },
          })
          .catch((err) => this.core.log.warn({ err }, 'Transcript upload failed'));
      }
      if (cfg.deleteClosedAfterHours > 0) {
        await this.core.scheduler.schedule('ticket.delete', { ticketId: ticket.id }, { runAt: new Date(Date.now() + cfg.deleteClosedAfterHours * 3_600_000), guildId: guild.id, uniqueKey: `ticket-delete:${ticket.id}` });
      }
    }
    const [row] = await this.core.db
      .update(tickets)
      .set({ status: 'closed', closedAt: new Date(), closedBy: actor.id, closeReason: reason, transcriptKey, transcriptMessages })
      .where(eq(tickets.id, ticket.id))
      .returning();
    this.core.stats.inc(guild.id, 'tickets.closed', ticket.categoryKey);
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: 'closed' });
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: actor.user.bot ? 'bot' : 'user', source: 'command', action: 'tickets.close', targetType: 'ticket', targetId: String(ticket.id), details: { reason, transcriptMessages } });
    await this.log(guild, ticket, `🔒 Closed by <@${actor.id}>${reason ? ` · ${reason}` : ''} · ${transcriptMessages} messages`);
    return row!;
  }

  private async collect(channel: TextChannel): Promise<TranscriptMessage[]> {
    const all: Message[] = [];
    let before: string | undefined;
    for (let page = 0; page < 50; page++) {
      const batch = await channel.messages.fetch({ limit: 100, before });
      all.push(...batch.values());
      if (batch.size < 100) break;
      before = batch.lastKey();
    }
    return all
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => ({
        id: m.id,
        authorId: m.author.id,
        authorName: userTag(m.author),
        bot: m.author.bot,
        at: m.createdAt.toISOString(),
        content: m.content,
        attachments: m.attachments.map((a) => ({ name: a.name, url: a.url, size: a.size })),
        embeds: m.embeds.map((e) => ({ title: e.title ?? undefined, description: e.description ?? undefined })),
      }));
  }

  async reopen(guild: Guild, ticketId: number, actor: GuildMember): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, actor);
    if (ticket.status !== 'closed') throw new ModerationError('Only closed tickets can be reopened.', 'invalid');
    const channel = this.channelOf(guild, ticket);
    if (!channel) throw new ModerationError('The ticket channel was deleted; open a new ticket instead.', 'invalid');
    await channel.permissionOverwrites.edit(ticket.openerId, { SendMessages: true }, { reason: 'Ticket reopened' });
    await channel.setName(`ticket-${String(ticket.number).padStart(4, '0')}`).catch(() => undefined);
    await this.core.scheduler.cancel(`ticket-delete:${ticket.id}`);
    await this.core.db.update(tickets).set({ status: ticket.claimedBy ? 'claimed' : 'open', closedAt: null, lastActivityAt: new Date(), warnedInactiveAt: null }).where(eq(tickets.id, ticket.id));
    await channel.send({ content: `🔓 Reopened by <@${actor.id}>`, allowedMentions: { parse: [] } });
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: 'open' });
  }

  async deleteTicket(guild: Guild, ticketId: number, actor: GuildMember): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, actor);
    if (ticket.status !== 'closed') throw new ModerationError('Close the ticket before deleting it (a transcript is saved on close).', 'invalid');
    await this.removeChannel(guild, ticket, `Deleted by ${userTag(actor.user)}`);
  }

  private async removeChannel(guild: Guild, ticket: TicketRow, reason: string): Promise<void> {
    if (ticket.channelId) {
      await guild.channels.delete(ticket.channelId, reason).catch(() => undefined);
      this.open.delete(ticket.channelId);
    }
    await this.core.db.update(tickets).set({ status: 'deleted' }).where(eq(tickets.id, ticket.id));
    await this.core.scheduler.cancel(`ticket-delete:${ticket.id}`);
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: 'deleted' });
  }

  private async deleteChannelJob(ticketId: number): Promise<void> {
    const [ticket] = await this.core.db.select().from(tickets).where(eq(tickets.id, ticketId));
    if (!ticket || ticket.status !== 'closed') return;
    const guild = this.core.client.guilds.cache.get(ticket.guildId);
    if (!guild) throw new Error('Guild unavailable');
    await this.removeChannel(guild, ticket, 'Closed ticket cleanup');
  }

  async setMember(guild: Guild, ticketId: number, actor: GuildMember, userId: string, add: boolean): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, actor);
    const channel = this.channelOf(guild, ticket);
    const target = await fetchMember(guild, userId);
    if (!channel || !target) throw new ModerationError('Channel or member not found', 'not_found');
    if (add) await channel.permissionOverwrites.edit(userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });
    else await channel.permissionOverwrites.delete(userId);
    const list = new Set(ticket.addedMembers as string[]);
    if (add) list.add(userId);
    else list.delete(userId);
    await this.core.db.update(tickets).set({ addedMembers: [...list] }).where(eq(tickets.id, ticket.id));
    await channel.send({ content: `${add ? '➕' : '➖'} <@${userId}> ${add ? 'added to' : 'removed from'} the ticket by <@${actor.id}>`, allowedMentions: { users: add ? [userId] : [] } });
  }

  async setPriority(guild: Guild, ticketId: number, actor: GuildMember, priority: (typeof PRIORITIES)[number]): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, actor);
    await this.core.db.update(tickets).set({ priority }).where(eq(tickets.id, ticket.id));
    await this.channelOf(guild, ticket)?.send({ content: `🏷️ Priority set to **${priority}** by <@${actor.id}>`, allowedMentions: { parse: [] } });
    this.core.events.emit('ticket.updated', { guildId: guild.id, ticketId: ticket.id, status: ticket.status });
  }

  async rename(guild: Guild, ticketId: number, actor: GuildMember, name: string): Promise<void> {
    const ticket = await this.requireStaff(guild, ticketId, actor);
    await this.channelOf(guild, ticket)?.setName(name.slice(0, 90));
  }

  private async onRate(ctx: ComponentContext<ButtonInteraction<'cached'>>): Promise<void> {
    const [id, value] = ctx.args.map(Number) as [number, number];
    const ticket = await this.get(ctx.guild.id, id);
    if (!ticket || ticket.openerId !== ctx.member.id) {
      await ctx.interaction.reply({ content: ctx.t('Only the person who opened the ticket can rate it.', 'Talebi yalnızca açan kişi değerlendirebilir.'), flags: MessageFlags.Ephemeral });
      return;
    }
    if (ticket.rating) {
      await ctx.interaction.reply({ content: ctx.t('You already rated this ticket. Thank you!', 'Bu talebi zaten değerlendirdin. Teşekkürler!'), flags: MessageFlags.Ephemeral });
      return;
    }
    await this.core.db.update(tickets).set({ rating: Math.max(1, Math.min(5, value)) }).where(eq(tickets.id, ticket.id));
    await ctx.interaction.reply({ content: ctx.t(`Thanks for rating ${'⭐'.repeat(value)}!`, `Değerlendirmen için teşekkürler ${'⭐'.repeat(value)}!`), flags: MessageFlags.Ephemeral });
  }

  /** Activity tracking for auto-close and first response time (no message content stored). */
  async onMessage(message: Message<true>): Promise<void> {
    const ticketId = this.open.get(message.channelId);
    if (!ticketId || message.author.bot) return;
    const ticket = await this.get(message.guildId, ticketId);
    if (!ticket) return;
    const firstResponse = !ticket.firstResponseAt && message.author.id !== ticket.openerId && message.member && (await this.isStaff(message.member, ticket.categoryKey));
    await this.core.db
      .update(tickets)
      .set({ lastActivityAt: new Date(), warnedInactiveAt: null, ...(firstResponse ? { firstResponseAt: new Date() } : {}) })
      .where(eq(tickets.id, ticketId));
  }

  async autoCloseSweep(): Promise<void> {
    const open = await this.core.db.select().from(tickets).where(inArray(tickets.status, ['open', 'claimed']));
    for (const ticket of open) {
      const guild = this.core.client.guilds.cache.get(ticket.guildId);
      if (!guild?.members.me) continue;
      const cfg = await this.core.configs.get(guild.id, 'tickets');
      if (!cfg.autoClose.enabled) continue;
      const idleHours = (Date.now() - ticket.lastActivityAt.getTime()) / 3_600_000;
      if (idleHours >= cfg.autoClose.inactiveHours) {
        await this.close(guild, ticket.id, guild.members.me, `Closed automatically after ${cfg.autoClose.inactiveHours}h without activity`).catch((err) => this.core.log.warn({ err }, 'Auto-close failed'));
      } else if (cfg.autoClose.warnHours > 0 && !ticket.warnedInactiveAt && idleHours >= cfg.autoClose.inactiveHours - cfg.autoClose.warnHours) {
        await this.channelOf(guild, ticket)?.send({ content: `⏰ <@${ticket.openerId}>, this ticket will close automatically in about ${cfg.autoClose.warnHours}h without new messages.`, allowedMentions: { users: [ticket.openerId] } }).catch(() => undefined);
        await this.core.db.update(tickets).set({ warnedInactiveAt: new Date() }).where(eq(tickets.id, ticket.id));
      }
    }
  }

  // ── Queries ─────────────────────────────────────────────────────────────────────────────
  async visibleCategories(member: GuildMember, perms: Set<DashboardPermission>): Promise<string[] | 'all'> {
    if (perms.has('tickets.manage')) return 'all';
    const cfg = await this.core.configs.get(member.guild.id, 'tickets');
    return cfg.categories.filter((c) => c.staffRoleIds.some((id) => member.roles.cache.has(id))).map((c) => c.key);
  }

  async list(guildId: string, visible: string[] | 'all', q: { page: number; pageSize: number; status?: string[]; category?: string; search?: string }) {
    if (visible !== 'all' && !visible.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const where: SQL[] = [eq(tickets.guildId, guildId)];
    if (visible !== 'all') where.push(inArray(tickets.categoryKey, visible));
    if (q.status?.length) where.push(inArray(tickets.status, q.status));
    if (q.category) where.push(eq(tickets.categoryKey, q.category));
    if (q.search) {
      const s = `%${q.search.replace(/[%_]/g, '')}%`;
      const n = Number(q.search.replace('#', ''));
      where.push(or(ilike(tickets.openerTag, s), ilike(tickets.subject, s), eq(tickets.openerId, q.search), ...(Number.isInteger(n) ? [eq(tickets.number, n)] : []))!);
    }
    const cond = and(...where);
    const [items, [total]] = await Promise.all([
      this.core.db.select().from(tickets).where(cond).orderBy(desc(tickets.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.core.db.select({ n: count() }).from(tickets).where(cond),
    ]);
    return { items, total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
  }

  async stats(guildId: string, days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const base = and(eq(tickets.guildId, guildId), gte(tickets.createdAt, since));
    const [totals] = await this.core.db
      .select({
        opened: count(),
        closed: sql<number>`count(*) filter (where ${tickets.status} in ('closed','deleted'))::int`,
        avgRating: avg(tickets.rating),
        avgFirstResponseMin: sql<number | null>`avg(extract(epoch from (${tickets.firstResponseAt} - ${tickets.createdAt})) / 60)`,
        avgResolutionMin: sql<number | null>`avg(extract(epoch from (${tickets.closedAt} - ${tickets.createdAt})) / 60)`,
      })
      .from(tickets)
      .where(base);
    const byCategory = await this.core.db.select({ category: tickets.categoryKey, n: count() }).from(tickets).where(base).groupBy(tickets.categoryKey);
    const byStaff = await this.core.db.select({ staffId: tickets.claimedBy, n: count() }).from(tickets).where(and(base, isNotNull(tickets.claimedBy))).groupBy(tickets.claimedBy);
    const [openNow] = await this.core.db.select({ n: count() }).from(tickets).where(and(eq(tickets.guildId, guildId), inArray(tickets.status, ['open', 'claimed'])));
    return { ...totals, avgRating: totals?.avgRating ? Number(totals.avgRating) : null, openNow: openNow?.n ?? 0, byCategory, byStaff };
  }

  private async log(guild: Guild, ticket: TicketRow, text: string): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'tickets');
    const channel = sendableChannel(guild, cfg.logChannelId);
    if (channel) await channel.send(buildMessage({ content: '', embeds: [{ description: `Ticket #${String(ticket.number).padStart(4, '0')} · ${text}`, color: COLORS.blue, fields: [] }], rows: [] })).catch(() => undefined);
  }
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
