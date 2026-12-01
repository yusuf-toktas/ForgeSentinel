import { and, desc, eq, gte, ilike, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db';
import { auditLogs } from '../db/schema';
import type { Logger } from '../logger';

export type AuditSource = 'dashboard' | 'command' | 'automation' | 'security' | 'system' | 'builder' | 'scheduler' | 'component';

export interface AuditEntry {
  guildId: string | null;
  actorId: string | null;
  actorType: 'user' | 'bot' | 'system';
  source: AuditSource;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Append-only audit trail of every state-changing action (dashboard, commands, automations). */
export class AuditLog {
  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.db.insert(auditLogs).values({
        guildId: entry.guildId,
        actorId: entry.actorId,
        actorType: entry.actorType,
        source: entry.source,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        details: entry.details ?? {},
        ip: entry.ip ?? null,
      });
    } catch (err) {
      // The audit trail must never be silently lost: log loudly with the entry.
      this.log.error({ err, entry }, 'Failed to write audit log entry');
    }
  }

  async list(guildId: string, q: { page: number; pageSize: number; action?: string; actorId?: string; search?: string; from?: Date; to?: Date }) {
    const where: SQL[] = [eq(auditLogs.guildId, guildId)];
    if (q.action) where.push(ilike(auditLogs.action, `${q.action.replace(/[%_]/g, '')}%`));
    if (q.actorId) where.push(eq(auditLogs.actorId, q.actorId));
    if (q.from) where.push(gte(auditLogs.createdAt, q.from));
    if (q.to) where.push(lte(auditLogs.createdAt, q.to));
    if (q.search) {
      const s = `%${q.search.replace(/[%_]/g, '')}%`;
      where.push(or(ilike(auditLogs.action, s), ilike(auditLogs.targetId, s), ilike(auditLogs.actorId, s))!);
    }
    const cond = and(...where);
    const [items, [total]] = await Promise.all([
      this.db
        .select()
        .from(auditLogs)
        .where(cond)
        .orderBy(desc(auditLogs.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.db.select({ count: sql<number>`count(*)::int` }).from(auditLogs).where(cond),
    ]);
    return { items, total: total?.count ?? 0, page: q.page, pageSize: q.pageSize };
  }
}
