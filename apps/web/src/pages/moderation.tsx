import type { CaseDTO, EvidenceDTO, Paginated } from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FileText, FolderOpen, Gavel, Link2, Paperclip, Plus, RefreshCw, Scale, ScrollText, Trash2, UserCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { BarList } from '../components/charts';
import { ConfirmButton } from '../components/dialog';
import { NumberField, SwitchField, ChannelField } from '../components/fields';
import { Field, FormSection, NumberInput, Select, TextArea, TextInput } from '../components/form';
import { ModActionDialog } from '../components/mod-actions';
import { DataTable, Pagination, SearchInput } from '../components/table';
import { Tabs } from '../components/tabs';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, KeyValue, PageHeader, PageSkeleton, Panel, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { fmtBytes, fmtDate, fmtDuration, fmtNumber, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { ModuleSettings, useModuleConfig } from '../lib/module';
import { CaseTypeLabel } from './general';

const CASE_TYPES = ['warn', 'unwarn', 'timeout', 'untimeout', 'kick', 'ban', 'tempban', 'unban', 'note', 'nick', 'role_add', 'role_remove', 'purge', 'slowmode', 'lock', 'unlock', 'quarantine', 'unquarantine'];

function CaseStatus({ c }: { c: Pick<CaseDTO, 'status' | 'error'> }) {
  const { t } = useI18n();
  const map: Record<string, [string, 'olive' | 'neutral' | 'danger' | 'warn' | 'info']> = {
    active: [t('Active'), 'warn'],
    expired: [t('Expired'), 'neutral'],
    revoked: [t('Revoked'), 'neutral'],
    failed: [t('Failed'), 'danger'],
    completed: [t('Done'), 'olive'],
  };
  const [label, tone] = map[c.status] ?? [c.status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

// ── Cases ─────────────────────────────────────────────────────────────────────────────────

export function CasesPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Cases')} description={t('Every moderation action, from the dashboard, slash commands and automatic protections.')} />
      <Tabs
        tabs={[
          { value: 'cases', label: t('Cases') },
          { value: 'settings', label: t('Settings'), hidden: !g.can('moderation.view') },
        ]}
      >
        {(tab) => (tab === 'cases' ? <CaseList /> : <ModerationSettings />)}
      </Tabs>
    </>
  );
}

function CaseList({ fixedType, fixedStatus }: { fixedType?: string; fixedStatus?: string }) {
  const g = useGuild();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [f, setF] = useQueryState({ type: fixedType ?? '', status: fixedStatus ?? '', userId: '', q: '', page: '1' });
  const [open, setOpen] = useState(false);
  const list = useGuildGet<Paginated<CaseDTO>>('cases', `/cases${qs({ type: f.type, status: f.status, userId: f.userId, q: f.q, page: f.page, pageSize: 25 })}`, { placeholderData: (p) => p });
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Search reason or member name')} />
        {!fixedType && (
          <div className="w-48">
            <Select aria-label={t('Type')} value={f.type} onChange={(e) => setF({ type: e.target.value })} placeholder={t('All types')} options={CASE_TYPES.map((v) => ({ value: v, label: v }))} />
          </div>
        )}
        {!fixedStatus && (
          <div className="w-40">
            <Select
              aria-label={t('Status')}
              value={f.status}
              onChange={(e) => setF({ status: e.target.value })}
              placeholder={t('Any status')}
              options={[
                { value: 'active', label: t('Active') },
                { value: 'expired', label: t('Expired') },
                { value: 'revoked', label: t('Revoked') },
                { value: 'completed', label: t('Done') },
                { value: 'failed', label: t('Failed') },
              ]}
            />
          </div>
        )}
        <div className="w-56">
          <TextInput aria-label={t('Member ID')} placeholder={t('Member ID')} value={f.userId} onChange={(e) => setF({ userId: /^\d{15,21}$/.test(e.target.value.trim()) || !e.target.value ? e.target.value.trim() : f.userId })} />
        </div>
        {g.can('moderation.act') && (
          <Button variant="primary" icon={Plus} onClick={() => setOpen(true)} className="ml-auto">
            {t('New action')}
          </Button>
        )}
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            <DataTable
              caption={t('Cases')}
              rows={list.data!.items}
              rowKey={(c) => c.id}
              onRowClick={(c) => navigate(`/g/${g.guildId}/moderation/cases/${c.caseNumber}`)}
              empty={<EmptyState icon={FolderOpen} title={t('No cases found')} body={t('Moderation actions appear here as they happen.')} />}
              columns={[
                { key: 'n', header: '#', cell: (c) => <span className="num text-muted">{c.caseNumber}</span> },
                { key: 'type', header: t('Action'), cell: (c) => <CaseTypeLabel type={c.type} /> },
                { key: 'target', header: t('Member'), cell: (c) => <span className="font-medium">{c.targetTag}</span> },
                { key: 'reason', header: t('Reason'), hideOnMobile: true, cell: (c) => <span className="line-clamp-1 max-w-[320px] text-sm text-muted">{c.reason ?? '—'}</span> },
                { key: 'mod', header: t('By'), hideOnMobile: true, cell: (c) => <span className="text-sm">{c.source === 'dashboard' || c.source === 'command' ? c.moderatorTag : c.source}</span> },
                { key: 'when', header: t('When'), cell: (c) => <span className="text-sm">{fmtRelative(c.createdAt, locale)}</span> },
                { key: 'status', header: t('Status'), cell: (c) => <CaseStatus c={c} /> },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={25} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
      {open && <ModActionDialog open onOpenChange={setOpen} initial="warn" />}
    </>
  );
}

function ModerationSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('moderation');
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <>
          <FormSection title={t('Actions')}>
            <SwitchField form={form} path="requireReason" label={t('Require a reason for every action')} />
            <SwitchField form={form} path="dmOnAction" label={t('Message members when they are warned, timed out, kicked or banned')} />
            <SwitchField form={form} path="showModeratorInDm" label={t('Include the moderator’s name in that message')} />
          </FormSection>
          <FormSection title={t('Warnings')} description={t('Escalation runs when a member reaches the number of active warnings.')}>
            <NumberField form={form} path="warnExpiryDays" label={t('Warnings expire after')} help={t('0 keeps them until removed.')} min={0} max={3650} suffix={t('days')} />
            <div className="space-y-2">
              {d.warnEscalation.map((step, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">{t('At')}</span>
                  <NumberInput aria-label={t('Warnings')} value={step.warnings} min={1} max={50} suffix={t('warnings')} disabled={!form.canEdit} onChange={(v) => form.setDraft({ ...d, warnEscalation: d.warnEscalation.map((x, j) => (j === i ? { ...x, warnings: v } : x)) })} />
                  <div className="w-36">
                    <Select
                      aria-label={t('Action')}
                      value={step.action}
                      disabled={!form.canEdit}
                      onChange={(e) => form.setDraft({ ...d, warnEscalation: d.warnEscalation.map((x, j) => (j === i ? { ...x, action: e.target.value as typeof step.action } : x)) })}
                      options={[
                        { value: 'timeout', label: t('Time out') },
                        { value: 'kick', label: t('Kick') },
                        { value: 'ban', label: t('Ban') },
                      ]}
                    />
                  </div>
                  {step.action !== 'kick' && (
                    <NumberInput aria-label={t('Minutes')} value={step.durationMinutes} min={0} max={40320} suffix={step.action === 'ban' ? t('minutes (0 = permanent)') : t('minutes')} disabled={!form.canEdit} onChange={(v) => form.setDraft({ ...d, warnEscalation: d.warnEscalation.map((x, j) => (j === i ? { ...x, durationMinutes: v } : x)) })} />
                  )}
                  <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove step')} disabled={!form.canEdit} onClick={() => form.setDraft({ ...d, warnEscalation: d.warnEscalation.filter((_, j) => j !== i) })} />
                </div>
              ))}
              <Button size="sm" icon={Plus} disabled={!form.canEdit || d.warnEscalation.length >= 10} onClick={() => form.setDraft({ ...d, warnEscalation: [...d.warnEscalation, { warnings: (d.warnEscalation.at(-1)?.warnings ?? 2) + 1, action: 'timeout', durationMinutes: 60 }] })}>
                {t('Add escalation step')}
              </Button>
            </div>
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

// ── Case detail ───────────────────────────────────────────────────────────────────────────

export function CasePage() {
  const g = useGuild();
  const { n } = useParams();
  const { t, locale } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useGuildGet<CaseDTO & { evidence: EvidenceDTO[]; metadata: Record<string, unknown> | null }>('cases', `/cases/${n}`);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [url, setUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const save = useGuildAction('PATCH', `/cases/${n}`, { body: () => ({ reason }), invalidate: ['cases'], success: t('Reason updated'), onSuccess: () => setEditing(false) });
  const addUrl = useGuildAction('POST', `/cases/${n}/evidence`, { body: () => ({ url }), invalidate: ['cases'], success: t('Link added'), onSuccess: () => setUrl('') });
  const undo = useGuildAction<Record<string, unknown>>('POST', '/actions', { invalidate: ['cases'], success: t('Done') });
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} />;
  const c = q.data!;
  const canEdit = g.can('moderation.act');
  const upload = async (file: File) => {
    if (file.size > 8 * 1024 * 1024) return toast({ level: 'error', title: t('Files can be up to 8 MB.') });
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      await api('POST', `${g.base}/cases/${n}/evidence`, body);
      toast({ level: 'success', title: t('File added') });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'cases') });
    } catch (err) {
      toast({ level: 'error', title: err instanceof ApiError ? err.message : t('Upload failed') });
    } finally {
      setUploading(false);
    }
  };
  return (
    <>
      <Link to={`/g/${g.guildId}/moderation/cases`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ArrowLeft aria-hidden className="size-4" />
        {t('All cases')}
      </Link>
      <PageHeader
        title={t('Case #{n}', { n: c.caseNumber })}
        description={`${c.targetTag} · ${fmtDate(c.createdAt, locale)}`}
        actions={
          canEdit && c.status === 'active' ? (
            c.type === 'warn' ? (
              <ConfirmButton title={t('Remove this warning?')} body={t('It stops counting towards escalation. A new case records the removal.')} confirmLabel={t('Remove warning')} danger={false} onConfirm={() => undo.mutateAsync({ type: 'unwarn', caseNumber: c.caseNumber })}>
                {t('Remove warning')}
              </ConfirmButton>
            ) : c.type === 'ban' || c.type === 'tempban' ? (
              <ConfirmButton title={t('Unban this member?')} body={t('They can rejoin with an invite.')} confirmLabel={t('Unban')} danger={false} onConfirm={() => undo.mutateAsync({ type: 'unban', userId: c.targetId })}>
                {t('Unban')}
              </ConfirmButton>
            ) : c.type === 'timeout' ? (
              <ConfirmButton title={t('Remove the timeout?')} body={t('They can talk again immediately.')} confirmLabel={t('Remove timeout')} danger={false} onConfirm={() => undo.mutateAsync({ type: 'untimeout', userId: c.targetId })}>
                {t('Remove timeout')}
              </ConfirmButton>
            ) : null
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title={t('Details')}>
          <KeyValue
            items={[
              [t('Action'), <CaseTypeLabel key="t" type={c.type} />],
              [t('Status'), <CaseStatus key="s" c={c} />],
              [t('Member'), `${c.targetTag} (${c.targetId})`],
              [t('Moderator'), c.moderatorTag],
              [t('Source'), c.source],
              [t('Duration'), fmtDuration(c.durationSeconds)],
              [t('Expires'), c.expiresAt ? fmtDate(c.expiresAt, locale) : '—'],
            ]}
          />
          {c.error && <p className="mt-3 text-sm text-danger">{c.error}</p>}
          <div className="mt-5">
            <h3 className="mb-1 font-semibold">{t('Reason')}</h3>
            {editing ? (
              <div className="space-y-2">
                <TextArea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex gap-2">
                  <Button size="sm" variant="primary" loading={save.isPending} disabled={!reason.trim()} onClick={() => save.mutate()}>
                    {t('Save')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    {t('Cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="whitespace-pre-wrap">
                {c.reason ?? <span className="text-muted">{t('No reason given.')}</span>}{' '}
                {canEdit && (
                  <button
                    type="button"
                    className="text-sm text-gold-ink hover:underline"
                    onClick={() => {
                      setReason(c.reason ?? '');
                      setEditing(true);
                    }}
                  >
                    {t('Edit')}
                  </button>
                )}
              </p>
            )}
          </div>
        </Panel>
        <Panel title={t('Evidence')} description={t('Files are stored on your server and shown only to staff. Images open inline; other files download.')}>
          {c.evidence.length ? (
            <ul className="space-y-2">
              {c.evidence.map((e) => (
                <li key={e.id} className="flex items-start gap-2 text-sm">
                  {e.kind === 'file' ? <Paperclip aria-hidden className="mt-0.5 size-4 shrink-0 text-faint" /> : <Link2 aria-hidden className="mt-0.5 size-4 shrink-0 text-faint" />}
                  <span className="min-w-0">
                    {e.kind === 'file' ? (
                      <a href={`${g.base}/cases/${c.caseNumber}/evidence/${e.id}`} target="_blank" rel="noreferrer" className="break-all text-gold-ink hover:underline">
                        {e.filename}
                      </a>
                    ) : (
                      <a href={e.url!} target="_blank" rel="noreferrer noopener nofollow" className="break-all text-gold-ink hover:underline">
                        {e.url}
                      </a>
                    )}
                    <span className="block text-faint">
                      {e.kind === 'file' && `${fmtBytes(e.size)} · `}
                      {fmtRelative(e.createdAt, locale)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t('No evidence attached.')}</p>
          )}
          {canEdit && (
            <div className="mt-4 space-y-3 border-t border-line pt-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-gold-ink">
                <FileText aria-hidden className="size-4" />
                {uploading ? t('Uploading…') : t('Attach a file (images, PDF or text, up to 8 MB)')}
                <input type="file" className="sr-only" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain" disabled={uploading} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
              </label>
              <div className="flex gap-2">
                <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-label={t('Evidence link')} />
                <Button icon={Link2} disabled={!/^https?:\/\/\S+$/.test(url)} loading={addUrl.isPending} onClick={() => addUrl.mutate()}>
                  {t('Add link')}
                </Button>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}

// ── Warnings ──────────────────────────────────────────────────────────────────────────────

export function WarningsPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Warnings')} description={t('Active warnings. They count towards the escalation steps set in Cases → Settings.')} />
      <CaseList fixedType="warn" fixedStatus="active" />
    </>
  );
}

// ── Bans ──────────────────────────────────────────────────────────────────────────────────

export function BansPage() {
  const g = useGuild();
  const { t } = useI18n();
  const [f, setF] = useQueryState({ q: '', page: '1' });
  const [refresh, setRefresh] = useState(0);
  const list = useGuildGet<Paginated<{ userId: string; tag: string; reason: string | null }>>('bans', `/bans${qs({ q: f.q, page: f.page, pageSize: 50, refresh: refresh ? '1' : undefined })}`, { placeholderData: (p) => p });
  const unban = useGuildAction<string>('POST', '/actions', { body: (userId) => ({ type: 'unban', userId }), invalidate: ['bans', 'cases'], success: t('Member unbanned') });
  return (
    <>
      <PageHeader
        title={t('Bans')}
        description={t('Everyone banned from the server, read from Discord (refreshed every minute).')}
        actions={
          <Button icon={RefreshCw} onClick={() => setRefresh((n) => n + 1)} loading={list.isFetching}>
            {t('Refresh')}
          </Button>
        }
      />
      <div className="mb-4">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Name, ID or reason')} />
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            <DataTable
              caption={t('Bans')}
              rows={list.data!.items}
              rowKey={(b) => b.userId}
              empty={<EmptyState icon={Gavel} title={t('No bans')} body={t('Nobody is banned, or nobody matches the search.')} />}
              columns={[
                {
                  key: 'user',
                  header: t('Member'),
                  cell: (b) => (
                    <span>
                      <span className="block font-medium">{b.tag}</span>
                      <span className="num text-sm text-muted">{b.userId}</span>
                    </span>
                  ),
                },
                { key: 'reason', header: t('Reason'), cell: (b) => <span className="text-sm">{b.reason ?? '—'}</span> },
                {
                  key: 'x',
                  header: '',
                  className: 'text-right',
                  cell: (b) => (
                    <span className="flex justify-end gap-2">
                      <Link to={`/g/${g.guildId}/moderation/cases?userId=${b.userId}`} className="text-sm text-gold-ink hover:underline">
                        {t('Cases')}
                      </Link>
                      {g.can('moderation.act') && (
                        <ConfirmButton title={t('Unban {name}?', { name: b.tag })} body={t('They can rejoin with an invite. A case records the unban.')} confirmLabel={t('Unban')} danger={false} onConfirm={() => unban.mutateAsync(b.userId)} buttonProps={{ size: 'sm', variant: 'quiet' }}>
                          {t('Unban')}
                        </ConfirmButton>
                      )}
                    </span>
                  ),
                },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={50} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
    </>
  );
}

// ── Appeals ───────────────────────────────────────────────────────────────────────────────

interface AppealRow {
  id: number;
  caseId: number | null;
  userId: string;
  userTag: string;
  answers: Record<string, string>;
  status: 'pending' | 'accepted' | 'rejected';
  reviewerId: string | null;
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export function AppealsPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Appeals')} description={t('Banned members can ask to be unbanned from a link in their ban message. Accepting an appeal unbans them.')} />
      <Tabs
        tabs={[
          { value: 'list', label: t('Appeals') },
          { value: 'settings', label: t('Settings'), hidden: !g.can('moderation.view') },
        ]}
      >
        {(tab) => (tab === 'list' ? <AppealList /> : <AppealSettings />)}
      </Tabs>
    </>
  );
}

function AppealList() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ status: 'pending' });
  const list = useGuildGet<AppealRow[]>('appeals', `/appeals${qs({ status: f.status })}`);
  const config = useModuleConfig('moderation');
  const questions = config.draft?.appeals.questions ?? [];
  const [notes, setNotes] = useState<Record<number, string>>({});
  const decide = useGuildAction<{ id: number; accept: boolean }>('POST', (v) => `/appeals/${v.id}/decision`, {
    body: (v) => ({ accept: v.accept, note: notes[v.id]?.trim() || null }),
    invalidate: ['appeals', 'bans', 'cases'],
    success: t('Decision sent to the member'),
  });
  return (
    <>
      <div className="mb-4 w-48">
        <Select aria-label={t('Status')} value={f.status} onChange={(e) => setF({ status: e.target.value })} options={[{ value: 'pending', label: t('Waiting') }, { value: 'accepted', label: t('Accepted') }, { value: 'rejected', label: t('Rejected') }]} />
      </div>
      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data!.length ? (
        <EmptyState icon={Scale} title={t('No appeals here')} body={f.status === 'pending' ? t('New appeals show up here and in your notifications.') : undefined} />
      ) : (
        <div className="space-y-4">
          {list.data!.map((a) => (
            <Panel key={a.id} title={`${a.userTag}`} description={`${t('Appeal #{n}', { n: a.id })} · ${fmtRelative(a.createdAt, locale)} · ${a.userId}`}>
              <dl className="space-y-3">
                {Object.entries(a.answers).map(([qid, answer]) => (
                  <div key={qid}>
                    <dt className="text-sm font-medium text-muted">{questions.find((q) => q.id === qid)?.label ?? qid}</dt>
                    <dd className="whitespace-pre-wrap">{answer || '—'}</dd>
                  </div>
                ))}
              </dl>
              {a.status === 'pending' && g.can('appeals.manage') ? (
                <div className="mt-4 space-y-2 border-t border-line pt-4">
                  <Field label={t('Note to the member (optional)')}>
                    <TextArea rows={2} maxLength={1000} value={notes[a.id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))} />
                  </Field>
                  <div className="flex gap-2">
                    <ConfirmButton title={t('Accept and unban?')} body={t('The member is unbanned and told by direct message.')} confirmLabel={t('Accept appeal')} danger={false} onConfirm={() => decide.mutateAsync({ id: a.id, accept: true })} buttonProps={{ variant: 'primary', icon: UserCheck }}>
                      {t('Accept')}
                    </ConfirmButton>
                    <ConfirmButton title={t('Reject this appeal?')} body={t('The ban stays. The member can appeal again after the waiting period.')} confirmLabel={t('Reject appeal')} onConfirm={() => decide.mutateAsync({ id: a.id, accept: false })}>
                      {t('Reject')}
                    </ConfirmButton>
                  </div>
                </div>
              ) : (
                a.status !== 'pending' && (
                  <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
                    {a.status === 'accepted' ? t('Accepted') : t('Rejected')} {a.reviewedAt ? fmtRelative(a.reviewedAt, locale) : ''} {a.reviewNote ? `· ${a.reviewNote}` : ''}
                  </p>
                )
              )}
            </Panel>
          ))}
        </div>
      )}
    </>
  );
}

function AppealSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('moderation');
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <>
          <FormSection title={t('Appeals')}>
            <SwitchField form={form} path="appeals.enabled" label={t('Accept ban appeals')} help={t('Ban messages include a link to the appeal page.')} />
            <NumberField form={form} path="appeals.cooldownDays" label={t('Waiting time between appeals')} min={0} max={365} suffix={t('days')} />
            <ChannelField form={form} path="appeals.notifyChannelId" label={t('Post new appeals in')} />
          </FormSection>
          <FormSection title={t('Questions')} description={t('Up to five questions on the appeal form.')}>
            {d.appeals.questions.map((q, i) => (
              <div key={i} className="grid gap-2 rounded-[var(--radius-control)] border border-line p-3 sm:grid-cols-[1fr_auto_auto]">
                <TextInput aria-label={t('Question')} value={q.label} maxLength={120} disabled={!form.canEdit} onChange={(e) => form.setDraft({ ...d, appeals: { ...d.appeals, questions: d.appeals.questions.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) } })} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4 accent-[var(--gold)]" checked={q.required} disabled={!form.canEdit} onChange={(e) => form.setDraft({ ...d, appeals: { ...d.appeals, questions: d.appeals.questions.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) } })} />
                  {t('Required')}
                </label>
                <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove question')} disabled={!form.canEdit} onClick={() => form.setDraft({ ...d, appeals: { ...d.appeals, questions: d.appeals.questions.filter((_, j) => j !== i) } })} />
              </div>
            ))}
            <Button
              size="sm"
              icon={Plus}
              disabled={!form.canEdit || d.appeals.questions.length >= 5}
              onClick={() => form.setDraft({ ...d, appeals: { ...d.appeals, questions: [...d.appeals.questions, { id: `q${Date.now().toString(36)}`, label: t('New question'), required: false, maxLength: 1000 }] } })}
            >
              {t('Add question')}
            </Button>
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

// ── Moderators ────────────────────────────────────────────────────────────────────────────

export function ModeratorsPage() {
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ days: '30' });
  const list = useGuildGet<{ moderatorId: string; moderatorTag: string; total: number; byType: Record<string, number> }[]>('cases', `/moderators?days=${f.days}`);
  return (
    <>
      <PageHeader title={t('Moderators')} description={t('Who handled which actions. Automatic protections appear under their own names.')} />
      <div className="mb-4 w-48">
        <Select aria-label={t('Period')} value={f.days} onChange={(e) => setF({ days: e.target.value })} options={[{ value: '7', label: t('Last 7 days') }, { value: '30', label: t('Last 30 days') }, { value: '90', label: t('Last 90 days') }, { value: '365', label: t('Last year') }]} />
      </div>
      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data!.length ? (
        <EmptyState icon={UserCheck} title={t('No actions in this period')} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <Panel title={t('Actions per moderator')}>
            <BarList items={list.data!.map((m) => ({ label: m.moderatorTag, value: m.total }))} empty={t('No actions in this period')} />
          </Panel>
          <Panel title={t('Breakdown')}>
            <DataTable
              caption={t('Breakdown')}
              rows={list.data!}
              rowKey={(m) => m.moderatorId}
              columns={[
                { key: 'mod', header: t('Moderator'), cell: (m) => <span className="font-medium">{m.moderatorTag}</span> },
                { key: 'total', header: t('Total'), cell: (m) => <span className="num">{fmtNumber(m.total, locale)}</span> },
                {
                  key: 'types',
                  header: t('Actions'),
                  cell: (m) => (
                    <span className="text-sm text-muted">
                      {Object.entries(m.byType)
                        .sort((a, b) => b[1] - a[1])
                        .map(([type, n]) => `${type} ${n}`)
                        .join(', ')}
                    </span>
                  ),
                },
              ]}
            />
          </Panel>
        </div>
      )}
    </>
  );
}

// ── Audit log ─────────────────────────────────────────────────────────────────────────────

interface AuditRow {
  id: number;
  actorId: string | null;
  actorType: string;
  source: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export function AuditLogPage() {
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ q: '', action: '', actorId: '', from: '', to: '', page: '1' });
  const [open, setOpen] = useState<number | null>(null);
  const list = useGuildGet<Paginated<AuditRow>>('audit', `/audit-logs${qs({ q: f.q, action: f.action, actorId: f.actorId, from: f.from, to: f.to, page: f.page, pageSize: 50 })}`, { placeholderData: (p) => p });
  return (
    <>
      <PageHeader title={t('Audit logs')} description={t('Every change made through the dashboard, slash commands and automatic systems, with who did it.')} />
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Search')} />
        <div className="w-48">
          <TextInput aria-label={t('Action')} placeholder={t('Action, e.g. config.')} value={f.action} onChange={(e) => setF({ action: e.target.value })} />
        </div>
        <div className="w-52">
          <TextInput aria-label={t('Actor ID')} placeholder={t('Actor ID')} value={f.actorId} onChange={(e) => setF({ actorId: /^\d{15,21}$/.test(e.target.value.trim()) || !e.target.value ? e.target.value.trim() : f.actorId })} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          {t('From')}
          <input type="date" value={f.from} onChange={(e) => setF({ from: e.target.value })} className="h-10 rounded-[var(--radius-control)] border border-line-strong bg-sunken px-2" />
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t('To')}
          <input type="date" value={f.to} onChange={(e) => setF({ to: e.target.value })} className="h-10 rounded-[var(--radius-control)] border border-line-strong bg-sunken px-2" />
        </label>
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            <DataTable
              caption={t('Audit logs')}
              rows={list.data!.items}
              rowKey={(r) => r.id}
              onRowClick={(r) => setOpen(open === r.id ? null : r.id)}
              empty={<EmptyState icon={ScrollText} title={t('No entries match')} />}
              columns={[
                { key: 'when', header: t('When'), cell: (r) => <span className="text-sm whitespace-nowrap">{fmtDate(r.createdAt, locale)}</span> },
                { key: 'action', header: t('Action'), cell: (r) => <code className="text-sm">{r.action}</code> },
                {
                  key: 'actor',
                  header: t('By'),
                  cell: (r) => (
                    <span className="text-sm">
                      {r.actorId ?? r.actorType} <span className="text-faint">· {r.source}</span>
                    </span>
                  ),
                },
                {
                  key: 'details',
                  header: t('Details'),
                  hideOnMobile: true,
                  cell: (r) =>
                    open === r.id ? (
                      <pre className="max-w-[520px] overflow-x-auto rounded bg-sunken p-2 text-xs whitespace-pre-wrap">{JSON.stringify({ target: r.targetType ? `${r.targetType}:${r.targetId}` : undefined, ...r.details }, null, 2)}</pre>
                    ) : (
                      <span className="line-clamp-1 max-w-[360px] text-sm text-muted">{r.targetType ? `${r.targetType} ${r.targetId ?? ''}` : ''}</span>
                    ),
                },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={50} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
    </>
  );
}

