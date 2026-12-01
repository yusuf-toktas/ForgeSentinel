import { messagePayloadSchema, validateMessage, type MessagePayload } from '@forge/shared';
import { Cron } from 'croner';
import type { Guild, GuildMember } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { embedTemplates, managedMessages, scheduledMessages } from '../db/schema';
import { buildMessage, memberVars, sendableChannel } from '../discord/utils';
import { badRequest, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { call, snowflake } from '../http/validation';
import type { Core } from '../types';
import { ModerationError } from './moderation/service';
import type { RoleService } from './roles/service';

export function nextRun(cron: string, timezone: string, from = new Date()): Date | null {
  return new Cron(cron, { timezone, paused: true }).nextRun(from);
}

const scheduleSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    channelId: snowflake,
    payload: messagePayloadSchema,
    mode: z.enum(['once', 'cron']),
    runAt: z.coerce.date().optional(),
    cron: z.string().trim().max(100).optional(),
    timezone: z.string().max(64).default('UTC'),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx2) => {
    if (v.mode === 'once' && !v.runAt) ctx2.addIssue({ code: 'custom', path: ['runAt'], message: 'Pick a date and time' });
    if (v.mode === 'cron') {
      try {
        if (!v.cron || !nextRun(v.cron, v.timezone)) throw new Error();
        const a = nextRun(v.cron, v.timezone)!;
        const b = nextRun(v.cron, v.timezone, a)!;
        // Recurring messages may not run more often than every 10 minutes (anti-spam).
        if (b && b.getTime() - a.getTime() < 10 * 60_000) ctx2.addIssue({ code: 'custom', path: ['cron'], message: 'Recurring messages can run at most every 10 minutes' });
      } catch {
        ctx2.addIssue({ code: 'custom', path: ['cron'], message: 'Invalid cron expression or time zone' });
      }
    }
  });

/**
 * Embed builder backend: templates, validation against Discord limits, sending, editing sent
 * messages, and scheduled/recurring messages (durable jobs, cron with time zones).
 */
export class EmbedService {
  constructor(
    private readonly core: Core,
    private readonly roles: RoleService,
  ) {
    core.scheduler.register<{ id: number }>('scheduled.message', (job) => this.runScheduled(job.payload.id));
  }

  /** Interactive components must only reference safe roles the actor could hand out. */
  async validateActions(guild: Guild, payload: MessagePayload, actor: GuildMember | null): Promise<string[]> {
    const roleIds = payload.rows.flatMap((r) => r.components.flatMap((c) => (c.type === 'select' ? c.options.map((o) => o.roleId) : c.action.kind === 'role' ? [c.action.roleId] : [])));
    const problems = roleIds.length ? this.roles.validateRoles(guild, [...new Set(roleIds)], actor) : [];
    const tickets = await this.core.configs.get(guild.id, 'tickets');
    for (const r of payload.rows) {
      for (const c of r.components) {
        if (c.type !== 'button' || c.action.kind !== 'ticket') continue;
        const category = c.action.category;
        if (!tickets.categories.some((x) => x.key === category)) problems.push(`Ticket category "${category}" does not exist`);
      }
    }
    return problems;
  }

  async send(guild: Guild, channelId: string, payload: MessagePayload, actor: GuildMember): Promise<typeof managedMessages.$inferSelect> {
    const issues = validateMessage(payload);
    if (issues.length) throw new ModerationError(issues.map((i) => `${i.path}: ${i.message}`).join('; '), 'invalid');
    const problems = await this.validateActions(guild, payload, actor);
    if (problems.length) throw new ModerationError(problems.join('; '), 'denied');
    const channel = sendableChannel(guild, channelId);
    if (!channel) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    const message = await channel.send(buildMessage(payload, { vars: memberVars(guild, null) }));
    const [row] = await this.core.db.insert(managedMessages).values({ guildId: guild.id, channelId, messageId: message.id, source: 'embed', payload, createdBy: actor.id }).returning();
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'dashboard', action: 'embeds.send', targetType: 'message', targetId: message.id, details: { channelId } });
    return row!;
  }

  async edit(guild: Guild, id: number, payload: MessagePayload, actor: GuildMember) {
    const [row] = await this.core.db.select().from(managedMessages).where(and(eq(managedMessages.guildId, guild.id), eq(managedMessages.id, id)));
    if (!row) throw new ModerationError('Message not found', 'not_found');
    const issues = validateMessage(payload);
    if (issues.length) throw new ModerationError(issues.map((i) => `${i.path}: ${i.message}`).join('; '), 'invalid');
    const problems = await this.validateActions(guild, payload, actor);
    if (problems.length) throw new ModerationError(problems.join('; '), 'denied');
    const channel = sendableChannel(guild, row.channelId);
    const message = channel ? await channel.messages.fetch(row.messageId).catch(() => null) : null;
    if (!message) throw new ModerationError('The original message no longer exists.', 'not_found');
    const built = buildMessage(payload, { vars: memberVars(guild, null) });
    await message.edit({ content: built.content, embeds: built.embeds, components: built.components });
    const [updated] = await this.core.db.update(managedMessages).set({ payload, updatedAt: new Date() }).where(eq(managedMessages.id, id)).returning();
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'dashboard', action: 'embeds.edit', targetType: 'message', targetId: row.messageId });
    return updated!;
  }

  // ── Scheduled messages ──────────────────────────────────────────────────────────────────
  private async schedule(row: typeof scheduledMessages.$inferSelect): Promise<void> {
    await this.core.scheduler.cancel(`sched:${row.id}`);
    if (!row.enabled) return;
    const at = row.mode === 'once' ? row.runAt : row.cron ? nextRun(row.cron, row.timezone) : null;
    if (!at) return;
    await this.core.db.update(scheduledMessages).set({ nextRunAt: at }).where(eq(scheduledMessages.id, row.id));
    await this.core.scheduler.schedule('scheduled.message', { id: row.id }, { runAt: at, guildId: row.guildId, uniqueKey: `sched:${row.id}`, maxAttempts: 3 });
  }

  private async runScheduled(id: number): Promise<void> {
    const [row] = await this.core.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, id));
    if (!row || !row.enabled) return;
    const guild = this.core.client.guilds.cache.get(row.guildId);
    if (!guild) throw new Error('Guild unavailable');
    const channel = sendableChannel(guild, row.channelId);
    let error: string | null = null;
    try {
      if (!channel) throw new Error('Channel unavailable or missing permissions');
      await channel.send(buildMessage(row.payload as MessagePayload, { vars: memberVars(guild, null) }));
    } catch (err) {
      error = (err as Error).message;
    }
    const next = row.mode === 'cron' && row.cron ? nextRun(row.cron, row.timezone, new Date(Date.now() + 1000)) : null;
    await this.core.db
      .update(scheduledMessages)
      .set({ lastRunAt: new Date(), lastError: error, runCount: row.runCount + 1, nextRunAt: next, enabled: row.mode === 'cron' })
      .where(eq(scheduledMessages.id, id));
    if (next) await this.core.scheduler.schedule('scheduled.message', { id }, { runAt: next, guildId: row.guildId, uniqueKey: `sched:${id}`, maxAttempts: 3 });
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId';
    const embeds = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('embeds.manage')] };
    const embedsView = { preHandler: [g.requireAuth, g.guildAccess('embeds.manage')] };
    const sched = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('scheduled.manage')] };
    const schedView = { preHandler: [g.requireAuth, g.guildAccess('scheduled.manage')] };
    const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });
    const templateBody = z.object({ name: z.string().trim().min(1).max(80), payload: messagePayloadSchema });

    app.get(`${base}/embeds/templates`, embedsView, async (req) => this.core.db.select().from(embedTemplates).where(eq(embedTemplates.guildId, ctx(req).guild.id)).orderBy(desc(embedTemplates.updatedAt)));
    app.post(`${base}/embeds/templates`, embeds, async (req) => {
      const body = templateBody.parse(req.body);
      const c = ctx(req);
      const [row] = await this.core.db.insert(embedTemplates).values({ guildId: c.guild.id, name: body.name, payload: body.payload, createdBy: c.userId }).returning();
      return row;
    });
    app.put(`${base}/embeds/templates/:id`, embeds, async (req) => {
      const { id } = idParam.parse(req.params);
      const body = templateBody.parse(req.body);
      const c = ctx(req);
      const [row] = await this.core.db.update(embedTemplates).set({ name: body.name, payload: body.payload, updatedAt: new Date() }).where(and(eq(embedTemplates.guildId, c.guild.id), eq(embedTemplates.id, id))).returning();
      if (!row) throw notFound('Template');
      return row;
    });
    app.post(`${base}/embeds/templates/:id/duplicate`, embeds, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      const [src] = await this.core.db.select().from(embedTemplates).where(and(eq(embedTemplates.guildId, c.guild.id), eq(embedTemplates.id, id)));
      if (!src) throw notFound('Template');
      const [row] = await this.core.db.insert(embedTemplates).values({ guildId: c.guild.id, name: `${src.name} (copy)`.slice(0, 80), payload: src.payload, createdBy: c.userId }).returning();
      return row;
    });
    app.delete(`${base}/embeds/templates/:id`, embeds, async (req) => {
      const { id } = idParam.parse(req.params);
      const rows = await this.core.db.delete(embedTemplates).where(and(eq(embedTemplates.guildId, ctx(req).guild.id), eq(embedTemplates.id, id))).returning();
      if (!rows.length) throw notFound('Template');
      return { ok: true };
    });
    app.post(`${base}/embeds/validate`, embedsView, async (req) => {
      const { payload } = z.object({ payload: z.unknown() }).parse(req.body);
      const issues = validateMessage(payload);
      const c = ctx(req);
      const parsed = messagePayloadSchema.safeParse(payload);
      const actionProblems = parsed.success ? await this.validateActions(c.guild, parsed.data, c.member) : [];
      return { issues, actionProblems };
    });
    app.post(`${base}/embeds/send`, embeds, async (req) => {
      const body = z.object({ channelId: snowflake, payload: messagePayloadSchema }).parse(req.body);
      const c = ctx(req);
      return call(() => this.send(c.guild, body.channelId, body.payload, c.member));
    });
    app.get(`${base}/embeds/messages`, embedsView, async (req) =>
      this.core.db.select().from(managedMessages).where(and(eq(managedMessages.guildId, ctx(req).guild.id), eq(managedMessages.source, 'embed'))).orderBy(desc(managedMessages.id)).limit(200),
    );
    app.put(`${base}/embeds/messages/:id`, embeds, async (req) => {
      const { id } = idParam.parse(req.params);
      const { payload } = z.object({ payload: messagePayloadSchema }).parse(req.body);
      const c = ctx(req);
      return call(() => this.edit(c.guild, id, payload, c.member));
    });

    app.get(`${base}/scheduled-messages`, schedView, async (req) => this.core.db.select().from(scheduledMessages).where(eq(scheduledMessages.guildId, ctx(req).guild.id)).orderBy(desc(scheduledMessages.id)));
    app.post(`${base}/scheduled-messages`, sched, async (req) => {
      const body = scheduleSchema.parse(req.body);
      const c = ctx(req);
      if (!sendableChannel(c.guild, body.channelId)) throw badRequest('The bot cannot post in that channel');
      if (body.mode === 'once' && body.runAt!.getTime() < Date.now()) throw badRequest('The time must be in the future');
      const problems = await this.validateActions(c.guild, body.payload, c.member);
      if (problems.length) throw badRequest(problems.join('; '));
      const [row] = await this.core.db.insert(scheduledMessages).values({ ...body, runAt: body.runAt ?? null, cron: body.cron ?? null, guildId: c.guild.id, createdBy: c.userId }).returning();
      await this.schedule(row!);
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'scheduled.create', targetType: 'scheduled_message', targetId: String(row!.id) });
      return row;
    });
    app.put(`${base}/scheduled-messages/:id`, sched, async (req) => {
      const { id } = idParam.parse(req.params);
      const body = scheduleSchema.parse(req.body);
      const c = ctx(req);
      const [row] = await this.core.db
        .update(scheduledMessages)
        .set({ ...body, runAt: body.runAt ?? null, cron: body.cron ?? null, updatedAt: new Date() })
        .where(and(eq(scheduledMessages.guildId, c.guild.id), eq(scheduledMessages.id, id)))
        .returning();
      if (!row) throw notFound('Scheduled message');
      await this.schedule(row);
      return row;
    });
    app.delete(`${base}/scheduled-messages/:id`, sched, async (req) => {
      const { id } = idParam.parse(req.params);
      const rows = await this.core.db.delete(scheduledMessages).where(and(eq(scheduledMessages.guildId, ctx(req).guild.id), eq(scheduledMessages.id, id))).returning();
      if (!rows.length) throw notFound('Scheduled message');
      await this.core.scheduler.cancel(`sched:${id}`);
      return { ok: true };
    });
    app.post(`${base}/scheduled-messages/:id/run-now`, sched, async (req) => {
      const { id } = idParam.parse(req.params);
      const [row] = await this.core.db.select().from(scheduledMessages).where(and(eq(scheduledMessages.guildId, ctx(req).guild.id), eq(scheduledMessages.id, id)));
      if (!row) throw notFound('Scheduled message');
      const guild = ctx(req).guild;
      const channel = sendableChannel(guild, row.channelId);
      if (!channel) throw badRequest('The bot cannot post in that channel');
      await channel.send(buildMessage(row.payload as MessagePayload, { vars: memberVars(guild, null) }));
      return { ok: true };
    });
  }
}
