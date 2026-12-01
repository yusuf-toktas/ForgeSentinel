import type { MessagePayload } from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Copy, FlaskConical, GitBranch, History, KeyRound, Pencil, Play, Plus, RefreshCw, Save, Send, SquareSlash, Trash2, Workflow } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ConfirmButton, Dialog, Drawer } from '../components/dialog';
import { NumberField } from '../components/fields';
import { Checkbox, Field, FormSection, NumberInput, Select, Switch, TagInput, TextInput } from '../components/form';
import { DiscordPreview, MessageEditor, emptyPayload } from '../components/message-editor';
import { ChannelMulti, ChannelSelect, RoleMulti, RoleSelect } from '../components/pickers';
import { DataTable } from '../components/table';
import { Tabs } from '../components/tabs';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, PageHeader, Panel, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { cx, fmtDate, fmtNumber, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { useGuildAction, useGuildGet } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { ModuleSettings, useModuleConfig } from '../lib/module';

/** POST/PUT with toast + cache invalidation, keeping the dialog open on validation errors. */
function useSaver(area: string) {
  const g = useGuild();
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const save = async <R,>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown, success: string): Promise<R | null> => {
    setBusy(true);
    try {
      const r = await api<R>(method, `${g.base}${path}`, body);
      toast({ level: 'success', title: success });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, area) });
      return r;
    } catch (err) {
      if (!(err instanceof ApiError && err.reauth)) {
        const issues = err instanceof ApiError && err.issues.length ? err.issues.slice(0, 5).map((i) => `${i.path ? `${i.path}: ` : ''}${i.message}`).join('\n') : undefined;
        toast({ level: 'error', title: err instanceof Error ? err.message : t('Could not save'), body: issues });
      }
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { save, busy };
}

// ── Embed builder ─────────────────────────────────────────────────────────────────────────

interface EmbedTemplate {
  id: number;
  name: string;
  payload: MessagePayload;
  updatedAt: string;
}
interface ManagedMessage {
  id: number;
  channelId: string;
  messageId: string;
  payload: MessagePayload;
  createdAt: string;
  updatedAt: string;
}

export function EmbedsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const templates = useGuildGet<EmbedTemplate[]>('embeds', '/embeds/templates');
  const sent = useGuildGet<ManagedMessage[]>('embeds', '/embeds/messages');
  const { save, busy } = useSaver('embeds');
  const [payload, setPayload] = useState<MessagePayload>({ content: '', embeds: [{ title: t('Announcement'), description: t('Write your message here.'), color: 0xd4a853, fields: [] }], rows: [] });
  const [name, setName] = useState(t('New message'));
  const [current, setCurrent] = useState<{ kind: 'template'; id: number } | { kind: 'message'; id: number; channelId: string } | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const dup = useGuildAction<number>('POST', (id) => `/embeds/templates/${id}/duplicate`, { body: () => ({}), invalidate: ['embeds'], success: t('Template duplicated') });
  const del = useGuildAction<number>('DELETE', (id) => `/embeds/templates/${id}`, { invalidate: ['embeds'], success: t('Template deleted') });
  const load = (p: MessagePayload, next: typeof current, n?: string) => {
    setPayload(structuredClone(p));
    setCurrent(next);
    if (n) setName(n);
  };
  return (
    <>
      <PageHeader title={t('Embed builder')} description={t('Design messages with embeds, buttons and role menus, save them as templates, post them, and edit posted messages later.')} />
      <div className="grid gap-6 xl:grid-cols-[260px_minmax(0,1fr)_minmax(0,400px)]">
        <aside className="space-y-6">
          <Panel title={t('Templates')} actions={<Button size="sm" variant="quiet" icon={Plus} aria-label={t('New message')} onClick={() => load(emptyPayload(), null, t('New message'))} />}>
            {templates.isLoading ? (
              <Spinner />
            ) : templates.data?.length ? (
              <ul className="space-y-1">
                {templates.data.map((tpl) => (
                  <li key={tpl.id} className={cx('group flex items-center justify-between rounded-md px-2 py-1', current?.kind === 'template' && current.id === tpl.id && 'bg-gold-soft')}>
                    <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => load(tpl.payload, { kind: 'template', id: tpl.id }, tpl.name)}>
                      {tpl.name}
                    </button>
                    <span className="flex opacity-70 group-hover:opacity-100">
                      <Button size="sm" variant="quiet" icon={Copy} aria-label={t('Duplicate')} onClick={() => dup.mutate(tpl.id)} />
                      <ConfirmButton title={t('Delete this template?')} body={t('Messages already posted are not changed.')} confirmLabel={t('Delete template')} onConfirm={() => del.mutateAsync(tpl.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete template') }}>
                        <span className="sr-only">{t('Delete')}</span>
                      </ConfirmButton>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t('No templates yet.')}</p>
            )}
          </Panel>
          <Panel title={t('Posted messages')}>
            {sent.data?.length ? (
              <ul className="space-y-1">
                {sent.data.slice(0, 30).map((m) => (
                  <li key={m.id}>
                    <button type="button" className={cx('w-full truncate rounded-md px-2 py-1 text-left text-sm hover:bg-raised', current?.kind === 'message' && current.id === m.id && 'bg-gold-soft')} onClick={() => load(m.payload, { kind: 'message', id: m.id, channelId: m.channelId }, m.payload.embeds[0]?.title ?? t('Message'))}>
                      #{g.channelName(m.channelId)} · {m.payload.embeds[0]?.title ?? (m.payload.content.slice(0, 30) || t('Message'))}
                      <span className="block text-xs text-faint">{fmtRelative(m.updatedAt, locale)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t('Messages you post from here appear in this list so you can edit them.')}</p>
            )}
          </Panel>
        </aside>
        <Panel>
          {current?.kind === 'message' && <p className="mb-4 rounded-[var(--radius-control)] bg-info-soft p-2 text-sm">{t('Editing a message posted in #{channel}. Saving updates it in Discord.', { channel: g.channelName(current.channelId) })}</p>}
          <Field label={t('Name (staff only)')}>
            <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="mt-4">
            <MessageEditor value={payload} onChange={setPayload} />
          </div>
          <div className="mt-6 flex flex-wrap items-end gap-3 border-t border-line pt-4">
            {current?.kind === 'message' ? (
              <Button variant="primary" icon={Save} loading={busy} onClick={() => void save('PUT', `/embeds/messages/${current.id}`, { payload }, t('Message updated in Discord'))}>
                {t('Update posted message')}
              </Button>
            ) : (
              <>
                <Button
                  icon={Save}
                  loading={busy}
                  onClick={async () => {
                    const r = await save<EmbedTemplate>(current?.kind === 'template' ? 'PUT' : 'POST', current?.kind === 'template' ? `/embeds/templates/${current.id}` : '/embeds/templates', { name, payload }, t('Template saved'));
                    if (r) setCurrent({ kind: 'template', id: r.id });
                  }}
                >
                  {current?.kind === 'template' ? t('Save template') : t('Save as template')}
                </Button>
                <div className="w-56">
                  <ChannelSelect value={channelId} onChange={setChannelId} />
                </div>
                <Button variant="primary" icon={Send} disabled={!channelId} loading={busy} onClick={() => void save('POST', '/embeds/send', { channelId, payload }, t('Message posted'))}>
                  {t('Post to channel')}
                </Button>
              </>
            )}
          </div>
        </Panel>
        <div className="space-y-2 xl:sticky xl:top-24 xl:self-start">
          <h3 className="font-semibold">{t('Preview')}</h3>
          <DiscordPreview payload={payload} />
          <p className="text-xs text-faint">{t('Variables are filled with sample values in the preview.')}</p>
        </div>
      </div>
    </>
  );
}

// ── Custom commands ───────────────────────────────────────────────────────────────────────

interface CommandRow {
  id: number;
  name: string;
  description: string;
  kind: 'slash' | 'text';
  matchType: 'exact' | 'starts_with' | 'contains' | 'word';
  response: MessagePayload;
  actions: { type: 'add_role' | 'remove_role' | 'toggle_role'; roleId: string }[];
  ephemeral: boolean;
  allowedRoleIds: string[];
  allowedChannelIds: string[];
  requiredPermissions: string[];
  cooldownSeconds: number;
  cooldownScope: 'user' | 'guild';
  enabled: boolean;
  uses: number;
  discordCommandId: string | null;
}

export function CommandsPage() {
  const { t } = useI18n();
  const list = useGuildGet<CommandRow[]>('commands', '/custom-commands');
  const [editing, setEditing] = useState<CommandRow | 'new' | null>(null);
  const del = useGuildAction<number>('DELETE', (id) => `/custom-commands/${id}`, { invalidate: ['commands'], success: t('Command deleted') });
  return (
    <>
      <PageHeader
        title={t('Custom commands')}
        description={t('Your own slash commands and text triggers that reply with a message and can give or take roles.')}
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
            {t('New command')}
          </Button>
        }
      />
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <DataTable
            caption={t('Custom commands')}
            rows={list.data!}
            rowKey={(c) => c.id}
            onRowClick={(c) => setEditing(c)}
            empty={<EmptyState icon={SquareSlash} title={t('No custom commands yet')} body={t('For example /modlist that links your mod list, or a "rules" trigger.')} />}
            columns={[
              { key: 'name', header: t('Command'), cell: (c) => <code className="font-medium">{c.kind === 'slash' ? `/${c.name}` : c.name}</code> },
              { key: 'kind', header: t('Type'), cell: (c) => (c.kind === 'slash' ? t('Slash command') : t('Text trigger')) },
              { key: 'uses', header: t('Used'), hideOnMobile: true, cell: (c) => <span className="num">{c.uses}</span> },
              { key: 'enabled', header: t('Status'), cell: (c) => <Badge tone={c.enabled ? 'olive' : 'neutral'}>{c.enabled ? t('On') : t('Off')}</Badge> },
              {
                key: 'x',
                header: '',
                className: 'text-right',
                cell: (c) => (
                  <span onClick={(e) => e.stopPropagation()}>
                    <ConfirmButton title={t('Delete {name}?', { name: c.name })} body={c.kind === 'slash' ? t('The slash command is removed from Discord.') : t('The trigger stops working.')} confirmLabel={t('Delete command')} onConfirm={() => del.mutateAsync(c.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete command') }}>
                      <span className="sr-only">{t('Delete')}</span>
                    </ConfirmButton>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Panel>
      {editing && <CommandEditor command={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CommandEditor({ command, onClose }: { command: CommandRow | null; onClose(): void }) {
  const { t } = useI18n();
  const { save, busy } = useSaver('commands');
  const [c, setC] = useState<Omit<CommandRow, 'id' | 'uses' | 'discordCommandId'>>(
    command ?? {
      name: '',
      description: t('Custom command'),
      kind: 'slash',
      matchType: 'exact',
      response: { content: '', embeds: [{ title: t('Title'), description: t('Reply text'), color: 0xd4a853, fields: [] }], rows: [] },
      actions: [],
      ephemeral: false,
      allowedRoleIds: [],
      allowedChannelIds: [],
      requiredPermissions: [],
      cooldownSeconds: 0,
      cooldownScope: 'user',
      enabled: true,
    },
  );
  const set = (patch: Partial<typeof c>) => setC((x) => ({ ...x, ...patch }));
  const nameOk = c.kind === 'slash' ? /^[a-z0-9_-]{1,32}$/.test(c.name) : c.name.trim().length > 0;
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={command ? t('Edit command') : t('New command')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!nameOk} onClick={async () => (await save(command ? 'PUT' : 'POST', command ? `/custom-commands/${command.id}` : '/custom-commands', c, t('Command saved'))) && onClose()}>
            {t('Save command')}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Type')}>
              <Select value={c.kind} onChange={(e) => set({ kind: e.target.value as typeof c.kind })} options={[{ value: 'slash', label: t('Slash command') }, { value: 'text', label: t('Text trigger') }]} />
            </Field>
            <Field label={c.kind === 'slash' ? t('Name (without /)') : t('Trigger text')} error={c.name && !nameOk ? t('Use 1–32 lowercase letters, digits, - or _') : undefined}>
              <TextInput value={c.name} maxLength={c.kind === 'slash' ? 32 : 60} onChange={(e) => set({ name: e.target.value.toLowerCase() })} />
            </Field>
          </div>
          {c.kind === 'slash' ? (
            <Field label={t('Description shown in Discord')}>
              <TextInput value={c.description} maxLength={100} onChange={(e) => set({ description: e.target.value })} />
            </Field>
          ) : (
            <Field label={t('Match')}>
              <Select value={c.matchType} onChange={(e) => set({ matchType: e.target.value as typeof c.matchType })} options={[{ value: 'exact', label: t('The whole message is the trigger') }, { value: 'starts_with', label: t('The message starts with it') }, { value: 'word', label: t('It appears as a word') }, { value: 'contains', label: t('It appears anywhere') }]} />
            </Field>
          )}
          <MessageEditor value={c.response} onChange={(response) => set({ response })} compact />
          {c.kind === 'slash' && <Checkbox checked={c.ephemeral} onChange={(v) => set({ ephemeral: v })} label={t('Only the person who used it sees the reply')} />}
          <div className="space-y-2">
            <p className="font-medium">{t('Role changes')}</p>
            {c.actions.map((a, i) => (
              <div key={i} className="flex gap-2">
                <div className="w-40">
                  <Select aria-label={t('Action')} value={a.type} onChange={(e) => set({ actions: c.actions.map((x, j) => (j === i ? { ...x, type: e.target.value as typeof a.type } : x)) })} options={[{ value: 'add_role', label: t('Give') }, { value: 'remove_role', label: t('Take') }, { value: 'toggle_role', label: t('Toggle') }]} />
                </div>
                <div className="min-w-0 flex-1">
                  <RoleSelect value={a.roleId || null} filter="assignable" onChange={(v) => set({ actions: c.actions.map((x, j) => (j === i ? { ...x, roleId: v ?? '' } : x)) })} />
                </div>
                <Button variant="quiet" icon={Trash2} aria-label={t('Remove')} onClick={() => set({ actions: c.actions.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button size="sm" icon={Plus} disabled={c.actions.length >= 5} onClick={() => set({ actions: [...c.actions, { type: 'toggle_role', roleId: '' }] })}>
              {t('Add role change')}
            </Button>
          </div>
          <Field label={t('Only members with one of these roles')} help={t('Leave empty for everyone.')}>
            <RoleMulti value={c.allowedRoleIds} onChange={(v) => set({ allowedRoleIds: v })} />
          </Field>
          <Field label={t('Only in these channels')} help={t('Leave empty for every channel.')}>
            <ChannelMulti value={c.allowedChannelIds} onChange={(v) => set({ allowedChannelIds: v })} />
          </Field>
          <div className="flex flex-wrap items-end gap-4">
            <Field label={t('Cooldown')}>
              <NumberInput value={c.cooldownSeconds} onChange={(v) => set({ cooldownSeconds: v })} min={0} max={86400} suffix={t('seconds')} />
            </Field>
            <Field label={t('Per')}>
              <Select value={c.cooldownScope} onChange={(e) => set({ cooldownScope: e.target.value as typeof c.cooldownScope })} options={[{ value: 'user', label: t('Member') }, { value: 'guild', label: t('Whole server') }]} />
            </Field>
            <Field label={t('Enabled')} inline>
              <Switch checked={c.enabled} onChange={(v) => set({ enabled: v })} />
            </Field>
          </div>
        </div>
        <div className="space-y-2 lg:sticky lg:top-0 lg:self-start">
          <h3 className="font-semibold">{t('Reply preview')}</h3>
          <DiscordPreview payload={c.response} />
        </div>
      </div>
    </Dialog>
  );
}

// ── Scheduled messages ────────────────────────────────────────────────────────────────────

interface ScheduledRow {
  id: number;
  name: string;
  channelId: string;
  payload: MessagePayload;
  mode: 'once' | 'cron';
  runAt: string | null;
  cron: string | null;
  timezone: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function ScheduledPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<ScheduledRow[]>('scheduled', '/scheduled-messages');
  const [editing, setEditing] = useState<ScheduledRow | 'new' | null>(null);
  const del = useGuildAction<number>('DELETE', (id) => `/scheduled-messages/${id}`, { invalidate: ['scheduled'], success: t('Scheduled message deleted') });
  const run = useGuildAction<number>('POST', (id) => `/scheduled-messages/${id}/run-now`, { body: () => ({}), invalidate: ['scheduled'], success: t('Posted now') });
  return (
    <>
      <PageHeader
        title={t('Scheduled messages')}
        description={t('Post a message once at a set time, or on a repeating schedule. Schedules survive restarts.')}
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
            {t('New schedule')}
          </Button>
        }
      />
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : (
          <DataTable
            caption={t('Scheduled messages')}
            rows={list.data ?? []}
            rowKey={(r) => r.id}
            onRowClick={(r) => setEditing(r)}
            empty={<EmptyState icon={CalendarClock} title={t('Nothing scheduled')} />}
            columns={[
              {
                key: 'name',
                header: t('Message'),
                cell: (r) => (
                  <span>
                    <span className="block font-medium">{r.name}</span>
                    <span className="text-sm text-muted">#{g.channelName(r.channelId)}</span>
                  </span>
                ),
              },
              { key: 'when', header: t('Schedule'), cell: (r) => (r.mode === 'cron' ? <code className="text-sm">{r.cron} ({r.timezone})</code> : r.runAt ? fmtDate(r.runAt, locale) : '—') },
              { key: 'next', header: t('Next'), hideOnMobile: true, cell: (r) => (r.enabled && r.nextRunAt ? fmtRelative(r.nextRunAt, locale) : '—') },
              { key: 'status', header: t('Status'), cell: (r) => (r.lastError ? <Badge tone="danger">{t('Last run failed')}</Badge> : <Badge tone={r.enabled ? 'olive' : 'neutral'}>{r.enabled ? t('On') : t('Off')}</Badge>) },
              {
                key: 'x',
                header: '',
                className: 'text-right',
                cell: (r) => (
                  <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="quiet" icon={Play} onClick={() => run.mutate(r.id)}>
                      {t('Post now')}
                    </Button>
                    <ConfirmButton title={t('Delete {name}?', { name: r.name })} body={t('Future posts are cancelled.')} confirmLabel={t('Delete')} onConfirm={() => del.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete') }}>
                      <span className="sr-only">{t('Delete')}</span>
                    </ConfirmButton>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Panel>
      {editing && <ScheduleEditor row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ScheduleEditor({ row, onClose }: { row: ScheduledRow | null; onClose(): void }) {
  const { t } = useI18n();
  const { save, busy } = useSaver('scheduled');
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(row?.name ?? t('Weekly reminder'));
  const [channelId, setChannelId] = useState<string | null>(row?.channelId ?? null);
  const [payload, setPayload] = useState<MessagePayload>(row?.payload ?? { content: t('Reminder text'), embeds: [], rows: [] });
  const [mode, setMode] = useState<'once' | 'cron'>(row?.mode ?? 'cron');
  const [runAt, setRunAt] = useState(toLocalInput(row?.runAt ?? null));
  const [cron, setCron] = useState(row?.cron ?? '0 18 * * 5');
  const [timezone, setTimezone] = useState(row?.timezone ?? browserTz ?? 'UTC');
  const [enabled, setEnabled] = useState(row?.enabled ?? true);
  const presets = [
    { label: t('Every day at 09:00'), cron: '0 9 * * *' },
    { label: t('Every Monday at 18:00'), cron: '0 18 * * 1' },
    { label: t('Every Friday at 18:00'), cron: '0 18 * * 5' },
    { label: t('First day of the month at 12:00'), cron: '0 12 1 * *' },
  ];
  const body = { name, channelId, payload, mode, runAt: mode === 'once' && runAt ? new Date(runAt).toISOString() : undefined, cron: mode === 'cron' ? cron : undefined, timezone, enabled };
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={row ? t('Edit schedule') : t('New schedule')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!channelId || !name.trim() || (mode === 'once' ? !runAt : !cron.trim())} onClick={async () => (await save(row ? 'PUT' : 'POST', row ? `/scheduled-messages/${row.id}` : '/scheduled-messages', body, t('Schedule saved'))) && onClose()}>
            {t('Save schedule')}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Name (staff only)')}>
              <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('Channel')}>
              <ChannelSelect value={channelId} onChange={setChannelId} />
            </Field>
          </div>
          <Field label={t('When')}>
            <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} options={[{ value: 'once', label: t('Once') }, { value: 'cron', label: t('On a repeating schedule') }]} />
          </Field>
          {mode === 'once' ? (
            <Field label={t('Date and time (your local time)')}>
              <TextInput type="datetime-local" value={runAt} onChange={(e) => setRunAt(e.target.value)} />
            </Field>
          ) : (
            <>
              <Field label={t('Schedule (cron)')} help={t('minute hour day-of-month month day-of-week')}>
                <TextInput value={cron} maxLength={100} onChange={(e) => setCron(e.target.value)} className="font-mono" />
              </Field>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button key={p.cron} type="button" onClick={() => setCron(p.cron)} className={cx('rounded-full border px-2.5 py-0.5 text-sm', cron === p.cron ? 'border-gold bg-gold-soft' : 'border-line hover:border-line-strong')}>
                    {p.label}
                  </button>
                ))}
              </div>
              <Field label={t('Time zone')}>
                <TextInput value={timezone} maxLength={64} onChange={(e) => setTimezone(e.target.value)} placeholder="Europe/Istanbul" />
              </Field>
            </>
          )}
          <Field label={t('Enabled')} inline>
            <Switch checked={enabled} onChange={setEnabled} />
          </Field>
          <MessageEditor value={payload} onChange={setPayload} compact />
        </div>
        <div className="space-y-2 lg:sticky lg:top-0 lg:self-start">
          <h3 className="font-semibold">{t('Preview')}</h3>
          <DiscordPreview payload={payload} />
          {row?.lastError && <p className="text-sm text-danger">{t('Last error: {error}', { error: row.lastError })}</p>}
        </div>
      </div>
    </Dialog>
  );
}

// ── Automation builder ────────────────────────────────────────────────────────────────────

type Trigger =
  | { type: 'member_join' | 'member_leave' | 'member_verified' | 'ticket_opened' }
  | { type: 'message_contains'; keywords: string[]; channelIds: string[] }
  | { type: 'reaction_add'; messageId: string; emoji: string }
  | { type: 'role_added' | 'role_removed'; roleId: string }
  | { type: 'level_up'; minLevel: number }
  | { type: 'voice_join'; channelId: string | null }
  | { type: 'schedule'; cron: string; timezone: string };
type Condition =
  | { type: 'has_role' | 'lacks_role'; roleId: string }
  | { type: 'in_channel'; channelIds: string[] }
  | { type: 'account_age_days' | 'member_days'; min: number }
  | { type: 'chance'; percent: number };
type Action =
  | { type: 'send_message'; target: 'channel' | 'event_channel' | 'dm'; channelId: string | null; payload: MessagePayload }
  | { type: 'add_role' | 'remove_role'; roleId: string }
  | { type: 'timeout'; minutes: number; reason: string }
  | { type: 'add_reaction'; emoji: string }
  | { type: 'log'; text: string }
  | { type: 'wait'; seconds: number };

interface AutomationRow {
  id: number;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  conditions: Condition[];
  actions: Action[];
  maxRunsPerHour: number;
  runCount: number;
  lastRunAt: string | null;
}

function useAutomationLabels() {
  const { t } = useI18n();
  return {
    trigger: {
      member_join: t('A member joins'),
      member_leave: t('A member leaves'),
      member_verified: t('A member passes verification'),
      message_contains: t('A message contains words'),
      reaction_add: t('Someone reacts to a message'),
      role_added: t('A role is added'),
      role_removed: t('A role is removed'),
      level_up: t('A member levels up'),
      voice_join: t('A member joins voice'),
      ticket_opened: t('A ticket is opened'),
      schedule: t('On a schedule'),
    } as Record<Trigger['type'], string>,
    condition: { has_role: t('Has role'), lacks_role: t('Does not have role'), in_channel: t('In channel'), account_age_days: t('Account at least … days old'), member_days: t('Member for at least … days'), chance: t('Random chance') } as Record<Condition['type'], string>,
    action: { send_message: t('Send a message'), add_role: t('Give a role'), remove_role: t('Take a role'), timeout: t('Time out the member'), add_reaction: t('React to the message'), log: t('Write to the log channel'), wait: t('Wait') } as Record<Action['type'], string>,
  };
}

const defaultTrigger = (type: Trigger['type']): Trigger => {
  switch (type) {
    case 'message_contains':
      return { type, keywords: [], channelIds: [] };
    case 'reaction_add':
      return { type, messageId: '', emoji: '✅' };
    case 'role_added':
    case 'role_removed':
      return { type, roleId: '' };
    case 'level_up':
      return { type, minLevel: 5 };
    case 'voice_join':
      return { type, channelId: null };
    case 'schedule':
      return { type, cron: '0 12 * * 1', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' };
    default:
      return { type } as Trigger;
  }
};
const defaultCondition = (type: Condition['type']): Condition =>
  type === 'has_role' || type === 'lacks_role' ? { type, roleId: '' } : type === 'in_channel' ? { type, channelIds: [] } : type === 'chance' ? { type, percent: 50 } : { type, min: 7 };
const defaultAction = (type: Action['type']): Action =>
  type === 'send_message'
    ? { type, target: 'channel', channelId: null, payload: { content: 'Hello {user}!', embeds: [], rows: [] } }
    : type === 'add_role' || type === 'remove_role'
      ? { type, roleId: '' }
      : type === 'timeout'
        ? { type, minutes: 10, reason: 'Automation' }
        : type === 'add_reaction'
          ? { type, emoji: '👍' }
          : type === 'log'
            ? { type, text: '{user} triggered an automation' }
            : { type, seconds: 30 };

export function AutomationsPage() {
  const { t, locale } = useI18n();
  const labels = useAutomationLabels();
  const list = useGuildGet<AutomationRow[]>('automations', '/automations');
  const [editing, setEditing] = useState<AutomationRow | 'new' | null>(null);
  const [runs, setRuns] = useState<AutomationRow | null>(null);
  const toggle = useGuildAction<AutomationRow>('PUT', (a) => `/automations/${a.id}`, { body: (a) => ({ name: a.name, enabled: !a.enabled, trigger: a.trigger, conditions: a.conditions, actions: a.actions, maxRunsPerHour: a.maxRunsPerHour }), invalidate: ['automations'] });
  const del = useGuildAction<number>('DELETE', (id) => `/automations/${id}`, { invalidate: ['automations'], success: t('Automation deleted') });
  return (
    <>
      <PageHeader
        title={t('Automation builder')}
        description={t('When something happens, check conditions, then run actions. Automations cannot trigger each other, and each has an hourly limit.')}
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
            {t('New automation')}
          </Button>
        }
      />
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : (
          <DataTable
            caption={t('Automations')}
            rows={list.data ?? []}
            rowKey={(a) => a.id}
            onRowClick={(a) => setEditing(a)}
            empty={<EmptyState icon={Workflow} title={t('No automations yet')} body={t('For example: when someone gets the Beta Tester role, post a welcome in #beta-testing.')} />}
            columns={[
              { key: 'name', header: t('Automation'), cell: (a) => <span className="font-medium">{a.name}</span> },
              { key: 'trigger', header: t('When'), cell: (a) => <span className="text-sm">{labels.trigger[a.trigger.type]}</span> },
              { key: 'actions', header: t('Then'), hideOnMobile: true, cell: (a) => <span className="text-sm text-muted">{a.actions.map((x) => labels.action[x.type]).join(' → ')}</span> },
              { key: 'runs', header: t('Runs'), hideOnMobile: true, cell: (a) => <span className="num text-sm">{fmtNumber(a.runCount, locale)}</span> },
              {
                key: 'on',
                header: t('On'),
                cell: (a) => (
                  <span onClick={(e) => e.stopPropagation()}>
                    <Switch checked={a.enabled} onChange={() => toggle.mutate(a)} label={a.enabled ? t('Turn off') : t('Turn on')} />
                  </span>
                ),
              },
              {
                key: 'x',
                header: '',
                className: 'text-right',
                cell: (a) => (
                  <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="quiet" icon={History} onClick={() => setRuns(a)}>
                      {t('Runs')}
                    </Button>
                    <ConfirmButton title={t('Delete {name}?', { name: a.name })} body={t('Its run history is kept for the audit trail.')} confirmLabel={t('Delete')} onConfirm={() => del.mutateAsync(a.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete') }}>
                      <span className="sr-only">{t('Delete')}</span>
                    </ConfirmButton>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Panel>
      {editing && <AutomationEditor row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {runs && <AutomationRuns row={runs} onClose={() => setRuns(null)} />}
    </>
  );
}

function Step({ title, children, onRemove }: { title: string; children: ReactNode; onRemove?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="rounded-[var(--radius-control)] border border-line p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold">{title}</span>
        {onRemove && <Button size="sm" variant="quiet" icon={Trash2} aria-label={t('Remove')} onClick={onRemove} />}
      </div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function AutomationEditor({ row, onClose }: { row: AutomationRow | null; onClose(): void }) {
  const { t } = useI18n();
  const labels = useAutomationLabels();
  const { save, busy } = useSaver('automations');
  const [a, setA] = useState<Omit<AutomationRow, 'id' | 'runCount' | 'lastRunAt'>>(row ?? { name: t('New automation'), enabled: true, trigger: { type: 'member_join' }, conditions: [], actions: [defaultAction('send_message')], maxRunsPerHour: 60 });
  const [test, setTest] = useState<{ status: string; steps: { action: string; ok: boolean; detail?: string }[] } | null>(null);
  const set = (patch: Partial<typeof a>) => setA((x) => ({ ...x, ...patch }));
  const tr = a.trigger;
  const setAction = (i: number, next: Action) => set({ actions: a.actions.map((x, j) => (j === i ? next : x)) });
  const setCond = (i: number, next: Condition) => set({ conditions: a.conditions.map((x, j) => (j === i ? next : x)) });
  const runTest = async () => {
    if (!row) return;
    const r = await save<{ status: string; steps: { action: string; ok: boolean; detail?: string }[] }>('POST', `/automations/${row.id}/test`, {}, t('Dry run finished'));
    if (r) setTest(r);
  };
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={row ? t('Edit automation') : t('New automation')}
      footer={
        <>
          {row && (
            <Button icon={FlaskConical} loading={busy} onClick={() => void runTest()}>
              {t('Dry run with my account')}
            </Button>
          )}
          <Button variant="primary" loading={busy} onClick={async () => (await save(row ? 'PUT' : 'POST', row ? `/automations/${row.id}` : '/automations', a, t('Automation saved'))) && onClose()}>
            {t('Save automation')}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto_auto]">
          <Field label={t('Name')}>
            <TextInput value={a.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('At most per hour')}>
            <NumberInput value={a.maxRunsPerHour} onChange={(v) => set({ maxRunsPerHour: v })} min={1} max={600} />
          </Field>
          <Field label={t('Enabled')} inline>
            <Switch checked={a.enabled} onChange={(v) => set({ enabled: v })} />
          </Field>
        </div>

        <Step title={t('When')}>
          <Select aria-label={t('Trigger')} value={tr.type} onChange={(e) => set({ trigger: defaultTrigger(e.target.value as Trigger['type']) })} options={Object.entries(labels.trigger).map(([value, label]) => ({ value, label }))} />
          {tr.type === 'message_contains' && (
            <>
              <Field label={t('Words or phrases')}>
                <TagInput value={tr.keywords} onChange={(v) => set({ trigger: { ...tr, keywords: v.map((k) => k.toLowerCase()) } })} max={20} />
              </Field>
              <Field label={t('Only in these channels (optional)')}>
                <ChannelMulti value={tr.channelIds} onChange={(v) => set({ trigger: { ...tr, channelIds: v } })} />
              </Field>
            </>
          )}
          {tr.type === 'reaction_add' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('Message ID')}>
                <TextInput value={tr.messageId} inputMode="numeric" onChange={(e) => set({ trigger: { ...tr, messageId: e.target.value.trim() } })} />
              </Field>
              <Field label={t('Emoji')}>
                <TextInput value={tr.emoji} onChange={(e) => set({ trigger: { ...tr, emoji: e.target.value } })} />
              </Field>
            </div>
          )}
          {(tr.type === 'role_added' || tr.type === 'role_removed') && <RoleSelect value={tr.roleId || null} onChange={(v) => set({ trigger: { ...tr, roleId: v ?? '' } })} />}
          {tr.type === 'level_up' && (
            <Field label={t('From level')}>
              <NumberInput value={tr.minLevel} onChange={(v) => set({ trigger: { ...tr, minLevel: v } })} min={1} max={1000} />
            </Field>
          )}
          {tr.type === 'voice_join' && (
            <Field label={t('Channel (optional)')}>
              <ChannelSelect value={tr.channelId} onChange={(v) => set({ trigger: { ...tr, channelId: v } })} kind="voice" />
            </Field>
          )}
          {tr.type === 'schedule' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('Schedule (cron)')} help={t('At most every 10 minutes.')}>
                <TextInput value={tr.cron} className="font-mono" onChange={(e) => set({ trigger: { ...tr, cron: e.target.value } })} />
              </Field>
              <Field label={t('Time zone')}>
                <TextInput value={tr.timezone} onChange={(e) => set({ trigger: { ...tr, timezone: e.target.value } })} />
              </Field>
            </div>
          )}
        </Step>

        <div className="space-y-2">
          <p className="font-semibold">{t('Only if')}</p>
          {a.conditions.map((c, i) => (
            <Step key={i} title={labels.condition[c.type]} onRemove={() => set({ conditions: a.conditions.filter((_, j) => j !== i) })}>
              {(c.type === 'has_role' || c.type === 'lacks_role') && <RoleSelect value={c.roleId || null} onChange={(v) => setCond(i, { ...c, roleId: v ?? '' })} />}
              {c.type === 'in_channel' && <ChannelMulti value={c.channelIds} onChange={(v) => setCond(i, { ...c, channelIds: v })} />}
              {(c.type === 'account_age_days' || c.type === 'member_days') && <NumberInput value={c.min} onChange={(v) => setCond(i, { ...c, min: v })} min={0} max={3650} suffix={t('days')} />}
              {c.type === 'chance' && <NumberInput value={c.percent} onChange={(v) => setCond(i, { ...c, percent: v })} min={1} max={100} suffix="%" />}
            </Step>
          ))}
          {a.conditions.length < 10 && (
            <div className="w-64">
              <Select aria-label={t('Add a condition')} value="" placeholder={t('Add a condition…')} onChange={(e) => e.target.value && set({ conditions: [...a.conditions, defaultCondition(e.target.value as Condition['type'])] })} options={Object.entries(labels.condition).map(([value, label]) => ({ value, label }))} />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <p className="font-semibold">{t('Then')}</p>
          {a.actions.map((x, i) => (
            <Step key={i} title={`${i + 1}. ${labels.action[x.type]}`} onRemove={a.actions.length > 1 ? () => set({ actions: a.actions.filter((_, j) => j !== i) }) : undefined}>
              {x.type === 'send_message' && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select aria-label={t('Where')} value={x.target} onChange={(e) => setAction(i, { ...x, target: e.target.value as typeof x.target })} options={[{ value: 'channel', label: t('A channel') }, { value: 'event_channel', label: t('The channel where it happened') }, { value: 'dm', label: t('A direct message to the member') }]} />
                    {x.target === 'channel' && <ChannelSelect value={x.channelId} onChange={(v) => setAction(i, { ...x, channelId: v })} />}
                  </div>
                  <MessageEditor value={x.payload} onChange={(payload) => setAction(i, { ...x, payload })} allowComponents={false} compact />
                </>
              )}
              {(x.type === 'add_role' || x.type === 'remove_role') && <RoleSelect value={x.roleId || null} filter="assignable" onChange={(v) => setAction(i, { ...x, roleId: v ?? '' })} />}
              {x.type === 'timeout' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <NumberInput value={x.minutes} onChange={(v) => setAction(i, { ...x, minutes: v })} min={1} max={1440} suffix={t('minutes')} />
                  <TextInput aria-label={t('Reason')} value={x.reason} maxLength={200} onChange={(e) => setAction(i, { ...x, reason: e.target.value })} />
                </div>
              )}
              {x.type === 'add_reaction' && <TextInput aria-label={t('Emoji')} value={x.emoji} onChange={(e) => setAction(i, { ...x, emoji: e.target.value })} />}
              {x.type === 'log' && <TextInput aria-label={t('Text')} value={x.text} maxLength={500} onChange={(e) => setAction(i, { ...x, text: e.target.value })} />}
              {x.type === 'wait' && <NumberInput value={x.seconds} onChange={(v) => setAction(i, { ...x, seconds: v })} min={1} max={3600} suffix={t('seconds')} />}
            </Step>
          ))}
          {a.actions.length < 10 && (
            <div className="w-64">
              <Select aria-label={t('Add an action')} value="" placeholder={t('Add an action…')} onChange={(e) => e.target.value && set({ actions: [...a.actions, defaultAction(e.target.value as Action['type'])] })} options={Object.entries(labels.action).map(([value, label]) => ({ value, label }))} />
            </div>
          )}
        </div>

        {test && (
          <div className="rounded-[var(--radius-control)] border border-line bg-raised p-3 text-sm">
            <p className="mb-1 font-semibold">{t('Dry run: {status}', { status: test.status })}</p>
            <ol className="list-decimal space-y-0.5 pl-5">
              {test.steps.map((s, i) => (
                <li key={i} className={s.ok ? '' : 'text-danger'}>
                  {s.action} {s.detail && <span className="text-muted">· {s.detail}</span>}
                </li>
              ))}
            </ol>
            <p className="mt-1 text-faint">{t('Nothing was sent or changed during the dry run.')}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function AutomationRuns({ row, onClose }: { row: AutomationRow; onClose(): void }) {
  const { t, locale } = useI18n();
  const runs = useGuildGet<{ id: number; event: { type: string }; dryRun: boolean; status: string; steps: { action: string; ok: boolean; detail?: string }[]; error: string | null; durationMs: number | null; createdAt: string }[]>('automations', `/automations/${row.id}/runs`);
  return (
    <Drawer open onOpenChange={(v) => !v && onClose()} title={t('Runs of {name}', { name: row.name })}>
      {runs.isLoading ? (
        <Spinner />
      ) : runs.data?.length ? (
        <ol className="space-y-3">
          {runs.data.map((r) => (
            <li key={r.id} className="rounded-[var(--radius-control)] border border-line p-3 text-sm">
              <p className="flex items-center justify-between gap-2">
                <Badge tone={r.status === 'success' ? 'olive' : r.status === 'dry_run' ? 'info' : r.status === 'skipped' ? 'neutral' : 'danger'}>{r.status}</Badge>
                <span className="text-faint">{fmtRelative(r.createdAt, locale)}</span>
              </p>
              <ul className="mt-2 space-y-0.5">
                {r.steps.map((s, i) => (
                  <li key={i} className={s.ok ? 'text-muted' : 'text-danger'}>
                    {s.action} {s.detail ? `· ${s.detail}` : ''}
                  </li>
                ))}
              </ul>
              {r.error && <p className="mt-1 text-danger">{r.error}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted">{t('No runs yet.')}</p>
      )}
    </Drawer>
  );
}

// ── Integrations ──────────────────────────────────────────────────────────────────────────

interface IntegrationRow {
  id: number;
  repo: string;
  channelId: string;
  events: ('release' | 'prerelease' | 'issues' | 'pull_requests')[];
  filters: { labels: string[]; ignoreDrafts: boolean };
  mentionRoleId: string | null;
  enabled: boolean;
  pollEnabled: boolean;
  lastEventAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  webhookUrl: string;
}

export function IntegrationsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<IntegrationRow[]>('integrations', '/integrations');
  const [editing, setEditing] = useState<IntegrationRow | 'new' | null>(null);
  const [secret, setSecret] = useState<{ secret: string; url: string } | null>(null);
  const poll = useGuildAction('POST', '/integrations/poll', { body: () => ({}), invalidate: ['integrations'], success: t('Checked GitHub for new activity') });
  const test = useGuildAction<number>('POST', (id) => `/integrations/${id}/test`, { body: () => ({}), success: t('Test message posted') });
  const rotate = useGuildAction<IntegrationRow, { webhookSecret: string }>('POST', (r) => `/integrations/${r.id}/rotate-secret`, { body: () => ({}), onSuccess: (res, r) => setSecret({ secret: res.webhookSecret, url: r.webhookUrl }) });
  const del = useGuildAction<number>('DELETE', (id) => `/integrations/${id}`, { invalidate: ['integrations'], success: t('Integration removed') });
  const toggle = useGuildAction<IntegrationRow>('PATCH', (r) => `/integrations/${r.id}`, { body: (r) => ({ enabled: !r.enabled }), invalidate: ['integrations'] });
  const eventLabel = { release: t('Releases'), prerelease: t('Pre-releases'), issues: t('Issues'), pull_requests: t('Pull requests') };
  return (
    <>
      <PageHeader
        title={t('Integrations')}
        description={t('Post GitHub releases, issues and pull requests to Discord. Works with a signed GitHub webhook (instant) and with polling of the public GitHub API as a fallback.')}
        actions={
          <>
            <Button icon={RefreshCw} loading={poll.isPending} onClick={() => poll.mutate()}>
              {t('Check now')}
            </Button>
            <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
              {t('Add repository')}
            </Button>
          </>
        }
      />
      <Tabs
        tabs={[
          { value: 'github', label: 'GitHub' },
          { value: 'settings', label: t('Settings') },
        ]}
      >
        {(tab) =>
          tab === 'github' ? (
            list.isLoading ? (
              <Spinner />
            ) : list.data?.length ? (
              <div className="space-y-4">
                {list.data.map((r) => (
                  <Panel
                    key={r.id}
                    title={r.repo}
                    description={`#${g.channelName(r.channelId)} · ${r.events.map((e) => eventLabel[e]).join(', ')}`}
                    actions={<Switch checked={r.enabled} onChange={() => toggle.mutate(r)} label={r.enabled ? t('Turn off') : t('Turn on')} />}
                  >
                    <div className="grid gap-3 text-sm sm:grid-cols-3">
                      <p>
                        <span className="block text-muted">{t('Last event')}</span>
                        {r.lastEventAt ? fmtRelative(r.lastEventAt, locale) : '—'}
                      </p>
                      <p>
                        <span className="block text-muted">{t('Last checked')}</span>
                        {r.lastCheckedAt ? fmtRelative(r.lastCheckedAt, locale) : r.pollEnabled ? t('Not yet') : t('Polling off')}
                      </p>
                      <p className="min-w-0">
                        <span className="block text-muted">{t('Webhook address')}</span>
                        <code className="break-all">{r.webhookUrl}</code>
                      </p>
                    </div>
                    {r.lastError && <p className="mt-2 text-sm text-danger">{r.lastError}</p>}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button size="sm" icon={Pencil} onClick={() => setEditing(r)}>
                        {t('Edit')}
                      </Button>
                      <Button size="sm" icon={Send} loading={test.isPending} onClick={() => test.mutate(r.id)}>
                        {t('Post a test')}
                      </Button>
                      <ConfirmButton title={t('Create a new webhook secret?')} body={t('The old secret stops working at once. Paste the new one into the GitHub webhook settings of every repository using this address.')} confirmLabel={t('New secret')} onConfirm={() => rotate.mutateAsync(r)} buttonProps={{ size: 'sm', icon: KeyRound }}>
                        {t('New secret')}
                      </ConfirmButton>
                      <ConfirmButton title={t('Remove {repo}?', { repo: r.repo })} body={t('Posts stop. Remove the webhook on GitHub too.')} confirmLabel={t('Remove')} onConfirm={() => del.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2 }}>
                        {t('Remove')}
                      </ConfirmButton>
                    </div>
                  </Panel>
                ))}
              </div>
            ) : (
              <EmptyState icon={GitBranch} title={t('No repositories connected')} body={t('Connect SoD2 Mod Manager or Font Patch to announce releases automatically.')} />
            )
          ) : (
            <IntegrationSettings />
          )
        }
      </Tabs>
      {editing && <IntegrationEditor row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSecret={(s, url) => setSecret({ secret: s, url })} />}
      {secret && <WebhookSecret secret={secret.secret} url={secret.url} onClose={() => setSecret(null)} />}
    </>
  );
}

function IntegrationSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('integrations');
  return (
    <ModuleSettings form={form}>
      {() => (
        <FormSection title={t('Polling')} description={t('Uses the public GitHub API: 60 requests per hour without a token, more if the host sets GITHUB_TOKEN. Webhooks are instant and need no polling.')}>
          <NumberField form={form} path="github.pollMinutes" label={t('Check every')} min={5} max={1440} suffix={t('minutes')} />
        </FormSection>
      )}
    </ModuleSettings>
  );
}

function IntegrationEditor({ row, onClose, onSecret }: { row: IntegrationRow | null; onClose(): void; onSecret(secret: string, url: string): void }) {
  const { t } = useI18n();
  const { save, busy } = useSaver('integrations');
  const [repo, setRepo] = useState(row?.repo ?? '');
  const [channelId, setChannelId] = useState<string | null>(row?.channelId ?? null);
  const [events, setEvents] = useState<IntegrationRow['events']>(row?.events ?? ['release']);
  const [mentionRoleId, setMention] = useState<string | null>(row?.mentionRoleId ?? null);
  const [pollEnabled, setPoll] = useState(row?.pollEnabled ?? true);
  const [labels, setLabels] = useState<string[]>(row?.filters.labels ?? []);
  const [ignoreDrafts, setIgnoreDrafts] = useState(row?.filters.ignoreDrafts ?? true);
  const all: { value: IntegrationRow['events'][number]; label: string }[] = [
    { value: 'release', label: t('Releases') },
    { value: 'prerelease', label: t('Pre-releases') },
    { value: 'issues', label: t('Issues') },
    { value: 'pull_requests', label: t('Pull requests') },
  ];
  const body = { repo: repo.trim(), channelId, events, mentionRoleId, pollEnabled, filters: { labels, ignoreDrafts } };
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={row ? t('Edit {repo}', { repo: row.repo }) : t('Add a GitHub repository')}
      footer={
        <Button
          variant="primary"
          loading={busy}
          disabled={!/^[\w.-]+\/[\w.-]+$/.test(repo.trim()) || !channelId || !events.length}
          onClick={async () => {
            if (row) {
              if (await save('PATCH', `/integrations/${row.id}`, body, t('Integration saved'))) onClose();
              return;
            }
            const r = await save<{ integration: IntegrationRow; webhookSecret: string | null }>('POST', '/integrations', body, t('Repository connected'));
            if (r) {
              onClose();
              if (r.webhookSecret) onSecret(r.webhookSecret, r.integration.webhookUrl);
            }
          }}
        >
          {row ? t('Save') : t('Connect')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Repository')} help={t('owner/name, for example yusuf-toktas/StateOfDecay2ModManager')}>
          <TextInput value={repo} disabled={Boolean(row)} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repository" />
        </Field>
        <Field label={t('Post in')}>
          <ChannelSelect value={channelId} onChange={setChannelId} kind="textOrForum" />
        </Field>
        <fieldset>
          <legend className="mb-1 font-medium">{t('Events')}</legend>
          {all.map((e) => (
            <Checkbox key={e.value} checked={events.includes(e.value)} onChange={(v) => setEvents(v ? [...events, e.value] : events.filter((x) => x !== e.value))} label={e.label} />
          ))}
        </fieldset>
        <Field label={t('Mention a role (optional)')}>
          <RoleSelect value={mentionRoleId} onChange={setMention} />
        </Field>
        <Field label={t('Only issues and pull requests with these labels (optional)')}>
          <TagInput value={labels} onChange={setLabels} max={20} />
        </Field>
        <Checkbox checked={ignoreDrafts} onChange={setIgnoreDrafts} label={t('Skip draft pull requests and draft releases')} />
        <Checkbox checked={pollEnabled} onChange={setPoll} label={t('Also check GitHub regularly (fallback when no webhook is set up)')} />
      </div>
    </Dialog>
  );
}

function WebhookSecret({ secret, url, onClose }: { secret: string; url: string; onClose(): void }) {
  const { t } = useI18n();
  const toast = useToast();
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast({ level: 'success', title: t('Copied') });
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={t('Set up the GitHub webhook')} description={t('This secret is shown only once. Copy it now.')}>
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li>{t('On GitHub, open the repository → Settings → Webhooks → Add webhook.')}</li>
        <li>
          {t('Payload URL')}:{' '}
          <button type="button" onClick={() => void copy(url)} className="inline-flex items-center gap-1 break-all text-gold-ink hover:underline">
            <code>{url}</code> <Copy aria-hidden className="size-3.5 shrink-0" />
          </button>
        </li>
        <li>{t('Content type: application/json')}</li>
        <li>
          {t('Secret')}:{' '}
          <button type="button" onClick={() => void copy(secret)} className="inline-flex items-center gap-1 break-all text-gold-ink hover:underline">
            <code>{secret}</code> <Copy aria-hidden className="size-3.5 shrink-0" />
          </button>
        </li>
        <li>{t('Events: choose “Let me select individual events” and tick Releases, Issues and Pull requests.')}</li>
      </ol>
    </Dialog>
  );
}

