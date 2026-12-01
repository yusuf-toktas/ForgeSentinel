import type { Client } from 'discord.js';
import type { Config } from './config';
import type { Database, Db } from './db';
import type { AuditLog } from './core/audit';
import type { ConfigStore } from './core/configs';
import type { SecretBox } from './core/crypto';
import type { EventBus } from './core/events';
import type { PermissionService } from './core/permissions';
import type { Scheduler } from './core/scheduler';
import type { Stats } from './core/stats';
import type { Storage } from './core/storage';
import type { InteractionRegistry } from './discord/registry';
import type { SessionService } from './http/sessions';
import type { LiveHub } from './http/live';
import type { Logger } from './logger';

/** Shared infrastructure handed to every module. */
export interface Core {
  config: Config;
  log: Logger;
  db: Db;
  database: Database;
  client: Client;
  events: EventBus;
  scheduler: Scheduler;
  configs: ConfigStore;
  audit: AuditLog;
  stats: Stats;
  storage: Storage;
  secrets: SecretBox;
  permissions: PermissionService;
  registry: InteractionRegistry;
  sessions: SessionService;
  live: LiveHub;
  startedAt: Date;
}
