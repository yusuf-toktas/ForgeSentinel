import type { IncidentDTO } from '@forge/shared';
import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { securityIncidents } from '../../db/schema';
import { buildMessage, COLORS, sendableChannel } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';

export type IncidentRow = typeof securityIncidents.$inferSelect;
export type Severity = IncidentDTO['severity'];
export interface IncidentAction {
  action: string;
  target?: string;
  ok: boolean;
  error?: string;
  at: string;
}

const SEVERITY_COLORS: Record<Severity, number> = { low: COLORS.blue, medium: 0xf1c40f, high: COLORS.orange, critical: COLORS.red };

export function incidentToDTO(r: IncidentRow): IncidentDTO {
  return {
    id: r.id,
    kind: r.kind,
    severity: r.severity as Severity,
    status: r.status as IncidentDTO['status'],
    title: r.title,
    summary: r.summary,
    actorId: r.actorId,
    observeOnly: r.observeOnly,
    details: r.details as Record<string, unknown>,
    actions: r.actions as IncidentAction[],
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    resolvedBy: r.resolvedBy,
  };
}

/** Security incident log: every detection, what was done about it, and its resolution. */
export class IncidentService {
  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
  ) {}

  async create(
    guildId: string,
    data: { kind: string; severity: Severity; title: string; summary: string; actorId?: string | null; observeOnly?: boolean; details?: Record<string, unknown> },
    alert: { channelId?: string | null; roleIds?: string[] } = {},
  ): Promise<IncidentRow> {
    const [row] = await this.core.db
      .insert(securityIncidents)
      .values({ guildId, kind: data.kind, severity: data.severity, title: data.title, summary: data.summary, actorId: data.actorId ?? null, observeOnly: data.observeOnly ?? false, details: data.details ?? {} })
      .returning();
    this.core.stats.inc(guildId, 'security.events', data.kind);
    this.core.events.emit('incident.created', { guildId, incidentId: row!.id, kind: data.kind, severity: data.severity, title: data.title });
    this.core.live.notify(guildId, { level: data.severity === 'low' ? 'info' : data.severity === 'medium' ? 'warning' : 'danger', title: data.title, body: data.summary, link: `/security/incidents/${row!.id}` }, 'incidents.view');
    await this.alert(guildId, row!, alert);
    return row!;
  }

  private async alert(guildId: string, row: IncidentRow, alert: { channelId?: string | null; roleIds?: string[] }): Promise<void> {
    const embed = {
      title: `${row.observeOnly ? '👁️ [observe] ' : '🛡️ '}${row.title}`,
      color: SEVERITY_COLORS[row.severity as Severity],
      description: row.summary.slice(0, 4000),
      fields: [
        { name: 'Incident', value: `#${row.id} · ${row.kind} · ${row.severity}`, inline: true },
        ...(row.actorId ? [{ name: 'Actor', value: `<@${row.actorId}> \`${row.actorId}\``, inline: true }] : []),
        { name: 'Dashboard', value: new URL(`/security/incidents/${row.id}`, this.core.config.publicUrl).toString(), inline: false },
      ],
    };
    const roleIds = row.severity === 'high' || row.severity === 'critical' ? (alert.roleIds ?? []) : [];
    if (alert.channelId) {
      const guild = this.core.client.guilds.cache.get(guildId);
      const channel = guild ? sendableChannel(guild, alert.channelId) : null;
      if (channel) {
        await channel
          .send(buildMessage({ content: roleIds.map((id) => `<@&${id}>`).join(' '), embeds: [{ ...embed, timestamp: true }], rows: [] }, { allowedMentions: { roles: roleIds } }))
          .catch((err) => this.core.log.warn({ err, guildId }, 'Incident alert failed'));
        return;
      }
    }
    await this.logs.send(guildId, 'security', embed, roleIds);
  }

  async addActions(guildId: string, id: number, actions: IncidentAction[], patch: Partial<Pick<IncidentRow, 'summary' | 'severity'>> & { details?: Record<string, unknown> } = {}): Promise<void> {
    if (!actions.length && !Object.keys(patch).length) return;
    await this.core.db
      .update(securityIncidents)
      .set({
        actions: sql`${securityIncidents.actions} || ${JSON.stringify(actions)}::jsonb`,
        ...(patch.summary ? { summary: patch.summary } : {}),
        ...(patch.severity ? { severity: patch.severity } : {}),
        ...(patch.details ? { details: sql`${securityIncidents.details} || ${JSON.stringify(patch.details)}::jsonb` } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(securityIncidents.guildId, guildId), eq(securityIncidents.id, id)));
    this.core.events.emit('incident.updated', { guildId, incidentId: id });
  }

  async get(guildId: string, id: number): Promise<IncidentRow | null> {
    const [row] = await this.core.db.select().from(securityIncidents).where(and(eq(securityIncidents.guildId, guildId), eq(securityIncidents.id, id)));
    return row ?? null;
  }

  async list(guildId: string, q: { page: number; pageSize: number; status?: string[]; kind?: string[] }) {
    const where: SQL[] = [eq(securityIncidents.guildId, guildId)];
    if (q.status?.length) where.push(inArray(securityIncidents.status, q.status));
    if (q.kind?.length) where.push(inArray(securityIncidents.kind, q.kind));
    const cond = and(...where);
    const [items, [total]] = await Promise.all([
      this.core.db.select().from(securityIncidents).where(cond).orderBy(desc(securityIncidents.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.core.db.select({ n: count() }).from(securityIncidents).where(cond),
    ]);
    return { items: items.map(incidentToDTO), total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
  }

  async setStatus(guildId: string, id: number, status: 'acknowledged' | 'resolved' | 'false_positive' | 'open', actorId: string, note?: string | null): Promise<IncidentRow | null> {
    const closed = status === 'resolved' || status === 'false_positive';
    const [row] = await this.core.db
      .update(securityIncidents)
      .set({
        status,
        resolvedAt: closed ? new Date() : null,
        resolvedBy: closed ? actorId : null,
        updatedAt: new Date(),
        ...(note ? { details: sql`${securityIncidents.details} || ${JSON.stringify({ note })}::jsonb` } : {}),
      })
      .where(and(eq(securityIncidents.guildId, guildId), eq(securityIncidents.id, id)))
      .returning();
    if (row) {
      await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: `incident.${status}`, targetType: 'incident', targetId: String(id), details: { note } });
      this.core.events.emit('incident.updated', { guildId, incidentId: id });
    }
    return row ?? null;
  }

  async openCount(guildId: string): Promise<number> {
    const [row] = await this.core.db
      .select({ n: count() })
      .from(securityIncidents)
      .where(and(eq(securityIncidents.guildId, guildId), inArray(securityIncidents.status, ['open', 'acknowledged'])));
    return row?.n ?? 0;
  }
}
