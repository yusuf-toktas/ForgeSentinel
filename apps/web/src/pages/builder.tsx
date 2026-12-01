import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleAlert, CircleCheck, Download, FileUp, Hammer, Hand, ListChecks, Play, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmButton, Dialog } from '../components/dialog';
import { Checkbox, Field, TextArea } from '../components/form';
import { DataTable } from '../components/table';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, PageHeader, Panel, Spinner } from '../components/ui';
import { api, ApiError, get } from '../lib/api';
import { cx, fmtDate, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { useGuildAction, useGuildGet } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { useLive } from '../lib/live';

interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  roles: number;
  channels: number;
  categories: number;
}

type Risk = 'safe' | 'caution' | 'destructive' | 'manual';
interface PlanOp {
  id: string;
  kind: string;
  key?: string;
  targetId?: string;
  title: string;
  detail?: string;
  risk: Risk;
  changes?: { field: string; from: unknown; to: unknown }[];
  dependsOn: string[];
}
interface Plan {
  templateId: string;
  ops: PlanOp[];
  matches: { roles: Record<string, string>; channels: Record<string, string> };
  summary: { create: number; update: number; adopt: number; delete: number; manual: number; total: number };
  warnings: string[];
}
interface OpResult {
  opId: string;
  title: string;
  status: 'done' | 'failed' | 'skipped' | 'manual';
  error?: string;
}
interface RunRow {
  id: number;
  source: string;
  sourceRef: string | null;
  status: string;
  actorId: string | null;
  createdAt: string;
  finishedAt: string | null;
  results?: OpResult[] | null;
}

interface Options {
  updateExisting: boolean;
  renameMatched: boolean;
  syncMessages: boolean;
  applyModules: boolean;
  reapplyModules: boolean;
  includeGuildSettings: boolean;
  includeOnboarding: boolean;
  includeAutomod: boolean;
}

const GROUPS: { label: string; match: (kind: string) => boolean }[] = [
  { label: 'Server settings', match: (k) => ['guild.update', 'community.enable', 'everyone.update', 'onboarding.update', 'welcome_screen.update', 'automod.upsert'].includes(k) },
  { label: 'Roles', match: (k) => k.startsWith('role.') || k === 'founder.assign' || k === 'botrole.assign' },
  { label: 'Categories and channels', match: (k) => k.startsWith('category.') || k.startsWith('channel.') },
  { label: 'Messages and panels', match: (k) => k.startsWith('message.') || k.endsWith('_panel.upsert') },
  { label: 'Modules and integrations', match: (k) => ['modules.apply', 'access.apply', 'integration.upsert'].includes(k) },
  { label: 'Steps for you in Discord', match: (k) => k === 'manual' },
];

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function BuilderPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const live = useLive();
  const templates = useGuildGet<TemplateSummary[]>('builder-templates', '/builder/templates');
  const runs = useGuildGet<RunRow[]>('builder-runs', '/builder/runs');
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [options, setOptions] = useState<Options>({ updateExisting: true, renameMatched: false, syncMessages: false, applyModules: true, reapplyModules: false, includeGuildSettings: true, includeOnboarding: true, includeAutomod: true });
  const [deleteIds, setDeleteIds] = useState<{ channelIds: string[]; roleIds: string[] }>({ channelIds: [], roleIds: [] });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [planning, setPlanning] = useState(false);
  const [runId, setRunId] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [viewRun, setViewRun] = useState<number | null>(null);
  const progress = live.builder[g.guildId];
  const activeRun = progress && progress.status === 'running' ? progress : null;

  useEffect(() => {
    if (!templateId && templates.data?.length) setTemplateId(templates.data[0]!.id);
  }, [templates.data, templateId]);

  const makePlan = async (opts = options, deletions = deleteIds) => {
    if (!templateId) return;
    setPlanning(true);
    try {
      const res = await api<{ plan: Plan; running: boolean }>('POST', `${g.base}/builder/plan`, { templateId, options: { ...opts, deletions } });
      setPlan(res.plan);
      // Pre-select everything except deletions the user has not explicitly asked for.
      setSelected(new Set(res.plan.ops.filter((o) => o.risk !== 'manual').map((o) => o.id)));
    } catch (err) {
      toast({ level: 'error', title: t('Could not build the preview'), body: err instanceof Error ? err.message : undefined });
    } finally {
      setPlanning(false);
    }
  };

  const apply = useGuildAction<void, { runId: number }>('POST', '/builder/apply', {
    body: () => ({ templateId, options: { ...options, deletions: deleteIds }, opIds: [...selected] }),
    onSuccess: (r) => {
      setRunId(r.runId);
      toast({ level: 'info', title: t('Build started'), body: t('You can leave this page; the build continues on the server.') });
    },
  });

  useEffect(() => {
    if (progress?.status && progress.status !== 'running' && runId && progress.runId === runId) {
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'builder-runs') });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'context') });
      setViewRun(runId);
      setRunId(null);
      setPlan(null);
    }
  }, [progress, runId, qc, g.guildId]);

  const unmatched = useMemo(() => {
    if (!plan) return { channels: [], roles: [] };
    const chIds = new Set(Object.values(plan.matches.channels));
    const roleIds = new Set(Object.values(plan.matches.roles));
    return {
      channels: g.channels.filter((c) => !chIds.has(c.id)),
      roles: g.roles.filter((r) => r.id !== g.guildId && !roleIds.has(r.id) && !r.managed && r.botCanManage),
    };
  }, [plan, g.channels, g.roles, g.guildId]);

  const chosenOps = plan?.ops.filter((o) => selected.has(o.id)) ?? [];
  const destructive = chosenOps.filter((o) => o.risk === 'destructive');
  const canApply = g.can('builder.apply');
  const toggleOption = (k: keyof Options) => (v: boolean) => {
    setOptions((o) => ({ ...o, [k]: v }));
    setPlan(null);
  };

  const exportTemplate = async () => {
    const data = await get<unknown>(`${g.base}/builder/export`);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${g.guild.name.replace(/[^\w-]+/g, '-')}-template.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <PageHeader
        title={t('Server builder')}
        description={t('Create or update channels, roles, permissions and messages from a template. You see every change before it happens, and nothing is deleted unless you choose it.')}
        actions={
          <>
            <Button icon={Download} onClick={() => void exportTemplate()}>
              {t('Export this server')}
            </Button>
            {canApply && (
              <Button icon={FileUp} onClick={() => setImportOpen(true)}>
                {t('Import template')}
              </Button>
            )}
          </>
        }
      />

      {activeRun && (
        <Panel className="mb-6" title={t('Building…')}>
          <div className="h-2 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={activeRun.total} aria-valuenow={activeRun.done}>
            <div className="h-full rounded-full bg-gold transition-[width]" style={{ width: `${activeRun.total ? (activeRun.done / activeRun.total) * 100 : 0}%` }} />
          </div>
          <p className="mt-2 text-sm text-muted">
            <span className="num">
              {activeRun.done}/{activeRun.total}
            </span>{' '}
            · {activeRun.current}
          </p>
        </Panel>
      )}

      <div className="space-y-6">
        <Panel title={t('Choose a template')}>
          {templates.isLoading ? (
            <Spinner />
          ) : templates.error ? (
            <ErrorState error={templates.error} />
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {templates.data!.map((tpl) => (
                <li key={tpl.id}>
                  <label className={cx('flex h-full cursor-pointer gap-3 rounded-[var(--radius-control)] border p-4', templateId === tpl.id ? 'border-gold bg-gold-soft' : 'border-line hover:border-line-strong')}>
                    <input
                      type="radio"
                      name="template"
                      className="mt-1 accent-[var(--gold)]"
                      checked={templateId === tpl.id}
                      onChange={() => {
                        setTemplateId(tpl.id);
                        setPlan(null);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 font-semibold">
                        {tpl.name} {tpl.builtin ? <Badge tone="gold">{t('Built in')}</Badge> : <Badge>{t('Imported')}</Badge>}
                      </span>
                      <span className="mt-0.5 block text-sm text-muted">{tpl.description}</span>
                      <span className="mt-1 block text-sm text-muted">{t('{c} categories, {ch} channels, {r} roles', { c: tpl.categories, ch: tpl.channels, r: tpl.roles })}</span>
                    </span>
                    {!tpl.builtin && canApply && <DeleteTemplate id={tpl.id} />}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t('What to change')} description={t('Matching existing channels and roles are reused, so running a template again only fills the gaps.')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Checkbox checked={options.updateExisting} onChange={toggleOption('updateExisting')} label={t('Update matching channels and roles')} description={t('Topics, permissions, colours and positions follow the template.')} />
            <Checkbox checked={options.renameMatched} onChange={toggleOption('renameMatched')} label={t('Rename matches to the template names')} description={t('Off keeps your current names.')} />
            <Checkbox checked={options.syncMessages} onChange={toggleOption('syncMessages')} label={t('Update messages the builder posted before')} description={t('Rules, FAQ and panels are edited in place.')} />
            <Checkbox checked={options.applyModules} onChange={toggleOption('applyModules')} label={t('Set up modules from the template')} description={t('Welcome, verification, tickets, logs and access policy, only where not configured yet.')} />
            <Checkbox checked={options.reapplyModules} onChange={toggleOption('reapplyModules')} label={t('Overwrite existing module settings')} description={t('Replaces settings you changed since the last build.')} />
            <Checkbox checked={options.includeGuildSettings} onChange={toggleOption('includeGuildSettings')} label={t('Server settings')} description={t('Verification level, notifications, system channels.')} />
            <Checkbox checked={options.includeOnboarding} onChange={toggleOption('includeOnboarding')} label={t('Onboarding and welcome screen')} description={t('Needs a Community server.')} />
            <Checkbox checked={options.includeAutomod} onChange={toggleOption('includeAutomod')} label={t('Discord AutoMod rules')} />
          </div>
          <div className="mt-5">
            <Button variant="primary" icon={ListChecks} disabled={!templateId || Boolean(activeRun)} loading={planning} onClick={() => void makePlan()}>
              {plan ? t('Refresh preview') : t('Preview changes')}
            </Button>
          </div>
        </Panel>

        {plan && (
          <Panel
            title={t('Preview')}
            description={t('{n} of {total} steps selected. Untick anything you do not want.', { n: chosenOps.length, total: plan.ops.filter((o) => o.risk !== 'manual').length })}
            actions={
              <Button size="sm" variant="quiet" icon={RefreshCw} onClick={() => void makePlan()} loading={planning}>
                {t('Refresh')}
              </Button>
            }
          >
            <dl className="mb-5 flex flex-wrap gap-x-8 gap-y-2">
              {(
                [
                  ['create', t('To create')],
                  ['update', t('To update')],
                  ['adopt', t('Matched as they are')],
                  ['delete', t('To delete')],
                  ['manual', t('Manual steps')],
                ] as const
              ).map(([k, label]) => (
                <div key={k}>
                  <dt className="text-sm text-muted">{label}</dt>
                  <dd className={cx('num font-display text-2xl font-semibold', k === 'delete' && plan.summary.delete > 0 && 'text-danger')}>{plan.summary[k]}</dd>
                </div>
              ))}
            </dl>
            {plan.warnings.length > 0 && (
              <ul className="mb-5 space-y-1 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3 text-sm">
                {plan.warnings.map((w) => (
                  <li key={w} className="flex gap-2">
                    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                    {w}
                  </li>
                ))}
              </ul>
            )}
            {plan.ops.length === 0 && <EmptyState icon={CircleCheck} title={t('Nothing to change')} body={t('This server already matches the template with the options you chose.')} />}
            <div className="space-y-5">
              {GROUPS.map((grp) => {
                const ops = plan.ops.filter((o) => grp.match(o.kind));
                if (!ops.length) return null;
                const selectable = ops.filter((o) => o.risk !== 'manual');
                const allOn = selectable.every((o) => selected.has(o.id));
                return (
                  <section key={grp.label}>
                    <div className="mb-2 flex items-center justify-between">
                      <h3 className="font-semibold">
                        {t(grp.label)} <span className="text-sm font-normal text-faint">({ops.length})</span>
                      </h3>
                      {selectable.length > 0 && (
                        <button
                          type="button"
                          className="text-sm text-gold-ink hover:underline"
                          onClick={() =>
                            setSelected((s) => {
                              const n = new Set(s);
                              for (const o of selectable) {
                                if (allOn) n.delete(o.id);
                                else n.add(o.id);
                              }
                              return n;
                            })
                          }
                        >
                          {allOn ? t('Untick all') : t('Tick all')}
                        </button>
                      )}
                    </div>
                    <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
                      {ops.map((op) => (
                        <li key={op.id} className="flex gap-3 p-3">
                          {op.risk === 'manual' ? (
                            <Hand aria-hidden className="mt-0.5 size-4 shrink-0 text-info" />
                          ) : (
                            <input
                              type="checkbox"
                              aria-label={op.title}
                              className="mt-1 size-4 shrink-0 accent-[var(--gold)]"
                              checked={selected.has(op.id)}
                              onChange={(e) =>
                                setSelected((s) => {
                                  const n = new Set(s);
                                  if (e.target.checked) n.add(op.id);
                                  else n.delete(op.id);
                                  return n;
                                })
                              }
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">{op.title}</span>
                              {op.risk === 'destructive' && <Badge tone="danger">{t('Deletes')}</Badge>}
                              {op.risk === 'caution' && <Badge tone="warn">{t('Review')}</Badge>}
                            </p>
                            {op.detail && <p className="text-sm text-muted">{op.detail}</p>}
                            {op.changes && op.changes.length > 0 && (
                              <ul className="mt-1 space-y-0.5 text-sm">
                                {op.changes.slice(0, 8).map((c) => (
                                  <li key={c.field} className="flex flex-wrap items-center gap-1.5 text-muted">
                                    <span className="text-text">{c.field}</span> <span className="max-w-[260px] truncate line-through decoration-faint">{show(c.from)}</span>
                                    <ArrowRight aria-hidden className="size-3.5" /> <span className="max-w-[260px] truncate text-text">{show(c.to)}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>

            {g.can('builder.destructive') && (unmatched.channels.length > 0 || unmatched.roles.length > 0) && (
              <details className="mt-6 rounded-[var(--radius-control)] border border-line p-3">
                <summary className="cursor-pointer font-medium">{t('Delete channels and roles that are not in the template')}</summary>
                <p className="mt-2 text-sm text-muted">{t('Optional. Tick only what you are sure about, then refresh the preview. Deleted channels lose their messages for good.')}</p>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <fieldset>
                    <legend className="mb-1 text-sm font-semibold">{t('Channels')}</legend>
                    {unmatched.channels.map((c) => (
                      <Checkbox
                        key={c.id}
                        checked={deleteIds.channelIds.includes(c.id)}
                        onChange={(v) => setDeleteIds((d) => ({ ...d, channelIds: v ? [...d.channelIds, c.id] : d.channelIds.filter((x) => x !== c.id) }))}
                        label={`${c.type === 4 ? '' : '#'}${c.name}`}
                      />
                    ))}
                  </fieldset>
                  <fieldset>
                    <legend className="mb-1 text-sm font-semibold">{t('Roles')}</legend>
                    {unmatched.roles.map((r) => (
                      <Checkbox key={r.id} checked={deleteIds.roleIds.includes(r.id)} onChange={(v) => setDeleteIds((d) => ({ ...d, roleIds: v ? [...d.roleIds, r.id] : d.roleIds.filter((x) => x !== r.id) }))} label={r.name} />
                    ))}
                  </fieldset>
                </div>
                <Button className="mt-3" size="sm" icon={RefreshCw} onClick={() => void makePlan()} loading={planning}>
                  {t('Refresh preview with deletions')}
                </Button>
              </details>
            )}

            {canApply && (
              <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-5">
                <ConfirmButton
                  title={destructive.length ? t('Apply and delete {n} item(s)?', { n: destructive.length }) : t('Apply {n} change(s)?', { n: chosenOps.length })}
                  body={
                    destructive.length
                      ? t('Deleted channels and roles cannot be brought back by Forge Sentinel. A backup is taken automatically first.')
                      : t('Changes are made in Discord right away, respecting rate limits. A backup is taken automatically first.')
                  }
                  confirmLabel={t('Apply changes')}
                  danger={destructive.length > 0}
                  typeToConfirm={destructive.length ? 'DELETE' : undefined}
                  onConfirm={() => apply.mutateAsync()}
                  buttonProps={{ variant: destructive.length ? 'danger' : 'primary', icon: Play, disabled: !chosenOps.length || Boolean(activeRun) }}
                >
                  {t('Apply {n} change(s)', { n: chosenOps.length })}
                </ConfirmButton>
                {destructive.length > 0 && <p className="text-sm text-danger">{t('Includes {n} deletion(s). You will be asked to confirm with Discord.', { n: destructive.length })}</p>}
              </div>
            )}
          </Panel>
        )}

        <Panel title={t('Build history')}>
          {runs.isLoading ? (
            <Spinner />
          ) : (
            <DataTable
              caption={t('Build history')}
              rows={runs.data ?? []}
              rowKey={(r) => r.id}
              onRowClick={(r) => setViewRun(r.id)}
              empty={<EmptyState icon={Hammer} title={t('No builds yet')} body={t('Choose a template above and preview the changes to start.')} />}
              columns={[
                { key: 'id', header: '#', cell: (r) => <span className="num">{r.id}</span> },
                { key: 'tpl', header: t('Template'), cell: (r) => r.sourceRef ?? r.source },
                { key: 'status', header: t('Result'), cell: (r) => <RunStatus status={r.status} /> },
                { key: 'when', header: t('Started'), cell: (r) => fmtRelative(r.createdAt, locale) },
                { key: 'done', header: t('Finished'), hideOnMobile: true, cell: (r) => (r.finishedAt ? fmtDate(r.finishedAt, locale) : '—') },
              ]}
            />
          )}
        </Panel>
      </div>
      {importOpen && <ImportTemplate onClose={() => setImportOpen(false)} />}
      {viewRun && <RunDetail id={viewRun} onClose={() => setViewRun(null)} />}
    </>
  );
}

function RunStatus({ status }: { status: string }) {
  const { t } = useI18n();
  const map: Record<string, [string, 'olive' | 'warn' | 'danger' | 'info' | 'neutral']> = {
    completed: [t('Completed'), 'olive'],
    partial: [t('Partly completed'), 'warn'],
    failed: [t('Failed'), 'danger'],
    running: [t('Running'), 'info'],
    pending: [t('Waiting'), 'neutral'],
  };
  const [label, tone] = map[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

function RunDetail({ id, onClose }: { id: number; onClose(): void }) {
  const { t } = useI18n();
  const run = useGuildGet<RunRow>('builder-runs', `/builder/runs/${id}`);
  const results = run.data?.results ?? [];
  const failed = results.filter((r) => r.status === 'failed');
  const manual = results.filter((r) => r.status === 'manual');
  return (
    <Dialog open wide onOpenChange={(v) => !v && onClose()} title={t('Build #{n}', { n: id })} description={run.data ? undefined : t('Loading…')}>
      {run.isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {run.data && <RunStatus status={run.data.status} />}
          <p className="text-sm text-muted">{t('{done} done, {failed} failed, {skipped} skipped', { done: results.filter((r) => r.status === 'done').length, failed: failed.length, skipped: results.filter((r) => r.status === 'skipped').length })}</p>
          {failed.length > 0 && (
            <section>
              <h3 className="mb-1 font-semibold text-danger">{t('Failed steps')}</h3>
              <ul className="space-y-1 text-sm">
                {failed.map((r) => (
                  <li key={r.opId} className="flex gap-2">
                    <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
                    <span>
                      {r.title}
                      {r.error && <span className="block text-muted">{r.error}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-muted">{t('Run the template again after fixing the cause. Finished steps are not repeated.')}</p>
            </section>
          )}
          {manual.length > 0 && (
            <section>
              <h3 className="mb-1 font-semibold">{t('Finish these in Discord')}</h3>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">
                {manual.map((r) => (
                  <li key={r.opId}>{r.title}</li>
                ))}
              </ul>
            </section>
          )}
          <details>
            <summary className="cursor-pointer text-sm text-muted">{t('All steps')}</summary>
            <ul className="mt-2 max-h-[40dvh] space-y-0.5 overflow-y-auto text-sm">
              {results.map((r) => (
                <li key={r.opId} className="flex justify-between gap-3">
                  <span className="truncate">{r.title}</span>
                  <span className="shrink-0 text-faint">{r.status}</span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </Dialog>
  );
}

function DeleteTemplate({ id }: { id: string }) {
  const { t } = useI18n();
  const del = useGuildAction('DELETE', `/builder/templates/${id}`, { invalidate: ['builder-templates'], success: t('Template deleted') });
  return (
    <span onClick={(e) => e.preventDefault()}>
      <ConfirmButton title={t('Delete this template?')} body={t('Only the saved template is removed. Your server is not changed.')} confirmLabel={t('Delete template')} onConfirm={() => del.mutateAsync()} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete template') }}>
        <span className="sr-only">{t('Delete template')}</span>
      </ConfirmButton>
    </span>
  );
}

function ImportTemplate({ onClose }: { onClose(): void }) {
  const g = useGuild();
  const { t } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const submit = async () => {
    setBusy(true);
    setIssues([]);
    try {
      const template = JSON.parse(text);
      await api('POST', `${g.base}/builder/templates`, { template });
      toast({ level: 'success', title: t('Template imported') });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'builder-templates') });
      onClose();
    } catch (err) {
      if (err instanceof ApiError) setIssues(err.issues.length ? err.issues : [{ path: '', message: err.message }]);
      else setIssues([{ path: '', message: t('This is not valid JSON.') }]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={t('Import a template')}
      description={t('Paste or load a Forge Sentinel template (JSON). It is checked against the template rules before it is saved.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={() => void submit()}>
            {t('Import')}
          </Button>
        </>
      }
    >
      <input
        type="file"
        accept="application/json,.json"
        className="mb-3 block text-sm"
        aria-label={t('Load a file')}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) setText(await file.text());
        }}
      />
      <Field label={t('Template JSON')}>
        <TextArea rows={14} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-sm" />
      </Field>
      {issues.length > 0 && (
        <ul role="alert" className="mt-3 list-disc space-y-0.5 pl-5 text-sm text-danger">
          {issues.slice(0, 12).map((i, k) => (
            <li key={k}>
              {i.path && <code>{i.path}</code>} {i.message}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
