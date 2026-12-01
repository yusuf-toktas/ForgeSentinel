/** XP needed to go from `level` to `level + 1` (same curve many communities already know). */
export const xpForLevel = (level: number): number => 5 * level * level + 50 * level + 100;

/** Total XP required to reach `level` from 0. */
export function totalXpForLevel(level: number): number {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpForLevel(l);
  return total;
}

export function levelFromXp(xp: number): { level: number; xpInLevel: number; xpForNext: number } {
  let level = 0;
  let rest = Math.max(0, xp);
  while (rest >= xpForLevel(level)) {
    rest -= xpForLevel(level);
    level++;
    if (level > 1000) break;
  }
  return { level, xpInLevel: rest, xpForNext: xpForLevel(level) };
}

/** Effective multiplier: best matching role multiplier × channel multiplier (0 disables XP). */
export function multiplierFor(multipliers: { type: 'role' | 'channel'; id: string; multiplier: number }[], roleIds: Iterable<string>, channelId: string): number {
  const roles = new Set(roleIds);
  const roleMs = multipliers.filter((m) => m.type === 'role' && roles.has(m.id)).map((m) => m.multiplier);
  const channel = multipliers.find((m) => m.type === 'channel' && m.id === channelId)?.multiplier ?? 1;
  const role = roleMs.length ? Math.max(...roleMs) : 1;
  return role * channel;
}
