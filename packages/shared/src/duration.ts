const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
};

/**
 * Parse "90s", "10m", "2h30m", "1d", "1w2d" (also "1 d 2 h") into seconds. Returns null when the
 * text is not a duration. A bare number is treated as minutes.
 */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text) * 60;
  const re = /(\d+)(w|d|h|m|s)/g;
  let total = 0;
  let consumed = 0;
  for (const m of text.matchAll(re)) {
    total += Number(m[1]) * UNIT_SECONDS[m[2]!]!;
    consumed += m[0].length;
  }
  return consumed === text.length && total > 0 ? total : null;
}

/** 93784 → "1d 2h 3m" (largest three units). */
export function formatDuration(totalSeconds: number, maxParts = 3): string {
  if (totalSeconds <= 0) return '0s';
  const parts: string[] = [];
  let rest = Math.floor(totalSeconds);
  for (const [unit, size] of [
    ['w', 604800],
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ] as const) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)}${unit}`);
      rest %= size;
    }
    if (parts.length === maxParts) break;
  }
  return parts.join(' ');
}
