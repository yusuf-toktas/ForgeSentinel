import {
  bitsToPermissions,
  categoryOverwrites,
  channelOverwrites,
  formatCategoryName,
  formatChannelName,
  normalizeName,
  permissionsToBits,
  type CategoryTemplate,
  type ChannelTemplate,
  type OverwriteTemplate,
  type ServerTemplate,
} from '@forge/shared';
import type { GuildSnapshot, SnapshotChannel, SnapshotRole } from './snapshot';

export interface BuildOptions {
  /** Apply template properties (colours, permissions, overwrites, topics…) to matched entities. */
  updateExisting: boolean;
  /** Rename adopted entities to the template's names (e.g. add emoji). */
  renameMatched: boolean;
  /** Edit bot-owned template messages when their content changed. */
  syncMessages: boolean;
  applyModules: boolean;
  reapplyModules: boolean;
  includeGuildSettings: boolean;
  includeOnboarding: boolean;
  includeAutomod: boolean;
  /** Explicitly selected deletions (never automatic). */
  deletions: { channelIds: string[]; roleIds: string[] };
}

export const DEFAULT_OPTIONS: BuildOptions = {
  updateExisting: true,
  renameMatched: false,
  syncMessages: true,
  applyModules: true,
  reapplyModules: false,
  includeGuildSettings: true,
  includeOnboarding: true,
  includeAutomod: true,
  deletions: { channelIds: [], roleIds: [] },
};

export type OpKind =
  | 'role.create'
  | 'role.update'
  | 'role.adopt'
  | 'role.reorder'
  | 'role.delete'
  | 'everyone.update'
  | 'category.create'
  | 'category.update'
  | 'channel.create'
  | 'channel.update'
  | 'channel.delete'
  | 'guild.update'
  | 'community.enable'
  | 'message.post'
  | 'message.sync'
  | 'automod.upsert'
  | 'onboarding.update'
  | 'welcome_screen.update'
  | 'modules.apply'
  | 'access.apply'
  | 'role_panel.upsert'
  | 'ticket_panel.upsert'
  | 'verification_panel.upsert'
  | 'integration.upsert'
  | 'founder.assign'
  | 'botrole.assign'
  | 'manual';

export type Risk = 'safe' | 'caution' | 'destructive' | 'manual';

export interface PlanOp {
  id: string;
  kind: OpKind;
  key?: string;
  targetId?: string;
  title: string;
  detail?: string;
  risk: Risk;
  changes?: { field: string; from: unknown; to: unknown }[];
  dependsOn: string[];
  data?: Record<string, unknown>;
}

export interface Plan {
  templateId: string;
  ops: PlanOp[];
  /** Template keys already matched to Discord IDs (bindings or names). */
  matches: { roles: Record<string, string>; channels: Record<string, string> };
  summary: { create: number; update: number; adopt: number; delete: number; manual: number; total: number };
  warnings: string[];
}

const TYPE_NUMBER = { text: 0, voice: 2, announcement: 5, stage: 13, forum: 15 } as const;
const family = (type: number) => (type === 0 || type === 5 ? 'text' : type === 2 || type === 13 ? 'voice' : type === 15 || type === 16 ? 'forum' : type === 4 ? 'category' : 'other');
const hex = (color: string | null) => (color ? Number.parseInt(color.slice(1), 16) : 0);

/** Overwrite target resolved to a Discord ID (or a pending role key). */
export interface ResolvedOverwrite {
  id: string;
  type: 0 | 1;
  allow: bigint;
  deny: bigint;
  pendingRoleKey?: string;
}

export function resolveOverwrites(list: OverwriteTemplate[], snap: GuildSnapshot, roleIds: Map<string, string>, grantable: bigint): ResolvedOverwrite[] {
  return list.map((o) => {
    const allow = permissionsToBits(o.allow) & grantable;
    const deny = permissionsToBits(o.deny) & grantable;
    if (o.target === '@everyone') return { id: snap.guild.id, type: 0, allow, deny };
    if (o.target === '@bot') return { id: snap.bot.userId, type: 1, allow, deny };
    const id = roleIds.get(o.target);
    return id ? { id, type: 0, allow, deny } : { id: `pending:${o.target}`, type: 0, allow, deny, pendingRoleKey: o.target };
  });
}

function overwritesDiffer(desired: ResolvedOverwrite[], actual: SnapshotChannel['overwrites']): boolean {
  return desired.some((d) => {
    if (d.pendingRoleKey) return true;
    const a = actual.find((x) => x.id === d.id);
    return !a || BigInt(a.allow) !== d.allow || BigInt(a.deny) !== d.deny;
  });
}

export function planTemplate(template: ServerTemplate, snap: GuildSnapshot, bindings: Map<string, string>, options: BuildOptions = DEFAULT_OPTIONS): Plan {
  const ops: PlanOp[] = [];
  const warnings: string[] = [];
  const botBits = BigInt(snap.bot.permissions);
  const grantable = snap.bot.isAdmin ? (1n << 53n) - 1n : botBits;
  const add = (op: PlanOp) => ops.push(op);

  // ── Roles ───────────────────────────────────────────────────────────────────────────────
  const roleMatch = new Map<string, SnapshotRole>();
  const taken = new Set<string>();
  for (const r of template.roles) {
    const boundId = bindings.get(`role:${r.key}`);
    let m = boundId ? snap.roles.find((x) => x.id === boundId && !x.managed) : undefined;
    m ??= snap.roles.find((x) => !x.managed && !taken.has(x.id) && normalizeName(x.name) === normalizeName(r.name));
    if (m) {
      roleMatch.set(r.key, m);
      taken.add(m.id);
    }
  }
  const roleIds = new Map([...roleMatch].map(([k, r]) => [k, r.id]));
  const roleOps: string[] = [];
  for (const r of template.roles) {
    const wanted = permissionsToBits(r.permissions);
    const missing = wanted & ~grantable;
    if (missing) warnings.push(`Role "${r.name}": the bot cannot grant ${bitsToPermissions(missing).join(', ')} — grant them manually if needed.`);
    const m = roleMatch.get(r.key);
    if (!m) {
      const id = `role.create:${r.key}`;
      roleOps.push(id);
      add({ id, kind: 'role.create', key: r.key, title: `Create role ${r.name}`, risk: 'safe', dependsOn: [], data: { name: r.name, color: hex(r.color), hoist: r.hoist, mentionable: r.mentionable, permissions: (wanted & grantable).toString() } });
      continue;
    }
    if (m.position >= snap.bot.highestPosition) {
      add({ id: `manual:role-above-bot:${r.key}`, kind: 'manual', key: r.key, targetId: m.id, title: `Role ${m.name} is above Forge Sentinel`, detail: 'Move the Forge Sentinel role above it so the builder can manage this role.', risk: 'manual', dependsOn: [] });
      continue;
    }
    const changes: PlanOp['changes'] = [];
    const bound = bindings.has(`role:${r.key}`);
    // Renames are opt-in: people often rename channels/roles after setup and we must not undo that.
    if (options.renameMatched && m.name !== r.name) changes.push({ field: 'name', from: m.name, to: r.name });
    if (options.updateExisting) {
      if (m.color !== hex(r.color)) changes.push({ field: 'color', from: m.color, to: hex(r.color) });
      if (m.hoist !== r.hoist) changes.push({ field: 'hoist', from: m.hoist, to: r.hoist });
      if (m.mentionable !== r.mentionable) changes.push({ field: 'mentionable', from: m.mentionable, to: r.mentionable });
      const current = BigInt(m.permissions);
      // Bits the bot cannot grant are left as they are.
      const target = (wanted & grantable) | (current & ~grantable & wanted);
      if (target !== current) changes.push({ field: 'permissions', from: bitsToPermissions(current), to: bitsToPermissions(target) });
    }
    if (changes.length) {
      const id = `role.update:${r.key}`;
      roleOps.push(id);
      add({ id, kind: 'role.update', key: r.key, targetId: m.id, title: `Update role ${m.name}`, risk: changes.some((c) => c.field === 'permissions') ? 'caution' : 'safe', changes, dependsOn: [] });
    } else if (!bound) {
      add({ id: `role.adopt:${r.key}`, kind: 'role.adopt', key: r.key, targetId: m.id, title: `Use existing role ${m.name}`, risk: 'safe', dependsOn: [] });
    }
  }
  const templateRoleKeys = template.roles.map((r) => r.key);
  const ordered = templateRoleKeys.map((k) => roleMatch.get(k));
  const needsReorder = ordered.some((r) => !r) || ordered.some((r, i) => i > 0 && ordered[i - 1] && r && r.position >= ordered[i - 1]!.position);
  if (template.roles.length && needsReorder) {
    add({ id: 'role.reorder', kind: 'role.reorder', title: 'Arrange template roles directly below Forge Sentinel', detail: template.roles.map((r) => r.name).join(' › '), risk: 'caution', dependsOn: [...roleOps], data: { keys: templateRoleKeys } });
  }
  if (template.everyonePermissions) {
    const current = BigInt(snap.everyonePermissions);
    const wanted = permissionsToBits(template.everyonePermissions);
    const target = (wanted & grantable) | (current & ~grantable & wanted);
    if (target !== current) {
      add({
        id: 'everyone.update',
        kind: 'everyone.update',
        title: 'Update @everyone base permissions',
        risk: 'caution',
        changes: [
          { field: 'added', from: null, to: bitsToPermissions(target & ~current) },
          { field: 'removed', from: bitsToPermissions(current & ~target), to: null },
        ],
        dependsOn: [],
        data: { permissions: target.toString() },
      });
    }
  }

  // ── Categories & channels ───────────────────────────────────────────────────────────────
  const communityOn = snap.guild.features.includes('COMMUNITY');
  const communityWillEnable = !communityOn && Boolean(template.guild.community) && snap.bot.isAdmin && options.includeGuildSettings;
  // Discord rejects announcement channel type 5 until Community is already enabled.
  // If this run enables Community, create announcement channels as text first; a later run converts them.
  const communityReady = communityOn;
  const channelMatch = new Map<string, SnapshotChannel>();
  const usedChannels = new Set<string>();
  const findChannel = (key: string, name: string, type: number, parentId: string | null) => {
    const boundId = bindings.get(`channel:${key}`);
    const byId = boundId ? snap.channels.find((c) => c.id === boundId) : undefined;
    if (byId) return byId;
    const candidates = snap.channels.filter((c) => !usedChannels.has(c.id) && family(c.type) === family(type) && normalizeName(c.name) === normalizeName(name));
    return candidates.find((c) => c.parentId === parentId) ?? candidates[0];
  };
  const conflictsOf = (key: string, name: string, type: number) =>
    snap.channels.find((c) => !usedChannels.has(c.id) && family(c.type) !== family(type) && normalizeName(c.name) === normalizeName(name) && !bindings.has(`channel:${key}`));

  const channelOpFor = new Map<string, string>();
  for (const cat of template.categories) {
    const isRoot = cat.key === '__root';
    let catOp: string | undefined;
    let catMatch: SnapshotChannel | undefined;
    if (!isRoot) {
      catMatch = findChannel(cat.key, cat.name, 4, null);
      if (catMatch) {
        usedChannels.add(catMatch.id);
        channelMatch.set(cat.key, catMatch);
      }
      const desired = resolveOverwrites(categoryOverwrites(cat), snap, roleIds, grantable);
      if (!catMatch) {
        catOp = `category.create:${cat.key}`;
        add({ id: catOp, kind: 'category.create', key: cat.key, title: `Create category ${formatCategoryName(cat)}`, risk: 'safe', dependsOn: [...roleOps], data: { name: formatCategoryName(cat) } });
      } else {
        const changes: PlanOp['changes'] = [];
        const bound = bindings.has(`channel:${cat.key}`);
        if (options.renameMatched && catMatch.name !== formatCategoryName(cat)) changes.push({ field: 'name', from: catMatch.name, to: formatCategoryName(cat) });
        if (options.updateExisting && overwritesDiffer(desired, catMatch.overwrites)) changes.push({ field: 'permissions', from: 'current overwrites', to: 'template overwrites' });
        if (changes.length || !bound) {
          catOp = changes.length ? `category.update:${cat.key}` : undefined;
          add({ id: changes.length ? `category.update:${cat.key}` : `category.adopt:${cat.key}`, kind: changes.length ? 'category.update' : 'role.adopt', key: cat.key, targetId: catMatch.id, title: changes.length ? `Update category ${catMatch.name}` : `Use existing category ${catMatch.name}`, risk: changes.some((c) => c.field === 'permissions') ? 'caution' : 'safe', changes, dependsOn: [...roleOps], data: { channel: true } });
        }
      }
    }
    for (const ch of cat.channels) {
      const wantType = TYPE_NUMBER[ch.type];
      const conflict = conflictsOf(ch.key, ch.name, wantType);
      const match = findChannel(ch.key, ch.name, wantType, catMatch?.id ?? null);
      if (match) {
        usedChannels.add(match.id);
        channelMatch.set(ch.key, match);
      }
      const desiredList = isRoot ? ch.overwrites : channelOverwrites(cat, ch);
      const desired = resolveOverwrites(desiredList, snap, roleIds, grantable);
      const deps = [...roleOps, ...(catOp ? [catOp] : [])];
      const displayName = formatChannelName(ch);
      if (!match) {
        if (conflict) {
          add({ id: `manual:type-conflict:${ch.key}`, kind: 'manual', key: ch.key, targetId: conflict.id, title: `"${conflict.name}" exists with a different type`, detail: `The template wants a ${ch.type} channel. Rename or remove the existing one, then run the builder again. Nothing was created to avoid a duplicate.`, risk: 'manual', dependsOn: [] });
          continue;
        }
        const asText = ch.type === 'announcement' && !communityReady;
        const id = `channel.create:${ch.key}`;
        channelOpFor.set(ch.key, id);
        add({
          id,
          kind: 'channel.create',
          key: ch.key,
          title: `Create ${asText ? 'text (announcement after Community)' : ch.type} channel ${displayName}`,
          detail: asText ? 'Announcement channels need the Community feature; it is created as a text channel and converted when you run the builder again after enabling Community.' : undefined,
          risk: 'safe',
          // If Community is being enabled in this run, this is intentionally a text channel first.
          // It must exist before community.enable can select it as the updates channel.
          dependsOn: deps,
          data: { name: displayName, type: asText ? 0 : wantType, parentKey: isRoot ? null : cat.key },
        });
        continue;
      }
      const changes: PlanOp['changes'] = [];
      const bound = bindings.has(`channel:${ch.key}`);
      if (options.renameMatched && match.name !== displayName) changes.push({ field: 'name', from: match.name, to: displayName });
      const wantParent = isRoot ? null : (catMatch?.id ?? `pending:${cat.key}`);
      if (match.parentId !== wantParent) changes.push({ field: 'parent', from: match.parentId, to: isRoot ? null : cat.key });
      if (options.updateExisting) {
        if (ch.topic !== undefined && (match.topic ?? '') !== ch.topic) changes.push({ field: 'topic', from: match.topic, to: ch.topic });
        if (match.nsfw !== ch.nsfw) changes.push({ field: 'nsfw', from: match.nsfw, to: ch.nsfw });
        if ((family(wantType) === 'text' || family(wantType) === 'forum') && match.slowmode !== ch.slowmode) changes.push({ field: 'slowmode', from: match.slowmode, to: ch.slowmode });
        if (family(wantType) === 'voice' && match.userLimit !== ch.userLimit) changes.push({ field: 'userLimit', from: match.userLimit, to: ch.userLimit });
        if (overwritesDiffer(desired, match.overwrites)) changes.push({ field: 'permissions', from: 'current overwrites', to: 'template overwrites' });
        if (ch.forum) {
          const want = ch.forum.tags.map((t) => `${t.name}|${t.emoji ?? ''}|${t.moderated}`).sort().join(',');
          const have = match.tags.map((t) => `${t.name}|${t.emoji ?? ''}|${t.moderated}`).sort().join(',');
          if (want !== have) changes.push({ field: 'tags', from: match.tags.map((t) => t.name), to: ch.forum.tags.map((t) => t.name) });
          if (match.requireTag !== ch.forum.requireTag) changes.push({ field: 'requireTag', from: match.requireTag, to: ch.forum.requireTag });
        }
      }
      if (ch.type === 'announcement' && match.type === 0 && communityReady) changes.push({ field: 'type', from: 'text', to: 'announcement' });
      if (changes.length) {
        const id = `channel.update:${ch.key}`;
        channelOpFor.set(ch.key, id);
        add({ id, kind: 'channel.update', key: ch.key, targetId: match.id, title: `Update ${match.name}`, risk: changes.some((c) => c.field === 'permissions' || c.field === 'type' || c.field === 'parent') ? 'caution' : 'safe', changes, dependsOn: [...deps, ...(changes.some((c) => c.field === 'type') && communityWillEnable ? ['community.enable'] : [])] });
      } else if (!bound) {
        add({ id: `channel.adopt:${ch.key}`, kind: 'role.adopt', key: ch.key, targetId: match.id, title: `Use existing channel ${match.name}`, risk: 'safe', dependsOn: [], data: { channel: true } });
      }
    }
  }
  const allChannelOps = [...channelOpFor.values(), ...ops.filter((o) => o.kind === 'category.create' || o.kind === 'category.update').map((o) => o.id)];

  // ── Guild settings & community ──────────────────────────────────────────────────────────
  if (options.includeGuildSettings) {
    const g = template.guild;
    const changes: PlanOp['changes'] = [];
    const levels = ['none', 'low', 'medium', 'high', 'very_high'];
    const filters = ['disabled', 'members_without_roles', 'all_members'];
    if (g.name && g.name !== snap.guild.name) changes.push({ field: 'name', from: snap.guild.name, to: g.name });
    if (g.description !== undefined && communityReady && (snap.guild.description ?? '') !== g.description) changes.push({ field: 'description', from: snap.guild.description, to: g.description });
    if (g.verificationLevel && levels.indexOf(g.verificationLevel) !== snap.guild.verificationLevel) changes.push({ field: 'verificationLevel', from: levels[snap.guild.verificationLevel], to: g.verificationLevel });
    if (g.explicitContentFilter && filters.indexOf(g.explicitContentFilter) !== snap.guild.explicitContentFilter) changes.push({ field: 'explicitContentFilter', from: filters[snap.guild.explicitContentFilter], to: g.explicitContentFilter });
    if (g.defaultNotifications && (g.defaultNotifications === 'only_mentions' ? 1 : 0) !== snap.guild.defaultNotifications) changes.push({ field: 'defaultNotifications', from: snap.guild.defaultNotifications, to: g.defaultNotifications });
    if (g.systemChannel && channelMatch.get(g.systemChannel)?.id !== snap.guild.systemChannelId) changes.push({ field: 'systemChannel', from: snap.guild.systemChannelId, to: g.systemChannel });
    if (g.suppressJoinNotifications !== undefined && Boolean(snap.guild.systemChannelFlags & 1) !== g.suppressJoinNotifications) changes.push({ field: 'suppressJoinNotifications', from: Boolean(snap.guild.systemChannelFlags & 1), to: g.suppressJoinNotifications });
    // Only depend on the channel actually referenced (depending on all channels would create a cycle
    // with announcement channels that wait for Community, which waits for these settings).
    const systemDep = g.systemChannel ? [channelOpFor.get(g.systemChannel)].filter((x): x is string => Boolean(x)) : [];
    if (changes.length) add({ id: 'guild.update', kind: 'guild.update', title: 'Update server settings', risk: 'caution', changes, dependsOn: systemDep });
    if (g.community && !communityOn) {
      if (snap.bot.isAdmin) {
        add({ id: 'community.enable', kind: 'community.enable', title: 'Enable the Community feature', detail: `Rules: #${g.community.rulesChannel}, updates: #${g.community.updatesChannel}`, risk: 'caution', dependsOn: [...allChannelOps.filter((id) => id.endsWith(`:${g.community!.rulesChannel}`) || id.endsWith(`:${g.community!.updatesChannel}`)), ...(changes.length ? ['guild.update'] : [])] });
      } else {
        add({ id: 'manual:community', kind: 'manual', title: 'Enable Community (needs Administrator)', detail: 'Enable it in Server Settings → Enable Community, or grant Forge Sentinel Administrator temporarily, then run the builder again.', risk: 'manual', dependsOn: [] });
      }
    } else if (g.community && communityOn) {
      const rules = channelMatch.get(g.community.rulesChannel)?.id;
      const updates = channelMatch.get(g.community.updatesChannel)?.id;
      if (rules !== snap.guild.rulesChannelId || updates !== snap.guild.publicUpdatesChannelId) {
        add({ id: 'community.channels', kind: 'guild.update', title: 'Set Community rules / updates channels', risk: 'caution', dependsOn: [...allChannelOps], data: { communityChannels: true } });
      }
    }
  }

  // ── Messages ────────────────────────────────────────────────────────────────────────────
  for (const cat of template.categories) {
    for (const ch of cat.channels) {
      for (const m of ch.messages) {
        const bindingKey = `message:${ch.key}/${m.key}`;
        const bound = bindings.get(bindingKey);
        const deps = channelOpFor.get(ch.key) ? [channelOpFor.get(ch.key)!] : [];
        if (bound && !options.syncMessages) continue;
        add({
          id: `${bound ? 'message.sync' : 'message.post'}:${ch.key}/${m.key}`,
          kind: bound ? 'message.sync' : 'message.post',
          key: bindingKey,
          targetId: bound,
          title: bound ? `Check message "${m.key}" in #${ch.name}` : `Post message "${m.key}" in #${ch.name}`,
          risk: 'safe',
          dependsOn: [...deps, ...(ops.some((o) => o.id === 'role.reorder') ? ['role.reorder'] : [])],
          data: { channelKey: ch.key, messageKey: m.key, pin: m.pin },
        });
      }
    }
  }

  // ── AutoMod, onboarding, welcome screen ─────────────────────────────────────────────────
  const communityDeps = communityWillEnable ? ['community.enable'] : [];
  if (options.includeAutomod) {
    for (const rule of template.automod) {
      add({ id: `automod.upsert:${rule.key}`, kind: 'automod.upsert', key: rule.key, title: `AutoMod rule: ${rule.name}`, risk: 'safe', dependsOn: [...allChannelOps, ...roleOps] });
    }
  }
  if (options.includeOnboarding && template.onboarding) {
    if (communityReady) add({ id: 'onboarding.update', kind: 'onboarding.update', title: 'Configure Discord Onboarding', detail: `${template.onboarding.prompts.length} question(s), ${template.onboarding.defaultChannels.length} default channel(s)`, risk: 'caution', dependsOn: [...allChannelOps, ...roleOps, ...communityDeps] });
    else add({ id: 'manual:onboarding', kind: 'manual', title: 'Onboarding needs Community', detail: 'Enable Community, then run the builder again to configure onboarding.', risk: 'manual', dependsOn: [] });
  }
  if (options.includeOnboarding && template.welcomeScreen && communityReady) {
    add({ id: 'welcome_screen.update', kind: 'welcome_screen.update', title: 'Configure the welcome screen', risk: 'safe', dependsOn: [...allChannelOps, ...communityDeps] });
  }

  // ── Bot modules, panels, integrations ───────────────────────────────────────────────────
  const modulesApplied = bindings.has('modules');
  const everything = ops.map((o) => o.id).filter((id) => !id.startsWith('manual:'));
  if (options.applyModules && Object.keys(template.modules).length && (!modulesApplied || options.reapplyModules)) {
    add({ id: 'modules.apply', kind: 'modules.apply', title: 'Apply Forge Sentinel module settings', detail: Object.keys(template.modules).join(', '), risk: modulesApplied ? 'caution' : 'safe', dependsOn: everything });
  }
  if (template.accessPolicy.length && (!bindings.has('access') || options.reapplyModules)) {
    add({ id: 'access.apply', kind: 'access.apply', title: 'Bind dashboard permission presets to roles', detail: template.accessPolicy.map((a) => `${a.role} → ${a.preset}`).join(', '), risk: 'caution', dependsOn: [...roleOps] });
  }
  const afterModules = ops.some((o) => o.id === 'modules.apply') ? ['modules.apply'] : [];
  for (const p of template.rolePanels) {
    add({ id: `role_panel.upsert:${p.key}`, kind: 'role_panel.upsert', key: p.key, targetId: bindings.get(`panel:${p.key}`), title: `Role panel "${p.name}" in #${p.channel}`, risk: 'safe', dependsOn: [...everything, ...afterModules] });
  }
  for (const p of template.ticketPanels) {
    add({ id: `ticket_panel.upsert:${p.key}`, kind: 'ticket_panel.upsert', key: p.key, targetId: bindings.get(`ticketpanel:${p.key}`), title: `Ticket panel "${p.name}" in #${p.channel}`, risk: 'safe', dependsOn: [...everything, ...afterModules] });
  }
  const verificationCfg = template.modules.verification as { enabled?: boolean } | undefined;
  if (verificationCfg?.enabled) {
    add({ id: 'verification_panel.upsert', kind: 'verification_panel.upsert', title: 'Verification panel', targetId: bindings.get('verification-panel'), risk: 'safe', dependsOn: [...everything, ...afterModules] });
  }
  for (const i of template.integrations) {
    const key = `${i.repo}>${i.channel}>${i.events.join('+')}`;
    if (bindings.has(`integration:${key}`)) continue;
    add({ id: `integration.upsert:${key}`, kind: 'integration.upsert', key, title: `GitHub ${i.events.join(', ')}: ${i.repo} → #${i.channel}`, risk: 'safe', dependsOn: [...everything] });
  }
  const founder = template.roles.find((r) => r.assignment === 'owner');
  if (founder) add({ id: 'founder.assign', kind: 'founder.assign', key: founder.key, title: `Give ${founder.name} to the server owner`, risk: 'safe', dependsOn: roleOps.filter((id) => id.endsWith(`:${founder.key}`)).concat(ops.some((o) => o.id === 'role.reorder') ? ['role.reorder'] : []) });
  const botRole = template.roles.find((r) => r.assignment === 'bots');
  if (botRole) add({ id: 'botrole.assign', kind: 'botrole.assign', key: botRole.key, title: `Give ${botRole.name} to bot accounts`, risk: 'safe', dependsOn: roleOps.filter((id) => id.endsWith(`:${botRole.key}`)).concat(ops.some((o) => o.id === 'role.reorder') ? ['role.reorder'] : []) });

  // ── Explicit deletions ──────────────────────────────────────────────────────────────────
  const boundIds = new Set(bindings.values());
  for (const id of options.deletions.channelIds) {
    const ch = snap.channels.find((c) => c.id === id);
    if (!ch || boundIds.has(id)) continue;
    add({ id: `channel.delete:${id}`, kind: 'channel.delete', targetId: id, title: `Delete channel ${ch.name}`, detail: 'Messages in this channel are lost permanently.', risk: 'destructive', dependsOn: [] });
  }
  for (const id of options.deletions.roleIds) {
    const role = snap.roles.find((r) => r.id === id);
    if (!role || role.managed || boundIds.has(id) || role.position >= snap.bot.highestPosition) continue;
    add({ id: `role.delete:${id}`, kind: 'role.delete', targetId: id, title: `Delete role ${role.name}`, risk: 'destructive', dependsOn: [] });
  }

  for (const step of template.manualSteps) add({ id: `manual:${step.id}`, kind: 'manual', title: step.title, detail: step.description, risk: 'manual', dependsOn: [] });

  if (!(botBits & (1n << 28n)) && !snap.bot.isAdmin) warnings.push('Forge Sentinel lacks Manage Roles.');
  if (!(botBits & (1n << 4n)) && !snap.bot.isAdmin) warnings.push('Forge Sentinel lacks Manage Channels.');
  const newChannels = ops.filter((o) => o.kind === 'channel.create' || o.kind === 'category.create').length;
  if (snap.channels.length + newChannels > 500) warnings.push('Discord allows at most 500 channels per server.');
  if (snap.roles.length + ops.filter((o) => o.kind === 'role.create').length > 249) warnings.push('Discord allows at most 250 roles per server.');

  const count = (kinds: OpKind[]) => ops.filter((o) => kinds.includes(o.kind)).length;
  return {
    templateId: template.id,
    ops,
    matches: { roles: Object.fromEntries(roleIds), channels: Object.fromEntries([...channelMatch].map(([k, c]) => [k, c.id])) },
    warnings,
    summary: {
      create: count(['role.create', 'category.create', 'channel.create', 'message.post']),
      update: count(['role.update', 'category.update', 'channel.update', 'everyone.update', 'guild.update', 'role.reorder', 'community.enable', 'message.sync', 'onboarding.update', 'welcome_screen.update', 'modules.apply', 'access.apply', 'automod.upsert', 'role_panel.upsert', 'ticket_panel.upsert', 'verification_panel.upsert', 'integration.upsert', 'founder.assign', 'botrole.assign']),
      adopt: count(['role.adopt']),
      delete: count(['channel.delete', 'role.delete']),
      manual: count(['manual']),
      total: ops.length,
    },
  };
}

/** Desired overwrites (with template keys) for a template channel or category. */
export function desiredOverwritesFor(template: ServerTemplate, key: string): OverwriteTemplate[] | null {
  for (const cat of template.categories) {
    if (cat.key === key) return categoryOverwrites(cat);
    const ch = cat.channels.find((c) => c.key === key);
    if (ch) return cat.key === '__root' ? ch.overwrites : channelOverwrites(cat, ch);
  }
  return null;
}

export function findTemplateChannel(template: ServerTemplate, key: string): { category: CategoryTemplate; channel: ChannelTemplate } | null {
  for (const category of template.categories) {
    const channel = category.channels.find((c) => c.key === key);
    if (channel) return { category, channel };
  }
  return null;
}
