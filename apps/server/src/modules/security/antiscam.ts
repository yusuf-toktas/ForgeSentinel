import type { ModuleConfig } from '@forge/shared';
import { safeFetch } from '../../core/safe-fetch';
import type { Core } from '../../types';
import type { IncidentService } from './incidents';
import { classifyLink, extractLinks, scamTextScore, type LinkVerdict } from './links';

export interface FeedStatus {
  url: string;
  domains: number;
  lastSuccess: string | null;
  lastError: string | null;
}

/**
 * Downloads phishing-domain feeds (fixed HTTPS URLs from server configuration only — guild admins
 * cannot point the server at arbitrary URLs). The last good list is kept when a refresh fails.
 */
export class ScamFeeds {
  private domains = new Set<string>();
  readonly status: FeedStatus[];

  constructor(private readonly core: Core) {
    this.status = core.config.scamFeeds.map((url) => ({ url, domains: 0, lastSuccess: null, lastError: null }));
    core.scheduler.register('antiscam.feeds', async () => {
      await this.refresh();
      await core.scheduler.schedule('antiscam.feeds', {}, { runAt: new Date(Date.now() + core.config.SCAM_FEED_REFRESH_HOURS * 3_600_000), uniqueKey: 'system:antiscam-feeds' });
    });
  }

  get set(): ReadonlySet<string> {
    return this.domains;
  }

  async refresh(): Promise<void> {
    const next = new Set<string>();
    for (const status of this.status) {
      try {
        const url = new URL(status.url);
        const res = await safeFetch(status.url, { allowedHosts: [url.host], maxBytes: 25 * 1024 * 1024, timeoutMs: 30_000 });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        let count = 0;
        for (const line of res.body.toString('utf8').split(/\r?\n/)) {
          const d = line.trim().toLowerCase();
          if (!d || d.startsWith('#') || d.length > 253 || !/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(d)) continue;
          next.add(d);
          count++;
        }
        status.domains = count;
        status.lastSuccess = new Date().toISOString();
        status.lastError = null;
      } catch (err) {
        status.lastError = (err as Error).message;
        this.core.log.warn({ url: status.url, err: status.lastError }, 'Scam feed refresh failed; keeping previous list');
        for (const d of this.domains) next.add(d);
      }
    }
    if (next.size) this.domains = next;
  }
}

export interface ScamCheck {
  verdict: 'allow' | 'flag' | 'block';
  hits: LinkVerdict[];
  textScore: number;
}

export class AntiScamService {
  private campaigns = new Map<string, number[]>();

  constructor(
    private readonly core: Core,
    readonly feeds: ScamFeeds,
    private readonly incidents: IncidentService,
  ) {}

  check(text: string, cfg: ModuleConfig<'antiscam'>): ScamCheck {
    const policy = {
      allowlist: new Set(cfg.allowlist),
      blocklist: new Set(cfg.blocklist),
      feed: cfg.useFeeds ? this.feeds.set : new Set<string>(),
      protectedDomains: cfg.protectedDomains,
      lookalikes: cfg.lookalikeDetection,
      shorteners: cfg.shorteners,
    };
    const hits = extractLinks(text)
      .map((l) => classifyLink(l, policy))
      .filter((v) => v.verdict !== 'allow');
    const textScore = scamTextScore(text);
    const verdict = hits.some((h) => h.verdict === 'block') ? 'block' : hits.length || textScore >= 2 ? 'flag' : 'allow';
    return { verdict, hits, textScore };
  }

  /** Several blocked hits for the same domain in 10 minutes → scam campaign incident. */
  async recordHit(guildId: string, domain: string, userId: string): Promise<void> {
    const key = `${guildId}|${domain}`;
    const now = Date.now();
    const list = (this.campaigns.get(key) ?? []).filter((t) => now - t < 600_000);
    list.push(now);
    this.campaigns.set(key, list);
    this.core.stats.inc(guildId, 'security.scam_links', domain.slice(0, 60));
    if (list.length === 3) {
      const cfg = await this.core.configs.get(guildId, 'antiscam');
      await this.incidents.create(
        guildId,
        { kind: 'scam_campaign', severity: 'medium', title: `Scam campaign: ${domain}`, summary: `${list.length} messages with ${domain} were blocked within 10 minutes (latest from <@${userId}>).`, details: { domain } },
        { channelId: cfg.notifyChannelId },
      );
    }
    if (this.campaigns.size > 5000) this.campaigns.clear();
  }
}
