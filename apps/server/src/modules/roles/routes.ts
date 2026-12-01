import { bitsToPermissions, permissionNameSchema, permissionsToBits } from '@forge/shared';
import { PermissionFlagsBits } from 'discord.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorCanManageRole, botCanManageRole, describeDenial } from '../../core/permissions';
import { forbidden, notFound } from '../../http/errors';
import { ctx, type Guards } from '../../http/guards';
import { call, snowflake } from '../../http/validation';
import type { Core } from '../../types';
import { panelInputSchema, type RoleService } from './service';

export function registerRoleRoutes(app: FastifyInstance, g: Guards, core: Core, roles: RoleService): void {
  const base = '/api/guilds/:guildId';
  const view = { preHandler: [g.requireAuth, g.guildAccess('community.view')] };
  const manage = { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('community.manage')] };
  const idParam = z.object({ guildId: snowflake, id: z.coerce.number().int().positive() });

  app.get(`${base}/role-panels`, view, async (req) => roles.list(ctx(req).guild.id));

  app.post(`${base}/role-panels`, manage, async (req) => {
    const c = ctx(req);
    return call(() => roles.save(c.guild, panelInputSchema.parse(req.body), c.member));
  });

  app.put(`${base}/role-panels/:id`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    return call(() => roles.save(c.guild, panelInputSchema.parse(req.body), c.member, id));
  });

  app.delete(`${base}/role-panels/:id`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    await call(() => roles.remove(c.guild, id, c.userId));
    return { ok: true };
  });

  app.get(`${base}/temp-roles`, view, async (req) => roles.activeTempRoles(ctx(req).guild.id));

  app.delete(`${base}/temp-roles/:id`, manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = ctx(req);
    await call(() => roles.cancelTempRole(c.guild, id, c.userId));
    return { ok: true };
  });

  // Discord role editing with strict parity: the actor must outrank the role and may only grant
  // permissions they hold themselves (Discord enforces the same rule).
  app.patch(`${base}/roles/:roleId`, { preHandler: [g.requireAuth, g.requireCsrf, g.guildAccess('roles.manage')] }, async (req) => {
    const { roleId } = z.object({ roleId: snowflake }).parse(req.params);
    const body = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        color: z.number().int().min(0).max(0xffffff).optional(),
        hoist: z.boolean().optional(),
        mentionable: z.boolean().optional(),
        permissions: z.array(permissionNameSchema).optional(),
      })
      .parse(req.body);
    const c = ctx(req);
    const role = c.guild.roles.cache.get(roleId);
    if (!role) throw notFound('Role');
    const actorCheck = actorCanManageRole(c.member, role);
    if (!actorCheck.ok) throw forbidden(describeDenial(actorCheck));
    const botCheck = botCanManageRole(c.guild.members.me!, role);
    if (!botCheck.ok) throw forbidden(describeDenial(botCheck));
    const isOwner = c.member.id === c.guild.ownerId;
    let permissions: bigint | undefined;
    if (body.permissions) {
      permissions = permissionsToBits(body.permissions);
      const added = permissions & ~role.permissions.bitfield;
      if (!isOwner) {
        if (added & PermissionFlagsBits.Administrator) throw forbidden('Only the server owner can grant Administrator through Forge Sentinel');
        const missing = added & ~c.member.permissions.bitfield;
        if (missing && !c.member.permissions.has(PermissionFlagsBits.Administrator)) throw forbidden(`You cannot grant permissions you do not have: ${bitsToPermissions(missing).join(', ')}`);
      }
    }
    const before = { name: role.name, color: role.color, hoist: role.hoist, mentionable: role.mentionable, permissions: role.permissions.bitfield.toString() };
    await role.edit({ name: body.name, color: body.color, hoist: body.hoist, mentionable: body.mentionable, permissions, reason: `Dashboard: ${c.session.user.username}` });
    await core.audit.record({ guildId: c.guild.id, actorId: c.userId, actorType: 'user', source: 'dashboard', action: 'roles.edit', targetType: 'role', targetId: role.id, details: { before, after: { ...body, permissions: permissions?.toString() } }, ip: req.ip });
    return { ok: true };
  });
}
