import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { guildCounters } from '../db/schema';

/** Atomic per-guild sequence (case numbers, ticket numbers, suggestion numbers). */
export async function nextCounter(db: Db, guildId: string, name: string): Promise<number> {
  const [row] = await db
    .insert(guildCounters)
    .values({ guildId, name, value: 1 })
    .onConflictDoUpdate({ target: [guildCounters.guildId, guildCounters.name], set: { value: sql`${guildCounters.value} + 1` } })
    .returning({ value: guildCounters.value });
  return row!.value;
}
