import { and, count, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { appeals, modCases } from '../../db/schema';
import { buildMessage, COLORS, sendableChannel } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';
import { ModerationError, type ModerationService } from './service';

export type AppealRow = typeof appeals.$inferSelect;

/**
 * Ban appeals. Banned users sign in with Discord (identify scope) on the public appeal page; staff
 * review in the dashboard. Accepting an appeal unbans through the normal moderation path.
 */
export class AppealService {
  constructor(
    private readonly core: Core,
    private readonly mod: ModerationService,
    private readonly logs: LogService,
  ) {}

  async eligibility(guildId: string, userId: string) {
    const guild = this.core.client.guilds.cache.get(guildId);
    if (!guild) return { available: false as const, reason: 'unknown_server' };
    const cfg = await this.core.configs.get(guildId, 'moderation');
    if (!cfg.appeals.enabled) return { available: false as const, reason: 'disabled', guild: { id: guild.id, name: guild.name, icon: guild.iconURL() } };
    const ban = await guild.bans.fetch(userId).catch(() => null);
    const g = { id: guild.id, name: guild.name, icon: guild.iconURL() };
    if (!ban) return { available: false as const, reason: 'not_banned', guild: g };
    const [pending] = await this.core.db
      .select({ n: count() })
      .from(appeals)
      .where(and(eq(appeals.guildId, guildId), eq(appeals.userId, userId), eq(appeals.status, 'pending')));
    if ((pending?.n ?? 0) > 0) return { available: false as const, reason: 'pending', guild: g };
    if (cfg.appeals.cooldownDays > 0) {
      const since = new Date(Date.now() - cfg.appeals.cooldownDays * 86_400_000);
      const [recent] = await this.core.db
        .select({ n: count() })
        .from(appeals)
        .where(and(eq(appeals.guildId, guildId), eq(appeals.userId, userId), gte(appeals.createdAt, since)));
      if ((recent?.n ?? 0) > 0) return { available: false as const, reason: 'cooldown', guild: g, cooldownDays: cfg.appeals.cooldownDays };
    }
    const [banCase] = await this.core.db
      .select()
      .from(modCases)
      .where(and(eq(modCases.guildId, guildId), eq(modCases.targetId, userId), eq(modCases.status, 'active')))
      .orderBy(desc(modCases.id))
      .limit(1);
    return {
      available: true as const,
      guild: g,
      questions: cfg.appeals.questions,
      ban: { reason: banCase?.reason ?? ban.reason ?? null, caseNumber: banCase?.caseNumber ?? null, at: banCase?.createdAt.toISOString() ?? null },
    };
  }

  async submit(guildId: string, user: { id: string; username: string }, answers: Record<string, string>): Promise<AppealRow> {
    const status = await this.eligibility(guildId, user.id);
    if (!status.available) throw new ModerationError(`Appeal not available: ${status.reason}`, 'invalid');
    const shape: Record<string, z.ZodType> = {};
    for (const q of status.questions) {
      shape[q.id] = q.required ? z.string().trim().min(1).max(q.maxLength) : z.string().trim().max(q.maxLength).default('');
    }
    const clean = z.object(shape).strict().parse(answers) as Record<string, string>;
    const qa = status.questions.map((q) => ({ id: q.id, question: q.label, answer: clean[q.id] ?? '' }));
    const [banCase] = status.ban.caseNumber ? [await this.mod.getCase(guildId, status.ban.caseNumber)] : [null];
    const [row] = await this.core.db
      .insert(appeals)
      .values({ guildId, userId: user.id, userTag: user.username, caseId: banCase?.id ?? null, answers: qa })
      .returning();
    this.core.events.emit('appeal.updated', { guildId, appealId: row!.id, status: 'pending' });
    this.core.live.notify(guildId, { level: 'info', title: 'New ban appeal', body: user.username, link: '/moderation/appeals' }, 'appeals.view');
    const cfg = await this.core.configs.get(guildId, 'moderation');
    const embed = {
      title: `Ban appeal #${row!.id}`,
      color: COLORS.blue,
      description: `<@${user.id}> (${user.username}) submitted an appeal. Review it in the dashboard.`,
      fields: qa.map((q) => ({ name: q.question.slice(0, 256), value: (q.answer || '—').slice(0, 1024), inline: false })),
    };
    const guild = this.core.client.guilds.cache.get(guildId);
    const channel = guild ? sendableChannel(guild, cfg.appeals.notifyChannelId) : null;
    if (channel) await channel.send(buildMessage({ content: '', embeds: [{ ...embed, timestamp: true }], rows: [] })).catch(() => undefined);
    else void this.logs.send(guildId, 'mod', embed);
    return row!;
  }

  async mine(userId: string) {
    return this.core.db
      .select({ id: appeals.id, guildId: appeals.guildId, status: appeals.status, createdAt: appeals.createdAt, reviewedAt: appeals.reviewedAt, reviewNote: appeals.reviewNote })
      .from(appeals)
      .where(eq(appeals.userId, userId))
      .orderBy(desc(appeals.id))
      .limit(20);
  }

  async list(guildId: string, status?: string) {
    return this.core.db
      .select()
      .from(appeals)
      .where(and(eq(appeals.guildId, guildId), status ? eq(appeals.status, status) : undefined))
      .orderBy(desc(appeals.id))
      .limit(200);
  }

  async decide(guildId: string, appealId: number, accept: boolean, note: string | null, reviewer: import('discord.js').GuildMember): Promise<AppealRow> {
    const [appeal] = await this.core.db.select().from(appeals).where(and(eq(appeals.guildId, guildId), eq(appeals.id, appealId)));
    if (!appeal) throw new ModerationError('Appeal not found', 'not_found');
    if (appeal.status !== 'pending') throw new ModerationError('This appeal was already decided', 'invalid');
    if (accept) {
      await this.mod.unban({ guild: reviewer.guild, member: reviewer, source: 'appeal', reason: `Appeal #${appealId} accepted${note ? `: ${note}` : ''}` }, appeal.userId).catch((err) => {
        if (!(err instanceof ModerationError && err.code === 'not_found')) throw err;
      });
    }
    const [row] = await this.core.db
      .update(appeals)
      .set({ status: accept ? 'accepted' : 'rejected', reviewerId: reviewer.id, reviewNote: note, reviewedAt: new Date() })
      .where(eq(appeals.id, appealId))
      .returning();
    await this.core.audit.record({ guildId, actorId: reviewer.id, actorType: 'user', source: 'dashboard', action: `appeal.${accept ? 'accept' : 'reject'}`, targetType: 'user', targetId: appeal.userId, details: { appealId, note } });
    this.core.events.emit('appeal.updated', { guildId, appealId, status: row!.status });
    return row!;
  }
}
