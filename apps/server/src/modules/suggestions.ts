import { SUGGESTION_STATUSES, type SuggestionStatus } from '@forge/shared';
import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AnyThreadChannel,
  type ButtonInteraction,
  type ForumChannel,
  type Guild,
  type GuildMember,
  type ModalSubmitInteraction,
  type TextChannel,
} from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { nextCounter } from '../core/counters';
import { suggestions, suggestionVotes } from '../db/schema';
import { command, d } from '../discord/builders';
import { customId, type ComponentContext, type InteractionRegistry } from '../discord/registry';
import { COLORS, fetchMember, simpleEmbed, tryDm, userTag } from '../discord/utils';
import { notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { call, pageQuery, snowflake } from '../http/validation';
import type { Core } from '../types';
import { ModerationError } from './moderation/service';

export type SuggestionRow = typeof suggestions.$inferSelect;

const STATUS_STYLE: Record<SuggestionStatus, { label: string; color: number; emoji: string }> = {
  pending: { label: 'Pending', color: COLORS.gray, emoji: '🕓' },
  under_review: { label: 'Under review', color: COLORS.blue, emoji: '🔎' },
  planned: { label: 'Planned', color: 0x9b59b6, emoji: '🗓️' },
  accepted: { label: 'Accepted', color: COLORS.green, emoji: '✅' },
  rejected: { label: 'Rejected', color: COLORS.red, emoji: '⛔' },
  implemented: { label: 'Implemented', color: COLORS.gold, emoji: '🚀' },
  duplicate: { label: 'Duplicate', color: COLORS.gray, emoji: '♻️' },
};

/** Community suggestions with up/down votes, staff statuses, duplicates and forum integration. */
export class SuggestionService {
  private cooldown = new Map<string, number>();

  constructor(private readonly core: Core) {}

  private embed(s: SuggestionRow, anonymous: boolean) {
    const st = STATUS_STYLE[s.status as SuggestionStatus];
    return {
      title: `${st.emoji} Suggestion #${s.number}${s.title ? ` · ${s.title}` : ''}`.slice(0, 256),
      description: s.content.slice(0, 4000),
      color: st.color,
      fields: [
        { name: 'Status', value: st.label, inline: true },
        { name: 'Votes', value: `👍 ${s.upvotes} · 👎 ${s.downvotes}`, inline: true },
        ...(anonymous ? [] : [{ name: 'Author', value: `<@${s.authorId}>`, inline: true }]),
        ...(s.staffNote ? [{ name: 'Staff response', value: s.staffNote.slice(0, 1024), inline: false }] : []),
        ...(s.duplicateOf ? [{ name: 'Duplicate of', value: `#${s.duplicateOf}`, inline: true }] : []),
      ],
    };
  }

  private buttons(s: SuggestionRow) {
    const closed = ['rejected', 'implemented', 'duplicate'].includes(s.status);
    return [
      {
        type: 1,
        components: [
          { type: 2, style: ButtonStyle.Success, label: String(s.upvotes), emoji: { name: '👍' }, custom_id: customId('sugg', 'up', s.id), disabled: closed },
          { type: 2, style: ButtonStyle.Danger, label: String(s.downvotes), emoji: { name: '👎' }, custom_id: customId('sugg', 'down', s.id), disabled: closed },
        ],
      },
    ] as any[];
  }

  async create(guild: Guild, member: GuildMember, input: { title?: string | null; content: string }): Promise<SuggestionRow> {
    const cfg = await this.core.configs.get(guild.id, 'suggestions');
    if (!cfg.enabled || !cfg.channelId) throw new ModerationError('Suggestions are not enabled on this server.', 'invalid');
    const content = input.content.trim();
    if (content.length < cfg.minLength) throw new ModerationError(`Suggestions need at least ${cfg.minLength} characters.`, 'invalid');
    const key = `${guild.id}:${member.id}`;
    const wait = cfg.cooldownSeconds * 1000 - (Date.now() - (this.cooldown.get(key) ?? 0));
    if (wait > 0) throw new ModerationError(`Please wait ${Math.ceil(wait / 1000)}s before suggesting again.`, 'invalid');
    const channel = guild.channels.cache.get(cfg.channelId);
    if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildForum)) throw new ModerationError('The suggestions channel is missing.', 'invalid');
    this.cooldown.set(key, Date.now());
    const number = await nextCounter(this.core.db, guild.id, 'suggestion');
    const [row] = await this.core.db
      .insert(suggestions)
      .values({ guildId: guild.id, number, authorId: member.id, authorTag: userTag(member.user), title: input.title?.trim() || null, content, channelId: channel.id })
      .returning();
    let s = row!;
    const body = { embeds: [this.embed(s, cfg.anonymous)], components: this.buttons(s), allowedMentions: { parse: [] as never[] } };
    if (channel.type === ChannelType.GuildForum) {
      const forum = channel as ForumChannel;
      const pendingTag = this.tagId(forum, cfg.forumTagMap.pending);
      const thread = await forum.threads.create({ name: (s.title ?? content).slice(0, 90), message: body, appliedTags: pendingTag ? [pendingTag] : [] });
      const starter = await thread.fetchStarterMessage().catch(() => null);
      [s] = (await this.core.db.update(suggestions).set({ threadId: thread.id, messageId: starter?.id ?? null }).where(eq(suggestions.id, s.id)).returning()) as [SuggestionRow];
    } else {
      const message = await (channel as TextChannel).send(body);
      let threadId: string | null = null;
      if (cfg.createThreads) threadId = (await message.startThread({ name: `Suggestion #${number}`.slice(0, 90) }).catch(() => null))?.id ?? null;
      [s] = (await this.core.db.update(suggestions).set({ messageId: message.id, threadId }).where(eq(suggestions.id, s.id)).returning()) as [SuggestionRow];
    }
    this.core.stats.inc(guild.id, 'suggestions.created');
    return s;
  }

  /** A post created directly in a watched forum becomes a suggestion with vote buttons. */
  async onThreadCreate(thread: AnyThreadChannel, newlyCreated: boolean): Promise<void> {
    if (!newlyCreated || !thread.parentId || !thread.ownerId || thread.ownerId === this.core.client.user?.id) return;
    const cfg = await this.core.configs.get(thread.guildId, 'suggestions');
    if (!cfg.enabled || !cfg.watchedForumIds.includes(thread.parentId)) return;
    const [exists] = await this.core.db.select({ id: suggestions.id }).from(suggestions).where(eq(suggestions.threadId, thread.id));
    if (exists) return;
    const starter = await thread.fetchStarterMessage().catch(() => null);
    const owner = await fetchMember(thread.guild, thread.ownerId);
    const number = await nextCounter(this.core.db, thread.guildId, 'suggestion');
    const [row] = await this.core.db
      .insert(suggestions)
      .values({ guildId: thread.guildId, number, authorId: thread.ownerId, authorTag: owner ? userTag(owner.user) : thread.ownerId, title: thread.name.slice(0, 200), content: (starter?.content || thread.name).slice(0, 4000), channelId: thread.parentId, threadId: thread.id })
      .returning();
    const vote = await thread.send({ content: `Suggestion **#${number}** — vote below. Staff will update the status tag.`, components: this.buttons(row!), allowedMentions: { parse: [] } });
    await this.core.db.update(suggestions).set({ messageId: vote.id }).where(eq(suggestions.id, row!.id));
    this.core.stats.inc(thread.guildId, 'suggestions.created');
  }

  private tagId(forum: ForumChannel, name: string | undefined): string | null {
    if (!name) return null;
    return forum.availableTags.find((t) => t.name.toLowerCase() === name.toLowerCase())?.id ?? null;
  }

  async vote(guildId: string, id: number, userId: string, value: 1 | -1): Promise<SuggestionRow> {
    const [s] = await this.core.db.select().from(suggestions).where(and(eq(suggestions.guildId, guildId), eq(suggestions.id, id)));
    if (!s) throw new ModerationError('Suggestion not found', 'not_found');
    if (['rejected', 'implemented', 'duplicate'].includes(s.status)) throw new ModerationError('Voting is closed for this suggestion.', 'invalid');
    const [existing] = await this.core.db.select().from(suggestionVotes).where(and(eq(suggestionVotes.suggestionId, id), eq(suggestionVotes.userId, userId)));
    if (existing?.value === value) await this.core.db.delete(suggestionVotes).where(and(eq(suggestionVotes.suggestionId, id), eq(suggestionVotes.userId, userId)));
    else await this.core.db.insert(suggestionVotes).values({ suggestionId: id, userId, value }).onConflictDoUpdate({ target: [suggestionVotes.suggestionId, suggestionVotes.userId], set: { value } });
    const [tally] = await this.core.db
      .select({ up: sql<number>`count(*) filter (where ${suggestionVotes.value} = 1)::int`, down: sql<number>`count(*) filter (where ${suggestionVotes.value} = -1)::int` })
      .from(suggestionVotes)
      .where(eq(suggestionVotes.suggestionId, id));
    const [row] = await this.core.db.update(suggestions).set({ upvotes: tally?.up ?? 0, downvotes: tally?.down ?? 0, updatedAt: new Date() }).where(eq(suggestions.id, id)).returning();
    return row!;
  }

  private async refreshMessage(guild: Guild, s: SuggestionRow): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'suggestions');
    // Forum suggestions keep their message inside the post (thread); text ones in the channel.
    const parent = guild.channels.cache.get(s.channelId ?? '');
    const holderId = parent?.type === ChannelType.GuildForum ? s.threadId : s.channelId;
    const holder = holderId ? (guild.channels.cache.get(holderId) ?? (await guild.channels.fetch(holderId).catch(() => null))) : null;
    if (!holder?.isTextBased() || !s.messageId) return;
    const message = await holder.messages.fetch(s.messageId).catch(() => null);
    if (!message || message.author.id !== this.core.client.user?.id) return;
    const isWatchedPost = !message.embeds.length;
    await message.edit(isWatchedPost ? { components: this.buttons(s) } : { embeds: [this.embed(s, cfg.anonymous)], components: this.buttons(s) }).catch(() => undefined);
  }

  async setStatus(guild: Guild, id: number, status: SuggestionStatus, note: string | null, actor: GuildMember, duplicateOf?: number | null): Promise<SuggestionRow> {
    const [row] = await this.core.db
      .update(suggestions)
      .set({ status, staffNote: note, reviewedBy: actor.id, duplicateOf: status === 'duplicate' ? (duplicateOf ?? null) : null, updatedAt: new Date() })
      .where(and(eq(suggestions.guildId, guild.id), eq(suggestions.id, id)))
      .returning();
    if (!row) throw new ModerationError('Suggestion not found', 'not_found');
    await this.refreshMessage(guild, row);
    const cfg = await this.core.configs.get(guild.id, 'suggestions');
    if (row.threadId) {
      const thread = (await guild.channels.fetch(row.threadId).catch(() => null)) as AnyThreadChannel | null;
      const forum = thread?.parent?.type === ChannelType.GuildForum ? (thread.parent as ForumChannel) : null;
      if (thread && forum) {
        const statusTags = new Set(Object.values(cfg.forumTagMap).map((n) => this.tagId(forum, n)).filter(Boolean) as string[]);
        const wanted = this.tagId(forum, cfg.forumTagMap[status]);
        const tags = [...thread.appliedTags.filter((t) => !statusTags.has(t)), ...(wanted ? [wanted] : [])].slice(0, 5);
        await thread.setAppliedTags(tags).catch((err) => this.core.log.warn({ err }, 'Could not update forum tags'));
      }
      if (thread && (status === 'duplicate' || status === 'rejected')) await thread.setLocked(true).catch(() => undefined);
    }
    if (cfg.dmAuthorOnUpdate) {
      const author = await this.core.client.users.fetch(row.authorId).catch(() => null);
      if (author) await tryDm(author, simpleEmbed(`${guild.name}: suggestion #${row.number}`, `Status: **${STATUS_STYLE[status].label}**${note ? `\n${note}` : ''}`, STATUS_STYLE[status].color));
    }
    this.core.events.emit('suggestion.status', { guildId: guild.id, suggestionId: id, status });
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'dashboard', action: 'suggestions.status', targetType: 'suggestion', targetId: String(id), details: { status, note, duplicateOf } });
    return row;
  }

  registerInteractions(registry: InteractionRegistry): void {
    const voteHandler = (value: 1 | -1) => async (c: ComponentContext<ButtonInteraction<'cached'>>) => {
      try {
        const s = await this.vote(c.guild.id, Number(c.args[0]), c.member.id, value);
        await c.interaction.update({ components: this.buttons(s) });
        if (c.interaction.message.embeds.length) await this.refreshMessage(c.guild, s);
      } catch (err) {
        await c.interaction.reply({ content: `⛔ ${(err as Error).message}`, flags: MessageFlags.Ephemeral });
      }
    };
    registry.onComponent<ButtonInteraction<'cached'>>('sugg', 'up', voteHandler(1));
    registry.onComponent<ButtonInteraction<'cached'>>('sugg', 'down', voteHandler(-1));
    registry.onComponent<ButtonInteraction<'cached'>>('sugg', 'new', async (c) => {
      const modal = new ModalBuilder().setCustomId(customId('sugg', 'form')).setTitle(c.t('New suggestion', 'Yeni öneri'));
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('title').setLabel(c.t('Short title', 'Kısa başlık')).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)),
        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('content').setLabel(c.t('Your idea', 'Fikrin')).setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(2000)),
      );
      await c.interaction.showModal(modal);
    });
    registry.onComponent<ModalSubmitInteraction<'cached'>>('sugg', 'form', async (c) => {
      await c.interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const s = await this.create(c.guild, c.member, { title: c.interaction.fields.getTextInputValue('title'), content: c.interaction.fields.getTextInputValue('content') });
        await c.interaction.editReply(c.t(`💡 Suggestion #${s.number} posted.`, `💡 Öneri #${s.number} paylaşıldı.`));
      } catch (err) {
        await c.interaction.editReply(`⛔ ${(err as Error).message}`);
      }
    });
    registry.addCommand({
      data: command('suggest', 'Suggest an idea', 'Bir fikir öner')
        .addStringOption((o) => d(o.setName('idea').setRequired(true).setMaxLength(2000), 'Your suggestion', 'Önerin'))
        .addStringOption((o) => d(o.setName('title').setMaxLength(100), 'Short title', 'Kısa başlık'))
        .toJSON(),
      execute: async ({ interaction, guild, member, t }) => {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const s = await this.create(guild, member, { title: interaction.options.getString('title'), content: interaction.options.getString('idea', true) });
          await interaction.editReply(t(`💡 Suggestion #${s.number} posted.`, `💡 Öneri #${s.number} paylaşıldı.`));
        } catch (err) {
          await interaction.editReply(`⛔ ${(err as Error).message}`);
        }
      },
    });
    registry.addCommand({
      data: command('suggestion', 'Update a suggestion status (staff)', 'Öneri durumunu güncelle (yetkili)')
        .addIntegerOption((o) => d(o.setName('number').setRequired(true).setMinValue(1), 'Suggestion number', 'Öneri numarası'))
        .addStringOption((o) => d(o.setName('status').setRequired(true), 'New status', 'Yeni durum').addChoices(...SUGGESTION_STATUSES.map((s) => ({ name: STATUS_STYLE[s].label, value: s }))))
        .addStringOption((o) => d(o.setName('note').setMaxLength(1000), 'Staff response', 'Yetkili yanıtı'))
        .toJSON(),
      policy: 'suggestions.manage',
      execute: async ({ interaction, guild, member, t }) => {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const [s] = await this.core.db.select().from(suggestions).where(and(eq(suggestions.guildId, guild.id), eq(suggestions.number, interaction.options.getInteger('number', true))));
        if (!s) {
          await interaction.editReply(t('Suggestion not found.', 'Öneri bulunamadı.'));
          return;
        }
        await this.setStatus(guild, s.id, interaction.options.getString('status', true) as SuggestionStatus, interaction.options.getString('note'), member);
        await interaction.editReply('✅');
      },
    });
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/suggestions';
    app.get(base, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req) => {
      const q = pageQuery.extend({ status: z.string().max(100).optional(), q: z.string().max(100).optional(), sort: z.enum(['new', 'top']).default('new') }).parse(req.query);
      const guildId = ctx(req).guild.id;
      const where: SQL[] = [eq(suggestions.guildId, guildId)];
      if (q.status) where.push(inArray(suggestions.status, q.status.split(',')));
      if (q.q) {
        const s = `%${q.q.replace(/[%_]/g, '')}%`;
        where.push(or(ilike(suggestions.content, s), ilike(suggestions.title, s), ilike(suggestions.authorTag, s))!);
      }
      const cond = and(...where);
      const order = q.sort === 'top' ? desc(sql`${suggestions.upvotes} - ${suggestions.downvotes}`) : desc(suggestions.id);
      const [items, [total]] = await Promise.all([
        this.core.db.select().from(suggestions).where(cond).orderBy(order).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
        this.core.db.select({ n: count() }).from(suggestions).where(cond),
      ]);
      return { items, total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
    });
    app.get(`${base}/stats`, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req) => {
      const guildId = ctx(req).guild.id;
      const byStatus = await this.core.db.select({ status: suggestions.status, n: count() }).from(suggestions).where(eq(suggestions.guildId, guildId)).groupBy(suggestions.status);
      const top = await this.core.db.select().from(suggestions).where(eq(suggestions.guildId, guildId)).orderBy(desc(sql`${suggestions.upvotes} - ${suggestions.downvotes}`)).limit(5);
      return { byStatus, top };
    });
    app.patch(`${base}/:id`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('suggestions.manage')] }, async (req) => {
      const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
      const body = z.object({ status: z.enum(SUGGESTION_STATUSES), note: z.string().trim().max(1000).nullable().optional(), duplicateOf: z.number().int().positive().nullable().optional() }).parse(req.body);
      const c = ctx(req);
      const [exists] = await this.core.db.select({ id: suggestions.id }).from(suggestions).where(and(eq(suggestions.guildId, c.guild.id), eq(suggestions.id, id)));
      if (!exists) throw notFound('Suggestion');
      return call(() => this.setStatus(c.guild, id, body.status, body.note ?? null, c.member, body.duplicateOf));
    });
  }
}
