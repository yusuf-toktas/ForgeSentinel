import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { describeConfig } from '../config';
import { backups, integrations, jobs, securityIncidents } from '../db/schema';
import { ctx, type Guards } from '../http/guards';
import { errorStats } from '../logger';
import type { Core } from '../types';
import type { ScamFeeds } from './security/antiscam';
import pkg from '../../package.json' with { type: 'json' };

interface RateLimitEvent {
  at: number;
  route: string;
  global: boolean;
  retryAfter: number;
}

/**
 * System health: process and host metrics, Discord gateway/API latency, database, job queue,
 * rate limits, errors, integrations, backups. Process-wide numbers are shared by all guilds;
 * guild-specific numbers are filtered by guild.
 */
export class HealthService {
  private rateLimits: RateLimitEvent[] = [];
  private cpu = { last: process.cpuUsage(), at: performance.now(), percent: 0 };
  private timer: NodeJS.Timeout;

  constructor(
    private readonly core: Core,
    private readonly feeds: ScamFeeds,
  ) {
    core.client.rest.on('rateLimited', (info) => {
      this.rateLimits.push({ at: Date.now(), route: info.route, global: info.global, retryAfter: info.retryAfter });
      if (this.rateLimits.length > 500) this.rateLimits.splice(0, this.rateLimits.length - 500);
    });
    this.timer = setInterval(() => this.sampleCpu(), 10_000);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private sampleCpu(): void {
    const now = performance.now();
    const usage = process.cpuUsage(this.cpu.last);
    const elapsedMicros = (now - this.cpu.at) * 1000;
    this.cpu = { last: process.cpuUsage(), at: now, percent: elapsedMicros > 0 ? Math.round(((usage.user + usage.system) / elapsedMicros) * 1000) / 10 : 0 };
  }

  async report(guildId: string) {
    const c = this.core;
    const mem = process.memoryUsage();
    const dbMs = await c.database.ping().catch(() => null);
    const dbSize = await c.db.execute(sql`select pg_database_size(current_database()) as size`).then((r: any) => Number((r.rows ?? r)[0]?.size ?? 0), () => null);
    const disk = await c.storage.disk().catch(() => null);
    const jobStats = await c.scheduler.stats();
    const recentFailures = await c.db
      .select({ id: jobs.id, type: jobs.type, lastError: jobs.lastError, updatedAt: jobs.updatedAt })
      .from(jobs)
      .where(and(eq(jobs.status, 'failed'), gte(jobs.updatedAt, new Date(Date.now() - 7 * 86_400_000))))
      .orderBy(desc(jobs.updatedAt))
      .limit(10);
    const integ = await c.db
      .select({ id: integrations.id, repo: integrations.repo, enabled: integrations.enabled, lastEventAt: integrations.lastEventAt, lastCheckedAt: integrations.lastCheckedAt, lastError: integrations.lastError })
      .from(integrations)
      .where(eq(integrations.guildId, guildId));
    const [lastBackup] = await c.db.select({ id: backups.id, kind: backups.kind, createdAt: backups.createdAt, verifiedAt: backups.verifiedAt }).from(backups).where(eq(backups.guildId, guildId)).orderBy(desc(backups.id)).limit(1);
    const [openIncidents] = await c.db.select({ n: sql<number>`count(*)::int` }).from(securityIncidents).where(and(eq(securityIncidents.guildId, guildId), inArray(securityIncidents.status, ['open', 'acknowledged'])));
    let hostBackup: unknown = null;
    if (c.config.BACKUP_STATUS_FILE) hostBackup = await readFile(c.config.BACKUP_STATUS_FILE, 'utf8').then((t) => JSON.parse(t), () => ({ error: 'status file not readable' }));
    const hourAgo = Date.now() - 3_600_000;
    const shard = c.client.ws.shards.first();
    return {
      version: pkg.version,
      node: process.version,
      bot: c.live.botStatus(),
      gateway: { ping: c.client.ws.ping >= 0 ? Math.round(c.client.ws.ping) : null, status: shard?.status ?? null, shards: c.client.ws.shards.size },
      process: {
        startedAt: c.startedAt.toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        cpuPercent: this.cpu.percent,
        pid: process.pid,
      },
      host: { loadAverage: os.loadavg(), totalMemBytes: os.totalmem(), freeMemBytes: os.freemem(), cpus: os.cpus().length, platform: `${os.type()} ${os.release()}` },
      disk,
      database: { pingMs: dbMs, sizeBytes: dbSize, pool: c.database.poolStats() },
      jobs: { byStatus: jobStats, recentFailures, lastPollAt: c.scheduler.lastPollAt, counters: c.scheduler.counters },
      rateLimits: { lastHour: this.rateLimits.filter((r) => r.at > hourAgo).length, recent: this.rateLimits.slice(-10).reverse() },
      errors: { total: errorStats.errors, lastErrorAt: errorStats.lastErrorAt },
      websocket: { connections: c.live.connectionCount },
      integrations: integ,
      scamFeeds: this.feeds.status,
      backups: { last: lastBackup ?? null, host: hostBackup },
      security: { openIncidents: openIncidents?.n ?? 0 },
      config: describeConfig(c.config),
    };
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    app.get('/api/guilds/:guildId/system/health', { preHandler: [g.requireAuth, g.guildAccess('system.view')] }, async (req) => this.report(ctx(req).guild.id));
  }
}
