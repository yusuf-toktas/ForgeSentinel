import type { DashboardPermission } from '@forge/shared';
import type { Guild, GuildMember } from 'discord.js';
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { safeEqual } from '../core/crypto';
import type { Core } from '../types';
import { forbidden, HttpError, notFound, unavailable } from './errors';
import type { SessionRecord } from './sessions';

export const SESSION_COOKIE = 'fs_session';

declare module 'fastify' {
  interface FastifyRequest {
    session?: SessionRecord;
    guildCtx?: { guild: Guild; member: GuildMember; permissions: Set<DashboardPermission> };
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createGuards(core: Core) {
  const allowedOrigin = core.config.publicUrl.origin;

  /** Resolve the session cookie. Every /api route except auth/health/webhooks/public uses it. */
  const requireAuth: preHandlerAsyncHookHandler = async (req) => {
    const session = await core.sessions.get(req.cookies[SESSION_COOKIE]);
    if (!session) throw new HttpError(401, 'unauthenticated', 'Please sign in with Discord');
    req.session = session;
  };

  /** CSRF: synchronizer token header + Origin/Referer check on state-changing requests. */
  const requireCsrf: preHandlerAsyncHookHandler = async (req) => {
    if (!MUTATING.has(req.method)) return;
    checkOrigin(req, allowedOrigin);
    const token = req.headers['x-csrf-token'];
    if (typeof token !== 'string' || !req.session || !safeEqual(token, req.session.csrfToken)) {
      throw new HttpError(403, 'csrf', 'Invalid or missing CSRF token. Reload the page and try again.');
    }
  };

  /**
   * Guild access: the guild must be served by this bot, the user must be a member, and they need
   * at least one Forge Sentinel permission there. Unknown or inaccessible guilds return 404 so
   * guild IDs cannot be probed. Permissions are recomputed from the live member cache.
   */
  const guildAccess = (permission?: DashboardPermission): preHandlerAsyncHookHandler => {
    return async (req) => {
      const { guildId } = req.params as { guildId?: string };
      if (!guildId || !/^\d{15,21}$/.test(guildId) || !req.session) throw notFound('Server');
      if (!core.client.isReady()) throw unavailable('The bot is not connected to Discord yet');
      const guild = core.client.guilds.cache.get(guildId);
      if (!guild) throw notFound('Server');
      const member = guild.members.cache.get(req.session.userId) ?? (await guild.members.fetch(req.session.userId).catch(() => null));
      if (!member) throw notFound('Server');
      const permissions = await core.permissions.resolve(member);
      if (permissions.size === 0) throw notFound('Server');
      req.guildCtx = { guild, member, permissions };
      if (permission && !permissions.has(permission)) throw forbidden(`Requires the "${permission}" permission`);
    };
  };

  const requirePermission = (...anyOf: DashboardPermission[]): preHandlerAsyncHookHandler => {
    return async (req) => {
      const perms = req.guildCtx?.permissions;
      if (!perms || !anyOf.some((p) => perms.has(p))) throw forbidden(`Requires one of: ${anyOf.join(', ')}`);
    };
  };

  /** Sensitive operations need a Discord login within REAUTH_MINUTES. */
  const assertRecentAuth = (req: FastifyRequest) => {
    const at = req.session?.authenticatedAt.getTime() ?? 0;
    if (Date.now() - at > core.config.REAUTH_MINUTES * 60_000) {
      throw new HttpError(403, 'reauth_required', 'Please confirm your identity with Discord to continue', { reauth: true });
    }
  };
  const requireRecentAuth: preHandlerAsyncHookHandler = async (req) => assertRecentAuth(req);

  return { requireAuth, requireCsrf, guildAccess, requirePermission, requireRecentAuth, assertRecentAuth };
}

export type Guards = ReturnType<typeof createGuards>;

export function checkOrigin(req: FastifyRequest, allowedOrigin: string): void {
  const origin = req.headers.origin;
  if (origin) {
    if (origin !== allowedOrigin) throw new HttpError(403, 'bad_origin', 'Cross-origin request blocked');
    return;
  }
  const referer = req.headers.referer;
  if (!referer) throw new HttpError(403, 'bad_origin', 'Missing Origin header');
  try {
    if (new URL(referer).origin !== allowedOrigin) throw new Error();
  } catch {
    throw new HttpError(403, 'bad_origin', 'Cross-origin request blocked');
  }
}

/** Typed accessors used in route handlers after the guards ran. */
export const ctx = (req: FastifyRequest) => {
  if (!req.guildCtx || !req.session) throw new HttpError(500, 'internal', 'Guild context missing');
  return { ...req.guildCtx, session: req.session, userId: req.session.userId };
};

export const actorTag = (req: FastifyRequest) => req.session?.user.username ?? 'unknown';

export function sendCsv(reply: FastifyReply, filename: string, rows: (string | number | null)[][]): FastifyReply {
  const escape = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    // Neutralize spreadsheet formula injection and quote every field.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`)
    .send(rows.map((r) => r.map(escape).join(',')).join('\r\n'));
}
