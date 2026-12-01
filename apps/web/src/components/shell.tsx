import type { GuildSummary } from '@forge/shared';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, Languages, LogOut, Menu, Monitor, Moon, Search, ShieldAlert, Sun, X } from 'lucide-react';
import { Dialog as RD, DropdownMenu as DM, Popover } from 'radix-ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { avatarUrl, cx, fmtRelative } from '../lib/format';
import { GuildProvider, guildKey, useGuild } from '../lib/guild';
import { useI18n } from '../lib/i18n';
import { useLive } from '../lib/live';
import { useTheme, type ThemePref } from '../lib/theme';
import { NAV, type NavItem } from '../nav';
import { Dialog } from './dialog';
import { Avatar, Button, ErrorState, Kbd, PageSkeleton } from './ui';

export function Brand({ compact }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <svg aria-hidden viewBox="0 0 64 64" className="size-8 shrink-0">
        <rect width="64" height="64" rx="14" fill="#181B16" />
        <path d="M32 9 51 16v14c0 12.5-8.1 21.4-19 25-10.9-3.6-19-12.5-19-25V16z" fill="none" stroke="#D4A853" strokeWidth="4" strokeLinejoin="round" />
        <path d="M24 33h16M32 24v18" stroke="#8FB573" strokeWidth="4" strokeLinecap="round" />
      </svg>
      {!compact && <span className="font-display text-[1.15rem] leading-none font-semibold tracking-wide">Forge Sentinel</span>}
    </span>
  );
}

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const g = useGuild();
  const { t } = useI18n();
  return (
    <nav aria-label={t('Main')} className="space-y-6 px-3 pb-8">
      {NAV.map((group) => {
        const items = group.items.filter((i) => g.can(i.permission));
        if (!items.length) return null;
        return (
          <div key={group.label}>
            <p className="px-3 pb-1.5 text-[0.8rem] font-semibold text-faint">{t(group.label)}</p>
            <ul className="space-y-0.5">
              {items.map((item) => (
                <li key={item.path}>
                  <NavLink
                    to={item.path === 'servers' ? '/servers' : `/g/${g.guildId}${item.path ? `/${item.path}` : ''}`}
                    end={item.path === ''}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      cx(
                        'group relative flex items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-1.5 text-[0.95rem] transition-colors',
                        isActive ? 'bg-gold-soft font-medium text-text' : 'text-muted hover:bg-raised hover:text-text',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && <span aria-hidden className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-full bg-gold" />}
                        <item.icon aria-hidden className={cx('size-[18px] shrink-0', isActive ? 'text-gold-ink' : 'text-faint group-hover:text-muted')} />
                        <span className="truncate">{t(item.label)}</span>
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function GuildSwitcher() {
  const g = useGuild();
  const { t } = useI18n();
  const navigate = useNavigate();
  const guilds = useQuery({ queryKey: ['guilds'], queryFn: () => get<GuildSummary[]>('/api/guilds'), staleTime: 60_000 });
  return (
    <DM.Root>
      <DM.Trigger className="flex min-w-0 items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 hover:bg-raised">
        {g.guild.icon ? <img src={g.guild.icon} alt="" className="size-7 rounded-lg" /> : <span className="flex size-7 items-center justify-center rounded-lg bg-raised font-display font-semibold">{g.guild.name[0]}</span>}
        <span className="max-w-[180px] truncate font-medium">{g.guild.name}</span>
        <span className="sr-only">{t('(switch server)')}</span>
        <ChevronDown aria-hidden className="size-4 text-faint" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content sideOffset={6} align="start" className="z-50 min-w-[240px] rounded-[var(--radius-control)] border border-line bg-surface p-1 shadow-panel">
          {(guilds.data ?? []).map((s) => (
            <DM.Item key={s.id} onSelect={() => navigate(`/g/${s.id}`)} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-raised">
              {s.icon ? <img src={s.icon} alt="" className="size-6 rounded-md" /> : <span className="flex size-6 items-center justify-center rounded-md bg-raised text-sm">{s.name[0]}</span>}
              <span className="truncate">{s.name}</span>
            </DM.Item>
          ))}
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Item onSelect={() => navigate('/servers')} className="cursor-pointer rounded-md px-2 py-1.5 text-muted outline-none data-[highlighted]:bg-raised">
            {t('All servers')}
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

function Notifications() {
  const live = useLive();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { guildId } = useParams();
  return (
    <Popover.Root onOpenChange={(open) => open && live.markRead()}>
      <Popover.Trigger className="relative inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-muted hover:bg-raised hover:text-text" aria-label={live.unread ? t('{n} new notifications', { n: live.unread }) : t('Notifications')}>
        <Bell aria-hidden className="size-[18px]" />
        {live.unread > 0 && <span className="num absolute top-1 right-1 min-w-4 rounded-full bg-gold px-1 text-[10px] leading-4 font-semibold text-on-gold">{live.unread > 9 ? '9+' : live.unread}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={8} align="end" className="z-50 w-[min(380px,calc(100vw-2rem))] rounded-[var(--radius-panel)] border border-line bg-surface shadow-panel">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-semibold">{t('Notifications')}</p>
            <span className="text-xs text-faint">{live.connected ? t('Live') : t('Reconnecting…')}</span>
          </div>
          <ul className="max-h-[60dvh] overflow-y-auto">
            {live.notifications.map((n) => (
              <li key={n.id} className="border-b border-line last:border-b-0">
                <button type="button" className="w-full px-4 py-3 text-left hover:bg-raised" onClick={() => n.link && guildId && navigate(`/g/${guildId}${n.link}`)}>
                  <p className={cx('font-medium', n.level === 'danger' && 'text-danger', n.level === 'warning' && 'text-warn')}>{n.title}</p>
                  {n.body && <p className="line-clamp-2 text-sm text-muted">{n.body}</p>}
                  <p className="mt-0.5 text-xs text-faint">{fmtRelative(n.at, locale)}</p>
                </button>
              </li>
            ))}
            {!live.notifications.length && <li className="px-4 py-8 text-center text-sm text-muted">{t('Nothing new. Security alerts and appeals appear here as they happen.')}</li>}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Preferences() {
  const { pref, setPref } = useTheme();
  const { lang, setLang, t } = useI18n();
  const themes: { value: ThemePref; label: string; icon: typeof Sun }[] = [
    { value: 'system', label: t('System'), icon: Monitor },
    { value: 'light', label: t('Light'), icon: Sun },
    { value: 'dark', label: t('Dark'), icon: Moon },
  ];
  const Current = themes.find((x) => x.value === pref)!.icon;
  return (
    <div className="flex items-center">
      <DM.Root>
        <DM.Trigger className="inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-muted hover:bg-raised hover:text-text" aria-label={t('Theme')}>
          <Current aria-hidden className="size-[18px]" />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content sideOffset={6} align="end" className="z-50 rounded-[var(--radius-control)] border border-line bg-surface p-1 shadow-panel">
            <DM.RadioGroup value={pref} onValueChange={(v) => setPref(v as ThemePref)}>
              {themes.map((th) => (
                <DM.RadioItem key={th.value} value={th.value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-raised data-[state=checked]:text-gold-ink">
                  <th.icon aria-hidden className="size-4" />
                  {th.label}
                </DM.RadioItem>
              ))}
            </DM.RadioGroup>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <button type="button" onClick={() => setLang(lang === 'en' ? 'tr' : 'en')} className="inline-flex h-9 items-center gap-1 rounded-[var(--radius-control)] px-2 text-sm font-semibold text-muted hover:bg-raised hover:text-text" title={lang === 'en' ? 'Türkçe' : 'English'}>
        <Languages aria-hidden className="size-4" />
        <span className="sr-only">{t('Language')}: </span>
        {lang.toUpperCase()}
      </button>
    </div>
  );
}

function UserMenu() {
  const { me, logout } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const { guildId } = useParams();
  if (!me) return null;
  return (
    <DM.Root>
      <DM.Trigger className="rounded-full" aria-label={t('Account')}>
        <Avatar src={avatarUrl(me.user)} name={me.user.globalName ?? me.user.username} className="size-8 rounded-full border border-line" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content sideOffset={6} align="end" className="z-50 min-w-[220px] rounded-[var(--radius-control)] border border-line bg-surface p-1 shadow-panel">
          <div className="px-2 py-1.5">
            <p className="font-medium">{me.user.globalName ?? me.user.username}</p>
            <p className="text-sm text-muted">@{me.user.username}</p>
          </div>
          <DM.Separator className="my-1 h-px bg-line" />
          {guildId && (
            <DM.Item onSelect={() => navigate(`/g/${guildId}/management/settings#sessions`)} className="cursor-pointer rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-raised">
              {t('Active sessions')}
            </DM.Item>
          )}
          <DM.Item onSelect={() => void logout(false)} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-raised">
            <LogOut aria-hidden className="size-4" />
            {t('Sign out')}
          </DM.Item>
          <DM.Item onSelect={() => void logout(true)} className="cursor-pointer rounded-md px-2 py-1.5 text-danger outline-none data-[highlighted]:bg-raised">
            {t('Sign out everywhere')}
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

interface SecurityOverview {
  level: 'normal' | 'elevated' | 'high';
  lockdown: { id: number; reason: string | null } | null;
  openIncidents: number;
}

/** The watch line: threat level, bot link and lockdown at a glance on every server page. */
function WatchLine() {
  const g = useGuild();
  const live = useLive();
  const { t } = useI18n();
  const sec = useQuery({ queryKey: guildKey(g.guildId, 'security', '/security/overview'), queryFn: () => get<SecurityOverview>(`${g.base}/security/overview`), enabled: g.can('security.view'), refetchInterval: 60_000 });
  const level = live.level[g.guildId] ?? sec.data?.level ?? 'normal';
  const steps = { normal: 1, elevated: 2, high: 3 }[level];
  const tone = { normal: 'bg-olive', elevated: 'bg-gold', high: 'bg-danger' }[level];
  const label = { normal: t('Watch: normal'), elevated: t('Watch: elevated'), high: t('Watch: high') }[level];
  const bot = live.bot;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-surface/60 px-4 py-2 text-sm sm:px-8">
      {g.can('security.view') && (
        <Link to={`/g/${g.guildId}/security`} className="flex items-center gap-2.5 rounded px-1 hover:bg-raised" aria-label={label}>
          <span className="flex gap-1" aria-hidden>
            {[1, 2, 3].map((i) => (
              <span key={i} className={cx('h-2 w-6 rounded-sm', i <= steps ? cx(tone, level !== 'normal' && 'watch-raised') : 'bg-line')} />
            ))}
          </span>
          <span className={cx('font-medium', level === 'high' ? 'text-danger' : level === 'elevated' ? 'text-gold-ink' : 'text-olive-ink')}>{label}</span>
        </Link>
      )}
      <span className="flex items-center gap-1.5 text-muted">
        <span aria-hidden className={cx('size-2 rounded-full', bot?.online ? 'bg-olive' : 'bg-danger')} />
        {bot?.online ? t('Bot online{ping}', { ping: bot.gatewayPing !== null ? ` · ${bot.gatewayPing} ms` : '' }) : t('Bot offline')}
      </span>
      {sec.data?.lockdown && (
        <Link to={`/g/${g.guildId}/security/lockdown`} className="flex items-center gap-1.5 font-semibold text-danger">
          <ShieldAlert aria-hidden className="size-4" />
          {t('Lockdown active')}
        </Link>
      )}
      {sec.data && sec.data.openIncidents > 0 && (
        <Link to={`/g/${g.guildId}/security/incidents`} className="text-warn hover:underline">
          {t('{n} open incident(s)', { n: sec.data.openIncidents })}
        </Link>
      )}
      {!live.connected && <span className="text-faint">{t('Live updates paused, reconnecting…')}</span>}
    </div>
  );
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const g = useGuild();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const items = useMemo(() => NAV.flatMap((grp) => grp.items.filter((i) => g.can(i.permission)).map((i) => ({ ...i, group: grp.label }))), [g]);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return items;
    return items.filter((i) => `${t(i.label)} ${i.label} ${i.keywords ?? ''} ${t(i.group)}`.toLowerCase().includes(s));
  }, [q, items, t]);
  useEffect(() => setActive(0), [q]);
  const go = (item: NavItem) => {
    onOpenChange(false);
    setQ('');
    navigate(item.path === 'servers' ? '/servers' : `/g/${g.guildId}${item.path ? `/${item.path}` : ''}`);
  };
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <RD.Content className="fixed top-[12dvh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-panel">
          <RD.Title className="sr-only">{t('Search')}</RD.Title>
          <RD.Description className="sr-only">{t('Jump to any page')}</RD.Description>
          <div className="flex items-center gap-2 border-b border-line px-4">
            <Search aria-hidden className="size-5 text-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((a) => Math.min(results.length - 1, a + 1));
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                }
                if (e.key === 'Enter' && results[active]) go(results[active]!);
              }}
              placeholder={t('Search pages and settings…')}
              className="h-12 flex-1 bg-transparent outline-none placeholder:text-faint"
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              aria-activedescendant={results[active] ? `pal-${active}` : undefined}
            />
          </div>
          <ul id="palette-list" role="listbox" className="max-h-[55dvh] overflow-y-auto p-1.5">
            {results.map((item, i) => (
              <li key={item.path} id={`pal-${i}`} role="option" aria-selected={i === active}>
                <button type="button" onMouseEnter={() => setActive(i)} onClick={() => go(item)} className={cx('flex w-full items-center gap-3 rounded-md px-3 py-2 text-left', i === active && 'bg-raised')}>
                  <item.icon aria-hidden className="size-[18px] text-faint" />
                  <span className="flex-1">{t(item.label)}</span>
                  <span className="text-xs text-faint">{t(item.group)}</span>
                </button>
              </li>
            ))}
            {!results.length && <li className="px-3 py-6 text-center text-sm text-muted">{t('No page matches “{q}”.', { q })}</li>}
          </ul>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

function ReauthPrompt() {
  const { reauthNeeded, dismissReauth, login } = useAuth();
  const { t } = useI18n();
  return (
    <Dialog
      open={reauthNeeded}
      onOpenChange={(v) => !v && dismissReauth()}
      title={t('Confirm it is you')}
      description={t('This action changes security-critical settings. Sign in with Discord again to continue; you will come back to this page.')}
      footer={
        <>
          <Button variant="ghost" onClick={dismissReauth}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => login(undefined, true)}>
            {t('Confirm with Discord')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted">{t('After confirming, repeat the action within 10 minutes.')}</p>
    </Dialog>
  );
}

function GuildFallback({ state, error }: { state: 'loading' | 'error'; error?: unknown }) {
  const { t } = useI18n();
  if (state === 'loading')
    return (
      <div className="p-8">
        <PageSkeleton />
      </div>
    );
  return (
    <div className="mx-auto max-w-lg p-8">
      <ErrorState error={error ?? new Error(t('This server is not available. The bot may not be in it, or you do not have access.'))} />
      <Link to="/servers" className="mt-4 inline-block text-gold-ink hover:underline">
        {t('Back to your servers')}
      </Link>
    </div>
  );
}

function RevokedWatcher() {
  const live = useLive();
  const g = useGuild();
  const navigate = useNavigate();
  useEffect(() => {
    if (live.revoked === g.guildId) navigate('/servers?revoked=1');
  }, [live.revoked, g.guildId, navigate]);
  return null;
}

export function GuildShell() {
  return (
    <GuildProvider fallback={(state, error) => <GuildFallback state={state} error={error} />}>
      <ShellLayout>
        <Outlet />
      </ShellLayout>
    </GuildProvider>
  );
}

function ShellLayout({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded bg-gold px-3 py-2 text-on-gold focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        {t('Skip to content')}
      </a>
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-line bg-surface lg:flex">
        <div className="flex h-16 items-center px-5">
          <Brand />
        </div>
        <div className="flex-1 overflow-y-auto pt-2">
          <SidebarNav />
        </div>
      </aside>
      <RD.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <RD.Portal>
          <RD.Overlay className="fixed inset-0 z-50 bg-black/50 lg:hidden" />
          <RD.Content className="fixed inset-y-0 left-0 z-50 flex w-[min(300px,85vw)] flex-col bg-surface lg:hidden">
            <RD.Title className="sr-only">{t('Navigation')}</RD.Title>
            <RD.Description className="sr-only">{t('Main navigation')}</RD.Description>
            <div className="flex h-16 items-center justify-between px-5">
              <Brand />
              <RD.Close className="rounded p-1 text-faint hover:text-text" aria-label={t('Close')}>
                <X className="size-5" />
              </RD.Close>
            </div>
            <div className="flex-1 overflow-y-auto">
              <SidebarNav onNavigate={() => setMobileOpen(false)} />
            </div>
          </RD.Content>
        </RD.Portal>
      </RD.Root>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-line bg-canvas/90 px-3 backdrop-blur sm:px-6">
          <button type="button" className="inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-muted hover:bg-raised lg:hidden" onClick={() => setMobileOpen(true)} aria-label={t('Open navigation')}>
            <Menu aria-hidden className="size-5" />
          </button>
          <GuildSwitcher />
          <button type="button" onClick={() => setPalette(true)} className="ml-auto hidden h-9 min-w-[240px] items-center gap-2 rounded-[var(--radius-control)] border border-line bg-sunken px-3 text-sm text-faint hover:border-line-strong md:flex">
            <Search aria-hidden className="size-4" />
            <span className="flex-1 text-left">{t('Search pages and settings…')}</span>
            <Kbd>Ctrl K</Kbd>
          </button>
          <div className="ml-auto flex items-center gap-1 md:ml-2">
            <button type="button" onClick={() => setPalette(true)} className="inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-muted hover:bg-raised md:hidden" aria-label={t('Search')}>
              <Search aria-hidden className="size-[18px]" />
            </button>
            <Notifications />
            <Preferences />
            <UserMenu />
          </div>
        </header>
        <WatchLine />
        <main id="main" className="w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-8 sm:py-8">
          {children}
        </main>
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <ReauthPrompt />
      <RevokedWatcher />
    </div>
  );
}

export function PublicFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between border-b border-line px-4 sm:px-8">
        <Brand />
        <div className="flex items-center gap-1">
          <Preferences />
          <UserMenu />
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-8">{children}</main>
      <ReauthPrompt />
    </div>
  );
}

