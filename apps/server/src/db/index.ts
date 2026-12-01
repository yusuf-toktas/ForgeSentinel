import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import type { Logger } from '../logger';
import * as schema from './schema';

export { schema };

/** Works with both node-postgres (production) and PGlite (tests). */
export type Db = PgDatabase<any, typeof schema>;

export interface Database {
  db: Db;
  ping(): Promise<number>;
  close(): Promise<void>;
  poolStats(): { total: number; idle: number; waiting: number };
}

export async function connectDatabase(url: string, log: Logger, migrationsDir: string): Promise<Database> {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'forge-sentinel',
  });
  pool.on('error', (err) => log.error({ err }, 'PostgreSQL pool error'));

  const db = drizzle(pool, { schema, casing: 'snake_case' });

  // Retry the first connection: the database container may still be starting.
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('select 1');
      break;
    } catch (err) {
      if (attempt >= 10) throw err;
      const wait = Math.min(1000 * 2 ** attempt, 15_000);
      log.warn({ attempt, wait, err: (err as Error).message }, 'Database not reachable yet, retrying');
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  log.info('Running database migrations');
  await migrate(db, { migrationsFolder: migrationsDir });

  return {
    db,
    async ping() {
      const started = performance.now();
      await db.execute(sql`select 1`);
      return Math.round(performance.now() - started);
    },
    close: () => pool.end(),
    poolStats: () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }),
  };
}
