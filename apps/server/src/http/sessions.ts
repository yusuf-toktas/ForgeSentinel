import type { ApiUser } from '@forge/shared';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Db } from '../db';
import { sessions } from '../db/schema';
import { randomToken, sha256 } from '../core/crypto';

export interface SessionRecord {
  id: string;
  userId: string;
  user: ApiUser;
  csrfToken: string;
  authenticatedAt: Date;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  ip: string | null;
  userAgent: string | null;
}

const CACHE_MS = 30_000;
const TOUCH_MS = 5 * 60_000;

/**
 * Server-side sessions. The browser holds a random 256-bit token; the database stores only its
 * SHA-256, so a database leak does not expose usable sessions.
 */
export class SessionService {
  private cache = new Map<string, { record: SessionRecord; at: number }>();

  constructor(
    private readonly db: Db,
    private readonly ttlHours: number,
    private readonly idleHours: number,
  ) {}

  async create(user: ApiUser, ip: string | null, userAgent: string | null): Promise<{ token: string; record: SessionRecord }> {
    const token = randomToken(32);
    const now = new Date();
    const record: SessionRecord = {
      id: sha256(token),
      userId: user.id,
      user,
      csrfToken: randomToken(24),
      authenticatedAt: now,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + this.ttlHours * 3_600_000),
      ip,
      userAgent: userAgent?.slice(0, 300) ?? null,
    };
    await this.db.insert(sessions).values(record);
    return { token, record };
  }

  async get(token: string | undefined): Promise<SessionRecord | null> {
    if (!token || token.length < 20 || token.length > 100) return null;
    const id = sha256(token);
    const now = Date.now();
    const cached = this.cache.get(id);
    let record = cached && now - cached.at < CACHE_MS ? cached.record : null;
    if (!record) {
      const [row] = await this.db.select().from(sessions).where(eq(sessions.id, id));
      if (!row) return null;
      record = row as SessionRecord;
    }
    const idleExpired = now - record.lastSeenAt.getTime() > this.idleHours * 3_600_000;
    if (record.expiresAt.getTime() <= now || idleExpired) {
      await this.revoke(id);
      return null;
    }
    if (now - record.lastSeenAt.getTime() > TOUCH_MS) {
      record = { ...record, lastSeenAt: new Date(now) };
      await this.db.update(sessions).set({ lastSeenAt: record.lastSeenAt }).where(eq(sessions.id, id));
    }
    this.cache.set(id, { record, at: cached && record === cached.record ? cached.at : now });
    return record;
  }

  async markReauthenticated(id: string, user: ApiUser): Promise<void> {
    await this.db.update(sessions).set({ authenticatedAt: new Date(), user }).where(eq(sessions.id, id));
    this.cache.delete(id);
  }

  async revoke(id: string): Promise<void> {
    this.cache.delete(id);
    await this.db.delete(sessions).where(eq(sessions.id, id));
  }

  async revokeForUser(userId: string, sessionId: string): Promise<boolean> {
    this.cache.delete(sessionId);
    const rows = await this.db.delete(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId))).returning({ id: sessions.id });
    return rows.length > 0;
  }

  async revokeAll(userId: string): Promise<number> {
    for (const [id, c] of this.cache) if (c.record.userId === userId) this.cache.delete(id);
    const rows = await this.db.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
    return rows.length;
  }

  async list(userId: string) {
    return this.db
      .select({ id: sessions.id, createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt, ip: sessions.ip, userAgent: sessions.userAgent, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.lastSeenAt));
  }

  async cleanup(): Promise<number> {
    const rows = await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date())).returning({ id: sessions.id });
    return rows.length;
  }
}
