import { formatDuration, parseDuration } from '@forge/shared';
import { ButtonStyle, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, GuildScheduledEventStatus, MessageFlags, PermissionFlagsBits, type ButtonInteraction, type Guild, type GuildMember, type GuildScheduledEvent, type PartialGuildScheduledEvent } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, notInArray } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { secureSample } from '../core/crypto';
import { giveawayEntries, giveaways, memberXp } from '../db/schema';
import { command, d } from '../discord/builders';
import { customId, type ComponentContext, type InteractionRegistry } from '../discord/registry';
import { buildMessage, COLORS, fetchMember, sendableChannel, simpleEmbed, tryDm } from '../discord/utils';
import { badRequest, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { call, snowflake } from '../http/validation';
import type { Core } from '../types';
import { ModerationError } from './moderation/service';

export type GiveawayRow = typeof giveaways.$inferSelect;
export const requirementsSchema = z.object({
  roleIds: z.array(snowflake).max(10).default([]),
  minAccountAgeDays: z.number().int().min(0).max(3650).default(0),
  minMemberDays: z.number().int().min(0).max(3650).default(0),
  minLevel: z.number().int().min(0).max(1000).default(0),
});
export type Requirements = z.infer<typeof requirementsSchema>;

export const giveawayInputSchema = z.object({
  channelId: snowflake,
  prize: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1500).optional().nullable(),
  winnerCount: z.number().int().min(1).max(50).default(1),
  durationSeconds: z.number().int().min(60).max(60 * 86400),
  requirements: requirementsSchema.prefault({}),
});

/**
 * Giveaways: join button, entry requirements, cryptographically secure winner selection
 * (crypto.randomInt), reroll, durable end time (survives restarts) and full history.
 */
export class GiveawayService {
  private editTimers = new Map<number, NodeJS.Timeout>();

  constructor(private readonly core: Core) {
    core.scheduler.register<{ giveawayId: number }>('giveaway.end', (job) => this.end(job.payload.giveawayId, null).then(() => undefined));
  }

  private embed(g: GiveawayRow, ended = false) {
    const req = requirementsSchema.parse(g.requirements);
    const lines = [
      g.description ?? '',
      '',
      ended ? `**Winners:** ${(g.winners as string[]).map((id) => `<@${id}>`).join(', ') || 'no valid entries'}` : `Ends <t:${Math.floor(g.endsAt.getTime() / 1000)}:R> · ${g.winnerCount} winner(s)`,
      `Hosted by <@${g.hostId}> · ${g.entryCount} entr${g.entryCount === 1 ? 'y' : 'ies'}`,
    ];
    const reqs = [
      req.roleIds.length ? `Role: ${req.roleIds.map((id) => `<@&${id}>`).join(' or ')}` : '',
      req.minAccountAgeDays ? `Account older than ${req.minAccountAgeDays} days` : '',
      req.minMemberDays ? `Member for ${req.minMemberDays}+ days` : '',
      req.minLevel ? `Level ${req.minLevel}+` : '',
    ].filter(Boolean);
    return { title: `🎉 ${g.prize}`, description: lines.join('\n').trim(), color: ended ? COLORS.gray : COLORS.gold, fields: reqs.length ? [{ name: 'Requirements', value: reqs.join('\n') }] : [] };
  }

  private async components(g: GiveawayRow, ended = false) {
    const cfg = await this.core.configs.get(g.guildId, 'giveaways');
    return [{ type: 1, components: [{ type: 2, style: ButtonStyle.Primary, label: cfg.buttonLabel, emoji: { name: cfg.buttonEmoji }, custom_id: customId('gw', 'join', g.id), disabled: ended }] }] as any[];
  }

  async create(guild: Guild, input: z.infer<typeof giveawayInputSchema>, hostId: string): Promise<GiveawayRow> {
    const channel = sendableChannel(guild, input.channelId);
    if (!channel) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    const endsAt = new Date(Date.now() + input.durationSeconds * 1000);
    const [row] = await this.core.db
      .insert(giveaways)
      .values({ guildId: guild.id, channelId: channel.id, prize: input.prize, description: input.description ?? null, winnerCount: input.winnerCount, endsAt, requirements: input.requirements, hostId })
      .returning();
    const message = await channel.send({ embeds: [this.embed(row!)], components: await this.components(row!), allowedMentions: { parse: [] } });
    const [updated] = await this.core.db.update(giveaways).set({ messageId: message.id }).where(eq(giveaways.id, row!.id)).returning();
    await this.core.scheduler.schedule('giveaway.end', { giveawayId: row!.id }, { runAt: endsAt, guildId: guild.id, uniqueKey: `giveaway:${row!.id}` });
    await this.core.audit.record({ guildId: guild.id, actorId: hostId, actorType: 'user', source: 'dashboard', action: 'giveaway.create', targetType: 'giveaway', targetId: String(row!.id), details: { prize: input.prize } });
    return updated!;
  }

  async eligible(member: GuildMember, req: Requirements): Promise<string | null> {
    if (member.user.bot) return 'Bots cannot enter.';
    if (req.roleIds.length && !req.roleIds.some((id) => member.roles.cache.has(id))) return 'You need one of the required roles.';
    if (req.minAccountAgeDays && Date.now() - member.user.createdTimestamp < req.minAccountAgeDays * 86_400_000) return `Your account must be older than ${req.minAccountAgeDays} days.`;
    if (req.minMemberDays && Date.now() - (member.joinedTimestamp ?? Date.now()) < req.minMemberDays * 86_400_000) return `You must be a member for ${req.minMemberDays} days.`;
    if (req.minLevel) {
      const [xp] = await this.core.db.select({ level: memberXp.level }).from(memberXp).where(and(eq(memberXp.guildId, member.guild.id), eq(memberXp.userId, member.id)));
      if ((xp?.level ?? 0) < req.minLevel) return `You need level ${req.minLevel}.`;
    }
    return null;
  }

  private async onJoin(c: ComponentContext<ButtonInteraction<'cached'>>): Promise<void> {
    const id = Number(c.args[0]);
    const [g] = await this.core.db.select().from(giveaways).where(and(eq(giveaways.guildId, c.guild.id), eq(giveaways.id, id)));
    if (!g || g.status !== 'running' || g.endsAt.getTime() < Date.now()) {
      await c.interaction.reply({ content: c.t('This giveaway has ended.', 'Bu çekiliş sona erdi.'), flags: MessageFlags.Ephemeral });
      return;
    }
    const problem = await this.eligible(c.member, requirementsSchema.parse(g.requirements));
    if (problem) {
      await c.interaction.reply({ content: `⛔ ${problem}`, flags: MessageFlags.Ephemeral });
      return;
    }
    const removed = await this.core.db.delete(giveawayEntries).where(and(eq(giveawayEntries.giveawayId, id), eq(giveawayEntries.userId, c.member.id))).returning();
    if (!removed.length) await this.core.db.insert(giveawayEntries).values({ giveawayId: id, userId: c.member.id }).onConflictDoNothing();
    const [n] = await this.core.db.select({ n: count() }).from(giveawayEntries).where(eq(giveawayEntries.giveawayId, id));
    await this.core.db.update(giveaways).set({ entryCount: n?.n ?? 0 }).where(eq(giveaways.id, id));
    this.core.stats.inc(c.guild.id, 'giveaways.entries');
    await c.interaction.reply({ content: removed.length ? c.t('You left the giveaway.', 'Çekilişten çıktın.') : c.t('🎉 You are in! Good luck.', '🎉 Katıldın! Bol şans.'), flags: MessageFlags.Ephemeral });
    this.scheduleEdit(id);
  }

  /** Debounced message update so busy giveaways do not hit edit rate limits. */
  private scheduleEdit(id: number): void {
    if (this.editTimers.has(id)) return;
    const t = setTimeout(() => {
      this.editTimers.delete(id);
      void this.refresh(id).catch(() => undefined);
    }, 5000);
    t.unref();
    this.editTimers.set(id, t);
  }

  private async refresh(id: number, ended = false): Promise<void> {
    const [g] = await this.core.db.select().from(giveaways).where(eq(giveaways.id, id));
    const guild = g ? this.core.client.guilds.cache.get(g.guildId) : null;
    const channel = guild ? sendableChannel(guild, g!.channelId) : null;
    const message = channel && g?.messageId ? await channel.messages.fetch(g.messageId).catch(() => null) : null;
    if (g && message) await message.edit({ embeds: [this.embed(g, ended)], components: await this.components(g, ended) });
  }

  /** Draw winners among valid entrants (still members, still eligible). */
  private async draw(g: GiveawayRow, guild: Guild, count: number, exclude: string[]): Promise<string[]> {
    const entries = await this.core.db
      .select({ userId: giveawayEntries.userId })
      .from(giveawayEntries)
      .where(exclude.length ? and(eq(giveawayEntries.giveawayId, g.id), notInArray(giveawayEntries.userId, exclude)) : eq(giveawayEntries.giveawayId, g.id));
    const req = requirementsSchema.parse(g.requirements);
    const valid: string[] = [];
    for (const e of entries) {
      const m = await fetchMember(guild, e.userId);
      if (m && !(await this.eligible(m, req))) valid.push(e.userId);
    }
    return secureSample(valid, count, randomInt);
  }

  async end(id: number, actorId: string | null): Promise<GiveawayRow> {
    const [g] = await this.core.db.select().from(giveaways).where(eq(giveaways.id, id));
    if (!g) throw new ModerationError('Giveaway not found', 'not_found');
    if (g.status !== 'running') return g;
    const guild = this.core.client.guilds.cache.get(g.guildId);
    if (!guild) throw new Error('Guild unavailable');
    const winners = await this.draw(g, guild, g.winnerCount, []);
    const [row] = await this.core.db.update(giveaways).set({ status: 'ended', winners, endedAt: new Date() }).where(eq(giveaways.id, id)).returning();
    await this.core.scheduler.cancel(`giveaway:${id}`);
    await this.refresh(id, true);
    await this.announce(guild, row!, winners, false);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: actorId ? 'user' : 'system', source: actorId ? 'dashboard' : 'scheduler', action: 'giveaway.end', targetType: 'giveaway', targetId: String(id), details: { winners, entries: row!.entryCount } });
    return row!;
  }

  async reroll(guild: Guild, id: number, count: number, actorId: string): Promise<string[]> {
    const [g] = await this.core.db.select().from(giveaways).where(and(eq(giveaways.guildId, guild.id), eq(giveaways.id, id)));
    if (!g || g.status !== 'ended') throw new ModerationError('Only ended giveaways can be rerolled.', 'invalid');
    const winners = await this.draw(g, guild, count, g.winners as string[]);
    await this.core.db.update(giveaways).set({ winners: [...(g.winners as string[]), ...winners] }).where(eq(giveaways.id, id));
    await this.announce(guild, g, winners, true);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'giveaway.reroll', targetType: 'giveaway', targetId: String(id), details: { winners } });
    return winners;
  }

  async cancel(guild: Guild, id: number, actorId: string): Promise<void> {
    const [g] = await this.core.db.update(giveaways).set({ status: 'cancelled', endedAt: new Date() }).where(and(eq(giveaways.guildId, guild.id), eq(giveaways.id, id), eq(giveaways.status, 'running'))).returning();
    if (!g) throw new ModerationError('Running giveaway not found', 'not_found');
    await this.core.scheduler.cancel(`giveaway:${id}`);
    await this.refresh(id, true);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'giveaway.cancel', targetType: 'giveaway', targetId: String(id) });
  }

  private async announce(guild: Guild, g: GiveawayRow, winners: string[], reroll: boolean): Promise<void> {
    const channel = sendableChannel(guild, g.channelId);
    const text = winners.length ? `🎉 ${reroll ? 'New winner(s)' : 'Congratulations'} ${winners.map((id) => `<@${id}>`).join(', ')} — you won **${g.prize}**!` : `No valid entries for **${g.prize}**.`;
    await channel?.send({ content: text, allowedMentions: { users: winners }, ...(g.messageId ? { reply: { messageReference: g.messageId, failIfNotExists: false } } : {}) }).catch(() => undefined);
    const cfg = await this.core.configs.get(guild.id, 'giveaways');
    if (cfg.dmWinners) {
      for (const id of winners) {
        const user = await this.core.client.users.fetch(id).catch(() => null);
        if (user) await tryDm(user, simpleEmbed(`🎉 ${guild.name}`, `You won **${g.prize}**! A staff member will contact you.`, COLORS.gold));
      }
    }
  }

  registerInteractions(registry: InteractionRegistry): void {
    registry.onComponent<ButtonInteraction<'cached'>>('gw', 'join', (c) => this.onJoin(c));
    registry.addCommand({
      data: command('giveaway', 'Run giveaways', 'Çekiliş yönet', PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) =>
          d(s.setName('start'), 'Start a giveaway here', 'Burada çekiliş başlat')
            .addStringOption((o) => d(o.setName('prize').setRequired(true).setMaxLength(200), 'Prize', 'Ödül'))
            .addStringOption((o) => d(o.setName('duration').setRequired(true).setMaxLength(20), 'Duration, e.g. 1d', 'Süre, örn. 1d'))
            .addIntegerOption((o) => d(o.setName('winners').setMinValue(1).setMaxValue(50), 'Number of winners', 'Kazanan sayısı')),
        )
        .addSubcommand((s) => d(s.setName('end'), 'End a giveaway now', 'Çekilişi şimdi bitir').addIntegerOption((o) => d(o.setName('id').setRequired(true).setMinValue(1), 'Giveaway ID', 'Çekiliş ID')))
        .addSubcommand((s) => d(s.setName('reroll'), 'Draw new winner(s)', 'Yeni kazanan çek').addIntegerOption((o) => d(o.setName('id').setRequired(true).setMinValue(1), 'Giveaway ID', 'Çekiliş ID')))
        .toJSON(),
      policy: 'community.manage',
      execute: async ({ interaction, guild, member, t }) => {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const sub = interaction.options.getSubcommand();
          if (sub === 'start') {
            const seconds = parseDuration(interaction.options.getString('duration', true));
            if (!seconds || seconds < 60) throw new ModerationError('Duration must be at least 1 minute (e.g. 30m, 1d).', 'invalid');
            const g = await this.create(guild, { channelId: interaction.channelId, prize: interaction.options.getString('prize', true), winnerCount: interaction.options.getInteger('winners') ?? 1, durationSeconds: seconds, requirements: requirementsSchema.parse({}) }, member.id);
            await interaction.editReply(t(`🎉 Giveaway #${g.id} started (${formatDuration(seconds)}).`, `🎉 Çekiliş #${g.id} başladı (${formatDuration(seconds)}).`));
          } else if (sub === 'end') {
            const g = await this.end(interaction.options.getInteger('id', true), member.id);
            await interaction.editReply(t(`Ended. Winners: ${(g.winners as string[]).length}`, `Bitti. Kazanan: ${(g.winners as string[]).length}`));
          } else {
            const w = await this.reroll(guild, interaction.options.getInteger('id', true), 1, member.id);
            await interaction.editReply(w.length ? `🎲 <@${w[0]}>` : t('No other valid entries.', 'Başka geçerli katılım yok.'));
          }
        } catch (err) {
          await interaction.editReply(`⛔ ${(err as Error).message}`);
        }
      },
    });
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/giveaways';
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] };
    const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });
    app.get(base, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req) => this.core.db.select().from(giveaways).where(eq(giveaways.guildId, ctx(req).guild.id)).orderBy(desc(giveaways.id)).limit(200));
    app.post(base, manage, async (req) => {
      const c = ctx(req);
      return call(() => this.create(c.guild, giveawayInputSchema.parse(req.body), c.userId));
    });
    app.post(`${base}/:id/end`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      const [row] = await this.core.db.select().from(giveaways).where(and(eq(giveaways.guildId, c.guild.id), eq(giveaways.id, id)));
      if (!row) throw notFound('Giveaway');
      return call(() => this.end(id, c.userId));
    });
    app.post(`${base}/:id/reroll`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const { count: n } = z.object({ count: z.number().int().min(1).max(10).default(1) }).parse(req.body ?? {});
      const c = ctx(req);
      return { winners: await call(() => this.reroll(c.guild, id, n, c.userId)) };
    });
    app.post(`${base}/:id/cancel`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      await call(() => this.cancel(c.guild, id, c.userId));
      return { ok: true };
    });
  }
}

/** Discord scheduled events: management, announcements and durable reminders. */
export class EventService {
  constructor(private readonly core: Core) {
    core.scheduler.register<{ guildId: string; eventId: string; minutes: number }>('event.reminder', (job) => this.remind(job.payload));
  }

  async onCreate(event: GuildScheduledEvent): Promise<void> {
    const cfg = await this.core.configs.get(event.guildId, 'events');
    await this.scheduleReminders(event);
    if (!cfg.announceOnCreate || !event.guild) return;
    const channel = sendableChannel(event.guild, cfg.announceChannelId);
    if (!channel) return;
    const start = event.scheduledStartTimestamp ? Math.floor(event.scheduledStartTimestamp / 1000) : null;
    await channel
      .send(
        buildMessage(
          {
            content: cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : '',
            embeds: [{ title: `📅 ${event.name}`, description: `${event.description ?? ''}${start ? `\n\nStarts <t:${start}:F> (<t:${start}:R>)` : ''}`.trim(), url: event.url, color: COLORS.olive, fields: [] }],
            rows: [{ components: [{ type: 'button', label: 'Event details', style: 'secondary', action: { kind: 'link', url: event.url } }] }],
          },
          { allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] } },
        ),
      )
      .catch(() => undefined);
  }

  async scheduleReminders(event: GuildScheduledEvent | PartialGuildScheduledEvent): Promise<void> {
    const cfg = await this.core.configs.get(event.guildId, 'events');
    for (const minutes of [60, 30, 15, 10, 5, 1440, ...cfg.remindersMinutes]) await this.core.scheduler.cancel(`event:${event.id}:${minutes}`);
    if (!event.scheduledStartTimestamp || event.status !== GuildScheduledEventStatus.Scheduled) return;
    for (const minutes of cfg.remindersMinutes) {
      const at = event.scheduledStartTimestamp - minutes * 60_000;
      if (at > Date.now()) await this.core.scheduler.schedule('event.reminder', { guildId: event.guildId, eventId: event.id, minutes }, { runAt: new Date(at), guildId: event.guildId, uniqueKey: `event:${event.id}:${minutes}`, replace: true });
    }
  }

  private async remind(p: { guildId: string; eventId: string; minutes: number }): Promise<void> {
    const guild = this.core.client.guilds.cache.get(p.guildId);
    if (!guild) throw new Error('Guild unavailable');
    const event = await guild.scheduledEvents.fetch(p.eventId).catch(() => null);
    if (!event || event.status !== GuildScheduledEventStatus.Scheduled) return;
    const cfg = await this.core.configs.get(p.guildId, 'events');
    const channel = sendableChannel(guild, cfg.announceChannelId);
    await channel
      ?.send({ content: `${cfg.pingRoleId ? `<@&${cfg.pingRoleId}> ` : ''}⏰ **${event.name}** starts in ${formatDuration(p.minutes * 60)} — ${event.url}`, allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] } })
      .catch(() => undefined);
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/events';
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] };
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      description: z.string().trim().max(1000).optional(),
      startAt: z.coerce.date(),
      endAt: z.coerce.date().optional(),
      location: z.string().trim().max(100).optional(),
      channelId: snowflake.optional(),
    });
    app.get(base, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req) => {
      const events = await ctx(req).guild.scheduledEvents.fetch({ withUserCount: true });
      return events.map((e) => ({ id: e.id, name: e.name, description: e.description, startAt: e.scheduledStartAt, endAt: e.scheduledEndAt, status: e.status, entityType: e.entityType, channelId: e.channelId, location: e.entityMetadata?.location ?? null, userCount: e.userCount, url: e.url }));
    });
    app.post(base, manage, async (req) => {
      const body = input.parse(req.body);
      const c = ctx(req);
      if (body.startAt.getTime() < Date.now() + 60_000) throw badRequest('Events must start in the future');
      if (!body.channelId && !body.location) throw badRequest('Give a voice/stage channel or an external location');
      if (body.location && !body.endAt) throw badRequest('External events need an end time');
      const event = await c.guild.scheduledEvents.create({
        name: body.name,
        description: body.description,
        scheduledStartTime: body.startAt,
        scheduledEndTime: body.endAt,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType: body.channelId ? (c.guild.channels.cache.get(body.channelId)?.type === 13 ? GuildScheduledEventEntityType.StageInstance : GuildScheduledEventEntityType.Voice) : GuildScheduledEventEntityType.External,
        channel: body.channelId,
        entityMetadata: body.location ? { location: body.location } : undefined,
        reason: `Dashboard: ${c.session.user.username}`,
      });
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'events.create', targetType: 'event', targetId: event.id });
      return { id: event.id, url: event.url };
    });
    app.delete(`${base}/:eventId`, manage, async (req) => {
      const { eventId } = z.object({ guildId: snowflake, eventId: snowflake }).parse(req.params);
      const c = ctx(req);
      await c.guild.scheduledEvents.delete(eventId);
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'events.delete', targetType: 'event', targetId: eventId });
      return { ok: true };
    });
  }
}
