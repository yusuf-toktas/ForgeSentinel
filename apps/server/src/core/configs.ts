import { MODULE_CONFIGS, type ModuleConfig, type ModuleKey } from '@forge/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { configRevisions, moduleConfigs } from '../db/schema';
import type { Logger } from '../logger';
import type { EventBus } from './events';

export class ConfigConflictError extends Error {
  constructor() {
    super('The settings were changed by someone else. Reload to see the latest version.');
  }
}

export interface ConfigMeta<T> {
  config: T;
  version: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

/**
 * Module configuration store. Values are validated with the shared zod schemas on read and write,
 * cached in memory (small: a few KB per guild) and versioned for optimistic concurrency and undo.
 */
export class ConfigStore {
  private cache = new Map<string, ConfigMeta<unknown>>();

  constructor(
    private readonly db: Db,
    private readonly events: EventBus,
    private readonly log: Logger,
  ) {}

  private parse<K extends ModuleKey>(module: K, raw: unknown, guildId: string): ModuleConfig<K> {
    const schema = MODULE_CONFIGS[module].schema;
    const result = schema.safeParse(raw ?? {});
    if (result.success) return result.data as ModuleConfig<K>;
    this.log.error({ guildId, module, issues: result.error.issues.slice(0, 5) }, 'Stored config is invalid; using defaults');
    return schema.parse({}) as ModuleConfig<K>;
  }

  async getMeta<K extends ModuleKey>(guildId: string, module: K): Promise<ConfigMeta<ModuleConfig<K>>> {
    const key = `${guildId}:${module}`;
    const cached = this.cache.get(key);
    if (cached) return cached as ConfigMeta<ModuleConfig<K>>;
    const [row] = await this.db
      .select()
      .from(moduleConfigs)
      .where(and(eq(moduleConfigs.guildId, guildId), eq(moduleConfigs.module, module)));
    const meta: ConfigMeta<ModuleConfig<K>> = {
      config: this.parse(module, row?.config, guildId),
      version: row?.version ?? 0,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
    this.cache.set(key, meta);
    return meta;
  }

  async get<K extends ModuleKey>(guildId: string, module: K): Promise<ModuleConfig<K>> {
    return (await this.getMeta(guildId, module)).config;
  }

  /**
   * Validate and save. `expectedVersion` enables optimistic locking for dashboard edits.
   * Throws ZodError on invalid input and ConfigConflictError on concurrent edits.
   */
  async set<K extends ModuleKey>(
    guildId: string,
    module: K,
    value: unknown,
    actorId: string | null,
    expectedVersion?: number,
  ): Promise<ConfigMeta<ModuleConfig<K>>> {
    const config = MODULE_CONFIGS[module].schema.parse(value) as ModuleConfig<K>;
    const meta = await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ version: moduleConfigs.version })
        .from(moduleConfigs)
        .where(and(eq(moduleConfigs.guildId, guildId), eq(moduleConfigs.module, module)))
        .for('update');
      const currentVersion = current?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== currentVersion) throw new ConfigConflictError();
      const version = currentVersion + 1;
      const now = new Date();
      await tx
        .insert(moduleConfigs)
        .values({ guildId, module, config, version, updatedBy: actorId, updatedAt: now })
        .onConflictDoUpdate({
          target: [moduleConfigs.guildId, moduleConfigs.module],
          set: { config, version, updatedBy: actorId, updatedAt: now },
        });
      await tx.insert(configRevisions).values({ guildId, module, version, config, actorId });
      return { config, version, updatedAt: now, updatedBy: actorId };
    });
    this.cache.set(`${guildId}:${module}`, meta);
    this.events.emit('config.updated', { guildId, module, actorId, version: meta.version });
    return meta;
  }

  /** Apply a partial change on top of the current config (used by templates and commands). */
  async patch<K extends ModuleKey>(guildId: string, module: K, partial: Record<string, unknown>, actorId: string | null) {
    const current = await this.get(guildId, module);
    return this.set(guildId, module, { ...(current as object), ...partial }, actorId);
  }

  async revisions(guildId: string, module: ModuleKey, limit = 30) {
    return this.db
      .select({ id: configRevisions.id, version: configRevisions.version, actorId: configRevisions.actorId, createdAt: configRevisions.createdAt })
      .from(configRevisions)
      .where(and(eq(configRevisions.guildId, guildId), eq(configRevisions.module, module)))
      .orderBy(desc(configRevisions.version))
      .limit(limit);
  }

  async revision(guildId: string, module: ModuleKey, revisionId: number) {
    const [row] = await this.db
      .select()
      .from(configRevisions)
      .where(and(eq(configRevisions.guildId, guildId), eq(configRevisions.module, module), eq(configRevisions.id, revisionId)));
    return row ?? null;
  }

  /** Every stored module config for a guild (backups). */
  async all(guildId: string): Promise<Record<string, unknown>> {
    const rows = await this.db.select().from(moduleConfigs).where(eq(moduleConfigs.guildId, guildId));
    return Object.fromEntries(rows.map((r) => [r.module, r.config]));
  }

  invalidate(guildId?: string): void {
    if (!guildId) return this.cache.clear();
    for (const key of this.cache.keys()) if (key.startsWith(`${guildId}:`)) this.cache.delete(key);
  }
}
