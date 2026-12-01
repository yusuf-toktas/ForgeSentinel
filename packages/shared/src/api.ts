import type { DashboardPermission } from './permissions';
import type { DiscordPermissionName } from './discord';

/** Shapes returned by the HTTP API and sent over the WebSocket (server and dashboard share them). */

export interface ApiUser {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
}

export interface MeResponse {
  user: ApiUser;
  csrfToken: string;
  /** ISO time of the last Discord (re-)authentication; sensitive actions need it to be recent. */
  authenticatedAt: string;
  sessionId: string;
  /** Invite URL for adding the bot, when the client ID is configured. */
  inviteUrl: string | null;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  issues?: { path: string; message: string }[];
  /** Set when the action needs a fresh Discord login (re-authentication). */
  reauth?: boolean;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface GuildSummary {
  id: string;
  name: string;
  icon: string | null;
  memberCount: number;
  isOwner: boolean;
  permissions: DashboardPermission[];
}

export interface GuildChannelDTO {
  id: string;
  name: string;
  type: number;
  parentId: string | null;
  position: number;
}

export interface GuildRoleDTO {
  id: string;
  name: string;
  color: number;
  position: number;
  managed: boolean;
  hoist: boolean;
  mentionable: boolean;
  permissions: string;
  dangerous: boolean;
  /** Below the bot's highest role, not managed and not @everyone. */
  botCanManage: boolean;
  memberCount: number;
}

export interface GuildContext {
  guild: {
    id: string;
    name: string;
    icon: string | null;
    ownerId: string;
    memberCount: number;
    features: string[];
    verificationLevel: number;
    preferredLocale: string;
  };
  me: {
    isOwner: boolean;
    permissions: DashboardPermission[];
    discordPermissions: string;
    highestRolePosition: number;
  };
  bot: {
    userId: string;
    permissions: string;
    highestRolePosition: number;
    missingPermissions: DiscordPermissionName[];
  };
  channels: GuildChannelDTO[];
  roles: GuildRoleDTO[];
}

export interface BotStatus {
  online: boolean;
  gatewayPing: number | null;
  guilds: number;
  uptimeSeconds: number;
  readyAt: string | null;
}

export type NotificationLevel = 'info' | 'success' | 'warning' | 'danger';
export interface LiveNotification {
  id: string;
  level: NotificationLevel;
  title: string;
  body?: string;
  link?: string;
  at: string;
}

export type LiveEventName =
  | 'case.created'
  | 'case.updated'
  | 'incident.created'
  | 'incident.updated'
  | 'lockdown.changed'
  | 'security.level'
  | 'builder.progress'
  | 'builder.finished'
  | 'ticket.updated'
  | 'appeal.updated'
  | 'config.updated'
  | 'member.joined'
  | 'member.left'
  | 'backup.finished'
  | 'permissions.changed'
  | 'notification';

export type WsClientMessage =
  | { type: 'subscribe'; guildId: string }
  | { type: 'unsubscribe'; guildId: string }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'hello'; bot: BotStatus }
  | { type: 'subscribed'; guildId: string }
  | { type: 'error'; message: string; guildId?: string }
  | { type: 'access_revoked'; guildId: string }
  | { type: 'bot_status'; bot: BotStatus }
  | { type: 'event'; guildId: string; event: LiveEventName; data: unknown; at: string }
  | { type: 'pong' };

export interface CaseDTO {
  id: number;
  caseNumber: number;
  type: string;
  targetId: string;
  targetTag: string;
  moderatorId: string;
  moderatorTag: string;
  reason: string | null;
  durationSeconds: number | null;
  expiresAt: string | null;
  status: string;
  source: string;
  error: string | null;
  createdAt: string;
  evidence?: EvidenceDTO[];
}

export interface EvidenceDTO {
  id: number;
  kind: 'file' | 'url';
  filename: string | null;
  url: string | null;
  mime: string | null;
  size: number | null;
  addedBy: string;
  createdAt: string;
}

export interface IncidentDTO {
  id: number;
  kind: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'acknowledged' | 'resolved' | 'false_positive';
  title: string;
  summary: string;
  actorId: string | null;
  observeOnly: boolean;
  details: Record<string, unknown>;
  actions: { action: string; target?: string; ok: boolean; error?: string; at: string }[];
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}
