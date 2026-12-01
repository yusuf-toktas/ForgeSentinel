import type { DashboardPermission } from '@forge/shared';
import {
  Activity,
  BadgeCheck,
  Ban,
  Bot,
  CalendarClock,
  CalendarDays,
  ChartLine,
  DatabaseBackup,
  DoorOpen,
  FishSymbol,
  Flame,
  FolderOpen,
  GitBranch,
  Gift,
  Hammer,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  Lock,
  Radar,
  Scale,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Siren,
  SquarePen,
  SquareSlash,
  Tags,
  Ticket,
  TrendingUp,
  TriangleAlert,
  UserCheck,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  permission: DashboardPermission;
  /** Extra words the command palette matches. */
  keywords?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Menu structure from the specification. Paths are relative to /g/:guildId. */
export const NAV: NavGroup[] = [
  {
    label: 'General',
    items: [
      { path: '', label: 'Overview', icon: LayoutDashboard, permission: 'overview.view', keywords: 'home dashboard summary' },
      { path: 'servers', label: 'Server selector', icon: Server, permission: 'overview.view', keywords: 'switch guild' },
      { path: 'builder', label: 'Server builder', icon: Hammer, permission: 'builder.view', keywords: 'template channels roles setup' },
      { path: 'members', label: 'Members', icon: Users, permission: 'members.view', keywords: 'users people' },
      { path: 'roles', label: 'Roles & permissions', icon: KeyRound, permission: 'roles.view', keywords: 'access policy dashboard permissions' },
    ],
  },
  {
    label: 'Security',
    items: [
      { path: 'security', label: 'Security center', icon: ShieldCheck, permission: 'security.view', keywords: 'protection status' },
      { path: 'security/antiraid', label: 'Anti-raid', icon: Radar, permission: 'security.view', keywords: 'joins wave' },
      { path: 'security/antinuke', label: 'Anti-nuke', icon: Flame, permission: 'security.view', keywords: 'audit log mass delete' },
      { path: 'security/antiscam', label: 'Anti-scam', icon: FishSymbol, permission: 'security.view', keywords: 'phishing links nitro' },
      { path: 'security/automod', label: 'AutoMod', icon: Bot, permission: 'security.view', keywords: 'spam flood words caps' },
      { path: 'security/lockdown', label: 'Lockdown', icon: Lock, permission: 'security.view', keywords: 'emergency lock channels invites' },
      { path: 'security/incidents', label: 'Security incidents', icon: Siren, permission: 'incidents.view', keywords: 'alerts events history' },
    ],
  },
  {
    label: 'Moderation',
    items: [
      { path: 'moderation/cases', label: 'Cases', icon: FolderOpen, permission: 'moderation.view', keywords: 'punishments history ban kick timeout' },
      { path: 'moderation/warnings', label: 'Warnings', icon: TriangleAlert, permission: 'moderation.view', keywords: 'warn' },
      { path: 'moderation/bans', label: 'Bans', icon: Ban, permission: 'moderation.view', keywords: 'unban' },
      { path: 'moderation/appeals', label: 'Appeals', icon: Scale, permission: 'appeals.view', keywords: 'ban appeal review' },
      { path: 'moderation/moderators', label: 'Moderators', icon: UserCheck, permission: 'moderation.view', keywords: 'staff statistics' },
      { path: 'moderation/audit', label: 'Audit logs', icon: ScrollText, permission: 'auditlog.view', keywords: 'actions changes trail' },
    ],
  },
  {
    label: 'Community',
    items: [
      { path: 'community/welcome', label: 'Welcome & goodbye', icon: DoorOpen, permission: 'community.view', keywords: 'join leave card greeting' },
      { path: 'community/roles', label: 'Role selection', icon: Tags, permission: 'community.view', keywords: 'self roles reaction buttons panels auto roles' },
      { path: 'community/verification', label: 'Verification', icon: BadgeCheck, permission: 'community.view', keywords: 'captcha gate unverified quarantine' },
      { path: 'community/tickets', label: 'Tickets', icon: Ticket, permission: 'tickets.view', keywords: 'support transcripts' },
      { path: 'community/levels', label: 'Levels & XP', icon: TrendingUp, permission: 'community.view', keywords: 'leveling rank leaderboard rewards seasons birthdays polls' },
      { path: 'community/giveaways', label: 'Giveaways', icon: Gift, permission: 'community.view', keywords: 'raffle prize' },
      { path: 'community/events', label: 'Events', icon: CalendarDays, permission: 'community.view', keywords: 'scheduled events reminders' },
      { path: 'community/suggestions', label: 'Suggestions', icon: Lightbulb, permission: 'community.view', keywords: 'ideas feedback votes' },
    ],
  },
  {
    label: 'Automation',
    items: [
      { path: 'automation/embeds', label: 'Embed builder', icon: SquarePen, permission: 'embeds.manage', keywords: 'message templates' },
      { path: 'automation/commands', label: 'Custom commands', icon: SquareSlash, permission: 'commands.manage', keywords: 'slash text triggers' },
      { path: 'automation/scheduled', label: 'Scheduled messages', icon: CalendarClock, permission: 'scheduled.manage', keywords: 'recurring cron timer' },
      { path: 'automation/builder', label: 'Automation builder', icon: Workflow, permission: 'automation.manage', keywords: 'triggers actions rules' },
      { path: 'automation/integrations', label: 'Integrations', icon: GitBranch, permission: 'integrations.manage', keywords: 'github releases webhooks' },
    ],
  },
  {
    label: 'Management',
    items: [
      { path: 'management/analytics', label: 'Analytics', icon: ChartLine, permission: 'analytics.view', keywords: 'statistics charts growth csv' },
      { path: 'management/backups', label: 'Backup & restore', icon: DatabaseBackup, permission: 'backups.view', keywords: 'snapshot export restore' },
      { path: 'management/health', label: 'System health', icon: Activity, permission: 'system.view', keywords: 'status cpu memory latency jobs' },
      { path: 'management/settings', label: 'Settings', icon: Settings, permission: 'settings.manage', keywords: 'language timezone logging privacy sessions' },
    ],
  },
];
