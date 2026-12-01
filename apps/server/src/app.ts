import { Events, type Client } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Config } from './config';
import type { Database } from './db';
import { guilds, tickets as ticketsTable } from './db/schema';
import { AuditLog } from './core/audit';
import { ConfigStore } from './core/configs';
import { SecretBox } from './core/crypto';
import { EventBus } from './core/events';
import { PermissionService } from './core/permissions';
import { Scheduler } from './core/scheduler';
import { Stats } from './core/stats';
import { Storage } from './core/storage';
import { createDiscordClient } from './discord/client';
import { listen, steps } from './discord/events';
import { InteractionRegistry } from './discord/registry';
import { buildHttpServer, type RouteRegistrar } from './http/server';
import { LiveHub } from './http/live';
import { SessionService } from './http/sessions';
import type { Logger } from './logger';
import { AnalyticsService } from './modules/analytics';
import { AutomationService } from './modules/automation';
import { BackupService } from './modules/backups';
import { registerBuilderRoutes } from './modules/builder/routes';
import { BuilderService } from './modules/builder/service';
import { CustomCommandService } from './modules/custom-commands';
import { EmbedService } from './modules/embeds';
import { EventService, GiveawayService } from './modules/giveaways';
import { registerGuildRoutes } from './modules/guild/routes';
import { HealthService } from './modules/health';
import { GithubService, integrationInputSchema } from './modules/integrations/github';
import { registerIntegrationRoutes } from './modules/integrations/routes';
import { LevelingService } from './modules/leveling/service';
import { LogService } from './modules/logging';
import { ServerLog } from './modules/server-log';
import { AppealService } from './modules/moderation/appeals';
import { registerModerationCommands } from './modules/moderation/commands';
import { EvidenceService } from './modules/moderation/evidence';
import { registerModerationRoutes } from './modules/moderation/routes';
import { ModerationService } from './modules/moderation/service';
import { RetentionService } from './modules/retention';
import { registerRoleRoutes } from './modules/roles/routes';
import { RoleService } from './modules/roles/service';
import { AntiNukeService } from './modules/security/antinuke';
import { AntiRaidService } from './modules/security/antiraid';
import { AntiScamService, ScamFeeds } from './modules/security/antiscam';
import { AutoModService } from './modules/security/automod';
import { IncidentService } from './modules/security/incidents';
import { LockdownService } from './modules/security/lockdown';
import { QuarantineService } from './modules/security/quarantine';
import { registerSecurityRoutes } from './modules/security/routes';
import { SuggestionService } from './modules/suggestions';
import { registerTicketRoutes } from './modules/tickets/routes';
import { TicketService } from './modules/tickets/service';
import { registerVerificationRoutes } from './modules/verification/routes';
import { VerificationService } from './modules/verification/service';
import { WelcomeService } from './modules/welcome';
import type { Core } from './types';

export async function createCore(config: Config, log: Logger, database: Database, client: Client = createDiscordClient(config)): Promise<Core> {
  const db = database.db;
  const events = new EventBus(log);
  const configs = new ConfigStore(db, events, log);
  const permissions = new PermissionService(configs);
  const stats = new Stats(db, log);
  const sessions = new SessionService(db, config.SESSION_TTL_HOURS, config.SESSION_IDLE_HOURS);
  const startedAt = new Date();
  const storage = new Storage(config.DATA_DIR);
  await storage.init();
  return {
    config,
    log,
    db,
    database,
    client,
    events,
    scheduler: new Scheduler(db, log),
    configs,
    audit: new AuditLog(db, log),
    stats,
    storage,
    secrets: new SecretBox(config.SESSION_SECRET),
    permissions,
    registry: new InteractionRegistry(log, permissions, stats),
    sessions,
    live: new LiveHub({ config, log, client, sessions, permissions, events, startedAt }),
    startedAt,
  };
}

export function createModules(core: Core) {
  const logs = new LogService(core);
  const serverLog = new ServerLog(core, logs);
  const mod = new ModerationService(core, logs);
  const evidence = new EvidenceService(core);
  const appeals = new AppealService(core, mod, logs);
  const roles = new RoleService(core, logs);
  const verification = new VerificationService(core, logs, mod);
  const incidents = new IncidentService(core, logs);
  const quarantine = new QuarantineService(core, mod);
  const lockdown = new LockdownService(core, incidents, logs);
  const antiraid = new AntiRaidService(core, incidents, verification, quarantine, lockdown);
  const feeds = new ScamFeeds(core);
  const antiscam = new AntiScamService(core, feeds, incidents);
  const automod = new AutoModService(core, logs, mod, antiscam, quarantine);
  const antinuke = new AntiNukeService(core, incidents, quarantine, mod);
  const tickets = new TicketService(core, logs);
  const github = new GithubService(core);
  const welcome = new WelcomeService(core);
  const leveling = new LevelingService(core, automod);
  const suggestions = new SuggestionService(core);
  const giveaways = new GiveawayService(core);
  const events = new EventService(core);
  const embeds = new EmbedService(core, roles);
  const commands = new CustomCommandService(core, roles);
  const automation = new AutomationService(core, roles, mod, logs);
  const analytics = new AnalyticsService(core);
  const health = new HealthService(core, feeds);
  const retention = new RetentionService(core);
  const builder = new BuilderService(core, {
    saveRolePanel: (guild, input, actor, id) => roles.save(guild, input, actor, id),
    publishVerificationPanel: (guild, existing) => verification.publishPanel(guild, null, existing),
    saveTicketPanel: (guild, input, actorId, id) => tickets.savePanel(guild, input, actorId, id),
    createGithubIntegration: async (guildId, input, actorId) => {
      const guild = core.client.guilds.cache.get(guildId)!;
      const r = await github.create(guild, integrationInputSchema.parse(input), actorId);
      return { id: r.integration.id };
    },
  });
  const backups = new BackupService(core, builder);
  return {
    logs, serverLog, mod, evidence, appeals, roles, verification, incidents, quarantine, lockdown, antiraid, feeds, antiscam, automod, antinuke,
    tickets, github, welcome, leveling, suggestions, giveaways, events, embeds, commands, automation, analytics, health, retention, builder, backups,
  };
}
export type Modules = ReturnType<typeof createModules>;

function registerInteractions(core: Core, m: Modules): void {
  registerModerationCommands(core.registry, m.mod, m.evidence, m.roles);
  m.roles.registerComponents(core.registry);
  m.verification.registerComponents(core.registry);
  m.tickets.registerInteractions(core.registry);
  m.leveling.registerCommands(core.registry);
  m.suggestions.registerInteractions(core.registry);
  m.giveaways.registerInteractions(core.registry);
  m.commands.register(core.registry);
}

function routeRegistrars(core: Core, m: Modules): RouteRegistrar[] {
  return [
    (app, g) => registerGuildRoutes(app, g, core, m.roles),
    (app, g) => registerModerationRoutes(app, g, core, { mod: m.mod, evidence: m.evidence, appeals: m.appeals, roles: m.roles }),
    (app, g) => registerRoleRoutes(app, g, core, m.roles),
    (app, g) => registerVerificationRoutes(app, g, m.verification),
    (app, g) => registerSecurityRoutes(app, g, core, m),
    (app, g) => registerBuilderRoutes(app, g, m.builder, (guild, label, actorId) => m.backups.create(guild, 'pre_build', label, actorId)),
    (app, g) => registerTicketRoutes(app, g, core, m.tickets),
    (app, g) => registerIntegrationRoutes(app, g, m.github),
    (app, g) => m.welcome.registerRoutes(app, g),
    (app, g) => m.leveling.registerRoutes(app, g),
    (app, g) => m.suggestions.registerRoutes(app, g),
    (app, g) => m.giveaways.registerRoutes(app, g),
    (app, g) => m.events.registerRoutes(app, g),
    (app, g) => m.embeds.registerRoutes(app, g),
    (app, g) => m.commands.registerRoutes(app, g),
    (app, g) => m.automation.registerRoutes(app, g),
    (app, g) => m.analytics.registerRoutes(app, g),
    (app, g) => m.backups.registerRoutes(app, g),
    (app, g) => m.health.registerRoutes(app, g),
    (app, g) => m.retention.registerRoutes(app, g),
  ];
}

async function upsertGuild(core: Core, guild: { id: string; name: string; icon: string | null; ownerId: string }): Promise<void> {
  await core.db
    .insert(guilds)
    .values({ id: guild.id, name: guild.name, icon: guild.icon, ownerId: guild.ownerId })
    .onConflictDoUpdate({ target: guilds.id, set: { name: guild.name, icon: guild.icon, ownerId: guild.ownerId, leftAt: null, updatedAt: new Date() } });
}

function wireDiscordEvents(core: Core, m: Modules): void {
  const { client, log } = core;

  listen(client, log, Events.ClientReady, async (c) => {
    log.info({ user: c.user.tag, guilds: c.guilds.cache.size }, 'Discord gateway ready');
    await core.registry.syncGlobalCommands(c, core.db).catch((err) => log.error({ err }, 'Slash command registration failed'));
    for (const guild of c.guilds.cache.values()) {
      await upsertGuild(core, guild);
      // Small/medium guilds: keep the full member list cached (anti-raid, members page, permissions).
      if (guild.memberCount <= 25_000) await guild.members.fetch().catch((err) => log.warn({ err, guildId: guild.id }, 'Member fetch failed'));
      await m.antiraid.cacheInvites(guild);
      core.stats.gauge(guild.id, 'members.total', guild.memberCount);
    }
    await m.leveling.start();
  });
  listen(client, log, Events.GuildCreate, async (guild) => {
    await upsertGuild(core, guild);
    await guild.members.fetch().catch(() => undefined);
    await m.antiraid.cacheInvites(guild);
  });
  listen(client, log, Events.GuildDelete, async (guild) => {
    await core.db.update(guilds).set({ leftAt: new Date() }).where(eq(guilds.id, guild.id));
    core.configs.invalidate(guild.id);
  });
  listen(client, log, Events.GuildUpdate, (_old, guild) => upsertGuild(core, guild));
  listen(client, log, Events.InteractionCreate, (i) => core.registry.handle(i));

  listen(client, log, Events.GuildMemberAdd, async (member) => {
    void m.serverLog.memberJoined(member);
    core.stats.inc(member.guild.id, 'members.join');
    core.stats.gauge(member.guild.id, 'members.total', member.guild.memberCount);
    core.events.emit('member.joined', { guildId: member.guild.id, userId: member.id });
    const ctx = { guildId: member.guild.id, userId: member.id };
    await m.antiraid.onMemberJoin(member).catch((err) => log.error({ err, ...ctx }, 'Anti-raid failed'));
    if (await m.quarantine.onMemberJoin(member).catch(() => false)) return;
    await steps(
      log,
      ctx,
      () => m.verification.onMemberJoin(member),
      () => m.roles.onMemberJoin(member),
      () => m.welcome.onJoin(member),
      () => m.automation.dispatch({ type: 'member_join', guildId: member.guild.id, userId: member.id }),
    );
  });
  listen(client, log, Events.GuildMemberRemove, async (member) => {
    void m.serverLog.memberLeft(member);
    core.stats.inc(member.guild.id, 'members.leave');
    core.stats.gauge(member.guild.id, 'members.total', member.guild.memberCount);
    core.events.emit('member.left', { guildId: member.guild.id, userId: member.id });
    await steps(log, { guildId: member.guild.id }, () => m.welcome.onLeave(member), () => m.automation.dispatch({ type: 'member_leave', guildId: member.guild.id, userId: member.id }));
  });
  listen(client, log, Events.GuildMemberUpdate, async (oldMember, member) => {
    if (oldMember.pending && !member.pending) await m.roles.applyAutoRoles(member.guild.id, member.id, false);
    if (oldMember.partial) {
      core.events.emit('permissions.changed', { guildId: member.guild.id, userId: member.id });
      return;
    }
    const added = member.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
    const removed = oldMember.roles.cache.filter((r) => !member.roles.cache.has(r.id));
    if (!added.size && !removed.size) return;
    core.events.emit('permissions.changed', { guildId: member.guild.id, userId: member.id });
    for (const role of added.values()) {
      await m.automation.dispatch({ type: 'role_added', guildId: member.guild.id, userId: member.id, roleId: role.id, causedByAutomation: m.automation.wasAutomationRoleChange(member.guild.id, member.id, role.id) });
    }
    for (const role of removed.values()) {
      await m.automation.dispatch({ type: 'role_removed', guildId: member.guild.id, userId: member.id, roleId: role.id, causedByAutomation: m.automation.wasAutomationRoleChange(member.guild.id, member.id, role.id) });
    }
  });
  listen(client, log, Events.GuildAuditLogEntryCreate, (entry, guild) => m.antinuke.onAuditLogEntry(entry, guild));
  listen(client, log, Events.GuildAuditLogEntryCreate, (entry, guild) => m.serverLog.auditEntry(entry, guild));
  listen(client, log, Events.MessageDelete, (message) => m.serverLog.messageDeleted(message));
  listen(client, log, Events.MessageUpdate, (before, after) => m.serverLog.messageEdited(before, after));
  listen(client, log, Events.MessageBulkDelete, (messages, channel) => m.serverLog.messagesBulkDeleted(messages, channel));
  listen(client, log, Events.InviteCreate, (invite) => m.antiraid.onInviteCreate(invite));
  listen(client, log, Events.InviteDelete, (invite) => m.antiraid.onInviteDelete(invite));

  listen(client, log, Events.MessageCreate, async (message) => {
    if (!message.inGuild() || message.author.bot || message.webhookId) return;
    core.stats.inc(message.guildId, 'messages', message.channelId);
    const privacy = await core.configs.get(message.guildId, 'privacy');
    if (privacy.collectActivity) core.stats.userActivity(message.guildId, message.author.id, { messages: 1 });
    if (await m.automod.handle(message)) return;
    await steps(
      log,
      { guildId: message.guildId },
      () => m.tickets.onMessage(message),
      () => m.commands.onMessage(message),
      () => m.leveling.onMessage(message),
      () => m.automation.dispatch({ type: 'message_contains', guildId: message.guildId, userId: message.author.id, channelId: message.channelId, messageId: message.id, content: message.content }),
    );
  });

  listen(client, log, Events.MessageReactionAdd, async (reaction, user) => {
    if (user.bot || !reaction.message.guildId) return;
    const guild = client.guilds.cache.get(reaction.message.guildId);
    if (!guild) return;
    await m.roles.handleReaction(guild, reaction.message.id, reaction.emoji, user.id, true);
    await m.automation.dispatch({ type: 'reaction_add', guildId: guild.id, userId: user.id, channelId: reaction.message.channelId, messageId: reaction.message.id, emoji: reaction.emoji.id ?? reaction.emoji.name ?? '' });
  });
  listen(client, log, Events.MessageReactionRemove, async (reaction, user) => {
    if (user.bot || !reaction.message.guildId) return;
    const guild = client.guilds.cache.get(reaction.message.guildId);
    if (guild) await m.roles.handleReaction(guild, reaction.message.id, reaction.emoji, user.id, false);
  });
  listen(client, log, Events.VoiceStateUpdate, async (oldState, newState) => {
    m.leveling.onVoiceState(oldState, newState);
    if (!oldState.channelId && newState.channelId && newState.member && !newState.member.user.bot) {
      await m.automation.dispatch({ type: 'voice_join', guildId: newState.guild.id, userId: newState.member.id, channelId: newState.channelId });
    }
  });
  listen(client, log, Events.ThreadCreate, (thread, newlyCreated) => m.suggestions.onThreadCreate(thread, newlyCreated));
  listen(client, log, Events.GuildScheduledEventCreate, (event) => m.events.onCreate(event));
  listen(client, log, Events.GuildScheduledEventUpdate, (_old, event) => m.events.scheduleReminders(event));
  listen(client, log, Events.GuildScheduledEventDelete, (event) => m.events.scheduleReminders(event));
  listen(client, log, Events.AutoModerationActionExecution, (execution) => {
    core.stats.inc(execution.guild.id, 'automod.native', String(execution.ruleTriggerType));
  });

  // Internal events that feed automations.
  core.events.on('member.verified', (p) => m.automation.dispatch({ type: 'member_verified', guildId: p.guildId, userId: p.userId }));
  core.events.on('level.up', (p) => m.automation.dispatch({ type: 'level_up', guildId: p.guildId, userId: p.userId, level: p.level, channelId: p.channelId }));
  core.events.on('ticket.updated', async (p) => {
    if (p.status !== 'open') return;
    const [t] = await core.db.select({ openerId: ticketsTable.openerId, channelId: ticketsTable.channelId, createdAt: ticketsTable.createdAt }).from(ticketsTable).where(eq(ticketsTable.id, p.ticketId));
    if (t && Date.now() - t.createdAt.getTime() < 60_000) await m.automation.dispatch({ type: 'ticket_opened', guildId: p.guildId, userId: t.openerId, channelId: t.channelId });
  });
  core.events.on('member.verified', (p) => m.roles.applyAutoRoles(p.guildId, p.userId, false));
}

async function scheduleSystemJobs(core: Core, m: Modules): Promise<void> {
  await m.tickets.start();
  await m.github.start();
  await m.automation.start();
  await m.backups.start();
  await m.retention.start();
  core.scheduler.register('system.sessions-cleanup', async () => {
    const removed = await core.sessions.cleanup();
    if (removed) core.log.info({ removed }, 'Expired sessions removed');
    await core.scheduler.schedule('system.sessions-cleanup', {}, { runAt: new Date(Date.now() + 6 * 3_600_000), uniqueKey: 'system:sessions-cleanup' });
  });
  await core.scheduler.schedule('system.sessions-cleanup', {}, { uniqueKey: 'system:sessions-cleanup' });
  if (core.config.scamFeeds.length) await core.scheduler.schedule('antiscam.feeds', {}, { uniqueKey: 'system:antiscam-feeds' });
}

export interface App {
  core: Core;
  modules: Modules;
  http: FastifyInstance;
  start(opts?: { listen?: boolean }): Promise<void>;
  stop(): Promise<void>;
}

export async function createApp(config: Config, log: Logger, database: Database, client?: Client): Promise<App> {
  const core = await createCore(config, log, database, client);
  const modules = createModules(core);
  registerInteractions(core, modules);
  wireDiscordEvents(core, modules);
  const http = await buildHttpServer(core, routeRegistrars(core, modules));
  let stopped = false;

  return {
    core,
    modules,
    http,
    async start(opts = {}) {
      await scheduleSystemJobs(core, modules);
      await core.scheduler.start();
      core.stats.start();
      if (opts.listen !== false) await http.listen({ host: config.HOST, port: config.PORT });
      else await http.ready();
      if (config.discordEnabled) {
        await core.client.login(config.DISCORD_TOKEN);
      } else {
        log.warn('DISCORD_TOKEN is not set: running without the Discord bot (dashboard API only)');
      }
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      log.info('Shutting down');
      core.live.close();
      await http.close().catch(() => undefined);
      modules.antiraid.stop();
      modules.leveling.stop();
      modules.health.stop();
      await core.scheduler.stop();
      await core.stats.stop();
      await core.client.destroy();
      await database.close();
    },
  };
}
