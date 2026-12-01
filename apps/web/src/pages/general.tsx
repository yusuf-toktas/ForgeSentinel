import {
  BINDABLE_PRESETS,
  DANGEROUS_PERMISSIONS,
  DASHBOARD_PERMISSIONS,
  DISCORD_PERMISSION_NAMES,
  FOUNDER_ONLY,
  PERMISSION_PRESETS,
  bitsToPermissions,
  type CaseDTO,
  type DashboardPermission,
  type DiscordPermissionName,
  type GuildRoleDTO,
  type IncidentDTO,
  type Paginated,
} from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  BadgeCheck,
  CircleCheck,
  Clock,
  DatabaseBackup,
  Eye,
  Gavel,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Scale,
  ShieldAlert,
  ShieldOff,
  Siren,
  Ticket,
  Trash2,
  TriangleAlert,
  UserX,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { TimeSeries } from '../components/charts';
import { ConfirmButton, Dialog, Drawer } from '../components/dialog';
import { Checkbox, ColorInput, Field, FormSection, Select, Switch, TextInput } from '../components/form';
import { ModActionDialog, type ModActionType } from '../components/mod-actions';
import { RoleChip, RoleSelect } from '../components/pickers';
import { DataTable, Pagination, SearchInput } from '../components/table';
import { Tabs } from '../components/tabs';
import { Avatar, Badge, Button, EmptyState, ErrorState, KeyValue, PageHeader, PageSkeleton, Panel, Spinner } from '../components/ui';
import { cx, fmtDate, fmtNumber, fmtRelative, hexColor } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { SaveBar, useModuleConfig } from '../lib/module';

// ── Overview ──────────────────────────────────────────────────────────────────────────────

export interface SecurityOverview {
  level: 'normal' | 'elevated' | 'high';
  lockdown: { id: number; reason: string | null; trigger: string; activatedAt: string; expiresAt: string | null } | null;
  openIncidents: number;
  recentIncidents: IncidentDTO[];
  protections: {
    antiraid: { enabled: boolean; observeOnly: boolean };
    antinuke: { enabled: boolean; observeOnly: boolean; response: string };
    antiscam: { enabled: boolean; action: string };
    automod: { enabled: boolean };
    lockdown: { pauseInvites: boolean; autoExpireMinutes: number };
  };
  botHighestRole: { id: string; name: string; position: number };
  membersAboveBot: { id: string; tag: string }[];
  feeds: { url: string; domains: number; lastSuccess: string | null; lastError: string | null }[];
}

interface Attention {
  key: string;
  tone: 'danger' | 'warn' | 'info';
  icon: LucideIcon;
  title: string;
  body?: ReactNode;
  to?: string;
  action?: string;
}

const TONE_CLASS = { danger: 'text-danger', warn: 'text-warn', info: 'text-info' };

export function OverviewPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const sec = useGuildGet<SecurityOverview>('security', '/security/overview', { enabled: g.can('security.view') });
  const appeals = useGuildGet<unknown[]>('appeals', '/appeals?status=pending', { enabled: g.can('appeals.view') });
  const reviews = useGuildGet<unknown[]>('verifications', '/verifications?status=manual_pending', { enabled: g.can('community.view') });
  const tickets = useGuildGet<{ openNow: number }>('tickets', '/tickets/stats', { enabled: g.can('tickets.view') });
  const health = useGuildGet<{ jobs: { recentFailures: unknown[] }; backups: { last: { createdAt: string } | null } }>('health', '/system/health', { enabled: g.can('system.view') });
  const cases = useGuildGet<Paginated<CaseDTO>>('cases', '/cases?pageSize=6', { enabled: g.can('moderation.view') });
  const analytics = useGuildGet<{ series: Record<string, { bucket: string; value: number }[]>; totals: Record<string, number> }>('analytics', '/analytics/overview', { enabled: g.can('analytics.view') });
  const base = `/g/${g.guildId}`;

  const items: Attention[] = [];
  const s = sec.data;
  if (s?.lockdown) items.push({ key: 'lockdown', tone: 'danger', icon: Lock, title: t('Lockdown is active'), body: s.lockdown.reason ?? undefined, to: `${base}/security/lockdown`, action: t('Review lockdown') });
  if (s && s.openIncidents > 0) items.push({ key: 'incidents', tone: 'warn', icon: Siren, title: t('{n} security incident(s) waiting for review', { n: s.openIncidents }), to: `${base}/security/incidents`, action: t('Review incidents') });
  if (g.bot.missingPermissions.length)
    items.push({
      key: 'perms',
      tone: 'warn',
      icon: KeyRound,
      title: t('The bot is missing permissions it needs'),
      body: g.bot.missingPermissions.join(', '),
      to: `${base}/roles`,
      action: t('Check roles'),
    });
  if (s) {
    const off = (['antiraid', 'antinuke', 'antiscam', 'automod'] as const).filter((k) => !s.protections[k].enabled);
    const names = { antiraid: t('Anti-raid'), antinuke: t('Anti-nuke'), antiscam: t('Anti-scam'), automod: t('AutoMod') };
    if (off.length) items.push({ key: 'off', tone: 'warn', icon: ShieldOff, title: t('Some protections are turned off'), body: off.map((k) => names[k]).join(', '), to: `${base}/security`, action: t('Open security center') });
    const observe = (['antiraid', 'antinuke'] as const).filter((k) => s.protections[k].enabled && s.protections[k].observeOnly);
    if (observe.length)
      items.push({ key: 'observe', tone: 'info', icon: Eye, title: t('Observe mode: detections alert staff but take no action'), body: observe.map((k) => names[k]).join(', '), to: `${base}/security/${observe[0]}`, action: t('Review settings') });
    if (s.membersAboveBot.length)
      items.push({
        key: 'above',
        tone: 'info',
        icon: ShieldAlert,
        title: t('{n} member(s) rank at or above the bot', { n: s.membersAboveBot.length }),
        body: t('Protection cannot act on them. Move the bot role higher if they should be covered.'),
        to: `${base}/security`,
      });
    const failing = s.feeds.filter((f) => f.lastError);
    if (failing.length) items.push({ key: 'feeds', tone: 'warn', icon: TriangleAlert, title: t('A phishing-domain feed failed to update'), body: failing[0]!.lastError ?? undefined, to: `${base}/security/antiscam` });
  }
  if (appeals.data?.length) items.push({ key: 'appeals', tone: 'info', icon: Scale, title: t('{n} ban appeal(s) waiting', { n: appeals.data.length }), to: `${base}/moderation/appeals`, action: t('Review appeals') });
  if (reviews.data?.length) items.push({ key: 'reviews', tone: 'info', icon: BadgeCheck, title: t('{n} member(s) waiting for manual verification', { n: reviews.data.length }), to: `${base}/community/verification`, action: t('Review members') });
  if (tickets.data?.openNow) items.push({ key: 'tickets', tone: 'info', icon: Ticket, title: t('{n} open ticket(s)', { n: tickets.data.openNow }), to: `${base}/community/tickets`, action: t('Open tickets') });
  if (health.data?.jobs.recentFailures.length) items.push({ key: 'jobs', tone: 'warn', icon: TriangleAlert, title: t('{n} background job(s) failed this week', { n: health.data.jobs.recentFailures.length }), to: `${base}/management/health` });
  if (health.data) {
    const last = health.data.backups.last;
    if (!last || Date.now() - new Date(last.createdAt).getTime() > 3 * 86_400_000)
      items.push({ key: 'backup', tone: 'warn', icon: DatabaseBackup, title: last ? t('The last backup is older than three days') : t('No backup exists for this server yet'), to: `${base}/management/backups`, action: t('Open backups') });
  }
  const loading = sec.isLoading || appeals.isLoading || health.isLoading;
  const series = analytics.data?.series ?? {};

  return (
    <>
      <PageHeader title={t('Overview')} description={t('What needs attention in {server} right now.', { server: g.guild.name })} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel title={t('Needs attention')}>
          {loading ? (
            <Spinner />
          ) : items.length ? (
            <ul className="divide-y divide-line">
              {items.map((i) => (
                <li key={i.key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <i.icon aria-hidden className={cx('mt-0.5 size-5 shrink-0', TONE_CLASS[i.tone])} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{i.title}</p>
                    {i.body && <p className="text-sm break-words text-muted">{i.body}</p>}
                  </div>
                  {i.to && (
                    <Link to={i.to} className="shrink-0 text-sm font-medium text-gold-ink hover:underline">
                      {i.action ?? t('Open')}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-3">
              <CircleCheck aria-hidden className="size-6 text-olive-ink" />
              <div>
                <p className="font-medium">{t('All clear')}</p>
                <p className="text-sm text-muted">{t('No open incidents, appeals or problems that need you.')}</p>
              </div>
            </div>
          )}
        </Panel>
        <div className="space-y-6">
          {g.can('analytics.view') && (
            <Panel>
              {analytics.isLoading ? (
                <Spinner />
              ) : (
                <TimeSeries
                  title={t('Joins and leaves, last 30 days')}
                  series={[
                    { key: 'join', label: t('Joined'), points: series['members.join'] ?? [] },
                    { key: 'leave', label: t('Left'), points: series['members.leave'] ?? [] },
                  ]}
                  height={180}
                />
              )}
            </Panel>
          )}
          {g.can('moderation.view') && (
            <Panel title={t('Recent moderation')} actions={<Link to={`${base}/moderation/cases`} className="text-sm text-gold-ink hover:underline">{t('All cases')}</Link>}>
              {cases.data?.items.length ? (
                <ul className="space-y-2">
                  {cases.data.items.map((c) => (
                    <li key={c.id} className="flex items-baseline justify-between gap-3 text-sm">
                      <Link to={`${base}/moderation/cases/${c.caseNumber}`} className="min-w-0 truncate hover:underline">
                        <span className="num text-faint">#{c.caseNumber}</span> <CaseTypeLabel type={c.type} /> · {c.targetTag}
                      </Link>
                      <span className="shrink-0 text-faint">{fmtRelative(c.createdAt, locale)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t('No moderation actions yet.')}</p>
              )}
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

export function CaseTypeLabel({ type }: { type: string }) {
  const { t } = useI18n();
  const map: Record<string, string> = {
    warn: t('Warning'),
    unwarn: t('Warning removed'),
    timeout: t('Timeout'),
    untimeout: t('Timeout removed'),
    kick: t('Kick'),
    ban: t('Ban'),
    tempban: t('Temporary ban'),
    unban: t('Unban'),
    note: t('Note'),
    nick: t('Nickname change'),
    role_add: t('Role added'),
    role_remove: t('Role removed'),
    purge: t('Messages purged'),
    slowmode: t('Slowmode'),
    lock: t('Channel locked'),
    unlock: t('Channel unlocked'),
    quarantine: t('Quarantine'),
    unquarantine: t('Quarantine lifted'),
  };
  return <>{map[type] ?? type}</>;
}

// ── Members ───────────────────────────────────────────────────────────────────────────────

interface MemberRow {
  id: string;
  username: string;
  displayName: string;
  avatar: string;
  bot: boolean;
  joinedAt: string | null;
  createdAt: string;
  roles: string[];
  timedOutUntil: string | null;
  pending: boolean;
}

interface MemberDetail {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string;
  bot: boolean;
  createdAt: string;
  member: { displayName: string; nickname: string | null; joinedAt: string | null; roles: string[]; timedOutUntil: string | null; pending: boolean } | null;
  cases: Record<string, number>;
  xp: { xp: number; level: number; messages: number; voiceMinutes: number } | null;
  verification: { status: string; riskScore: number; createdAt: string } | null;
  quarantined: boolean;
  risk: { score: number; reasons: string[] };
}

export function useRiskReason() {
  const { t } = useI18n();
  return (r: string) => {
    const days = /^account_younger_than_(\d+)_days?$/.exec(r);
    if (r === 'account_younger_than_1_day') return t('Account is less than a day old');
    if (days) return t('Account is younger than {n} days', { n: days[1]! });
    const map: Record<string, string> = {
      default_avatar: t('Uses the default avatar'),
      generated_username: t('Username looks generated'),
      empty_profile: t('Empty profile'),
      joined_during_elevated_raid_level: t('Joined while the raid level was elevated'),
      joined_during_high_raid_level: t('Joined while the raid level was high'),
      previously_quarantined: t('Was quarantined before'),
      manual_from_incident: t('Sent to verification from an incident'),
    };
    return map[r] ?? r;
  };
}

export function MembersPage() {
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ q: '', roleId: '', filter: 'all', page: '1' });
  const [selected, setSelected] = useState<string | null>(null);
  const list = useGuildGet<Paginated<MemberRow> & { cached: number; memberCount: number }>('members', `/members${qs({ q: f.q, roleId: f.roleId, filter: f.filter, page: f.page, pageSize: 50 })}`, { placeholderData: (prev) => prev });
  const filters = [
    { value: 'all', label: t('Everyone') },
    { value: 'new', label: t('Joined this week') },
    { value: 'timedout', label: t('Timed out') },
    { value: 'bots', label: t('Bots') },
  ];
  return (
    <>
      <PageHeader title={t('Members')} description={t('Search members, check their history and act on them.')} />
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Name, username or ID')} />
        <div className="w-48">
          <Select aria-label={t('Filter')} value={f.filter} onChange={(e) => setF({ filter: e.target.value })} options={filters} />
        </div>
        <div className="w-56">
          <RoleSelect value={f.roleId || null} onChange={(v) => setF({ roleId: v })} label={t('Only members with role')} />
        </div>
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} retry={() => void list.refetch()} />
        ) : (
          <>
            {list.data!.cached < list.data!.memberCount && (
              <p className="mb-3 text-sm text-muted">{t('Showing the {n} members the bot has loaded out of {total}. The list fills in as members are active.', { n: fmtNumber(list.data!.cached, locale), total: fmtNumber(list.data!.memberCount, locale) })}</p>
            )}
            <DataTable
              caption={t('Members')}
              rows={list.data!.items}
              rowKey={(m) => m.id}
              onRowClick={(m) => setSelected(m.id)}
              empty={<EmptyState icon={Users} title={t('No members match')} body={t('Try a different search or filter.')} />}
              columns={[
                {
                  key: 'member',
                  header: t('Member'),
                  cell: (m) => (
                    <span className="flex items-center gap-2.5">
                      <Avatar src={m.avatar} name={m.displayName} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{m.displayName}</span>
                        <span className="block truncate text-sm text-muted">@{m.username}</span>
                      </span>
                    </span>
                  ),
                },
                { key: 'joined', header: t('Joined'), cell: (m) => <span className="text-sm">{fmtRelative(m.joinedAt, locale)}</span> },
                { key: 'age', header: t('Account created'), hideOnMobile: true, cell: (m) => <span className="text-sm">{fmtDate(m.createdAt, locale, false)}</span> },
                {
                  key: 'roles',
                  header: t('Roles'),
                  hideOnMobile: true,
                  cell: (m) => (
                    <span className="flex flex-wrap gap-1">
                      {m.roles.slice(0, 3).map((r) => (
                        <RoleChip key={r} id={r} />
                      ))}
                      {m.roles.length > 3 && <span className="text-sm text-faint">+{m.roles.length - 3}</span>}
                    </span>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status'),
                  cell: (m) =>
                    m.timedOutUntil && new Date(m.timedOutUntil) > new Date() ? (
                      <Badge tone="warn" icon={Clock}>
                        {t('Timed out')}
                      </Badge>
                    ) : m.pending ? (
                      <Badge tone="info">{t('Screening')}</Badge>
                    ) : m.bot ? (
                      <Badge>{t('Bot')}</Badge>
                    ) : null,
                },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={50} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
      {selected && <MemberDrawer userId={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

export function MemberDrawer({ userId, onClose }: { userId: string; onClose(): void }) {
  const g = useGuild();
  const { t, locale } = useI18n();
  const riskReason = useRiskReason();
  const [action, setAction] = useState<ModActionType | null>(null);
  const q = useGuildGet<MemberDetail>('member', `/members/${userId}`);
  const quarantine = useGuildAction<{ reason: string }>('POST', '/quarantines', { body: (v) => ({ userId, reason: v.reason }), invalidate: ['member', 'security'], success: t('Member quarantined') });
  const release = useGuildAction('POST', `/quarantines/${userId}/release`, { invalidate: ['member', 'security'], success: t('Member released from quarantine') });
  const d = q.data;
  const caseTotal = d ? Object.values(d.cases).reduce((a, b) => a + b, 0) : 0;
  return (
    <Drawer open onOpenChange={(v) => !v && onClose()} title={d?.member?.displayName ?? d?.globalName ?? d?.username ?? t('Member')}>
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        d && (
          <div className="space-y-6">
            <div className="flex items-center gap-3">
              <Avatar src={d.avatar} name={d.username} className="size-14 rounded-full text-xl" />
              <div>
                <p className="font-semibold">@{d.username}</p>
                <p className="num text-sm text-muted">{d.id}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {!d.member && <Badge tone="warn">{t('Not in the server')}</Badge>}
                  {d.quarantined && <Badge tone="danger">{t('Quarantined')}</Badge>}
                  {d.bot && <Badge>{t('Bot')}</Badge>}
                </div>
              </div>
            </div>
            <KeyValue
              items={[
                [t('Account created'), fmtDate(d.createdAt, locale)],
                [t('Joined'), d.member?.joinedAt ? fmtDate(d.member.joinedAt, locale) : '—'],
                [t('Timed out until'), d.member?.timedOutUntil && new Date(d.member.timedOutUntil) > new Date() ? fmtDate(d.member.timedOutUntil, locale) : '—'],
                [t('Level'), d.xp ? t('Level {level} · {xp} XP', { level: d.xp.level, xp: fmtNumber(d.xp.xp, locale) }) : '—'],
                [t('Verification'), d.verification?.status ?? '—'],
              ]}
            />
            <section>
              <h3 className="mb-2 font-semibold">{t('Risk signals')}</h3>
              {d.risk.reasons.length ? (
                <>
                  <p className="mb-1 text-sm text-muted">{t('Score {n} of 100. Signals are hints for staff, not proof.', { n: d.risk.score })}</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm">
                    {d.risk.reasons.map((r) => (
                      <li key={r}>{riskReason(r)}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-sm text-muted">{t('No risk signals.')}</p>
              )}
            </section>
            {d.member && (
              <section>
                <h3 className="mb-2 font-semibold">{t('Roles')}</h3>
                <div className="flex flex-wrap gap-1.5">{d.member.roles.length ? d.member.roles.map((r) => <RoleChip key={r} id={r} />) : <span className="text-sm text-muted">{t('No roles')}</span>}</div>
              </section>
            )}
            {g.can('moderation.view') && (
              <section>
                <h3 className="mb-2 font-semibold">{t('History')}</h3>
                {caseTotal ? (
                  <p className="text-sm">
                    {Object.entries(d.cases)
                      .map(([type, n]) => `${n}× ${type}`)
                      .join(', ')}{' '}
                    <Link to={`/g/${g.guildId}/moderation/cases?userId=${d.id}`} className="text-gold-ink hover:underline">
                      {t('View cases')}
                    </Link>
                  </p>
                ) : (
                  <p className="text-sm text-muted">{t('No cases.')}</p>
                )}
              </section>
            )}
            {g.can('moderation.act') && (
              <section className="flex flex-wrap gap-2 border-t border-line pt-4">
                <Button size="sm" icon={TriangleAlert} onClick={() => setAction('warn')} disabled={!d.member}>
                  {t('Warn')}
                </Button>
                <Button size="sm" icon={Clock} onClick={() => setAction('timeout')} disabled={!d.member}>
                  {t('Time out')}
                </Button>
                <Button size="sm" icon={UserX} onClick={() => setAction('kick')} disabled={!d.member}>
                  {t('Kick')}
                </Button>
                <Button size="sm" variant="danger" icon={Gavel} onClick={() => setAction('ban')}>
                  {t('Ban')}
                </Button>
                <Button size="sm" variant="quiet" icon={Pencil} onClick={() => setAction('note')}>
                  {t('Note')}
                </Button>
                {g.can('security.manage') &&
                  d.member &&
                  (d.quarantined ? (
                    <ConfirmButton title={t('Release from quarantine?')} body={t('Their previous roles are restored, except roles that grant dangerous permissions unless you hold the critical security permission.')} confirmLabel={t('Release')} danger={false} onConfirm={() => release.mutateAsync()} buttonProps={{ size: 'sm', variant: 'secondary' }}>
                      {t('Release')}
                    </ConfirmButton>
                  ) : (
                    <ConfirmButton title={t('Quarantine this member?')} body={t('Their roles are saved and replaced with the quarantine role until a moderator releases them.')} confirmLabel={t('Quarantine')} onConfirm={() => quarantine.mutateAsync({ reason: t('Quarantined from the dashboard') })} buttonProps={{ size: 'sm', variant: 'secondary' }}>
                      {t('Quarantine')}
                    </ConfirmButton>
                  ))}
              </section>
            )}
          </div>
        )
      )}
      {action && <ModActionDialog open onOpenChange={(v) => !v && setAction(null)} userId={userId} initial={action} />}
    </Drawer>
  );
}

// ── Roles & permissions ───────────────────────────────────────────────────────────────────

const PERMISSION_LABELS: Partial<Record<DiscordPermissionName, string>> = {
  ManageGuild: 'Manage server',
  ModerateMembers: 'Time out members',
  ViewAuditLog: 'View audit log',
  UseVAD: 'Use voice activity',
  SendTTSMessages: 'Send text-to-speech messages',
  Stream: 'Video',
  CreateGuildExpressions: 'Create expressions',
  ManageGuildExpressions: 'Manage expressions',
  ViewGuildInsights: 'View server insights',
};
const humanize = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])/g, (m) => m.toLowerCase());
export const permissionLabel = (name: DiscordPermissionName) => PERMISSION_LABELS[name] ?? humanize(name);

export function RolesPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Roles & permissions')} description={t('Discord roles in this server, and who can use which parts of this dashboard.')} />
      <Tabs
        tabs={[
          { value: 'roles', label: t('Discord roles') },
          { value: 'access', label: t('Dashboard access'), hidden: !g.can('access.manage') },
          { value: 'temporary', label: t('Temporary roles'), hidden: !g.can('community.view') },
        ]}
      >
        {(tab) => (tab === 'roles' ? <DiscordRoles /> : tab === 'access' ? <AccessPolicy /> : <TemporaryRoles />)}
      </Tabs>
    </>
  );
}

function DiscordRoles() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const [editing, setEditing] = useState<GuildRoleDTO | null>(null);
  const roles = g.roles.filter((r) => r.id !== g.guildId);
  return (
    <Panel description={t('The bot can only manage roles below its own highest role. Roles with dangerous permissions are never handed out automatically.')}>
      <DataTable
        caption={t('Discord roles')}
        rows={roles}
        rowKey={(r) => r.id}
        columns={[
          {
            key: 'name',
            header: t('Role'),
            cell: (r) => (
              <span className="flex items-center gap-2">
                <span aria-hidden className="size-3 rounded-full" style={{ background: r.color ? hexColor(r.color) : 'var(--faint)' }} />
                <span className="font-medium">{r.name}</span>
              </span>
            ),
          },
          { key: 'members', header: t('Members'), cell: (r) => <span className="num">{fmtNumber(r.memberCount, locale)}</span> },
          {
            key: 'flags',
            header: t('Notes'),
            hideOnMobile: true,
            cell: (r) => (
              <span className="flex flex-wrap gap-1">
                {r.managed && <Badge>{t('Integration')}</Badge>}
                {r.dangerous && (
                  <Badge tone="warn" icon={TriangleAlert}>
                    {t('Privileged')}
                  </Badge>
                )}
                {!r.botCanManage && !r.managed && <Badge tone="info">{t('Above the bot')}</Badge>}
                {r.id === g.bot.userId && <Badge tone="gold">{t('Bot')}</Badge>}
              </span>
            ),
          },
          {
            key: 'edit',
            header: '',
            className: 'text-right',
            cell: (r) =>
              g.can('roles.manage') && r.botCanManage && r.position < g.me.highestRolePosition ? (
                <Button size="sm" variant="quiet" icon={Pencil} onClick={() => setEditing(r)}>
                  {t('Edit')}
                </Button>
              ) : null,
          },
        ]}
      />
      {editing && <RoleEditor role={editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function RoleEditor({ role, onClose }: { role: GuildRoleDTO; onClose(): void }) {
  const g = useGuild();
  const { t } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState(role.color ? hexColor(role.color).toUpperCase() : '#000000');
  const [hoist, setHoist] = useState(role.hoist);
  const [mentionable, setMentionable] = useState(role.mentionable);
  const [perms, setPerms] = useState<Set<DiscordPermissionName>>(new Set(bitsToPermissions(role.permissions)));
  const save = useGuildAction('PATCH', `/roles/${role.id}`, {
    body: () => ({ name, color: Number.parseInt(color.slice(1), 16) || 0, hoist, mentionable, permissions: [...perms] }),
    success: t('Role updated'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'context') });
      onClose();
    },
  });
  const myPerms = new Set(bitsToPermissions(g.me.discordPermissions));
  const isAdmin = myPerms.has('Administrator') || g.me.isOwner;
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={t('Edit role')}
      description={t('Changes apply in Discord immediately. You can only grant permissions you have yourself.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {t('Save role')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Name')}>
          <TextInput value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Colour')}>
          <ColorInput value={color} onChange={setColor} />
        </Field>
        <Checkbox checked={hoist} onChange={setHoist} label={t('Show members separately in the member list')} />
        <Checkbox checked={mentionable} onChange={setMentionable} label={t('Anyone can mention this role')} />
      </div>
      <h3 className="mt-6 mb-2 font-semibold">{t('Permissions')}</h3>
      <div className="grid max-h-[40dvh] gap-x-6 gap-y-2 overflow-y-auto pr-2 sm:grid-cols-2">
        {DISCORD_PERMISSION_NAMES.map((p) => {
          const dangerous = DANGEROUS_PERMISSIONS.includes(p);
          const locked = !perms.has(p) && !isAdmin && !myPerms.has(p);
          return (
            <label key={p} className={cx('flex items-center gap-2 text-sm', locked && 'opacity-50')}>
              <input
                type="checkbox"
                className="size-4 accent-[var(--gold)]"
                checked={perms.has(p)}
                disabled={locked || (p === 'Administrator' && !g.me.isOwner && !perms.has(p))}
                onChange={(e) =>
                  setPerms((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.add(p);
                    else n.delete(p);
                    return n;
                  })
                }
              />
              {t(permissionLabel(p))}
              {dangerous && <TriangleAlert aria-label={t('Dangerous permission')} className="size-3.5 text-warn" />}
            </label>
          );
        })}
      </div>
    </Dialog>
  );
}

const PERMISSION_GROUPS: { label: string; prefix: string[] }[] = [
  { label: 'General', prefix: ['overview', 'members', 'roles', 'builder'] },
  { label: 'Security', prefix: ['security', 'lockdown', 'incidents'] },
  { label: 'Moderation', prefix: ['moderation', 'appeals', 'auditlog'] },
  { label: 'Community', prefix: ['community', 'suggestions', 'tickets'] },
  { label: 'Automation', prefix: ['embeds', 'commands', 'scheduled', 'automation', 'integrations'] },
  { label: 'Management', prefix: ['analytics', 'backups', 'system', 'settings', 'access'] },
];

function PermissionPicker({ value, onChange }: { value: DashboardPermission[]; onChange(v: DashboardPermission[]): void }) {
  const { t } = useI18n();
  const set = new Set(value);
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {PERMISSION_GROUPS.map((grp) => (
        <fieldset key={grp.label}>
          <legend className="mb-1 text-sm font-semibold">{t(grp.label)}</legend>
          {DASHBOARD_PERMISSIONS.filter((p) => grp.prefix.includes(p.split('.')[0]!)).map((p) => (
            <label key={p} className="flex items-center gap-2 py-0.5 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-[var(--gold)]"
                checked={set.has(p)}
                onChange={(e) => onChange(e.target.checked ? [...value, p] : value.filter((x) => x !== p))}
              />
              <code className="text-[0.85em]">{p}</code>
              {FOUNDER_ONLY.includes(p) && <Badge tone="warn">{t('Owner level')}</Badge>}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

const presetPermissions = (p: (typeof BINDABLE_PRESETS)[number]): readonly DashboardPermission[] => (p === 'custom' ? [] : PERMISSION_PRESETS[p]);

function AccessPolicy() {
  const { t } = useI18n();
  const form = useModuleConfig('access');
  const [open, setOpen] = useState<number | null>(null);
  if (!form.draft) return form.query.error ? <ErrorState error={form.query.error} /> : <PageSkeleton />;
  const d = form.draft;
  const presetLabel = { administrator: t('Administrator'), developer: t('Developer'), moderator: t('Moderator'), custom: t('Custom') };
  const update = (i: number, patch: Partial<(typeof d.bindings)[number]>) => form.setDraft({ ...d, bindings: d.bindings.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  return (
    <>
      <Panel>
        <div className="space-y-6">
          <FormSection title={t('Role bindings')} description={t('Give dashboard and bot permissions to members with a Discord role. The server owner always has full access.')}>
            {d.bindings.map((b, i) => {
              const effective = [...new Set([...presetPermissions(b.preset), ...b.permissions])];
              return (
                <div key={i} className="rounded-[var(--radius-control)] border border-line p-3">
                  <div className="grid gap-3 sm:grid-cols-[1fr_12rem_auto]">
                    <RoleSelect value={b.roleId || null} onChange={(v) => update(i, { roleId: v ?? '' })} />
                    <Select value={b.preset} onChange={(e) => update(i, { preset: e.target.value as typeof b.preset })} options={(['administrator', 'developer', 'moderator', 'custom'] as const).map((p) => ({ value: p, label: presetLabel[p] }))} />
                    <div className="flex gap-1">
                      <Button size="sm" variant="quiet" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                        {t('{n} permissions', { n: effective.length })}
                      </Button>
                      <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove binding')} onClick={() => form.setDraft({ ...d, bindings: d.bindings.filter((_, j) => j !== i) })} />
                    </div>
                  </div>
                  {open === i && (
                    <div className="mt-3 border-t border-line pt-3">
                      <p className="mb-2 text-sm text-muted">{b.preset === 'custom' ? t('Choose exactly what this role can do.') : t('The preset is always included. Tick extra permissions to add them.')}</p>
                      <PermissionPicker value={b.preset === 'custom' ? b.permissions : effective} onChange={(v) => update(i, { permissions: v.filter((p) => !presetPermissions(b.preset).includes(p)) })} />
                    </div>
                  )}
                </div>
              );
            })}
            <Button
              size="sm"
              icon={Plus}
              disabled={d.bindings.length >= 50}
              onClick={() => {
                form.setDraft({ ...d, bindings: [...d.bindings, { roleId: '', preset: 'moderator', permissions: [] }] });
                setOpen(d.bindings.length);
              }}
            >
              {t('Add role binding')}
            </Button>
          </FormSection>
          <FormSection title={t('Discord permissions')} description={t('Grant presets from the permissions members already have in Discord.')}>
            <Field label={t('Members with Administrator get the Administrator preset')} inline>
              <Switch checked={d.discordAdministratorsAreAdmins} onChange={(v) => form.setDraft({ ...d, discordAdministratorsAreAdmins: v })} />
            </Field>
            <Field label={t('Members who can ban, kick or time out get the Moderator preset')} inline>
              <Switch checked={d.discordModeratorsAreModerators} onChange={(v) => form.setDraft({ ...d, discordModeratorsAreModerators: v })} />
            </Field>
          </FormSection>
          <FormSection title={t('Individual members')} description={t('Extra permissions for specific people, by Discord user ID.')}>
            {d.userBindings.map((u, i) => (
              <div key={i} className="space-y-2 rounded-[var(--radius-control)] border border-line p-3">
                <div className="flex gap-2">
                  <TextInput aria-label={t('User ID')} value={u.userId} inputMode="numeric" onChange={(e) => form.setDraft({ ...d, userBindings: d.userBindings.map((x, j) => (j === i ? { ...x, userId: e.target.value.trim() } : x)) })} />
                  <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove')} onClick={() => form.setDraft({ ...d, userBindings: d.userBindings.filter((_, j) => j !== i) })} />
                </div>
                <PermissionPicker value={u.permissions} onChange={(v) => form.setDraft({ ...d, userBindings: d.userBindings.map((x, j) => (j === i ? { ...x, permissions: v } : x)) })} />
              </div>
            ))}
            <Button size="sm" icon={Plus} onClick={() => form.setDraft({ ...d, userBindings: [...d.userBindings, { userId: '', permissions: [] }] })}>
              {t('Add a member')}
            </Button>
          </FormSection>
        </div>
      </Panel>
      <SaveBar form={form} />
    </>
  );
}

function TemporaryRoles() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<{ id: number; userId: string; roleId: string; expiresAt: string; reason: string | null }[]>('temp-roles', '/temp-roles');
  const cancel = useGuildAction<number>('DELETE', (id) => `/temp-roles/${id}`, { invalidate: ['temp-roles'], success: t('Temporary role removed') });
  if (list.isLoading) return <Spinner />;
  if (list.error) return <ErrorState error={list.error} />;
  return (
    <Panel description={t('Roles given for a limited time with /role or a moderation action. They are removed automatically when they expire, even after a restart.')}>
      <DataTable
        caption={t('Temporary roles')}
        rows={list.data!}
        rowKey={(r) => r.id}
        empty={<EmptyState icon={Clock} title={t('No temporary roles')} body={t('Give a role with a duration from a member’s page or with /role add.')} />}
        columns={[
          { key: 'user', header: t('Member'), cell: (r) => <span className="num">{r.userId}</span> },
          { key: 'role', header: t('Role'), cell: (r) => <RoleChip id={r.roleId} /> },
          { key: 'expires', header: t('Expires'), cell: (r) => fmtRelative(r.expiresAt, locale) },
          { key: 'reason', header: t('Reason'), hideOnMobile: true, cell: (r) => <span className="text-sm text-muted">{r.reason ?? '—'}</span> },
          {
            key: 'x',
            header: '',
            className: 'text-right',
            cell: (r) =>
              g.can('community.manage') ? (
                <ConfirmButton title={t('Remove this role now?')} body={t('The role is taken away immediately instead of at the expiry time.')} confirmLabel={t('Remove role')} onConfirm={() => cancel.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet' }}>
                  {t('Remove now')}
                </ConfirmButton>
              ) : null,
          },
        ]}
      />
    </Panel>
  );
}

