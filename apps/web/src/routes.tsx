import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, useLocation } from 'react-router';
import { GuildShell } from './components/shell';
import { PageSkeleton, Spinner } from './components/ui';
import { useAuth } from './lib/auth';

/** Lazily load a named export so each area ships as its own chunk. */
function page<M>(load: () => Promise<M>, name: keyof M) {
  const C = lazy(() => load().then((m) => ({ default: m[name] as unknown as ComponentType })));
  return (
    <Suspense fallback={<PageSkeleton />}>
      <C />
    </Suspense>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading)
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  if (!me) return <Navigate to={`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

const pub = () => import('./pages/public');
const gen = () => import('./pages/general');
const bld = () => import('./pages/builder');
const sec = () => import('./pages/security');
const mod = () => import('./pages/moderation');
const com = () => import('./pages/community');
const tic = () => import('./pages/tickets');
const aut = () => import('./pages/automation');
const man = () => import('./pages/management');

export const router = createBrowserRouter([
  { path: '/login', element: page(pub, 'LoginPage') },
  { path: '/', element: <Navigate to="/servers" replace /> },
  {
    element: (
      <RequireAuth>
        <Outlet />
      </RequireAuth>
    ),
    children: [
      { path: '/servers', element: page(pub, 'ServersPage') },
      { path: '/appeal/:guildId', element: page(pub, 'AppealPage') },
      {
        path: '/g/:guildId',
        element: <GuildShell />,
        children: [
          { index: true, element: page(gen, 'OverviewPage') },
          { path: 'builder', element: page(bld, 'BuilderPage') },
          { path: 'members', element: page(gen, 'MembersPage') },
          { path: 'roles', element: page(gen, 'RolesPage') },
          { path: 'security', element: page(sec, 'SecurityCenterPage') },
          { path: 'security/antiraid', element: page(sec, 'AntiRaidPage') },
          { path: 'security/antinuke', element: page(sec, 'AntiNukePage') },
          { path: 'security/antiscam', element: page(sec, 'AntiScamPage') },
          { path: 'security/automod', element: page(sec, 'AutoModPage') },
          { path: 'security/lockdown', element: page(sec, 'LockdownPage') },
          { path: 'security/incidents', element: page(sec, 'IncidentsPage') },
          { path: 'security/incidents/:id', element: page(sec, 'IncidentPage') },
          { path: 'moderation/cases', element: page(mod, 'CasesPage') },
          { path: 'moderation/cases/:n', element: page(mod, 'CasePage') },
          { path: 'moderation/warnings', element: page(mod, 'WarningsPage') },
          { path: 'moderation/bans', element: page(mod, 'BansPage') },
          { path: 'moderation/appeals', element: page(mod, 'AppealsPage') },
          { path: 'moderation/moderators', element: page(mod, 'ModeratorsPage') },
          { path: 'moderation/audit', element: page(mod, 'AuditLogPage') },
          { path: 'community/welcome', element: page(com, 'WelcomePage') },
          { path: 'community/roles', element: page(com, 'RoleSelectionPage') },
          { path: 'community/verification', element: page(com, 'VerificationPage') },
          { path: 'community/tickets', element: page(tic, 'TicketsPage') },
          { path: 'community/tickets/:id', element: page(tic, 'TicketPage') },
          { path: 'community/levels', element: page(com, 'LevelsPage') },
          { path: 'community/giveaways', element: page(com, 'GiveawaysPage') },
          { path: 'community/events', element: page(com, 'EventsPage') },
          { path: 'community/suggestions', element: page(com, 'SuggestionsPage') },
          { path: 'automation/embeds', element: page(aut, 'EmbedsPage') },
          { path: 'automation/commands', element: page(aut, 'CommandsPage') },
          { path: 'automation/scheduled', element: page(aut, 'ScheduledPage') },
          { path: 'automation/builder', element: page(aut, 'AutomationsPage') },
          { path: 'automation/integrations', element: page(aut, 'IntegrationsPage') },
          { path: 'management/analytics', element: page(man, 'AnalyticsPage') },
          { path: 'management/backups', element: page(man, 'BackupsPage') },
          { path: 'management/health', element: page(man, 'HealthPage') },
          { path: 'management/settings', element: page(man, 'SettingsPage') },
          { path: '*', element: page(pub, 'NotFoundPage') },
        ],
      },
    ],
  },
  { path: '*', element: page(pub, 'NotFoundPage') },
]);
