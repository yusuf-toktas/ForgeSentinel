import { messagePayloadSchema, renderMessage, type MessagePayload } from '@forge/shared';
import { Cron } from 'croner';
import type { Guild, GuildMember } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { isSafeAssignableRole } from '../core/permissions';
import { automationRuns, automations } from '../db/schema';
import { buildMessage, fetchMember, memberVars, sendableChannel, tryDm } from '../discord/utils';
import { badRequest, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { snowflake } from '../http/validation';
import type { Core } from '../types';
import type { LogService } from './logging';
import type { ModerationService } from './moderation/service';
import type { RoleService } from './roles/service';

const ids = z.array(snowflake).max(50).default([]);

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('member_join') }),
  z.object({ type: z.literal('member_leave') }),
  z.object({ type: z.literal('member_verified') }),
  z.object({ type: z.literal('message_contains'), keywords: z.array(z.string().trim().toLowerCase().min(1).max(60)).min(1).max(20), channelIds: ids }),
  z.object({ type: z.literal('reaction_add'), messageId: snowflake, emoji: z.string().min(1).max(64) }),
  z.object({ type: z.literal('role_added'), roleId: snowflake }),
  z.object({ type: z.literal('role_removed'), roleId: snowflake }),
  z.object({ type: z.literal('level_up'), minLevel: z.number().int().min(1).max(1000).default(1) }),
  z.object({ type: z.literal('voice_join'), channelId: snowflake.nullable().default(null) }),
  z.object({ type: z.literal('ticket_opened') }),
  z.object({ type: z.literal('schedule'), cron: z.string().trim().max(100), timezone: z.string().max(64).default('UTC') }),
]);
export type Trigger = z.infer<typeof triggerSchema>;

export const conditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('has_role'), roleId: snowflake }),
  z.object({ type: z.literal('lacks_role'), roleId: snowflake }),
  z.object({ type: z.literal('in_channel'), channelIds: z.array(snowflake).min(1).max(50) }),
  z.object({ type: z.literal('account_age_days'), min: z.number().int().min(0).max(3650) }),
  z.object({ type: z.literal('member_days'), min: z.number().int().min(0).max(3650) }),
  z.object({ type: z.literal('chance'), percent: z.number().int().min(1).max(100) }),
]);
export type Condition = z.infer<typeof conditionSchema>;

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('send_message'), target: z.enum(['channel', 'event_channel', 'dm']), channelId: snowflake.nullable().default(null), payload: messagePayloadSchema }),
  z.object({ type: z.literal('add_role'), roleId: snowflake }),
  z.object({ type: z.literal('remove_role'), roleId: snowflake }),
  z.object({ type: z.literal('timeout'), minutes: z.number().int().min(1).max(1440), reason: z.string().max(200).default('Automation') }),
  z.object({ type: z.literal('add_reaction'), emoji: z.string().min(1).max(64) }),
  z.object({ type: z.literal('log'), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('wait'), seconds: z.number().int().min(1).max(3600) }),
]);
export type Action = z.infer<typeof actionSchema>;

export const automationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    trigger: triggerSchema,
    conditions: z.array(conditionSchema).max(10).default([]),
    actions: z.array(actionSchema).min(1).max(10),
    maxRunsPerHour: z.number().int().min(1).max(600).default(60),
  })
  .superRefine((v, c) => {
    if (v.trigger.type === 'schedule') {
      try {
        const a = new Cron(v.trigger.cron, { timezone: v.trigger.timezone, paused: true }).nextRun();
        const b = a ? new Cron(v.trigger.cron, { timezone: v.trigger.timezone, paused: true }).nextRun(a) : null;
        if (!a) throw new Error();
        if (b && b.getTime() - a.getTime() < 10 * 60_000) c.addIssue({ code: 'custom', path: ['trigger', 'cron'], message: 'Scheduled automations can run at most every 10 minutes' });
      } catch {
        c.addIssue({ code: 'custom', path: ['trigger', 'cron'], message: 'Invalid cron expression or time zone' });
      }
    }
  });
export type AutomationInput = z.infer<typeof automationInputSchema>;

export interface AutomationEvent {
  type: Trigger['type'];
  guildId: string;
  userId?: string | null;
  channelId?: string | null;
  messageId?: string | null;
  content?: string;
  roleId?: string;
  emoji?: string;
  level?: number;
  /** Set when the event was caused by an automation (loop prevention). */
  causedByAutomation?: boolean;
}

type Row = typeof automations.$inferSelect;
interface Step {
  action: string;
  ok: boolean;
  detail?: string;
}

const GUILD_ACTIONS_PER_HOUR = 300;

/** Pure trigger matching (unit-tested). */
export function triggerMatches(trigger: Trigger, e: AutomationEvent): boolean {
  if (trigger.type !== e.type) return false;
  switch (trigger.type) {
    case 'message_contains': {
      if (trigger.channelIds.length && !trigger.channelIds.includes(e.channelId ?? '')) return false;
      const text = (e.content ?? '').toLowerCase();
      return trigger.keywords.some((k) => text.includes(k));
    }
    case 'reaction_add':
      return trigger.messageId === e.messageId && trigger.emoji === e.emoji;
    case 'role_added':
    case 'role_removed':
      return trigger.roleId === e.roleId;
    case 'level_up':
      return (e.level ?? 0) >= trigger.minLevel;
    case 'voice_join':
      return !trigger.channelId || trigger.channelId === e.channelId;
    default:
      return true;
  }
}

export function conditionsPass(conditions: Condition[], member: GuildMember | null, channelId: string | null, rng: (n: number) => number = randomInt): { ok: boolean; failed?: string } {
  for (const c of conditions) {
    if (c.type === 'chance') {
      if (rng(100) >= c.percent) return { ok: false, failed: 'chance' };
      continue;
    }
    if (c.type === 'in_channel') {
      if (!channelId || !c.channelIds.includes(channelId)) return { ok: false, failed: 'in_channel' };
      continue;
    }
    if (!member) return { ok: false, failed: `${c.type} (no member)` };
    if (c.type === 'has_role' && !member.roles.cache.has(c.roleId)) return { ok: false, failed: 'has_role' };
    if (c.type === 'lacks_role' && member.roles.cache.has(c.roleId)) return { ok: false, failed: 'lacks_role' };
    if (c.type === 'account_age_days' && Date.now() - member.user.createdTimestamp < c.min * 86_400_000) return { ok: false, failed: 'account_age_days' };
    if (c.type === 'member_days' && Date.now() - (member.joinedTimestamp ?? Date.now()) < c.min * 86_400_000) return { ok: false, failed: 'member_days' };
  }
  return { ok: true };
}

/**
 * Trigger → conditions → predefined actions. No code execution. Safety: per-automation hourly
 * limit, a per-guild action budget, loop prevention (automation-caused events never trigger
 * automations), DM throttling, safe roles only, and durable waits.
 */
export class AutomationService {
  private cache = new Map<string, Row[]>();
  private runs = new Map<number, number[]>();
  private guildActions = new Map<string, number[]>();
  private botRoleChanges = new Map<string, number>();
  private dmSent = new Map<string, number>();

  constructor(
    private readonly core: Core,
    private readonly roles: RoleService,
    private readonly mod: ModerationService,
    private readonly logs: LogService,
  ) {
    core.scheduler.register<{ automationId: number; guildId: string; userId: string | null; channelId: string | null; messageId: string | null; index: number; runId: number }>('automation.continue', (job) => this.continueRun(job.payload));
    core.scheduler.register<{ automationId: number }>('automation.cron', (job) => this.cronRun(job.payload.automationId));
  }

  private async list(guildId: string): Promise<Row[]> {
    const cached = this.cache.get(guildId);
    if (cached) return cached;
    const rows = await this.core.db.select().from(automations).where(eq(automations.guildId, guildId));
    this.cache.set(guildId, rows);
    return rows;
  }

  /** Was this role change made by an automation in the last 15 s? (loop prevention) */
  wasAutomationRoleChange(guildId: string, userId: string, roleId: string): boolean {
    const at = this.botRoleChanges.get(`${guildId}:${userId}:${roleId}`);
    return at !== undefined && Date.now() - at < 15_000;
  }

  async dispatch(e: AutomationEvent): Promise<void> {
    if (e.causedByAutomation) return;
    const rows = (await this.list(e.guildId)).filter((r) => r.enabled && triggerMatches(r.trigger as Trigger, e));
    for (const row of rows) await this.execute(row, e, false).catch((err) => this.core.log.warn({ err, automationId: row.id }, 'Automation failed'));
  }

  private withinLimits(row: Row): boolean {
    const now = Date.now();
    const list = (this.runs.get(row.id) ?? []).filter((t) => now - t < 3_600_000);
    const guild = (this.guildActions.get(row.guildId) ?? []).filter((t) => now - t < 3_600_000);
    this.runs.set(row.id, list);
    this.guildActions.set(row.guildId, guild);
    if (list.length >= row.maxRunsPerHour || guild.length + (row.actions as Action[]).length > GUILD_ACTIONS_PER_HOUR) return false;
    list.push(now);
    for (let i = 0; i < (row.actions as Action[]).length; i++) guild.push(now);
    return true;
  }

  async execute(row: Row, e: AutomationEvent, dryRun: boolean, actor?: GuildMember): Promise<{ runId: number; status: string; steps: Step[] }> {
    const started = Date.now();
    const guild = this.core.client.guilds.cache.get(row.guildId);
    if (!guild) throw new Error('Guild unavailable');
    const member = actor ?? (e.userId ? await fetchMember(guild, e.userId) : null);
    const steps: Step[] = [];
    const conditions = conditionsPass(row.conditions as Condition[], member, e.channelId ?? null);
    let status = 'success';
    if (!conditions.ok) {
      status = 'skipped';
      steps.push({ action: 'conditions', ok: false, detail: `Condition not met: ${conditions.failed}` });
    } else if (!dryRun && !this.withinLimits(row)) {
      status = 'skipped';
      steps.push({ action: 'limits', ok: false, detail: 'Rate limit reached (per automation or per server)' });
    }
    const [run] = await this.core.db.insert(automationRuns).values({ guildId: row.guildId, automationId: row.id, event: e.type, dryRun, status: 'running', steps: [] }).returning();
    if (status === 'success') {
      const result = await this.runActions(row, guild, member, e, 0, dryRun, steps, run!.id);
      status = result;
    }
    await this.core.db.update(automationRuns).set({ status: dryRun && status === 'success' ? 'dry_run' : status, steps, durationMs: Date.now() - started }).where(eq(automationRuns.id, run!.id));
    if (!dryRun && status !== 'skipped') {
      await this.core.db.update(automations).set({ runCount: sql`${automations.runCount} + 1`, lastRunAt: new Date() }).where(eq(automations.id, row.id));
      this.core.stats.inc(row.guildId, 'automation.runs', status);
    }
    return { runId: run!.id, status: dryRun && status === 'success' ? 'dry_run' : status, steps };
  }

  private async runActions(row: Row, guild: Guild, member: GuildMember | null, e: AutomationEvent, from: number, dryRun: boolean, steps: Step[], runId: number): Promise<string> {
    const actions = row.actions as Action[];
    const me = guild.members.me!;
    const vars = memberVars(guild, member, null, { channel: e.channelId ? `<#${e.channelId}>` : undefined, level: e.level });
    let failures = 0;
    for (let i = from; i < actions.length; i++) {
      const a = actions[i]!;
      if (a.type === 'wait') {
        if (dryRun) {
          steps.push({ action: 'wait', ok: true, detail: `Would wait ${a.seconds}s` });
          continue;
        }
        await this.core.scheduler.schedule('automation.continue', { automationId: row.id, guildId: guild.id, userId: member?.id ?? null, channelId: e.channelId ?? null, messageId: e.messageId ?? null, index: i + 1, runId }, { runAt: new Date(Date.now() + a.seconds * 1000), guildId: guild.id });
        steps.push({ action: 'wait', ok: true, detail: `Continues in ${a.seconds}s` });
        return failures ? 'partial' : 'success';
      }
      try {
        const detail = await this.runAction(a, guild, me, member, e, vars, dryRun, row);
        steps.push({ action: a.type, ok: true, detail });
      } catch (err) {
        failures++;
        steps.push({ action: a.type, ok: false, detail: (err as Error).message.slice(0, 200) });
      }
    }
    return failures === 0 ? 'success' : failures === actions.length - from ? 'failed' : 'partial';
  }

  private async runAction(a: Exclude<Action, { type: 'wait' }>, guild: Guild, me: GuildMember, member: GuildMember | null, e: AutomationEvent, vars: Record<string, string | number | undefined | null>, dryRun: boolean, row: Row): Promise<string> {
    switch (a.type) {
      case 'send_message': {
        const payload = renderMessage(a.payload as MessagePayload, vars);
        if (a.target === 'dm') {
          if (!member) throw new Error('No member for a DM');
          const key = `${row.id}:${member.id}`;
          if (Date.now() - (this.dmSent.get(key) ?? 0) < 3_600_000) throw new Error('DM throttled (one per member per hour)');
          if (dryRun) return `Would DM ${member.user.username}`;
          this.dmSent.set(key, Date.now());
          if (!(await tryDm(member.user, payload))) throw new Error('DMs are closed');
          return 'DM sent';
        }
        const channelId = a.target === 'event_channel' ? e.channelId : a.channelId;
        const channel = sendableChannel(guild, channelId);
        if (!channel) throw new Error('Channel unavailable');
        if (dryRun) return `Would post in #${channel.name}`;
        await channel.send(buildMessage(payload, { allowedMentions: { users: member ? [member.id] : [] } }));
        return `Posted in #${channel.name}`;
      }
      case 'add_role':
      case 'remove_role': {
        if (!member) throw new Error('No member');
        const role = guild.roles.cache.get(a.roleId);
        if (!role || !isSafeAssignableRole(me, role).ok) throw new Error('Role is missing or not safe to assign');
        if (dryRun) return `Would ${a.type === 'add_role' ? 'add' : 'remove'} ${role.name}`;
        this.botRoleChanges.set(`${guild.id}:${member.id}:${role.id}`, Date.now());
        if (a.type === 'add_role') await member.roles.add(role, `Automation: ${row.name}`);
        else await member.roles.remove(role, `Automation: ${row.name}`);
        return role.name;
      }
      case 'timeout': {
        if (!member) throw new Error('No member');
        if (dryRun) return `Would time out ${member.user.username} for ${a.minutes} min`;
        await this.mod.timeout({ guild, member: me, source: 'system', reason: `Automation "${row.name}": ${a.reason}` }, member, a.minutes * 60);
        return `${a.minutes} min`;
      }
      case 'add_reaction': {
        const channel = e.channelId ? guild.channels.cache.get(e.channelId) : null;
        if (!channel?.isTextBased() || !e.messageId) throw new Error('No message to react to');
        if (dryRun) return `Would react ${a.emoji}`;
        const message = await channel.messages.fetch(e.messageId);
        await message.react(a.emoji);
        return a.emoji;
      }
      case 'log': {
        if (dryRun) return 'Would write to the moderation log';
        await this.logs.send(guild.id, 'server', { title: `Automation · ${row.name}`, description: a.text.slice(0, 1000), color: 0x8fb573 });
        return 'Logged';
      }
    }
  }

  private async continueRun(p: { automationId: number; guildId: string; userId: string | null; channelId: string | null; messageId: string | null; index: number; runId: number }): Promise<void> {
    const [row] = await this.core.db.select().from(automations).where(eq(automations.id, p.automationId));
    const guild = this.core.client.guilds.cache.get(p.guildId);
    if (!row || !row.enabled || !guild) return;
    const member = p.userId ? await fetchMember(guild, p.userId) : null;
    const steps: Step[] = [];
    const status = await this.runActions(row, guild, member, { type: (row.trigger as Trigger).type, guildId: p.guildId, userId: p.userId, channelId: p.channelId, messageId: p.messageId }, p.index, false, steps, p.runId);
    await this.core.db.update(automationRuns).set({ steps: sql`${automationRuns.steps} || ${JSON.stringify(steps)}::jsonb`, status }).where(eq(automationRuns.id, p.runId));
  }

  private async scheduleCron(row: Row): Promise<void> {
    await this.core.scheduler.cancel(`auto-cron:${row.id}`);
    const t = row.trigger as Trigger;
    if (!row.enabled || t.type !== 'schedule') return;
    const next = new Cron(t.cron, { timezone: t.timezone, paused: true }).nextRun();
    if (next) await this.core.scheduler.schedule('automation.cron', { automationId: row.id }, { runAt: next, guildId: row.guildId, uniqueKey: `auto-cron:${row.id}` });
  }

  private async cronRun(id: number): Promise<void> {
    const [row] = await this.core.db.select().from(automations).where(eq(automations.id, id));
    if (!row || !row.enabled) return;
    await this.execute(row, { type: 'schedule', guildId: row.guildId }, false);
    await this.scheduleCron(row);
  }

  async start(): Promise<void> {
    const rows = await this.core.db.select().from(automations).where(eq(automations.enabled, true));
    for (const r of rows) if ((r.trigger as Trigger).type === 'schedule') await this.scheduleCron(r);
  }

  private async validate(guild: Guild, input: AutomationInput, actor: GuildMember): Promise<void> {
    const roleIds = [...input.actions.flatMap((a) => (a.type === 'add_role' || a.type === 'remove_role' ? [a.roleId] : []))];
    const problems = roleIds.length ? this.roles.validateRoles(guild, roleIds, actor) : [];
    if (input.actions.some((a) => a.type === 'timeout') && !actor.permissions.has('ModerateMembers')) problems.push('Timeout actions require Timeout Members in Discord');
    if (problems.length) throw badRequest(problems.join('; '));
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/automations';
    const view = { preHandler: [g.requireAuth, g.guildAccess('automation.manage')] };
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('automation.manage')] };
    const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });
    app.get(base, view, async (req) => this.list(ctx(req).guild.id));
    app.post(base, manage, async (req) => {
      const body = automationInputSchema.parse(req.body);
      const c = ctx(req);
      await this.validate(c.guild, body, c.member);
      const [row] = await this.core.db.insert(automations).values({ ...body, guildId: c.guild.id, createdBy: c.userId }).returning();
      this.cache.delete(c.guild.id);
      await this.scheduleCron(row!);
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'automation.create', targetType: 'automation', targetId: String(row!.id) });
      return row;
    });
    app.put(`${base}/:id`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const body = automationInputSchema.parse(req.body);
      const c = ctx(req);
      await this.validate(c.guild, body, c.member);
      const [row] = await this.core.db.update(automations).set({ ...body, updatedAt: new Date() }).where(and(eq(automations.guildId, c.guild.id), eq(automations.id, id))).returning();
      if (!row) throw notFound('Automation');
      this.cache.delete(c.guild.id);
      await this.scheduleCron(row);
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'automation.update', targetType: 'automation', targetId: String(id) });
      return row;
    });
    app.delete(`${base}/:id`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      const rows = await this.core.db.delete(automations).where(and(eq(automations.guildId, c.guild.id), eq(automations.id, id))).returning();
      if (!rows.length) throw notFound('Automation');
      this.cache.delete(c.guild.id);
      await this.core.scheduler.cancel(`auto-cron:${id}`);
      return { ok: true };
    });
    app.post(`${base}/:id/test`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const body = z.object({ channelId: snowflake.optional(), content: z.string().max(2000).optional(), level: z.number().int().optional() }).parse(req.body ?? {});
      const c = ctx(req);
      const [row] = await this.core.db.select().from(automations).where(and(eq(automations.guildId, c.guild.id), eq(automations.id, id)));
      if (!row) throw notFound('Automation');
      return this.execute(row, { type: (row.trigger as Trigger).type, guildId: c.guild.id, userId: c.userId, channelId: body.channelId ?? null, content: body.content, level: body.level }, true, c.member);
    });
    app.get(`${base}/:id/runs`, view, async (req) => {
      const { id } = idParam.parse(req.params);
      return this.core.db.select().from(automationRuns).where(and(eq(automationRuns.guildId, ctx(req).guild.id), eq(automationRuns.automationId, id))).orderBy(desc(automationRuns.id)).limit(100);
    });
  }
}
