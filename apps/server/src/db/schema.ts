import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/**
 * Database schema. Column names are written in camelCase and stored in snake_case
 * (drizzle `casing: 'snake_case'`). Every guild-scoped table carries `guild_id`, and every query
 * filters by it (multi-tenant isolation).
 */

const ts = () => timestamp({ withTimezone: true, mode: 'date' });
const created = () => ts().notNull().defaultNow();
const pk = () => integer().primaryKey().generatedAlwaysAsIdentity();

// ── Core ────────────────────────────────────────────────────────────────────────────────────
export const guilds = pgTable('guilds', {
  id: text().primaryKey(),
  name: text().notNull(),
  icon: text(),
  ownerId: text().notNull(),
  joinedAt: created(),
  leftAt: ts(),
  updatedAt: created(),
});

export const moduleConfigs = pgTable(
  'module_configs',
  {
    guildId: text().notNull(),
    module: text().notNull(),
    config: jsonb().notNull(),
    version: integer().notNull().default(1),
    updatedBy: text(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.module] })],
);

export const configRevisions = pgTable(
  'config_revisions',
  {
    id: pk(),
    guildId: text().notNull(),
    module: text().notNull(),
    version: integer().notNull(),
    config: jsonb().notNull(),
    actorId: text(),
    createdAt: created(),
  },
  (t) => [index('config_revisions_lookup').on(t.guildId, t.module, t.version)],
);

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 of the session token; the token itself is only in the user's cookie. */
    id: text().primaryKey(),
    userId: text().notNull(),
    user: jsonb().notNull(),
    csrfToken: text().notNull(),
    authenticatedAt: ts().notNull(),
    createdAt: created(),
    lastSeenAt: created(),
    expiresAt: ts().notNull(),
    ip: text(),
    userAgent: text(),
  },
  (t) => [index('sessions_user').on(t.userId), index('sessions_expiry').on(t.expiresAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    guildId: text(),
    actorId: text(),
    actorType: text().notNull(),
    source: text().notNull(),
    action: text().notNull(),
    targetType: text(),
    targetId: text(),
    details: jsonb().notNull().default({}),
    ip: text(),
    createdAt: created(),
  },
  (t) => [index('audit_guild_time').on(t.guildId, t.createdAt), index('audit_guild_action').on(t.guildId, t.action)],
);

export const guildCounters = pgTable(
  'guild_counters',
  { guildId: text().notNull(), name: text().notNull(), value: integer().notNull().default(0) },
  (t) => [primaryKey({ columns: [t.guildId, t.name] })],
);

export const jobs = pgTable(
  'jobs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    type: text().notNull(),
    guildId: text(),
    payload: jsonb().notNull().default({}),
    runAt: ts().notNull(),
    status: text().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(5),
    lastError: text(),
    lockedAt: ts(),
    uniqueKey: text(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    index('jobs_due').on(t.status, t.runAt),
    index('jobs_guild').on(t.guildId, t.type),
    // Only one *pending* job per key; a running job may schedule its own successor.
    uniqueIndex('jobs_unique_pending').on(t.uniqueKey).where(sql`status = 'pending'`),
  ],
);

export const systemState = pgTable('system_state', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: created(),
});

export const uploads = pgTable(
  'uploads',
  {
    id: text().primaryKey(),
    guildId: text().notNull(),
    kind: text().notNull(),
    filename: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    createdBy: text().notNull(),
    createdAt: created(),
  },
  (t) => [index('uploads_guild').on(t.guildId, t.kind)],
);

// ── Moderation ──────────────────────────────────────────────────────────────────────────────
export const modCases = pgTable(
  'mod_cases',
  {
    id: pk(),
    guildId: text().notNull(),
    caseNumber: integer().notNull(),
    type: text().notNull(),
    targetId: text().notNull(),
    targetTag: text().notNull(),
    moderatorId: text().notNull(),
    moderatorTag: text().notNull(),
    reason: text(),
    durationSeconds: integer(),
    expiresAt: ts(),
    status: text().notNull().default('active'),
    source: text().notNull(),
    error: text(),
    refCaseId: integer(),
    metadata: jsonb().notNull().default({}),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    uniqueIndex('cases_number').on(t.guildId, t.caseNumber),
    index('cases_target').on(t.guildId, t.targetId),
    index('cases_type_time').on(t.guildId, t.type, t.createdAt),
    index('cases_moderator').on(t.guildId, t.moderatorId),
  ],
);

export const caseEvidence = pgTable(
  'case_evidence',
  {
    id: pk(),
    guildId: text().notNull(),
    caseId: integer().notNull(),
    kind: text().notNull(),
    filename: text(),
    mime: text(),
    size: integer(),
    storageKey: text(),
    url: text(),
    addedBy: text().notNull(),
    createdAt: created(),
  },
  (t) => [index('evidence_case').on(t.guildId, t.caseId)],
);

export const appeals = pgTable(
  'appeals',
  {
    id: pk(),
    guildId: text().notNull(),
    caseId: integer(),
    userId: text().notNull(),
    userTag: text().notNull(),
    answers: jsonb().notNull(),
    status: text().notNull().default('pending'),
    reviewerId: text(),
    reviewNote: text(),
    createdAt: created(),
    reviewedAt: ts(),
  },
  (t) => [index('appeals_status').on(t.guildId, t.status), index('appeals_user').on(t.guildId, t.userId)],
);

// ── Security ────────────────────────────────────────────────────────────────────────────────
export const securityIncidents = pgTable(
  'security_incidents',
  {
    id: pk(),
    guildId: text().notNull(),
    kind: text().notNull(),
    severity: text().notNull(),
    status: text().notNull().default('open'),
    title: text().notNull(),
    summary: text().notNull(),
    actorId: text(),
    observeOnly: boolean().notNull().default(false),
    details: jsonb().notNull().default({}),
    actions: jsonb().notNull().default([]),
    createdAt: created(),
    updatedAt: created(),
    resolvedAt: ts(),
    resolvedBy: text(),
  },
  (t) => [index('incidents_time').on(t.guildId, t.createdAt), index('incidents_status').on(t.guildId, t.status)],
);

export const lockdowns = pgTable(
  'lockdowns',
  {
    id: pk(),
    guildId: text().notNull(),
    status: text().notNull(),
    trigger: text().notNull(),
    reason: text(),
    activatedBy: text().notNull(),
    activatedAt: created(),
    expiresAt: ts(),
    liftedAt: ts(),
    liftedBy: text(),
    snapshot: jsonb().notNull().default({}),
    options: jsonb().notNull().default({}),
    result: jsonb().notNull().default({}),
  },
  (t) => [index('lockdowns_status').on(t.guildId, t.status)],
);

export const quarantines = pgTable(
  'quarantines',
  {
    id: pk(),
    guildId: text().notNull(),
    userId: text().notNull(),
    rolesBefore: jsonb().notNull().default([]),
    reason: text().notNull(),
    source: text().notNull(),
    incidentId: integer(),
    status: text().notNull().default('active'),
    createdBy: text(),
    createdAt: created(),
    releasedAt: ts(),
    releasedBy: text(),
  },
  (t) => [index('quarantine_user').on(t.guildId, t.userId, t.status)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: pk(),
    guildId: text().notNull(),
    userId: text().notNull(),
    status: text().notNull(),
    riskScore: integer().notNull().default(0),
    riskReasons: jsonb().notNull().default([]),
    method: text(),
    attempts: integer().notNull().default(0),
    challenge: jsonb(),
    reviewerId: text(),
    createdAt: created(),
    completedAt: ts(),
    expiresAt: ts(),
  },
  (t) => [index('verifications_user').on(t.guildId, t.userId), index('verifications_status').on(t.guildId, t.status)],
);

// ── Roles ───────────────────────────────────────────────────────────────────────────────────
export const rolePanels = pgTable(
  'role_panels',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    kind: text().notNull().default('components'),
    channelId: text(),
    messageId: text(),
    payload: jsonb().notNull(),
    reactions: jsonb().notNull().default([]),
    settings: jsonb().notNull().default({}),
    createdBy: text(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('role_panels_guild').on(t.guildId), index('role_panels_message').on(t.messageId)],
);

export const tempRoles = pgTable(
  'temp_roles',
  {
    id: pk(),
    guildId: text().notNull(),
    userId: text().notNull(),
    roleId: text().notNull(),
    expiresAt: ts().notNull(),
    assignedBy: text().notNull(),
    reason: text(),
    status: text().notNull().default('active'),
    createdAt: created(),
  },
  (t) => [index('temp_roles_status').on(t.guildId, t.status)],
);

// ── Tickets ─────────────────────────────────────────────────────────────────────────────────
export const tickets = pgTable(
  'tickets',
  {
    id: pk(),
    guildId: text().notNull(),
    number: integer().notNull(),
    categoryKey: text().notNull(),
    openerId: text().notNull(),
    openerTag: text().notNull(),
    channelId: text(),
    status: text().notNull().default('open'),
    priority: text().notNull().default('normal'),
    claimedBy: text(),
    subject: text(),
    answers: jsonb().notNull().default([]),
    addedMembers: jsonb().notNull().default([]),
    createdAt: created(),
    firstResponseAt: ts(),
    lastActivityAt: created(),
    warnedInactiveAt: ts(),
    closedAt: ts(),
    closedBy: text(),
    closeReason: text(),
    rating: smallint(),
    ratingComment: text(),
    transcriptKey: text(),
    transcriptMessages: integer(),
  },
  (t) => [
    uniqueIndex('tickets_number').on(t.guildId, t.number),
    index('tickets_status').on(t.guildId, t.status),
    index('tickets_opener').on(t.guildId, t.openerId),
    index('tickets_channel').on(t.channelId),
  ],
);

export const ticketPanels = pgTable(
  'ticket_panels',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    channelId: text(),
    messageId: text(),
    payload: jsonb().notNull(),
    style: text().notNull().default('buttons'),
    categoryKeys: jsonb().notNull().default([]),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('ticket_panels_guild').on(t.guildId)],
);

// ── Suggestions ─────────────────────────────────────────────────────────────────────────────
export const suggestions = pgTable(
  'suggestions',
  {
    id: pk(),
    guildId: text().notNull(),
    number: integer().notNull(),
    authorId: text().notNull(),
    authorTag: text().notNull(),
    title: text(),
    content: text().notNull(),
    status: text().notNull().default('pending'),
    channelId: text(),
    messageId: text(),
    threadId: text(),
    upvotes: integer().notNull().default(0),
    downvotes: integer().notNull().default(0),
    staffNote: text(),
    reviewedBy: text(),
    duplicateOf: integer(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    uniqueIndex('suggestions_number').on(t.guildId, t.number),
    index('suggestions_status').on(t.guildId, t.status),
    index('suggestions_message').on(t.messageId),
    index('suggestions_thread').on(t.threadId),
  ],
);

export const suggestionVotes = pgTable(
  'suggestion_votes',
  { suggestionId: integer().notNull(), userId: text().notNull(), value: smallint().notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.suggestionId, t.userId] })],
);

// ── Leveling ────────────────────────────────────────────────────────────────────────────────
export const memberXp = pgTable(
  'member_xp',
  {
    guildId: text().notNull(),
    userId: text().notNull(),
    xp: integer().notNull().default(0),
    level: integer().notNull().default(0),
    messages: integer().notNull().default(0),
    voiceMinutes: integer().notNull().default(0),
    lastXpAt: ts(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.userId] }), index('member_xp_rank').on(t.guildId, t.xp)],
);

export const seasons = pgTable(
  'seasons',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    status: text().notNull().default('active'),
    startedAt: created(),
    endedAt: ts(),
    leaderboard: jsonb().notNull().default([]),
  },
  (t) => [index('seasons_guild').on(t.guildId, t.status)],
);

export const seasonXp = pgTable(
  'season_xp',
  { seasonId: integer().notNull(), guildId: text().notNull(), userId: text().notNull(), xp: integer().notNull().default(0) },
  (t) => [primaryKey({ columns: [t.seasonId, t.userId] }), index('season_xp_rank').on(t.seasonId, t.xp)],
);

export const birthdays = pgTable(
  'birthdays',
  {
    guildId: text().notNull(),
    userId: text().notNull(),
    month: smallint().notNull(),
    day: smallint().notNull(),
    lastCelebratedYear: smallint(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.userId] }), index('birthdays_date').on(t.guildId, t.month, t.day)],
);

// ── Giveaways / polls ───────────────────────────────────────────────────────────────────────
export const giveaways = pgTable(
  'giveaways',
  {
    id: pk(),
    guildId: text().notNull(),
    channelId: text().notNull(),
    messageId: text(),
    prize: text().notNull(),
    description: text(),
    winnerCount: integer().notNull().default(1),
    endsAt: ts().notNull(),
    status: text().notNull().default('running'),
    requirements: jsonb().notNull().default({}),
    hostId: text().notNull(),
    winners: jsonb().notNull().default([]),
    entryCount: integer().notNull().default(0),
    createdAt: created(),
    endedAt: ts(),
  },
  (t) => [index('giveaways_status').on(t.guildId, t.status), index('giveaways_message').on(t.messageId)],
);

export const giveawayEntries = pgTable(
  'giveaway_entries',
  { giveawayId: integer().notNull(), userId: text().notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.giveawayId, t.userId] })],
);

export const polls = pgTable(
  'polls',
  {
    id: pk(),
    guildId: text().notNull(),
    channelId: text().notNull(),
    messageId: text(),
    question: text().notNull(),
    answers: jsonb().notNull(),
    multiselect: boolean().notNull().default(false),
    endsAt: ts().notNull(),
    status: text().notNull().default('running'),
    results: jsonb(),
    createdBy: text().notNull(),
    createdAt: created(),
  },
  (t) => [index('polls_guild').on(t.guildId, t.status)],
);

// ── Messages, embeds, automation ────────────────────────────────────────────────────────────
export const embedTemplates = pgTable(
  'embed_templates',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    payload: jsonb().notNull(),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('embed_templates_guild').on(t.guildId)],
);

export const managedMessages = pgTable(
  'managed_messages',
  {
    id: pk(),
    guildId: text().notNull(),
    channelId: text().notNull(),
    messageId: text().notNull(),
    source: text().notNull(),
    sourceId: text(),
    payload: jsonb().notNull(),
    createdBy: text(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('managed_messages_guild').on(t.guildId, t.source), uniqueIndex('managed_messages_message').on(t.messageId)],
);

export const scheduledMessages = pgTable(
  'scheduled_messages',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    channelId: text().notNull(),
    payload: jsonb().notNull(),
    mode: text().notNull(),
    runAt: ts(),
    cron: text(),
    timezone: text().notNull().default('UTC'),
    enabled: boolean().notNull().default(true),
    lastRunAt: ts(),
    nextRunAt: ts(),
    lastError: text(),
    runCount: integer().notNull().default(0),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('scheduled_guild').on(t.guildId)],
);

export const customCommands = pgTable(
  'custom_commands',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(''),
    kind: text().notNull(),
    matchType: text().notNull().default('exact'),
    response: jsonb().notNull(),
    actions: jsonb().notNull().default([]),
    ephemeral: boolean().notNull().default(false),
    allowedRoleIds: jsonb().notNull().default([]),
    allowedChannelIds: jsonb().notNull().default([]),
    requiredPermissions: jsonb().notNull().default([]),
    cooldownSeconds: integer().notNull().default(0),
    cooldownScope: text().notNull().default('user'),
    enabled: boolean().notNull().default(true),
    discordCommandId: text(),
    uses: integer().notNull().default(0),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [uniqueIndex('custom_commands_name').on(t.guildId, t.kind, t.name)],
);

export const automations = pgTable(
  'automations',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    trigger: jsonb().notNull(),
    conditions: jsonb().notNull().default([]),
    actions: jsonb().notNull().default([]),
    maxRunsPerHour: integer().notNull().default(60),
    runCount: integer().notNull().default(0),
    lastRunAt: ts(),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('automations_guild').on(t.guildId)],
);

export const automationRuns = pgTable(
  'automation_runs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    guildId: text().notNull(),
    automationId: integer().notNull(),
    event: text().notNull(),
    dryRun: boolean().notNull().default(false),
    status: text().notNull(),
    steps: jsonb().notNull().default([]),
    error: text(),
    durationMs: integer().notNull().default(0),
    createdAt: created(),
  },
  (t) => [index('automation_runs_lookup').on(t.guildId, t.automationId, t.createdAt)],
);

// ── Integrations ────────────────────────────────────────────────────────────────────────────
export const integrations = pgTable(
  'integrations',
  {
    id: pk(),
    guildId: text().notNull(),
    kind: text().notNull(),
    repo: text().notNull(),
    channelId: text().notNull(),
    events: jsonb().notNull().default([]),
    filters: jsonb().notNull().default({}),
    mentionRoleId: text(),
    template: jsonb(),
    enabled: boolean().notNull().default(true),
    pollEnabled: boolean().notNull().default(true),
    webhookSecretEnc: text(),
    state: jsonb().notNull().default({}),
    lastEventAt: ts(),
    lastCheckedAt: ts(),
    lastError: text(),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('integrations_guild').on(t.guildId), index('integrations_repo').on(t.repo)],
);

export const integrationDeliveries = pgTable(
  'integration_deliveries',
  { integrationId: integer().notNull(), externalId: text().notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.integrationId, t.externalId] })],
);

// ── Backups / builder ───────────────────────────────────────────────────────────────────────
export const backups = pgTable(
  'backups',
  {
    id: pk(),
    guildId: text().notNull(),
    kind: text().notNull(),
    label: text(),
    data: jsonb().notNull(),
    sizeBytes: integer().notNull(),
    checksum: text().notNull(),
    schemaVersion: integer().notNull(),
    createdBy: text(),
    createdAt: created(),
    verifiedAt: ts(),
  },
  (t) => [index('backups_guild').on(t.guildId, t.createdAt)],
);

export const builderRuns = pgTable(
  'builder_runs',
  {
    id: pk(),
    guildId: text().notNull(),
    source: text().notNull(),
    sourceRef: text(),
    status: text().notNull(),
    options: jsonb().notNull().default({}),
    plan: jsonb().notNull().default([]),
    results: jsonb().notNull().default([]),
    actorId: text().notNull(),
    createdAt: created(),
    startedAt: ts(),
    finishedAt: ts(),
  },
  (t) => [index('builder_runs_guild').on(t.guildId, t.createdAt)],
);

export const serverTemplates = pgTable(
  'server_templates',
  {
    id: pk(),
    guildId: text().notNull(),
    name: text().notNull(),
    data: jsonb().notNull(),
    createdBy: text().notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [index('server_templates_guild').on(t.guildId)],
);

export const builderBindings = pgTable(
  'builder_bindings',
  {
    guildId: text().notNull(),
    scope: text().notNull(),
    key: text().notNull(),
    kind: text().notNull(),
    discordId: text().notNull(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.scope, t.key] })],
);

// ── Statistics (aggregated) ─────────────────────────────────────────────────────────────────
export const statsDaily = pgTable(
  'stats_daily',
  {
    guildId: text().notNull(),
    day: date({ mode: 'string' }).notNull(),
    metric: text().notNull(),
    dim: text().notNull().default(''),
    value: bigint({ mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.day, t.metric, t.dim] })],
);

export const activityDaily = pgTable(
  'activity_daily',
  {
    guildId: text().notNull(),
    day: date({ mode: 'string' }).notNull(),
    userId: text().notNull(),
    messages: integer().notNull().default(0),
    voiceMinutes: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.day, t.userId] })],
);
