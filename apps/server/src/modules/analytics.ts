import type { FastifyInstance } from 'fastify';
import { and, between, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { activityDaily, statsDaily } from '../db/schema';
import { ctx, sendCsv, type Guards } from '../http/guards';
import type { Core } from '../types';

export const METRICS = [
  'members.join',
  'members.leave',
  'members.total',
  'messages',
  'voice.minutes',
  'commands',
  'components',
  'mod.actions',
  'security.events',
  'raids',
  'automod.violations',
  'tickets.opened',
  'tickets.closed',
  'suggestions.created',
  'automation.runs',
  'integrations.events',
  'giveaways.entries',
  'verification.passed',
] as const;

const GAUGES = new Set(['members.total']);
const day = (d: Date) => d.toISOString().slice(0, 10);

const rangeQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  granularity: z.enum(['day', 'week', 'month']).default('day'),
});

function range(q: z.infer<typeof rangeQuery>) {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
  if (to.getTime() - from.getTime() > 3 * 366 * 86_400_000) throw Object.assign(new Error('Range too large (max 3 years)'), { statusCode: 400 });
  return { from: day(from), to: day(to) };
}

/** Analytics from aggregated counters only (no message contents, no per-message records). */
export class AnalyticsService {
  constructor(private readonly core: Core) {}

  async overview(guildId: string, from: string, to: string, granularity: 'day' | 'week' | 'month') {
    const bucket = sql<string>`to_char(date_trunc(${sql.raw(`'${granularity}'`)}, ${statsDaily.day}::timestamp), 'YYYY-MM-DD')`;
    const rows = await this.core.db
      .select({ bucket, metric: statsDaily.metric, sum: sql<number>`sum(${statsDaily.value})::bigint`, max: sql<number>`max(${statsDaily.value})::bigint` })
      .from(statsDaily)
      .where(and(eq(statsDaily.guildId, guildId), between(statsDaily.day, from, to)))
      .groupBy(bucket, statsDaily.metric)
      .orderBy(bucket);
    const activeBucket = sql<string>`to_char(date_trunc(${sql.raw(`'${granularity}'`)}, ${activityDaily.day}::timestamp), 'YYYY-MM-DD')`;
    const active = await this.core.db
      .select({ bucket: activeBucket, value: sql<number>`count(distinct ${activityDaily.userId})::int` })
      .from(activityDaily)
      .where(and(eq(activityDaily.guildId, guildId), between(activityDaily.day, from, to)))
      .groupBy(activeBucket)
      .orderBy(activeBucket);
    const series: Record<string, { bucket: string; value: number }[]> = {};
    const totals: Record<string, number> = {};
    for (const r of rows) {
      const value = Number(GAUGES.has(r.metric) ? r.max : r.sum);
      (series[r.metric] ??= []).push({ bucket: r.bucket, value });
      totals[r.metric] = GAUGES.has(r.metric) ? value : (totals[r.metric] ?? 0) + value;
    }
    series['active.users'] = active.map((a) => ({ bucket: a.bucket, value: a.value }));
    return { from, to, granularity, series, totals };
  }

  async top(guildId: string, metric: string, from: string, to: string, limit = 15) {
    return this.core.db
      .select({ dim: statsDaily.dim, value: sql<number>`sum(${statsDaily.value})::bigint` })
      .from(statsDaily)
      .where(and(eq(statsDaily.guildId, guildId), eq(statsDaily.metric, metric), between(statsDaily.day, from, to)))
      .groupBy(statsDaily.dim)
      .orderBy(sql`2 desc`)
      .limit(limit);
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/analytics';
    const view = { preHandler: [g.requireAuth, g.guildAccess('analytics.view')] };

    app.get(`${base}/overview`, view, async (req) => {
      const q = rangeQuery.parse(req.query);
      const { from, to } = range(q);
      return this.overview(ctx(req).guild.id, from, to, q.granularity);
    });

    app.get(`${base}/top`, view, async (req) => {
      const q = rangeQuery.extend({ metric: z.enum(['messages', 'voice.minutes', 'commands', 'mod.actions', 'security.events', 'automod.violations', 'tickets.opened']) }).parse(req.query);
      const { from, to } = range(q);
      const { guild } = ctx(req);
      const rows = await this.top(guild.id, q.metric, from, to);
      return rows.map((r) => ({ ...r, value: Number(r.value), label: guild.channels.cache.get(r.dim)?.name ?? r.dim }));
    });

    /** Current membership of self-assignable role groups ("project interest"). */
    app.get(`${base}/interest`, view, async (req) => {
      const { guild } = ctx(req);
      const cfg = await this.core.configs.get(guild.id, 'roles');
      return cfg.groups.map((group) => ({
        group: group.name,
        roles: group.roleIds.map((id) => ({ id, name: guild.roles.cache.get(id)?.name ?? id, members: guild.members.cache.filter((m) => m.roles.cache.has(id)).size })),
      }));
    });

    app.get(`${base}/export.csv`, view, async (req, reply) => {
      const q = rangeQuery.parse(req.query);
      const { from, to } = range(q);
      const data = await this.overview(ctx(req).guild.id, from, to, 'day');
      const buckets = [...new Set(Object.values(data.series).flatMap((s) => s.map((p) => p.bucket)))].sort();
      const columns = [...METRICS, 'active.users'];
      const rows: (string | number | null)[][] = [['date', ...columns]];
      for (const b of buckets) rows.push([b, ...columns.map((m) => data.series[m]?.find((p) => p.bucket === b)?.value ?? 0)]);
      return sendCsv(reply, `forge-sentinel-analytics-${from}-${to}.csv`, rows);
    });
  }
}
