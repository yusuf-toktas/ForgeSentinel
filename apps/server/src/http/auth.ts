import { BOT_REQUIRED_PERMISSIONS, permissionsToBits, type ApiUser, type MeResponse } from '@forge/shared';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomToken, safeEqual } from '../core/crypto';
import type { Core } from '../types';
import { HttpError, unavailable } from './errors';
import { SESSION_COOKIE, type Guards } from './guards';

const OAUTH_COOKIE = 'fs_oauth';

/** Only same-site relative paths are accepted as post-login destinations (no open redirects). */
export function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\') || /[\r\n]/.test(value)) return '/';
  return value.slice(0, 300);
}

const discordUserSchema = z.object({
  id: z.string().regex(/^\d{15,21}$/),
  username: z.string().max(64),
  global_name: z.string().max(64).nullable().optional(),
  avatar: z.string().max(64).nullable().optional(),
});

export function inviteUrl(core: Core): string | null {
  if (!core.config.DISCORD_CLIENT_ID) return null;
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({
    client_id: core.config.DISCORD_CLIENT_ID,
    scope: 'bot applications.commands',
    permissions: permissionsToBits(BOT_REQUIRED_PERMISSIONS).toString(),
    integration_type: '0',
  }).toString();
  return url.toString();
}

export async function registerAuthRoutes(app: FastifyInstance, core: Core, guards: Guards): Promise<void> {
  const { config } = core;
  const redirectUri = new URL('/api/auth/callback', config.publicUrl).toString();
  const cookieBase = { httpOnly: true, secure: config.secureCookies, sameSite: 'lax' as const, path: '/' };
  const basicAuth = () => `Basic ${Buffer.from(`${config.DISCORD_CLIENT_ID}:${config.DISCORD_CLIENT_SECRET}`).toString('base64')}`;
  const authLimit = { rateLimit: { max: 20, timeWindow: '1 minute' } };

  app.get('/api/auth/login', { config: authLimit }, async (req, reply) => {
    if (!config.oauthEnabled) throw unavailable('Discord login is not configured (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET)');
    const q = z.object({ returnTo: z.string().max(300).optional(), reauth: z.literal('1').optional() }).parse(req.query);
    const state = randomToken(24);
    const verifier = randomToken(48);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    reply.setCookie(OAUTH_COOKIE, JSON.stringify({ s: state, v: verifier, r: safeReturnTo(q.returnTo), a: q.reauth === '1' }), {
      ...cookieBase,
      path: '/api/auth',
      maxAge: 600,
      signed: true,
    });
    const url = new URL(config.discordAuthorizeUrl);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: config.DISCORD_CLIENT_ID!,
      scope: 'identify',
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: q.reauth === '1' ? 'consent' : 'none',
    }).toString();
    return reply.redirect(url.toString());
  });

  app.get('/api/auth/callback', { config: authLimit }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const raw = req.cookies[OAUTH_COOKIE];
    reply.clearCookie(OAUTH_COOKIE, { ...cookieBase, path: '/api/auth' });
    const unsigned = raw ? req.unsignCookie(raw) : null;
    if (!unsigned?.valid || !unsigned.value) return reply.redirect('/login?error=state');
    let saved: { s: string; v: string; r: string; a: boolean };
    try {
      saved = JSON.parse(unsigned.value);
    } catch {
      return reply.redirect('/login?error=state');
    }
    if (q.error) return reply.redirect(`/login?error=${q.error === 'access_denied' ? 'denied' : 'oauth'}`);
    if (!q.code || !q.state || !safeEqual(q.state, saved.s)) return reply.redirect('/login?error=state');

    const tokenRes = await fetch(`${config.discordApiBase}/v10/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth() },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri, code_verifier: saved.v }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!tokenRes?.ok) {
      req.log.warn({ status: tokenRes?.status }, 'OAuth token exchange failed');
      return reply.redirect('/login?error=oauth');
    }
    const token = (await tokenRes.json()) as { access_token?: string; scope?: string };
    if (!token.access_token || !token.scope?.split(' ').includes('identify')) return reply.redirect('/login?error=oauth');

    const userRes = await fetch(`${config.discordApiBase}/v10/users/@me`, {
      headers: { authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const parsedUser = userRes?.ok ? discordUserSchema.safeParse(await userRes.json()) : null;
    // We only needed the identity: revoke the access token right away.
    void fetch(`${config.discordApiBase}/v10/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth() },
      body: new URLSearchParams({ token: token.access_token, token_type_hint: 'access_token' }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (!parsedUser?.success) return reply.redirect('/login?error=oauth');

    const d = parsedUser.data;
    const user: ApiUser = { id: d.id, username: d.username, globalName: d.global_name ?? null, avatar: d.avatar ?? null };
    const existing = await core.sessions.get(req.cookies[SESSION_COOKIE]);
    if (saved.a && existing && existing.userId === user.id) {
      await core.sessions.markReauthenticated(existing.id, user);
      await core.audit.record({ guildId: null, actorId: user.id, actorType: 'user', source: 'dashboard', action: 'auth.reauthenticated', ip: req.ip });
      return reply.redirect(saved.r);
    }
    if (existing) await core.sessions.revoke(existing.id);
    const { token: sessionToken } = await core.sessions.create(user, req.ip, req.headers['user-agent'] ?? null);
    reply.setCookie(SESSION_COOKIE, sessionToken, { ...cookieBase, maxAge: config.SESSION_TTL_HOURS * 3600 });
    await core.audit.record({ guildId: null, actorId: user.id, actorType: 'user', source: 'dashboard', action: 'auth.login', ip: req.ip });
    return reply.redirect(saved.r);
  });

  app.get('/api/auth/me', { preHandler: guards.requireAuth }, async (req): Promise<MeResponse> => {
    const s = req.session!;
    return { user: s.user, csrfToken: s.csrfToken, authenticatedAt: s.authenticatedAt.toISOString(), sessionId: s.id.slice(0, 12), inviteUrl: inviteUrl(core) };
  });

  app.post('/api/auth/logout', { preHandler: [guards.requireAuth, guards.requireCsrf] }, async (req, reply) => {
    await core.sessions.revoke(req.session!.id);
    reply.clearCookie(SESSION_COOKIE, cookieBase);
    return { ok: true };
  });

  app.post('/api/auth/logout-all', { preHandler: [guards.requireAuth, guards.requireCsrf] }, async (req, reply) => {
    const count = await core.sessions.revokeAll(req.session!.userId);
    reply.clearCookie(SESSION_COOKIE, cookieBase);
    await core.audit.record({ guildId: null, actorId: req.session!.userId, actorType: 'user', source: 'dashboard', action: 'auth.logout_all', details: { count }, ip: req.ip });
    return { ok: true, revoked: count };
  });

  app.get('/api/auth/sessions', { preHandler: guards.requireAuth }, async (req) => {
    const rows = await core.sessions.list(req.session!.userId);
    return rows.map((r) => ({ ...r, id: r.id.slice(0, 12), current: r.id === req.session!.id }));
  });

  app.delete('/api/auth/sessions/:id', { preHandler: [guards.requireAuth, guards.requireCsrf] }, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[a-f0-9]{12}$/) }).parse(req.params);
    const rows = await core.sessions.list(req.session!.userId);
    const match = rows.find((r) => r.id.startsWith(id));
    if (!match || !(await core.sessions.revokeForUser(req.session!.userId, match.id))) throw new HttpError(404, 'not_found', 'Session not found');
    return { ok: true };
  });
}
