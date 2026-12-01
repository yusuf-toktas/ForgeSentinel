import { PGlite } from '@electric-sql/pglite';
import { FakeDiscord, Permissions as P, type FakeGuild, type FakeRole, type FakeUser } from '@forge/fake-discord';
import { Events } from 'discord.js';
import { sql } from 'drizzle-orm';
import pgDriver from 'pg';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, type App } from '../src/app';
import { loadConfig } from '../src/config';
import * as schema from '../src/db/schema';
import { connectDatabase, type Database } from '../src/db';
import { createLogger } from '../src/logger';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = path.resolve(here, '../drizzle');
export const ORIGIN = 'http://forge.test';

/**
 * Where a harness keeps its data. Default: in-process PGlite. With TEST_DATABASE_URL set (an admin
 * connection to a real PostgreSQL server, e.g. in CI), every harness gets its own fresh database and
 * uses the production connection path (pg pool + migrations); the database is dropped on stop().
 */
export type TestStore = { kind: 'pglite'; pg: PGlite } | { kind: 'postgres'; url: string; name: string };

const ADMIN_URL = process.env.TEST_DATABASE_URL;

async function adminQuery(query: string): Promise<void> {
  const client = new pgDriver.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}

export async function createTestDatabase(existing?: TestStore): Promise<{ database: Database; store: TestStore }> {
  if (existing?.kind === 'postgres' || (!existing && ADMIN_URL)) {
    let store = existing as Extract<TestStore, { kind: 'postgres' }> | undefined;
    if (!store) {
      const name = `forge_test_${randomBytes(6).toString('hex')}`;
      await adminQuery(`CREATE DATABASE ${name}`);
      const url = new URL(ADMIN_URL!);
      url.pathname = `/${name}`;
      store = { kind: 'postgres', url: url.toString(), name };
    }
    const database = await connectDatabase(store.url, createLogger('silent'), MIGRATIONS);
    return { database, store };
  }
  const pg = existing?.kind === 'pglite' ? existing.pg : new PGlite();
  const db = drizzle(pg, { schema, casing: 'snake_case' });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  const database: Database = {
    db,
    ping: async () => {
      await db.execute(sql`select 1`);
      return 0;
    },
    close: async () => undefined, // the PGlite instance is closed by the harness
    poolStats: () => ({ total: 1, idle: 1, waiting: 0 }),
  };
  return { database, store: { kind: 'pglite', pg } };
}

async function disposeStore(store: TestStore): Promise<void> {
  if (store.kind === 'pglite') await store.pg.close();
  else await adminQuery(`DROP DATABASE IF EXISTS ${store.name} WITH (FORCE)`);
}

/** Bot permissions for a typical install (no Administrator). */
export const BOT_PERMS =
  P.ViewChannel | P.SendMessages | P.EmbedLinks | P.AttachFiles | P.ReadMessageHistory | P.AddReactions | P.ManageMessages | P.ManageChannels | P.ManageRoles | P.ManageGuild |
  P.KickMembers | P.BanMembers | P.ModerateMembers | P.ManageNicknames | P.ViewAuditLog | P.MentionEveryone | P.ManageThreads | P.CreatePublicThreads | P.SendMessagesInThreads |
  P.ManageWebhooks | P.ManageEvents | P.PinMessages | P.Connect;

export interface World {
  fake: FakeDiscord;
  guild: FakeGuild;
  owner: FakeUser;
  admin: FakeUser;
  moderator: FakeUser;
  member: FakeUser;
  outsider: FakeUser;
  roles: { admin: FakeRole; moderator: FakeRole; bot: FakeRole };
  general: string;
}

/** A guild with owner, admin (Administrator role), moderator (Ban/Kick/Timeout), a member and the bot. */
export function seedWorld(fake: FakeDiscord): World {
  const owner = fake.createUser('owner', { avatar: 'a1' });
  const admin = fake.createUser('admin', { avatar: 'a2' });
  const moderator = fake.createUser('moderator', { avatar: 'a3' });
  const member = fake.createUser('member', { avatar: 'a4', createdAt: Date.now() - 400 * 86_400_000 });
  const outsider = fake.createUser('outsider');
  const guild = fake.createGuild('Test Guild', owner);
  const modRole = fake.addRole(guild.id, 'Moderator', P.KickMembers | P.BanMembers | P.ModerateMembers | P.ManageMessages | P.ManageNicknames | P.ViewAuditLog);
  const adminRole = fake.addRole(guild.id, 'Administrator', P.Administrator);
  const botRole = fake.addBot(guild.id, BOT_PERMS);
  fake.addMember(guild.id, admin.id, { roles: [adminRole.id], silent: true });
  fake.addMember(guild.id, moderator.id, { roles: [modRole.id], silent: true });
  fake.addMember(guild.id, member.id, { silent: true });
  const general = fake.addChannel(guild.id, 'general', 0).id;
  return { fake, guild, owner, admin, moderator, member, outsider, roles: { admin: adminRole, moderator: modRole, bot: botRole }, general };
}

export interface Harness extends World {
  app: App;
  store: TestStore;
  dataDir: string;
  login(user: FakeUser): Promise<Session>;
  stop(): Promise<void>;
  restart(): Promise<Harness>;
}

export interface Session {
  cookie: string;
  csrf: string;
  request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<{ status: number; json: any; headers: Record<string, unknown> }>;
}

export async function startHarness(opts: { world?: World; store?: TestStore; dataDir?: string; env?: Record<string, string> } = {}): Promise<Harness> {
  const fake = opts.world?.fake ?? new FakeDiscord();
  if (!opts.world) await fake.start();
  const world = opts.world ?? seedWorld(fake);
  const { database, store } = await createTestDatabase(opts.store);
  const dataDir = opts.dataDir ?? (await mkdtemp(path.join(tmpdir(), 'forge-test-')));
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_URL: ORIGIN,
    DATABASE_URL: 'pglite://memory',
    SESSION_SECRET: 'test-session-secret-0123456789-abcdefghijklmnop',
    DISCORD_TOKEN: fake.token,
    DISCORD_CLIENT_ID: fake.applicationId,
    DISCORD_CLIENT_SECRET: fake.clientSecret,
    DISCORD_API_BASE: fake.apiBase,
    DISCORD_CDN_BASE: fake.cdnBase,
    DISCORD_AUTHORIZE_URL: fake.authorizeUrl,
    DATA_DIR: dataDir,
    WEB_DIST_DIR: path.join(dataDir, 'no-web'),
    SCAM_FEED_URLS: '',
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
    ...opts.env,
  });
  const log = createLogger(config.LOG_LEVEL);
  const app = await createApp(config, log, database);
  const ready = new Promise<void>((resolve) => app.core.client.once(Events.ClientReady, () => resolve()));
  await app.start({ listen: false });
  await ready;
  // Let the ready handler finish member fetches and command sync.
  await new Promise((r) => setTimeout(r, 150));

  const h: Harness = {
    ...world,
    app,
    store,
    dataDir,
    async login(user) {
      fake.oauthUser = user;
      const start = await app.http.inject({ method: 'GET', url: '/api/auth/login?returnTo=/dashboard' });
      const oauthCookie = String(start.headers['set-cookie']).split(';')[0]!;
      const authorize = await fetch(String(start.headers.location), { redirect: 'manual' });
      const callback = new URL(authorize.headers.get('location')!);
      const done = await app.http.inject({ method: 'GET', url: `/api/auth/callback${callback.search}`, headers: { cookie: oauthCookie } });
      const setCookie = ([] as string[]).concat(done.headers['set-cookie'] as string | string[]);
      const session = setCookie.find((c) => c.startsWith('fs_session='));
      if (!session) throw new Error(`Login failed: ${done.statusCode} ${done.headers.location}`);
      const cookie = session.split(';')[0]!;
      const me = await app.http.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
      const csrf = me.json().csrfToken as string;
      return {
        cookie,
        csrf,
        async request(method, url, body, extraHeaders = {}) {
          const res = await app.http.inject({
            method,
            url,
            headers: { cookie, origin: ORIGIN, 'x-csrf-token': csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extraHeaders },
            payload: body === undefined ? undefined : JSON.stringify(body),
          });
          const parse = () => {
            try {
              return res.json();
            } catch {
              return res.body;
            }
          };
          return { status: res.statusCode, json: parse(), headers: res.headers };
        },
      };
    },
    async stop() {
      await app.stop();
      await fake.stop();
      await disposeStore(store);
      await rm(dataDir, { recursive: true, force: true });
    },
    /** Simulate a process restart: new app on the same database and Discord state. */
    async restart() {
      await app.stop();
      return startHarness({ world, store, dataDir, env: opts.env });
    },
  };
  return h;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
