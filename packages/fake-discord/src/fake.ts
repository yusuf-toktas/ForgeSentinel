import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseMultipart } from './multipart';
import {
  ALL_PERMISSIONS,
  P,
  channelPermissions,
  highestRolePosition,
  makeUser,
  memberPermissions,
  snowflake,
  type AuditEntry,
  type FakeChannel,
  type FakeGuild,
  type FakeMember,
  type FakeMessage,
  type FakeRole,
  type FakeUser,
  type Overwrite,
} from './state';

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    message: string,
    readonly errors?: unknown,
  ) {
    super(message);
  }
}
const E = {
  unknownChannel: () => new ApiError(404, 10003, 'Unknown Channel'),
  unknownGuild: () => new ApiError(404, 10004, 'Unknown Guild'),
  unknownMember: () => new ApiError(404, 10007, 'Unknown Member'),
  unknownMessage: () => new ApiError(404, 10008, 'Unknown Message'),
  unknownRole: () => new ApiError(404, 10011, 'Unknown Role'),
  unknownUser: () => new ApiError(404, 10013, 'Unknown User'),
  unknownBan: () => new ApiError(404, 10026, 'Unknown Ban'),
  unknownInvite: () => new ApiError(404, 10006, 'Unknown Invite'),
  missingPermissions: (why: string) => new ApiError(403, 50013, `Missing Permissions (${why})`),
  invalid: (why: string) => new ApiError(400, 50035, `Invalid Form Body: ${why}`),
};

const AUDIT = {
  GUILD_UPDATE: 1,
  CHANNEL_CREATE: 10,
  CHANNEL_UPDATE: 11,
  CHANNEL_DELETE: 12,
  CHANNEL_OVERWRITE_CREATE: 13,
  CHANNEL_OVERWRITE_UPDATE: 14,
  CHANNEL_OVERWRITE_DELETE: 15,
  MEMBER_KICK: 20,
  MEMBER_BAN_ADD: 22,
  MEMBER_BAN_REMOVE: 23,
  MEMBER_UPDATE: 24,
  MEMBER_ROLE_UPDATE: 25,
  BOT_ADD: 28,
  ROLE_CREATE: 30,
  ROLE_UPDATE: 31,
  ROLE_DELETE: 32,
  WEBHOOK_CREATE: 50,
} as const;

type Handler = (c: Ctx) => unknown | Promise<unknown>;
interface Ctx {
  params: string[];
  query: URLSearchParams;
  body: any;
  files: { name: string; filename: string; size: number; data: Buffer }[];
  reason: string | null;
  auth: string | null;
  req: IncomingMessage;
  res: ServerResponse;
}

export interface RouteLimit {
  method: string;
  match: RegExp;
  limit: number;
  windowMs: number;
}

export interface RecordedInteraction {
  id: string;
  token: string;
  responses: { type: number; data?: any }[];
  edits: any[];
  followups: any[];
}

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

/**
 * FakeDiscord: an in-memory simulator of the Discord REST API (v10), Gateway and OAuth2 used by
 * tests and the local sandbox. It validates payloads and enforces the permission and hierarchy
 * rules Forge Sentinel depends on. It is a model, not Discord: behaviour must still be verified on
 * a real server (see docs/MANUAL_ACCEPTANCE.md).
 */
export class FakeDiscord {
  readonly users = new Map<string, FakeUser>();
  readonly guilds = new Map<string, FakeGuild>();
  readonly dmChannels = new Map<string, FakeChannel>();
  readonly messages = new Map<string, Map<string, FakeMessage>>();
  readonly interactions = new Map<string, RecordedInteraction>();
  readonly globalCommands: any[] = [];
  readonly guildCommands = new Map<string, any[]>();
  readonly requestLog: { method: string; path: string; status: number; at: number }[] = [];
  readonly dms: { userId: string; message: FakeMessage }[] = [];
  routeLimits: RouteLimit[] = [];
  private buckets = new Map<string, number[]>();

  readonly bot: FakeUser;
  readonly applicationId: string;
  readonly token: string;
  readonly clientSecret = 'fake-client-secret-0123456789';
  /** The user who is "logged into Discord" in the browser for the OAuth flow. */
  oauthUser: FakeUser | null = null;
  oauthDeny = false;
  private oauthCodes = new Map<string, { user: FakeUser; challenge?: string; redirect: string }>();
  private oauthTokens = new Map<string, { user: FakeUser; revoked: boolean }>();

  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private sockets = new Set<WebSocket>();
  private seq = 0;
  private routes: [string, RegExp, Handler][] = [];
  port = 0;

  constructor(opts: { botName?: string } = {}) {
    this.bot = makeUser({ username: opts.botName ?? 'Forge Sentinel', bot: true });
    this.users.set(this.bot.id, this.bot);
    this.applicationId = this.bot.id;
    this.token = `${Buffer.from(this.bot.id).toString('base64')}.fake.${randomBytes(20).toString('base64url')}`;
    this.defineRoutes();
  }

  get apiBase(): string {
    return `http://127.0.0.1:${this.port}/api`;
  }
  get cdnBase(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  get authorizeUrl(): string {
    return `http://127.0.0.1:${this.port}/oauth2/authorize`;
  }

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/gateway')) return socket.destroy();
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws));
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.terminate();
    this.wss?.close();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  // ── Seeding helpers ─────────────────────────────────────────────────────────────────────
  createUser(username: string, extra: Partial<FakeUser> & { createdAt?: number } = {}): FakeUser {
    const id = extra.id ?? snowflake(extra.createdAt);
    const user = makeUser({ ...extra, id, username });
    this.users.set(user.id, user);
    return user;
  }

  createGuild(name: string, owner: FakeUser, opts: { everyonePermissions?: bigint; features?: string[] } = {}): FakeGuild {
    const id = snowflake();
    const everyone: FakeRole = this.role(id, '@everyone', 0, opts.everyonePermissions ?? (P.ViewChannel | P.SendMessages | P.ReadMessageHistory | P.AddReactions | P.CreateInstantInvite | P.Connect | P.EmbedLinks | P.AttachFiles));
    const guild: FakeGuild = {
      id,
      name,
      icon: null,
      owner_id: owner.id,
      description: null,
      features: opts.features ?? [],
      verification_level: 0,
      default_message_notifications: 0,
      explicit_content_filter: 0,
      system_channel_id: null,
      system_channel_flags: 0,
      rules_channel_id: null,
      public_updates_channel_id: null,
      preferred_locale: 'en-US',
      roles: new Map([[id, everyone]]),
      channels: new Map(),
      members: new Map(),
      bans: new Map(),
      invites: new Map(),
      incidents_data: null,
      onboarding: { guild_id: id, prompts: [], default_channel_ids: [], enabled: false, mode: 0 },
      welcome_screen: { description: null, welcome_channels: [] },
      automod: new Map(),
      scheduledEvents: new Map(),
      audit: [],
      webhooks: new Map(),
    };
    this.guilds.set(id, guild);
    this.addMember(id, owner.id, { silent: true });
    return guild;
  }

  private role(id: string, name: string, position: number, permissions: bigint, extra: Partial<FakeRole> = {}): FakeRole {
    const role = { id, name, color: 0, hoist: false, icon: null, unicode_emoji: null, position, permissions: permissions.toString(), managed: false, mentionable: false, flags: 0, ...extra };
    // Newer API versions send gradient colours; keep both shapes in sync.
    Object.defineProperty(role, 'colors', { enumerable: true, get: () => ({ primary_color: role.color, secondary_color: null, tertiary_color: null }) });
    return role;
  }

  addRole(guildId: string, name: string, permissions = 0n, extra: Partial<FakeRole> = {}): FakeRole {
    const guild = this.guild(guildId);
    const position = Math.max(...[...guild.roles.values()].map((r) => r.position)) + 1;
    const role = this.role(snowflake(), name, extra.position ?? position, permissions, extra);
    guild.roles.set(role.id, role);
    if (this.connected) this.dispatch('GUILD_ROLE_CREATE', { guild_id: guildId, role });
    return role;
  }

  /** Install the bot with a managed role holding `permissions` at the top of the hierarchy. */
  addBot(guildId: string, permissions: bigint, opts: { position?: number } = {}): FakeRole {
    const role = this.addRole(guildId, this.bot.username, permissions, { managed: true, tags: { bot_id: this.bot.id }, ...(opts.position ? { position: opts.position } : {}) });
    this.addMember(guildId, this.bot.id, { roles: [role.id], silent: true });
    return role;
  }

  addMember(guildId: string, userId: string, opts: { roles?: string[]; joinedAt?: number; pending?: boolean; silent?: boolean; inviteCode?: string } = {}): FakeMember {
    const guild = this.guild(guildId);
    const member: FakeMember = { user_id: userId, nick: null, roles: opts.roles ?? [], joined_at: new Date(opts.joinedAt ?? Date.now()).toISOString(), communication_disabled_until: null, pending: opts.pending ?? false, flags: 0 };
    guild.members.set(userId, member);
    if (opts.inviteCode) {
      const inv = guild.invites.get(opts.inviteCode);
      if (inv) inv.uses++;
    }
    if (!opts.silent && this.connected) this.dispatch('GUILD_MEMBER_ADD', { ...this.memberJson(guild, member), guild_id: guildId });
    return member;
  }

  addChannel(guildId: string, name: string, type = 0, extra: Partial<FakeChannel> = {}): FakeChannel {
    const guild = this.guild(guildId);
    const channel: FakeChannel = { id: snowflake(), type, guild_id: guildId, name, position: guild.channels.size, parent_id: null, permission_overwrites: [], topic: null, nsfw: false, rate_limit_per_user: 0, ...extra };
    guild.channels.set(channel.id, channel);
    if (this.connected) this.dispatch('CHANNEL_CREATE', channel);
    return channel;
  }

  createInvite(guildId: string, channelId: string, inviterId: string | null = null): string {
    const code = randomBytes(5).toString('base64url');
    this.guild(guildId).invites.set(code, { code, channel_id: channelId, uses: 0, max_uses: 0, inviter_id: inviterId, created_at: new Date().toISOString() });
    return code;
  }

  // ── Event injection (simulating other users) ────────────────────────────────────────────
  join(guildId: string, user: FakeUser, opts: { inviteCode?: string; pending?: boolean } = {}): FakeMember {
    this.users.set(user.id, user);
    return this.addMember(guildId, user.id, { ...opts, silent: false });
  }

  leave(guildId: string, userId: string): void {
    const guild = this.guild(guildId);
    guild.members.delete(userId);
    this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: guildId, user: this.users.get(userId) });
  }

  postMessage(channelId: string, authorId: string, content: string, extra: Partial<FakeMessage> = {}): FakeMessage {
    const channel = this.channel(channelId);
    const author = this.users.get(authorId) ?? E.unknownUser();
    if (author instanceof ApiError) throw author;
    const mentions = [...content.matchAll(/<@!?(\d+)>/g)].map((m) => this.users.get(m[1]!)).filter(Boolean) as FakeUser[];
    const mention_roles = [...content.matchAll(/<@&(\d+)>/g)].map((m) => m[1]!);
    const msg = this.storeMessage(channel, author, { content, mentions, mention_roles, ...extra });
    this.dispatch('MESSAGE_CREATE', this.messageJson(msg));
    return msg;
  }

  /** Mutation performed by another member (anti-nuke simulations): emits the audit log entry. */
  /** A member edits their own message (gateway MESSAGE_UPDATE, as Discord sends it). */
  editMessage(channelId: string, messageId: string, content: string): FakeMessage {
    const msg = this.messages.get(channelId)?.get(messageId);
    if (!msg) throw E.unknownMessage();
    msg.content = content;
    msg.edited_timestamp = new Date().toISOString();
    this.dispatch('MESSAGE_UPDATE', msg);
    return msg;
  }

  /** A member deletes their own message (gateway MESSAGE_DELETE; Discord writes no audit entry). */
  deleteMessage(channelId: string, messageId: string): void {
    const ch = this.channel(channelId);
    if (!this.messages.get(channelId)?.delete(messageId)) throw E.unknownMessage();
    this.dispatch('MESSAGE_DELETE', { id: messageId, channel_id: channelId, guild_id: ch.guild_id });
  }

  actAs(executorId: string) {
    return {
      deleteChannel: (guildId: string, channelId: string) => {
        const guild = this.guild(guildId);
        const ch = guild.channels.get(channelId);
        if (!ch) throw E.unknownChannel();
        guild.channels.delete(channelId);
        this.dispatch('CHANNEL_DELETE', ch);
        this.audit(guild, { action_type: AUDIT.CHANNEL_DELETE, user_id: executorId, target_id: channelId, changes: [{ key: 'name', old_value: ch.name }, { key: 'type', old_value: ch.type }] });
      },
      deleteRole: (guildId: string, roleId: string) => {
        const guild = this.guild(guildId);
        const role = guild.roles.get(roleId);
        if (!role) throw E.unknownRole();
        guild.roles.delete(roleId);
        for (const m of guild.members.values()) m.roles = m.roles.filter((r) => r !== roleId);
        this.dispatch('GUILD_ROLE_DELETE', { guild_id: guildId, role_id: roleId });
        this.audit(guild, { action_type: AUDIT.ROLE_DELETE, user_id: executorId, target_id: roleId, changes: [{ key: 'name', old_value: role.name }, { key: 'permissions', old_value: role.permissions }] });
      },
      addRoleToMember: (guildId: string, userId: string, roleId: string) => {
        const guild = this.guild(guildId);
        const member = guild.members.get(userId);
        const role = guild.roles.get(roleId);
        if (!member || !role) throw E.unknownMember();
        if (!member.roles.includes(roleId)) member.roles.push(roleId);
        this.dispatch('GUILD_MEMBER_UPDATE', { ...this.memberJson(guild, member), guild_id: guildId });
        this.audit(guild, { action_type: AUDIT.MEMBER_ROLE_UPDATE, user_id: executorId, target_id: userId, changes: [{ key: '$add', new_value: [{ id: roleId, name: role.name }] }] });
      },
      updateRolePermissions: (guildId: string, roleId: string, permissions: bigint) => {
        const guild = this.guild(guildId);
        const role = guild.roles.get(roleId);
        if (!role) throw E.unknownRole();
        const old = role.permissions;
        role.permissions = permissions.toString();
        this.dispatch('GUILD_ROLE_UPDATE', { guild_id: guildId, role });
        this.audit(guild, { action_type: AUDIT.ROLE_UPDATE, user_id: executorId, target_id: roleId, changes: [{ key: 'permissions', old_value: old, new_value: role.permissions }] });
      },
      ban: (guildId: string, userId: string) => {
        const guild = this.guild(guildId);
        const user = this.users.get(userId)!;
        guild.members.delete(userId);
        guild.bans.set(userId, { user, reason: null });
        this.dispatch('GUILD_BAN_ADD', { guild_id: guildId, user });
        this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: guildId, user });
        this.audit(guild, { action_type: AUDIT.MEMBER_BAN_ADD, user_id: executorId, target_id: userId });
      },
      addBot: (guildId: string, botUser: FakeUser) => {
        const guild = this.guild(guildId);
        this.users.set(botUser.id, botUser);
        this.addMember(guildId, botUser.id, { silent: false });
        this.audit(guild, { action_type: AUDIT.BOT_ADD, user_id: executorId, target_id: botUser.id });
      },
    };
  }

  private interactionBase(guildId: string, channelId: string, userId: string) {
    const guild = this.guild(guildId);
    const member = guild.members.get(userId);
    if (!member) throw E.unknownMember();
    const id = snowflake();
    const token = randomBytes(24).toString('base64url');
    this.interactions.set(id, { id, token, responses: [], edits: [], followups: [] });
    return {
      id,
      token,
      application_id: this.applicationId,
      guild_id: guildId,
      channel_id: channelId,
      channel: { id: channelId, type: this.channel(channelId).type },
      member: { ...this.memberJson(guild, member), permissions: memberPermissions(guild, userId).toString() },
      app_permissions: memberPermissions(guild, this.bot.id).toString(),
      locale: 'en-US',
      guild_locale: 'en-US',
      entitlements: [],
      authorizing_integration_owners: { '0': guildId },
      context: 0,
      version: 1,
    };
  }

  slash(guildId: string, channelId: string, userId: string, name: string, options: any[] = [], locale = 'en-US'): string {
    const base = this.interactionBase(guildId, channelId, userId);
    const cmd = this.globalCommands.find((c) => c.name === name) ?? this.guildCommands.get(guildId)?.find((c) => c.name === name);
    this.dispatch('INTERACTION_CREATE', { ...base, locale, type: 2, data: { id: cmd?.id ?? snowflake(), name, type: 1, options, guild_id: guildId, resolved: this.resolveOptions(guildId, options) } });
    return base.id;
  }

  /** Discord sends resolved objects for user/role/channel options; build them like Discord does. */
  private resolveOptions(guildId: string, options: any[]) {
    const guild = this.guild(guildId);
    const resolved: { users: Record<string, unknown>; members: Record<string, unknown>; roles: Record<string, unknown>; channels: Record<string, unknown> } = { users: {}, members: {}, roles: {}, channels: {} };
    const walk = (opts: any[]) => {
      for (const o of opts) {
        if (o.options) walk(o.options);
        if (o.type === 6 || o.type === 9) {
          const user = this.users.get(o.value);
          if (user) resolved.users[o.value] = user;
          const member = guild.members.get(o.value);
          if (member) {
            const { user: _u, ...rest } = this.memberJson(guild, member);
            resolved.members[o.value] = { ...rest, permissions: memberPermissions(guild, o.value).toString() };
          }
        }
        if (o.type === 8 || o.type === 9) {
          const role = guild.roles.get(o.value);
          if (role) resolved.roles[o.value] = role;
        }
        if (o.type === 7) {
          const ch = guild.channels.get(o.value);
          if (ch) resolved.channels[o.value] = { id: ch.id, name: ch.name, type: ch.type, parent_id: ch.parent_id, permissions: channelPermissions(guild, ch, this.bot.id).toString() };
        }
      }
    };
    walk(options);
    return resolved;
  }

  click(guildId: string, channelId: string, userId: string, messageId: string, customId: string, values?: string[]): string {
    const base = this.interactionBase(guildId, channelId, userId);
    // Ephemeral messages are not stored in the channel; Discord still sends a message object.
    const msg = this.messages.get(channelId)?.get(messageId) ?? { ...this.storeMessageShape(channelId, messageId), flags: 64 };
    this.dispatch('INTERACTION_CREATE', { ...base, type: 3, message: this.messageJson(msg as FakeMessage), data: { custom_id: customId, component_type: values ? 3 : 2, ...(values ? { values } : {}) } });
    return base.id;
  }

  private storeMessageShape(channelId: string, id: string): FakeMessage {
    return { id, channel_id: channelId, author: this.bot, content: '', timestamp: new Date().toISOString(), edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], pinned: false, type: 0, flags: 0 };
  }

  submitModal(guildId: string, channelId: string, userId: string, customId: string, fields: Record<string, string>): string {
    const base = this.interactionBase(guildId, channelId, userId);
    this.dispatch('INTERACTION_CREATE', {
      ...base,
      type: 5,
      data: { custom_id: customId, components: Object.entries(fields).map(([id, value]) => ({ type: 1, components: [{ type: 4, custom_id: id, value }] })) },
    });
    return base.id;
  }

  async waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 5000): Promise<T> {
    const start = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  channelMessages(channelId: string): FakeMessage[] {
    return [...(this.messages.get(channelId)?.values() ?? [])];
  }

  // ── Internal helpers ────────────────────────────────────────────────────────────────────
  guild(id: string): FakeGuild {
    const g = this.guilds.get(id);
    if (!g) throw E.unknownGuild();
    return g;
  }

  channel(id: string): FakeChannel {
    if (this.dmChannels.has(id)) return this.dmChannels.get(id)!;
    for (const g of this.guilds.values()) {
      const c = g.channels.get(id);
      if (c) return c;
    }
    throw E.unknownChannel();
  }

  private guildOf(channel: FakeChannel): FakeGuild | null {
    return channel.guild_id ? this.guild(channel.guild_id) : null;
  }

  private audit(guild: FakeGuild, entry: Omit<AuditEntry, 'id'>): void {
    const full: AuditEntry = { id: snowflake(), ...entry };
    guild.audit.push(full);
    this.dispatch('GUILD_AUDIT_LOG_ENTRY_CREATE', { ...full, guild_id: guild.id });
  }

  memberJson(guild: FakeGuild, m: FakeMember) {
    return {
      user: this.users.get(m.user_id),
      nick: m.nick,
      roles: m.roles,
      joined_at: m.joined_at,
      premium_since: null,
      deaf: false,
      mute: false,
      pending: m.pending,
      communication_disabled_until: m.communication_disabled_until,
      flags: m.flags,
      avatar: null,
    };
  }

  private guildJson(g: FakeGuild, full: boolean) {
    const base = {
      id: g.id,
      name: g.name,
      icon: g.icon,
      splash: null,
      discovery_splash: null,
      owner_id: g.owner_id,
      afk_channel_id: null,
      afk_timeout: 300,
      verification_level: g.verification_level,
      default_message_notifications: g.default_message_notifications,
      explicit_content_filter: g.explicit_content_filter,
      roles: [...g.roles.values()],
      emojis: [],
      stickers: [],
      features: g.features,
      mfa_level: 0,
      application_id: null,
      system_channel_id: g.system_channel_id,
      system_channel_flags: g.system_channel_flags,
      rules_channel_id: g.rules_channel_id,
      public_updates_channel_id: g.public_updates_channel_id,
      safety_alerts_channel_id: null,
      vanity_url_code: null,
      description: g.description,
      banner: null,
      premium_tier: 0,
      premium_subscription_count: 0,
      preferred_locale: g.preferred_locale,
      nsfw_level: 0,
      premium_progress_bar_enabled: false,
      incidents_data: g.incidents_data,
      max_members: 500000,
    };
    if (!full) return { ...base, approximate_member_count: g.members.size };
    return {
      ...base,
      joined_at: new Date().toISOString(),
      large: false,
      unavailable: false,
      member_count: g.members.size,
      voice_states: [],
      members: [...g.members.values()].map((m) => this.memberJson(g, m)),
      channels: [...g.channels.values()].filter((c) => c.type !== 11),
      threads: [],
      presences: [],
      stage_instances: [],
      guild_scheduled_events: [...g.scheduledEvents.values()],
      soundboard_sounds: [],
    };
  }

  private storeMessage(channel: FakeChannel, author: FakeUser, data: Partial<FakeMessage>): FakeMessage {
    const msg: FakeMessage = {
      id: snowflake(),
      channel_id: channel.id,
      ...(channel.guild_id ? { guild_id: channel.guild_id } : {}),
      author,
      content: data.content ?? '',
      timestamp: new Date().toISOString(),
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: data.mentions ?? [],
      mention_roles: data.mention_roles ?? [],
      attachments: data.attachments ?? [],
      embeds: data.embeds ?? [],
      components: data.components ?? [],
      pinned: false,
      type: 0,
      flags: data.flags ?? 0,
      ...(data.poll ? { poll: data.poll } : {}),
    };
    let map = this.messages.get(channel.id);
    if (!map) this.messages.set(channel.id, (map = new Map()));
    map.set(msg.id, msg);
    channel.last_message_id = msg.id;
    return msg;
  }

  private messageJson(m: FakeMessage) {
    return { ...m };
  }

  private requireGuildPerm(guild: FakeGuild, bit: bigint, name: string): void {
    if ((memberPermissions(guild, this.bot.id) & bit) !== bit) throw E.missingPermissions(name);
  }

  private requireChannelPerm(guild: FakeGuild, channel: FakeChannel, bit: bigint, name: string): void {
    if ((channelPermissions(guild, channel, this.bot.id) & bit) !== bit) throw E.missingPermissions(`${name} in #${channel.name}`);
  }

  private botAbove(guild: FakeGuild, position: number): void {
    if (guild.owner_id === this.bot.id) return;
    if (highestRolePosition(guild, this.bot.id) <= position) throw E.missingPermissions('role hierarchy');
  }

  private botAboveMember(guild: FakeGuild, userId: string): void {
    if (userId === guild.owner_id) throw E.missingPermissions('cannot act on the owner');
    this.botAbove(guild, highestRolePosition(guild, userId));
  }

  /** Discord: only permissions the bot has can be allowed/denied in overwrites. */
  private checkOverwrite(guild: FakeGuild, channel: FakeChannel | null, allow: bigint, deny: bigint): void {
    const base = memberPermissions(guild, this.bot.id);
    if (base === ALL_PERMISSIONS) return;
    let available = base;
    if (channel) {
      const parent = channel.parent_id ? guild.channels.get(channel.parent_id) : undefined;
      if (parent) available |= channelPermissions(guild, parent, this.bot.id);
      const own = channel.permission_overwrites.find((o) => o.id === this.bot.id);
      if (own && BigInt(own.allow) & P.ManageRoles) return;
    }
    const extra = (allow | deny) & ~available;
    if (extra) throw E.missingPermissions(`overwrite grants permissions the bot lacks (${extra})`);
  }

  private normalizeName(type: number, name: string): string {
    if (typeof name !== 'string' || name.length < 1 || name.length > 100) throw E.invalid('name must be 1-100 characters');
    return [0, 5, 15, 16].includes(type) ? name.toLowerCase().replace(/\s+/g, '-') : name;
  }

  private validateMessageBody(body: any): void {
    if (body.content && String(body.content).length > 2000) throw E.invalid('content longer than 2000');
    const embeds = body.embeds ?? [];
    if (embeds.length > 10) throw E.invalid('more than 10 embeds');
    let total = 0;
    for (const e of embeds) {
      if (e.title && e.title.length > 256) throw E.invalid('embed title > 256');
      if (e.description && e.description.length > 4096) throw E.invalid('embed description > 4096');
      if ((e.fields ?? []).length > 25) throw E.invalid('more than 25 fields');
      total += (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text?.length ?? 0) + (e.author?.name?.length ?? 0);
      for (const f of e.fields ?? []) {
        if (!f.name || !f.value || f.name.length > 256 || f.value.length > 1024) throw E.invalid('invalid embed field');
        total += f.name.length + f.value.length;
      }
    }
    if (total > 6000) throw E.invalid('embeds exceed 6000 characters');
    for (const row of body.components ?? []) {
      if ((row.components ?? []).length > 5) throw E.invalid('more than 5 components in a row');
      for (const c of row.components ?? []) if (c.custom_id && c.custom_id.length > 100) throw E.invalid('custom_id > 100');
    }
    if (!body.content && !embeds.length && !(body.attachments ?? []).length && !body.poll && !(body.components ?? []).length) throw E.invalid('empty message');
  }

  // ── HTTP ────────────────────────────────────────────────────────────────────────────────
  private on(method: string, path: string, handler: Handler): void {
    const re = new RegExp(`^${path.replace(/:[a-zA-Z]+/g, '([^/]+)')}$`);
    this.routes.push([method, re, handler]);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    let status = 200;
    try {
      if (req.method === 'GET' && (url.pathname.startsWith('/avatars/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/embed/'))) {
        res.writeHead(200, { 'content-type': 'image/png' }).end(PNG_1X1);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/attachments/')) {
        const data = this.attachments.get(url.pathname);
        if (!data) throw E.unknownMessage();
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(data);
        return;
      }
      if (url.pathname === '/oauth2/authorize') return this.authorize(url, res);
      const path = url.pathname.replace(/^\/api(\/v10)?/, '');
      const route = this.routes.find(([m, re]) => m === req.method && re.test(path));
      if (!route) throw new ApiError(404, 0, `404: Not Found (${req.method} ${path})`);
      this.applyRateLimit(req.method!, path, res);
      const ct = req.headers['content-type'] ?? '';
      let body: any = {};
      const files: Ctx['files'] = [];
      if (ct.includes('multipart/form-data')) {
        for (const part of parseMultipart(raw, ct)) {
          if (part.name === 'payload_json') body = JSON.parse(part.data.toString('utf8'));
          else if (part.filename) files.push({ name: part.name, filename: part.filename, size: part.data.length, data: part.data });
        }
      } else if (ct.includes('application/x-www-form-urlencoded')) {
        body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
      } else if (raw.length) {
        body = JSON.parse(raw.toString('utf8'));
      }
      const auth = req.headers.authorization ?? null;
      if (!path.startsWith('/oauth2/') && !path.startsWith('/interactions/') && !path.startsWith('/webhooks/') && !(path === '/users/@me' && auth?.startsWith('Bearer'))) {
        if (auth !== `Bot ${this.token}`) throw new ApiError(401, 0, '401: Unauthorized');
      }
      const reasonHeader = req.headers['x-audit-log-reason'];
      const reason = typeof reasonHeader === 'string' ? decodeURIComponent(reasonHeader) : null;
      const params = route[1].exec(path)!.slice(1).map(decodeURIComponent);
      const result = await route[2]({ params, query: url.searchParams, body, files, reason, auth, req, res });
      if (res.writableEnded) return;
      if (result === undefined || result === null) {
        status = 204;
        res.writeHead(204).end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      }
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(500, 0, (err as Error).message);
      status = e.status;
      if (!res.headersSent) {
        res.writeHead(e.status, { 'content-type': 'application/json' }).end(JSON.stringify(e.status === 429 ? JSON.parse(e.message) : { code: e.code, message: e.message, ...(e.errors ? { errors: e.errors } : {}) }));
      }
    } finally {
      this.requestLog.push({ method: req.method ?? '', path: url.pathname, status, at: Date.now() });
    }
  }

  private applyRateLimit(method: string, path: string, res: ServerResponse): void {
    const rule = this.routeLimits.find((r) => r.method === method && r.match.test(path));
    if (!rule) return;
    const key = `${method} ${rule.match.source}`;
    const now = Date.now();
    const hits = (this.buckets.get(key) ?? []).filter((t) => now - t < rule.windowMs);
    const resetAfter = hits.length ? (rule.windowMs - (now - hits[0]!)) / 1000 : rule.windowMs / 1000;
    if (hits.length >= rule.limit) {
      res.setHeader('retry-after', String(Math.ceil(resetAfter)));
      res.setHeader('x-ratelimit-limit', String(rule.limit));
      res.setHeader('x-ratelimit-remaining', '0');
      res.setHeader('x-ratelimit-reset-after', resetAfter.toFixed(3));
      res.setHeader('x-ratelimit-bucket', key);
      res.setHeader('x-ratelimit-scope', 'user');
      throw new ApiError(429, 0, JSON.stringify({ message: 'You are being rate limited.', retry_after: resetAfter, global: false }));
    }
    hits.push(now);
    this.buckets.set(key, hits);
    res.setHeader('x-ratelimit-limit', String(rule.limit));
    res.setHeader('x-ratelimit-remaining', String(rule.limit - hits.length));
    res.setHeader('x-ratelimit-reset-after', resetAfter.toFixed(3));
    res.setHeader('x-ratelimit-reset', ((now + resetAfter * 1000) / 1000).toFixed(3));
    res.setHeader('x-ratelimit-bucket', key);
  }

  private attachments = new Map<string, Buffer>();

  private authorize(url: URL, res: ServerResponse): void {
    const redirect = url.searchParams.get('redirect_uri') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const target = new URL(redirect);
    if (this.oauthDeny || !this.oauthUser) {
      target.searchParams.set('error', 'access_denied');
    } else {
      const code = randomBytes(16).toString('hex');
      this.oauthCodes.set(code, { user: this.oauthUser, challenge: url.searchParams.get('code_challenge') ?? undefined, redirect });
      target.searchParams.set('code', code);
    }
    target.searchParams.set('state', state);
    res.writeHead(302, { location: target.toString() }).end();
  }

  // ── Gateway ─────────────────────────────────────────────────────────────────────────────
  get connected(): boolean {
    return [...this.sockets].some((s) => (s as any).identified);
  }

  private onSocket(ws: WebSocket): void {
    this.sockets.add(ws);
    ws.on('close', () => this.sockets.delete(ws));
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 }, s: null, t: null }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.op === 1) ws.send(JSON.stringify({ op: 11, d: null, s: null, t: null }));
      if (msg.op === 2) {
        if (msg.d.token !== this.token && msg.d.token !== `Bot ${this.token}`) return ws.close(4004, 'Authentication failed');
        (ws as any).identified = true;
        this.send(ws, 'READY', {
          v: 10,
          user: { ...this.bot, verified: true, mfa_enabled: false, flags: 0 },
          guilds: [...this.guilds.values()].filter((g) => g.members.has(this.bot.id)).map((g) => ({ id: g.id, unavailable: true })),
          session_id: randomBytes(16).toString('hex'),
          resume_gateway_url: `ws://127.0.0.1:${this.port}/gateway`,
          shard: [0, 1],
          application: { id: this.applicationId, flags: 0 },
        });
        for (const g of this.guilds.values()) if (g.members.has(this.bot.id)) this.send(ws, 'GUILD_CREATE', this.guildJson(g, true));
      }
      if (msg.op === 6) ws.send(JSON.stringify({ op: 9, d: false, s: null, t: null }));
      if (msg.op === 8) {
        const guild = this.guilds.get(msg.d.guild_id);
        if (!guild) return;
        let members = [...guild.members.values()];
        if (msg.d.user_ids) {
          const ids = new Set([msg.d.user_ids].flat());
          members = members.filter((m) => ids.has(m.user_id));
        } else if (msg.d.query) members = members.filter((m) => this.users.get(m.user_id)?.username.toLowerCase().startsWith(String(msg.d.query).toLowerCase()));
        if (msg.d.limit) members = members.slice(0, msg.d.limit);
        this.send(ws, 'GUILD_MEMBERS_CHUNK', { guild_id: guild.id, members: members.map((m) => this.memberJson(guild, m)), chunk_index: 0, chunk_count: 1, nonce: msg.d.nonce, not_found: [] });
      }
    });
  }

  private send(ws: WebSocket, t: string, d: unknown): void {
    ws.send(JSON.stringify({ op: 0, s: ++this.seq, t, d }));
  }

  dispatch(t: string, d: unknown): void {
    for (const ws of this.sockets) if ((ws as any).identified) this.send(ws, t, d);
  }

  // ── Routes ──────────────────────────────────────────────────────────────────────────────
  private defineRoutes(): void {
    this.on('GET', '/gateway/bot', () => ({
      url: `ws://127.0.0.1:${this.port}/gateway`,
      shards: 1,
      session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 },
    }));
    this.on('GET', '/users/@me', (c) => {
      if (c.auth?.startsWith('Bearer ')) {
        const t = this.oauthTokens.get(c.auth.slice(7));
        if (!t || t.revoked) throw new ApiError(401, 0, '401: Unauthorized');
        return t.user;
      }
      return this.bot;
    });
    this.on('GET', '/users/:id', (c) => this.users.get(c.params[0]!) ?? Promise.reject(E.unknownUser()));
    this.on('GET', '/applications/@me', () => ({ id: this.applicationId, name: this.bot.username, flags: 0, bot_public: false }));

    // OAuth2
    this.on('POST', '/oauth2/token', (c) => {
      const expected = `Basic ${Buffer.from(`${this.applicationId}:${this.clientSecret}`).toString('base64')}`;
      if (c.req.headers.authorization !== expected) throw new ApiError(401, 0, 'invalid_client');
      const entry = this.oauthCodes.get(c.body.code);
      if (!entry || entry.redirect !== c.body.redirect_uri) throw new ApiError(400, 0, 'invalid_grant');
      if (entry.challenge) {
        const hash = createHash('sha256').update(String(c.body.code_verifier ?? '')).digest('base64url');
        if (hash !== entry.challenge) throw new ApiError(400, 0, 'invalid_grant (pkce)');
      }
      this.oauthCodes.delete(c.body.code);
      const token = randomBytes(20).toString('hex');
      this.oauthTokens.set(token, { user: entry.user, revoked: false });
      return { access_token: token, token_type: 'Bearer', expires_in: 604800, scope: 'identify', refresh_token: randomBytes(10).toString('hex') };
    });
    this.on('POST', '/oauth2/token/revoke', (c) => {
      const t = this.oauthTokens.get(c.body.token);
      if (t) t.revoked = true;
      return {};
    });

    // Commands
    this.on('PUT', '/applications/:app/commands', (c) => {
      this.globalCommands.length = 0;
      for (const cmd of c.body) this.globalCommands.push({ ...cmd, id: snowflake(), application_id: this.applicationId, version: snowflake() });
      return this.globalCommands;
    });
    this.on('GET', '/applications/:app/commands', () => this.globalCommands);
    this.on('PUT', '/applications/:app/guilds/:guild/commands', (c) => {
      const list = (c.body as any[]).map((cmd) => ({ ...cmd, id: snowflake(), application_id: this.applicationId, guild_id: c.params[1], version: snowflake() }));
      if (list.length > 100) throw E.invalid('too many guild commands');
      this.guildCommands.set(c.params[1]!, list);
      return list;
    });

    // Interactions
    this.on('POST', '/interactions/:id/:token/callback', (c) => {
      const rec = this.interactions.get(c.params[0]!);
      if (!rec || rec.token !== c.params[1]) throw new ApiError(404, 10062, 'Unknown interaction');
      if (rec.responses.length) throw new ApiError(400, 40060, 'Interaction has already been acknowledged.');
      rec.responses.push({ type: c.body.type, data: c.body.data });
      return c.query.get('with_response') === 'true' ? { interaction: { id: rec.id, type: 2, response_message_loading: c.body.type === 5, response_message_ephemeral: Boolean((c.body.data?.flags ?? 0) & 64) }, resource: { type: c.body.type } } : null;
    });
    const findByToken = (token: string) => [...this.interactions.values()].find((i) => i.token === token);
    this.on('PATCH', '/webhooks/:app/:token/messages/:mid', (c) => {
      const rec = findByToken(c.params[1]!);
      if (!rec) throw new ApiError(404, 10015, 'Unknown Webhook');
      this.validateMessageBody({ ...c.body, content: c.body.content || (c.body.embeds?.length || c.body.components ? undefined : 'x') });
      rec.edits.push(c.body);
      return { id: snowflake(), channel_id: '0', author: this.bot, content: c.body.content ?? '', embeds: c.body.embeds ?? [], components: c.body.components ?? [], attachments: [], mentions: [], mention_roles: [], pinned: false, tts: false, mention_everyone: false, timestamp: new Date().toISOString(), edited_timestamp: null, type: 0, flags: 0 };
    });
    this.on('GET', '/webhooks/:app/:token/messages/:mid', (c) => {
      const rec = findByToken(c.params[1]!);
      const last = rec?.edits.at(-1) ?? rec?.responses.at(-1)?.data ?? {};
      return { id: snowflake(), channel_id: '0', author: this.bot, content: last.content ?? '', embeds: last.embeds ?? [], components: [], attachments: [], mentions: [], mention_roles: [], pinned: false, tts: false, mention_everyone: false, timestamp: new Date().toISOString(), edited_timestamp: null, type: 0, flags: 0 };
    });
    this.on('POST', '/webhooks/:app/:token', (c) => {
      const rec = findByToken(c.params[1]!);
      if (!rec) throw new ApiError(404, 10015, 'Unknown Webhook');
      rec.followups.push(c.body);
      return { id: snowflake(), channel_id: '0', author: this.bot, content: c.body.content ?? '', embeds: c.body.embeds ?? [], components: [], attachments: [], mentions: [], mention_roles: [], pinned: false, tts: false, mention_everyone: false, timestamp: new Date().toISOString(), edited_timestamp: null, type: 0, flags: 64 };
    });
    this.on('DELETE', '/webhooks/:id', (c) => {
      for (const g of this.guilds.values()) {
        if (g.webhooks.delete(c.params[0]!)) {
          this.requireGuildPerm(g, P.ManageWebhooks, 'ManageWebhooks');
          return null;
        }
      }
      throw new ApiError(404, 10015, 'Unknown Webhook');
    });

    // Guild
    this.on('GET', '/guilds/:id', (c) => this.guildJson(this.guild(c.params[0]!), false));
    this.on('PATCH', '/guilds/:id', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      const b = c.body;
      const changes: AuditEntry['changes'] = [];
      if (b.features) {
        const adding = (b.features as string[]).filter((f) => !g.features.includes(f));
        if (adding.includes('COMMUNITY')) {
          this.requireGuildPerm(g, P.Administrator, 'Administrator (COMMUNITY)');
          const rules = b.rules_channel_id ?? g.rules_channel_id;
          const updates = b.public_updates_channel_id ?? g.public_updates_channel_id;
          const level = b.verification_level ?? g.verification_level;
          const filter = b.explicit_content_filter ?? g.explicit_content_filter;
          if (!rules || !updates || level < 1 || filter !== 2) throw E.invalid('Community requires rules/updates channels, verification level ≥ low and explicit content filter = all members');
        }
        g.features = b.features;
      }
      for (const key of ['name', 'description', 'verification_level', 'default_message_notifications', 'explicit_content_filter', 'system_channel_id', 'system_channel_flags', 'rules_channel_id', 'public_updates_channel_id', 'preferred_locale'] as const) {
        if (key in b) {
          changes.push({ key, old_value: (g as any)[key], new_value: b[key] });
          (g as any)[key] = b[key];
        }
      }
      this.dispatch('GUILD_UPDATE', this.guildJson(g, false));
      this.audit(g, { action_type: AUDIT.GUILD_UPDATE, user_id: this.bot.id, target_id: g.id, changes });
      return this.guildJson(g, false);
    });
    this.on('PUT', '/guilds/:id/incident-actions', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      for (const key of ['invites_disabled_until', 'dms_disabled_until']) {
        const v = c.body[key];
        if (v && new Date(v).getTime() - Date.now() > 24 * 3_600_000 + 60_000) throw E.invalid(`${key} more than 24h in the future`);
      }
      g.incidents_data = { invites_disabled_until: c.body.invites_disabled_until ?? null, dms_disabled_until: c.body.dms_disabled_until ?? null };
      this.dispatch('GUILD_UPDATE', this.guildJson(g, false));
      return g.incidents_data;
    });
    this.on('GET', '/guilds/:id/audit-logs', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ViewAuditLog, 'ViewAuditLog');
      return { audit_log_entries: [...g.audit].reverse().slice(0, 100), users: [], integrations: [], webhooks: [], threads: [], application_commands: [], auto_moderation_rules: [], guild_scheduled_events: [] };
    });

    // Channels
    this.on('GET', '/guilds/:id/channels', (c) => [...this.guild(c.params[0]!).channels.values()].filter((ch) => ch.type !== 11));
    this.on('POST', '/guilds/:id/channels', (c) => {
      const g = this.guild(c.params[0]!);
      const b = c.body;
      const type = b.type ?? 0;
      if (![0, 2, 4, 5, 13, 15, 16].includes(type)) throw E.invalid('unsupported channel type');
      const parent = b.parent_id ? g.channels.get(b.parent_id) : undefined;
      if (b.parent_id && (!parent || parent.type !== 4)) throw E.invalid('parent_id must be a category');
      if (parent) this.requireChannelPerm(g, parent, P.ManageChannels, 'ManageChannels');
      else this.requireGuildPerm(g, P.ManageChannels, 'ManageChannels');
      if (type === 5 && !g.features.includes('COMMUNITY') && !g.features.includes('NEWS')) throw E.invalid('announcement channels require a Community server');
      const overwrites: Overwrite[] = (b.permission_overwrites ?? []).map((o: any) => ({ id: o.id, type: Number(o.type), allow: String(o.allow ?? '0'), deny: String(o.deny ?? '0') }));
      if (overwrites.length) {
        this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles (overwrites)');
        for (const o of overwrites) this.checkOverwrite(g, parent ? { ...parent, parent_id: null } : null, BigInt(o.allow), BigInt(o.deny));
      }
      const siblings = [...g.channels.values()].filter((ch) => (ch.parent_id ?? null) === (b.parent_id ?? null));
      const channel: FakeChannel = {
        id: snowflake(),
        type,
        guild_id: g.id,
        name: this.normalizeName(type, b.name),
        position: b.position ?? siblings.length,
        parent_id: b.parent_id ?? null,
        permission_overwrites: overwrites.length ? overwrites : parent ? structuredClone(parent.permission_overwrites) : [],
        topic: b.topic ?? null,
        nsfw: Boolean(b.nsfw),
        rate_limit_per_user: b.rate_limit_per_user ?? 0,
        ...(type === 2 || type === 13 ? { bitrate: b.bitrate ?? 64000, user_limit: b.user_limit ?? 0 } : {}),
        ...(type === 15 || type === 16
          ? {
              available_tags: (b.available_tags ?? []).map((t: any) => ({ id: snowflake(), name: t.name, emoji_id: t.emoji_id ?? null, emoji_name: t.emoji_name ?? null, moderated: Boolean(t.moderated) })),
              default_reaction_emoji: b.default_reaction_emoji ?? null,
              default_sort_order: b.default_sort_order ?? null,
              default_forum_layout: b.default_forum_layout ?? 0,
              flags: b.flags ?? 0,
            }
          : {}),
      };
      if ((channel.available_tags ?? []).length > 20) throw E.invalid('more than 20 tags');
      g.channels.set(channel.id, channel);
      this.dispatch('CHANNEL_CREATE', channel);
      this.audit(g, { action_type: AUDIT.CHANNEL_CREATE, user_id: this.bot.id, target_id: channel.id, changes: [{ key: 'name', new_value: channel.name }], reason: c.reason ?? undefined });
      return channel;
    });
    this.on('PATCH', '/guilds/:id/channels', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageChannels, 'ManageChannels');
      for (const item of c.body as any[]) {
        const ch = g.channels.get(item.id);
        if (!ch) throw E.unknownChannel();
        if (item.position !== undefined && item.position !== null) ch.position = item.position;
        if (item.parent_id !== undefined) ch.parent_id = item.parent_id;
        if (item.lock_permissions && ch.parent_id) ch.permission_overwrites = structuredClone(g.channels.get(ch.parent_id)!.permission_overwrites);
        this.dispatch('CHANNEL_UPDATE', ch);
      }
      return null;
    });
    this.on('GET', '/channels/:id', (c) => this.channel(c.params[0]!));
    this.on('PATCH', '/channels/:id', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch)!;
      const b = c.body;
      if (ch.type === 11) {
        if ('applied_tags' in b) ch.applied_tags = b.applied_tags;
        if ('name' in b) ch.name = b.name;
        if ('archived' in b || 'locked' in b) ch.thread_metadata = { ...(ch.thread_metadata ?? {}), archived: b.archived, locked: b.locked };
        this.dispatch('THREAD_UPDATE', ch);
        return ch;
      }
      this.requireChannelPerm(g, ch, P.ManageChannels, 'ManageChannels');
      const changes: AuditEntry['changes'] = [];
      if ('permission_overwrites' in b) {
        this.requireChannelPerm(g, ch, P.ManageRoles, 'ManageRoles');
        const next: Overwrite[] = b.permission_overwrites.map((o: any) => ({ id: o.id, type: Number(o.type), allow: String(o.allow ?? '0'), deny: String(o.deny ?? '0') }));
        for (const o of next) this.checkOverwrite(g, ch, BigInt(o.allow), BigInt(o.deny));
        ch.permission_overwrites = next;
      }
      if ('type' in b && b.type !== ch.type) {
        if (!([0, 5].includes(ch.type) && [0, 5].includes(b.type))) throw E.invalid('only text ↔ announcement conversion is supported');
        if (b.type === 5 && !g.features.includes('COMMUNITY')) throw E.invalid('announcement channels require a Community server');
        ch.type = b.type;
      }
      if ('name' in b) {
        changes.push({ key: 'name', old_value: ch.name, new_value: b.name });
        ch.name = this.normalizeName(ch.type, b.name);
      }
      for (const key of ['topic', 'nsfw', 'rate_limit_per_user', 'parent_id', 'position', 'bitrate', 'user_limit', 'default_reaction_emoji', 'default_sort_order', 'default_forum_layout', 'flags'] as const) {
        if (key in b) (ch as any)[key] = b[key];
      }
      if ('available_tags' in b) {
        if (b.available_tags.length > 20) throw E.invalid('more than 20 tags');
        ch.available_tags = b.available_tags.map((t: any) => ({ id: t.id ?? snowflake(), name: t.name, emoji_id: t.emoji_id ?? null, emoji_name: t.emoji_name ?? null, moderated: Boolean(t.moderated) }));
      }
      this.dispatch('CHANNEL_UPDATE', ch);
      this.audit(g, { action_type: AUDIT.CHANNEL_UPDATE, user_id: this.bot.id, target_id: ch.id, changes, reason: c.reason ?? undefined });
      return ch;
    });
    this.on('DELETE', '/channels/:id', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch)!;
      this.requireChannelPerm(g, ch, P.ManageChannels, 'ManageChannels');
      g.channels.delete(ch.id);
      this.dispatch('CHANNEL_DELETE', ch);
      this.audit(g, { action_type: AUDIT.CHANNEL_DELETE, user_id: this.bot.id, target_id: ch.id, changes: [{ key: 'name', old_value: ch.name }] });
      return ch;
    });
    this.on('PUT', '/channels/:id/permissions/:oid', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch)!;
      this.requireChannelPerm(g, ch, P.ManageRoles, 'ManageRoles');
      const allow = BigInt(c.body.allow ?? '0');
      const deny = BigInt(c.body.deny ?? '0');
      this.checkOverwrite(g, ch, allow, deny);
      const existing = ch.permission_overwrites.find((o) => o.id === c.params[1]);
      const next: Overwrite = { id: c.params[1]!, type: Number(c.body.type ?? 0) as 0 | 1, allow: allow.toString(), deny: deny.toString() };
      ch.permission_overwrites = [...ch.permission_overwrites.filter((o) => o.id !== c.params[1]), next];
      this.dispatch('CHANNEL_UPDATE', ch);
      this.audit(g, {
        action_type: existing ? AUDIT.CHANNEL_OVERWRITE_UPDATE : AUDIT.CHANNEL_OVERWRITE_CREATE,
        user_id: this.bot.id,
        target_id: ch.id,
        options: { id: next.id, type: String(next.type) },
        changes: [
          { key: 'allow', old_value: existing?.allow ?? '0', new_value: next.allow },
          { key: 'deny', old_value: existing?.deny ?? '0', new_value: next.deny },
        ],
      });
      return null;
    });
    this.on('DELETE', '/channels/:id/permissions/:oid', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch)!;
      this.requireChannelPerm(g, ch, P.ManageRoles, 'ManageRoles');
      ch.permission_overwrites = ch.permission_overwrites.filter((o) => o.id !== c.params[1]);
      this.dispatch('CHANNEL_UPDATE', ch);
      return null;
    });

    // Messages
    this.on('GET', '/channels/:id/messages', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch);
      if (g) this.requireChannelPerm(g, ch, P.ViewChannel | P.ReadMessageHistory, 'ReadMessageHistory');
      const limit = Number(c.query.get('limit') ?? 50);
      return this.channelMessages(ch.id).reverse().slice(0, limit);
    });
    this.on('GET', '/channels/:id/messages/:mid', (c) => this.messages.get(c.params[0]!)?.get(c.params[1]!) ?? Promise.reject(E.unknownMessage()));
    this.on('POST', '/channels/:id/messages', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch);
      if (g) {
        this.requireChannelPerm(g, ch, P.ViewChannel | P.SendMessages, 'SendMessages');
        if ((c.body.embeds ?? []).length) this.requireChannelPerm(g, ch, P.EmbedLinks, 'EmbedLinks');
        if (c.files.length) this.requireChannelPerm(g, ch, P.AttachFiles, 'AttachFiles');
      }
      const attachments = c.files.map((f) => {
        const id = snowflake();
        const path = `/attachments/${ch.id}/${id}/${f.filename}`;
        this.attachments.set(path, f.data);
        return { id, filename: f.filename, size: f.size, url: `${this.cdnBase}${path}`, proxy_url: `${this.cdnBase}${path}` };
      });
      this.validateMessageBody({ ...c.body, attachments });
      const msg = this.storeMessage(ch, this.bot, { content: c.body.content ?? '', embeds: c.body.embeds ?? [], components: c.body.components ?? [], attachments, poll: c.body.poll, flags: c.body.flags ?? 0 });
      if (ch.type === 1) this.dms.push({ userId: ch.recipients![0]!.id, message: msg });
      this.dispatch('MESSAGE_CREATE', msg);
      return msg;
    });
    this.on('PATCH', '/channels/:id/messages/:mid', (c) => {
      const msg = this.messages.get(c.params[0]!)?.get(c.params[1]!);
      if (!msg) throw E.unknownMessage();
      if (msg.author.id !== this.bot.id) throw new ApiError(403, 50005, 'Cannot edit a message authored by another user');
      for (const key of ['content', 'embeds', 'components'] as const) if (key in c.body) (msg as any)[key] = c.body[key];
      msg.edited_timestamp = new Date().toISOString();
      this.dispatch('MESSAGE_UPDATE', msg);
      return msg;
    });
    this.on('DELETE', '/channels/:id/messages/:mid', (c) => {
      const ch = this.channel(c.params[0]!);
      const msg = this.messages.get(ch.id)?.get(c.params[1]!);
      if (!msg) throw E.unknownMessage();
      const g = this.guildOf(ch);
      if (msg.author.id !== this.bot.id && g) this.requireChannelPerm(g, ch, P.ManageMessages, 'ManageMessages');
      this.messages.get(ch.id)!.delete(msg.id);
      this.dispatch('MESSAGE_DELETE', { id: msg.id, channel_id: ch.id, guild_id: ch.guild_id });
      return null;
    });
    this.on('POST', '/channels/:id/messages/bulk-delete', (c) => {
      const ch = this.channel(c.params[0]!);
      const g = this.guildOf(ch)!;
      this.requireChannelPerm(g, ch, P.ManageMessages, 'ManageMessages');
      const ids: string[] = c.body.messages ?? [];
      if (ids.length < 2 || ids.length > 100) throw E.invalid('bulk delete needs 2-100 messages');
      for (const id of ids) {
        const at = Number((BigInt(id) >> 22n) + 1420070400000n);
        if (Date.now() - at > 14 * 86_400_000) throw new ApiError(400, 50034, 'You can only bulk delete messages that are under 14 days old.');
      }
      for (const id of ids) this.messages.get(ch.id)?.delete(id);
      this.dispatch('MESSAGE_DELETE_BULK', { ids, channel_id: ch.id, guild_id: ch.guild_id });
      return null;
    });
    this.on('PUT', '/channels/:id/messages/:mid/reactions/:emoji/@me', (c) => {
      const msg = this.messages.get(c.params[0]!)?.get(c.params[1]!);
      if (!msg) throw E.unknownMessage();
      msg.reactions = [...(msg.reactions ?? []), { emoji: { id: null, name: c.params[2]! }, count: 1, me: true }];
      return null;
    });
    const pin = (c: Ctx) => {
      const ch = this.channel(c.params[0]!);
      const msg = this.messages.get(ch.id)?.get(c.params[1]!);
      if (!msg) throw E.unknownMessage();
      const g = this.guildOf(ch);
      if (g && (channelPermissions(g, ch, this.bot.id) & (P.ManageMessages | P.PinMessages)) === 0n) throw E.missingPermissions('PinMessages');
      msg.pinned = true;
      return null;
    };
    this.on('PUT', '/channels/:id/pins/:mid', pin);
    this.on('PUT', '/channels/:id/messages/pins/:mid', pin);
    this.on('POST', '/channels/:id/threads', (c) => {
      const parent = this.channel(c.params[0]!);
      const g = this.guildOf(parent)!;
      this.requireChannelPerm(g, parent, P.ViewChannel | P.SendMessages, 'SendMessages');
      const thread: FakeChannel = { id: snowflake(), type: 11, guild_id: g.id, name: c.body.name, position: 0, parent_id: parent.id, permission_overwrites: [], owner_id: this.bot.id, applied_tags: c.body.applied_tags ?? [], thread_metadata: { archived: false, locked: false, auto_archive_duration: 1440, archive_timestamp: new Date().toISOString() }, message_count: 0, member_count: 1 };
      g.channels.set(thread.id, thread);
      if (c.body.message) {
        this.validateMessageBody(c.body.message);
        const msg = this.storeMessage(thread, this.bot, { content: c.body.message.content ?? '', embeds: c.body.message.embeds ?? [], components: c.body.message.components ?? [] });
        (thread as any).message = msg;
      }
      this.dispatch('THREAD_CREATE', { ...thread, newly_created: true });
      return thread;
    });
    this.on('POST', '/channels/:id/messages/:mid/threads', (c) => {
      const parent = this.channel(c.params[0]!);
      const g = this.guildOf(parent)!;
      this.requireChannelPerm(g, parent, P.CreatePublicThreads, 'CreatePublicThreads');
      const thread: FakeChannel = { id: c.params[1]!, type: 11, guild_id: g.id, name: c.body.name, position: 0, parent_id: parent.id, permission_overwrites: [], owner_id: this.bot.id, thread_metadata: { archived: false, locked: false, auto_archive_duration: 1440, archive_timestamp: new Date().toISOString() }, message_count: 0, member_count: 1 };
      g.channels.set(thread.id, thread);
      this.dispatch('THREAD_CREATE', { ...thread, newly_created: true });
      return thread;
    });

    // DMs
    this.on('POST', '/users/@me/channels', (c) => {
      const user = this.users.get(c.body.recipient_id);
      if (!user) throw E.unknownUser();
      if ((user as any).dmsClosed) throw new ApiError(403, 50007, 'Cannot send messages to this user');
      const existing = [...this.dmChannels.values()].find((ch) => ch.recipients?.[0]?.id === user.id);
      if (existing) return existing;
      const ch: FakeChannel = { id: snowflake(), type: 1, name: '', position: 0, parent_id: null, permission_overwrites: [], recipients: [user], last_message_id: null };
      this.dmChannels.set(ch.id, ch);
      return ch;
    });

    // Roles
    this.on('GET', '/guilds/:id/roles', (c) => [...this.guild(c.params[0]!).roles.values()]);
    this.on('POST', '/guilds/:id/roles', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
      const perms = BigInt(c.body.permissions ?? '0');
      const mine = memberPermissions(g, this.bot.id);
      if (mine !== ALL_PERMISSIONS && perms & ~mine) throw E.missingPermissions('role permissions the bot lacks');
      if (g.roles.size >= 250) throw new ApiError(400, 30005, 'Maximum number of guild roles reached (250)');
      for (const r of g.roles.values()) if (r.position >= 1 && r.id !== g.id) r.position++;
      const color = c.body.colors?.primary_color ?? c.body.color ?? 0;
      const role = this.role(snowflake(), String(c.body.name ?? 'new role').slice(0, 100), 1, perms, { color, hoist: Boolean(c.body.hoist), mentionable: Boolean(c.body.mentionable) });
      g.roles.set(role.id, role);
      this.dispatch('GUILD_ROLE_CREATE', { guild_id: g.id, role });
      this.audit(g, { action_type: AUDIT.ROLE_CREATE, user_id: this.bot.id, target_id: role.id, changes: [{ key: 'name', new_value: role.name }] });
      return role;
    });
    this.on('PATCH', '/guilds/:id/roles', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
      const botTop = highestRolePosition(g, this.bot.id);
      for (const item of c.body as { id: string; position: number }[]) {
        const role = g.roles.get(item.id);
        if (!role) throw E.unknownRole();
        if (role.position >= botTop || item.position >= botTop) throw E.missingPermissions('role hierarchy (positions)');
      }
      for (const item of c.body as { id: string; position: number }[]) g.roles.get(item.id)!.position = item.position;
      // Normalize like Discord: unique, contiguous positions with @everyone at 0.
      const sorted = [...g.roles.values()].filter((r) => r.id !== g.id).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      sorted.forEach((r, i) => (r.position = i + 1));
      for (const r of g.roles.values()) this.dispatch('GUILD_ROLE_UPDATE', { guild_id: g.id, role: r });
      return [...g.roles.values()];
    });
    this.on('PATCH', '/guilds/:id/roles/:rid', (c) => {
      const g = this.guild(c.params[0]!);
      const role = g.roles.get(c.params[1]!);
      if (!role) throw E.unknownRole();
      this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
      if (role.id !== g.id) this.botAbove(g, role.position);
      const changes: AuditEntry['changes'] = [];
      if ('permissions' in c.body && c.body.permissions !== null) {
        const next = BigInt(c.body.permissions);
        const mine = memberPermissions(g, this.bot.id);
        if (mine !== ALL_PERMISSIONS && (next & ~BigInt(role.permissions)) & ~mine) throw E.missingPermissions('cannot grant permissions the bot lacks');
        changes.push({ key: 'permissions', old_value: role.permissions, new_value: next.toString() });
        role.permissions = next.toString();
      }
      if (c.body.colors?.primary_color !== undefined) c.body.color = c.body.colors.primary_color;
      for (const key of ['name', 'color', 'hoist', 'mentionable'] as const) {
        if (key in c.body && c.body[key] !== null && c.body[key] !== undefined) {
          changes.push({ key, old_value: (role as any)[key], new_value: c.body[key] });
          (role as any)[key] = c.body[key];
        }
      }
      this.dispatch('GUILD_ROLE_UPDATE', { guild_id: g.id, role });
      this.audit(g, { action_type: AUDIT.ROLE_UPDATE, user_id: this.bot.id, target_id: role.id, changes });
      return role;
    });
    this.on('DELETE', '/guilds/:id/roles/:rid', (c) => {
      const g = this.guild(c.params[0]!);
      const role = g.roles.get(c.params[1]!);
      if (!role) throw E.unknownRole();
      this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
      this.botAbove(g, role.position);
      if (role.managed) throw E.invalid('managed roles cannot be deleted');
      g.roles.delete(role.id);
      for (const m of g.members.values()) m.roles = m.roles.filter((r) => r !== role.id);
      this.dispatch('GUILD_ROLE_DELETE', { guild_id: g.id, role_id: role.id });
      this.audit(g, { action_type: AUDIT.ROLE_DELETE, user_id: this.bot.id, target_id: role.id, changes: [{ key: 'name', old_value: role.name }] });
      return null;
    });

    // Members
    this.on('GET', '/guilds/:id/members', (c) => {
      const g = this.guild(c.params[0]!);
      const limit = Number(c.query.get('limit') ?? 1);
      const after = c.query.get('after') ?? '0';
      return [...g.members.values()]
        .filter((m) => BigInt(m.user_id) > BigInt(after))
        .sort((a, b) => (BigInt(a.user_id) < BigInt(b.user_id) ? -1 : 1))
        .slice(0, limit)
        .map((m) => this.memberJson(g, m));
    });
    this.on('GET', '/guilds/:id/members/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      const m = g.members.get(c.params[1]!);
      if (!m) throw E.unknownMember();
      return this.memberJson(g, m);
    });
    this.on('PATCH', '/guilds/:id/members/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      const userId = c.params[1] === '@me' ? this.bot.id : c.params[1]!;
      const m = g.members.get(userId);
      if (!m) throw E.unknownMember();
      const b = c.body;
      const changes: AuditEntry['changes'] = [];
      if ('nick' in b) {
        if (userId !== this.bot.id) {
          this.requireGuildPerm(g, P.ManageNicknames, 'ManageNicknames');
          this.botAboveMember(g, userId);
        }
        if (b.nick && b.nick.length > 32) throw E.invalid('nick > 32');
        changes.push({ key: 'nick', old_value: m.nick, new_value: b.nick });
        m.nick = b.nick || null;
      }
      if ('roles' in b) {
        this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
        const next = new Set<string>(b.roles);
        const added = [...next].filter((r) => !m.roles.includes(r));
        const removed = m.roles.filter((r) => !next.has(r));
        for (const id of [...added, ...removed]) {
          const role = g.roles.get(id);
          if (!role) throw E.unknownRole();
          if (role.managed) throw E.invalid('managed roles cannot be assigned');
          this.botAbove(g, role.position);
        }
        m.roles = [...next];
        if (added.length) changes.push({ key: '$add', new_value: added.map((id) => ({ id, name: g.roles.get(id)!.name })) });
        if (removed.length) changes.push({ key: '$remove', new_value: removed.map((id) => ({ id, name: g.roles.get(id)!.name })) });
      }
      if ('communication_disabled_until' in b) {
        this.requireGuildPerm(g, P.ModerateMembers, 'ModerateMembers');
        this.botAboveMember(g, userId);
        if (b.communication_disabled_until && memberPermissions(g, userId) & P.Administrator) throw new ApiError(403, 50013, 'Missing Permissions (cannot time out administrators)');
        if (b.communication_disabled_until && new Date(b.communication_disabled_until).getTime() - Date.now() > 28 * 86_400_000 + 60_000) throw E.invalid('timeout longer than 28 days');
        changes.push({ key: 'communication_disabled_until', old_value: m.communication_disabled_until, new_value: b.communication_disabled_until });
        m.communication_disabled_until = b.communication_disabled_until;
      }
      this.dispatch('GUILD_MEMBER_UPDATE', { ...this.memberJson(g, m), guild_id: g.id });
      const roleChange = changes.some((ch) => ch.key.startsWith('$'));
      this.audit(g, { action_type: roleChange ? AUDIT.MEMBER_ROLE_UPDATE : AUDIT.MEMBER_UPDATE, user_id: this.bot.id, target_id: userId, changes, reason: c.reason ?? undefined });
      return this.memberJson(g, m);
    });
    const roleMembership = (add: boolean) => (c: Ctx) => {
      const g = this.guild(c.params[0]!);
      const m = g.members.get(c.params[1]!);
      const role = g.roles.get(c.params[2]!);
      if (!m) throw E.unknownMember();
      if (!role) throw E.unknownRole();
      this.requireGuildPerm(g, P.ManageRoles, 'ManageRoles');
      if (role.managed) throw E.invalid('managed roles cannot be assigned');
      this.botAbove(g, role.position);
      if (add && !m.roles.includes(role.id)) m.roles.push(role.id);
      if (!add) m.roles = m.roles.filter((r) => r !== role.id);
      this.dispatch('GUILD_MEMBER_UPDATE', { ...this.memberJson(g, m), guild_id: g.id });
      this.audit(g, { action_type: AUDIT.MEMBER_ROLE_UPDATE, user_id: this.bot.id, target_id: m.user_id, changes: [{ key: add ? '$add' : '$remove', new_value: [{ id: role.id, name: role.name }] }] });
      return null;
    };
    this.on('PUT', '/guilds/:id/members/:uid/roles/:rid', roleMembership(true));
    this.on('DELETE', '/guilds/:id/members/:uid/roles/:rid', roleMembership(false));
    this.on('DELETE', '/guilds/:id/members/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      const userId = c.params[1]!;
      if (!g.members.has(userId)) throw E.unknownMember();
      this.requireGuildPerm(g, P.KickMembers, 'KickMembers');
      this.botAboveMember(g, userId);
      g.members.delete(userId);
      this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: g.id, user: this.users.get(userId) });
      this.audit(g, { action_type: AUDIT.MEMBER_KICK, user_id: this.bot.id, target_id: userId, reason: c.reason ?? undefined });
      return null;
    });

    // Bans
    this.on('GET', '/guilds/:id/bans', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.BanMembers, 'BanMembers');
      const after = c.query.get('after');
      return [...g.bans.values()].filter((b) => !after || BigInt(b.user.id) > BigInt(after)).slice(0, Number(c.query.get('limit') ?? 1000));
    });
    this.on('GET', '/guilds/:id/bans/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.BanMembers, 'BanMembers');
      return g.bans.get(c.params[1]!) ?? Promise.reject(E.unknownBan());
    });
    this.on('PUT', '/guilds/:id/bans/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      const userId = c.params[1]!;
      this.requireGuildPerm(g, P.BanMembers, 'BanMembers');
      if (g.members.has(userId)) this.botAboveMember(g, userId);
      const user = this.users.get(userId);
      if (!user) throw E.unknownUser();
      g.bans.set(userId, { user, reason: c.reason });
      if (g.members.delete(userId)) this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: g.id, user });
      this.dispatch('GUILD_BAN_ADD', { guild_id: g.id, user });
      this.audit(g, { action_type: AUDIT.MEMBER_BAN_ADD, user_id: this.bot.id, target_id: userId, reason: c.reason ?? undefined });
      return null;
    });
    this.on('DELETE', '/guilds/:id/bans/:uid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.BanMembers, 'BanMembers');
      const ban = g.bans.get(c.params[1]!);
      if (!ban) throw E.unknownBan();
      g.bans.delete(c.params[1]!);
      this.dispatch('GUILD_BAN_REMOVE', { guild_id: g.id, user: ban.user });
      this.audit(g, { action_type: AUDIT.MEMBER_BAN_REMOVE, user_id: this.bot.id, target_id: ban.user.id });
      return null;
    });

    // Invites
    this.on('GET', '/guilds/:id/invites', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      return [...g.invites.values()].map((i) => ({ ...i, type: 0, guild: { id: g.id, name: g.name }, channel: { id: i.channel_id, name: g.channels.get(i.channel_id)?.name ?? '', type: 0 }, inviter: i.inviter_id ? this.users.get(i.inviter_id) : undefined, max_age: 0, temporary: false }));
    });
    this.on('GET', '/invites/:code', (c) => {
      for (const g of this.guilds.values()) {
        const i = g.invites.get(c.params[0]!);
        if (i) return { code: i.code, type: 0, guild: { id: g.id, name: g.name, features: g.features }, channel: { id: i.channel_id, name: '', type: 0 } };
      }
      throw E.unknownInvite();
    });

    // Onboarding / welcome screen
    this.on('GET', '/guilds/:id/onboarding', (c) => this.guild(c.params[0]!).onboarding);
    this.on('PUT', '/guilds/:id/onboarding', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild | P.ManageRoles, 'ManageGuild + ManageRoles');
      if (!g.features.includes('COMMUNITY')) throw E.invalid('onboarding requires a Community server');
      const b = c.body;
      if (b.enabled) {
        const defaults: string[] = b.default_channel_ids ?? g.onboarding.default_channel_ids;
        const everyoneSend = defaults.filter((id) => {
          const ch = g.channels.get(id);
          if (!ch) return false;
          const base = BigInt(g.roles.get(g.id)!.permissions);
          const ow = ch.permission_overwrites.find((o) => o.id === g.id);
          const parentOw = ch.parent_id ? g.channels.get(ch.parent_id)?.permission_overwrites.find((o) => o.id === g.id) : undefined;
          const effective = ow ?? parentOw;
          const bits = effective ? (base & ~BigInt(effective.deny)) | BigInt(effective.allow) : base;
          return (bits & (P.ViewChannel | P.SendMessages)) === (P.ViewChannel | P.SendMessages);
        });
        if (defaults.length < 7 || everyoneSend.length < 5) throw new ApiError(400, 350000, 'Onboarding requirements are not met (7 default channels, 5 writable by @everyone)');
      }
      g.onboarding = {
        guild_id: g.id,
        prompts: (b.prompts ?? g.onboarding.prompts).map((p: any) => ({ ...p, id: /^\d{15,}$/.test(String(p.id)) ? p.id : snowflake(), options: (p.options ?? []).map((o: any) => ({ ...o, id: o.id ?? snowflake() })) })),
        default_channel_ids: b.default_channel_ids ?? g.onboarding.default_channel_ids,
        enabled: b.enabled ?? g.onboarding.enabled,
        mode: b.mode ?? g.onboarding.mode,
      };
      return g.onboarding;
    });
    this.on('GET', '/guilds/:id/welcome-screen', (c) => this.guild(c.params[0]!).welcome_screen);
    this.on('PATCH', '/guilds/:id/welcome-screen', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      if (!g.features.includes('COMMUNITY')) throw E.invalid('welcome screen requires a Community server');
      g.welcome_screen = { description: c.body.description ?? g.welcome_screen.description, welcome_channels: c.body.welcome_channels ?? g.welcome_screen.welcome_channels };
      if (c.body.enabled !== undefined) (g.welcome_screen as any).enabled = c.body.enabled;
      return g.welcome_screen;
    });

    // AutoMod
    this.on('GET', '/guilds/:id/auto-moderation/rules', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      return [...g.automod.values()];
    });
    this.on('POST', '/guilds/:id/auto-moderation/rules', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      const limits: Record<number, number> = { 1: 6, 3: 1, 4: 1, 5: 1 };
      const same = [...g.automod.values()].filter((r) => r.trigger_type === c.body.trigger_type).length;
      if (same >= (limits[c.body.trigger_type] ?? 1)) throw new ApiError(400, 30035, 'Maximum number of rules of this type reached');
      const rule = { id: snowflake(), guild_id: g.id, creator_id: this.bot.id, name: c.body.name, event_type: c.body.event_type ?? 1, trigger_type: c.body.trigger_type, trigger_metadata: c.body.trigger_metadata ?? {}, actions: c.body.actions ?? [], enabled: c.body.enabled ?? true, exempt_roles: c.body.exempt_roles ?? [], exempt_channels: c.body.exempt_channels ?? [] };
      g.automod.set(rule.id, rule);
      this.dispatch('AUTO_MODERATION_RULE_CREATE', rule);
      return rule;
    });
    this.on('PATCH', '/guilds/:id/auto-moderation/rules/:rid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      const rule = g.automod.get(c.params[1]!);
      if (!rule) throw new ApiError(404, 10066, 'Unknown auto moderation rule');
      Object.assign(rule, c.body);
      this.dispatch('AUTO_MODERATION_RULE_UPDATE', rule);
      return rule;
    });
    this.on('DELETE', '/guilds/:id/auto-moderation/rules/:rid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageGuild, 'ManageGuild');
      g.automod.delete(c.params[1]!);
      return null;
    });

    // Scheduled events
    this.on('GET', '/guilds/:id/scheduled-events', (c) => [...this.guild(c.params[0]!).scheduledEvents.values()]);
    this.on('POST', '/guilds/:id/scheduled-events', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageEvents, 'ManageEvents');
      const ev = { id: snowflake(), guild_id: g.id, creator_id: this.bot.id, status: 1, user_count: 0, entity_id: null, ...c.body };
      g.scheduledEvents.set(ev.id, ev);
      this.dispatch('GUILD_SCHEDULED_EVENT_CREATE', ev);
      return ev;
    });
    this.on('GET', '/guilds/:id/scheduled-events/:eid', (c) => this.guild(c.params[0]!).scheduledEvents.get(c.params[1]!) ?? Promise.reject(new ApiError(404, 10070, 'Unknown Guild Scheduled Event')));
    this.on('PATCH', '/guilds/:id/scheduled-events/:eid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageEvents, 'ManageEvents');
      const ev = g.scheduledEvents.get(c.params[1]!);
      if (!ev) throw new ApiError(404, 10070, 'Unknown Guild Scheduled Event');
      Object.assign(ev, c.body);
      this.dispatch('GUILD_SCHEDULED_EVENT_UPDATE', ev);
      return ev;
    });
    this.on('DELETE', '/guilds/:id/scheduled-events/:eid', (c) => {
      const g = this.guild(c.params[0]!);
      this.requireGuildPerm(g, P.ManageEvents, 'ManageEvents');
      const ev = g.scheduledEvents.get(c.params[1]!);
      g.scheduledEvents.delete(c.params[1]!);
      if (ev) this.dispatch('GUILD_SCHEDULED_EVENT_DELETE', ev);
      return null;
    });
  }
}
