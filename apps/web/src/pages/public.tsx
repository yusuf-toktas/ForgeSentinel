import type { GuildSummary } from '@forge/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleCheck, Compass, Plus, Scale, ServerOff, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { Brand, PublicFrame } from '../components/shell';
import { Field, TextArea } from '../components/form';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, Panel, Spinner } from '../components/ui';
import { api, ApiError, get } from '../lib/api';
import { loginUrl, useAuth } from '../lib/auth';
import { fmtDate, fmtNumber } from '../lib/format';
import { useI18n } from '../lib/i18n';

const safeReturn = (v: string | null) => (v && v.startsWith('/') && !v.startsWith('//') ? v : '/servers');

export function LoginPage() {
  const { me, loading } = useAuth();
  const { t } = useI18n();
  const [params] = useSearchParams();
  const returnTo = safeReturn(params.get('returnTo'));
  const error = params.get('error');
  if (loading)
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  if (me) return <Navigate to={returnTo} replace />;
  const errors: Record<string, string> = {
    denied: t('You cancelled the Discord sign-in. Nothing was shared.'),
    state: t('The sign-in link expired or was opened in another browser. Start again.'),
    oauth: t('Discord did not complete the sign-in. Try again in a moment.'),
  };
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col justify-center gap-12 px-4 py-12 sm:px-8 md:flex-row md:items-center">
        <section className="max-w-md flex-1">
          <Brand />
          <h1 className="mt-10 text-[2.4rem] font-semibold">{t('Sign in to keep watch over your server')}</h1>
          <p className="mt-3 text-lg text-muted">{t('Forge Sentinel runs moderation, protection and community tools for the servers you help look after.')}</p>
          {error && (
            <p role="alert" className="mt-6 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft px-3 py-2 text-sm">
              {errors[error] ?? errors.oauth}
            </p>
          )}
          <a href={loginUrl(returnTo)} className="mt-8 inline-flex h-12 items-center gap-3 rounded-[var(--radius-control)] bg-[#5865F2] px-6 font-semibold text-white hover:bg-[#4752c4]">
            <svg aria-hidden viewBox="0 0 24 24" className="size-5 fill-current">
              <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.6 0L8.6 3a19.7 19.7 0 0 0-4.9 1.5C.6 9.1-.3 13.6.1 18.1a19.9 19.9 0 0 0 6 3l1.3-2.1c-.7-.3-1.4-.6-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.7ZM8 15.3c-1.2 0-2.2-1.1-2.2-2.4S6.8 10.5 8 10.5s2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm8 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z" />
            </svg>
            {t('Sign in with Discord')}
          </a>
        </section>
        <aside className="flex-1 md:max-w-sm">
          <Panel title={t('What signing in shares')}>
            <ul className="space-y-3 text-sm">
              {[
                t('Only your Discord username, display name and avatar. Forge Sentinel never asks for your email, servers or messages.'),
                t('What you can see and change in each server comes from your roles there, set by its owner.'),
                t('Sensitive actions, such as changing protections or restoring a backup, ask you to confirm with Discord again.'),
              ].map((line) => (
                <li key={line} className="flex gap-2.5">
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-olive-ink" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </main>
      <footer className="px-4 py-6 text-center text-sm text-faint sm:px-8">{t('Free and open source under the Apache 2.0 licence. Self-hosted: your data stays on your server.')}</footer>
    </div>
  );
}

export function ServersPage() {
  const { me } = useAuth();
  const { t, locale } = useI18n();
  const [params] = useSearchParams();
  const guilds = useQuery({ queryKey: ['guilds'], queryFn: () => get<GuildSummary[]>('/api/guilds') });
  const appeals = useQuery({ queryKey: ['appeals', 'mine'], queryFn: () => get<{ id: number; guildId: string; status: string; createdAt: string; reviewNote: string | null }[]>('/api/appeals/mine') });
  return (
    <PublicFrame>
      <h1 className="text-[2rem] font-semibold">{t('Your servers')}</h1>
      <p className="mt-1 text-muted">{t('Servers where Forge Sentinel is installed and your roles give you dashboard access.')}</p>
      {params.get('revoked') && (
        <p role="status" className="mt-4 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
          {t('Your access to that server changed, so it was closed. Ask a server owner if this is unexpected.')}
        </p>
      )}
      <div className="mt-8">
        {guilds.isLoading ? (
          <Spinner />
        ) : guilds.error ? (
          <ErrorState error={guilds.error} retry={() => void guilds.refetch()} />
        ) : !guilds.data?.length ? (
          <EmptyState
            icon={ServerOff}
            title={t('No servers to manage yet')}
            body={t('Add the bot to a server you own, or ask an owner to give one of your roles dashboard access under Roles & permissions.')}
            action={
              me?.inviteUrl ? (
                <a href={me.inviteUrl} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-[var(--radius-control)] bg-gold px-4 font-semibold text-on-gold">
                  <Plus aria-hidden className="size-4" />
                  {t('Add the bot to a server')}
                </a>
              ) : undefined
            }
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {guilds.data.map((g) => (
              <li key={g.id}>
                <Link to={`/g/${g.id}`} className="flex items-center gap-3 rounded-[var(--radius-panel)] border border-line bg-surface p-4 hover:border-gold">
                  {g.icon ? <img src={g.icon} alt="" className="size-12 rounded-xl" /> : <span className="flex size-12 items-center justify-center rounded-xl bg-raised font-display text-xl font-semibold">{g.name[0]}</span>}
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{g.name}</span>
                    <span className="block text-sm text-muted">
                      {t('{n} members', { n: fmtNumber(g.memberCount, locale) })} {g.isOwner ? `· ${t('Owner')}` : ''}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {me?.inviteUrl && Boolean(guilds.data?.length) && (
          <a href={me.inviteUrl} target="_blank" rel="noreferrer" className="mt-6 inline-flex items-center gap-1.5 text-gold-ink hover:underline">
            <Plus aria-hidden className="size-4" />
            {t('Add the bot to another server')}
          </a>
        )}
      </div>
      {Boolean(appeals.data?.length) && (
        <section className="mt-12">
          <h2 className="text-xl font-semibold">{t('Your ban appeals')}</h2>
          <ul className="mt-3 space-y-2">
            {appeals.data!.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line p-3">
                <span>
                  {t('Appeal #{n}', { n: a.id })} <span className="text-sm text-muted">· {fmtDate(a.createdAt, locale)}</span>
                  {a.reviewNote && <span className="block text-sm text-muted">{a.reviewNote}</span>}
                </span>
                <Badge tone={a.status === 'accepted' ? 'olive' : a.status === 'rejected' ? 'danger' : 'gold'}>{t(a.status === 'accepted' ? 'Accepted' : a.status === 'rejected' ? 'Rejected' : 'Waiting for review')}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </PublicFrame>
  );
}

type Eligibility =
  | { available: false; reason: 'unknown_server' | 'disabled' | 'not_banned' | 'pending' | 'cooldown'; guild?: { id: string; name: string; icon: string | null }; cooldownDays?: number }
  | { available: true; guild: { id: string; name: string; icon: string | null }; questions: { id: string; label: string; required: boolean; maxLength: number }[]; ban: { reason: string | null; caseNumber: number | null; at: string | null } };

export function AppealPage() {
  const { guildId } = useParams();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const q = useQuery({ queryKey: ['appeal', guildId], queryFn: () => get<Eligibility>(`/api/appeals/${guildId}`) });
  const submit = useMutation({
    mutationFn: () => api<{ id: number; status: string }>('POST', `/api/appeals/${guildId}`, { answers }),
    onSuccess: () => void q.refetch(),
    onError: (err) => toast({ level: 'error', title: err instanceof ApiError ? err.message : t('Could not send the appeal') }),
  });
  const reasons: Record<string, string> = {
    unknown_server: t('This server does not use Forge Sentinel, or the link is wrong.'),
    disabled: t('This server does not accept ban appeals through Forge Sentinel.'),
    not_banned: t('Your account is not banned from this server, so there is nothing to appeal.'),
    pending: t('Your appeal was received and is waiting for the staff team. You will get a Discord message when it is reviewed.'),
    cooldown: t('Your last appeal was reviewed recently. You can appeal again after the waiting period set by the server.'),
  };
  return (
    <PublicFrame>
      <div className="mx-auto max-w-2xl">
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} />
        ) : !q.data!.available ? (
          <EmptyState icon={q.data!.reason === 'pending' ? CircleCheck : Compass} title={q.data!.guild?.name ?? t('Ban appeal')} body={reasons[q.data!.reason]} />
        ) : (
          <>
            <div className="flex items-center gap-3">
              {q.data!.guild.icon ? <img src={q.data!.guild.icon} alt="" className="size-12 rounded-xl" /> : <Scale aria-hidden className="size-10 text-gold-ink" />}
              <div>
                <h1 className="text-[1.8rem] font-semibold">{t('Appeal your ban from {server}', { server: q.data!.guild.name })}</h1>
              </div>
            </div>
            <Panel className="mt-6" title={t('Your ban')}>
              <p>{q.data!.ban.reason ?? t('No reason was recorded.')}</p>
              <p className="mt-1 text-sm text-muted">
                {q.data!.ban.caseNumber ? t('Case #{n}', { n: q.data!.ban.caseNumber }) : ''} {q.data!.ban.at ? `· ${fmtDate(q.data!.ban.at, locale)}` : ''}
              </p>
            </Panel>
            <form
              className="mt-6 space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                submit.mutate();
              }}
            >
              {q.data!.questions.map((question) => (
                <Field key={question.id} label={`${question.label}${question.required ? '' : ` (${t('optional')})`}`}>
                  <TextArea required={question.required} maxLength={question.maxLength} rows={5} value={answers[question.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [question.id]: e.target.value }))} />
                </Field>
              ))}
              <p className="text-sm text-muted">{t('Your answers and Discord username are shared with the staff of this server only.')}</p>
              <Button type="submit" variant="primary" icon={ShieldCheck} loading={submit.isPending}>
                {t('Send appeal')}
              </Button>
            </form>
          </>
        )}
      </div>
    </PublicFrame>
  );
}

export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-lg px-4 py-16">
      <EmptyState icon={Compass} title={t('This page does not exist')} body={t('The link may be old, or the page moved.')} action={<Link to="/servers" className="font-medium text-gold-ink hover:underline">{t('Back to your servers')}</Link>} />
    </div>
  );
}
