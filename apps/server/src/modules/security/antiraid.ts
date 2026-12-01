import type { ModuleConfig } from '@forge/shared';
import type { Guild, GuildMember, Invite } from 'discord.js';
import type { Core } from '../../types';
import type { VerificationService } from '../verification/service';
import type { IncidentService } from './incidents';
import type { LockdownService } from './lockdown';
import type { QuarantineService } from './quarantine';
import { assessWave, type JoinSample, type RaidAssessment, type RaidLevel } from './raid-detector';

interface GuildRaidState {
  samples: JoinSample[];
  level: RaidLevel;
  incidentId: number | null;
  lastSuspiciousAt: number;
  handled: Set<string>;
  invites: Map<string, number>;
  lastAssessment: RaidAssessment | null;
}

const MAX_SAMPLES = 500;

/**
 * Anti-raid. Tracks join waves per guild in memory, raises the security level, and applies only
 * reversible responses automatically (verification gate, quarantine, invite pause, optional
 * lockdown). Bans/kicks of a wave are offered to staff in the incident view — never automatic.
 */
export class AntiRaidService {
  private states = new Map<string, GuildRaidState>();
  private calmTimer: NodeJS.Timeout;

  constructor(
    private readonly core: Core,
    private readonly incidents: IncidentService,
    private readonly verification: VerificationService,
    private readonly quarantine: QuarantineService,
    private readonly lockdown: LockdownService,
  ) {
    verification.raidLevel = (guildId) => this.states.get(guildId)?.level ?? 'normal';
    this.calmTimer = setInterval(() => void this.calmDown(), 30_000);
    this.calmTimer.unref();
  }

  stop(): void {
    clearInterval(this.calmTimer);
  }

  private state(guildId: string): GuildRaidState {
    let s = this.states.get(guildId);
    if (!s) {
      s = { samples: [], level: 'normal', incidentId: null, lastSuspiciousAt: 0, handled: new Set(), invites: new Map(), lastAssessment: null };
      this.states.set(guildId, s);
    }
    return s;
  }

  snapshot(guildId: string) {
    const s = this.states.get(guildId);
    return {
      level: s?.level ?? 'normal',
      incidentId: s?.incidentId ?? null,
      assessment: s?.lastAssessment ?? null,
      recentJoins: (s?.samples ?? []).slice(-50).reverse(),
    };
  }

  // ── Invite tracking (which invite a member used) ────────────────────────────────────────
  async cacheInvites(guild: Guild): Promise<void> {
    const invites = await guild.invites.fetch().catch(() => null);
    if (!invites) return;
    const s = this.state(guild.id);
    s.invites = new Map(invites.map((i) => [i.code, i.uses ?? 0]));
  }

  onInviteCreate(invite: Invite): void {
    if (invite.guild) this.state(invite.guild.id).invites.set(invite.code, invite.uses ?? 0);
  }

  onInviteDelete(invite: Invite): void {
    if (invite.guild) this.state(invite.guild.id).invites.delete(invite.code);
  }

  private async detectInvite(guild: Guild, s: GuildRaidState): Promise<string | null> {
    const fresh = await guild.invites.fetch({ cache: false }).catch(() => null);
    if (!fresh) return null;
    let used: string | null = null;
    for (const inv of fresh.values()) {
      const before = s.invites.get(inv.code) ?? 0;
      if ((inv.uses ?? 0) > before) used = inv.code;
    }
    s.invites = new Map(fresh.map((i) => [i.code, i.uses ?? 0]));
    return used;
  }

  // ── Detection ───────────────────────────────────────────────────────────────────────────
  /** Called first on every join; returns the level so other modules can react. */
  async onMemberJoin(member: GuildMember): Promise<RaidLevel> {
    if (member.user.bot) return this.state(member.guild.id).level;
    const cfg = await this.core.configs.get(member.guild.id, 'antiraid');
    const s = this.state(member.guild.id);
    if (!cfg.enabled) return 'normal';
    const now = Date.now();
    const inWindow = s.samples.filter((x) => now - x.at <= cfg.windowSeconds * 1000).length;
    // Only spend an API call on invite detection when a wave may be forming.
    const inviteCode = inWindow + 1 >= Math.min(3, cfg.elevatedJoins) ? await this.detectInvite(member.guild, s) : null;
    s.samples.push({
      userId: member.id,
      at: now,
      accountAgeDays: (now - member.user.createdTimestamp) / 86_400_000,
      hasAvatar: Boolean(member.user.avatar),
      username: member.user.username,
      inviteCode,
    });
    if (s.samples.length > MAX_SAMPLES) s.samples.splice(0, s.samples.length - MAX_SAMPLES);
    const assessment = assessWave(s.samples, cfg, now);
    s.lastAssessment = assessment;
    const previous = s.level;
    if (assessment.level !== 'normal') s.lastSuspiciousAt = now;
    // Levels only go up here; they come down after the calm period.
    if (rank(assessment.level) > rank(s.level)) {
      s.level = assessment.level;
      this.core.events.emit('security.level', { guildId: member.guild.id, level: s.level, previous });
      await this.onEscalation(member.guild, s, assessment, cfg.observeOnly);
    }
    if (s.level !== 'normal' && !cfg.observeOnly) await this.respond(member.guild, s, cfg);
    return s.level;
  }

  private async onEscalation(guild: Guild, s: GuildRaidState, a: RaidAssessment, observeOnly: boolean): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'antiraid');
    const summary = `${a.joins} joins in ${cfg.windowSeconds}s · young accounts ${Math.round(a.newAccountRatio * 100)}% · default avatars ${Math.round(a.defaultAvatarRatio * 100)}% · similar names ${Math.round(a.similarNameRatio * 100)}% · top invite ${Math.round(a.topInviteShare * 100)}%${a.signals.length ? ` · signals: ${a.signals.join(', ')}` : ''}`;
    const members = s.samples.filter((x) => Date.now() - x.at <= cfg.windowSeconds * 1000).map((x) => x.userId);
    if (s.incidentId) {
      await this.incidents.addActions(guild.id, s.incidentId, [{ action: `level_${s.level}`, ok: true, at: new Date().toISOString() }], {
        severity: s.level === 'high' ? 'critical' : 'high',
        summary,
        details: { assessment: a, members },
      });
      return;
    }
    const row = await this.incidents.create(
      guild.id,
      {
        kind: 'raid',
        severity: s.level === 'high' ? 'critical' : 'high',
        title: `Possible raid · level ${s.level}`,
        summary,
        observeOnly,
        details: { assessment: a, members },
      },
      { channelId: cfg.alertChannelId, roleIds: cfg.alertRoleIds },
    );
    s.incidentId = row.id;
    this.core.stats.inc(guild.id, 'raids', s.level);
  }

  /** Apply the configured reversible response to everyone in the current wave. */
  private async respond(guild: Guild, s: GuildRaidState, cfg: ModuleConfig<'antiraid'>): Promise<void> {
    const me = guild.members.me;
    if (!me) return;
    const action: 'none' | 'verify' | 'quarantine' = s.level === 'high' ? cfg.actions.high : cfg.actions.elevated;
    const wave = s.samples.filter((x) => Date.now() - x.at <= cfg.windowSeconds * 1000 && !s.handled.has(`${action}:${x.userId}`));
    const actions: { action: string; target?: string; ok: boolean; error?: string; at: string }[] = [];
    const verificationCfg = await this.core.configs.get(guild.id, 'verification');
    for (const sample of wave) {
      if (action === 'none') break;
      const member = guild.members.cache.get(sample.userId);
      if (!member) continue;
      s.handled.add(`${action}:${sample.userId}`);
      if (action === 'verify') {
        if (!verificationCfg.unverifiedRoleId) {
          actions.push({ action: 'verify', target: member.id, ok: false, error: 'No unverified role configured', at: new Date().toISOString() });
          continue;
        }
        const row = await this.verification.gate(member, verificationCfg.unverifiedRoleId, 60, ['raid_wave'], true).catch(() => null);
        actions.push({ action: 'verify', target: member.id, ok: Boolean(row), at: new Date().toISOString() });
      } else {
        const r = await this.quarantine.apply(guild, member, { reason: `Raid wave (incident #${s.incidentId ?? '?'})`, source: 'antiraid', incidentId: s.incidentId, actor: me });
        actions.push({ action: 'quarantine', target: member.id, ok: r.ok, error: r.error, at: new Date().toISOString() });
      }
    }
    if (s.level === 'high') {
      if (cfg.actions.autoLockdown) {
        const lock = await this.lockdown.activate(guild, { reason: `Raid detected (incident #${s.incidentId})`, trigger: 'auto', actorId: me.id }).catch((err: Error) => ({ error: err.message }) as const);
        if (!('error' in lock) && !lock.alreadyActive) actions.push({ action: 'lockdown', ok: true, at: new Date().toISOString() });
      } else if (cfg.actions.pauseInvites && !s.handled.has('invites')) {
        s.handled.add('invites');
        const until = new Date(Date.now() + 2 * 3_600_000);
        const ok = await guild.setIncidentActions({ invitesDisabledUntil: until }).then(() => true, () => false);
        actions.push({ action: 'pause_invites_2h', ok, at: new Date().toISOString() });
      }
    }
    if (s.incidentId && actions.length) await this.incidents.addActions(guild.id, s.incidentId, actions);
  }

  /** After `calmMinutes` without suspicious joins the level returns to normal. */
  private async calmDown(): Promise<void> {
    for (const [guildId, s] of this.states) {
      if (s.level === 'normal') {
        if (s.samples.length && Date.now() - s.samples[s.samples.length - 1]!.at > 3_600_000) s.samples = [];
        continue;
      }
      const cfg = await this.core.configs.get(guildId, 'antiraid');
      if (Date.now() - s.lastSuspiciousAt < cfg.calmMinutes * 60_000) continue;
      const previous = s.level;
      s.level = 'normal';
      s.handled.clear();
      this.core.events.emit('security.level', { guildId, level: 'normal', previous });
      if (s.incidentId) await this.incidents.addActions(guildId, s.incidentId, [{ action: 'level_normal', ok: true, at: new Date().toISOString() }]);
      s.incidentId = null;
    }
  }

  setLevel(guildId: string, level: RaidLevel): void {
    const s = this.state(guildId);
    const previous = s.level;
    s.level = level;
    if (level === 'normal') {
      s.handled.clear();
      s.incidentId = null;
    } else s.lastSuspiciousAt = Date.now();
    this.core.events.emit('security.level', { guildId, level, previous });
  }
}

const rank = (l: RaidLevel) => (l === 'high' ? 2 : l === 'elevated' ? 1 : 0);
