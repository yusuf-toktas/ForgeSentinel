/**
 * Forge Sentinel dashboard / bot authorization keys. They are granted per guild to Discord role IDs
 * (see `accessConfigSchema`). The server enforces them on every endpoint and command; the UI only
 * uses them to hide controls.
 */
export const DASHBOARD_PERMISSIONS = [
  'overview.view',
  'members.view',
  'members.manage',
  'roles.view',
  'roles.manage',
  'builder.view',
  'builder.apply',
  'builder.destructive',
  'security.view',
  'security.manage',
  'security.critical',
  'lockdown.manage',
  'incidents.view',
  'incidents.manage',
  'moderation.view',
  'moderation.act',
  'moderation.manage',
  'appeals.view',
  'appeals.manage',
  'auditlog.view',
  'community.view',
  'community.manage',
  'suggestions.manage',
  'tickets.view',
  'tickets.manage',
  'tickets.transcripts',
  'tickets.config',
  'embeds.manage',
  'commands.manage',
  'scheduled.manage',
  'automation.manage',
  'integrations.manage',
  'analytics.view',
  'backups.view',
  'backups.manage',
  'backups.restore',
  'system.view',
  'system.manage',
  'settings.manage',
  'access.manage',
] as const;

export type DashboardPermission = (typeof DASHBOARD_PERMISSIONS)[number];

const ALL = [...DASHBOARD_PERMISSIONS];

/** Founder-only capabilities (system, critical security, restore, access policy). */
export const FOUNDER_ONLY: readonly DashboardPermission[] = [
  'access.manage',
  'backups.manage',
  'backups.restore',
  'security.critical',
  'builder.destructive',
  'system.manage',
];

export const PERMISSION_PRESETS = {
  founder: ALL,
  administrator: ALL.filter((p) => !FOUNDER_ONLY.includes(p)),
  developer: [
    'overview.view',
    'embeds.manage',
    'scheduled.manage',
    'integrations.manage',
    'suggestions.manage',
    'tickets.view',
    'community.view',
  ],
  moderator: [
    'overview.view',
    'members.view',
    'members.manage',
    'roles.view',
    'moderation.view',
    'moderation.act',
    'appeals.view',
    'appeals.manage',
    'auditlog.view',
    'tickets.view',
    'tickets.manage',
    'tickets.transcripts',
    'incidents.view',
    'incidents.manage',
    'security.view',
    'suggestions.manage',
    'community.view',
  ],
} satisfies Record<string, DashboardPermission[]>;

export type PermissionPreset = keyof typeof PERMISSION_PRESETS;
export const BINDABLE_PRESETS = ['administrator', 'developer', 'moderator', 'custom'] as const;
export type BindablePreset = (typeof BINDABLE_PRESETS)[number];

export function hasPermission(granted: readonly string[], required: DashboardPermission): boolean {
  return granted.includes(required);
}

/** Which permission is needed to view each dashboard section (used by the UI's navigation). */
export const SECTION_PERMISSIONS: Record<string, DashboardPermission> = {
  overview: 'overview.view',
  builder: 'builder.view',
  members: 'members.view',
  roles: 'roles.view',
  security: 'security.view',
  antiraid: 'security.view',
  antinuke: 'security.view',
  antiscam: 'security.view',
  automod: 'security.view',
  lockdown: 'security.view',
  incidents: 'incidents.view',
  cases: 'moderation.view',
  warnings: 'moderation.view',
  bans: 'moderation.view',
  appeals: 'appeals.view',
  moderators: 'moderation.view',
  auditlog: 'auditlog.view',
  welcome: 'community.view',
  roleselection: 'community.view',
  verification: 'community.view',
  tickets: 'tickets.view',
  levels: 'community.view',
  giveaways: 'community.view',
  events: 'community.view',
  suggestions: 'community.view',
  embeds: 'embeds.manage',
  commands: 'commands.manage',
  scheduled: 'scheduled.manage',
  automation: 'automation.manage',
  integrations: 'integrations.manage',
  analytics: 'analytics.view',
  backups: 'backups.view',
  health: 'system.view',
  settings: 'settings.manage',
};
