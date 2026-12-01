import { z } from 'zod';

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

const hours = (def: number, max: number) => z.coerce.number().int().min(1).max(max).default(def);

/**
 * Runtime configuration from environment variables. Secrets are only read here and never logged;
 * `describeConfig()` produces a redacted view for diagnostics.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_URL: z.url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  MIGRATIONS_DIR: z.string().default('drizzle'),
  DATA_DIR: z.string().default('./data'),
  WEB_DIST_DIR: z.string().default('../web/dist'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DISCORD_TOKEN: optional(z.string().min(50)),
  DISCORD_CLIENT_ID: optional(z.string().regex(/^\d{15,21}$/)),
  DISCORD_CLIENT_SECRET: optional(z.string().min(16)),
  /** Only for the local sandbox / tests (fake Discord). Refused in production. */
  DISCORD_API_BASE: optional(z.url()),
  DISCORD_CDN_BASE: optional(z.url()),
  DISCORD_AUTHORIZE_URL: optional(z.url()),

  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_HOURS: hours(168, 24 * 90),
  SESSION_IDLE_HOURS: hours(24, 24 * 30),
  REAUTH_MINUTES: z.coerce.number().int().min(1).max(120).default(10),
  /** false | true | hop count | comma-separated IPs/CIDRs of trusted reverse proxies. */
  TRUST_PROXY: z.string().default('false'),
  CF_ACCESS_TEAM_DOMAIN: optional(z.string().regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/, 'Expected <team>.cloudflareaccess.com')),
  CF_ACCESS_AUD: optional(z.string().min(10)),

  GITHUB_TOKEN: optional(z.string().min(10)),
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(30).max(100_000).default(600),
  /**
   * Phishing domain feeds: HTTPS plain-text lists (one domain per line), comma separated. Empty
   * disables feeds. Default: nikolaischunk/discord-phishing-links (MIT). It is no longer updated
   * often, so heuristics and your own blocklist remain the main defence.
   */
  SCAM_FEED_URLS: z.string().default('https://raw.githubusercontent.com/nikolaischunk/discord-phishing-links/main/txt/domain-list.txt'),
  SCAM_FEED_REFRESH_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  BACKUP_STATUS_FILE: optional(z.string()),
});

export type Env = z.infer<typeof envSchema>;

export interface Config extends Env {
  isProduction: boolean;
  publicUrl: URL;
  secureCookies: boolean;
  discordEnabled: boolean;
  oauthEnabled: boolean;
  discordApiBase: string;
  discordCdnBase: string;
  discordAuthorizeUrl: string;
  trustProxy: boolean | number | string[];
  scamFeeds: string[];
}

function parseTrustProxy(value: string): boolean | number | string[] {
  const v = value.trim().toLowerCase();
  if (v === 'false' || v === '' || v === '0') return false;
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${lines}`);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';
  const publicUrl = new URL(e.PUBLIC_URL);
  const customDiscord = Boolean(e.DISCORD_API_BASE || e.DISCORD_CDN_BASE || e.DISCORD_AUTHORIZE_URL);

  if (isProduction) {
    const problems: string[] = [];
    if (publicUrl.protocol !== 'https:') problems.push('PUBLIC_URL must use https in production');
    if (customDiscord) problems.push('DISCORD_API_BASE / DISCORD_CDN_BASE / DISCORD_AUTHORIZE_URL are for tests only');
    if (!e.DISCORD_TOKEN || !e.DISCORD_CLIENT_ID || !e.DISCORD_CLIENT_SECRET) {
      problems.push('DISCORD_TOKEN, DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET are required in production');
    }
    if (/change-me|example|placeholder/i.test(e.SESSION_SECRET)) problems.push('SESSION_SECRET still has the example value');
    if (problems.length) throw new Error(`Invalid production configuration:\n  - ${problems.join('\n  - ')}`);
  }

  const scamFeeds = e.SCAM_FEED_URLS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const url of scamFeeds) {
    if (!url.startsWith('https://')) throw new Error(`SCAM_FEED_URLS must be https:// URLs (got ${url})`);
  }

  return {
    ...e,
    isProduction,
    publicUrl,
    secureCookies: publicUrl.protocol === 'https:',
    discordEnabled: Boolean(e.DISCORD_TOKEN),
    oauthEnabled: Boolean(e.DISCORD_CLIENT_ID && e.DISCORD_CLIENT_SECRET),
    discordApiBase: (e.DISCORD_API_BASE ?? 'https://discord.com/api').replace(/\/$/, ''),
    discordCdnBase: (e.DISCORD_CDN_BASE ?? 'https://cdn.discordapp.com').replace(/\/$/, ''),
    discordAuthorizeUrl: e.DISCORD_AUTHORIZE_URL ?? 'https://discord.com/oauth2/authorize',
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    scamFeeds,
  };
}

/** Configuration summary safe to log or show in System Health (no secrets). */
export function describeConfig(c: Config): Record<string, unknown> {
  return {
    nodeEnv: c.NODE_ENV,
    publicUrl: c.publicUrl.origin,
    discordEnabled: c.discordEnabled,
    oauthEnabled: c.oauthEnabled,
    trustProxy: c.trustProxy,
    cloudflareAccess: Boolean(c.CF_ACCESS_TEAM_DOMAIN && c.CF_ACCESS_AUD),
    githubToken: Boolean(c.GITHUB_TOKEN),
    scamFeeds: c.scamFeeds.length,
    customDiscordEndpoints: c.discordApiBase !== 'https://discord.com/api',
  };
}
