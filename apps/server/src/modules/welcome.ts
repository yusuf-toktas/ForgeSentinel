import { renderMessage, renderTemplate, welcomeConfigSchema, type CardConfig, type MessagePayload, type ModuleConfig } from '@forge/shared';
import { AttachmentBuilder, type Guild, type GuildMember, type PartialGuildMember, type User } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { randomToken, sha256 } from '../core/crypto';
import { uploads } from '../db/schema';
import { buildMessage, memberVars, sendableChannel, tryDm } from '../discord/utils';
import { badRequest, notFound } from '../http/errors';
import { ctx, type Guards } from '../http/guards';
import type { Core } from '../types';
import { fetchImageDataUri, rasterize, welcomeCardSvg } from './cards';
import { sniffMime } from './moderation/evidence';

type WelcomeConfig = ModuleConfig<'welcome'>;

/** Welcome & goodbye messages with optional generated cards, DM greeting and test sends. */
export class WelcomeService {
  constructor(private readonly core: Core) {}

  pickTemplate(cfg: WelcomeConfig): WelcomeConfig['templates'][number] {
    if (cfg.activeTemplate === 'random') return cfg.templates[randomInt(cfg.templates.length)]!;
    return cfg.templates.find((t) => t.id === cfg.activeTemplate) ?? cfg.templates[0]!;
  }

  async backgroundDataUri(guildId: string, uploadId: string | null): Promise<string | null> {
    if (!uploadId) return null;
    const [row] = await this.core.db.select().from(uploads).where(and(eq(uploads.guildId, guildId), eq(uploads.id, uploadId)));
    if (!row) return null;
    const data = await this.core.storage.read('uploads', row.id).catch(() => null);
    return data ? `data:${row.mime};base64,${data.toString('base64')}` : null;
  }

  async cardPng(guild: Guild, member: GuildMember | null, user: User, card: CardConfig): Promise<Buffer> {
    const vars = memberVars(guild, member, user);
    const svg = welcomeCardSvg(card, {
      title: renderTemplate(card.title, vars),
      subtitle: renderTemplate(card.subtitle, vars),
      displayName: member?.displayName ?? user.username,
      avatar: await fetchImageDataUri(this.core, user.displayAvatarURL({ extension: 'png', size: 256 })),
      background: card.background.type === 'image' ? await this.backgroundDataUri(guild.id, card.background.uploadId) : null,
    });
    return rasterize(svg);
  }

  private async send(guild: Guild, channelId: string | null, payload: MessagePayload, member: GuildMember | null, user: User, card: CardConfig | null): Promise<boolean> {
    const channel = sendableChannel(guild, channelId);
    if (!channel) return false;
    const files = card?.enabled ? [new AttachmentBuilder(await this.cardPng(guild, member, user, card), { name: 'welcome.png' })] : [];
    await channel.send(buildMessage(payload, { vars: memberVars(guild, member, user), files, allowedMentions: { users: [user.id] } }));
    return true;
  }

  async onJoin(member: GuildMember): Promise<void> {
    const cfg = await this.core.configs.get(member.guild.id, 'welcome');
    if (!cfg.enabled || (cfg.ignoreBots && member.user.bot)) return;
    const template = this.pickTemplate(cfg);
    const vars = { 'server.rules': cfg.rulesChannelId ? `<#${cfg.rulesChannelId}>` : undefined };
    const payload = vars['server.rules'] ? renderMessage(template.message, { 'server.rules': vars['server.rules'] }) : template.message;
    await this.send(member.guild, cfg.channelId, payload, member, member.user, template.card);
    if (cfg.dm.enabled && !member.user.bot) await tryDm(member.user, cfg.dm.message, { vars: memberVars(member.guild, member, member.user) });
  }

  async onLeave(member: GuildMember | PartialGuildMember): Promise<void> {
    const cfg = await this.core.configs.get(member.guild.id, 'welcome');
    if (!cfg.goodbye.enabled || !member.user || (cfg.ignoreBots && member.user.bot)) return;
    const channel = sendableChannel(member.guild, cfg.goodbye.channelId ?? cfg.channelId);
    if (!channel) return;
    await channel.send(buildMessage(cfg.goodbye.message, { vars: memberVars(member.guild, null, member.user) }));
  }

  registerRoutes(app: FastifyInstance, g: Guards): void {
    const base = '/api/guilds/:guildId';
    app.post(`${base}/welcome/preview`, { preHandler: [g.requireAuth, g.guildAccess('community.view')], config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (req) => {
      const body = z.object({ config: z.unknown().optional(), templateId: z.string().max(32).optional(), kind: z.enum(['welcome', 'goodbye', 'dm']).default('welcome') }).parse(req.body);
      const c = ctx(req);
      const cfg = body.config ? welcomeConfigSchema.parse(body.config) : await this.core.configs.get(c.guild.id, 'welcome');
      const template = (body.templateId && cfg.templates.find((t) => t.id === body.templateId)) || this.pickTemplate({ ...cfg, activeTemplate: cfg.activeTemplate === 'random' ? cfg.templates[0]!.id : cfg.activeTemplate });
      const vars = { ...memberVars(c.guild, c.member, c.member.user), ...(cfg.rulesChannelId ? { 'server.rules': `<#${cfg.rulesChannelId}>` } : {}) };
      const source = body.kind === 'goodbye' ? cfg.goodbye.message : body.kind === 'dm' ? cfg.dm.message : template.message;
      const card = body.kind === 'welcome' && template.card.enabled ? `data:image/png;base64,${(await this.cardPng(c.guild, c.member, c.member.user, template.card)).toString('base64')}` : null;
      return { message: renderMessage(source, vars), card };
    });

    app.post(`${base}/welcome/test`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
      const { kind } = z.object({ kind: z.enum(['welcome', 'goodbye', 'dm']).default('welcome') }).parse(req.body);
      const c = ctx(req);
      const cfg = await this.core.configs.get(c.guild.id, 'welcome');
      if (kind === 'dm') return { ok: await tryDm(c.member.user, cfg.dm.message, { vars: memberVars(c.guild, c.member, c.member.user) }) };
      if (kind === 'goodbye') {
        const channel = sendableChannel(c.guild, cfg.goodbye.channelId ?? cfg.channelId);
        if (!channel) throw badRequest('Set a goodbye channel the bot can post in');
        await channel.send(buildMessage(cfg.goodbye.message, { vars: memberVars(c.guild, null, c.member.user) }));
        return { ok: true };
      }
      const template = this.pickTemplate(cfg);
      const payload = cfg.rulesChannelId ? renderMessage(template.message, { 'server.rules': `<#${cfg.rulesChannelId}>` }) : template.message;
      if (!(await this.send(c.guild, cfg.channelId, payload, c.member, c.member.user, template.card))) throw badRequest('Set a welcome channel the bot can post in');
      return { ok: true };
    });

    // Image uploads (card backgrounds). Type is detected from the bytes; files are served back
    // only to members of the same guild with dashboard access.
    app.post(`${base}/uploads`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const c = ctx(req);
      const file = await req.file();
      if (!file) throw badRequest('No file uploaded');
      const data = await file.toBuffer();
      if (file.file.truncated || data.length > 4 * 1024 * 1024) throw badRequest('Images must be at most 4 MB');
      const type = sniffMime(data);
      if (!type || !['image/png', 'image/jpeg', 'image/webp'].includes(type.mime)) throw badRequest('Only PNG, JPEG and WEBP images are accepted');
      const id = randomToken(18);
      await this.core.storage.write('uploads', id, data);
      await this.core.db.insert(uploads).values({ id, guildId: c.guild.id, kind: 'card_background', filename: file.filename.slice(0, 120), mime: type.mime, size: data.length, sha256: sha256(data), createdBy: c.userId });
      return { id, mime: type.mime, size: data.length };
    });

    app.get(`${base}/uploads/:id`, { preHandler: [g.requireAuth, g.guildAccess('community.view')] }, async (req, reply) => {
      const { id } = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/) }).parse(req.params);
      const c = ctx(req);
      const [row] = await this.core.db.select().from(uploads).where(and(eq(uploads.guildId, c.guild.id), eq(uploads.id, id)));
      if (!row) throw notFound('Upload');
      return reply.header('content-type', row.mime).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600').send(await this.core.storage.read('uploads', row.id));
    });
  }
}
