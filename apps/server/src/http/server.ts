import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Core } from '../types';
import { registerAuthRoutes } from './auth';
import { HttpError, installErrorHandler } from './errors';
import { createGuards, type Guards } from './guards';

export type RouteRegistrar = (app: FastifyInstance, guards: Guards) => void | Promise<void>;

/** Fastify with security headers, CSP, rate limits, cookies, WebSocket, uploads and the SPA. */
export async function buildHttpServer(core: Core, registrars: RouteRegistrar[]): Promise<FastifyInstance> {
  const { config } = core;
  const app = Fastify({
    loggerInstance: core.log.child({ component: 'http' }, { level: config.isProduction ? 'warn' : config.LOG_LEVEL }) as unknown as FastifyBaseLogger,
    // A hop count becomes a function: trust the first N proxies in front of the app.
    trustProxy: typeof config.trustProxy === 'number' ? ((_addr: string, hop: number) => hop < (config.trustProxy as number)) : config.trustProxy,
    bodyLimit: 1024 * 1024,
    genReqId: () => randomUUID(),
    routerOptions: { maxParamLength: 200 },
  });

  // Avatars and icons come from the Discord CDN; a custom plain-http CDN only exists in the sandbox.
  const cdnOrigin = new URL(config.discordCdnBase).origin;
  const wsOrigin = `${config.publicUrl.protocol === 'https:' ? 'wss' : 'ws'}://${config.publicUrl.host}`;
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Radix UI injects small <style> tags for scroll locking; scripts stay strict.
        styleSrc: ["'self'", "'unsafe-inline'"],
        // Embed previews may show any https image the user typed (images cannot execute code).
        imgSrc: ["'self'", 'data:', 'blob:', 'https:', ...(cdnOrigin.startsWith('http:') ? [cdnOrigin] : [])],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", wsOrigin],
        frameSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.secureCookies ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    hsts: config.secureCookies ? { maxAge: 31_536_000, includeSubDomains: false } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  // API budget per client IP; static files are exempt (cached, and a 429 there breaks page loads).
  // Sensitive routes (sign-in, appeals, tests, uploads) set their own tighter limits.
  await app.register(rateLimit, { global: true, max: config.API_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute', keyGenerator: (req) => req.ip, allowList: (req) => !req.url.startsWith('/api/') });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 10, parts: 12 } });

  if (config.CF_ACCESS_TEAM_DOMAIN && config.CF_ACCESS_AUD) {
    const team = config.CF_ACCESS_TEAM_DOMAIN;
    const jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    // Reachable without Access: health probes, signed GitHub webhooks, and the public ban-appeal
    // flow (banned members are not staff, so a staff-only Access policy would lock them out). These
    // paths still require the app's own Discord sign-in and permission checks where relevant.
    const publicPaths = ['/healthz', '/readyz', '/api/webhooks/', '/appeal/', '/login', '/assets/', '/theme-init.js', '/favicon.svg', '/robots.txt', '/api/auth/', '/api/appeals/'];
    app.addHook('onRequest', async (req) => {
      if (publicPaths.some((p) => req.url.startsWith(p))) return;
      const header = req.headers['cf-access-jwt-assertion'];
      const token = typeof header === 'string' ? header : req.cookies.CF_Authorization;
      if (!token) throw new HttpError(403, 'cf_access', 'Cloudflare Access authentication required');
      try {
        await jwtVerify(token, jwks, { issuer: `https://${team}`, audience: config.CF_ACCESS_AUD });
      } catch {
        throw new HttpError(403, 'cf_access', 'Invalid Cloudflare Access token');
      }
    });
  }

  const webDist = path.resolve(config.WEB_DIST_DIR);
  const hasWeb = existsSync(path.join(webDist, 'index.html'));
  // sendFile is added by @fastify/static (registered below when the dashboard build exists).
  installErrorHandler(app, hasWeb ? (reply) => reply.header('cache-control', 'no-cache').sendFile('index.html') : undefined);
  const guards = createGuards(core);

  app.get('/healthz', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      const dbMs = await core.database.ping();
      return { status: 'ok', dbMs, discord: !config.discordEnabled ? 'not_configured' : core.client.isReady() ? 'ready' : 'connecting' };
    } catch {
      return reply.status(503).send({ status: 'error', db: 'unreachable' });
    }
  });
  app.get('/readyz', { config: { rateLimit: false } }, async (_req, reply) => {
    const ready = core.client.isReady() || !config.discordEnabled;
    const db = await core.database.ping().then(() => true, () => false);
    return reply.status(ready && db ? 200 : 503).send({ ready, db });
  });

  await registerAuthRoutes(app, core, guards);
  core.live.register(app);
  for (const register of registrars) await register(app, guards);

  if (hasWeb) {
    // wildcard: false registers one route per file in the build (index.html, theme-init.js, assets/*).
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      index: false,
      setHeaders(reply, filePath) {
        reply.header('cache-control', filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  } else {
    core.log.warn({ webDist }, 'Dashboard build not found; only the API is served');
  }

  return app;
}
