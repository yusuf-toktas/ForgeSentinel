import { lintTemplate, serverTemplateSchema, survivorForgeTemplate, type ServerTemplate } from '@forge/shared';
import { PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';
import { and, desc, eq } from 'drizzle-orm';
import { builderBindings, builderRuns, serverTemplates } from '../../db/schema';
import type { Core } from '../../types';
import { ModerationError } from '../moderation/service';
import { BuilderExecutor, type BuilderPorts, type OpResult } from './executor';
import { DEFAULT_OPTIONS, planTemplate, type BuildOptions, type Plan } from './planner';
import { snapshotGuild, snapshotToTemplate } from './snapshot';

const BUILTIN: ServerTemplate[] = [serverTemplateSchema.parse(survivorForgeTemplate)];

/** Server Builder orchestration: templates, plans (previews), runs with progress, history. */
export class BuilderService {
  private running = new Set<string>();
  readonly executor: BuilderExecutor;

  constructor(
    private readonly core: Core,
    ports: BuilderPorts,
  ) {
    this.executor = new BuilderExecutor(core, ports);
  }

  async listTemplates(guildId: string) {
    const custom = await this.core.db.select().from(serverTemplates).where(eq(serverTemplates.guildId, guildId)).orderBy(desc(serverTemplates.id));
    return [
      ...BUILTIN.map((t) => ({ id: t.id, name: t.name, description: t.description, builtin: true, roles: t.roles.length, channels: t.categories.reduce((n, c) => n + c.channels.length, 0), categories: t.categories.length })),
      ...custom.map((row) => {
        const t = row.data as ServerTemplate;
        return { id: `custom-${row.id}`, name: row.name, description: t.description, builtin: false, roles: t.roles.length, channels: t.categories.reduce((n, c) => n + c.channels.length, 0), categories: t.categories.length };
      }),
    ];
  }

  async getTemplate(guildId: string, id: string): Promise<ServerTemplate> {
    const builtin = BUILTIN.find((t) => t.id === id);
    if (builtin) return builtin;
    const m = /^custom-(\d+)$/.exec(id);
    if (m) {
      const [row] = await this.core.db.select().from(serverTemplates).where(and(eq(serverTemplates.guildId, guildId), eq(serverTemplates.id, Number(m[1]))));
      if (row) return serverTemplateSchema.parse(row.data);
    }
    throw new ModerationError('Template not found', 'not_found');
  }

  /** Validate (schema + cross references) and store an imported template. */
  async importTemplate(guildId: string, json: unknown, actorId: string) {
    const template = serverTemplateSchema.parse(json);
    const problems = lintTemplate(template);
    if (problems.length) throw new ModerationError(`Template has errors: ${problems.slice(0, 10).join('; ')}`, 'invalid');
    const [row] = await this.core.db.insert(serverTemplates).values({ guildId, name: template.name, data: template, createdBy: actorId }).returning();
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'builder.template_import', targetType: 'template', targetId: String(row!.id), details: { name: template.name } });
    return { id: `custom-${row!.id}`, name: row!.name };
  }

  async deleteTemplate(guildId: string, id: string, actorId: string): Promise<void> {
    const m = /^custom-(\d+)$/.exec(id);
    if (!m) throw new ModerationError('Built-in templates cannot be deleted', 'invalid');
    const rows = await this.core.db.delete(serverTemplates).where(and(eq(serverTemplates.guildId, guildId), eq(serverTemplates.id, Number(m[1])))).returning();
    if (!rows.length) throw new ModerationError('Template not found', 'not_found');
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'builder.template_delete', targetType: 'template', targetId: id });
  }

  async bindings(guildId: string, scope: string): Promise<Map<string, string>> {
    const rows = await this.core.db.select().from(builderBindings).where(and(eq(builderBindings.guildId, guildId), eq(builderBindings.scope, scope)));
    return new Map(rows.map((r) => [r.key, r.discordId]));
  }

  async plan(guild: Guild, template: ServerTemplate, options: Partial<BuildOptions> = {}): Promise<Plan> {
    return planTemplate(template, snapshotGuild(guild), await this.bindings(guild.id, template.id), { ...DEFAULT_OPTIONS, ...options });
  }

  /** The actor must be able to do this in Discord themselves (no privilege escalation). */
  assertActorCanBuild(actor: GuildMember): void {
    const isOwner = actor.id === actor.guild.ownerId;
    const p = actor.permissions;
    if (isOwner || p.has(PermissionFlagsBits.Administrator)) return;
    if (!p.has([PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles])) {
      throw new ModerationError('Running the builder requires Manage Server, Manage Channels and Manage Roles (or Administrator) in Discord.', 'denied');
    }
  }

  /**
   * Start a run. The plan is recomputed from the live server so a stale preview can never apply
   * outdated operations; only operations whose IDs were selected run.
   */
  async apply(guild: Guild, template: ServerTemplate, options: Partial<BuildOptions>, opIds: string[] | null, actor: GuildMember): Promise<{ runId: number; done: Promise<OpResult[]> }> {
    this.assertActorCanBuild(actor);
    if (this.running.has(guild.id)) throw new ModerationError('A builder run is already in progress for this server.', 'invalid');
    const plan = await this.plan(guild, template, options);
    const [run] = await this.core.db
      .insert(builderRuns)
      .values({ guildId: guild.id, source: 'template', sourceRef: template.id, status: 'running', options: { ...DEFAULT_OPTIONS, ...options }, plan: plan.ops, actorId: actor.id, startedAt: new Date() })
      .returning();
    const runId = run!.id;
    this.running.add(guild.id);
    await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'builder', action: 'builder.run_start', targetType: 'template', targetId: template.id, details: { runId, selected: opIds?.length ?? plan.ops.length } });
    const done = this.executor
      .execute(guild, template, plan, opIds ? new Set(opIds) : null, actor, (n, total, current) => {
        this.core.events.emit('builder.progress', { guildId: guild.id, runId, done: n, total, current, status: 'running' });
      })
      .then(async (results) => {
        const failed = results.filter((r) => r.status === 'failed').length;
        const doneCount = results.filter((r) => r.status === 'done').length;
        const status = failed === 0 ? 'completed' : doneCount > 0 ? 'partial' : 'failed';
        await this.core.db.update(builderRuns).set({ status, results, finishedAt: new Date() }).where(eq(builderRuns.id, runId));
        await this.core.audit.record({ guildId: guild.id, actorId: actor.id, actorType: 'user', source: 'builder', action: 'builder.run_finish', targetType: 'template', targetId: template.id, details: { runId, status, done: doneCount, failed } });
        this.core.events.emit('builder.finished', { guildId: guild.id, runId, status });
        return results;
      })
      .catch(async (err) => {
        await this.core.db.update(builderRuns).set({ status: 'failed', results: [{ opId: 'run', title: 'Run', status: 'failed', error: (err as Error).message }], finishedAt: new Date() }).where(eq(builderRuns.id, runId));
        this.core.events.emit('builder.finished', { guildId: guild.id, runId, status: 'failed' });
        throw err;
      })
      .finally(() => this.running.delete(guild.id));
    done.catch(() => undefined);
    return { runId, done };
  }

  async runs(guildId: string) {
    return this.core.db
      .select({ id: builderRuns.id, source: builderRuns.source, sourceRef: builderRuns.sourceRef, status: builderRuns.status, actorId: builderRuns.actorId, createdAt: builderRuns.createdAt, finishedAt: builderRuns.finishedAt })
      .from(builderRuns)
      .where(eq(builderRuns.guildId, guildId))
      .orderBy(desc(builderRuns.id))
      .limit(50);
  }

  async run(guildId: string, id: number) {
    const [row] = await this.core.db.select().from(builderRuns).where(and(eq(builderRuns.guildId, guildId), eq(builderRuns.id, id)));
    return row ?? null;
  }

  exportTemplate(guild: Guild) {
    const date = new Date().toISOString().slice(0, 10);
    return snapshotToTemplate(snapshotGuild(guild), { id: `export-${date}`, name: `${guild.name} (${date})` });
  }

  isRunning(guildId: string): boolean {
    return this.running.has(guildId);
  }
}
