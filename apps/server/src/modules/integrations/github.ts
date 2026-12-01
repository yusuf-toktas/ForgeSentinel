import type { Guild } from 'discord.js';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { hmacSha256, randomToken, safeEqual } from '../../core/crypto';
import { safeFetch } from '../../core/safe-fetch';
import { integrationDeliveries, integrations, systemState } from '../../db/schema';
import { buildMessage, COLORS, sendableChannel } from '../../discord/utils';
import type { Core } from '../../types';
import { ModerationError } from '../moderation/service';

export type IntegrationRow = typeof integrations.$inferSelect;
export const GITHUB_EVENTS = ['release', 'prerelease', 'issues', 'pull_requests'] as const;

export const integrationInputSchema = z.object({
  repo: z.string().trim().regex(/^[\w.-]{1,100}\/[\w.-]{1,100}$/, 'Use owner/repository'),
  channelId: z.string().regex(/^\d{15,21}$/),
  events: z.array(z.enum(GITHUB_EVENTS)).min(1),
  mentionRoleId: z.string().regex(/^\d{15,21}$/).nullable().default(null),
  pollEnabled: z.boolean().default(true),
  enabled: z.boolean().default(true),
  filters: z.object({ labels: z.array(z.string().max(50)).max(20).default([]), ignoreDrafts: z.boolean().default(true) }).prefault({}),
});
export type IntegrationInput = z.infer<typeof integrationInputSchema>;

interface GhItem {
  kind: 'release' | 'prerelease' | 'issue' | 'pull_request';
  externalId: string;
  action: string;
  repo: string;
  number?: number;
  title: string;
  url: string;
  body?: string | null;
  author?: string;
  labels?: string[];
  draft?: boolean;
  at: string;
}

const eventOf = (item: GhItem): (typeof GITHUB_EVENTS)[number] => (item.kind === 'issue' ? 'issues' : item.kind === 'pull_request' ? 'pull_requests' : item.kind);

/**
 * GitHub integration. Webhooks are verified with HMAC-SHA256 (X-Hub-Signature-256) using a
 * per-repository secret stored encrypted; polling (ETag, conditional requests) is the fallback
 * when webhooks are not configured. Every item is announced at most once per integration.
 */
export class GithubService {
  constructor(private readonly core: Core) {
    core.scheduler.register('integrations.github.poll', async () => {
      await this.pollAll();
      await core.scheduler.schedule('integrations.github.poll', {}, { runAt: new Date(Date.now() + 15 * 60_000), uniqueKey: 'system:github-poll' });
    });
  }

  async start(): Promise<void> {
    await this.core.scheduler.schedule('integrations.github.poll', {}, { runAt: new Date(Date.now() + 60_000), uniqueKey: 'system:github-poll' });
  }

  async list(guildId: string) {
    const rows = await this.core.db.select().from(integrations).where(eq(integrations.guildId, guildId)).orderBy(asc(integrations.id));
    return rows.map((r) => this.dto(r, rows));
  }

  /** Webhooks are per guild + repository: the URL points at the lowest-id integration for that pair. */
  private hookIdFor(row: IntegrationRow, all: IntegrationRow[]): number {
    return Math.min(...all.filter((r) => r.guildId === row.guildId && r.repo.toLowerCase() === row.repo.toLowerCase()).map((r) => r.id));
  }

  dto(row: IntegrationRow, all: IntegrationRow[]) {
    const { webhookSecretEnc: _secret, state: _state, ...rest } = row;
    return { ...rest, webhookUrl: new URL(`/api/webhooks/github/${this.hookIdFor(row, all)}`, this.core.config.publicUrl).toString() };
  }

  async create(guild: Guild, input: IntegrationInput, actorId: string): Promise<{ integration: ReturnType<GithubService['dto']>; webhookSecret: string | null }> {
    if (!sendableChannel(guild, input.channelId)) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    const sameRepo = await this.core.db.select().from(integrations).where(and(eq(integrations.guildId, guild.id), eq(integrations.repo, input.repo)));
    const secret = sameRepo[0]?.webhookSecretEnc ? null : randomToken(24);
    const [row] = await this.core.db
      .insert(integrations)
      .values({
        guildId: guild.id,
        kind: 'github',
        repo: input.repo,
        channelId: input.channelId,
        events: input.events,
        filters: input.filters,
        mentionRoleId: input.mentionRoleId,
        pollEnabled: input.pollEnabled,
        enabled: input.enabled,
        webhookSecretEnc: sameRepo[0]?.webhookSecretEnc ?? this.core.secrets.encrypt(secret!),
        createdBy: actorId,
      })
      .returning();
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'integrations.create', targetType: 'integration', targetId: String(row!.id), details: { repo: input.repo, events: input.events } });
    const all = await this.core.db.select().from(integrations).where(eq(integrations.guildId, guild.id));
    return { integration: this.dto(row!, all), webhookSecret: secret };
  }

  async update(guild: Guild, id: number, input: Partial<IntegrationInput>, actorId: string) {
    const [row] = await this.core.db
      .update(integrations)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(integrations.guildId, guild.id), eq(integrations.id, id)))
      .returning();
    if (!row) throw new ModerationError('Integration not found', 'not_found');
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: 'user', source: 'dashboard', action: 'integrations.update', targetType: 'integration', targetId: String(id) });
    return row;
  }

  async remove(guildId: string, id: number, actorId: string): Promise<void> {
    const rows = await this.core.db.delete(integrations).where(and(eq(integrations.guildId, guildId), eq(integrations.id, id))).returning();
    if (!rows.length) throw new ModerationError('Integration not found', 'not_found');
    await this.core.db.delete(integrationDeliveries).where(eq(integrationDeliveries.integrationId, id));
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'integrations.delete', targetType: 'integration', targetId: String(id) });
  }

  async rotateSecret(guildId: string, id: number, actorId: string): Promise<string> {
    const [row] = await this.core.db.select().from(integrations).where(and(eq(integrations.guildId, guildId), eq(integrations.id, id)));
    if (!row) throw new ModerationError('Integration not found', 'not_found');
    const secret = randomToken(24);
    await this.core.db.update(integrations).set({ webhookSecretEnc: this.core.secrets.encrypt(secret) }).where(and(eq(integrations.guildId, guildId), eq(integrations.repo, row.repo)));
    await this.core.audit.record({ guildId, actorId, actorType: 'user', source: 'dashboard', action: 'integrations.rotate_secret', targetType: 'integration', targetId: String(id) });
    return secret;
  }

  // ── Webhooks ────────────────────────────────────────────────────────────────────────────
  async handleWebhook(hookId: number, headers: Record<string, string | string[] | undefined>, raw: Buffer): Promise<{ status: number; body: Record<string, unknown> }> {
    const [hook] = await this.core.db.select().from(integrations).where(eq(integrations.id, hookId));
    if (!hook?.webhookSecretEnc) return { status: 404, body: { error: 'unknown hook' } };
    const signature = String(headers['x-hub-signature-256'] ?? '');
    let secret: string;
    try {
      secret = this.core.secrets.decrypt(hook.webhookSecretEnc);
    } catch {
      return { status: 500, body: { error: 'secret unreadable (SESSION_SECRET changed?) — rotate the webhook secret' } };
    }
    if (!signature.startsWith('sha256=') || !safeEqual(signature, `sha256=${hmacSha256(secret, raw)}`)) {
      this.core.log.warn({ hookId }, 'Rejected GitHub webhook with an invalid signature');
      return { status: 401, body: { error: 'invalid signature' } };
    }
    const event = String(headers['x-github-event'] ?? '');
    if (event === 'ping') return { status: 200, body: { ok: true, pong: true } };
    let payload: any;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'invalid JSON' } };
    }
    if (String(payload.repository?.full_name ?? '').toLowerCase() !== hook.repo.toLowerCase()) return { status: 400, body: { error: 'repository mismatch' } };
    const item = this.fromWebhook(event, payload);
    if (!item) return { status: 202, body: { ignored: true } };
    const targets = await this.core.db.select().from(integrations).where(and(eq(integrations.guildId, hook.guildId), eq(integrations.repo, hook.repo)));
    let sent = 0;
    for (const target of targets) if (await this.deliver(target, item)) sent++;
    return { status: 200, body: { ok: true, delivered: sent } };
  }

  private fromWebhook(event: string, p: any): GhItem | null {
    const repo = p.repository?.full_name as string;
    if (event === 'release' && p.action === 'published' && p.release) {
      const r = p.release;
      return { kind: r.prerelease ? 'prerelease' : 'release', externalId: `release:${r.id}`, action: 'published', repo, title: r.name || r.tag_name, url: r.html_url, body: r.body, author: r.author?.login, draft: r.draft, at: r.published_at ?? new Date().toISOString(), number: undefined };
    }
    if (event === 'issues' && ['opened', 'closed', 'reopened'].includes(p.action) && p.issue) {
      const i = p.issue;
      return { kind: 'issue', externalId: `issue:${i.id}:${p.action}`, action: p.action, repo, number: i.number, title: i.title, url: i.html_url, body: i.body, author: p.sender?.login, labels: (i.labels ?? []).map((l: any) => l.name), at: new Date().toISOString() };
    }
    if (event === 'pull_request' && ['opened', 'closed', 'reopened'].includes(p.action) && p.pull_request) {
      const pr = p.pull_request;
      const action = p.action === 'closed' && pr.merged ? 'merged' : p.action;
      return { kind: 'pull_request', externalId: `pr:${pr.id}:${action}`, action, repo, number: pr.number, title: pr.title, url: pr.html_url, body: pr.body, author: p.sender?.login, labels: (pr.labels ?? []).map((l: any) => l.name), draft: pr.draft, at: new Date().toISOString() };
    }
    return null;
  }

  /** Announce once (dedup by integration + external id) if the integration wants this event. */
  private async deliver(row: IntegrationRow, item: GhItem): Promise<boolean> {
    if (!row.enabled || !(row.events as string[]).includes(eventOf(item))) return false;
    const filters = (row.filters ?? {}) as { labels?: string[]; ignoreDrafts?: boolean };
    if (item.draft && filters.ignoreDrafts !== false) return false;
    if (filters.labels?.length && (item.kind === 'issue' || item.kind === 'pull_request') && !item.labels?.some((l) => filters.labels!.includes(l))) return false;
    const inserted = await this.core.db.insert(integrationDeliveries).values({ integrationId: row.id, externalId: item.externalId }).onConflictDoNothing().returning();
    if (!inserted.length) return false;
    const guild = this.core.client.guilds.cache.get(row.guildId);
    const channel = guild ? sendableChannel(guild, row.channelId) : null;
    if (!channel) {
      await this.core.db.update(integrations).set({ lastError: 'Channel unavailable or missing permissions' }).where(eq(integrations.id, row.id));
      return false;
    }
    const icon = { release: '🚀', prerelease: '🧪', issue: '🐞', pull_request: '🔀' }[item.kind];
    const label = { release: 'New release', prerelease: 'Pre-release', issue: `Issue #${item.number} ${item.action}`, pull_request: `Pull request #${item.number} ${item.action}` }[item.kind];
    const mention = row.mentionRoleId && (item.kind === 'release' || item.kind === 'prerelease') ? row.mentionRoleId : null;
    await channel.send(
      buildMessage(
        {
          content: mention ? `<@&${mention}>` : '',
          embeds: [
            {
              title: `${icon} ${label}: ${item.title}`.slice(0, 256),
              url: item.url,
              description: item.body ? truncateMarkdown(item.body, item.kind === 'release' || item.kind === 'prerelease' ? 1500 : 300) : undefined,
              color: item.kind === 'release' ? COLORS.gold : item.kind === 'prerelease' ? COLORS.orange : COLORS.olive,
              footer: { text: `${item.repo}${item.author ? ` · ${item.author}` : ''}` },
              timestamp: true,
              fields: [],
            },
          ],
          rows: [{ components: [{ type: 'button', label: 'Open on GitHub', style: 'secondary', action: { kind: 'link', url: item.url } }] }],
        },
        { allowedMentions: { roles: mention ? [mention] : [] } },
      ),
    );
    await this.core.db.update(integrations).set({ lastEventAt: new Date(), lastError: null }).where(eq(integrations.id, row.id));
    this.core.stats.inc(row.guildId, 'integrations.events', eventOf(item));
    return true;
  }

  // ── Polling fallback ────────────────────────────────────────────────────────────────────
  private async gh(path: string, etag?: string): Promise<{ status: number; etag?: string; data: any }> {
    const res = await safeFetch(`https://api.github.com${path}`, {
      allowedHosts: ['api.github.com'],
      timeoutMs: 15_000,
      maxBytes: 3 * 1024 * 1024,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(this.core.config.GITHUB_TOKEN ? { authorization: `Bearer ${this.core.config.GITHUB_TOKEN}` } : {}),
        ...(etag ? { 'if-none-match': etag } : {}),
      },
    });
    return { status: res.status, etag: res.headers.get('etag') ?? undefined, data: res.status === 200 ? JSON.parse(res.body.toString('utf8')) : null };
  }

  async pollAll(): Promise<void> {
    const rows = (await this.core.db.select().from(integrations).where(and(eq(integrations.enabled, true), eq(integrations.pollEnabled, true)))).filter((r) => this.core.client.guilds.cache.has(r.guildId));
    const repos = [...new Set(rows.map((r) => r.repo.toLowerCase()))];
    for (const repo of repos) {
      const targets = rows.filter((r) => r.repo.toLowerCase() === repo);
      try {
        const items = await this.pollRepo(repo, targets.some((t) => (t.events as string[]).some((e) => e === 'issues' || e === 'pull_requests')));
        for (const t of targets) {
          for (const item of items) await this.deliver(t, item);
          await this.core.db.update(integrations).set({ lastCheckedAt: new Date(), lastError: null }).where(eq(integrations.id, t.id));
        }
      } catch (err) {
        for (const t of targets) await this.core.db.update(integrations).set({ lastCheckedAt: new Date(), lastError: (err as Error).message.slice(0, 300) }).where(eq(integrations.id, t.id));
        this.core.log.warn({ repo, err: (err as Error).message }, 'GitHub poll failed');
      }
    }
  }

  /** New items since the last poll. The first poll only records a baseline (no flood of old items). */
  private async pollRepo(repo: string, includeIssues: boolean): Promise<GhItem[]> {
    const key = `github-poll:${repo}`;
    const [stateRow] = await this.core.db.select().from(systemState).where(eq(systemState.key, key));
    const state = (stateRow?.value ?? { etags: {}, seen: [], baseline: false }) as { etags: Record<string, string>; seen: string[]; baseline: boolean };
    const items: GhItem[] = [];
    const releases = await this.gh(`/repos/${repo}/releases?per_page=5`, state.etags.releases);
    if (releases.status === 200) {
      state.etags.releases = releases.etag ?? '';
      for (const r of releases.data as any[]) {
        if (r.draft) continue;
        items.push({ kind: r.prerelease ? 'prerelease' : 'release', externalId: `release:${r.id}`, action: 'published', repo: r.html_url.split('/').slice(3, 5).join('/'), title: r.name || r.tag_name, url: r.html_url, body: r.body, author: r.author?.login, at: r.published_at });
      }
    } else if (releases.status !== 304 && releases.status !== 404) throw new Error(`GitHub releases: HTTP ${releases.status}`);
    if (includeIssues) {
      const issues = await this.gh(`/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=10`, state.etags.issues);
      if (issues.status === 200) {
        state.etags.issues = issues.etag ?? '';
        for (const i of issues.data as any[]) {
          const isPr = Boolean(i.pull_request);
          items.push({ kind: isPr ? 'pull_request' : 'issue', externalId: `${isPr ? 'pr' : 'issue'}:${i.id}:opened`, action: 'opened', repo, number: i.number, title: i.title, url: i.html_url, body: i.body, author: i.user?.login, labels: (i.labels ?? []).map((l: any) => l.name), draft: i.draft, at: i.created_at });
        }
      } else if (issues.status !== 304 && issues.status !== 404) throw new Error(`GitHub issues: HTTP ${issues.status}`);
    }
    const seen = new Set(state.seen);
    const fresh = state.baseline ? items.filter((i) => !seen.has(i.externalId)) : [];
    for (const i of items) seen.add(i.externalId);
    state.seen = [...seen].slice(-300);
    state.baseline = true;
    await this.core.db.insert(systemState).values({ key, value: state }).onConflictDoUpdate({ target: systemState.key, set: { value: state, updatedAt: new Date() } });
    return fresh.reverse();
  }

  /** Post a clearly labelled test announcement. */
  async test(guildId: string, id: number): Promise<void> {
    const [row] = await this.core.db.select().from(integrations).where(and(eq(integrations.guildId, guildId), eq(integrations.id, id)));
    if (!row) throw new ModerationError('Integration not found', 'not_found');
    const guild = this.core.client.guilds.cache.get(guildId);
    const channel = guild ? sendableChannel(guild, row.channelId) : null;
    if (!channel) throw new ModerationError('The bot cannot post in that channel.', 'invalid');
    await channel.send(buildMessage({ content: '', embeds: [{ title: `🧪 Test announcement for ${row.repo}`, description: 'This is a test message from the Forge Sentinel dashboard. Real announcements look like this.', color: COLORS.gray, fields: [] }], rows: [] }));
  }
}

function truncateMarkdown(text: string, max: number): string {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
