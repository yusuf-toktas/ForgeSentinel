import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { jobs } from '../db/schema';
import type { Logger } from '../logger';

export interface Job<P = Record<string, unknown>> {
  id: number;
  type: string;
  guildId: string | null;
  payload: P;
  attempts: number;
  maxAttempts: number;
}

type JobHandler = (job: Job<any>) => Promise<void>;

export interface ScheduleOptions {
  runAt?: Date;
  guildId?: string | null;
  /** Only one pending job may exist per key (a running job can schedule its successor). */
  uniqueKey?: string;
  /** With uniqueKey: replace the pending job's time and payload instead of keeping it. */
  replace?: boolean;
  maxAttempts?: number;
}

const POLL_MS = 5_000;
const BATCH = 10;
const STALE_LOCK_MINUTES = 10;

/**
 * Durable job queue on PostgreSQL. Jobs survive restarts: stale "running" jobs (from a crash)
 * are released on start, overdue jobs run immediately. Failures retry with exponential backoff.
 */
export class Scheduler {
  private handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<Promise<void>>();
  private stopped = true;
  private polling = false;
  readonly counters = { completed: 0, failed: 0, retried: 0 };
  lastPollAt: Date | null = null;

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  register<P>(type: string, handler: (job: Job<P>) => Promise<void>): void {
    if (this.handlers.has(type)) throw new Error(`Job handler already registered: ${type}`);
    this.handlers.set(type, handler as JobHandler);
  }

  async schedule(type: string, payload: Record<string, unknown>, opts: ScheduleOptions = {}): Promise<number | null> {
    const runAt = opts.runAt ?? new Date();
    if (opts.uniqueKey) {
      const [existing] = await this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.uniqueKey, opts.uniqueKey), eq(jobs.status, 'pending')))
        .limit(1);
      if (existing) {
        if (opts.replace) {
          await this.db
            .update(jobs)
            .set({ runAt, payload, updatedAt: new Date() })
            .where(and(eq(jobs.id, existing.id), eq(jobs.status, 'pending')));
          this.wake(runAt);
        }
        return existing.id;
      }
    }
    const [row] = await this.db
      .insert(jobs)
      .values({
        type,
        payload,
        runAt,
        guildId: opts.guildId ?? null,
        uniqueKey: opts.uniqueKey ?? null,
        maxAttempts: opts.maxAttempts ?? 5,
      })
      .onConflictDoNothing()
      .returning({ id: jobs.id });
    this.wake(runAt);
    return row?.id ?? null;
  }

  /** Cancel pending jobs by unique key. */
  async cancel(uniqueKey: string): Promise<number> {
    const rows = await this.db
      .update(jobs)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(jobs.uniqueKey, uniqueKey), eq(jobs.status, 'pending')))
      .returning({ id: jobs.id });
    return rows.length;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const released = await this.db
      .update(jobs)
      .set({ status: 'pending', lockedAt: null, updatedAt: new Date() })
      .where(and(eq(jobs.status, 'running'), lte(jobs.lockedAt, new Date(Date.now() - STALE_LOCK_MINUTES * 60_000))))
      .returning({ id: jobs.id });
    if (released.length) this.log.warn({ count: released.length }, 'Released jobs left running by a previous process');
    this.schedulePoll(0);
  }

  /** Stop polling and wait for in-flight jobs (graceful shutdown). */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.race([Promise.allSettled([...this.running]), new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  private wake(runAt: Date): void {
    if (this.stopped) return;
    const delay = runAt.getTime() - Date.now();
    if (delay < POLL_MS) this.schedulePoll(Math.max(0, delay));
  }

  private schedulePoll(delay: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), delay);
  }

  /** Claim and run due jobs. Exposed for tests. */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      this.lastPollAt = new Date();
      const due = this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.status, 'pending'), lte(jobs.runAt, new Date())))
        .orderBy(jobs.runAt)
        .limit(BATCH)
        .for('update', { skipLocked: true });
      const claimed = await this.db
        .update(jobs)
        .set({ status: 'running', lockedAt: new Date(), attempts: sql`${jobs.attempts} + 1`, updatedAt: new Date() })
        .where(inArray(jobs.id, due))
        .returning();
      for (const row of claimed) {
        const p = this.execute(row as typeof row & { payload: Record<string, unknown> }).finally(() => this.running.delete(p));
        this.running.add(p);
      }
      await Promise.allSettled([...this.running]);
      if (claimed.length === BATCH) {
        this.polling = false;
        return this.poll();
      }
    } catch (err) {
      this.log.error({ err }, 'Scheduler poll failed');
    } finally {
      this.polling = false;
      this.schedulePoll(POLL_MS);
    }
  }

  private async execute(row: typeof jobs.$inferSelect & { payload: Record<string, unknown> }): Promise<void> {
    const handler = this.handlers.get(row.type);
    if (!handler) {
      await this.finish(row.id, 'failed', `No handler for job type ${row.type}`);
      return;
    }
    try {
      await handler({ id: row.id, type: row.type, guildId: row.guildId, payload: row.payload, attempts: row.attempts, maxAttempts: row.maxAttempts });
      await this.finish(row.id, 'done', null);
      this.counters.completed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (row.attempts >= row.maxAttempts) {
        this.counters.failed++;
        this.log.error({ err, jobId: row.id, type: row.type }, 'Job failed permanently');
        await this.finish(row.id, 'failed', message);
      } else {
        this.counters.retried++;
        const backoff = Math.min(30_000 * 2 ** (row.attempts - 1), 3_600_000);
        this.log.warn({ jobId: row.id, type: row.type, attempt: row.attempts, backoff, err: message }, 'Job failed, retrying');
        await this.db
          .update(jobs)
          .set({ status: 'pending', lockedAt: null, lastError: message, runAt: new Date(Date.now() + backoff), updatedAt: new Date() })
          .where(eq(jobs.id, row.id));
      }
    }
  }

  private async finish(id: number, status: 'done' | 'failed', error: string | null): Promise<void> {
    await this.db.update(jobs).set({ status, lastError: error, lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, id));
  }

  async stats(guildId?: string): Promise<{ status: string; type: string; count: number }[]> {
    const rows = await this.db
      .select({ status: jobs.status, type: jobs.type, count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(guildId ? eq(jobs.guildId, guildId) : undefined)
      .groupBy(jobs.status, jobs.type);
    return rows;
  }
}
