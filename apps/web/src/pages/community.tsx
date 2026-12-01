import { SUGGESTION_STATUSES, parseDuration, type MessagePayload, type ModuleConfig, type Paginated } from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CalendarDays, Gift, ImageUp, Lightbulb, Pencil, Plus, RotateCcw, Send, Square, Tags, ThumbsDown, ThumbsUp, Trash2, Trophy, UserCheck, UserX, Vote } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmButton, Dialog } from '../components/dialog';
import { ChannelField, ChannelsField, NumberField, RoleField, RolesField, SelectField, SwitchField, TextField } from '../components/fields';
import { Checkbox, ColorInput, Field, FormSection, NumberInput, Select, Switch, TextArea, TextInput } from '../components/form';
import { DiscordPreview, MessageEditor } from '../components/message-editor';
import { DurationField } from '../components/mod-actions';
import { ChannelSelect, RoleChip, RoleMulti, RoleSelect } from '../components/pickers';
import { DataTable, Pagination, SearchInput } from '../components/table';
import { Tabs } from '../components/tabs';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, PageHeader, Panel, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { fmtDate, fmtNumber, fmtRelative } from '../lib/format';
import { guildKey, useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { ModuleSettings, useModuleConfig, type ModuleForm } from '../lib/module';
import { useRiskReason } from './general';

// ── Welcome & goodbye ─────────────────────────────────────────────────────────────────────

type WelcomeConfig = ModuleConfig<'welcome'>;
type CardConfig = WelcomeConfig['templates'][number]['card'];

export function WelcomePage() {
  const { t } = useI18n();
  const form = useModuleConfig('welcome');
  return (
    <>
      <PageHeader title={t('Welcome & goodbye')} description={t('Greet new members with a message and an image card, send them a direct message, and say goodbye when someone leaves.')} />
      <ModuleSettings form={form}>
        {(d) => (
          <Tabs
            tabs={[
              { value: 'welcome', label: t('Welcome') },
              { value: 'dm', label: t('Direct message') },
              { value: 'goodbye', label: t('Goodbye') },
            ]}
          >
            {(tab) => (tab === 'welcome' ? <WelcomeTab form={form} d={d} /> : tab === 'dm' ? <DmTab form={form} d={d} /> : <GoodbyeTab form={form} d={d} />)}
          </Tabs>
        )}
      </ModuleSettings>
    </>
  );
}

function useWelcomePreview(config: WelcomeConfig, kind: 'welcome' | 'goodbye' | 'dm', templateId?: string) {
  const g = useGuild();
  const [data, setData] = useState<{ message: MessagePayload; card: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify({ config, kind, templateId });
  useEffect(() => {
    const timer = setTimeout(() => {
      api<{ message: MessagePayload; card: string | null }>('POST', `${g.base}/welcome/preview`, { config, kind, templateId })
        .then((r) => {
          setData(r);
          setError(null);
        })
        .catch((err: Error) => setError(err.message));
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, g.base]);
  return { data, error };
}

function TestSend({ form, kind }: { form: ModuleForm<'welcome'>; kind: 'welcome' | 'goodbye' | 'dm' }) {
  const { t } = useI18n();
  const send = useGuildAction('POST', '/welcome/test', { body: () => ({ kind }), success: kind === 'dm' ? t('Test message sent to your DMs') : t('Test message posted') });
  if (!form.canEdit) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button icon={Send} loading={send.isPending} disabled={form.dirty} onClick={() => send.mutate()}>
        {kind === 'dm' ? t('Send me a test') : t('Post a test with my account')}
      </Button>
      {form.dirty && <span className="text-sm text-muted">{t('Save your changes first; the test uses saved settings.')}</span>}
    </div>
  );
}

function WelcomeTab({ form, d }: { form: ModuleForm<'welcome'>; d: WelcomeConfig }) {
  const { t } = useI18n();
  const [active, setActive] = useState(0);
  const tpl = d.templates[Math.min(active, d.templates.length - 1)]!;
  const preview = useWelcomePreview(d, 'welcome', tpl.id);
  const setTpl = (patch: Partial<typeof tpl>) => form.setDraft({ ...d, templates: d.templates.map((x, i) => (i === active ? { ...x, ...patch } : x)) });
  return (
    <div className="space-y-6">
      <FormSection title={t('Basics')}>
        <SwitchField form={form} path="enabled" label={t('Welcome new members')} />
        <ChannelField form={form} path="channelId" label={t('Welcome channel')} />
        <ChannelField form={form} path="rulesChannelId" label={t('Rules channel')} help={t('Used for the {server.rules} variable.')} />
        <SwitchField form={form} path="ignoreBots" label={t('Do not welcome bots')} />
      </FormSection>
      <FormSection title={t('Templates')} description={t('Several templates can rotate at random so greetings stay fresh.')}>
        <div className="flex flex-wrap items-center gap-2">
          {d.templates.map((x, i) => (
            <Button key={x.id} size="sm" variant={i === active ? 'primary' : 'secondary'} onClick={() => setActive(i)}>
              {x.name}
            </Button>
          ))}
          <Button
            size="sm"
            variant="quiet"
            icon={Plus}
            disabled={!form.canEdit || d.templates.length >= 10}
            onClick={() => {
              form.setDraft({ ...d, templates: [...d.templates, { ...structuredClone(tpl), id: `t${Date.now().toString(36)}`, name: t('Template {n}', { n: d.templates.length + 1 }) }] });
              setActive(d.templates.length);
            }}
          >
            {t('Add template')}
          </Button>
        </div>
        <Field label={t('Template in use')}>
          <Select value={d.activeTemplate} disabled={!form.canEdit} onChange={(e) => form.setDraft({ ...d, activeTemplate: e.target.value })} options={[...d.templates.map((x) => ({ value: x.id, label: x.name })), { value: 'random', label: t('Pick one at random') }]} />
        </Field>
      </FormSection>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="space-y-6">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label={t('Template name')}>
                <TextInput value={tpl.name} maxLength={60} disabled={!form.canEdit} onChange={(e) => setTpl({ name: e.target.value })} />
              </Field>
            </div>
            {d.templates.length > 1 && form.canEdit && (
              <Button
                variant="quiet"
                icon={Trash2}
                onClick={() => {
                  const templates = d.templates.filter((_, i) => i !== active);
                  form.setDraft({ ...d, templates, activeTemplate: d.activeTemplate === tpl.id ? templates[0]!.id : d.activeTemplate });
                  setActive(0);
                }}
              >
                {t('Delete')}
              </Button>
            )}
          </div>
          <MessageEditor value={tpl.message} onChange={(message) => setTpl({ message })} allowComponents={false} compact />
          <CardEditor card={tpl.card} onChange={(card) => setTpl({ card })} disabled={!form.canEdit} />
        </div>
        <div className="space-y-3 xl:sticky xl:top-24 xl:self-start">
          <h3 className="font-semibold">{t('Preview with your account')}</h3>
          {preview.error && <p className="text-sm text-danger">{preview.error}</p>}
          {preview.data ? (
            <>
              <DiscordPreview payload={preview.data.message} />
              {preview.data.card && <img src={preview.data.card} alt={t('Welcome card preview')} className="w-full rounded-[var(--radius-control)] border border-line" />}
            </>
          ) : (
            <Spinner />
          )}
          <TestSend form={form} kind="welcome" />
        </div>
      </div>
    </div>
  );
}

function CardEditor({ card, onChange, disabled }: { card: CardConfig; onChange(c: CardConfig): void; disabled: boolean }) {
  const g = useGuild();
  const { t } = useI18n();
  const toast = useToast();
  const [uploading, setUploading] = useState(false);
  const bg = card.background;
  const setBg = (patch: Partial<typeof bg>) => onChange({ ...card, background: { ...bg, ...patch } });
  const upload = async (file: File) => {
    if (file.size > 4 * 1024 * 1024) return toast({ level: 'error', title: t('Images can be up to 4 MB.') });
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const r = await api<{ id: string }>('POST', `${g.base}/uploads`, body);
      setBg({ type: 'image', uploadId: r.id });
    } catch (err) {
      toast({ level: 'error', title: err instanceof ApiError ? err.message : t('Upload failed') });
    } finally {
      setUploading(false);
    }
  };
  return (
    <fieldset className="space-y-4 rounded-[var(--radius-control)] border border-line p-4" disabled={disabled}>
      <legend className="px-1 font-semibold">{t('Welcome card')}</legend>
      <Field label={t('Attach an image card')} inline>
        <Switch checked={card.enabled} onChange={(v) => onChange({ ...card, enabled: v })} disabled={disabled} />
      </Field>
      {card.enabled && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Title')} help={t('Variables work here too.')}>
              <TextInput value={card.title} maxLength={80} onChange={(e) => onChange({ ...card, title: e.target.value })} />
            </Field>
            <Field label={t('Subtitle')}>
              <TextInput value={card.subtitle} maxLength={120} onChange={(e) => onChange({ ...card, subtitle: e.target.value })} />
            </Field>
            <Field label={t('Background')}>
              <Select value={bg.type} onChange={(e) => setBg({ type: e.target.value as typeof bg.type })} options={[{ value: 'solid', label: t('Solid colour') }, { value: 'gradient', label: t('Gradient') }, { value: 'image', label: t('Image') }]} />
            </Field>
            <Field label={t('Layout')}>
              <Select value={card.layout} onChange={(e) => onChange({ ...card, layout: e.target.value as typeof card.layout })} options={[{ value: 'left', label: t('Avatar on the left') }, { value: 'center', label: t('Centred') }]} />
            </Field>
            <Field label={t('Colour 1')}>
              <ColorInput value={bg.color1} onChange={(v) => setBg({ color1: v })} />
            </Field>
            {bg.type === 'gradient' && (
              <Field label={t('Colour 2')}>
                <ColorInput value={bg.color2} onChange={(v) => setBg({ color2: v })} />
              </Field>
            )}
            <Field label={t('Accent')}>
              <ColorInput value={card.accentColor} onChange={(v) => onChange({ ...card, accentColor: v })} />
            </Field>
            <Field label={t('Text')}>
              <ColorInput value={card.textColor} onChange={(v) => onChange({ ...card, textColor: v })} />
            </Field>
            <Field label={t('Font')}>
              <Select value={card.font} onChange={(e) => onChange({ ...card, font: e.target.value as typeof card.font })} options={[{ value: 'sans', label: 'Sans' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Mono' }]} />
            </Field>
            <Field label={t('Avatar shape')}>
              <Select value={card.avatarShape} onChange={(e) => onChange({ ...card, avatarShape: e.target.value as typeof card.avatarShape })} options={[{ value: 'circle', label: t('Circle') }, { value: 'rounded', label: t('Rounded square') }]} />
            </Field>
          </div>
          {bg.type === 'image' && (
            <div className="space-y-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-gold-ink">
                <ImageUp aria-hidden className="size-4" />
                {uploading ? t('Uploading…') : bg.uploadId ? t('Replace the image (PNG, JPEG or WEBP, up to 4 MB)') : t('Upload an image (PNG, JPEG or WEBP, up to 4 MB)')}
                <input type="file" className="sr-only" accept="image/png,image/jpeg,image/webp" disabled={uploading || disabled} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
              </label>
              <Field label={t('Darken the image')} help={`${Math.round(bg.overlayOpacity * 100)}%`}>
                <input type="range" min={0} max={0.9} step={0.05} value={bg.overlayOpacity} onChange={(e) => setBg({ overlayOpacity: Number(e.target.value) })} className="w-full accent-[var(--gold)]" />
              </Field>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

function DmTab({ form, d }: { form: ModuleForm<'welcome'>; d: WelcomeConfig }) {
  const { t } = useI18n();
  const preview = useWelcomePreview(d, 'dm');
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
      <div className="space-y-5">
        <SwitchField form={form} path="dm.enabled" label={t('Send new members a direct message')} help={t('Members who block DMs from server members do not receive it.')} />
        <MessageEditor value={d.dm.message} onChange={(message) => form.setDraft({ ...d, dm: { ...d.dm, message } })} allowComponents={false} compact />
      </div>
      <div className="space-y-3">
        <h3 className="font-semibold">{t('Preview')}</h3>
        {preview.data ? <DiscordPreview payload={preview.data.message} /> : <Spinner />}
        <TestSend form={form} kind="dm" />
      </div>
    </div>
  );
}

function GoodbyeTab({ form, d }: { form: ModuleForm<'welcome'>; d: WelcomeConfig }) {
  const { t } = useI18n();
  const preview = useWelcomePreview(d, 'goodbye');
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
      <div className="space-y-5">
        <SwitchField form={form} path="goodbye.enabled" label={t('Post a goodbye message')} />
        <ChannelField form={form} path="goodbye.channelId" label={t('Goodbye channel')} help={t('Leave empty to use the welcome channel.')} />
        <MessageEditor value={d.goodbye.message} onChange={(message) => form.setDraft({ ...d, goodbye: { ...d.goodbye, message } })} allowComponents={false} compact />
      </div>
      <div className="space-y-3">
        <h3 className="font-semibold">{t('Preview')}</h3>
        {preview.data ? <DiscordPreview payload={preview.data.message} /> : <Spinner />}
        <TestSend form={form} kind="goodbye" />
      </div>
    </div>
  );
}

// ── Role selection ────────────────────────────────────────────────────────────────────────

interface PanelRow {
  id: number;
  name: string;
  kind: 'components' | 'reactions';
  channelId: string;
  messageId: string | null;
  payload: MessagePayload;
  reactions: { emoji: string; roleId: string }[];
  settings: { requiredRoleIds: string[]; exclusive: boolean; mode: 'toggle' | 'add_only' | 'remove_only' };
  updatedAt: string;
}

export function RoleSelectionPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Role selection')} description={t('Let members pick their own roles with buttons, menus or reactions, and give roles automatically when someone joins.')} />
      <Tabs
        tabs={[
          { value: 'panels', label: t('Role panels') },
          { value: 'auto', label: t('Automatic roles') },
          { value: 'groups', label: t('Role groups') },
        ]}
      >
        {(tab) => (tab === 'panels' ? <RolePanels /> : tab === 'auto' ? <AutoRoles /> : <RoleGroups />)}
      </Tabs>
    </>
  );
}

function RolePanels() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<PanelRow[]>('role-panels', '/role-panels');
  const [editing, setEditing] = useState<PanelRow | 'new' | null>(null);
  const del = useGuildAction<number>('DELETE', (id) => `/role-panels/${id}`, { invalidate: ['role-panels'], success: t('Panel deleted') });
  if (list.isLoading) return <Spinner />;
  if (list.error) return <ErrorState error={list.error} />;
  return (
    <>
      <div className="mb-4 flex justify-end">
        {g.can('community.manage') && (
          <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
            {t('New panel')}
          </Button>
        )}
      </div>
      {list.data!.length ? (
        <div className="grid gap-4 md:grid-cols-2">
          {list.data!.map((p) => (
            <Panel
              key={p.id}
              title={p.name}
              description={`#${g.channelName(p.channelId)} · ${p.kind === 'reactions' ? t('Reactions') : t('Buttons and menus')} · ${t('updated {when}', { when: fmtRelative(p.updatedAt, locale) })}`}
              actions={
                g.can('community.manage') && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="quiet" icon={Pencil} onClick={() => setEditing(p)}>
                      {t('Edit')}
                    </Button>
                    <ConfirmButton title={t('Delete this panel?')} body={t('The panel message is removed from Discord. Members keep the roles they picked.')} confirmLabel={t('Delete panel')} onConfirm={() => del.mutateAsync(p.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete panel') }}>
                      <span className="sr-only">{t('Delete')}</span>
                    </ConfirmButton>
                  </div>
                )
              }
            >
              <div className="flex flex-wrap gap-1.5">
                {(p.kind === 'reactions' ? p.reactions.map((r) => r.roleId) : p.payload.rows.flatMap((row) => row.components.flatMap((c) => (c.type === 'select' ? c.options.map((o) => o.roleId) : c.action.kind === 'role' ? [c.action.roleId] : [])))).map((id) => (
                  <RoleChip key={id} id={id} />
                ))}
              </div>
              {!p.messageId && <p className="mt-2 text-sm text-warn">{t('Not posted yet. Check that the bot can send messages in the channel, then save again.')}</p>}
            </Panel>
          ))}
        </div>
      ) : (
        <EmptyState icon={Tags} title={t('No role panels yet')} body={t('A panel is a message with buttons or a menu that members click to get or remove roles.')} />
      )}
      {editing && <PanelEditor panel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function PanelEditor({ panel, onClose }: { panel: PanelRow | null; onClose(): void }) {
  const g = useGuild();
  const { t } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(panel?.name ?? t('Pick your roles'));
  const [channelId, setChannelId] = useState<string | null>(panel?.channelId ?? null);
  const [kind, setKind] = useState<'components' | 'reactions'>(panel?.kind ?? 'components');
  const [payload, setPayload] = useState<MessagePayload>(panel?.payload ?? { content: '', embeds: [{ title: t('Pick your roles'), description: t('Click a button to add or remove a role.'), color: 0xd4a853, fields: [] }], rows: [{ components: [{ type: 'button', label: t('Role'), style: 'secondary', action: { kind: 'role', roleId: '', mode: 'toggle' } }] }] });
  const [reactions, setReactions] = useState(panel?.reactions ?? []);
  const [settings, setSettings] = useState(panel?.settings ?? { requiredRoleIds: [], exclusive: false, mode: 'toggle' as const });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const body = { name, kind, channelId, payload: kind === 'reactions' ? { ...payload, rows: [] } : payload, reactions: kind === 'reactions' ? reactions : [], settings };
      await api(panel ? 'PUT' : 'POST', `${g.base}/role-panels${panel ? `/${panel.id}` : ''}`, body);
      toast({ level: 'success', title: panel ? t('Panel updated in Discord') : t('Panel posted') });
      void qc.invalidateQueries({ queryKey: guildKey(g.guildId, 'role-panels') });
      onClose();
    } catch (err) {
      const issues = err instanceof ApiError && err.issues.length ? err.issues.map((i) => i.message).join('\n') : undefined;
      toast({ level: 'error', title: err instanceof Error ? err.message : t('Could not save the panel'), body: issues });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={panel ? t('Edit role panel') : t('New role panel')}
      description={t('Only roles without dangerous permissions and below the bot can be offered.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" icon={Send} loading={busy} disabled={!channelId || !name.trim()} onClick={() => void save()}>
            {panel ? t('Save and update') : t('Save and post')}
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
              <ChannelSelect value={channelId} onChange={setChannelId} allowNone />
            </Field>
          </div>
          <Field label={t('Type')}>
            <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} options={[{ value: 'components', label: t('Buttons and menus (recommended)') }, { value: 'reactions', label: t('Emoji reactions') }]} />
          </Field>
          <MessageEditor value={payload} onChange={setPayload} allowComponents={kind === 'components'} compact />
          {kind === 'reactions' && (
            <div className="space-y-2">
              <p className="font-medium">{t('Reactions')}</p>
              {reactions.map((r, i) => (
                <div key={i} className="flex gap-2">
                  <TextInput aria-label={t('Emoji')} className="w-24" value={r.emoji} onChange={(e) => setReactions(reactions.map((x, j) => (j === i ? { ...x, emoji: e.target.value } : x)))} />
                  <div className="min-w-0 flex-1">
                    <RoleSelect value={r.roleId || null} filter="assignable" onChange={(v) => setReactions(reactions.map((x, j) => (j === i ? { ...x, roleId: v ?? '' } : x)))} />
                  </div>
                  <Button variant="quiet" icon={Trash2} aria-label={t('Remove')} onClick={() => setReactions(reactions.filter((_, j) => j !== i))} />
                </div>
              ))}
              <Button size="sm" icon={Plus} disabled={reactions.length >= 20} onClick={() => setReactions([...reactions, { emoji: '✅', roleId: '' }])}>
                {t('Add reaction')}
              </Button>
            </div>
          )}
          <fieldset className="space-y-3 rounded-[var(--radius-control)] border border-line p-3">
            <legend className="px-1 font-semibold">{t('Rules')}</legend>
            <Field label={t('Members need one of these roles to use the panel')}>
              <RoleMulti value={settings.requiredRoleIds} onChange={(v) => setSettings({ ...settings, requiredRoleIds: v })} />
            </Field>
            <Checkbox checked={settings.exclusive} onChange={(v) => setSettings({ ...settings, exclusive: v })} label={t('Only one role from this panel at a time')} />
            <Field label={t('Clicking a role')}>
              <Select value={settings.mode} onChange={(e) => setSettings({ ...settings, mode: e.target.value as typeof settings.mode })} options={[{ value: 'toggle', label: t('Adds it, or removes it if they have it') }, { value: 'add_only', label: t('Only adds') }, { value: 'remove_only', label: t('Only removes') }]} />
            </Field>
          </fieldset>
        </div>
        <div className="space-y-2 lg:sticky lg:top-0 lg:self-start">
          <h3 className="font-semibold">{t('Preview')}</h3>
          <DiscordPreview payload={kind === 'reactions' ? { ...payload, rows: [] } : payload} />
          {kind === 'reactions' && reactions.length > 0 && <p className="text-2xl">{reactions.map((r) => r.emoji).join(' ')}</p>}
        </div>
      </div>
    </Dialog>
  );
}

function AutoRoles() {
  const { t } = useI18n();
  const form = useModuleConfig('roles');
  return (
    <ModuleSettings form={form}>
      {() => (
        <>
          <FormSection title={t('On join')} description={t('Given automatically to everyone who joins. Only safe roles are allowed.')}>
            <RolesField form={form} path="autoRoles.humans" label={t('Roles for members')} assignable />
            <RolesField form={form} path="autoRoles.bots" label={t('Roles for bots')} assignable />
            <NumberField form={form} path="autoRoles.delaySeconds" label={t('Wait before giving them')} min={0} max={600} suffix={t('seconds')} />
            <SwitchField form={form} path="autoRoles.waitForVerification" label={t('Wait until the member passes verification')} />
          </FormSection>
          <FormSection title={t('Logging')}>
            <SwitchField form={form} path="logAssignments" label={t('Log role changes made by panels and automatic roles')} />
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

function RoleGroups() {
  const { t } = useI18n();
  const form = useModuleConfig('roles');
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <FormSection title={t('Groups')} description={t('Group related roles (for example project interests) to limit how many a member can pick. Groups also power the interest chart in Analytics.')}>
          {d.groups.map((grp, i) => {
            const set = (patch: Partial<typeof grp>) => form.setDraft({ ...d, groups: d.groups.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <div key={grp.id} className="space-y-3 rounded-[var(--radius-control)] border border-line p-3">
                <div className="flex gap-2">
                  <TextInput aria-label={t('Group name')} value={grp.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} disabled={!form.canEdit} />
                  <Button variant="quiet" icon={Trash2} aria-label={t('Remove group')} disabled={!form.canEdit} onClick={() => form.setDraft({ ...d, groups: d.groups.filter((_, j) => j !== i) })} />
                </div>
                <Field label={t('Roles')}>
                  <RoleMulti value={grp.roleIds} onChange={(v) => set({ roleIds: v })} filter="assignable" />
                </Field>
                <div className="flex flex-wrap items-center gap-6">
                  <Checkbox checked={grp.exclusive} onChange={(v) => set({ exclusive: v })} label={t('Only one role from this group')} />
                  <label className="flex items-center gap-2 text-sm">
                    {t('At most')}
                    <NumberInput value={grp.maxRoles} min={0} max={25} onChange={(v) => set({ maxRoles: v })} suffix={t('roles (0 = no limit)')} disabled={!form.canEdit} />
                  </label>
                </div>
                <Field label={t('Members need one of these roles first')}>
                  <RoleMulti value={grp.requiredRoleIds} onChange={(v) => set({ requiredRoleIds: v })} />
                </Field>
              </div>
            );
          })}
          <Button size="sm" icon={Plus} disabled={!form.canEdit || d.groups.length >= 25} onClick={() => form.setDraft({ ...d, groups: [...d.groups, { id: `g${Date.now().toString(36)}`, name: t('New group'), roleIds: [], exclusive: false, maxRoles: 0, requiredRoleIds: [] }] })}>
            {t('Add group')}
          </Button>
        </FormSection>
      )}
    </ModuleSettings>
  );
}

// ── Verification ──────────────────────────────────────────────────────────────────────────

interface VerificationRow {
  id: number;
  userId: string;
  status: string;
  riskScore: number;
  riskReasons: string[];
  attempts: number;
  createdAt: string;
  completedAt: string | null;
}

export function VerificationPage() {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Verification')} description={t('New members confirm the rules with a button before they can see the server. Suspicious accounts get an extra text challenge or a staff review.')} />
      <Tabs
        tabs={[
          { value: 'settings', label: t('Settings') },
          { value: 'review', label: t('Members'), hidden: !g.can('community.view') },
        ]}
      >
        {(tab) => (tab === 'settings' ? <VerificationSettings /> : <VerificationQueue />)}
      </Tabs>
    </>
  );
}

function VerificationSettings() {
  const g = useGuild();
  const { t } = useI18n();
  const form = useModuleConfig('verification');
  const publish = useGuildAction<void, { channelId: string }>('POST', '/verification/panel', { success: (r) => t('Verification panel posted in #{channel}', { channel: g.channelName(r.channelId) }) });
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <>
          <FormSection title={t('Gate')}>
            <SwitchField form={form} path="enabled" label={t('Verification is on')} />
            <SelectField form={form} path="mode" label={t('Who must verify')} options={[{ value: 'all', label: t('Every new member') }, { value: 'suspicious', label: t('Only members flagged by risk signals') }]} />
            <ChannelField form={form} path="channelId" label={t('Verification channel')} help={t('Where the Verify button is posted. Unverified members should only see this channel.')} />
            <RoleField form={form} path="unverifiedRoleId" label={t('Unverified role')} help={t('Given on join and removed after verifying.')} assignable />
            <RolesField form={form} path="verifiedRoleIds" label={t('Roles given after verifying')} assignable />
            <RoleField form={form} path="quarantineRoleId" label={t('Quarantine role')} help={t('Used by the security system to isolate members. It should see no channels.')} assignable />
          </FormSection>
          <FormSection title={t('Panel message')}>
            <MessageEditor value={d.panel} onChange={(panel) => form.setDraft({ ...d, panel })} allowComponents={false} compact />
            {form.canEdit && (
              <div className="flex flex-wrap items-center gap-3">
                <Button icon={Send} disabled={form.dirty} loading={publish.isPending} onClick={() => publish.mutate()}>
                  {t('Post or update the panel')}
                </Button>
                {form.dirty && <span className="text-sm text-muted">{t('Save first.')}</span>}
              </div>
            )}
          </FormSection>
          <FormSection title={t('Risk signals')} description={t('Account age, default avatar, generated-looking names and joins during a raid add to a score. Several signals are needed to count as suspicious.')}>
            <NumberField form={form} path="risk.minAccountAgeDays" label={t('Young account means younger than')} min={0} max={365} suffix={t('days')} />
            <SwitchField form={form} path="risk.flagDefaultAvatar" label={t('Count the default avatar as a signal')} />
            <NumberField form={form} path="risk.suspiciousScore" label={t('Suspicious from score')} min={10} max={100} />
          </FormSection>
          <FormSection title={t('Extra checks for suspicious members')}>
            <SwitchField form={form} path="challenge.enabled" label={t('Text challenge')} help={t('A short, accessible question in a pop-up. No images, no third-party captcha.')} />
            <SelectField form={form} path="challenge.type" label={t('Challenge')} options={[{ value: 'word', label: t('Type a word shown in the question') }, { value: 'math', label: t('Solve a small sum') }]} />
            <NumberField form={form} path="challenge.maxAttempts" label={t('Attempts')} min={1} max={10} />
            <SwitchField form={form} path="manualApproval.enabled" label={t('Staff review for high scores')} />
            <NumberField form={form} path="manualApproval.minScore" label={t('Review from score')} min={10} max={100} />
            <ChannelField form={form} path="manualApproval.reviewChannelId" label={t('Review channel')} />
          </FormSection>
          <FormSection title={t('Time limit')}>
            <NumberField form={form} path="timeout.minutes" label={t('Time to verify')} help={t('0 means no limit.')} min={0} max={10080} suffix={t('minutes')} />
            <SelectField form={form} path="timeout.action" label={t('When time runs out')} options={[{ value: 'none', label: t('Nothing') }, { value: 'kick', label: t('Kick the member') }]} />
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

function VerificationQueue() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const riskReason = useRiskReason();
  const [f, setF] = useQueryState({ status: 'manual_pending,pending,challenge' });
  const list = useGuildGet<VerificationRow[]>('verifications', `/verifications${qs({ status: f.status })}`);
  const decide = useGuildAction<{ id: number; approve: boolean }>('POST', (v) => `/verifications/${v.id}/decision`, { body: (v) => ({ approve: v.approve }), invalidate: ['verifications'], success: t('Decision applied') });
  const statusLabel: Record<string, string> = { pending: t('Waiting'), challenge: t('Challenge'), manual_pending: t('Needs review'), passed: t('Passed'), failed: t('Failed'), rejected: t('Rejected'), expired: t('Expired') };
  return (
    <>
      <div className="mb-4 w-64">
        <Select aria-label={t('Status')} value={f.status} onChange={(e) => setF({ status: e.target.value })} options={[{ value: 'manual_pending,pending,challenge', label: t('In progress') }, { value: 'manual_pending', label: t('Needs review') }, { value: 'passed', label: t('Passed') }, { value: 'failed,rejected,expired', label: t('Not passed') }]} />
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : (
          <DataTable
            caption={t('Verifications')}
            rows={list.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState icon={BadgeCheck} title={t('Nobody here')} />}
            columns={[
              { key: 'user', header: t('Member'), cell: (r) => <span className="num">{r.userId}</span> },
              { key: 'status', header: t('Status'), cell: (r) => <Badge tone={r.status === 'manual_pending' ? 'gold' : r.status === 'passed' ? 'olive' : 'neutral'}>{statusLabel[r.status] ?? r.status}</Badge> },
              {
                key: 'risk',
                header: t('Risk'),
                cell: (r) => (
                  <span className="text-sm">
                    <span className="num font-medium">{r.riskScore}</span> {r.riskReasons.length > 0 && <span className="text-muted">· {r.riskReasons.map(riskReason).join(', ')}</span>}
                  </span>
                ),
              },
              { key: 'when', header: t('Joined'), hideOnMobile: true, cell: (r) => fmtRelative(r.createdAt, locale) },
              {
                key: 'x',
                header: '',
                className: 'text-right',
                cell: (r) =>
                  r.status === 'manual_pending' && g.can('community.manage') ? (
                    <span className="flex justify-end gap-1">
                      <Button size="sm" icon={UserCheck} onClick={() => decide.mutate({ id: r.id, approve: true })}>
                        {t('Approve')}
                      </Button>
                      <Button size="sm" variant="quiet" icon={UserX} onClick={() => decide.mutate({ id: r.id, approve: false })}>
                        {t('Reject')}
                      </Button>
                    </span>
                  ) : null,
              },
            ]}
          />
        )}
      </Panel>
    </>
  );
}

// ── Levels & XP ───────────────────────────────────────────────────────────────────────────

export function LevelsPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Levels & XP')} description={t('Members earn XP for chatting and voice time, unlock roles at levels, and compete in seasons. Also birthdays and polls.')} />
      <Tabs
        tabs={[
          { value: 'leaderboard', label: t('Leaderboard') },
          { value: 'settings', label: t('Settings') },
          { value: 'seasons', label: t('Seasons') },
          { value: 'birthdays', label: t('Birthdays') },
          { value: 'polls', label: t('Polls') },
        ]}
      >
        {(tab) => (tab === 'leaderboard' ? <Leaderboard /> : tab === 'settings' ? <LevelSettings /> : tab === 'seasons' ? <Seasons /> : tab === 'birthdays' ? <Birthdays /> : <Polls />)}
      </Tabs>
    </>
  );
}

function Leaderboard() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const [f, setF] = useQueryState({ season: '', page: '1' });
  const seasons = useGuildGet<{ id: number; name: string; status: string }[]>('seasons', '/leveling/seasons');
  const list = useGuildGet<{ rank: number; userId: string; xp: number; level: number; messages?: number; voiceMinutes?: number }[]>('leaderboard', `/leveling/leaderboard${qs({ seasonId: f.season, page: f.page, pageSize: 50 })}`, { placeholderData: (p) => p });
  const [card, setCard] = useState<string | null>(null);
  const [adjust, setAdjust] = useState<string | null>(null);
  const reset = useGuildAction('POST', '/leveling/reset', { body: () => ({ confirm: 'RESET' }), invalidate: ['leaderboard'], success: t('All XP was reset') });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="w-60">
          <Select aria-label={t('Season')} value={f.season} onChange={(e) => setF({ season: e.target.value })} placeholder={t('All time')} options={(seasons.data ?? []).map((s) => ({ value: String(s.id), label: s.name }))} />
        </div>
        {g.can('community.manage') && (
          <div className="ml-auto flex gap-2">
            <Button icon={Pencil} onClick={() => setAdjust('')}>
              {t('Adjust XP')}
            </Button>
            <ConfirmButton title={t('Reset everyone’s XP?')} body={t('All levels and XP are deleted. Level roles stay until removed. This cannot be undone.')} confirmLabel={t('Reset all XP')} typeToConfirm="RESET" onConfirm={() => reset.mutateAsync()} buttonProps={{ variant: 'danger', icon: RotateCcw }}>
              {t('Reset all')}
            </ConfirmButton>
          </div>
        )}
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : (
          <>
            <DataTable
              caption={t('Leaderboard')}
              rows={list.data ?? []}
              rowKey={(r) => r.userId}
              empty={<EmptyState icon={Trophy} title={t('No XP yet')} body={t('Turn on leveling in Settings; members earn XP as they chat.')} />}
              columns={[
                { key: 'rank', header: '#', cell: (r) => <span className="num font-semibold">{r.rank}</span> },
                { key: 'user', header: t('Member'), cell: (r) => <span className="num">{r.userId}</span> },
                { key: 'level', header: t('Level'), cell: (r) => <span className="num">{r.level}</span> },
                { key: 'xp', header: 'XP', cell: (r) => <span className="num">{fmtNumber(r.xp, locale)}</span> },
                { key: 'msg', header: t('Messages'), hideOnMobile: true, cell: (r) => <span className="num">{r.messages !== undefined ? fmtNumber(r.messages, locale) : '—'}</span> },
                {
                  key: 'card',
                  header: '',
                  className: 'text-right',
                  cell: (r) => (
                    <Button size="sm" variant="quiet" onClick={() => setCard(r.userId)}>
                      {t('Rank card')}
                    </Button>
                  ),
                },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={50} total={(list.data?.length ?? 0) === 50 ? Number(f.page) * 50 + 1 : (Number(f.page) - 1) * 50 + (list.data?.length ?? 0)} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
      {card && (
        <Dialog open onOpenChange={(v) => !v && setCard(null)} title={t('Rank card')}>
          <img src={`${g.base}/leveling/rank-card/${card}`} alt={t('Rank card')} className="w-full rounded-[var(--radius-control)]" />
        </Dialog>
      )}
      {adjust !== null && <AdjustXp initialUser={adjust} onClose={() => setAdjust(null)} />}
    </>
  );
}

function AdjustXp({ initialUser, onClose }: { initialUser: string; onClose(): void }) {
  const { t } = useI18n();
  const [userId, setUserId] = useState(initialUser);
  const [action, setAction] = useState<'add' | 'remove' | 'set'>('add');
  const [amount, setAmount] = useState(100);
  const save = useGuildAction('POST', '/leveling/xp', { body: () => ({ userId, action, amount }), invalidate: ['leaderboard'], success: t('XP updated'), onSuccess: onClose });
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t('Adjust XP')}
      footer={
        <Button variant="primary" disabled={!/^\d{15,21}$/.test(userId)} loading={save.isPending} onClick={() => save.mutate()}>
          {t('Apply')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Member ID')}>
          <TextInput value={userId} inputMode="numeric" onChange={(e) => setUserId(e.target.value.trim())} />
        </Field>
        <Field label={t('Change')}>
          <Select value={action} onChange={(e) => setAction(e.target.value as typeof action)} options={[{ value: 'add', label: t('Add XP') }, { value: 'remove', label: t('Remove XP') }, { value: 'set', label: t('Set XP to') }]} />
        </Field>
        <Field label={t('Amount')}>
          <NumberInput value={amount} onChange={setAmount} min={0} max={10_000_000} />
        </Field>
      </div>
    </Dialog>
  );
}

function LevelSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('leveling');
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <>
          <FormSection title={t('Earning XP')}>
            <SwitchField form={form} path="enabled" label={t('Leveling is on')} />
            <div className="grid gap-4 sm:grid-cols-3">
              <NumberField form={form} path="xpMin" label={t('XP per message, from')} min={1} max={500} />
              <NumberField form={form} path="xpMax" label={t('to')} min={1} max={1000} />
              <NumberField form={form} path="cooldownSeconds" label={t('Once every')} min={10} max={3600} suffix={t('seconds')} />
            </div>
            <NumberField form={form} path="minMessageLength" label={t('Ignore messages shorter than')} min={0} max={200} suffix={t('characters')} />
            <SwitchField form={form} path="voice.enabled" label={t('XP for voice time')} />
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField form={form} path="voice.xpPerMinute" label={t('XP per minute')} min={1} max={100} />
              <NumberField form={form} path="voice.minMembers" label={t('Only with at least')} min={1} max={10} suffix={t('people in the channel')} />
            </div>
            <SwitchField form={form} path="voice.ignoreMutedDeafened" label={t('No voice XP while muted or deafened')} />
            <ChannelsField form={form} path="noXpChannelIds" label={t('No XP in these channels')} kind="any" />
            <RolesField form={form} path="noXpRoleIds" label={t('No XP for these roles')} />
          </FormSection>
          <FormSection title={t('Level-up message')}>
            <SelectField form={form} path="levelUp.mode" label={t('Announce in')} options={[{ value: 'current', label: t('The channel they chatted in') }, { value: 'channel', label: t('A fixed channel') }, { value: 'dm', label: t('A direct message') }, { value: 'off', label: t('Do not announce') }]} />
            {d.levelUp.mode === 'channel' && <ChannelField form={form} path="levelUp.channelId" label={t('Channel')} />}
            <TextField form={form} path="levelUp.message" label={t('Message')} help={t('Use {user} and {level}.')} maxLength={500} />
          </FormSection>
          <FormSection title={t('Level roles')} description={t('Roles unlocked at a level. Only safe roles are allowed.')}>
            {d.rewards.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <span className="text-sm">{t('Level')}</span>
                <NumberInput aria-label={t('Level')} value={r.level} min={1} max={1000} disabled={!form.canEdit} onChange={(v) => form.setDraft({ ...d, rewards: d.rewards.map((x, j) => (j === i ? { ...x, level: v } : x)) })} />
                <div className="min-w-[200px] flex-1">
                  <RoleSelect value={r.roleId || null} filter="assignable" onChange={(v) => form.setDraft({ ...d, rewards: d.rewards.map((x, j) => (j === i ? { ...x, roleId: v ?? '' } : x)) })} />
                </div>
                <Button variant="quiet" icon={Trash2} aria-label={t('Remove')} disabled={!form.canEdit} onClick={() => form.setDraft({ ...d, rewards: d.rewards.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button size="sm" icon={Plus} disabled={!form.canEdit || d.rewards.length >= 50} onClick={() => form.setDraft({ ...d, rewards: [...d.rewards, { level: (d.rewards.at(-1)?.level ?? 0) + 5, roleId: '' }] })}>
              {t('Add level role')}
            </Button>
            <SwitchField form={form} path="stackRewards" label={t('Keep lower level roles')} />
          </FormSection>
          <FormSection title={t('Rank card colours')}>
            <div className="grid gap-4 sm:grid-cols-3">
              {(['accentColor', 'color1', 'color2'] as const).map((k) => {
                const f = form.field<string>(`card.${k}`);
                return (
                  <Field key={k} label={{ accentColor: t('Accent'), color1: t('Background 1'), color2: t('Background 2') }[k]}>
                    <ColorInput value={f.value} onChange={f.onChange} />
                  </Field>
                );
              })}
            </div>
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}

function Seasons() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<{ id: number; name: string; status: string; startedAt: string; endedAt: string | null; leaderboard: { userId: string; xp: number }[] | null }[]>('seasons', '/leveling/seasons');
  const [name, setName] = useState('');
  const start = useGuildAction('POST', '/leveling/seasons', { body: () => ({ name }), invalidate: ['seasons'], success: t('Season started'), onSuccess: () => setName('') });
  const end = useGuildAction<number>('POST', (id) => `/leveling/seasons/${id}/end`, { body: () => ({}), invalidate: ['seasons'], success: t('Season ended; the final ranking is saved') });
  const active = list.data?.find((s) => s.status === 'active');
  return (
    <div className="space-y-6">
      {g.can('community.manage') && !active && (
        <Panel title={t('Start a season')} description={t('Season XP counts separately from all-time XP and is frozen into a final ranking when the season ends.')}>
          <div className="flex gap-2">
            <TextInput value={name} maxLength={80} placeholder={t('Season 1')} onChange={(e) => setName(e.target.value)} aria-label={t('Season name')} />
            <Button variant="primary" disabled={!name.trim()} loading={start.isPending} onClick={() => start.mutate()}>
              {t('Start')}
            </Button>
          </div>
        </Panel>
      )}
      <Panel title={t('Seasons')}>
        <DataTable
          caption={t('Seasons')}
          rows={list.data ?? []}
          rowKey={(s) => s.id}
          empty={<p className="text-sm text-muted">{t('No seasons yet.')}</p>}
          columns={[
            { key: 'name', header: t('Season'), cell: (s) => <span className="font-medium">{s.name}</span> },
            { key: 'status', header: t('Status'), cell: (s) => <Badge tone={s.status === 'active' ? 'olive' : 'neutral'}>{s.status === 'active' ? t('Running') : t('Ended')}</Badge> },
            { key: 'start', header: t('Started'), cell: (s) => fmtDate(s.startedAt, locale, false) },
            { key: 'end', header: t('Ended'), cell: (s) => (s.endedAt ? fmtDate(s.endedAt, locale, false) : '—') },
            {
              key: 'x',
              header: '',
              className: 'text-right',
              cell: (s) =>
                s.status === 'active' && g.can('community.manage') ? (
                  <ConfirmButton title={t('End {name}?', { name: s.name })} body={t('The final ranking is saved and season XP stops counting.')} confirmLabel={t('End season')} onConfirm={() => end.mutateAsync(s.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Square }}>
                    {t('End')}
                  </ConfirmButton>
                ) : null,
            },
          ]}
        />
      </Panel>
    </div>
  );
}

function Birthdays() {
  const { t } = useI18n();
  const form = useModuleConfig('birthdays');
  const list = useGuildGet<{ userId: string; month: number; day: number }[]>('birthdays', '/birthdays');
  const monthName = (m: number) => new Intl.DateTimeFormat(undefined, { month: 'long' }).format(new Date(2000, m - 1, 1));
  return (
    <>
      <ModuleSettings form={form}>
        {() => (
          <FormSection title={t('Birthdays')} description={t('Members set their birthday with /birthday set. Only the day and month are stored.')}>
            <SwitchField form={form} path="enabled" label={t('Celebrate birthdays')} />
            <ChannelField form={form} path="channelId" label={t('Announcement channel')} />
            <RoleField form={form} path="roleId" label={t('Birthday role for the day')} assignable />
            <NumberField form={form} path="hour" label={t('Announce at (server time zone)')} min={0} max={23} suffix=":00" />
            <TextField form={form} path="message" label={t('Message')} help={t('Use {user}.')} maxLength={500} />
          </FormSection>
        )}
      </ModuleSettings>
      <Panel className="mt-6" title={t('Saved birthdays')}>
        {list.data?.length ? (
          <ul className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {list.data.map((b) => (
              <li key={b.userId}>
                <span className="num">{b.userId}</span> · {b.day} {monthName(b.month)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('Nobody has set a birthday yet.')}</p>
        )}
      </Panel>
    </>
  );
}

function Polls() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<{ id: number; channelId: string; question: string; answers: string[]; endsAt: string; status: string; results: { text: string; votes: number }[] | null }[]>('polls', '/polls');
  const [channelId, setChannelId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState(['', '']);
  const [hours, setHours] = useState(24);
  const [multi, setMulti] = useState(false);
  const create = useGuildAction('POST', '/polls', {
    body: () => ({ channelId, question, answers: answers.map((a) => a.trim()).filter(Boolean), hours, multiselect: multi }),
    invalidate: ['polls'],
    success: t('Poll posted'),
    onSuccess: () => {
      setQuestion('');
      setAnswers(['', '']);
    },
  });
  const valid = channelId && question.trim() && answers.filter((a) => a.trim()).length >= 2;
  return (
    <div className="space-y-6">
      {g.can('community.manage') && (
        <Panel title={t('New poll')} description={t('Posted as a native Discord poll; Discord counts the votes.')}>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Channel')}>
                <ChannelSelect value={channelId} onChange={setChannelId} />
              </Field>
              <Field label={t('Open for')}>
                <NumberInput value={hours} onChange={setHours} min={1} max={768} suffix={t('hours')} />
              </Field>
            </div>
            <Field label={t('Question')}>
              <TextInput value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} />
            </Field>
            {answers.map((a, i) => (
              <div key={i} className="flex gap-2">
                <TextInput aria-label={t('Answer {n}', { n: i + 1 })} placeholder={t('Answer {n}', { n: i + 1 })} value={a} maxLength={55} onChange={(e) => setAnswers(answers.map((x, j) => (j === i ? e.target.value : x)))} />
                {answers.length > 2 && <Button variant="quiet" icon={Trash2} aria-label={t('Remove')} onClick={() => setAnswers(answers.filter((_, j) => j !== i))} />}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-4">
              <Button size="sm" icon={Plus} disabled={answers.length >= 10} onClick={() => setAnswers([...answers, ''])}>
                {t('Add answer')}
              </Button>
              <Checkbox checked={multi} onChange={setMulti} label={t('Allow several answers')} />
            </div>
            <Button variant="primary" icon={Vote} disabled={!valid} loading={create.isPending} onClick={() => create.mutate()}>
              {t('Post poll')}
            </Button>
          </div>
        </Panel>
      )}
      <Panel title={t('Polls')}>
        {list.data?.length ? (
          <ul className="space-y-4">
            {list.data.map((p) => (
              <li key={p.id}>
                <p className="font-medium">{p.question}</p>
                <p className="text-sm text-muted">
                  #{g.channelName(p.channelId)} · {p.status === 'running' ? t('ends {when}', { when: fmtRelative(p.endsAt, locale) }) : t('ended')}
                </p>
                {p.results && (
                  <ul className="mt-1 text-sm">
                    {p.results.map((r) => (
                      <li key={r.text}>
                        {r.text}: <span className="num font-medium">{r.votes}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('No polls yet.')}</p>
        )}
      </Panel>
    </div>
  );
}

// ── Giveaways ─────────────────────────────────────────────────────────────────────────────

interface GiveawayRow {
  id: number;
  channelId: string;
  messageId: string | null;
  prize: string;
  winnerCount: number;
  endsAt: string;
  status: 'running' | 'ended' | 'cancelled';
  winners: string[];
  entryCount: number;
  createdAt: string;
}

export function GiveawaysPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<GiveawayRow[]>('giveaways', '/giveaways', { refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const end = useGuildAction<number>('POST', (id) => `/giveaways/${id}/end`, { body: () => ({}), invalidate: ['giveaways'], success: t('Giveaway ended and winners drawn') });
  const reroll = useGuildAction<number, { winners: string[] }>('POST', (id) => `/giveaways/${id}/reroll`, { body: () => ({ count: 1 }), invalidate: ['giveaways'], success: (r) => t('New winner: {ids}', { ids: r.winners.join(', ') || '—' }) });
  const cancel = useGuildAction<number>('POST', (id) => `/giveaways/${id}/cancel`, { body: () => ({}), invalidate: ['giveaways'], success: t('Giveaway cancelled') });
  const manage = g.can('community.manage');
  return (
    <>
      <PageHeader
        title={t('Giveaways')}
        description={t('Members join with a button. Winners are drawn with a cryptographically secure random choice when the time is up, even after a restart.')}
        actions={
          manage && (
            <Button variant="primary" icon={Gift} onClick={() => setOpen(true)}>
              {t('New giveaway')}
            </Button>
          )
        }
      />
      <Tabs
        tabs={[
          { value: 'list', label: t('Giveaways') },
          { value: 'settings', label: t('Settings') },
        ]}
      >
        {(tab) =>
          tab === 'list' ? (
            <Panel>
              {list.isLoading ? (
                <Spinner />
              ) : (
                <DataTable
                  caption={t('Giveaways')}
                  rows={list.data ?? []}
                  rowKey={(r) => r.id}
                  empty={<EmptyState icon={Gift} title={t('No giveaways yet')} />}
                  columns={[
                    {
                      key: 'prize',
                      header: t('Prize'),
                      cell: (r) => (
                        <span>
                          <span className="block font-medium">{r.prize}</span>
                          <span className="text-sm text-muted">#{g.channelName(r.channelId)}</span>
                        </span>
                      ),
                    },
                    { key: 'entries', header: t('Entries'), cell: (r) => <span className="num">{fmtNumber(r.entryCount, locale)}</span> },
                    { key: 'ends', header: t('Ends'), cell: (r) => (r.status === 'running' ? fmtRelative(r.endsAt, locale) : fmtDate(r.endsAt, locale)) },
                    { key: 'status', header: t('Status'), cell: (r) => <Badge tone={r.status === 'running' ? 'olive' : r.status === 'cancelled' ? 'neutral' : 'gold'}>{{ running: t('Running'), ended: t('Ended'), cancelled: t('Cancelled') }[r.status]}</Badge> },
                    { key: 'winners', header: t('Winners'), hideOnMobile: true, cell: (r) => <span className="num text-sm">{r.winners.length ? r.winners.join(', ') : '—'}</span> },
                    {
                      key: 'x',
                      header: '',
                      className: 'text-right',
                      cell: (r) =>
                        manage ? (
                          <span className="flex justify-end gap-1">
                            {r.status === 'running' && (
                              <>
                                <ConfirmButton title={t('End now and draw winners?')} body={t('Winners are drawn from the current entries.')} confirmLabel={t('End now')} danger={false} onConfirm={() => end.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet' }}>
                                  {t('End now')}
                                </ConfirmButton>
                                <ConfirmButton title={t('Cancel this giveaway?')} body={t('No winners are drawn.')} confirmLabel={t('Cancel giveaway')} onConfirm={() => cancel.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet' }}>
                                  {t('Cancel')}
                                </ConfirmButton>
                              </>
                            )}
                            {r.status === 'ended' && (
                              <ConfirmButton title={t('Draw one more winner?')} body={t('A new winner is drawn from entries that have not won.')} confirmLabel={t('Reroll')} danger={false} onConfirm={() => reroll.mutateAsync(r.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: RotateCcw }}>
                                {t('Reroll')}
                              </ConfirmButton>
                            )}
                          </span>
                        ) : null,
                    },
                  ]}
                />
              )}
            </Panel>
          ) : (
            <GiveawaySettings />
          )
        }
      </Tabs>
      {open && <NewGiveaway onClose={() => setOpen(false)} />}
    </>
  );
}

function GiveawaySettings() {
  const { t } = useI18n();
  const form = useModuleConfig('giveaways');
  return (
    <ModuleSettings form={form}>
      {() => (
        <FormSection title={t('Giveaways')}>
          <SwitchField form={form} path="dmWinners" label={t('Message winners directly')} />
          <TextField form={form} path="buttonLabel" label={t('Join button text')} maxLength={40} />
          <TextField form={form} path="buttonEmoji" label={t('Join button emoji')} maxLength={64} />
        </FormSection>
      )}
    </ModuleSettings>
  );
}

function NewGiveaway({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const [channelId, setChannelId] = useState<string | null>(null);
  const [prize, setPrize] = useState('');
  const [description, setDescription] = useState('');
  const [winners, setWinners] = useState(1);
  const [duration, setDuration] = useState('1d');
  const [req, setReq] = useState({ roleIds: [] as string[], minAccountAgeDays: 0, minMemberDays: 0, minLevel: 0 });
  const seconds = parseDuration(duration);
  const create = useGuildAction('POST', '/giveaways', {
    body: () => ({ channelId, prize, description: description || null, winnerCount: winners, durationSeconds: seconds, requirements: req }),
    invalidate: ['giveaways'],
    success: t('Giveaway posted'),
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t('New giveaway')}
      footer={
        <Button variant="primary" icon={Gift} disabled={!channelId || !prize.trim() || !seconds || seconds < 60} loading={create.isPending} onClick={() => create.mutate()}>
          {t('Post giveaway')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Channel')}>
          <ChannelSelect value={channelId} onChange={setChannelId} />
        </Field>
        <Field label={t('Prize')}>
          <TextInput value={prize} maxLength={200} onChange={(e) => setPrize(e.target.value)} />
        </Field>
        <Field label={t('Description (optional)')}>
          <TextArea rows={2} maxLength={1500} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Winners')}>
            <NumberInput value={winners} onChange={setWinners} min={1} max={50} />
          </Field>
          <DurationField label={t('Runs for')} value={duration} onChange={setDuration} help={t('From 1 minute to 60 days.')} required />
        </div>
        <fieldset className="space-y-3 rounded-[var(--radius-control)] border border-line p-3">
          <legend className="px-1 font-semibold">{t('Who can join')}</legend>
          <Field label={t('Needs one of these roles')}>
            <RoleMulti value={req.roleIds} onChange={(v) => setReq({ ...req, roleIds: v })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('Account age')}>
              <NumberInput value={req.minAccountAgeDays} onChange={(v) => setReq({ ...req, minAccountAgeDays: v })} min={0} max={3650} suffix={t('days')} />
            </Field>
            <Field label={t('Member for')}>
              <NumberInput value={req.minMemberDays} onChange={(v) => setReq({ ...req, minMemberDays: v })} min={0} max={3650} suffix={t('days')} />
            </Field>
            <Field label={t('Level')}>
              <NumberInput value={req.minLevel} onChange={(v) => setReq({ ...req, minLevel: v })} min={0} max={1000} />
            </Field>
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

// ── Events ────────────────────────────────────────────────────────────────────────────────

interface EventRow {
  id: string;
  name: string;
  description: string | null;
  startAt: string;
  endAt: string | null;
  status: number;
  channelId: string | null;
  location: string | null;
  userCount?: number | null;
}

export function EventsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const list = useGuildGet<EventRow[]>('events', '/events');
  const [open, setOpen] = useState(false);
  const del = useGuildAction<string>('DELETE', (id) => `/events/${id}`, { invalidate: ['events'], success: t('Event deleted') });
  const statusLabel: Record<number, string> = { 1: t('Scheduled'), 2: t('Live'), 3: t('Finished'), 4: t('Cancelled') };
  return (
    <>
      <PageHeader
        title={t('Events')}
        description={t('Discord scheduled events with announcements and reminders for interested members.')}
        actions={
          g.can('community.manage') && (
            <Button variant="primary" icon={CalendarDays} onClick={() => setOpen(true)}>
              {t('New event')}
            </Button>
          )
        }
      />
      <Tabs
        tabs={[
          { value: 'list', label: t('Events') },
          { value: 'settings', label: t('Settings') },
        ]}
      >
        {(tab) =>
          tab === 'list' ? (
            <Panel>
              {list.isLoading ? (
                <Spinner />
              ) : list.error ? (
                <ErrorState error={list.error} />
              ) : (
                <DataTable
                  caption={t('Events')}
                  rows={list.data!}
                  rowKey={(e) => e.id}
                  empty={<EmptyState icon={CalendarDays} title={t('No upcoming events')} />}
                  columns={[
                    {
                      key: 'name',
                      header: t('Event'),
                      cell: (e) => (
                        <span>
                          <span className="block font-medium">{e.name}</span>
                          <span className="text-sm text-muted">{e.channelId ? `🔊 ${g.channelName(e.channelId)}` : e.location}</span>
                        </span>
                      ),
                    },
                    { key: 'start', header: t('Starts'), cell: (e) => fmtDate(e.startAt, locale) },
                    { key: 'interested', header: t('Interested'), hideOnMobile: true, cell: (e) => <span className="num">{e.userCount ?? '—'}</span> },
                    { key: 'status', header: t('Status'), cell: (e) => statusLabel[e.status] ?? e.status },
                    {
                      key: 'x',
                      header: '',
                      className: 'text-right',
                      cell: (e) =>
                        g.can('community.manage') ? (
                          <ConfirmButton title={t('Delete {name}?', { name: e.name })} body={t('The event is removed from Discord.')} confirmLabel={t('Delete event')} onConfirm={() => del.mutateAsync(e.id)} buttonProps={{ size: 'sm', variant: 'quiet', icon: Trash2, 'aria-label': t('Delete event') }}>
                            <span className="sr-only">{t('Delete')}</span>
                          </ConfirmButton>
                        ) : null,
                    },
                  ]}
                />
              )}
            </Panel>
          ) : (
            <EventSettings />
          )
        }
      </Tabs>
      {open && <NewEvent onClose={() => setOpen(false)} />}
    </>
  );
}

function EventSettings() {
  const { t } = useI18n();
  const form = useModuleConfig('events');
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <FormSection title={t('Announcements and reminders')}>
          <ChannelField form={form} path="announceChannelId" label={t('Announcement channel')} />
          <SwitchField form={form} path="announceOnCreate" label={t('Announce new events')} />
          <RoleField form={form} path="pingRoleId" label={t('Role to ping')} />
          <Field label={t('Remind interested members before the start')} help={t('Minutes before the start, up to five reminders.')}>
            <TextInput
              value={d.remindersMinutes.join(', ')}
              disabled={!form.canEdit}
              onChange={(e) =>
                form.setDraft({
                  ...d,
                  remindersMinutes: e.target.value
                    .split(',')
                    .map((s) => Number(s.trim()))
                    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 10080)
                    .slice(0, 5),
                })
              }
            />
          </Field>
        </FormSection>
      )}
    </ModuleSettings>
  );
}

function NewEvent({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [where, setWhere] = useState<'voice' | 'external'>('voice');
  const [channelId, setChannelId] = useState<string | null>(null);
  const [location, setLocation] = useState('');
  const create = useGuildAction('POST', '/events', {
    body: () => ({
      name,
      description: description || undefined,
      startAt: new Date(startAt).toISOString(),
      endAt: endAt ? new Date(endAt).toISOString() : undefined,
      channelId: where === 'voice' ? channelId : undefined,
      location: where === 'external' ? location : undefined,
    }),
    invalidate: ['events'],
    success: t('Event created in Discord'),
    onSuccess: onClose,
  });
  const valid = name.trim() && startAt && (where === 'voice' ? channelId : location.trim() && endAt);
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t('New event')}
      footer={
        <Button variant="primary" disabled={!valid} loading={create.isPending} onClick={() => create.mutate()}>
          {t('Create event')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Name')}>
          <TextInput value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Description (optional)')}>
          <TextArea rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Starts')}>
            <TextInput type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          </Field>
          <Field label={where === 'external' ? t('Ends') : t('Ends (optional)')}>
            <TextInput type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </Field>
        </div>
        <Field label={t('Where')}>
          <Select value={where} onChange={(e) => setWhere(e.target.value as typeof where)} options={[{ value: 'voice', label: t('A voice or stage channel') }, { value: 'external', label: t('Somewhere else (a link or place)') }]} />
        </Field>
        {where === 'voice' ? (
          <Field label={t('Channel')}>
            <ChannelSelect value={channelId} onChange={setChannelId} kind="voice" />
          </Field>
        ) : (
          <Field label={t('Location')}>
            <TextInput value={location} maxLength={100} onChange={(e) => setLocation(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

// ── Suggestions ───────────────────────────────────────────────────────────────────────────

interface SuggestionRow {
  id: number;
  number: number;
  authorId: string;
  authorTag: string;
  title: string | null;
  content: string;
  status: (typeof SUGGESTION_STATUSES)[number];
  upvotes: number;
  downvotes: number;
  staffNote: string | null;
  createdAt: string;
}

function useSuggestionStatusLabel() {
  const { t } = useI18n();
  return { pending: t('New'), under_review: t('Under review'), planned: t('Planned'), accepted: t('Accepted'), rejected: t('Rejected'), implemented: t('Implemented'), duplicate: t('Duplicate') } as Record<string, string>;
}

export function SuggestionsPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('Suggestions')} description={t('Ideas from the community with votes, discussion threads and status updates the author is told about.')} />
      <Tabs
        tabs={[
          { value: 'list', label: t('Suggestions') },
          { value: 'settings', label: t('Settings') },
        ]}
      >
        {(tab) => (tab === 'list' ? <SuggestionList /> : <SuggestionSettings />)}
      </Tabs>
    </>
  );
}

function SuggestionList() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const label = useSuggestionStatusLabel();
  const [f, setF] = useQueryState({ status: 'pending,under_review,planned', q: '', sort: 'new', page: '1' });
  const list = useGuildGet<Paginated<SuggestionRow>>('suggestions', `/suggestions${qs({ status: f.status === 'all' ? undefined : f.status, q: f.q, sort: f.sort, page: f.page, pageSize: 25 })}`, { placeholderData: (p) => p });
  const [editing, setEditing] = useState<SuggestionRow | null>(null);
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={f.q} onChange={(v) => setF({ q: v })} placeholder={t('Search suggestions')} />
        <div className="w-52">
          <Select aria-label={t('Status')} value={f.status} onChange={(e) => setF({ status: e.target.value })} options={[{ value: 'pending,under_review,planned', label: t('Open') }, { value: 'accepted,implemented', label: t('Accepted') }, { value: 'rejected,duplicate', label: t('Closed') }, { value: 'all', label: t('All') }]} />
        </div>
        <div className="w-40">
          <Select aria-label={t('Sort')} value={f.sort} onChange={(e) => setF({ sort: e.target.value })} options={[{ value: 'new', label: t('Newest') }, { value: 'top', label: t('Most votes') }]} />
        </div>
      </div>
      {list.isLoading ? (
        <Spinner />
      ) : !list.data?.items.length ? (
        <EmptyState icon={Lightbulb} title={t('No suggestions here')} body={t('Members suggest with /suggest or in the suggestions channel.')} />
      ) : (
        <div className="space-y-3">
          {list.data.items.map((s) => (
            <Panel key={s.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    <span className="num text-faint">#{s.number}</span> {s.title ?? s.content.slice(0, 80)}
                  </p>
                  {s.title && <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap text-muted">{s.content}</p>}
                  <p className="mt-1 text-sm text-faint">
                    {s.authorTag} · {fmtRelative(s.createdAt, locale)}
                  </p>
                  {s.staffNote && <p className="mt-2 text-sm">{t('Staff note')}: {s.staffNote}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="flex items-center gap-1 text-sm">
                    <ThumbsUp aria-label={t('Up votes')} className="size-4 text-olive-ink" />
                    <span className="num">{s.upvotes}</span>
                  </span>
                  <span className="flex items-center gap-1 text-sm">
                    <ThumbsDown aria-label={t('Down votes')} className="size-4 text-danger" />
                    <span className="num">{s.downvotes}</span>
                  </span>
                  <Badge tone={s.status === 'accepted' || s.status === 'implemented' ? 'olive' : s.status === 'rejected' ? 'danger' : s.status === 'planned' ? 'gold' : 'neutral'}>{label[s.status]}</Badge>
                  {g.can('suggestions.manage') && (
                    <Button size="sm" variant="quiet" onClick={() => setEditing(s)}>
                      {t('Update')}
                    </Button>
                  )}
                </div>
              </div>
            </Panel>
          ))}
          <Pagination page={Number(f.page)} pageSize={25} total={list.data.total} onPage={(p) => setF({ page: p })} />
        </div>
      )}
      {editing && <SuggestionStatus s={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function SuggestionStatus({ s, onClose }: { s: SuggestionRow; onClose(): void }) {
  const { t } = useI18n();
  const label = useSuggestionStatusLabel();
  const [status, setStatus] = useState(s.status);
  const [note, setNote] = useState(s.staffNote ?? '');
  const [dup, setDup] = useState(0);
  const save = useGuildAction('PATCH', `/suggestions/${s.id}`, { body: () => ({ status, note: note.trim() || null, duplicateOf: status === 'duplicate' && dup ? dup : null }), invalidate: ['suggestions'], success: t('Suggestion updated'), onSuccess: onClose });
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t('Update suggestion #{n}', { n: s.number })}
      description={t('The message in Discord is updated and the author is told if that is enabled.')}
      footer={
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
          {t('Save')}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t('Status')}>
          <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} options={SUGGESTION_STATUSES.map((v) => ({ value: v, label: label[v]! }))} />
        </Field>
        {status === 'duplicate' && (
          <Field label={t('Duplicate of suggestion ID')}>
            <NumberInput value={dup} onChange={setDup} min={0} />
          </Field>
        )}
        <Field label={t('Note (shown with the suggestion)')}>
          <TextArea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function SuggestionSettings() {
  const { t } = useI18n();
  const label = useSuggestionStatusLabel();
  const form = useModuleConfig('suggestions');
  const tagMap = useMemo(() => SUGGESTION_STATUSES, []);
  return (
    <ModuleSettings form={form}>
      {(d) => (
        <>
          <FormSection title={t('Suggestions')}>
            <SwitchField form={form} path="enabled" label={t('Suggestions are on')} />
            <ChannelField form={form} path="channelId" label={t('Suggestions channel')} kind="textOrForum" />
            <ChannelsField form={form} path="watchedForumIds" label={t('Also track new posts in these forums')} kind="forum" />
            <SwitchField form={form} path="createThreads" label={t('Open a discussion thread for each suggestion')} />
            <SwitchField form={form} path="anonymous" label={t('Hide the author’s name')} />
            <SwitchField form={form} path="dmAuthorOnUpdate" label={t('Tell the author when the status changes')} />
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField form={form} path="cooldownSeconds" label={t('Time between suggestions')} min={0} max={86400} suffix={t('seconds')} />
              <NumberField form={form} path="minLength" label={t('Minimum length')} min={1} max={1000} suffix={t('characters')} />
            </div>
          </FormSection>
          <FormSection title={t('Forum tags')} description={t('When a suggestion lives in a forum, the post gets the tag with this name when its status changes.')}>
            {tagMap.map((st) => (
              <Field key={st} label={label[st]!}>
                <TextInput
                  value={d.forumTagMap[st] ?? ''}
                  maxLength={20}
                  disabled={!form.canEdit}
                  onChange={(e) => {
                    const next = { ...d.forumTagMap };
                    if (e.target.value) next[st] = e.target.value;
                    else delete next[st];
                    form.setDraft({ ...d, forumTagMap: next });
                  }}
                />
              </Field>
            ))}
          </FormSection>
        </>
      )}
    </ModuleSettings>
  );
}
