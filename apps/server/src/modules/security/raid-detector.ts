/**
 * Join-wave analysis (pure, testable). Raw volume alone escalates only at the "high" threshold;
 * otherwise "high" needs volume plus at least one corroborating signal (young accounts, similar
 * names, one invite), which keeps false positives down during legitimate spikes (e.g. a release).
 */
export interface JoinSample {
  userId: string;
  at: number;
  accountAgeDays: number;
  hasAvatar: boolean;
  username: string;
  inviteCode: string | null;
}

export interface RaidThresholds {
  windowSeconds: number;
  elevatedJoins: number;
  highJoins: number;
  newAccountDays: number;
  newAccountRatio: number;
}

export type RaidLevel = 'normal' | 'elevated' | 'high';

export interface RaidAssessment {
  level: RaidLevel;
  joins: number;
  newAccountRatio: number;
  defaultAvatarRatio: number;
  similarNameRatio: number;
  topInviteShare: number;
  signals: string[];
}

function nameStem(username: string): string {
  return username.toLowerCase().replace(/[\d_.-]+/g, '').slice(0, 6);
}

export function assessWave(samples: JoinSample[], t: RaidThresholds, now = Date.now()): RaidAssessment {
  const recent = samples.filter((s) => now - s.at <= t.windowSeconds * 1000);
  const joins = recent.length;
  const ratio = (n: number) => (joins ? n / joins : 0);
  const newAccountRatio = ratio(recent.filter((s) => s.accountAgeDays < t.newAccountDays).length);
  const defaultAvatarRatio = ratio(recent.filter((s) => !s.hasAvatar).length);
  const stems = new Map<string, number>();
  for (const s of recent) {
    const stem = nameStem(s.username);
    if (stem.length >= 3) stems.set(stem, (stems.get(stem) ?? 0) + 1);
  }
  const similarNameRatio = ratio(Math.max(0, ...[...stems.values()].filter((n) => n >= 3)));
  const invites = new Map<string, number>();
  for (const s of recent) if (s.inviteCode) invites.set(s.inviteCode, (invites.get(s.inviteCode) ?? 0) + 1);
  const topInviteShare = ratio(Math.max(0, ...invites.values()));

  const signals: string[] = [];
  if (newAccountRatio >= t.newAccountRatio) signals.push('young_accounts');
  if (similarNameRatio >= 0.5) signals.push('similar_names');
  if (topInviteShare >= 0.8 && joins >= 5) signals.push('single_invite');
  if (defaultAvatarRatio >= 0.8 && joins >= 5) signals.push('default_avatars');

  let level: RaidLevel = 'normal';
  if (joins >= t.highJoins || (joins >= t.elevatedJoins && signals.length >= 1)) level = 'high';
  else if (joins >= t.elevatedJoins) level = 'elevated';
  return { level, joins, newAccountRatio, defaultAvatarRatio, similarNameRatio, topInviteShare, signals };
}
