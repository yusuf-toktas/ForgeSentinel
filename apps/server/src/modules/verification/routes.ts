import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ctx, type Guards } from '../../http/guards';
import { call, snowflake } from '../../http/validation';
import type { VerificationService } from './service';

export function registerVerificationRoutes(app: FastifyInstance, g: Guards, verification: VerificationService): void {
  const base = '/api/guilds/:guildId';

  app.get(`${base}/verifications`, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req) => {
    const { status } = z.object({ status: z.string().max(100).optional() }).parse(req.query);
    return verification.list(ctx(req).guild.id, status?.split(',').filter(Boolean));
  });

  app.post(`${base}/verifications/:id/decision`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] }, async (req) => {
    const { id } = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() }).parse(req.params);
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    const c = ctx(req);
    return call(() => verification.decide(c.guild, id, approve, c.member));
  });

  app.post(`${base}/verification/panel`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] }, async (req) => {
    const c = ctx(req);
    return call(() => verification.publishPanel(c.guild, c.userId));
  });
}
