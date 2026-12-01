import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  activityDaily,
  appeals,
  auditLogs,
  automationRuns,
  birthdays,
  integrationDeliveries,
  jobs,
  memberXp,
  modCases,
  seasonXp,
  securityIncidents,
  suggestionVotes,
  suggestions,
  tickets,
  verifications,
} from '../db/schema';
import { ctx, type Guards } from '../http/guards';
import { snowflake } from '../http/validation';
import type { Core } from '../types';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

/** Data minimisation: configurable retention per guild, run daily, plus per-user deletion. */
export class RetentionService {
  constructor(private readonly core: Core) {
    core.scheduler.register('system.retention', async () => {
      await this.sweep();
      await core.scheduler.schedule('system.retention', {}, { runAt: new Date(Date.now() + 24 * 3_600_000), uniqueKey: 'system:retention' });
    });
  }

  async start(): Promise<void> {
    await this.core.scheduler.schedule('system.retention', {}, { runAt: new Date(Date.now() + 10 * 60_000), uniqueKey: 'system:retention' });
  }

  async sweep(): Promise<Record<string, number>> {
    const db = this.core.db;
    const out: Record<string, number> = {};
    const count = async (name: string, p: Promise<unknown[]>) => {
      out[name] = (out[name] ?? 0) + (await p).length;
    };
    for (const guild of this.core.client.guilds.cache.values()) {
      const p = await this.core.configs.get(guild.id, 'privacy');
      const g = guild.id;
      await count('activity', db.delete(activityDaily).where(and(eq(activityDaily.guildId, g), lt(activityDaily.day, daysAgo(p.activityRetentionDays).toISOString().slice(0, 10)))).returning({ g: activityDaily.guildId }));
      if (p.caseRetentionDays > 0) await count('cases', db.delete(modCases).where(and(eq(modCases.guildId, g), lt(modCases.createdAt, daysAgo(p.caseRetentionDays)))).returning({ id: modCases.id }));
      await count('audit', db.delete(auditLogs).where(and(eq(auditLogs.guildId, g), lt(auditLogs.createdAt, daysAgo(p.auditRetentionDays)))).returning({ id: auditLogs.id }));
      await count('incidents', db.delete(securityIncidents).where(and(eq(securityIncidents.guildId, g), inArray(securityIncidents.status, ['resolved', 'false_positive']), lt(securityIncidents.createdAt, daysAgo(p.incidentRetentionDays)))).returning({ id: securityIncidents.id }));
      await count('verifications', db.delete(verifications).where(and(eq(verifications.guildId, g), lt(verifications.createdAt, daysAgo(p.verificationRetentionDays)), inArray(verifications.status, ['passed', 'rejected', 'expired', 'failed']))).returning({ id: verifications.id }));
      const oldTranscripts = await db
        .select({ id: tickets.id, key: tickets.transcriptKey })
        .from(tickets)
        .where(and(eq(tickets.guildId, g), isNotNull(tickets.transcriptKey), lt(tickets.closedAt, daysAgo(p.transcriptRetentionDays))));
      for (const t of oldTranscripts) {
        await this.core.storage.remove('transcripts', t.key!).catch(() => undefined);
        await db.update(tickets).set({ transcriptKey: null }).where(eq(tickets.id, t.id));
      }
      out.transcripts = (out.transcripts ?? 0) + oldTranscripts.length;
    }
    await count('automationRuns', db.delete(automationRuns).where(lt(automationRuns.createdAt, daysAgo(30))).returning({ id: automationRuns.id }));
    await count('jobs', db.delete(jobs).where(and(inArray(jobs.status, ['done', 'cancelled', 'failed']), lt(jobs.updatedAt, daysAgo(14)))).returning({ id: jobs.id }));
    await count('deliveries', db.delete(integrationDeliveries).where(lt(integrationDeliveries.createdAt, daysAgo(365))).returning({ id: integrationDeliveries.integrationId }));
    this.core.log.info(out, 'Retention sweep finished');
    return out;
  }

  /** Delete a member's personal data (XP, activity, birthday, votes, verification history, appeals). */
  async deleteUser(guildId: string, userId: string, actorId: string, includeCases: boolean): Promise<Record<string, number>> {
    const db = this.core.db;
    const r: Record<string, number> = {};
    r.xp = (await db.delete(memberXp).where(and(eq(memberXp.guildId, guildId), eq(memberXp.userId, userId))).returning({ u: memberXp.userId })).length;
    r.seasonXp = (await db.delete(seasonXp).where(and(eq(seasonXp.guildId, guildId), eq(seasonXp.userId, userId))).returning({ u: seasonXp.userId })).length;
    r.activity = (await db.delete(activityDaily).where(and(eq(activityDaily.guildId, guildId), eq(activityDaily.userId, userId))).returning({ u: activityDaily.userId })).length;
    r.birthday = (await db.delete(birthdays).where(and(eq(birthdays.guildId, guildId), eq(birthdays.userId, userId))).returning({ u: birthdays.userId })).length;
    r.verifications = (await db.delete(verifications).where(and(eq(verifications.guildId, guildId), eq(verifications.userId, userId))).returning({ id: verifications.id })).length;
    r.appeals = (await db.delete(appeals).where(and(eq(appeals.guildId, guildId), eq(appeals.userId, userId))).returning({ id: appeals.id })).length;
    // Votes carry no guild ID: scope them through this guild's suggestions, then fix the totals.
    const removedVotes = await db
      .delete(suggestionVotes)
      .where(and(eq(suggestionVotes.userId, userId), inArray(suggestionVotes.suggestionId, db.select({ id: suggestions.id }).from(suggestions).where(eq(suggestions.guildId, guildId)))))
      .returning({ suggestionId: suggestionVotes.suggestionId });
    for (const suggestionId of new Set(removedVotes.map((v) => v.suggestionId))) {
      const [tally] = await db
        .select({ up: sql<number>`count(*) filter (where ${suggestionVotes.value} = 1)::int`, down: sql<number>`count(*) filter (where ${suggestionVotes.value} = -1)::int` })
        .from(suggestionVotes)
        .where(eq(suggestionVotes.suggestionId, suggestionId));
      await db.update(suggestions).set({ upvotes: tally?.up ?? 0, downvotes: tally?.down ?? 0 }).where(eq(suggestions.id, suggestionId));
    }
    r.votes = removedVotes.length;
    if (includeCases) r.cases = (await db.delete(modCases).where(and(eq(modCases.guildId, guildId), eq(modCases.targetId, userId))).returning({ id: modCases.id })).length;
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'privacy.delete_user', targetType: 'user', targetId: userId, details: r });
    return r;
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    app.post('/api/guilds/:guildId/privacy/delete-user', { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('system.manage')] }, async (req) => {
      const body = z.object({ userId: snowflake, includeCases: z.boolean().default(false) }).parse(req.body);
      g.assertRecentAuth(req);
      const c = ctx(req);
      return this.deleteUser(c.guild.id, body.userId, c.userId, body.includeCases);
    });
  }
}
