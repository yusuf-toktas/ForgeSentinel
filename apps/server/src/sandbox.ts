/**
 * Local sandbox: runs the complete platform against @forge/fake-discord (a simulated Discord)
 * and an embedded PostgreSQL (PGlite), so the dashboard can be explored without credentials.
 * Nothing here talks to the real Discord. Start with `npm run sandbox`, then open the URL shown.
 */
import { PGlite } from '@electric-sql/pglite';
import { FakeDiscord, Permissions as P } from '@forge/fake-discord';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createApp } from './app';
import { loadConfig } from './config';
import * as schema from './db/schema';
import { createLogger } from './logger';

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
const DATA = path.resolve(process.env.DATA_DIR ?? './data/sandbox');
const SIMULATE = process.argv.includes('--simulate');

async function main(): Promise<void> {
  mkdirSync(DATA, { recursive: true });
  const fake = new FakeDiscord({ botName: 'Forge Sentinel (sandbox)' });
  await fake.start(Number(process.env.FAKE_DISCORD_PORT ?? 3901));

  const owner = fake.createUser('sandbox-owner', { avatar: 'o' });
  const guild = fake.createGuild('Sandbox Server', owner);
  const allExceptAdmin = (1n << 53n) - 1n - P.Administrator;
  fake.addBot(guild.id, process.env.SANDBOX_BOT_ADMIN === '0' ? allExceptAdmin : allExceptAdmin | P.Administrator);
  const general = fake.addChannel(guild.id, 'general').id;
  const people = ['ada', 'linus', 'grace', 'margaret', 'ken'].map((name, i) => fake.createUser(name, { avatar: `a${i}`, createdAt: Date.now() - (200 + i * 90) * 86_400_000 }));
  for (const p of people) fake.addMember(guild.id, p.id, { silent: true });
  fake.oauthUser = owner;

  const pg = new PGlite(path.join(DATA, 'pg'));
  const db = drizzle(pg, { schema, casing: 'snake_case' });
  await migrate(db, { migrationsFolder: path.resolve(process.env.MIGRATIONS_DIR ?? 'drizzle') });

  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    PUBLIC_URL,
    DATABASE_URL: 'pglite://sandbox',
    SESSION_SECRET: process.env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
    DISCORD_TOKEN: fake.token,
    DISCORD_CLIENT_ID: fake.applicationId,
    DISCORD_CLIENT_SECRET: fake.clientSecret,
    DISCORD_API_BASE: fake.apiBase,
    DISCORD_CDN_BASE: fake.cdnBase,
    DISCORD_AUTHORIZE_URL: fake.authorizeUrl,
    DATA_DIR: DATA,
    SCAM_FEED_URLS: '',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  });
  const log = createLogger(config.LOG_LEVEL, process.stdout.isTTY);
  const app = await createApp(config, log, {
    db,
    ping: async () => {
      await db.execute(sql`select 1`);
      return 0;
    },
    close: () => pg.close(),
    poolStats: () => ({ total: 1, idle: 1, waiting: 0 }),
  });
  await app.start();
  log.warn('SANDBOX MODE — simulated Discord (FakeDiscord), not connected to the real Discord.');
  log.info(`Open ${PUBLIC_URL} and sign in (the simulated Discord approves you as "sandbox-owner").`);

  if (process.env.SANDBOX_DEMO_STATS === '1') {
    // Sandbox only: 60 days of synthetic counters so the analytics charts can be reviewed.
    // Deterministic (no Math.random) so screenshots are comparable between runs.
    const rows: (typeof schema.statsDaily.$inferInsert)[] = [];
    const activity: (typeof schema.activityDaily.$inferInsert)[] = [];
    let total = 140;
    for (let d = 59; d >= 0; d--) {
      const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
      const wave = Math.round(6 + 4 * Math.sin(d / 4));
      const join = wave + (d % 7 === 2 ? 9 : 0);
      const leave = Math.max(0, Math.round(wave / 3) - (d % 5 === 0 ? 1 : 0));
      total += join - leave;
      const counters: Record<string, number> = {
        'members.join': join,
        'members.leave': leave,
        'members.total': total,
        'voice.minutes': 90 + ((d * 37) % 140),
        commands: 12 + ((d * 7) % 20),
        components: 20 + ((d * 11) % 35),
        'mod.actions': (d * 3) % 4,
        'security.events': d % 9 === 0 ? 3 : d % 4 === 0 ? 1 : 0,
        'automod.violations': (d * 5) % 6,
        'tickets.opened': (d * 2) % 5,
        'tickets.closed': (d * 2 + 1) % 5,
        'automation.runs': 4 + (d % 6),
      };
      for (const [metric, value] of Object.entries(counters)) rows.push({ guildId: guild.id, day, metric, dim: '', value });
      rows.push({ guildId: guild.id, day, metric: 'messages', dim: general, value: 180 + ((d * 53) % 220) });
      for (const p of people.slice(0, 2 + (d % people.length))) activity.push({ guildId: guild.id, day, userId: p.id, messages: 5 + (d % 9), voiceMinutes: d % 3 ? 20 : 0 });
    }
    await db.insert(schema.statsDaily).values(rows).onConflictDoNothing();
    await db.insert(schema.activityDaily).values(activity).onConflictDoNothing();
    log.warn('SANDBOX_DEMO_STATS: synthetic analytics counters were inserted for the sandbox server.');
  }

  if (SIMULATE) {
    // Simulated activity, clearly marked as such, so charts and logs have something to show.
    const lines = ['hello!', 'anyone tried the new release?', 'the mod manager works great', 'gg', 'how do I install the font patch?'];
    const timer = setInterval(() => {
      const who = people[Math.floor(Math.random() * people.length)]!;
      fake.postMessage(general, who.id, `[simulated] ${lines[Math.floor(Math.random() * lines.length)]}`);
    }, 15_000);
    timer.unref();
  }

  const stop = async () => {
    await app.stop();
    await fake.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
