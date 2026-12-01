import type { ModuleConfig, Paginated } from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Hand, Lock, LockOpen, Pencil, Plus, Send, Ticket, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmButton, Dialog } from '../components/dialog';
import { ChannelField, NumberField, SwitchField, TextField } from '../components/fields';
import { Checkbox, Field, FormSection, Select, TextArea, TextInput } from '../components/form';
import { ChannelSelect, RoleMulti } from '../components/pickers';
import { DataTable, Pagination, SearchInput } from '../components/table';
import { Tabs } from '../components/tabs';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, KeyValue, PageHeader, PageSkeleton, Panel, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { fmtDate, fmtNumber, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { ModuleSettings, useModuleConfig } from '../lib/module';

interface TicketRow {
  id: number;
  number: number;
  categoryKey: string;
  openerId: string;
  openerTag: string;
  channelId: string | null;
  status: 'open' | 'claimed' | 'closed' | 'deleted';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  claimedBy: string | null;
  subject: string | null;
  answers: Record<string, string> | null;
  addedMembers: string[];
  createdAt: string;
  firstResponseAt: string | null;
  lastActivityAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closeReason: string | null;
  rating: number | null;
  ratingComment: string | null;
  transcriptKey: string | null;
  transcriptMessages: number | null;
}

function useTicketLabels() {
  const { t } = useI18n();
  return {
    status: { open: t('Open'), claimed: t('Claimed'), closed: t('Closed'), deleted: t('Deleted') } as Record<string, string>,
    priority: { low: t('Low'), normal: t('Normal'), high: t('High'), urgent: t('Urgent') } as Record<string, string>,
  };
}

const minutes = (n: number | null | undefined, t: (s: string, v?: Record<string, string | number>) => string) =>
  n === null || n === undefined ? '—' : n < 60 ? t('{n} min', { n: Math.round(n) }) : t('{n} h', { n: Math.round((n / 60) * 10) / 10 });

export function TicketsPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Tickets')} description={t('Private support channels members open from a panel. Staff see the tickets of the categories they handle.')} />
      <Tabs
        tabs={[
          { value: 'list', label: t('Tickets') },
          { value: 'panels', label: t('Panels'), hidden: !g.can('tickets.config') },
          { value: 'settings', label: t('Settings'), hidden: !g.can('tickets.view') },
        ]}
      >
        {(tab) => (tab === 'list' ? <TicketList /> : tab === 'panels' ? <TicketPanels /> : <TicketSettings />)}
      </Tabs>
    </>
  );
}

function TicketList() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const labels = useTicketLabels();
  const config = useModuleConfig('tickets');
  const categories = config.query.data?.config.categories ?? [];
  const [f, setF] = useQueryState({ status: 'open,claimed', category: '', q: '', page: '1' });
  const list = useGuildGet<Paginated<TicketRow>>('tickets', `/tickets${qs({ status: f.status === 'all' ? undefined : f.status, category: f.category, q: f.q, page: f.page, pageSize: 25 })}`, { placeholderData: (p) => p });
  const stats = useGuildGet<{ opened: number; closed: number; avgRating: number | null; avgFirstResponseMin: number | null; avgResolutionMin: number | null; openNow: number }>('tickets', '/tickets/stats?days=30');
  return (
    <>
      {stats.data && (
        <dl className="mb-6 flex flex-wrap gap-x-10 gap-y-3">
          {(
            [
              [t('Open now'), fmtNumber(stats.data.openNow, locale)],
              [t('Opened in 30 days'), fmtNumber(stats.data.opened, locale)],
              [t('First reply, average'), minutes(stats.data.avgFirstResponseMin, t)],
              [t('Time to close, average'), minutes(stats.data.avgResolutionMin, t)],
              [t('Rating'), stats.data.avgRating ? `${stats.data.avgRating.toFixed(1)} / 5` : '—'],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-muted">{label}</dt>
              <dd className="num font-display text-2xl font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Search by member or subject')} />
        <div className="w-44">
          <Select aria-label={t('Status')} value={f.status} onChange={(e) => setF({ status: e.target.value })} options={[{ value: 'open,claimed', label: t('Open') }, { value: 'closed', label: t('Closed') }, { value: 'all', label: t('All') }]} />
        </div>
        <div className="w-52">
          <Select aria-label={t('Category')} value={f.category} onChange={(e) => setF({ category: e.target.value })} placeholder={t('All categories')} options={categories.map((c) => ({ value: c.key, label: c.name }))} />
        </div>
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            <DataTable
              caption={t('Tickets')}
              rows={list.data!.items}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`/g/${g.guildId}/community/tickets/${r.id}`)}
              empty={<EmptyState icon={Ticket} title={t('No tickets here')} body={t('Post a ticket panel so members can open tickets.')} />}
              columns={[
                { key: 'n', header: '#', cell: (r) => <span className="num text-muted">{r.number}</span> },
                {
                  key: 'who',
                  header: t('Member'),
                  cell: (r) => (
                    <span>
                      <span className="block font-medium">{r.openerTag}</span>
                      <span className="text-sm text-muted">{categories.find((c) => c.key === r.categoryKey)?.name ?? r.categoryKey}</span>
                    </span>
                  ),
                },
                { key: 'subject', header: t('Subject'), hideOnMobile: true, cell: (r) => <span className="line-clamp-1 max-w-[280px] text-sm">{r.subject ?? '—'}</span> },
                { key: 'priority', header: t('Priority'), hideOnMobile: true, cell: (r) => <Badge tone={r.priority === 'urgent' ? 'danger' : r.priority === 'high' ? 'warn' : 'neutral'}>{labels.priority[r.priority]}</Badge> },
                { key: 'status', header: t('Status'), cell: (r) => <Badge tone={r.status === 'open' ? 'gold' : r.status === 'claimed' ? 'info' : 'neutral'}>{labels.status[r.status]}</Badge> },
                { key: 'activity', header: t('Last activity'), cell: (r) => <span className="text-sm">{fmtRelative(r.lastActivityAt ?? r.createdAt, locale)}</span> },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={25} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
    </>
  );
}

export function TicketPage() {
  const g = useGuild();
  const { id } = useParams();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const labels = useTicketLabels();
  const q = useGuildGet<TicketRow>('tickets', `/tickets/${id}`);
  const config = useModuleConfig('tickets');
  const [reason, setReason] = useState('');
  const [member, setMember] = useState('');
  const act = useGuildAction<Record<string, unknown>, TicketRow>('POST', `/tickets/${id}/actions`, { invalidate: ['tickets'], success: t('Ticket updated') });
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} />;
  const tk = q.data!;
  const category = config.query.data?.config.categories.find((c) => c.key === tk.categoryKey);
  const open = tk.status === 'open' || tk.status === 'claimed';
  return (
    <>
      <Link to={`/g/${g.guildId}/community/tickets`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ArrowLeft aria-hidden className="size-4" />
        {t('All tickets')}
      </Link>
      <PageHeader
        title={t('Ticket #{n}', { n: tk.number })}
        description={`${tk.openerTag} · ${category?.name ?? tk.categoryKey}`}
        actions={
          <>
            {tk.channelId && open && (
              <a href={`https://discord.com/channels/${g.guildId}/${tk.channelId}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-strong px-3 font-medium hover:bg-raised">
                <ExternalLink aria-hidden className="size-4" />
                {t('Open in Discord')}
              </a>
            )}
            {tk.transcriptKey && g.can('tickets.transcripts') && (
              <a href={`${g.base}/tickets/${tk.id}/transcript`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-strong px-3 font-medium hover:bg-raised">
                {t('Transcript')}
              </a>
            )}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title={t('Details')}>
          <KeyValue
            items={[
              [t('Status'), labels.status[tk.status]],
              [t('Priority'), labels.priority[tk.priority]],
              [t('Opened'), fmtDate(tk.createdAt, locale)],
              [t('First staff reply'), tk.firstResponseAt ? fmtRelative(tk.firstResponseAt, locale) : '—'],
              [t('Claimed by'), tk.claimedBy ?? '—'],
              [t('Closed'), tk.closedAt ? `${fmtDate(tk.closedAt, locale)}${tk.closeReason ? ` · ${tk.closeReason}` : ''}` : '—'],
              [t('Rating'), tk.rating ? `${'★'.repeat(tk.rating)}${tk.ratingComment ? ` · ${tk.ratingComment}` : ''}` : '—'],
              [t('Messages in transcript'), tk.transcriptMessages !== null ? String(tk.transcriptMessages) : '—'],
            ]}
          />
          {tk.answers && Object.keys(tk.answers).length > 0 && (
            <dl className="mt-5 space-y-3 border-t border-line pt-4">
              {Object.entries(tk.answers).map(([qid, a]) => (
                <div key={qid}>
                  <dt className="text-sm font-medium text-muted">{category?.questions.find((x) => x.id === qid)?.label ?? qid}</dt>
                  <dd className="whitespace-pre-wrap">{a || '—'}</dd>
                </div>
              ))}
            </dl>
          )}
        </Panel>
        <Panel title={t('Staff actions')} description={t('Only the support team of this category can act. Every action is posted in the ticket channel and logged.')}>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {open && tk.status !== 'claimed' && (
                <Button icon={Hand} onClick={() => act.mutate({ action: 'claim' })}>
                  {t('Claim')}
                </Button>
              )}
              {!open && tk.status !== 'deleted' && (
                <Button icon={LockOpen} onClick={() => act.mutate({ action: 'reopen' })}>
                  {t('Reopen')}
                </Button>
              )}
              <div className="w-40">
                <Select aria-label={t('Priority')} value={tk.priority} onChange={(e) => act.mutate({ action: 'priority', priority: e.target.value })} options={(['low', 'normal', 'high', 'urgent'] as const).map((p) => ({ value: p, label: labels.priority[p]! }))} />
              </div>
            </div>
            {open && (
              <div className="space-y-2">
                <Field label={t('Close with a reason (optional)')}>
                  <TextInput value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                </Field>
                <Button variant="primary" icon={Lock} loading={act.isPending} onClick={() => act.mutate({ action: 'close', reason: reason.trim() || null })}>
                  {t('Close ticket')}
                </Button>
              </div>
            )}
            {open && (
              <div className="space-y-2">
                <Field label={t('Add or remove a member by ID')}>
                  <TextInput value={member} inputMode="numeric" onChange={(e) => setMember(e.target.value.trim())} />
                </Field>
                <div className="flex gap-2">
                  <Button size="sm" icon={UserPlus} disabled={!/^\d{15,21}$/.test(member)} onClick={() => act.mutate({ action: 'add_member', userId: member })}>
                    {t('Add')}
                  </Button>
                  <Button size="sm" icon={UserMinus} disabled={!/^\d{15,21}$/.test(member)} onClick={() => act.mutate({ action: 'remove_member', userId: member })}>
                    {t('Remove')}
                  </Button>
                </div>
              </div>
            )}
            {tk.status !== 'deleted' && (
              <ConfirmButton
                title={t('Delete this ticket channel?')}
                body={t('A transcript is saved first if transcripts are on. The channel is deleted from Discord.')}
                confirmLabel={t('Delete channel')}
                onConfirm={async () => {
                  await act.mutateAsync({ action: 'delete' });
                  navigate(`/g/${g.guildId}/community/tickets`);
                }}
                buttonProps={{ variant: 'quiet', icon: Trash2 }}
              >
                {t('Delete channel')}
              </ConfirmButton>
            )}
          </div>
        </Panel>
      </div>
    </>
  );
}

interface TicketPanelRow {
  id: number;
  name: string;
  channelId: string;
  messageId: string | null;
  payload: { title: string; description: string };
  style: 'buttons' | 'select';
  categoryKeys: string[];
}

function TicketPanels() {
  const g = useGuild();
  const { t } = useI18n();
  const list = useGuildGet<TicketPanelRow[]>('ticket-panels', '/ticket-panels');
  const [editing, setEditing] = useState<TicketPanelRow | 'new' | null>(null);
  const del = useGuildAction<number>('DELETE', (id) => `/ticket-panels/${id}`, { invalidate: ['ticket-panels'], success: t('Panel deleted') });
  if (list.isLoading) return <Spinner />;
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
          {t('New panel')}
        </Button>
      </div>
      {list.data?.length ? (
        <div className="grid gap-4 md:grid-cols-2">
          {list.data.map((p) => (
            <Panel
              key={p.id}
              title={p.name}
              description={`#${g.channelName(p.channelId)} · ${p.style === 'select' ? t('Menu') : t('Buttons')}`}
              actions={
                <div className="flex gap-1">
                  <Button size="sm" variant="quiet" icon={Pencil} onClick={() => setEditing(p)}>
                    {t('Edit')}
                  </Button>
                  <ConfirmButton title={t('Delete this panel?')} body={t('The panel message is removed. Open tickets are not affected.')} confirmLabel={t('Delete panel')} onConfirm={() => del.mutateAsync(p.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete panel') }}>
                    <span className="sr-only">{t('Delete')}</span>
                  </ConfirmButton>
                </div>
              }
            >
              <p className="font-medium">{p.payload.title}</p>
              <p className="text-sm text-muted">{p.categoryKeys.join(', ')}</p>
            </Panel>
          ))}
        </div>
      ) : (
        <EmptyState icon={Ticket} title={t('No ticket panels yet')} body={t('A panel is the message with the buttons members use to open a ticket.')} />
      )}
      {editing && <TicketPanelEditor panel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function TicketPanelEditor({ panel, onClose }: { panel: TicketPanelRow | null; onClose(): void }) {
  const g = useGuild();
  const { t } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const config = useModuleConfig('tickets');
  const categories = config.query.data?.config.categories ?? [];
  const [name, setName] = useState(panel?.name ?? t('Support'));
  const [channelId, setChannelId] = useState<string | null>(panel?.channelId ?? null);
  const [title, setTitle] = useState(panel?.payload.title ?? t('Need help?'));
  const [description, setDescription] = useState(panel?.payload.description ?? t('Pick a topic below to open a private ticket with the team.'));
  const [style, setStyle] = useState<'buttons' | 'select'>(panel?.style ?? 'buttons');
  const [keys, setKeys] = useState<string[]>(panel?.categoryKeys ?? categories.map((c) => c.key));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(panel ? 'PUT' : 'POST', `${g.base}/ticket-panels${panel ? `/${panel.id}` : ''}`, { name, channelId, title, description, style, categoryKeys: keys });
      toast({ level: 'success', title: panel ? t('Panel updated in Discord') : t('Panel posted') });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'ticket-panels') });
      onClose();
    } catch (err) {
      toast({ level: 'error', title: err instanceof ApiError ? err.message : t('Could not save the panel') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={panel ? t('Edit ticket panel') : t('New ticket panel')}
      footer={
        <Button variant="primary" icon={Send} loading={busy} disabled={!channelId || !keys.length || !name.trim()} onClick={() => void save()}>
          {panel ? t('Save and update') : t('Save and post')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Name (staff only)')}>
          <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Channel')}>
          <ChannelSelect value={channelId} onChange={setChannelId} />
        </Field>
        <Field label={t('Title')}>
          <TextInput value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('Text')}>
          <TextArea rows={3} maxLength={4096} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={t('Show categories as')}>
          <Select value={style} onChange={(e) => setStyle(e.target.value as typeof style)} options={[{ value: 'buttons', label: t('Buttons (up to 25)') }, { value: 'select', label: t('A menu') }]} />
        </Field>
        <fieldset>
          <legend className="mb-1 font-medium">{t('Categories')}</legend>
          {categories.map((c) => (
            <Checkbox key={c.key} checked={keys.includes(c.key)} onChange={(v) => setKeys(v ? [...keys, c.key] : keys.filter((k) => k !== c.key))} label={`${c.emoji ? `${c.emoji} ` : ''}${c.name}`} description={c.description} />
          ))}
        </fieldset>
      </div>
    </Dialog>
  );
}

type TicketCategory = ModuleConfig<'tickets'>['categories'][number];

function TicketSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('tickets');
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ModuleSettings form={form}>
      {(d) => {
        const setCat = (i: number, patch: Partial<TicketCategory>) => form.setDraft({ ...d, categories: d.categories.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
        return (
          <>
            <FormSection title={t('Tickets')}>
              <SwitchField form={form} path="enabled" label={t('Tickets are on')} />
              <ChannelField form={form} path="transcriptChannelId" label={t('Send transcripts to')} help={t('Transcripts are saved as private HTML files; this channel gets a summary.')} />
              <ChannelField form={form} path="logChannelId" label={t('Log channel')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="maxOpenPerUser" label={t('Open tickets per member')} min={1} max={10} />
                <NumberField form={form} path="cooldownSeconds" label={t('Wait between tickets')} min={0} max={86400} suffix={t('seconds')} />
              </div>
              <TextField form={form} path="namePattern" label={t('Channel name')} help={t('Use {number} and {user}. Lowercase letters, numbers and dashes.')} maxLength={60} />
              <SwitchField form={form} path="ratings" label={t('Ask members to rate the support when a ticket closes')} />
              <NumberField form={form} path="deleteClosedAfterHours" label={t('Delete closed ticket channels after')} help={t('0 keeps them.')} min={0} max={720} suffix={t('hours')} />
            </FormSection>
            <FormSection title={t('Inactivity')}>
              <SwitchField form={form} path="autoClose.enabled" label={t('Close inactive tickets automatically')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="autoClose.inactiveHours" label={t('After no messages for')} min={1} max={720} suffix={t('hours')} />
                <NumberField form={form} path="autoClose.warnHours" label={t('Warn before closing')} min={0} max={168} suffix={t('hours')} />
              </div>
            </FormSection>
            <FormSection title={t('Categories')} description={t('Each category has its own team, channel group and intake questions.')}>
              {d.categories.map((c, i) => (
                <div key={c.key} className="rounded-[var(--radius-control)] border border-line">
                  <button type="button" className="flex w-full items-center justify-between gap-3 p-3 text-left" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                    <span className="font-medium">
                      {c.emoji} {c.name} <span className="text-sm font-normal text-faint">({c.key})</span>
                    </span>
                    <span className="text-sm text-muted">{t('{n} question(s)', { n: c.questions.length })}</span>
                  </button>
                  {open === i && (
                    <div className="space-y-4 border-t border-line p-3">
                      <div className="grid gap-4 sm:grid-cols-[1fr_6rem]">
                        <Field label={t('Name')}>
                          <TextInput value={c.name} maxLength={80} disabled={!form.canEdit} onChange={(e) => setCat(i, { name: e.target.value })} />
                        </Field>
                        <Field label={t('Emoji')}>
                          <TextInput value={c.emoji ?? ''} maxLength={64} disabled={!form.canEdit} onChange={(e) => setCat(i, { emoji: e.target.value || undefined })} />
                        </Field>
                      </div>
                      <Field label={t('Short description')}>
                        <TextInput value={c.description} maxLength={100} disabled={!form.canEdit} onChange={(e) => setCat(i, { description: e.target.value })} />
                      </Field>
                      <Field label={t('Support team roles')}>
                        <RoleMulti value={c.staffRoleIds} onChange={(v) => setCat(i, { staffRoleIds: v })} />
                      </Field>
                      <Field label={t('Create ticket channels under')}>
                        <ChannelSelect value={c.parentChannelId} onChange={(v) => setCat(i, { parentChannelId: v })} kind="category" />
                      </Field>
                      <Field label={t('First message in the ticket')}>
                        <TextArea rows={2} maxLength={2000} value={c.welcomeMessage} disabled={!form.canEdit} onChange={(e) => setCat(i, { welcomeMessage: e.target.value })} />
                      </Field>
                      <Checkbox checked={c.pingStaff} onChange={(v) => setCat(i, { pingStaff: v })} label={t('Mention the support team in new tickets')} />
                      <div className="space-y-2">
                        <p className="font-medium">{t('Questions (shown in a form before the ticket opens)')}</p>
                        {c.questions.map((q, k) => (
                          <div key={q.id} className="grid gap-2 sm:grid-cols-[1fr_9rem_auto_auto]">
                            <TextInput aria-label={t('Question')} value={q.label} maxLength={45} disabled={!form.canEdit} onChange={(e) => setCat(i, { questions: c.questions.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} />
                            <Select aria-label={t('Answer size')} value={q.style} disabled={!form.canEdit} onChange={(e) => setCat(i, { questions: c.questions.map((x, j) => (j === k ? { ...x, style: e.target.value as typeof q.style } : x)) })} options={[{ value: 'short', label: t('One line') }, { value: 'paragraph', label: t('Paragraph') }]} />
                            <Checkbox checked={q.required} onChange={(v) => setCat(i, { questions: c.questions.map((x, j) => (j === k ? { ...x, required: v } : x)) })} label={t('Required')} />
                            <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove question')} disabled={!form.canEdit} onClick={() => setCat(i, { questions: c.questions.filter((_, j) => j !== k) })} />
                          </div>
                        ))}
                        <Button size="sm" icon={Plus} disabled={!form.canEdit || c.questions.length >= 5} onClick={() => setCat(i, { questions: [...c.questions, { id: `q${Date.now().toString(36)}`, label: t('Question'), style: 'paragraph', required: true, maxLength: 1000 }] })}>
                          {t('Add question')}
                        </Button>
                      </div>
                      {d.categories.length > 1 && (
                        <Button size="sm" variant="quiet" icon={Trash2} disabled={!form.canEdit} onClick={() => form.setDraft({ ...d, categories: d.categories.filter((_, j) => j !== i) })}>
                          {t('Remove category')}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
              <NewCategory
                disabled={!form.canEdit || d.categories.length >= 25}
                taken={d.categories.map((c) => c.key)}
                onAdd={(key, name) => {
                  form.setDraft({ ...d, categories: [...d.categories, { key, name, description: '', staffRoleIds: [], parentChannelId: null, questions: [], welcomeMessage: d.categories[0]?.welcomeMessage ?? 'Thanks {user}!', pingStaff: false }] });
                  setOpen(d.categories.length);
                }}
              />
            </FormSection>
          </>
        );
      }}
    </ModuleSettings>
  );
}

function NewCategory({ onAdd, taken, disabled }: { onAdd(key: string, name: string): void; taken: string[]; disabled: boolean }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const key = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  const valid = key.length > 0 && !taken.includes(key);
  return (
    <div className="flex gap-2">
      <TextInput value={name} maxLength={80} placeholder={t('New category name')} aria-label={t('New category name')} onChange={(e) => setName(e.target.value)} disabled={disabled} />
      <Button
        icon={Plus}
        disabled={disabled || !valid}
        onClick={() => {
          onAdd(key, name.trim());
          setName('');
        }}
      >
        {t('Add')}
      </Button>
    </div>
  );
}

