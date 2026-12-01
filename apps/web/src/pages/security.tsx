import type { IncidentDTO, Paginated } from '@forge/shared';
import { ArrowLeft, Ban, BadgeCheck, CircleCheck, Eye, FlaskConical, Lock, LockOpen, RefreshCw, ShieldAlert, ShieldCheck, ShieldOff, Siren, UserMinus, UserX } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmButton, Dialog } from '../components/dialog';
import { ChannelField, ChannelsField, NumberField, RoleField, RolesField, SelectField, SwitchField, TagsField, TextField, normalizeDomain } from '../components/fields';
import { Field, FormSection, NumberInput, Select, TextArea, TextInput } from '../components/form';
import { ChannelMulti } from '../components/pickers';
import { DataTable, Pagination } from '../components/table';
import { Badge, Button, EmptyState, ErrorState, KeyValue, PageHeader, PageSkeleton, Panel, Spinner } from '../components/ui';
import { cx, fmtDate, fmtNumber, fmtRelative } from '../lib/format';
import { useGuild } from '../lib/guild';
import { qs, useGuildAction, useGuildGet, useQueryState } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { useLive } from '../lib/live';
import { ModuleSettings, useModuleConfig } from '../lib/module';
import type { SecurityOverview } from './general';

const SEVERITY_TONE = { low: 'neutral', medium: 'info', high: 'warn', critical: 'danger' } as const;

function useSeverityLabel() {
  const { t } = useI18n();
  return { low: t('Low'), medium: t('Medium'), high: t('High'), critical: t('Critical') };
}
function useStatusLabel() {
  const { t } = useI18n();
  return { open: t('Open'), acknowledged: t('Acknowledged'), resolved: t('Resolved'), false_positive: t('False alarm') } as Record<string, string>;
}

// ── Security center ───────────────────────────────────────────────────────────────────────

export function SecurityCenterPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const live = useLive();
  const severity = useSeverityLabel();
  const sec = useGuildGet<SecurityOverview>('security', '/security/overview');
  const quarantined = useGuildGet<{ id: number; userId: string; reason: string | null; source: string; createdAt: string }[]>('security', '/quarantines?status=active');
  const setLevel = useGuildAction<{ level: string }>('POST', '/antiraid/level', { invalidate: ['security'], success: t('Watch level changed') });
  const release = useGuildAction<string>('POST', (id) => `/quarantines/${id}/release`, { body: () => ({}), invalidate: ['security'], success: t('Member released') });
  if (sec.isLoading) return <PageSkeleton />;
  if (sec.error) return <ErrorState error={sec.error} retry={() => void sec.refetch()} />;
  const s = sec.data!;
  const level = live.level[g.guildId] ?? s.level;
  const base = `/g/${g.guildId}/security`;
  const protections = [
    { key: 'antiraid', name: t('Anti-raid'), on: s.protections.antiraid.enabled, observe: s.protections.antiraid.observeOnly, detail: t('Detects join waves and verifies or quarantines new members.') },
    { key: 'antinuke', name: t('Anti-nuke'), on: s.protections.antinuke.enabled, observe: s.protections.antinuke.observeOnly, detail: t('Stops mass deletions and dangerous permission grants by staff accounts.') },
    { key: 'antiscam', name: t('Anti-scam'), on: s.protections.antiscam.enabled, observe: false, detail: t('Removes phishing and look-alike links.') },
    { key: 'automod', name: t('AutoMod'), on: s.protections.automod.enabled, observe: false, detail: t('Spam, flood, mention, caps and word filters.') },
  ];
  return (
    <>
      <PageHeader title={t('Security center')} description={t('Protection status, the current watch level and members held in quarantine.')} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title={t('Watch level')} description={t('Raised automatically during join waves and lowered after a calm period. Staff can set it by hand.')}>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('Watch level')}>
            {(['normal', 'elevated', 'high'] as const).map((l) => (
              <button
                key={l}
                type="button"
                role="radio"
                aria-checked={level === l}
                disabled={!g.can('security.manage') || setLevel.isPending}
                onClick={() => setLevel.mutate({ level: l })}
                className={cx(
                  'rounded-[var(--radius-control)] border px-4 py-2 font-medium disabled:cursor-not-allowed',
                  level === l ? (l === 'high' ? 'border-danger bg-danger-soft text-danger' : l === 'elevated' ? 'border-gold bg-gold-soft text-gold-ink' : 'border-olive bg-olive-soft text-olive-ink') : 'border-line text-muted hover:border-line-strong',
                )}
              >
                {{ normal: t('Normal'), elevated: t('Elevated'), high: t('High') }[l]}
              </button>
            ))}
          </div>
          {s.lockdown && (
            <p className="mt-4 flex items-center gap-2 font-medium text-danger">
              <Lock aria-hidden className="size-4" />
              {t('Lockdown active since {when}', { when: fmtRelative(s.lockdown.activatedAt, locale) })} ·{' '}
              <Link to={`${base}/lockdown`} className="underline">
                {t('Manage')}
              </Link>
            </p>
          )}
        </Panel>
        <Panel title={t('Protections')}>
          <ul className="divide-y divide-line">
            {protections.map((p) => (
              <li key={p.key} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <Link to={`${base}/${p.key}`} className="font-medium hover:underline">
                    {p.name}
                  </Link>
                  <p className="text-sm text-muted">{p.detail}</p>
                </div>
                {!p.on ? (
                  <Badge tone="danger" icon={ShieldOff}>
                    {t('Off')}
                  </Badge>
                ) : p.observe ? (
                  <Badge tone="info" icon={Eye}>
                    {t('Observing')}
                  </Badge>
                ) : (
                  <Badge tone="olive" icon={ShieldCheck}>
                    {t('On')}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={t('Recent incidents')} actions={<Link to={`${base}/incidents`} className="text-sm text-gold-ink hover:underline">{t('All incidents')}</Link>}>
          {s.recentIncidents.length ? (
            <ul className="space-y-2">
              {s.recentIncidents.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-3">
                  <Link to={`${base}/incidents/${i.id}`} className="min-w-0 hover:underline">
                    <span className="block truncate font-medium">{i.title}</span>
                    <span className="text-sm text-muted">{fmtRelative(i.createdAt, locale)}</span>
                  </Link>
                  <Badge tone={SEVERITY_TONE[i.severity]}>{severity[i.severity]}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-2 text-sm text-muted">
              <CircleCheck aria-hidden className="size-4 text-olive-ink" />
              {t('No incidents recorded.')}
            </p>
          )}
        </Panel>
        <Panel title={t('Bot reach')} description={t('The bot can only act on members whose highest role is below its own.')}>
          <KeyValue items={[[t('Bot’s highest role'), s.botHighestRole.name]]} />
          {s.membersAboveBot.length ? (
            <>
              <p className="mt-3 text-sm font-medium text-warn">{t('{n} member(s) the bot cannot act on:', { n: s.membersAboveBot.length })}</p>
              <p className="mt-1 text-sm text-muted">{s.membersAboveBot.map((m) => m.tag).join(', ')}</p>
            </>
          ) : (
            <p className="mt-3 text-sm text-muted">{t('Every member except the owner is within reach.')}</p>
          )}
        </Panel>
      </div>
      <Panel className="mt-6" title={t('Quarantine')} description={t('Quarantined members keep only the quarantine role. Their previous roles are restored on release.')}>
        <DataTable
          caption={t('Quarantined members')}
          rows={quarantined.data ?? []}
          rowKey={(r) => r.id}
          empty={<p className="text-sm text-muted">{t('Nobody is in quarantine.')}</p>}
          columns={[
            { key: 'user', header: t('Member'), cell: (r) => <span className="num">{r.userId}</span> },
            { key: 'reason', header: t('Reason'), cell: (r) => <span className="text-sm">{r.reason ?? '—'}</span> },
            { key: 'source', header: t('By'), hideOnMobile: true, cell: (r) => <span className="text-sm text-muted">{r.source}</span> },
            { key: 'when', header: t('Since'), cell: (r) => fmtRelative(r.createdAt, locale) },
            {
              key: 'x',
              header: '',
              className: 'text-right',
              cell: (r) =>
                g.can('security.manage') ? (
                  <ConfirmButton title={t('Release this member?')} body={t('Their saved roles are given back, except dangerous ones unless you hold the critical security permission.')} confirmLabel={t('Release')} danger={false} onConfirm={() => release.mutateAsync(r.userId)} buttonProps={{ size: 'sm', variant: 'quiet' }}>
                    {t('Release')}
                  </ConfirmButton>
                ) : null,
            },
          ]}
        />
      </Panel>
    </>
  );
}

// ── Anti-raid ─────────────────────────────────────────────────────────────────────────────

interface RaidState {
  level: string;
  incidentId: number | null;
  assessment: { level: string; joins: number; newAccountRatio: number; defaultAvatarRatio: number; similarNameRatio: number; topInviteShare: number; signals: string[] } | null;
  recentJoins: { userId: string; at: number; accountAgeDays: number; hasAvatar: boolean; username: string; inviteCode: string | null }[];
}

export function AntiRaidPage() {
  const { t, locale } = useI18n();
  const form = useModuleConfig('antiraid');
  const state = useGuildGet<RaidState>('security', '/antiraid/state', { refetchInterval: 15_000 });
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const action = [
    { value: 'none', label: t('Alert only') },
    { value: 'verify', label: t('Send new members to verification') },
    { value: 'quarantine', label: t('Quarantine new members') },
  ];
  return (
    <>
      <PageHeader title={t('Anti-raid')} description={t('Watches join waves: many joins in a short window, young accounts, default avatars, look-alike names and a single invite. Members are never banned automatically.')} />
      <Panel className="mb-6" title={t('Live view')} description={t('Last 50 joins the detector has seen since the bot started.')}>
        {state.data?.assessment && (
          <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div>
              <dt className="text-muted">{t('Joins in window')}</dt>
              <dd className="num font-display text-xl font-semibold">{state.data.assessment.joins}</dd>
            </div>
            <div>
              <dt className="text-muted">{t('Young accounts')}</dt>
              <dd className="num font-display text-xl font-semibold">{pct(state.data.assessment.newAccountRatio)}</dd>
            </div>
            <div>
              <dt className="text-muted">{t('Default avatars')}</dt>
              <dd className="num font-display text-xl font-semibold">{pct(state.data.assessment.defaultAvatarRatio)}</dd>
            </div>
            <div>
              <dt className="text-muted">{t('Similar names')}</dt>
              <dd className="num font-display text-xl font-semibold">{pct(state.data.assessment.similarNameRatio)}</dd>
            </div>
          </dl>
        )}
        <DataTable
          caption={t('Recent joins')}
          rows={state.data?.recentJoins ?? []}
          rowKey={(r) => `${r.userId}-${r.at}`}
          empty={<p className="text-sm text-muted">{t('No joins seen yet.')}</p>}
          columns={[
            { key: 'name', header: t('Member'), cell: (r) => <span className="font-medium">{r.username}</span> },
            { key: 'age', header: t('Account age'), cell: (r) => <span className={cx('num', r.accountAgeDays < 7 && 'text-warn')}>{t('{n} days', { n: Math.floor(r.accountAgeDays) })}</span> },
            { key: 'avatar', header: t('Avatar'), hideOnMobile: true, cell: (r) => (r.hasAvatar ? t('Custom') : <span className="text-warn">{t('Default')}</span>) },
            { key: 'invite', header: t('Invite'), hideOnMobile: true, cell: (r) => <code className="text-sm">{r.inviteCode ?? '—'}</code> },
            { key: 'at', header: t('Joined'), cell: (r) => fmtRelative(new Date(r.at), locale) },
          ]}
        />
      </Panel>
      <ModuleSettings form={form}>
        {() => (
          <>
            <FormSection title={t('Detection')}>
              <SwitchField form={form} path="enabled" label={t('Anti-raid is on')} />
              <SwitchField form={form} path="observeOnly" label={t('Observe mode')} help={t('Record and alert, but take no action. Use this for the first days to tune the thresholds.')} />
              <div className="grid gap-4 sm:grid-cols-3">
                <NumberField form={form} path="windowSeconds" label={t('Window')} min={5} max={600} suffix={t('seconds')} />
                <NumberField form={form} path="elevatedJoins" label={t('Joins for elevated')} min={3} max={500} />
                <NumberField form={form} path="highJoins" label={t('Joins for high')} min={5} max={2000} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="newAccountDays" label={t('Young account means younger than')} min={0} max={365} suffix={t('days')} />
                <NumberField form={form} path="calmMinutes" label={t('Lower the level after calm for')} min={1} max={1440} suffix={t('minutes')} />
              </div>
            </FormSection>
            <FormSection title={t('Response')} description={t('Applied to members who join while the level is raised.')}>
              <SelectField form={form} path="actions.elevated" label={t('When elevated')} options={action} />
              <SelectField form={form} path="actions.high" label={t('When high')} options={action} />
              <SwitchField form={form} path="actions.pauseInvites" label={t('Pause invites when high')} help={t('Uses Discord’s pause-invites feature. Lifted automatically after the calm period.')} />
              <SwitchField form={form} path="actions.autoLockdown" label={t('Start a lockdown when high')} />
            </FormSection>
            <FormSection title={t('Alerts')}>
              <ChannelField form={form} path="alertChannelId" label={t('Alert channel')} />
              <RolesField form={form} path="alertRoleIds" label={t('Roles to ping')} />
            </FormSection>
          </>
        )}
      </ModuleSettings>
    </>
  );
}

// ── Anti-nuke ─────────────────────────────────────────────────────────────────────────────

export function AntiNukePage() {
  const { t } = useI18n();
  const form = useModuleConfig('antinuke');
  const limits: [string, string][] = [
    ['channelDelete', t('Channel deletions')],
    ['channelCreate', t('Channel creations')],
    ['roleDelete', t('Role deletions')],
    ['roleCreate', t('Role creations')],
    ['dangerousRoleChange', t('Dangerous permission changes')],
    ['ban', t('Bans')],
    ['kick', t('Kicks')],
    ['webhookCreate', t('Webhook creations')],
    ['webhookDelete', t('Webhook deletions')],
    ['guildUpdate', t('Server setting changes')],
    ['expressionDelete', t('Emoji and sticker deletions')],
  ];
  return (
    <>
      <PageHeader title={t('Anti-nuke')} description={t('Reads Discord’s audit log to catch a staff account (or a stolen one) deleting channels, roles or members in bulk, and responds to that account. Changes here need the critical security permission.')} />
      <ModuleSettings form={form}>
        {() => (
          <>
            <FormSection title={t('Protection')}>
              <SwitchField form={form} path="enabled" label={t('Anti-nuke is on')} />
              <SwitchField form={form} path="observeOnly" label={t('Observe mode')} help={t('Record and alert only.')} />
              <SelectField
                form={form}
                path="response"
                label={t('When someone exceeds a limit')}
                help={t('Removing their roles stops the damage and can be undone. Bans are never the default.')}
                options={[
                  { value: 'alert', label: t('Alert staff only') },
                  { value: 'strip_roles', label: t('Remove their roles') },
                  { value: 'quarantine', label: t('Quarantine them') },
                  { value: 'kick', label: t('Kick them') },
                  { value: 'ban', label: t('Ban them') },
                ]}
              />
              <SwitchField form={form} path="revertDangerousGrants" label={t('Undo dangerous permission grants by untrusted members')} />
              <SelectField form={form} path="unauthorizedBot" label={t('When an untrusted member adds a bot')} options={[{ value: 'alert', label: t('Alert staff') }, { value: 'kick', label: t('Kick the new bot') }]} />
            </FormSection>
            <FormSection title={t('Limits')} description={t('Actions by one account within the time window. Trusted members are exempt.')}>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="text-sm text-muted">
                      <th scope="col" className="py-1.5 font-medium">{t('Action')}</th>
                      <th scope="col" className="py-1.5 font-medium">{t('Allowed')}</th>
                      <th scope="col" className="py-1.5 font-medium">{t('Within')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {limits.map(([key, label]) => {
                      const count = form.field<number>(`limits.${key}.count`);
                      const secs = form.field<number>(`limits.${key}.seconds`);
                      return (
                        <tr key={key} className="border-t border-line">
                          <td className="py-2 pr-3">{label}</td>
                          <td className="py-2 pr-3">
                            <NumberInput aria-label={`${label}: ${t('Allowed')}`} value={count.value} onChange={count.onChange} min={1} max={200} disabled={!form.canEdit} />
                          </td>
                          <td className="py-2">
                            <NumberInput aria-label={`${label}: ${t('seconds')}`} value={secs.value} onChange={secs.onChange} min={5} max={3600} suffix={t('seconds')} disabled={!form.canEdit} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </FormSection>
            <FormSection title={t('Trust')}>
              <RolesField form={form} path="trustedRoleIds" label={t('Trusted roles')} help={t('Members with these roles are not limited. Keep this list short.')} />
              <TagsField form={form} path="trustedUserIds" label={t('Trusted member IDs')} placeholder="123456789012345678" max={50} />
              <RoleField form={form} path="founderRoleId" label={t('Founder role')} help={t('Removed again from anyone but the server owner.')} />
            </FormSection>
            <FormSection title={t('Alerts')}>
              <ChannelField form={form} path="alertChannelId" label={t('Alert channel')} />
              <RolesField form={form} path="alertRoleIds" label={t('Roles to ping')} />
            </FormSection>
          </>
        )}
      </ModuleSettings>
    </>
  );
}

// ── Anti-scam ─────────────────────────────────────────────────────────────────────────────

export function AntiScamPage() {
  const { t, locale } = useI18n();
  const form = useModuleConfig('antiscam');
  const sec = useGuildGet<SecurityOverview>('security', '/security/overview');
  return (
    <>
      <PageHeader title={t('Anti-scam')} description={t('Checks links in messages without opening them: known phishing domains, look-alikes of protected sites, punycode tricks and URL shorteners.')} />
      <ScamTester />
      <ModuleSettings form={form}>
        {() => (
          <>
            <FormSection title={t('Response')}>
              <SwitchField form={form} path="enabled" label={t('Anti-scam is on')} />
              <SelectField
                form={form}
                path="action"
                label={t('When a scam link is found')}
                options={[
                  { value: 'flag', label: t('Report to staff only') },
                  { value: 'delete', label: t('Delete the message') },
                  { value: 'delete_timeout', label: t('Delete and time out the sender') },
                  { value: 'delete_quarantine', label: t('Delete and quarantine the sender') },
                ]}
              />
              <NumberField form={form} path="timeoutMinutes" label={t('Timeout length')} min={1} max={40320} suffix={t('minutes')} />
              <SelectField form={form} path="shorteners" label={t('Shortened links (bit.ly and similar)')} options={[{ value: 'allow', label: t('Allow') }, { value: 'flag', label: t('Report to staff') }, { value: 'delete', label: t('Delete') }]} />
              <ChannelField form={form} path="notifyChannelId" label={t('Report channel')} />
            </FormSection>
            <FormSection title={t('Detection')}>
              <SwitchField form={form} path="lookalikeDetection" label={t('Detect look-alike domains')} help={t('For example disc0rd-gift.com pretending to be discord.com.')} />
              <SwitchField form={form} path="useFeeds" label={t('Use public phishing-domain lists')} help={t('Downloaded by the server from fixed addresses set by the host, never from links in messages.')} />
              <TagsField form={form} path="protectedDomains" label={t('Protected sites')} help={t('Domains scammers imitate. Exact matches are always allowed.')} normalize={normalizeDomain} max={200} placeholder="example.com" />
              <TagsField form={form} path="allowlist" label={t('Always allow')} normalize={normalizeDomain} max={1000} placeholder="example.com" />
              <TagsField form={form} path="blocklist" label={t('Always block')} normalize={normalizeDomain} max={5000} placeholder="example.com" />
            </FormSection>
            <FormSection title={t('Exemptions')}>
              <RolesField form={form} path="exemptRoleIds" label={t('Roles not checked')} />
              <ChannelsField form={form} path="exemptChannelIds" label={t('Channels not checked')} />
            </FormSection>
          </>
        )}
      </ModuleSettings>
      {sec.data && (
        <Panel className="mt-6" title={t('Phishing-domain lists')} description={t('Configured by the host in the server environment (SCAM_FEED_URLS).')}>
          {sec.data.feeds.length ? (
            <ul className="space-y-2 text-sm">
              {sec.data.feeds.map((f) => (
                <li key={f.url} className="flex flex-wrap justify-between gap-2">
                  <span className="break-all">{f.url}</span>
                  <span className={f.lastError ? 'text-danger' : 'text-muted'}>
                    {f.lastError ? t('Failed: {error}', { error: f.lastError }) : f.lastSuccess ? t('{n} domains, updated {when}', { n: fmtNumber(f.domains, locale), when: fmtRelative(f.lastSuccess, locale) }) : t('Not downloaded yet')}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t('No lists configured. Detection uses your block list and look-alike checks only.')}</p>
          )}
        </Panel>
      )}
    </>
  );
}

function ScamTester() {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const test = useGuildAction<string, { verdict: string; textScore: number; hits: { host: string; domain: string; verdict: string; reason: string; detail?: string }[] }>('POST', '/antiscam/test', { body: (text) => ({ text }) });
  const verdictTone = (v: string) => (v === 'block' ? 'danger' : v === 'flag' ? 'warn' : 'olive');
  const verdictLabel: Record<string, string> = { block: t('Would be removed'), flag: t('Would be reported to staff'), allow: t('Allowed') };
  const reasonLabel: Record<string, string> = {
    blocklist: t('On your block list'),
    known_phishing: t('Known phishing domain'),
    lookalike: t('Looks like a protected site'),
    brand_bait: t('Uses a brand name as bait'),
    subdomain_spoof: t('Hides a protected site in a subdomain'),
    internationalized_domain: t('Uses look-alike international characters'),
    ip_address: t('Links to a raw IP address'),
    shortener: t('Shortened link'),
  };
  return (
    <Panel className="mb-6" title={t('Test a message')} description={t('Paste a message to see what anti-scam would do. Nothing is opened or sent.')}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <TextInput value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Free nitro at https://dlscord-gift.com/claim')} aria-label={t('Message to test')} />
        <Button icon={FlaskConical} loading={test.isPending} disabled={!text.trim()} onClick={() => test.mutate(text)}>
          {t('Test')}
        </Button>
      </div>
      {test.data && (
        <div className="mt-3 text-sm">
          <p>
            {t('Result')}: <Badge tone={verdictTone(test.data.verdict)}>{verdictLabel[test.data.verdict] ?? test.data.verdict}</Badge>
          </p>
          {test.data.hits.length > 0 && (
            <ul className="mt-2 space-y-1">
              {test.data.hits.map((h) => (
                <li key={h.host}>
                  <code>{h.host}</code> · <span className="text-muted">{reasonLabel[h.reason] ?? h.reason}{h.detail ? ` (${h.detail})` : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {!test.data.hits.length && test.data.verdict === 'flag' && <p className="mt-1 text-muted">{t('The wording looks like a common scam message (free Nitro, gifts, giveaways).')}</p>}
        </div>
      )}
    </Panel>
  );
}

// ── AutoMod ───────────────────────────────────────────────────────────────────────────────

export function AutoModPage() {
  const g = useGuild();
  const { t } = useI18n();
  const form = useModuleConfig('automod');
  const native = useGuildGet<{ id: string; name: string; enabled: boolean; triggerType: number; managed: boolean }[]>('automod-native', '/automod/native');
  const sync = useGuildAction<void, { created: string[]; updated: string[]; disabled: string[]; errors: string[] }>('POST', '/automod/native-sync', {
    invalidate: ['automod-native'],
    success: (r) => t('Discord AutoMod synced: {c} created, {u} updated, {d} turned off', { c: r.created.length, u: r.updated.length, d: r.disabled.length }),
  });
  const [test, setTest] = useState('');
  const tester = useGuildAction<string, { rules: string[] }>('POST', '/automod/test', { body: (content) => ({ content }) });
  const ruleName: Record<string, string> = { badWords: t('Blocked words'), caps: t('Capital letters'), emoji: t('Emoji spam'), invites: t('Invite links'), links: t('Links'), mentions: t('Mentions') };
  return (
    <>
      <PageHeader title={t('AutoMod')} description={t('Message filters that run in the bot, plus Discord’s own AutoMod rules that Forge Sentinel can manage for you.')} />
      <Panel className="mb-6" title={t('Test a message')} description={t('Checks content-based rules. Flood and duplicate rules depend on timing and cannot be tested here.')}>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput value={test} onChange={(e) => setTest(e.target.value)} aria-label={t('Message to test')} />
          <Button icon={FlaskConical} loading={tester.isPending} disabled={!test.trim()} onClick={() => tester.mutate(test)}>
            {t('Test')}
          </Button>
        </div>
        {tester.data && <p className="mt-2 text-sm">{tester.data.rules.length ? t('Would trigger: {rules}', { rules: tester.data.rules.map((r) => ruleName[r] ?? r).join(', ') }) : t('No rule would trigger. Save first if you changed settings.')}</p>}
      </Panel>
      <ModuleSettings form={form}>
        {() => (
          <>
            <FormSection title={t('General')}>
              <SwitchField form={form} path="enabled" label={t('AutoMod is on')} />
              <SwitchField form={form} path="deleteMessage" label={t('Delete messages that break a rule')} />
              <SwitchField form={form} path="notifyUser" label={t('Tell the member why')} />
            </FormSection>
            <FormSection title={t('Spam')}>
              <SwitchField form={form} path="flood.enabled" label={t('Message flood')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="flood.messages" label={t('Messages')} min={2} max={50} />
                <NumberField form={form} path="flood.seconds" label={t('Within')} min={1} max={120} suffix={t('seconds')} />
              </div>
              <SwitchField form={form} path="duplicates.enabled" label={t('Repeated messages')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="duplicates.count" label={t('Same message')} min={2} max={20} suffix={t('times')} />
                <NumberField form={form} path="duplicates.seconds" label={t('Within')} min={5} max={600} suffix={t('seconds')} />
              </div>
            </FormSection>
            <FormSection title={t('Content')}>
              <SwitchField form={form} path="caps.enabled" label={t('Too many capital letters')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="caps.percent" label={t('Capitals above')} min={50} max={100} suffix="%" />
                <NumberField form={form} path="caps.minLength" label={t('In messages longer than')} min={5} max={500} suffix={t('characters')} />
              </div>
              <SwitchField form={form} path="emoji.enabled" label={t('Too many emoji')} />
              <NumberField form={form} path="emoji.max" label={t('Maximum emoji')} min={1} max={100} />
              <SwitchField form={form} path="mentions.enabled" label={t('Mass mentions')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField form={form} path="mentions.maxUsers" label={t('Members per message')} min={1} max={50} />
                <NumberField form={form} path="mentions.maxRoles" label={t('Roles per message')} min={1} max={20} />
              </div>
              <SwitchField form={form} path="mentions.blockEveryone" label={t('Block @everyone and @here from members who cannot use them')} />
              <SwitchField form={form} path="invites.enabled" label={t('Discord invites')} />
              <SelectField form={form} path="invites.policy" label={t('Invite policy')} options={[{ value: 'allow', label: t('Allow all') }, { value: 'own_guild_only', label: t('Only this server') }, { value: 'block', label: t('Block all') }]} />
              <SwitchField form={form} path="links.enabled" label={t('Links')} help={t('Blocks links except allowed domains and channels.')} />
              <TagsField form={form} path="links.allowlist" label={t('Allowed domains')} normalize={normalizeDomain} max={500} placeholder="github.com" />
              <ChannelsField form={form} path="links.allowedChannelIds" label={t('Channels where links are allowed')} />
              <SwitchField form={form} path="badWords.enabled" label={t('Blocked words')} />
              <SelectField form={form} path="badWords.match" label={t('Match')} options={[{ value: 'word', label: t('Whole words (use * at the ends as a wildcard)') }, { value: 'contains', label: t('Anywhere in the text') }]} />
              <TagsField form={form} path="badWords.words" label={t('Words')} max={1000} />
            </FormSection>
            <FormSection title={t('Punishments')} description={t('Each rule break is a strike. Strikes expire after the window.')}>
              <NumberField form={form} path="strikeWindowMinutes" label={t('Strike window')} min={1} max={1440} suffix={t('minutes')} />
              <PunishmentList form={form} />
            </FormSection>
            <FormSection title={t('Exemptions')}>
              <RolesField form={form} path="exemptRoleIds" label={t('Roles not checked')} />
              <ChannelsField form={form} path="exemptChannelIds" label={t('Channels not checked')} />
            </FormSection>
            <FormSection title={t('Discord AutoMod')} description={t('Rules Discord enforces itself, even when the bot is offline. Saved here, applied with “Sync to Discord”.')}>
              <SwitchField form={form} path="native.syncBadWords" label={t('Block the word list above in Discord too')} />
              <SwitchField form={form} path="native.spam" label={t('Discord spam filter')} />
              <SwitchField form={form} path="native.mentionSpam.enabled" label={t('Discord mention-spam filter')} />
              <NumberField form={form} path="native.mentionSpam.limit" label={t('Mentions per message')} min={1} max={50} />
              <SwitchField form={form} path="native.presets.profanity" label={t('Discord profanity list')} />
              <SwitchField form={form} path="native.presets.slurs" label={t('Discord slurs list')} />
              <SwitchField form={form} path="native.presets.sexualContent" label={t('Discord sexual content list')} />
              <ChannelField form={form} path="native.alertChannelId" label={t('Discord AutoMod alert channel')} />
            </FormSection>
          </>
        )}
      </ModuleSettings>
      <Panel
        className="mt-6"
        title={t('Rules in Discord')}
        actions={
          g.can('security.manage') ? (
            <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
              {t('Sync to Discord')}
            </Button>
          ) : undefined
        }
      >
        {native.isLoading ? (
          <Spinner />
        ) : native.error ? (
          <ErrorState error={native.error} />
        ) : native.data!.length ? (
          <ul className="space-y-1.5 text-sm">
            {native.data!.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span>{r.name}</span>
                <span className="flex gap-1.5">
                  {r.managed && <Badge tone="gold">{t('Managed here')}</Badge>}
                  <Badge tone={r.enabled ? 'olive' : 'neutral'}>{r.enabled ? t('On') : t('Off')}</Badge>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t('No Discord AutoMod rules yet.')}</p>
        )}
        {sync.data?.errors.length ? <p className="mt-2 text-sm text-danger">{sync.data.errors.join(' · ')}</p> : null}
      </Panel>
    </>
  );
}

function PunishmentList({ form }: { form: ReturnType<typeof useModuleConfig<'automod'>> }) {
  const { t } = useI18n();
  const list = form.field<{ strikes: number; action: 'warn' | 'timeout' | 'kick' | 'ban'; durationMinutes: number }[]>('punishments');
  return (
    <div className="space-y-2">
      {list.value.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{t('At')}</span>
          <NumberInput aria-label={t('Strikes')} value={p.strikes} min={1} max={50} onChange={(v) => list.onChange(list.value.map((x, j) => (j === i ? { ...x, strikes: v } : x)))} suffix={t('strikes')} disabled={!form.canEdit} />
          <div className="w-36">
            <Select aria-label={t('Action')} value={p.action} disabled={!form.canEdit} onChange={(e) => list.onChange(list.value.map((x, j) => (j === i ? { ...x, action: e.target.value as typeof p.action } : x)))} options={[{ value: 'warn', label: t('Warn') }, { value: 'timeout', label: t('Time out') }, { value: 'kick', label: t('Kick') }, { value: 'ban', label: t('Ban') }]} />
          </div>
          {p.action === 'timeout' && <NumberInput aria-label={t('Minutes')} value={p.durationMinutes} min={1} max={40320} onChange={(v) => list.onChange(list.value.map((x, j) => (j === i ? { ...x, durationMinutes: v } : x)))} suffix={t('minutes')} disabled={!form.canEdit} />}
          <Button size="sm" variant="quiet" disabled={!form.canEdit} onClick={() => list.onChange(list.value.filter((_, j) => j !== i))}>
            {t('Remove')}
          </Button>
        </div>
      ))}
      <Button size="sm" disabled={!form.canEdit || list.value.length >= 10} onClick={() => list.onChange([...list.value, { strikes: (list.value.at(-1)?.strikes ?? 2) + 1, action: 'timeout', durationMinutes: 10 }])}>
        {t('Add step')}
      </Button>
    </div>
  );
}

// ── Lockdown ──────────────────────────────────────────────────────────────────────────────

interface LockdownRow {
  id: number;
  status: string;
  trigger: string;
  reason: string | null;
  activatedBy: string | null;
  activatedAt: string;
  expiresAt: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  result: { locked: string[]; failed: { channelId: string; error: string }[]; restored?: string[]; conflicts?: string[] } | null;
}

export function LockdownPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const form = useModuleConfig('lockdown');
  const data = useGuildGet<{ current: LockdownRow | null; history: LockdownRow[]; preview: { id: string; name: string; type: number }[] }>('lockdown', '/lockdown');
  const [open, setOpen] = useState(false);
  const lift = useGuildAction<void, { result: { restored?: string[]; conflicts?: string[] } }>('POST', '/lockdown/lift', {
    invalidate: ['lockdown', 'security'],
    success: (r) => (r.result.conflicts?.length ? t('Lockdown lifted. {n} channel(s) were changed during the lockdown and kept as they are.', { n: r.result.conflicts.length }) : t('Lockdown lifted')),
  });
  const current = data.data?.current;
  return (
    <>
      <PageHeader title={t('Lockdown')} description={t('Stops members from posting in public channels during an emergency. The exact previous permissions are saved and restored when you lift it.')} />
      <Panel className="mb-6" tone={current ? 'danger' : undefined} title={current ? t('Lockdown is active') : t('No lockdown')}>
        {data.isLoading ? (
          <Spinner />
        ) : current ? (
          <div className="space-y-3">
            <KeyValue
              items={[
                [t('Reason'), current.reason ?? '—'],
                [t('Started'), fmtDate(current.activatedAt, locale)],
                [t('Ends'), current.expiresAt ? fmtDate(current.expiresAt, locale) : t('When lifted')],
                [t('Channels locked'), String(current.result?.locked.length ?? 0)],
              ]}
            />
            {Boolean(current.result?.failed.length) && <p className="text-sm text-warn">{t('{n} channel(s) could not be locked. Check the bot’s permissions there.', { n: current.result!.failed.length })}</p>}
            {g.can('lockdown.manage') && (
              <ConfirmButton title={t('Lift the lockdown?')} body={t('Saved permissions are restored. Channels someone changed during the lockdown are left as they are and listed afterwards.')} confirmLabel={t('Lift lockdown')} danger={false} onConfirm={() => lift.mutateAsync()} buttonProps={{ variant: 'primary', icon: LockOpen }}>
                {t('Lift lockdown')}
              </ConfirmButton>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">{t('{n} channel(s) would be locked with the current settings.', { n: data.data?.preview.length ?? 0 })}</p>
            {g.can('lockdown.manage') && (
              <Button variant="danger" icon={Lock} onClick={() => setOpen(true)}>
                {t('Start lockdown')}
              </Button>
            )}
          </div>
        )}
      </Panel>
      <ModuleSettings form={form}>
        {() => (
          <>
            <FormSection title={t('Channels')}>
              <SelectField form={form} path="channelMode" label={t('Lock')} options={[{ value: 'all_public', label: t('Every channel @everyone can post in') }, { value: 'selected', label: t('Only selected channels') }]} />
              <ChannelsField form={form} path="channelIds" label={t('Selected channels')} kind="any" />
              <ChannelsField form={form} path="excludedChannelIds" label={t('Never lock')} kind="any" />
            </FormSection>
            <FormSection title={t('Extra measures')}>
              <SwitchField form={form} path="pauseInvites" label={t('Pause invites')} />
              <SwitchField form={form} path="pauseDms" label={t('Pause direct messages between members')} help={t('Uses Discord’s security actions. Needs the Manage Server permission.')} />
              <SwitchField form={form} path="raiseVerificationLevel" label={t('Raise the server verification level')} />
              <NumberField form={form} path="autoExpireMinutes" label={t('End automatically after')} help={t('0 keeps it until lifted.')} min={0} max={10080} suffix={t('minutes')} />
            </FormSection>
            <FormSection title={t('Announcement')}>
              <SwitchField form={form} path="announce" label={t('Post a notice in locked channels')} />
              <TextField form={form} path="announcement" label={t('Notice')} maxLength={1000} multiline />
              <RolesField form={form} path="notifyRoleIds" label={t('Roles to alert')} />
            </FormSection>
          </>
        )}
      </ModuleSettings>
      <Panel className="mt-6" title={t('History')}>
        <DataTable
          caption={t('Lockdown history')}
          rows={data.data?.history ?? []}
          rowKey={(r) => r.id}
          empty={<p className="text-sm text-muted">{t('No lockdowns yet.')}</p>}
          columns={[
            { key: 'when', header: t('Started'), cell: (r) => fmtDate(r.activatedAt, locale) },
            { key: 'reason', header: t('Reason'), cell: (r) => <span className="text-sm">{r.reason ?? '—'}</span> },
            { key: 'trigger', header: t('Started by'), hideOnMobile: true, cell: (r) => (r.trigger === 'auto' ? t('Anti-raid') : (r.activatedBy ?? '—')) },
            { key: 'status', header: t('Status'), cell: (r) => <Badge tone={r.status === 'active' ? 'danger' : 'neutral'}>{r.status === 'active' ? t('Active') : t('Lifted')}</Badge> },
            { key: 'conflicts', header: t('Left unchanged'), hideOnMobile: true, cell: (r) => (r.result?.conflicts?.length ? r.result.conflicts.map((id) => `#${g.channelName(id)}`).join(', ') : '—') },
          ]}
        />
      </Panel>
      {open && <StartLockdown preview={data.data?.preview ?? []} onClose={() => setOpen(false)} />}
    </>
  );
}

function StartLockdown({ preview, onClose }: { preview: { id: string; name: string }[]; onClose(): void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [custom, setCustom] = useState<string[]>([]);
  const start = useGuildAction<void, { result: { locked: string[]; failed: unknown[] }; alreadyActive?: boolean }>('POST', '/lockdown', {
    body: () => ({ reason: reason.trim(), durationMinutes: minutes, channelIds: custom.length ? custom : undefined }),
    invalidate: ['lockdown', 'security'],
    success: (r) => t('Lockdown started: {n} channel(s) locked', { n: r.result.locked.length }),
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t('Start a lockdown')}
      description={t('Members lose the ability to post in the locked channels until it is lifted or ends.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="danger" icon={Lock} disabled={!reason.trim()} loading={start.isPending} onClick={() => start.mutate()}>
            {t('Start lockdown')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('Reason')} help={t('Recorded in the audit log and shown to staff.')}>
          <TextArea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label={t('End automatically after')} help={t('0 keeps it until lifted.')}>
          <NumberInput value={minutes} onChange={setMinutes} min={0} max={10080} suffix={t('minutes')} />
        </Field>
        <Field label={t('Only these channels (optional)')} help={t('Leave empty to lock the {n} channel(s) from the settings.', { n: preview.length })}>
          <ChannelMulti value={custom} onChange={setCustom} kind="any" />
        </Field>
      </div>
    </Dialog>
  );
}

// ── Incidents ─────────────────────────────────────────────────────────────────────────────

export function IncidentsPage() {
  const g = useGuild();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const severity = useSeverityLabel();
  const status = useStatusLabel();
  const [f, setF] = useQueryState({ status: 'open,acknowledged', page: '1' });
  const list = useGuildGet<Paginated<IncidentDTO>>('incidents', `/incidents${qs({ status: f.status === 'all' ? undefined : f.status, page: f.page, pageSize: 25 })}`, { placeholderData: (p) => p });
  return (
    <>
      <PageHeader title={t('Security incidents')} description={t('Everything the protections detected, with the actions taken. Review each one and close it.')} />
      <div className="mb-4 w-64">
        <Select
          aria-label={t('Status')}
          value={f.status}
          onChange={(e) => setF({ status: e.target.value })}
          options={[
            { value: 'open,acknowledged', label: t('Needs review') },
            { value: 'resolved,false_positive', label: t('Closed') },
            { value: 'all', label: t('All') },
          ]}
        />
      </div>
      <Panel>
        {list.isLoading ? (
          <Spinner />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            <DataTable
              caption={t('Security incidents')}
              rows={list.data!.items}
              rowKey={(i) => i.id}
              onRowClick={(i) => navigate(`/g/${g.guildId}/security/incidents/${i.id}`)}
              empty={<EmptyState icon={ShieldCheck} title={t('Nothing to review')} body={t('New detections appear here and in your notifications.')} />}
              columns={[
                {
                  key: 'title',
                  header: t('Incident'),
                  cell: (i) => (
                    <span>
                      <span className="block font-medium">{i.title}</span>
                      <span className="text-sm text-muted">
                        {fmtRelative(i.createdAt, locale)}
                        {i.observeOnly ? ` · ${t('observe mode')}` : ''}
                      </span>
                    </span>
                  ),
                },
                { key: 'severity', header: t('Severity'), cell: (i) => <Badge tone={SEVERITY_TONE[i.severity]}>{severity[i.severity]}</Badge> },
                { key: 'status', header: t('Status'), hideOnMobile: true, cell: (i) => status[i.status] ?? i.status },
              ]}
            />
            <Pagination page={Number(f.page)} pageSize={25} total={list.data!.total} onPage={(p) => setF({ page: p })} />
          </>
        )}
      </Panel>
    </>
  );
}

export function IncidentPage() {
  const g = useGuild();
  const { id } = useParams();
  const { t, locale } = useI18n();
  const severity = useSeverityLabel();
  const status = useStatusLabel();
  const q = useGuildGet<IncidentDTO>('incidents', `/incidents/${id}`);
  const setStatus = useGuildAction<{ status: string }>('PATCH', `/incidents/${id}`, { invalidate: ['incidents', 'security'], success: t('Incident updated') });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const bulk = useGuildAction<{ action: string }, { results: { target?: string; ok: boolean; error?: string }[] }>('POST', `/incidents/${id}/actions`, {
    body: (v) => ({ action: v.action, userIds: [...selected] }),
    invalidate: ['incidents'],
    success: (r) => t('{ok} done, {failed} failed', { ok: r.results.filter((x) => x.ok).length, failed: r.results.filter((x) => !x.ok).length }),
  });
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} />;
  const i = q.data!;
  const members = Array.isArray(i.details.members) ? (i.details.members as string[]) : [];
  const assessment = i.details.assessment as { signals?: string[] } | undefined;
  const closed = i.status === 'resolved' || i.status === 'false_positive';
  return (
    <>
      <Link to={`/g/${g.guildId}/security/incidents`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ArrowLeft aria-hidden className="size-4" />
        {t('All incidents')}
      </Link>
      <PageHeader
        title={i.title}
        description={i.summary}
        actions={
          g.can('incidents.manage') && (
            <>
              {i.status === 'open' && (
                <Button icon={Eye} onClick={() => setStatus.mutate({ status: 'acknowledged' })}>
                  {t('Acknowledge')}
                </Button>
              )}
              {!closed && (
                <>
                  <Button variant="primary" icon={CircleCheck} onClick={() => setStatus.mutate({ status: 'resolved' })}>
                    {t('Resolve')}
                  </Button>
                  <Button variant="quiet" onClick={() => setStatus.mutate({ status: 'false_positive' })}>
                    {t('False alarm')}
                  </Button>
                </>
              )}
              {closed && (
                <Button onClick={() => setStatus.mutate({ status: 'open' })}>
                  {t('Reopen')}
                </Button>
              )}
            </>
          )
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Panel title={t('Details')}>
          <KeyValue
            items={[
              [t('Severity'), <Badge key="s" tone={SEVERITY_TONE[i.severity]}>{severity[i.severity]}</Badge>],
              [t('Status'), status[i.status] ?? i.status],
              [t('Detected'), fmtDate(i.createdAt, locale)],
              [t('Mode'), i.observeOnly ? t('Observe only: no action taken') : t('Protective actions allowed')],
              [t('Account responsible'), i.actorId ?? '—'],
              [t('Closed'), i.resolvedAt ? `${fmtDate(i.resolvedAt, locale)}${i.resolvedBy ? ` · ${i.resolvedBy}` : ''}` : '—'],
            ]}
          />
          {assessment?.signals?.length ? (
            <div className="mt-4">
              <h3 className="mb-1 font-semibold">{t('Signals')}</h3>
              <ul className="list-disc pl-5 text-sm">
                {assessment.signals.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Panel>
        <Panel title={t('Actions taken')}>
          {i.actions.length ? (
            <ol className="space-y-1.5 text-sm">
              {i.actions.map((a, k) => (
                <li key={k} className="flex items-start justify-between gap-3">
                  <span>
                    <span className={a.ok ? '' : 'text-danger'}>{a.action}</span> {a.target && <span className="num text-muted">{a.target}</span>}
                    {a.error && <span className="block text-danger">{a.error}</span>}
                  </span>
                  <span className="shrink-0 text-faint">{fmtRelative(a.at, locale)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted">{t('No actions were taken.')}</p>
          )}
        </Panel>
      </div>
      {members.length > 0 && g.can('moderation.act') && (
        <Panel className="mt-6" title={t('Members in this incident')} description={t('Act on the members you select. Bans and kicks ask you to confirm with Discord again.')}>
          <div className="mb-3 flex flex-wrap gap-2">
            <Button size="sm" variant="quiet" onClick={() => setSelected(selected.size === members.length ? new Set() : new Set(members))}>
              {selected.size === members.length ? t('Clear selection') : t('Select all {n}', { n: members.length })}
            </Button>
            {g.can('security.manage') && (
              <>
                <Button size="sm" icon={ShieldAlert} disabled={!selected.size} loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'quarantine' })}>
                  {t('Quarantine')}
                </Button>
                <Button size="sm" icon={UserMinus} disabled={!selected.size} loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'release' })}>
                  {t('Release')}
                </Button>
              </>
            )}
            <Button size="sm" icon={BadgeCheck} disabled={!selected.size} loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'verify' })}>
              {t('Send to verification')}
            </Button>
            <ConfirmButton title={t('Kick {n} member(s)?', { n: selected.size })} body={t('They can rejoin with a new invite.')} confirmLabel={t('Kick')} onConfirm={() => bulk.mutateAsync({ action: 'kick' })} buttonProps={{ size: 'sm', icon: UserX, disabled: !selected.size }}>
              {t('Kick')}
            </ConfirmButton>
            <ConfirmButton title={t('Ban {n} member(s)?', { n: selected.size })} body={t('Bans are recorded as cases and can be reversed one by one.')} confirmLabel={t('Ban')} typeToConfirm="BAN" onConfirm={() => bulk.mutateAsync({ action: 'ban' })} buttonProps={{ size: 'sm', variant: 'danger', icon: Ban, disabled: !selected.size }}>
              {t('Ban')}
            </ConfirmButton>
          </div>
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {members.map((m) => (
              <li key={m}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--gold)]"
                    checked={selected.has(m)}
                    onChange={(e) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(m);
                        else n.delete(m);
                        return n;
                      })
                    }
                  />
                  <span className="num">{m}</span>
                </label>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {!members.length && i.kind === 'raid' && <EmptyState icon={Siren} title={t('No member list')} body={t('This incident has no member list attached.')} />}
    </>
  );
}
