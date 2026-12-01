import { renderTemplate } from '@forge/shared';
import { AttachmentBuilder, MessageFlags, PermissionFlagsBits, type Guild, type GuildMember, type Message, type VoiceState } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, gt, sql } from 'drizzle-orm';
import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import { isSafeAssignableRole } from '../../core/permissions';
import { birthdays, memberXp, polls, seasonXp, seasons } from '../../db/schema';
import { command, d } from '../../discord/builders';
import type { InteractionRegistry } from '../../discord/registry';
import { fetchMember, memberVars, sendableChannel, tryDm } from '../../discord/utils';
import { badRequest, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { pageQuery, snowflake } from '../../http/validation';
import type { Core } from '../../types';
import { fetchImageDataUri, rankCardSvg, rasterize } from '../cards';
import type { AutoModService } from '../security/automod';
import { levelFromXp, multiplierFor } from './xp';

interface VoiceSession {
  channelId: string;
  since: number;
}

/**
 * Leveling & engagement: message XP with cooldown and anti-spam rules (no XP for flagged or
 * repeated messages), optional voice XP, rewards, rank cards, leaderboards, seasons, birthdays
 * and native Discord polls.
 */
export class LevelingService {
  private lastXp = new Map<string, { at: number; hash: string }>();
  private voice = new Map<string, VoiceSession>();
  private ticker: NodeJS.Timeout;

  constructor(
    private readonly core: Core,
    private readonly automod: AutoModService,
  ) {
    this.ticker = setInterval(() => void this.voiceTick(), 60_000);
    this.ticker.unref();
    core.scheduler.register('birthdays.daily', async () => {
      await this.birthdaySweep();
      const next = new Date();
      next.setUTCMinutes(0, 0, 0);
      next.setUTCHours(next.getUTCHours() + 1);
      await core.scheduler.schedule('birthdays.daily', {}, { runAt: next, uniqueKey: 'system:birthdays' });
    });
    core.scheduler.register<{ guildId: string; userId: string; roleId: string }>('birthdays.role_remove', async (job) => {
      const guild = core.client.guilds.cache.get(job.payload.guildId);
      const member = guild ? await fetchMember(guild, job.payload.userId) : null;
      if (member?.roles.cache.has(job.payload.roleId)) await member.roles.remove(job.payload.roleId, 'Birthday is over');
    });
    core.scheduler.register<{ pollId: number }>('poll.finish', (job) => this.finishPoll(job.payload.pollId));
  }

  async start(): Promise<void> {
    await this.core.scheduler.schedule('birthdays.daily', {}, { uniqueKey: 'system:birthdays' });
    for (const guild of this.core.client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) if (state.channelId && state.member && !state.member.user.bot) this.voice.set(`${guild.id}:${state.id}`, { channelId: state.channelId, since: Date.now() });
    }
  }

  stop(): void {
    clearInterval(this.ticker);
  }

  // ── Message XP ──────────────────────────────────────────────────────────────────────────
  async onMessage(message: Message<true>): Promise<void> {
    const member = message.member;
    if (!member || message.author.bot) return;
    const cfg = await this.core.configs.get(message.guildId, 'leveling');
    if (!cfg.enabled || cfg.noXpChannelIds.includes(message.channelId) || cfg.noXpRoleIds.some((id) => member.roles.cache.has(id))) return;
    if (message.content.trim().length < cfg.minMessageLength && message.attachments.size === 0) return;
    if (this.automod.isFlagged(message.guildId, member.id)) return;
    const key = `${message.guildId}:${member.id}`;
    const hash = createHash('sha1').update(message.content.trim().toLowerCase()).digest('base64');
    const prev = this.lastXp.get(key);
    if (prev && (Date.now() - prev.at < cfg.cooldownSeconds * 1000 || prev.hash === hash)) return;
    const multiplier = multiplierFor(cfg.multipliers, member.roles.cache.keys(), message.channelId);
    if (multiplier <= 0) return;
    this.lastXp.set(key, { at: Date.now(), hash });
    const gained = Math.round((cfg.xpMin + randomInt(Math.max(1, cfg.xpMax - cfg.xpMin + 1))) * multiplier);
    await this.award(message.guild, member, gained, { messages: 1, channelId: message.channelId });
  }

  async award(guild: Guild, member: GuildMember, gained: number, opts: { messages?: number; voiceMinutes?: number; channelId?: string | null }): Promise<void> {
    const [row] = await this.core.db
      .insert(memberXp)
      .values({ guildId: guild.id, userId: member.id, xp: gained, level: levelFromXp(gained).level, messages: opts.messages ?? 0, voiceMinutes: opts.voiceMinutes ?? 0, lastXpAt: new Date() })
      .onConflictDoUpdate({
        target: [memberXp.guildId, memberXp.userId],
        set: {
          xp: sql`${memberXp.xp} + ${gained}`,
          messages: sql`${memberXp.messages} + ${opts.messages ?? 0}`,
          voiceMinutes: sql`${memberXp.voiceMinutes} + ${opts.voiceMinutes ?? 0}`,
          lastXpAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();
    const [season] = await this.core.db.select().from(seasons).where(and(eq(seasons.guildId, guild.id), eq(seasons.status, 'active'))).limit(1);
    if (season) {
      await this.core.db
        .insert(seasonXp)
        .values({ seasonId: season.id, guildId: guild.id, userId: member.id, xp: gained })
        .onConflictDoUpdate({ target: [seasonXp.seasonId, seasonXp.userId], set: { xp: sql`${seasonXp.xp} + ${gained}` } });
    }
    const level = levelFromXp(row!.xp).level;
    if (level > row!.level) {
      await this.core.db.update(memberXp).set({ level }).where(and(eq(memberXp.guildId, guild.id), eq(memberXp.userId, member.id)));
      await this.onLevelUp(guild, member, level, opts.channelId ?? null);
    }
  }

  private async onLevelUp(guild: Guild, member: GuildMember, level: number, channelId: string | null): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'leveling');
    this.core.events.emit('level.up', { guildId: guild.id, userId: member.id, level, channelId });
    const me = guild.members.me!;
    const due = cfg.rewards.filter((r) => r.level <= level).sort((a, b) => b.level - a.level);
    const grant = cfg.stackRewards ? due : due.slice(0, 1);
    const remove = cfg.stackRewards ? [] : due.slice(1);
    for (const r of grant) {
      const role = guild.roles.cache.get(r.roleId);
      if (role && isSafeAssignableRole(me, role).ok && !member.roles.cache.has(role.id)) await member.roles.add(role, `Level ${level} reward`).catch(() => undefined);
    }
    for (const r of remove) if (member.roles.cache.has(r.roleId)) await member.roles.remove(r.roleId, 'Higher level reward').catch(() => undefined);
    if (cfg.levelUp.mode === 'off') return;
    const text = renderTemplate(cfg.levelUp.message, { ...memberVars(guild, member), level, rank: undefined, xp: undefined });
    if (cfg.levelUp.mode === 'dm') {
      await tryDm(member.user, { content: text, embeds: [], rows: [] });
      return;
    }
    const target = sendableChannel(guild, cfg.levelUp.mode === 'channel' ? cfg.levelUp.channelId : channelId);
    await target?.send({ content: text, allowedMentions: { users: [member.id] } }).catch(() => undefined);
  }

  // ── Voice activity (statistics always; XP when enabled) ─────────────────────────────────
  onVoiceState(oldState: VoiceState, newState: VoiceState): void {
    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;
    const key = `${newState.guild.id}:${member.id}`;
    if (newState.channelId) {
      const current = this.voice.get(key);
      if (!current || current.channelId !== newState.channelId) this.voice.set(key, { channelId: newState.channelId, since: Date.now() });
    } else this.voice.delete(key);
  }

  private async voiceTick(): Promise<void> {
    for (const [key, session] of this.voice) {
      const [guildId, userId] = key.split(':') as [string, string];
      const guild = this.core.client.guilds.cache.get(guildId);
      const state = guild?.voiceStates.cache.get(userId);
      if (!guild || !state?.channel || state.channelId !== session.channelId) {
        this.voice.delete(key);
        continue;
      }
      const privacy = await this.core.configs.get(guildId, 'privacy');
      if (state.channelId === guild.afkChannelId) continue;
      if (privacy.collectActivity) {
        this.core.stats.inc(guildId, 'voice.minutes', state.channelId);
        this.core.stats.userActivity(guildId, userId, { voiceMinutes: 1 });
      }
      const cfg = await this.core.configs.get(guildId, 'leveling');
      if (!cfg.enabled || !cfg.voice.enabled || !state.member) continue;
      const humans = state.channel.members.filter((m) => !m.user.bot).size;
      if (humans < cfg.voice.minMembers) continue;
      if (cfg.voice.ignoreMutedDeafened && (state.selfMute || state.selfDeaf || state.serverMute || state.serverDeaf)) continue;
      if (cfg.noXpChannelIds.includes(state.channelId) || cfg.noXpRoleIds.some((id) => state.member!.roles.cache.has(id))) continue;
      const m = multiplierFor(cfg.multipliers, state.member.roles.cache.keys(), state.channelId);
      if (m > 0) await this.award(guild, state.member, Math.round(cfg.voice.xpPerMinute * m), { voiceMinutes: 1, channelId: null }).catch(() => undefined);
    }
  }

  // ── Queries ─────────────────────────────────────────────────────────────────────────────
  async rankOf(guildId: string, userId: string) {
    const [row] = await this.core.db.select().from(memberXp).where(and(eq(memberXp.guildId, guildId), eq(memberXp.userId, userId)));
    if (!row) return null;
    const [above] = await this.core.db.select({ n: count() }).from(memberXp).where(and(eq(memberXp.guildId, guildId), gt(memberXp.xp, row.xp)));
    return { ...row, rank: (above?.n ?? 0) + 1, ...levelFromXp(row.xp) };
  }

  async leaderboard(guildId: string, page: number, pageSize: number, seasonId?: number) {
    if (seasonId) {
      const items = await this.core.db.select().from(seasonXp).where(and(eq(seasonXp.guildId, guildId), eq(seasonXp.seasonId, seasonId))).orderBy(desc(seasonXp.xp)).limit(pageSize).offset((page - 1) * pageSize);
      return items.map((r, i) => ({ rank: (page - 1) * pageSize + i + 1, userId: r.userId, xp: r.xp, level: levelFromXp(r.xp).level }));
    }
    const items = await this.core.db.select().from(memberXp).where(eq(memberXp.guildId, guildId)).orderBy(desc(memberXp.xp)).limit(pageSize).offset((page - 1) * pageSize);
    return items.map((r, i) => ({ rank: (page - 1) * pageSize + i + 1, userId: r.userId, xp: r.xp, level: r.level, messages: r.messages, voiceMinutes: r.voiceMinutes }));
  }

  async rankCard(guild: Guild, userId: string): Promise<Buffer | null> {
    const member = await fetchMember(guild, userId);
    const user = member?.user ?? (await this.core.client.users.fetch(userId).catch(() => null));
    if (!user) return null;
    const cfg = await this.core.configs.get(guild.id, 'leveling');
    const r = await this.rankOf(guild.id, userId);
    const info = levelFromXp(r?.xp ?? 0);
    return rasterize(
      rankCardSvg({
        displayName: member?.displayName ?? user.username,
        avatar: await fetchImageDataUri(this.core, user.displayAvatarURL({ extension: 'png', size: 256 })),
        level: info.level,
        rank: r?.rank ?? null,
        xpInLevel: info.xpInLevel,
        xpForLevel: info.xpForNext,
        totalXp: r?.xp ?? 0,
        accent: cfg.card.accentColor,
        color1: cfg.card.color1,
        color2: cfg.card.color2,
      }),
    );
  }

  async setXp(guild: Guild, userId: string, action: 'add' | 'remove' | 'set', amount: number, actorId: string): Promise<void> {
    const current = await this.rankOf(guild.id, userId);
    const next = Math.max(0, action === 'set' ? amount : action === 'add' ? (current?.xp ?? 0) + amount : (current?.xp ?? 0) - amount);
    await this.core.db
      .insert(memberXp)
      .values({ guildId: guild.id, userId, xp: next, level: levelFromXp(next).level })
      .onConflictDoUpdate({ target: [memberXp.guildId, memberXp.userId], set: { xp: next, level: levelFromXp(next).level, updatedAt: new Date() } });
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'leveling.xp_set', targetType: 'user', targetId: userId, details: { action, amount, from: current?.xp ?? 0, to: next } });
  }

  async resetAll(guildId: string, actorId: string): Promise<number> {
    const rows = await this.core.db.delete(memberXp).where(eq(memberXp.guildId, guildId)).returning({ userId: memberXp.userId });
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'leveling.reset_all', details: { members: rows.length } });
    return rows.length;
  }

  // ── Seasons ─────────────────────────────────────────────────────────────────────────────
  async listSeasons(guildId: string) {
    return this.core.db.select().from(seasons).where(eq(seasons.guildId, guildId)).orderBy(desc(seasons.id));
  }

  async startSeason(guildId: string, name: string, actorId: string) {
    const [active] = await this.core.db.select().from(seasons).where(and(eq(seasons.guildId, guildId), eq(seasons.status, 'active')));
    if (active) throw badRequest(`Season "${active.name}" is still running; end it first`);
    const [row] = await this.core.db.insert(seasons).values({ guildId, name }).returning();
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'leveling.season_start', targetType: 'season', targetId: String(row!.id) });
    return row!;
  }

  async endSeason(guildId: string, id: number, actorId: string) {
    const top = await this.leaderboard(guildId, 1, 25, id);
    const [row] = await this.core.db.update(seasons).set({ status: 'ended', endedAt: new Date(), leaderboard: top }).where(and(eq(seasons.guildId, guildId), eq(seasons.id, id), eq(seasons.status, 'active'))).returning();
    if (!row) throw notFound('Active season');
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'leveling.season_end', targetType: 'season', targetId: String(id) });
    return row;
  }

  // ── Birthdays ───────────────────────────────────────────────────────────────────────────
  private async birthdaySweep(): Promise<void> {
    for (const guild of this.core.client.guilds.cache.values()) {
      const cfg = await this.core.configs.get(guild.id, 'birthdays');
      if (!cfg.enabled) continue;
      const general = await this.core.configs.get(guild.id, 'general');
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: general.timezone, month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23', year: 'numeric' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
      if (Number(parts.hour) !== cfg.hour) continue;
      const month = Number(parts.month);
      const day = Number(parts.day);
      const year = Number(parts.year);
      const rows = await this.core.db.select().from(birthdays).where(and(eq(birthdays.guildId, guild.id), eq(birthdays.month, month), eq(birthdays.day, day)));
      const channel = sendableChannel(guild, cfg.channelId);
      for (const b of rows) {
        if (b.lastCelebratedYear === year) continue;
        const member = await fetchMember(guild, b.userId);
        if (!member) continue;
        await this.core.db.update(birthdays).set({ lastCelebratedYear: year }).where(and(eq(birthdays.guildId, guild.id), eq(birthdays.userId, b.userId)));
        await channel?.send({ content: renderTemplate(cfg.message, memberVars(guild, member)), allowedMentions: { users: [member.id] } }).catch(() => undefined);
        const role = cfg.roleId ? guild.roles.cache.get(cfg.roleId) : undefined;
        if (role && guild.members.me && isSafeAssignableRole(guild.members.me, role).ok) {
          await member.roles.add(role, 'Birthday').catch(() => undefined);
          await this.core.scheduler.schedule('birthdays.role_remove', { guildId: guild.id, userId: member.id, roleId: role.id }, { runAt: new Date(Date.now() + 24 * 3_600_000), guildId: guild.id });
        }
      }
    }
  }

  // ── Polls (native Discord polls) ────────────────────────────────────────────────────────
  async createPoll(guild: Guild, input: { channelId: string; question: string; answers: string[]; hours: number; multiselect: boolean }, actorId: string) {
    const channel = sendableChannel(guild, input.channelId);
    if (!channel) throw badRequest('The bot cannot post in that channel');
    const me = guild.members.me!;
    if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.SendPolls)) throw badRequest('The bot lacks the Create Polls permission in that channel');
    const message = await channel.send({ poll: { question: { text: input.question }, answers: input.answers.map((text) => ({ text })), duration: input.hours, allowMultiselect: input.multiselect } });
    const endsAt = new Date(Date.now() + input.hours * 3_600_000);
    const [row] = await this.core.db.insert(polls).values({ guildId: guild.id, channelId: channel.id, messageId: message.id, question: input.question, answers: input.answers, multiselect: input.multiselect, endsAt, createdBy: actorId }).returning();
    await this.core.scheduler.schedule('poll.finish', { pollId: row!.id }, { runAt: new Date(endsAt.getTime() + 60_000), guildId: guild.id, uniqueKey: `poll:${row!.id}` });
    return row!;
  }

  private async finishPoll(pollId: number): Promise<void> {
    const [row] = await this.core.db.select().from(polls).where(eq(polls.id, pollId));
    if (!row || row.status !== 'running') return;
    const guild = this.core.client.guilds.cache.get(row.guildId);
    const channel = guild ? sendableChannel(guild, row.channelId) : null;
    const message = channel && row.messageId ? await channel.messages.fetch(row.messageId).catch(() => null) : null;
    const results = message?.poll ? message.poll.answers.map((a) => ({ text: a.text, votes: a.voteCount })) : null;
    await this.core.db.update(polls).set({ status: 'ended', results }).where(eq(polls.id, pollId));
  }

  // ── Commands & routes ───────────────────────────────────────────────────────────────────
  registerCommands(registry: InteractionRegistry): void {
    registry.addCommand({
      data: command('rank', 'Show a rank card', 'Seviye kartını göster').addUserOption((o) => d(o.setName('user'), 'Member (default: you)', 'Üye (varsayılan: sen)')).toJSON(),
      execute: async ({ interaction, guild, t }) => {
        const cfg = await this.core.configs.get(guild.id, 'leveling');
        if (!cfg.enabled) {
          await interaction.reply({ content: t('Leveling is disabled on this server.', 'Bu sunucuda seviye sistemi kapalı.'), flags: MessageFlags.Ephemeral });
          return;
        }
        await interaction.deferReply();
        const user = interaction.options.getUser('user') ?? interaction.user;
        const png = await this.rankCard(guild, user.id);
        await interaction.editReply(png ? { files: [new AttachmentBuilder(png, { name: 'rank.png' })] } : t('No data.', 'Veri yok.'));
      },
    });
    registry.addCommand({
      data: command('leaderboard', 'Top members by XP', 'XP sıralaması').toJSON(),
      execute: async ({ interaction, guild, t }) => {
        const top = await this.leaderboard(guild.id, 1, 10);
        const lines = top.map((r) => `**#${r.rank}** <@${r.userId}> · ${t('level', 'seviye')} ${r.level} · ${r.xp.toLocaleString('en-US')} XP`);
        await interaction.reply({ embeds: [{ title: t('🏆 Leaderboard', '🏆 Sıralama'), description: lines.join('\n') || t('No XP yet.', 'Henüz XP yok.'), color: 0xd4a853 }], allowedMentions: { parse: [] } });
      },
    });
    registry.addCommand({
      data: command('xp', 'Manage member XP', 'Üye XP yönetimi', PermissionFlagsBits.ManageGuild)
        .addStringOption((o) => d(o.setName('action').setRequired(true), 'Action', 'İşlem').addChoices({ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }, { name: 'set', value: 'set' }))
        .addUserOption((o) => d(o.setName('user').setRequired(true), 'Member', 'Üye'))
        .addIntegerOption((o) => d(o.setName('amount').setRequired(true).setMinValue(0).setMaxValue(10_000_000), 'Amount', 'Miktar'))
        .toJSON(),
      policy: 'community.manage',
      execute: async ({ interaction, guild, member, t }) => {
        const user = interaction.options.getUser('user', true);
        await this.setXp(guild, user.id, interaction.options.getString('action', true) as 'add' | 'remove' | 'set', interaction.options.getInteger('amount', true), member.id);
        const r = await this.rankOf(guild.id, user.id);
        await interaction.reply({ content: t(`✅ ${user.username}: ${r?.xp ?? 0} XP (level ${r?.level ?? 0})`, `✅ ${user.username}: ${r?.xp ?? 0} XP (seviye ${r?.level ?? 0})`), flags: MessageFlags.Ephemeral });
      },
    });
    registry.addCommand({
      data: command('birthday', 'Set or remove your birthday', 'Doğum gününü ayarla veya kaldır')
        .addSubcommand((s) =>
          d(s.setName('set'), 'Save your birthday (day and month only)', 'Doğum gününü kaydet (yalnızca gün ve ay)')
            .addIntegerOption((o) => d(o.setName('day').setRequired(true).setMinValue(1).setMaxValue(31), 'Day', 'Gün'))
            .addIntegerOption((o) => d(o.setName('month').setRequired(true).setMinValue(1).setMaxValue(12), 'Month', 'Ay')),
        )
        .addSubcommand((s) => d(s.setName('remove'), 'Forget your birthday', 'Doğum gününü sil'))
        .toJSON(),
      execute: async ({ interaction, guild, member, t }) => {
        if (interaction.options.getSubcommand() === 'remove') {
          await this.core.db.delete(birthdays).where(and(eq(birthdays.guildId, guild.id), eq(birthdays.userId, member.id)));
          await interaction.reply({ content: t('🗑️ Birthday removed.', '🗑️ Doğum günü silindi.'), flags: MessageFlags.Ephemeral });
          return;
        }
        const day = interaction.options.getInteger('day', true);
        const month = interaction.options.getInteger('month', true);
        if (day > new Date(2024, month, 0).getDate()) {
          await interaction.reply({ content: t('That date does not exist.', 'Böyle bir tarih yok.'), flags: MessageFlags.Ephemeral });
          return;
        }
        await this.core.db.insert(birthdays).values({ guildId: guild.id, userId: member.id, month, day }).onConflictDoUpdate({ target: [birthdays.guildId, birthdays.userId], set: { month, day } });
        await interaction.reply({ content: t(`🎂 Saved: ${day}/${month}`, `🎂 Kaydedildi: ${day}/${month}`), flags: MessageFlags.Ephemeral });
      },
    });
    registry.addCommand({
      data: command('poll', 'Create a poll', 'Anket oluştur', PermissionFlagsBits.ManageMessages)
        .addStringOption((o) => d(o.setName('question').setRequired(true).setMaxLength(300), 'Question', 'Soru'))
        .addStringOption((o) => d(o.setName('answers').setRequired(true).setMaxLength(600), 'Answers separated by ;', 'Seçenekler (; ile ayır)'))
        .addIntegerOption((o) => d(o.setName('hours').setMinValue(1).setMaxValue(768), 'Duration in hours (default 24)', 'Süre (saat, varsayılan 24)'))
        .addBooleanOption((o) => d(o.setName('multiple'), 'Allow multiple answers', 'Birden fazla seçime izin ver'))
        .toJSON(),
      policy: 'community.manage',
      execute: async ({ interaction, guild, member, t }) => {
        const answers = interaction.options.getString('answers', true).split(';').map((a) => a.trim()).filter(Boolean).slice(0, 10);
        if (answers.length < 2 || answers.some((a) => a.length > 55)) {
          await interaction.reply({ content: t('Give 2–10 answers, each at most 55 characters.', '2–10 seçenek gir, her biri en fazla 55 karakter.'), flags: MessageFlags.Ephemeral });
          return;
        }
        await this.createPoll(guild, { channelId: interaction.channelId, question: interaction.options.getString('question', true), answers, hours: interaction.options.getInteger('hours') ?? 24, multiselect: interaction.options.getBoolean('multiple') ?? false }, member.id);
        await interaction.reply({ content: '✅', flags: MessageFlags.Ephemeral });
      },
    });
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/leveling';
    const view = { preHandler: [g.requireAuth, g.guildAccess('community.view')] };
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] };
    app.get(`${base}/leaderboard`, view, async (req) => {
      const q = pageQuery.extend({ seasonId: z.coerce.number().int().positive().optional() }).parse(req.query);
      return this.leaderboard(ctx(req).guild.id, q.page, q.pageSize, q.seasonId);
    });
    app.get(`${base}/members/:userId`, view, async (req) => {
      const { userId } = z.object({ guildId: snowflake, userId: snowflake }).parse(req.params);
      return (await this.rankOf(ctx(req).guild.id, userId)) ?? { xp: 0, level: 0, rank: null };
    });
    app.get(`${base}/rank-card/:userId`, { ...view, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      const { userId } = z.object({ guildId: snowflake, userId: snowflake }).parse(req.params);
      const png = await this.rankCard(ctx(req).guild, userId);
      if (!png) throw notFound('User');
      return reply.header('content-type', 'image/png').header('cache-control', 'private, max-age=60').send(png);
    });
    app.post(`${base}/xp`, manage, async (req) => {
      const body = z.object({ userId: snowflake, action: z.enum(['add', 'remove', 'set']), amount: z.number().int().min(0).max(10_000_000) }).parse(req.body);
      const c = ctx(req);
      await this.setXp(c.guild, body.userId, body.action, body.amount, c.userId);
      return this.rankOf(c.guild.id, body.userId);
    });
    app.post(`${base}/reset`, manage, async (req) => {
      const { confirm } = z.object({ confirm: z.literal('RESET') }).parse(req.body);
      void confirm;
      g.assertRecentAuth(req);
      const c = ctx(req);
      return { removed: await this.resetAll(c.guild.id, c.userId) };
    });
    app.get(`${base}/seasons`, view, async (req) => this.listSeasons(ctx(req).guild.id));
    app.post(`${base}/seasons`, manage, async (req) => {
      const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
      const c = ctx(req);
      return this.startSeason(c.guild.id, name, c.userId);
    });
    app.post(`${base}/seasons/:id/end`, manage, async (req) => {
      const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
      const c = ctx(req);
      return this.endSeason(c.guild.id, id, c.userId);
    });
    app.get('/api/guilds/:guildId/birthdays', view, async (req) => this.core.db.select().from(birthdays).where(eq(birthdays.guildId, ctx(req).guild.id)).orderBy(birthdays.month, birthdays.day));
    app.get('/api/guilds/:guildId/polls', view, async (req) => this.core.db.select().from(polls).where(eq(polls.guildId, ctx(req).guild.id)).orderBy(desc(polls.id)).limit(100));
    app.post('/api/guilds/:guildId/polls', manage, async (req) => {
      const body = z
        .object({ channelId: snowflake, question: z.string().trim().min(1).max(300), answers: z.array(z.string().trim().min(1).max(55)).min(2).max(10), hours: z.number().int().min(1).max(768).default(24), multiselect: z.boolean().default(false) })
        .parse(req.body);
      const c = ctx(req);
      return this.createPoll(c.guild, body, c.userId);
    });
  }
}
