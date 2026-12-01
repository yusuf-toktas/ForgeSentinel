import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { forbidden, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { call, pageQuery, snowflake } from '../../http/validation';
import type { Core } from '../../types';
import { panelInputSchema, type TicketService } from './service';

export function registerTicketRoutes(app: FastifyInstance, g: Guards, core: Core, svc: TicketService): void {
  const base = '/api/guilds/:guildId';
  const view = { preHandler: [g.requireAuth, g.guildAccess('tickets.view')] };
  const act = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('tickets.view')] };
  const config = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('tickets.config')] };
  const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });

  /** Ticket visibility is scoped by category staff roles unless the viewer has tickets.manage. */
  const load = async (req: Parameters<typeof ctx>[0]) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    const ticket = await svc.get(c.guild.id, id);
    if (!ticket) throw notFound('Ticket');
    const visible = await svc.visibleCategories(c.member, c.permissions);
    if (visible !== 'all' && !visible.includes(ticket.categoryKey)) throw notFound('Ticket');
    return { c, ticket };
  };

  app.get(`${base}/tickets`, view, async (req) => {
    const q = pageQuery.extend({ status: z.string().max(80).optional(), category: z.string().max(32).optional(), q: z.string().max(100).optional() }).parse(req.query);
    const c = ctx(req);
    return svc.list(c.guild.id, await svc.visibleCategories(c.member, c.permissions), { page: q.page, pageSize: q.pageSize, status: q.status?.split(','), category: q.category, search: q.q });
  });

  app.get(`${base}/tickets/stats`, view, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    return svc.stats(ctx(req).guild.id, days);
  });

  app.get(`${base}/tickets/:id`, view, async (req) => (await load(req)).ticket);

  app.get(`${base}/tickets/:id/transcript`, { preHandler: [g.requireAuth, g.guildAccess('tickets.transcripts')] }, async (req, reply) => {
    const { ticket } = await load(req);
    if (!ticket.transcriptKey) throw notFound('Transcript');
    const html = await core.storage.read('transcripts', ticket.transcriptKey);
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; sandbox allow-popups allow-popups-to-escape-sandbox")
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `inline; filename="ticket-${ticket.number}.html"`)
      .send(html);
  });

  const action = z.discriminatedUnion('action', [
    z.object({ action: z.literal('close'), reason: z.string().trim().max(500).optional().nullable() }),
    z.object({ action: z.literal('reopen') }),
    z.object({ action: z.literal('claim') }),
    z.object({ action: z.literal('delete') }),
    z.object({ action: z.literal('priority'), priority: z.enum(['low', 'normal', 'high', 'urgent']) }),
    z.object({ action: z.literal('add_member'), userId: snowflake }),
    z.object({ action: z.literal('remove_member'), userId: snowflake }),
  ]);

  app.post(`${base}/tickets/:id/actions`, act, async (req) => {
    const { c, ticket } = await load(req);
    if (!(await svc.isStaff(c.member, ticket.categoryKey, c.permissions))) throw forbidden('Only the support team for this category can do this');
    const body = action.parse(req.body);
    await call(async () => {
      if (body.action === 'close') await svc.close(c.guild, ticket.id, c.member, body.reason ?? null);
      if (body.action === 'reopen') await svc.reopen(c.guild, ticket.id, c.member);
      if (body.action === 'claim') await svc.claim(c.guild, ticket.id, c.member);
      if (body.action === 'delete') await svc.deleteTicket(c.guild, ticket.id, c.member);
      if (body.action === 'priority') await svc.setPriority(c.guild, ticket.id, c.member, body.priority);
      if (body.action === 'add_member') await svc.setMember(c.guild, ticket.id, c.member, body.userId, true);
      if (body.action === 'remove_member') await svc.setMember(c.guild, ticket.id, c.member, body.userId, false);
    });
    return svc.get(c.guild.id, ticket.id);
  });

  app.get(`${base}/ticket-panels`, view, async (req) => svc.listPanels(ctx(req).guild.id));
  app.post(`${base}/ticket-panels`, config, async (req) => {
    const c = ctx(req);
    return call(() => svc.savePanel(c.guild, panelInputSchema.parse(req.body), c.userId));
  });
  app.put(`${base}/ticket-panels/:id`, config, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    return call(() => svc.savePanel(c.guild, panelInputSchema.parse(req.body), c.userId, id));
  });
  app.delete(`${base}/ticket-panels/:id`, config, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    await call(() => svc.deletePanel(c.guild, id, c.userId));
    return { ok: true };
  });
}
