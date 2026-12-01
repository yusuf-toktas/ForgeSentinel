import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ctx, type Guards } from '../../http/guards';
import { call, snowflake } from '../../http/validation';
import { integrationInputSchema, type GithubService } from './github';

export function registerIntegrationRoutes(app: FastifyInstance, g: Guards, github: GithubService): void {
  const base = '/api/guilds/:guildId/integrations';
  const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('integrations.manage')] };
  const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });

  app.get(base, { preHandler: [g.requireAuth, g.guildAccess('integrations.manage')] }, async (req) => github.list(ctx(req).guild.id));

  app.post(base, manage, async (req) => {
    const c = ctx(req);
    return call(() => github.create(c.guild, integrationInputSchema.parse(req.body), c.userId));
  });

  app.patch(`${base}/:id`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    return call(() => github.update(c.guild, id, integrationInputSchema.partial().parse(req.body), c.userId));
  });

  app.delete(`${base}/:id`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    await call(() => github.remove(c.guild.id, id, c.userId));
    return { ok: true };
  });

  app.post(`${base}/:id/rotate-secret`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    return { webhookSecret: await call(() => github.rotateSecret(c.guild.id, id, c.userId)) };
  });

  app.post(`${base}/:id/test`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    await call(() => github.test(ctx(req).guild.id, id));
    return { ok: true };
  });

  app.post(`${base}/poll`, { ...manage, config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async () => {
    await github.pollAll();
    return { ok: true };
  });

  // Public webhook receiver: authenticated only by the HMAC signature (raw body needed).
  void app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.post('/api/webhooks/github/:hookId', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
      const { hookId } = z.object({ hookId: z.coerce.number().int().positive() }).parse(req.params);
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
      const r = await github.handleWebhook(hookId, req.headers, raw);
      return reply.status(r.status).send(r.body);
    });
  });
}
