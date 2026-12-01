import { formatDuration } from '@forge/shared';

export const fmtNumber = (n: number | null | undefined, locale: string) => (n === null || n === undefined ? '—' : new Intl.NumberFormat(locale).format(n));

export function fmtDate(value: string | Date | null | undefined, locale: string, withTime = true): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  return new Intl.DateTimeFormat(locale, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
}

export function fmtRelative(value: string | Date | null | undefined, locale: string): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  const diff = (d.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return fmtDate(d, locale, false);
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export const fmtDuration = (seconds: number | null | undefined) => (seconds ? formatDuration(seconds) : '—');

export const hexColor = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

export const avatarUrl = (user: { id: string; avatar: string | null }, size = 64) =>
  user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=${size}` : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;

export const guildIcon = (icon: string | null) => icon;

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');
