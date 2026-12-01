import { MODULE_KEYS } from '@forge/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, DatabaseBackup, Download, LogOut, Plus, RotateCcw, ShieldCheck, Trash2, UserX } from 'lucide-react';
import { useState } from 'react';
import { BarList, TimeSeries } from '../components/charts';
import { ConfirmButton, Dialog } from '../components/dialog';
import { ChannelField, ChannelsField, NumberField, SelectField, SwitchField } from '../components/fields';
import { Checkbox, Field, FormSection, Select, TextInput } from '../components/form';
import { DataTable } from '../components/table';
import { Tabs } from '../components/tabs';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, KeyValue, PageHeader, PageSkeleton, Panel, Spinner } from '../components/ui';
import { api, ApiError, get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtBytes, fmtDate, fmtNumber, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { ModuleSettings, useModuleConfig } from '../lib/module';

// ── Analytics ─────────────────────────────────────────────────────────────────────────────

interface Overview {
  from: string;
  to: string;
  granularity: 'day' | 'week' | 'month';
  series: Record<string, { bucket: string; value: number }[]>;
  totals: Record<string, number>;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export function AnalyticsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ days: '30', granularity: 'day' });
  const to = new Date();
  const from = new Date(to.getTime() - Number(f.days) * 86_400_000);
  const range = { from: isoDay(from), to: isoDay(to) };
  const data = useGuildGet<Overview>('analytics', `/analytics/overview${qs({ ...range, granularity: f.granularity })}`, { placeholderData: (p) => p });
  const topMessages = useGuildGet<{ label: string; value: number }[]>('analytics', `/analytics/top${qs({ ...range, metric: 'messages' })}`);
  const topVoice = useGuildGet<{ label: string; value: number }[]>('analytics', `/analytics/top${qs({ ...range, metric: 'voice.minutes' })}`);
  const interest = useGuildGet<{ group: string; roles: { id: string; name: string; members: number }[] }[]>('analytics', '/analytics/interest');
  const s = data.data?.series ?? {};
  const tot = data.data?.totals ?? {};
  const pick = (key: string, label: string) => ({ key, label, points: s[key] ?? [] });
  const headline: [string, number | undefined][] = [
    [t('Members now'), g.guild.memberCount],
    [t('Joined'), tot['members.join']],
    [t('Left'), tot['members.leave']],
    [t('Messages'), tot.messages],
    [t('Voice minutes'), tot['voice.minutes']],
    [t('Moderation actions'), tot['mod.actions']],
  ];
  return (
    <>
      <PageHeader
        title={t('Analytics')}
        description={t('Server activity from daily counters. No message content is stored, and member activity can be turned off in privacy settings.')}
        actions={
          <a href={`${g.base}/analytics/export.csv${qs(range)}`} className="inline-flex h-10 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-strong px-3 font-medium hover:bg-raised" download>
            <Download aria-hidden className="size-4" />
            {t('Export CSV')}
          </a>
        }
      />
      <div className="mb-6 flex flex-wrap gap-2">
        <div className="w-44">
          <Select aria-label={t('Period')} value={f.days} onChange={(e) => setF({ days: e.target.value })} options={[{ value: '7', label: t('Last 7 days') }, { value: '30', label: t('Last 30 days') }, { value: '90', label: t('Last 90 days') }, { value: '365', label: t('Last year') }]} />
        </div>
        <div className="w-36">
          <Select aria-label={t('Group by')} value={f.granularity} onChange={(e) => setF({ granularity: e.target.value })} options={[{ value: 'day', label: t('Day') }, { value: 'week', label: t('Week') }, { value: 'month', label: t('Month') }]} />
        </div>
      </div>
      {data.isLoading ? (
        <PageSkeleton />
      ) : data.error ? (
        <ErrorState error={data.error} />
      ) : (
        <div className="space-y-6">
          <dl className="flex flex-wrap gap-x-10 gap-y-3">
            {headline.map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="num font-display text-[1.7rem] leading-tight font-semibold">{fmtNumber(value ?? 0, locale)}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel>
              <TimeSeries title={t('Joins and leaves')} series={[pick('members.join', t('Joined')), pick('members.leave', t('Left'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Member count')} description={t('Highest count in each period.')} series={[pick('members.total', t('Members'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Messages')} kind="bar" series={[pick('messages', t('Messages'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Active members')} description={t('Members who sent a message or used voice.')} series={[pick('active.users', t('Active members'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Voice minutes')} kind="bar" series={[pick('voice.minutes', t('Minutes'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Moderation and security')} series={[pick('mod.actions', t('Moderation actions')), pick('security.events', t('Security events')), pick('automod.violations', t('AutoMod hits'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Tickets')} series={[pick('tickets.opened', t('Opened')), pick('tickets.closed', t('Closed'))]} />
            </Panel>
            <Panel>
              <TimeSeries title={t('Bot usage')} series={[pick('commands', t('Commands')), pick('components', t('Button and menu clicks')), pick('automation.runs', t('Automation runs'))]} />
            </Panel>
          </div>
          <div className="grid gap-6 lg:grid-cols-3">
            <Panel title={t('Busiest channels')}>
              <BarList items={(topMessages.data ?? []).slice(0, 10).map((r) => ({ label: `#${r.label}`, value: r.value }))} empty={t('No messages counted yet.')} />
            </Panel>
            <Panel title={t('Voice channels by minutes')}>
              <BarList items={(topVoice.data ?? []).slice(0, 10).map((r) => ({ label: r.label, value: r.value }))} empty={t('No voice time counted yet.')} />
            </Panel>
            <Panel title={t('Interest by role group')} description={t('Members holding each self-assignable role.')}>
              {interest.data?.length ? (
                <div className="space-y-5">
                  {interest.data.map((grp) => (
                    <div key={grp.group}>
                      <p className="mb-2 text-sm font-semibold">{grp.group}</p>
                      <BarList items={grp.roles.map((r) => ({ label: r.name, value: r.members }))} empty={t('No roles in this group.')} />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted">{t('Create role groups under Role selection to see interest here.')}</p>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}

// ── Backup & restore ──────────────────────────────────────────────────────────────────────

interface BackupRow {
  id: number;
  kind: 'manual' | 'auto' | 'pre_restore' | 'pre_build';
  label: string | null;
  sizeBytes: number;
  checksum: string;
  createdBy: string | null;
  createdAt: string;
  verifiedAt: string | null;
}

export function BackupsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<BackupRow[]>('backups', '/backups');
  const health = useGuildGet<{ backups: { host: Record<string, unknown> | null } }>('health', '/system/health', { enabled: g.can('system.view') });
  const [label, setLabel] = useState('');
  const [restoring, setRestoring] = useState<BackupRow | null>(null);
  const create = useGuildAction('POST', '/backups', { body: () => ({ label: label.trim() || undefined }), invalidate: ['backups'], success: t('Backup created'), onSuccess: () => setLabel('') });
  const verify = useGuildAction<number, { ok: boolean; schemaValid: boolean; issues: string[] }>('POST', (id) => `/backups/${id}/verify`, { body: () => ({}), invalidate: ['backups'], success: (r) => (r.ok && r.schemaValid ? t('Backup is intact') : t('Backup failed verification')) });
  const del = useGuildAction<number>('DELETE', (id) => `/backups/${id}`, { invalidate: ['backups'], success: t('Backup deleted') });
  const kind = { manual: t('Manual'), auto: t('Automatic'), pre_restore: t('Before a restore'), pre_build: t('Before a build') };
  const host = health.data?.backups.host;
  return (
    <>
      <PageHeader title={t('Backup & restore')} description={t('Snapshots of this server’s roles, channels, permissions and every Forge Sentinel setting. Restores reuse the server builder: they show a preview and never delete anything.')} />
      <Tabs
        tabs={[
          { value: 'list', label: t('Backups') },
          { value: 'settings', label: t('Settings') },
        ]}
      >
        {(tab) =>
          tab === 'list' ? (
            <div className="space-y-6">
              {g.can('backups.manage') && (
                <Panel title={t('Create a backup')}>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <TextInput value={label} maxLength={80} placeholder={t('Label (optional), e.g. Before the season reset')} aria-label={t('Label')} onChange={(e) => setLabel(e.target.value)} />
                    <Button variant="primary" icon={Plus} loading={create.isPending} onClick={() => create.mutate()}>
                      {t('Back up now')}
                    </Button>
                  </div>
                </Panel>
              )}
              <Panel>
                {list.isLoading ? (
                  <Spinner />
                ) : (
                  <DataTable
                    caption={t('Backups')}
                    rows={list.data ?? []}
                    rowKey={(b) => b.id}
                    empty={<EmptyState icon={DatabaseBackup} title={t('No backups yet')} body={t('Automatic backups run on the schedule in Settings.')} />}
                    columns={[
                      {
                        key: 'when',
                        header: t('Created'),
                        cell: (b) => (
                          <span>
                            <span className="block font-medium">{fmtDate(b.createdAt, locale)}</span>
                            <span className="text-sm text-muted">{b.label ?? kind[b.kind]}</span>
                          </span>
                        ),
                      },
                      { key: 'kind', header: t('Type'), hideOnMobile: true, cell: (b) => <Badge tone={b.kind === 'manual' ? 'gold' : 'neutral'}>{kind[b.kind]}</Badge> },
                      { key: 'size', header: t('Size'), hideOnMobile: true, cell: (b) => <span className="num text-sm">{fmtBytes(b.sizeBytes)}</span> },
                      {
                        key: 'verified',
                        header: t('Checked'),
                        cell: (b) =>
                          b.verifiedAt ? (
                            <span className="flex items-center gap-1 text-sm text-olive-ink">
                              <CircleCheck aria-hidden className="size-4" />
                              {fmtRelative(b.verifiedAt, locale)}
                            </span>
                          ) : (
                            <span className="text-sm text-faint">{t('Not yet')}</span>
                          ),
                      },
                      {
                        key: 'x',
                        header: '',
                        className: 'text-right',
                        cell: (b) => (
                          <span className="flex flex-wrap justify-end gap-1">
                            <Button size="sm" variant="quiet" icon={ShieldCheck} onClick={() => verify.mutate(b.id)}>
                              {t('Check')}
                            </Button>
                            {g.can('backups.manage') && (
                              <a href={`${g.base}/backups/${b.id}/download`} className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] px-2 text-sm hover:bg-raised" download>
                                <Download aria-hidden className="size-4" />
                                {t('Download')}
                              </a>
                            )}
                            {g.can('backups.restore') && (
                              <Button size="sm" variant="quiet" icon={RotateCcw} onClick={() => setRestoring(b)}>
                                {t('Restore')}
                              </Button>
                            )}
                            {g.can('backups.manage') && (
                              <ConfirmButton title={t('Delete this backup?')} body={t('It cannot be recovered.')} confirmLabel={t('Delete backup')} onConfirm={() => del.mutateAsync(b.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete backup') }}>
                                <span className="sr-only">{t('Delete')}</span>
                              </ConfirmButton>
                            )}
                          </span>
                        ),
                      },
                    ]}
                  />
                )}
              </Panel>
              {g.can('system.view') && (
                <Panel title={t('Database backups on the host')} description={t('The host’s backup script (pg_dump to Restic) writes its last result here. It covers all servers and all data, including cases and tickets.')}>
                  {host ? (
                    'error' in host ? (
                      <p className="text-sm text-warn">{String(host.error)}</p>
                    ) : (
                      <KeyValue
                        items={Object.entries(host)
                          .slice(0, 8)
                          .map(([k, v]) => [k, typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtDate(v, locale) : typeof v === 'object' ? JSON.stringify(v) : String(v)])}
                      />
                    )
                  ) : (
                    <p className="text-sm text-muted">{t('Not configured. Set BACKUP_STATUS_FILE and schedule the host backup script (see the backup guide).')}</p>
                  )}
                </Panel>
              )}
            </div>
          ) : (
            <BackupSettings />
          )
        }
      </Tabs>
      {restoring && <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} />}
    </>
  );
}

function BackupSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('backups');
  return (
    <ModuleSettings form={form}>
      {() => (
        <FormSection title={t('Automatic backups')}>
          <SwitchField form={form} path="autoEnabled" label={t('Back up automatically')} />
          <NumberField form={form} path="intervalHours" label={t('Every')} min={1} max={720} suffix={t('hours')} />
          <NumberField form={form} path="keep" label={t('Keep the newest')} min={1} max={100} suffix={t('automatic backups')} />
        </FormSection>
      )}
    </ModuleSettings>
  );
}

interface RestorePreview {
  plan: { summary: { create: number; update: number; adopt: number; delete: number; manual: number; total: number }; ops: { id: string; title: string; risk: string }[]; warnings: string[] };
  modules: string[];
  limitations: string[];
}

function RestoreDialog({ backup, onClose }: { backup: BackupRow; onClose(): void }) {
  const g = useGuild();
  const { t, locale } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [opts, setOpts] = useState({ roles: true, channels: true, guildSettings: false, modules: [] as string[], updateExisting: true, renameMatched: false });
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const isAdmin = g.me.isOwner || (BigInt(g.me.discordPermissions) & 8n) === 8n;
  const run = async (kind: 'preview' | 'restore') => {
    setBusy(true);
    try {
      if (kind === 'preview') setPreview(await api<RestorePreview>('POST', `${g.base}/backups/${backup.id}/preview`, opts));
      else {
        const r = await api<{ runId: number; preRestoreBackupId: number }>('POST', `${g.base}/backups/${backup.id}/restore`, opts);
        toast({ level: 'success', title: t('Restore started'), body: t('A backup of the current state was taken first (#{id}). Progress shows in the server builder.', { id: r.preRestoreBackupId }) });
        void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'backups') });
        onClose();
      }
    } catch (err) {
      if (!(err instanceof ApiError && err.reauth)) toast({ level: 'error', title: err instanceof Error ? err.message : t('Restore failed') });
    } finally {
      setBusy(false);
    }
  };
  const set = (patch: Partial<typeof opts>) => {
    setOpts((o) => ({ ...o, ...patch }));
    setPreview(null);
  };
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={t('Restore from {when}', { when: fmtDate(backup.createdAt, locale) })}
      description={t('Choose what to bring back, preview it, then restore. Missing channels and roles are recreated; nothing is deleted.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          {!preview ? (
            <Button variant="primary" loading={busy} onClick={() => void run('preview')}>
              {t('Preview restore')}
            </Button>
          ) : (
            <ConfirmButton title={t('Restore now?')} body={t('Changes are made in Discord right away. A backup of the current state is taken first. You will be asked to confirm with Discord.')} confirmLabel={t('Restore')} typeToConfirm="RESTORE" onConfirm={() => run('restore')} buttonProps={{ variant: 'danger', icon: RotateCcw, disabled: !isAdmin }}>
              {t('Restore')}
            </ConfirmButton>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {!isAdmin && <p className="rounded-[var(--radius-control)] bg-warn-soft p-2 text-sm">{t('Only the server owner or a Discord administrator can run a restore. You can still preview it.')}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Checkbox checked={opts.roles} onChange={(v) => set({ roles: v })} label={t('Roles')} />
          <Checkbox checked={opts.channels} onChange={(v) => set({ channels: v })} label={t('Categories, channels and permissions')} />
          <Checkbox checked={opts.guildSettings} onChange={(v) => set({ guildSettings: v })} label={t('Server settings')} />
          <Checkbox checked={opts.updateExisting} onChange={(v) => set({ updateExisting: v })} label={t('Update existing channels and roles to match')} />
          <Checkbox checked={opts.renameMatched} onChange={(v) => set({ renameMatched: v })} label={t('Rename them back to the saved names')} />
        </div>
        <fieldset>
          <legend className="mb-1 font-medium">{t('Forge Sentinel settings to restore')}</legend>
          <div className="grid gap-1 sm:grid-cols-3">
            {MODULE_KEYS.map((m) => (
              <Checkbox key={m} checked={opts.modules.includes(m)} onChange={(v) => set({ modules: v ? [...opts.modules, m] : opts.modules.filter((x) => x !== m) })} label={m} />
            ))}
          </div>
        </fieldset>
        {preview && (
          <div className="space-y-3 rounded-[var(--radius-control)] border border-line p-3">
            <p className="font-semibold">
              {t('{create} to create, {update} to update, {adopt} unchanged', { create: preview.plan.summary.create, update: preview.plan.summary.update, adopt: preview.plan.summary.adopt })}
              {preview.modules.length > 0 && ` · ${t('{n} settings module(s)', { n: preview.modules.length })}`}
            </p>
            {preview.plan.warnings.length > 0 && (
              <ul className="list-disc pl-5 text-sm text-warn">
                {preview.plan.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <ul className="max-h-48 space-y-0.5 overflow-y-auto text-sm">
              {preview.plan.ops.slice(0, 200).map((o) => (
                <li key={o.id}>{o.title}</li>
              ))}
            </ul>
            <ul className="space-y-0.5 text-sm text-muted">
              {preview.limitations.map((l) => (
                <li key={l} className="flex gap-1.5">
                  <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {t(l)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ── System health ─────────────────────────────────────────────────────────────────────────

interface Health {
  version: string;
  node: string;
  bot: { online: boolean; gatewayPing: number | null; guilds: number; uptimeSeconds: number; readyAt: string | null };
  gateway: { ping: number | null; status: number | null; shards: number };
  process: { startedAt: string; uptimeSeconds: number; rssBytes: number; heapUsedBytes: number; heapTotalBytes: number; cpuPercent: number };
  host: { loadAverage: number[]; totalMemBytes: number; freeMemBytes: number; cpus: number; platform: string };
  disk: { totalBytes: number; freeBytes: number } | null;
  database: { pingMs: number | null; sizeBytes: number | null; pool: { total: number; idle: number; waiting: number } };
  jobs: { byStatus: { status: string; type: string; count: number }[]; recentFailures: { id: number; type: string; lastError: string | null; updatedAt: string }[]; lastPollAt: string | null; counters: { completed: number; failed: number; retried: number } };
  rateLimits: { lastHour: number; recent: { at: number; route: string; global: boolean; retryAfter: number }[] };
  errors: { total: number; lastErrorAt: string | null };
  websocket: { connections: number };
  integrations: { id: number; repo: string; enabled: boolean; lastEventAt: string | null; lastCheckedAt: string | null; lastError: string | null }[];
  scamFeeds: { url: string; domains: number; lastSuccess: string | null; lastError: string | null }[];
  backups: { last: { id: number; kind: string; createdAt: string; verifiedAt: string | null } | null };
  security: { openIncidents: number };
  config: Record<string, unknown>;
}

const uptime = (s: number) => {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};

export function HealthPage() {
  const { t, locale } = useI18n();
  const q = useGuildGet<Health>('health', '/system/health', { refetchInterval: 15_000 });
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const h = q.data!;
  const pending = h.jobs.byStatus.filter((j) => j.status === 'pending').reduce((n, j) => n + j.count, 0);
  const ok = (good: boolean, label: string) => (
    <span className={good ? 'flex items-center gap-1.5 text-olive-ink' : 'flex items-center gap-1.5 text-danger'}>
      {good ? <CircleCheck aria-hidden className="size-4" /> : <CircleAlert aria-hidden className="size-4" />}
      {label}
    </span>
  );
  const memUsed = h.host.totalMemBytes - h.host.freeMemBytes;
  return (
    <>
      <PageHeader title={t('System health')} description={t('Live status of the bot, database, background jobs and host. Refreshes every 15 seconds. Telemetry to outside services is off.')} />
      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        <Panel title={t('Discord')}>
          <KeyValue
            items={[
              [t('Bot'), ok(h.bot.online, h.bot.online ? t('Online') : t('Offline'))],
              [t('Gateway latency'), h.gateway.ping !== null ? `${h.gateway.ping} ms` : '—'],
              [t('Servers'), String(h.bot.guilds)],
              [t('Connected for'), h.bot.uptimeSeconds ? uptime(h.bot.uptimeSeconds) : '—'],
              [t('Rate limits in the last hour'), String(h.rateLimits.lastHour)],
            ]}
          />
        </Panel>
        <Panel title={t('Database')}>
          <KeyValue
            items={[
              [t('Status'), ok(h.database.pingMs !== null, h.database.pingMs !== null ? `${t('Reachable')} · ${h.database.pingMs} ms` : t('Not reachable'))],
              [t('Size'), fmtBytes(h.database.sizeBytes)],
              [t('Connections'), `${h.database.pool.total} (${h.database.pool.idle} ${t('idle')}, ${h.database.pool.waiting} ${t('waiting')})`],
            ]}
          />
        </Panel>
        <Panel title={t('Process')}>
          <KeyValue
            items={[
              [t('Version'), `${h.version} · Node ${h.node}`],
              [t('Running for'), uptime(h.process.uptimeSeconds)],
              [t('Memory'), `${fmtBytes(h.process.rssBytes)} (${t('heap')} ${fmtBytes(h.process.heapUsedBytes)})`],
              [t('CPU'), `${h.process.cpuPercent}%`],
              [t('Errors since start'), h.errors.total ? `${h.errors.total} · ${fmtRelative(h.errors.lastErrorAt, locale)}` : '0'],
              [t('Dashboard connections'), String(h.websocket.connections)],
            ]}
          />
        </Panel>
        <Panel title={t('Host')}>
          <KeyValue
            items={[
              [t('System'), h.host.platform],
              [t('CPU cores'), String(h.host.cpus)],
              [t('Load (1, 5, 15 min)'), h.host.loadAverage.map((n) => n.toFixed(2)).join(', ')],
              [t('Memory used'), `${fmtBytes(memUsed)} / ${fmtBytes(h.host.totalMemBytes)}`],
              [t('Disk free'), h.disk ? `${fmtBytes(h.disk.freeBytes)} / ${fmtBytes(h.disk.totalBytes)}` : '—'],
            ]}
          />
        </Panel>
        <Panel title={t('Background jobs')}>
          <KeyValue
            items={[
              [t('Waiting'), String(pending)],
              [t('Finished since start'), String(h.jobs.counters.completed)],
              [t('Failed since start'), String(h.jobs.counters.failed)],
              [t('Retried since start'), String(h.jobs.counters.retried)],
              [t('Last queue check'), fmtRelative(h.jobs.lastPollAt, locale)],
            ]}
          />
          {h.jobs.recentFailures.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-sm text-danger">{t('{n} failed job(s) this week', { n: h.jobs.recentFailures.length })}</summary>
              <ul className="mt-2 space-y-1 text-sm">
                {h.jobs.recentFailures.map((j) => (
                  <li key={j.id}>
                    <code>{j.type}</code> · <span className="text-muted">{j.lastError}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
        <Panel title={t('This server')}>
          <KeyValue
            items={[
              [t('Open incidents'), String(h.security.openIncidents)],
              [t('Last backup'), h.backups.last ? fmtRelative(h.backups.last.createdAt, locale) : t('None')],
              [t('Integrations with errors'), String(h.integrations.filter((i) => i.lastError).length)],
              [t('Phishing lists'), h.scamFeeds.map((f) => (f.lastError ? t('failing') : f.lastSuccess ? t('{n} domains', { n: fmtNumber(f.domains, locale) }) : t('not loaded'))).join(', ') || '—'],
            ]}
          />
        </Panel>
      </div>
      <Panel className="mt-6" title={t('Configuration')} description={t('Secrets are never shown here.')}>
        <KeyValue items={Object.entries(h.config).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? t('Yes') : t('No')) : String(v)])} />
      </Panel>
      {h.rateLimits.recent.length > 0 && (
        <Panel className="mt-6" title={t('Recent rate limits')}>
          <ul className="space-y-1 text-sm">
            {h.rateLimits.recent.map((r, i) => (
              <li key={i}>
                <code>{r.route}</code> · {t('waited {n} ms', { n: r.retryAfter })} {r.global && <Badge tone="warn">{t('global')}</Badge>} · <span className="text-faint">{fmtRelative(new Date(r.at), locale)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────────────────────

export function SettingsPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Settings')} description={t('Language and time zone, log channels, data retention and your sign-in sessions.')} />
      <Tabs
        tabs={[
          { value: 'general', label: t('General') },
          { value: 'logging', label: t('Logging') },
          { value: 'privacy', label: t('Privacy'), hidden: !g.can('system.view') },
          { value: 'sessions', label: t('Sessions') },
        ]}
      >
        {(tab) => (tab === 'general' ? <GeneralSettings /> : tab === 'logging' ? <LoggingSettings /> : tab === 'privacy' ? <PrivacySettings /> : <Sessions />)}
      </Tabs>
    </>
  );
}

function GeneralSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('general');
  const tz = form.field<string>('timezone');
  return (
    <ModuleSettings form={form}>
      {() => (
        <FormSection title={t('Server')} description={t('Language of public bot notices and the time zone used for birthday announcements.')}>
          <SelectField form={form} path="locale" label={t('Language for public bot notices')} help={t('Replies to commands and buttons follow each member’s own Discord language (English or Turkish).')} options={[{ value: 'en', label: 'English' }, { value: 'tr', label: 'Türkçe' }]} />
          <Field label={t('Time zone')} error={tz.error}>
            <TextInput value={tz.value} maxLength={64} disabled={!form.canEdit} onChange={(e) => tz.onChange(e.target.value)} placeholder="Europe/Istanbul" />
          </Field>
        </FormSection>
      )}
    </ModuleSettings>
  );
}

function LoggingSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('logging');
  return (
    <ModuleSettings form={form}>
      {() => (
        <>
          <FormSection title={t('Log channels')} description={t('Leave a log empty to turn it off. Use private staff channels.')}>
            <ChannelField form={form} path="modLogChannelId" label={t('Moderation')} />
            <ChannelField form={form} path="securityLogChannelId" label={t('Security')} />
            <ChannelField form={form} path="memberLogChannelId" label={t('Members joining and leaving')} />
            <ChannelField form={form} path="serverLogChannelId" label={t('Server changes')} />
            <ChannelField form={form} path="roleLogChannelId" label={t('Role changes')} />
          </FormSection>
          <FormSection title={t('Message logs')} description={t('Edited and deleted messages include their text, so this is off by default.')}>
            <SwitchField form={form} path="messageLogEnabled" label={t('Log edited and deleted messages')} />
            <ChannelField form={form} path="messageLogChannelId" label={t('Message log channel')} />
            <ChannelsField form={form} path="ignoredChannelIds" label={t('Do not log these channels')} kind="any" />
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

function PrivacySettings() {
  const g = useGuild();
  const { t } = useI18n();
  const form = useModuleConfig('privacy');
  const [userId, setUserId] = useState('');
  const [cases, setCases] = useState(false);
  const del = useGuildAction<void, Record<string, number>>('POST', '/privacy/delete-user', {
    body: () => ({ userId, includeCases: cases }),
    success: (r) => t('Deleted: {summary}', { summary: Object.entries(r).map(([k, v]) => `${k} ${v}`).join(', ') }),
    onSuccess: () => setUserId(''),
  });
  return (
    <>
      <ModuleSettings form={form}>
        {() => (
          <FormSection title={t('Data retention')} description={t('Old records are removed automatically once a day. Changes here need a fresh Discord sign-in.')}>
            <SwitchField form={form} path="collectActivity" label={t('Count member activity for analytics and levels')} help={t('Only daily counts per member, never message text.')} />
            <NumberField form={form} path="activityRetentionDays" label={t('Keep activity counts for')} min={7} max={730} suffix={t('days')} />
            <NumberField form={form} path="caseRetentionDays" label={t('Keep moderation cases for')} help={t('0 keeps them.')} min={0} max={3650} suffix={t('days')} />
            <NumberField form={form} path="transcriptRetentionDays" label={t('Keep ticket transcripts for')} min={1} max={3650} suffix={t('days')} />
            <NumberField form={form} path="auditRetentionDays" label={t('Keep audit logs for')} min={30} max={3650} suffix={t('days')} />
            <NumberField form={form} path="incidentRetentionDays" label={t('Keep security incidents for')} min={30} max={3650} suffix={t('days')} />
            <NumberField form={form} path="verificationRetentionDays" label={t('Keep verification records for')} min={7} max={3650} suffix={t('days')} />
          </FormSection>
        )}
      </ModuleSettings>
      {g.can('system.manage') && (
        <Panel className="mt-6" title={t('Delete a member’s data')} description={t('Removes XP, activity counts, birthday, suggestion votes, verification history and appeals for one member in this server. Moderation cases are kept unless you tick the box.')}>
          <div className="space-y-3">
            <Field label={t('Member ID')}>
              <TextInput value={userId} inputMode="numeric" onChange={(e) => setUserId(e.target.value.trim())} />
            </Field>
            <Checkbox checked={cases} onChange={setCases} label={t('Also delete their moderation cases')} />
            <ConfirmButton title={t('Delete this member’s data?')} body={t('This cannot be undone. You will be asked to confirm with Discord.')} confirmLabel={t('Delete data')} typeToConfirm="DELETE" onConfirm={() => del.mutateAsync()} buttonProps={{ variant: 'danger', icon: UserX, disabled: !/^\d{15,21}$/.test(userId) }}>
              {t('Delete data')}
            </ConfirmButton>
          </div>
        </Panel>
      )}
    </>
  );
}

function Sessions() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { logout } = useAuth();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => get<{ id: string; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; expiresAt: string; current: boolean }[]>('/api/auth/sessions') });
  const revoke = async (id: string) => {
    try {
      await api('DELETE', `/api/auth/sessions/${id}`);
      toast({ level: 'success', title: t('Session signed out') });
      void q.refetch();
    } catch (err) {
      toast({ level: 'error', title: err instanceof Error ? err.message : t('Could not sign out the session') });
    }
  };
  return (
    <Panel
      title={t('Your sessions')}
      description={t('Browsers signed in to the dashboard with your Discord account, across all servers.')}
      actions={
        <ConfirmButton title={t('Sign out everywhere?')} body={t('Every session, including this one, is signed out.')} confirmLabel={t('Sign out everywhere')} onConfirm={() => logout(true)} buttonProps={{ size: 'sm', icon: LogOut }}>
          {t('Sign out everywhere')}
        </ConfirmButton>
      }
    >
      {q.isLoading ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-line">
          {(q.data ?? []).map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {s.userAgent ?? t('Unknown browser')} {s.current && <Badge tone="olive">{t('This browser')}</Badge>}
                </p>
                <p className="text-sm text-muted">
                  {t('Last active {when}', { when: fmtRelative(s.lastSeenAt, locale) })} {s.ip ? `· ${s.ip}` : ''}
                </p>
              </div>
              {!s.current && (
                <Button size="sm" variant="quiet" onClick={() => void revoke(s.id)}>
                  {t('Sign out')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
