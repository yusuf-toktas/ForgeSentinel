import { isModuleKey, type ModuleKey, type ServerTemplate } from '@forge/shared';
import type { Guild, GuildMember } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sha256Json } from '../core/crypto';
import { automations, backups, builderBindings, customCommands, embedTemplates, integrations, rolePanels, scheduledMessages, serverTemplates, ticketPanels } from '../db/schema';
import { forbidden, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import { call, snowflake } from '../http/validation';
import type { Core } from '../types';
import type { BuilderService } from './builder/service';
import { snapshotGuild, snapshotToTemplate, type GuildSnapshot } from './builder/snapshot';
import { ModerationError } from './moderation/service';

export interface BackupData {
  version: 1;
  guildId: string;
  createdAt: string;
  structure: GuildSnapshot;
  settings: {
    modules: Record<string, unknown>;
    embedTemplates: unknown[];
    automations: unknown[];
    customCommands: unknown[];
    rolePanels: unknown[];
    ticketPanels: unknown[];
    integrations: unknown[];
    scheduledMessages: unknown[];
    serverTemplates: unknown[];
  };
}

const backupDataSchema = z.object({
  version: z.literal(1),
  guildId: z.string(),
  createdAt: z.string(),
  structure: z.object({ version: z.literal(1), roles: z.array(z.unknown()), channels: z.array(z.unknown()), guild: z.object({ id: z.string() }).passthrough() }).passthrough(),
  settings: z.object({ modules: z.record(z.string(), z.unknown()) }).passthrough(),
});

export const restoreOptionsSchema = z.object({
  roles: z.boolean().default(true),
  channels: z.boolean().default(true),
  guildSettings: z.boolean().default(false),
  modules: z.array(z.string().max(32)).max(40).default([]),
  updateExisting: z.boolean().default(true),
  renameMatched: z.boolean().default(false),
});
export type RestoreOptions = z.infer<typeof restoreOptionsSchema>;

/**
 * Configuration backups: server structure (roles, channels, overwrites, forum tags, settings) and
 * every bot setting. Each backup carries a checksum for verification. Restores reuse the Server
 * Builder planner, so they are previewable, selective and never delete anything.
 *
 * Discord cannot restore messages, members, original channel/role IDs or message history.
 */
export class BackupService {
  constructor(
    private readonly core: Core,
    private readonly builder: BuilderService,
  ) {
    core.scheduler.register('backups.auto', async () => {
      await this.autoSweep();
      await core.scheduler.schedule('backups.auto', {}, { runAt: new Date(Date.now() + 3_600_000), uniqueKey: 'system:backups-auto' });
    });
  }

  async start(): Promise<void> {
    await this.core.scheduler.schedule('backups.auto', {}, { runAt: new Date(Date.now() + 5 * 60_000), uniqueKey: 'system:backups-auto' });
  }

  async collect(guild: Guild): Promise<BackupData> {
    const g = guild.id;
    const [embeds, autos, commands, panels, tpanels, integ, sched, templates] = await Promise.all([
      this.core.db.select().from(embedTemplates).where(eq(embedTemplates.guildId, g)),
      this.core.db.select().from(automations).where(eq(automations.guildId, g)),
      this.core.db.select().from(customCommands).where(eq(customCommands.guildId, g)),
      this.core.db.select().from(rolePanels).where(eq(rolePanels.guildId, g)),
      this.core.db.select().from(ticketPanels).where(eq(ticketPanels.guildId, g)),
      this.core.db.select().from(integrations).where(eq(integrations.guildId, g)),
      this.core.db.select().from(scheduledMessages).where(eq(scheduledMessages.guildId, g)),
      this.core.db.select().from(serverTemplates).where(eq(serverTemplates.guildId, g)),
    ]);
    return {
      version: 1,
      guildId: g,
      createdAt: new Date().toISOString(),
      structure: snapshotGuild(guild),
      settings: {
        modules: await this.core.configs.all(g),
        embedTemplates: embeds.map(({ name, payload }) => ({ name, payload })),
        automations: autos.map(({ name, enabled, trigger, conditions, actions, maxRunsPerHour }) => ({ name, enabled, trigger, conditions, actions, maxRunsPerHour })),
        customCommands: commands.map(({ id: _id, guildId: _g, discordCommandId: _d, uses: _u, createdAt: _c, updatedAt: _up, ...rest }) => rest),
        rolePanels: panels.map(({ name, kind, channelId, payload, reactions, settings }) => ({ name, kind, channelId, payload, reactions, settings })),
        ticketPanels: tpanels.map(({ name, channelId, payload, style, categoryKeys }) => ({ name, channelId, payload, style, categoryKeys })),
        // Webhook secrets are never exported.
        integrations: integ.map(({ repo, channelId, events, filters, mentionRoleId, enabled, pollEnabled }) => ({ repo, channelId, events, filters, mentionRoleId, enabled, pollEnabled })),
        scheduledMessages: sched.map(({ name, channelId, payload, mode, runAt, cron, timezone, enabled }) => ({ name, channelId, payload, mode, runAt, cron, timezone, enabled })),
        serverTemplates: templates.map(({ name, data }) => ({ name, data })),
      },
    };
  }

  async create(guild: Guild, kind: 'manual' | 'auto' | 'pre_restore' | 'pre_build', label: string | null, actorId: string | null) {
    const data = await this.collect(guild);
    const json = JSON.stringify(data);
    const [row] = await this.core.db
      .insert(backups)
      .values({ guildId: guild.id, kind, label, data, sizeBytes: Buffer.byteLength(json), checksum: sha256Json(data), schemaVersion: 1, createdBy: actorId })
      .returning({ id: backups.id, kind: backups.kind, label: backups.label, sizeBytes: backups.sizeBytes, checksum: backups.checksum, createdAt: backups.createdAt });
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: actorId ? 'user' : 'system', source: actorId ? 'dashboard' : 'scheduler', action: 'backup.create', targetType: 'backup', targetId: String(row!.id), details: { kind } });
    this.core.events.emit('backup.finished', { guildId: guild.id, backupId: row!.id });
    return row!;
  }

  async list(guildId: string) {
    return this.core.db
      .select({ id: backups.id, kind: backups.kind, label: backups.label, sizeBytes: backups.sizeBytes, checksum: backups.checksum, createdBy: backups.createdBy, createdAt: backups.createdAt, verifiedAt: backups.verifiedAt })
      .from(backups)
      .where(eq(backups.guildId, guildId))
      .orderBy(desc(backups.id))
      .limit(200);
  }

  async get(guildId: string, id: number) {
    const [row] = await this.core.db.select().from(backups).where(and(eq(backups.guildId, guildId), eq(backups.id, id)));
    return row ?? null;
  }

  /** Recompute the checksum and validate the structure. */
  async verify(guildId: string, id: number) {
    const row = await this.get(guildId, id);
    if (!row) throw new ModerationError('Backup not found', 'not_found');
    const actual = sha256Json(row.data);
    const schema = backupDataSchema.safeParse(row.data);
    const ok = actual === row.checksum && schema.success && (row.data as BackupData).guildId === guildId;
    if (ok) await this.core.db.update(backups).set({ verifiedAt: new Date() }).where(eq(backups.id, id));
    return { ok, checksum: row.checksum, actual, schemaValid: schema.success, issues: schema.success ? [] : schema.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) };
  }

  private restoreTemplate(id: number, data: BackupData, opts: RestoreOptions): ServerTemplate {
    const { template } = snapshotToTemplate(data.structure, { id: `backup-${id}`, name: `Backup #${id}`, idKeys: true });
    return {
      ...template,
      guild: opts.guildSettings ? template.guild : {},
      everyonePermissions: opts.roles ? template.everyonePermissions : undefined,
      categories: opts.channels ? template.categories : [],
    };
  }

  /** Seed bindings with the original IDs so surviving entities are matched by ID, not just name. */
  private async seedBindings(guild: Guild, id: number, data: BackupData): Promise<void> {
    const scope = `backup-${id}`;
    const rows = [
      ...data.structure.roles.filter((r) => !r.managed && guild.roles.cache.has(r.id)).map((r) => ({ key: `role:r${r.id}`, kind: 'role', discordId: r.id })),
      ...data.structure.channels.filter((c) => guild.channels.cache.has(c.id)).map((c) => ({ key: `channel:c${c.id}`, kind: 'channel', discordId: c.id })),
    ];
    for (const r of rows) {
      await this.core.db
        .insert(builderBindings)
        .values({ guildId: guild.id, scope, ...r })
        .onConflictDoNothing();
    }
  }

  async preview(guild: Guild, id: number, opts: RestoreOptions) {
    const row = await this.get(guild.id, id);
    if (!row) throw new ModerationError('Backup not found', 'not_found');
    const data = row.data as BackupData;
    await this.seedBindings(guild, id, data);
    const template = this.restoreTemplate(id, data, opts);
    const plan = await this.builder.plan(guild, template, { updateExisting: opts.updateExisting, renameMatched: opts.renameMatched, includeGuildSettings: opts.guildSettings, applyModules: false, includeOnboarding: false, includeAutomod: false });
    const roleOps = (o: { kind: string }) => o.kind.startsWith('role.') || o.kind === 'everyone.update';
    const ops = plan.ops.filter((o) => (opts.roles || !roleOps(o)) && o.kind !== 'manual');
    const modules = opts.modules.filter((m) => isModuleKey(m) && m in data.settings.modules);
    return { plan: { ...plan, ops }, modules, limitations: ['Messages, members and message history cannot be restored.', 'Recreated channels and roles get new IDs.', 'Nothing is deleted by a restore.'] };
  }

  async restore(guild: Guild, id: number, opts: RestoreOptions, actor: GuildMember): Promise<{ runId: number | null; modules: string[]; preRestoreBackupId: number }> {
    const preview = await this.preview(guild, id, opts);
    const pre = await this.create(guild, 'pre_restore', `Before restoring #${id}`, actor.id);
    const row = (await this.get(guild.id, id))!;
    const data = row.data as BackupData;
    const restoredModules: string[] = [];
    for (const m of preview.modules as ModuleKey[]) {
      if (m === 'access' || m === 'privacy') continue;
      await this.core.configs.set(guild.id, m, data.settings.modules[m], actor.id).then(() => restoredModules.push(m), () => undefined);
    }
    let runId: number | null = null;
    if (preview.plan.ops.length) {
      const template = this.restoreTemplate(id, data, opts);
      const r = await this.builder.apply(guild, template, { updateExisting: opts.updateExisting, renameMatched: opts.renameMatched, includeGuildSettings: opts.guildSettings, applyModules: false, includeOnboarding: false, includeAutomod: false }, preview.plan.ops.map((o) => o.id), actor);
      runId = r.runId;
    }
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'dashboard', action: 'backup.restore', targetType: 'backup', targetId: String(id), details: { opts, runId, restoredModules, preRestoreBackupId: pre.id } });
    return { runId, modules: restoredModules, preRestoreBackupId: pre.id };
  }

  private async autoSweep(): Promise<void> {
    for (const guild of this.core.client.guilds.cache.values()) {
      const cfg = await this.core.configs.get(guild.id, 'backups');
      if (!cfg.autoEnabled || !guild.members.me) continue;
      const [last] = await this.core.db.select({ createdAt: backups.createdAt }).from(backups).where(and(eq(backups.guildId, guild.id), eq(backups.kind, 'auto'))).orderBy(desc(backups.id)).limit(1);
      if (last && Date.now() - last.createdAt.getTime() < cfg.intervalHours * 3_600_000) continue;
      await this.create(guild, 'auto', null, null).catch((err) => this.core.log.warn({ err, guildId: guild.id }, 'Automatic backup failed'));
      const autos = await this.core.db.select({ id: backups.id }).from(backups).where(and(eq(backups.guildId, guild.id), eq(backups.kind, 'auto'))).orderBy(desc(backups.id));
      const prune = autos.slice(cfg.keep).map((r) => r.id);
      if (prune.length) await this.core.db.delete(backups).where(and(eq(backups.guildId, guild.id), inArray(backups.id, prune)));
    }
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId/backups';
    const view = { preHandler: [g.requireAuth, g.guildAccess('backups.view')] };
    const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('backups.manage')] };
    const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });

    app.get(base, view, async (req) => this.list(ctx(req).guild.id));
    app.post(base, manage, async (req) => {
      const { label } = z.object({ label: z.string().trim().max(80).optional() }).parse(req.body ?? {});
      const c = ctx(req);
      return this.create(c.guild, 'manual', label ?? null, c.userId);
    });
    app.post(`${base}/:id/verify`, view, async (req) => {
      const { id } = idParam.parse(req.params);
      return call(() => this.verify(ctx(req).guild.id, id));
    });
    app.get(`${base}/:id/download`, { preHandler: [g.requireAuth, g.guildAccess('backups.manage')] }, async (req, reply) => {
      const { id } = idParam.parse(req.params);
      const row = await this.get(ctx(req).guild.id, id);
      if (!row) throw notFound('Backup');
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="forge-sentinel-backup-${row.guildId}-${id}.json"`)
        .send(JSON.stringify({ checksum: row.checksum, data: row.data }, null, 2));
    });
    app.delete(`${base}/:id`, manage, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      const rows = await this.core.db.delete(backups).where(and(eq(backups.guildId, c.guild.id), eq(backups.id, id))).returning({ id: backups.id });
      if (!rows.length) throw notFound('Backup');
      await this.core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'backup.delete', targetType: 'backup', targetId: String(id) });
      return { ok: true };
    });
    app.post(`${base}/:id/preview`, { preHandler: [g.requireAuth, g.guildAccess('backups.restore')] }, async (req) => {
      const { id } = idParam.parse(req.params);
      const c = ctx(req);
      return call(() => this.preview(c.guild, id, restoreOptionsSchema.parse(req.body ?? {})));
    });
    app.post(`${base}/:id/restore`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('backups.restore')] }, async (req) => {
      const { id } = idParam.parse(req.params);
      g.assertRecentAuth(req);
      const c = ctx(req);
      if (c.member.id !== c.guild.ownerId && !c.member.permissions.has('Administrator')) throw forbidden('Restoring requires the server owner or a Discord administrator');
      return call(() => this.restore(c.guild, id, restoreOptionsSchema.parse(req.body ?? {}), c.member));
    });
  }

  async prune(olderThanDays: number): Promise<number> {
    const rows = await this.core.db.delete(backups).where(and(inArray(backups.kind, ['pre_restore', 'pre_build']), lt(backups.createdAt, new Date(Date.now() - olderThanDays * 86_400_000)))).returning({ id: backups.id });
    return rows.length;
  }

  /** Total stored size (System Health). */
  async totalSize(): Promise<number> {
    const [row] = await this.core.db.select({ n: sql<number>`coalesce(sum(${backups.sizeBytes}), 0)::bigint` }).from(backups);
    return Number(row?.n ?? 0);
  }
}
