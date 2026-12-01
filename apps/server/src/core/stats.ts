import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { activityDaily, statsDaily } from '../db/schema';
import type { Logger } from '../logger';

export const utcDay = (d = new Date()): string => d.toISOString().slice(0, 10);

/**
 * Aggregated statistics. Counters accumulate in memory and are flushed every minute with additive
 * upserts, so the hot path (every message) never touches the database. Only counts are stored —
 * never message contents.
 */
export class Stats {
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private activity = new Map<string, { messages: number; voiceMinutes: number }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  inc(guildId: string, metric: string, dim = '', value = 1): void {
    const key = `${guildId}|${utcDay()}|${metric}|${dim}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  /** Absolute value for the day (e.g. total members). */
  gauge(guildId: string, metric: string, value: number, dim = ''): void {
    this.gauges.set(`${guildId}|${utcDay()}|${metric}|${dim}`, value);
  }

  userActivity(guildId: string, userId: string, delta: { messages?: number; voiceMinutes?: number }): void {
    const key = `${guildId}|${utcDay()}|${userId}`;
    const entry = this.activity.get(key) ?? { messages: 0, voiceMinutes: 0 };
    entry.messages += delta.messages ?? 0;
    entry.voiceMinutes += delta.voiceMinutes ?? 0;
    this.activity.set(key, entry);
  }

  start(intervalMs = 60_000): void {
    this.timer = setInterval(() => void this.flush(), intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  async flush(): Promise<void> {
    const counters = this.counters;
    const gauges = this.gauges;
    const activity = this.activity;
    this.counters = new Map();
    this.gauges = new Map();
    this.activity = new Map();
    const split = (key: string) => {
      const [guildId, day, metric, dim] = key.split('|') as [string, string, string, string];
      return { guildId, day, metric, dim };
    };
    try {
      if (counters.size) {
        await this.db
          .insert(statsDaily)
          .values([...counters].map(([k, value]) => ({ ...split(k), value })))
          .onConflictDoUpdate({
            target: [statsDaily.guildId, statsDaily.day, statsDaily.metric, statsDaily.dim],
            set: { value: sql`${statsDaily.value} + excluded.value` },
          });
      }
      if (gauges.size) {
        await this.db
          .insert(statsDaily)
          .values([...gauges].map(([k, value]) => ({ ...split(k), value })))
          .onConflictDoUpdate({
            target: [statsDaily.guildId, statsDaily.day, statsDaily.metric, statsDaily.dim],
            set: { value: sql`excluded.value` },
          });
      }
      if (activity.size) {
        await this.db
          .insert(activityDaily)
          .values(
            [...activity].map(([k, v]) => {
              const [guildId, day, userId] = k.split('|') as [string, string, string];
              return { guildId, day, userId, messages: v.messages, voiceMinutes: v.voiceMinutes };
            }),
          )
          .onConflictDoUpdate({
            target: [activityDaily.guildId, activityDaily.day, activityDaily.userId],
            set: {
              messages: sql`${activityDaily.messages} + excluded.messages`,
              voiceMinutes: sql`${activityDaily.voiceMinutes} + excluded.voice_minutes`,
            },
          });
      }
    } catch (err) {
      this.log.error({ err }, 'Failed to flush statistics; merging back for the next attempt');
      for (const [k, v] of counters) this.counters.set(k, (this.counters.get(k) ?? 0) + v);
      for (const [k, v] of gauges) if (!this.gauges.has(k)) this.gauges.set(k, v);
      for (const [k, v] of activity) {
        const e = this.activity.get(k) ?? { messages: 0, voiceMinutes: 0 };
        this.activity.set(k, { messages: e.messages + v.messages, voiceMinutes: e.voiceMinutes + v.voiceMinutes });
      }
    }
  }
}
