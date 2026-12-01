import type { Guild } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { call, snowflake } from '../../http/validation';
import type { BuilderService } from './service';

const optionsSchema = z
  .object({
    updateExisting: z.boolean().optional(),
    renameMatched: z.boolean().optional(),
    syncMessages: z.boolean().optional(),
    applyModules: z.boolean().optional(),
    reapplyModules: z.boolean().optional(),
    includeGuildSettings: z.boolean().optional(),
    includeOnboarding: z.boolean().optional(),
    includeAutomod: z.boolean().optional(),
    deletions: z.object({ channelIds: z.array(snowflake).max(200).default([]), roleIds: z.array(snowflake).max(100).default([]) }).optional(),
  })
  .default({});

/** Takes a restorable snapshot before a build changes anything (wired to BackupService). */
export type PreBuildBackup = (guild: Guild, label: string, actorId: string) => Promise<unknown>;

export function registerBuilderRoutes(app: FastifyInstance, g: Guards, builder: BuilderService, preBuildBackup: PreBuildBackup): void {
  const base = '/api/guilds/:guildId/builder';
  const view = { preHandler: [g.requireAuth, g.guildAccess('builder.view')] };
  const apply = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('builder.apply')] };

  app.get(`${base}/templates`, view, async (req) => builder.listTemplates(ctx(req).guild.id));

  app.get(`${base}/templates/:id`, view, async (req) => {
    const { id } = z.object({ id: z.string().max(60) }).parse(req.params);
    return call(() => builder.getTemplate(ctx(req).guild.id, id));
  });

  app.post(`${base}/templates`, { ...apply, bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const { template } = z.object({ template: z.unknown() }).parse(req.body);
    const c = ctx(req);
    return call(() => builder.importTemplate(c.guild.id, template, c.userId));
  });

  app.delete(`${base}/templates/:id`, apply, async (req) => {
    const { id } = z.object({ id: z.string().max(60) }).parse(req.params);
    const c = ctx(req);
    await call(() => builder.deleteTemplate(c.guild.id, id, c.userId));
    return { ok: true };
  });

  app.get(`${base}/export`, view, async (req) => builder.exportTemplate(ctx(req).guild));

  app.post(`${base}/plan`, view, async (req) => {
    const body = z.object({ templateId: z.string().max(60), options: optionsSchema }).parse(req.body);
    const c = ctx(req);
    const template = await call(() => builder.getTemplate(c.guild.id, body.templateId));
    return { plan: await builder.plan(c.guild, template, body.options), running: builder.isRunning(c.guild.id) };
  });

  app.post(`${base}/apply`, apply, async (req) => {
    const body = z.object({ templateId: z.string().max(60), options: optionsSchema, opIds: z.array(z.string().max(200)).max(2000).nullable().default(null) }).parse(req.body);
    const c = ctx(req);
    const template = await call(() => builder.getTemplate(c.guild.id, body.templateId));
    const preview = await builder.plan(c.guild, template, body.options);
    const destructive = preview.ops.filter((o) => o.risk === 'destructive' && (!body.opIds || body.opIds.includes(o.id)));
    if (destructive.length) {
      if (!c.permissions.has('builder.destructive')) throw forbidden('Deleting channels or roles requires the builder.destructive permission');
      g.assertRecentAuth(req);
    }
    if (builder.isRunning(c.guild.id)) throw badRequest('A build is already running for this server');
    await preBuildBackup(c.guild, `Before build: ${template.name}`, c.userId);
    const { runId } = await call(() => builder.apply(c.guild, template, body.options, body.opIds, c.member));
    return { runId };
  });

  app.get(`${base}/runs`, view, async (req) => builder.runs(ctx(req).guild.id));

  app.get(`${base}/runs/:id`, view, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const run = await builder.run(ctx(req).guild.id, id);
    if (!run) throw notFound('Run');
    return run;
  });

  app.get(`${base}/bindings`, view, async (req) => {
    const { scope } = z.object({ scope: z.string().max(60) }).parse(req.query);
    return Object.fromEntries(await builder.bindings(ctx(req).guild.id, scope));
  });
}
