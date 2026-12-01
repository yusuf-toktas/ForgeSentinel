import type { BotStatus, DashboardPermission, LiveEventName, LiveNotification, WsClientMessage, WsServerMessage } from '@forge/shared';
import type { Client } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { Config } from '../config';
import type { EventBus } from '../core/events';
import type { PermissionService } from '../core/permissions';
import type { Logger } from '../logger';
import { checkOrigin, SESSION_COOKIE } from './guards';
import type { SessionService } from './sessions';

interface LiveClient {
  socket: WebSocket;
  token: string;
  userId: string;
  guilds: Map<string, Set<DashboardPermission>>;
  alive: boolean;
}

/** Which permission a subscriber needs to receive each live event. */
const EVENT_PERMISSION: Record<LiveEventName, DashboardPermission> = {
  'case.created': 'moderation.view',
  'case.updated': 'moderation.view',
  'incident.created': 'incidents.view',
  'incident.updated': 'incidents.view',
  'lockdown.changed': 'security.view',
  'security.level': 'security.view',
  'builder.progress': 'builder.view',
  'builder.finished': 'builder.view',
  'ticket.updated': 'tickets.view',
  'appeal.updated': 'appeals.view',
  'config.updated': 'overview.view',
  'member.joined': 'members.view',
  'member.left': 'members.view',
  'backup.finished': 'backups.view',
  'permissions.changed': 'overview.view',
  notification: 'overview.view',
};

const MAX_SOCKETS_PER_USER = 8;
const MAX_SUBSCRIPTIONS = 20;

/**
 * Real-time updates for the dashboard. Authenticated by the session cookie with an Origin check
 * (prevents cross-site WebSocket hijacking); every event is filtered by the subscriber's current
 * permissions in that guild, and access is re-checked when Discord roles change.
 */
export class LiveHub {
  private clients = new Set<LiveClient>();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      config: Config;
      log: Logger;
      client: Client;
      sessions: SessionService;
      permissions: PermissionService;
      events: EventBus;
      startedAt: Date;
    },
  ) {
    const e = deps.events;
    e.on('case.created', (p) => this.publish(p.guildId, 'case.created', p));
    e.on('case.updated', (p) => this.publish(p.guildId, 'case.updated', p));
    e.on('incident.created', (p) => this.publish(p.guildId, 'incident.created', p));
    e.on('incident.updated', (p) => this.publish(p.guildId, 'incident.updated', p));
    e.on('lockdown.changed', (p) => this.publish(p.guildId, 'lockdown.changed', p));
    e.on('security.level', (p) => this.publish(p.guildId, 'security.level', p));
    e.on('builder.progress', (p) => this.publish(p.guildId, 'builder.progress', p));
    e.on('builder.finished', (p) => this.publish(p.guildId, 'builder.finished', p));
    e.on('ticket.updated', (p) => this.publish(p.guildId, 'ticket.updated', p));
    e.on('appeal.updated', (p) => this.publish(p.guildId, 'appeal.updated', p));
    e.on('config.updated', (p) => this.publish(p.guildId, 'config.updated', p));
    e.on('member.joined', (p) => this.publish(p.guildId, 'member.joined', p));
    e.on('member.left', (p) => this.publish(p.guildId, 'member.left', p));
    e.on('backup.finished', (p) => this.publish(p.guildId, 'backup.finished', p));
    e.on('notification', (p) => this.publish(p.guildId, 'notification', p.notification));
    e.on('permissions.changed', (p) => void this.recheck(p.guildId, p.userId));
  }

  botStatus(): BotStatus {
    const c = this.deps.client;
    return {
      online: c.isReady(),
      gatewayPing: c.isReady() && c.ws.ping >= 0 ? Math.round(c.ws.ping) : null,
      guilds: c.guilds.cache.size,
      uptimeSeconds: Math.round((Date.now() - this.deps.startedAt.getTime()) / 1000),
      readyAt: c.readyAt?.toISOString() ?? null,
    };
  }

  get connectionCount(): number {
    return this.clients.size;
  }

  register(app: FastifyInstance): void {
    const { config, sessions } = this.deps;
    app.get(
      '/api/ws',
      {
        websocket: true,
        preValidation: async (req) => {
          checkOrigin(req, config.publicUrl.origin);
          const session = await sessions.get(req.cookies[SESSION_COOKIE]);
          if (!session) throw Object.assign(new Error('Unauthenticated'), { statusCode: 401 });
          const open = [...this.clients].filter((c) => c.userId === session.userId).length;
          if (open >= MAX_SOCKETS_PER_USER) throw Object.assign(new Error('Too many connections'), { statusCode: 429 });
          req.session = session;
        },
      },
      (socket, req) => {
        const client: LiveClient = { socket, token: req.cookies[SESSION_COOKIE]!, userId: req.session!.userId, guilds: new Map(), alive: true };
        this.clients.add(client);
        this.send(client, { type: 'hello', bot: this.botStatus() });
        socket.on('pong', () => (client.alive = true));
        socket.on('close', () => this.clients.delete(client));
        socket.on('message', (raw) => void this.onMessage(client, raw.toString()).catch((err) => this.deps.log.warn({ err }, 'WS message failed')));
      },
    );
    this.heartbeat = setInterval(() => void this.tick(), 30_000);
    this.heartbeat.unref();
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of this.clients) c.socket.close(1001, 'Server shutting down');
    this.clients.clear();
  }

  private async tick(): Promise<void> {
    const status = this.botStatus();
    for (const c of this.clients) {
      if (!c.alive) {
        c.socket.terminate();
        this.clients.delete(c);
        continue;
      }
      c.alive = false;
      c.socket.ping();
      // Revoked or expired sessions lose their socket.
      if (!(await this.deps.sessions.get(c.token))) {
        c.socket.close(4401, 'Session ended');
        this.clients.delete(c);
        continue;
      }
      this.send(c, { type: 'bot_status', bot: status });
    }
  }

  private async onMessage(client: LiveClient, raw: string): Promise<void> {
    if (raw.length > 2048) return;
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'ping') return this.send(client, { type: 'pong' });
    if (msg.type === 'unsubscribe') {
      client.guilds.delete(msg.guildId);
      return;
    }
    if (msg.type === 'subscribe' && typeof msg.guildId === 'string' && /^\d{15,21}$/.test(msg.guildId)) {
      if (client.guilds.size >= MAX_SUBSCRIPTIONS) return this.send(client, { type: 'error', message: 'Too many subscriptions' });
      const perms = await this.permissionsFor(msg.guildId, client.userId);
      if (!perms) return this.send(client, { type: 'error', message: 'No access', guildId: msg.guildId });
      client.guilds.set(msg.guildId, perms);
      this.send(client, { type: 'subscribed', guildId: msg.guildId });
    }
  }

  private async permissionsFor(guildId: string, userId: string): Promise<Set<DashboardPermission> | null> {
    const guild = this.deps.client.guilds.cache.get(guildId);
    if (!guild) return null;
    const member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
    if (!member) return null;
    const perms = await this.deps.permissions.resolve(member);
    return perms.size ? perms : null;
  }

  private async recheck(guildId: string, userId: string): Promise<void> {
    for (const c of this.clients) {
      if (c.userId !== userId || !c.guilds.has(guildId)) continue;
      const perms = await this.permissionsFor(guildId, userId);
      if (!perms) {
        c.guilds.delete(guildId);
        this.send(c, { type: 'access_revoked', guildId });
      } else {
        c.guilds.set(guildId, perms);
        this.send(c, { type: 'event', guildId, event: 'permissions.changed', data: { permissions: [...perms] }, at: new Date().toISOString() });
      }
    }
  }

  publish(guildId: string, event: LiveEventName, data: unknown, permission: DashboardPermission = EVENT_PERMISSION[event]): void {
    const at = new Date().toISOString();
    for (const c of this.clients) {
      if (c.guilds.get(guildId)?.has(permission)) this.send(c, { type: 'event', guildId, event, data, at });
    }
  }

  /** Toast/notification-center entry for subscribers holding `permission`. */
  notify(guildId: string, notification: Omit<LiveNotification, 'id' | 'at'>, permission: DashboardPermission): void {
    const full: LiveNotification = { ...notification, id: Math.random().toString(36).slice(2), at: new Date().toISOString() };
    this.publish(guildId, 'notification', full, permission);
  }

  private send(client: LiveClient, msg: WsServerMessage): void {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(msg));
  }
}
