import type { ModuleConfig } from '@forge/shared';
import {
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Message,
} from 'discord.js';
import { createHash } from 'node:crypto';
import { buildMessage, COLORS, sendableChannel, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';
import type { ModerationService } from '../moderation/service';
import type { AntiScamService } from './antiscam';
import { extractInvites, extractLinks } from './links';
import type { QuarantineService } from './quarantine';

type AutoModConfig = ModuleConfig<'automod'>;

// ── Pure content rules (unit-tested) ────────────────────────────────────────────────────────
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's' };
export function normalizeWords(text: string): string {
  return [...text.normalize('NFKD').replace(/[\u{0300}-\u{036F}]/gu, '').toLowerCase()].map((c) => LEET[c] ?? c).join('').replace(/ı/g, 'i');
}

export function matchBadWord(text: string, words: readonly string[], mode: 'word' | 'contains'): string | null {
  if (!words.length) return null;
  const norm = normalizeWords(text);
  const tokens = norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const raw of words) {
    const w = normalizeWords(raw.trim());
    if (!w) continue;
    const core = w.replace(/^\*|\*$/g, '');
    if (!core) continue;
    if (mode === 'contains' || (w.startsWith('*') && w.endsWith('*'))) {
      if (norm.includes(core)) return raw;
    } else if (w.startsWith('*')) {
      if (tokens.some((t) => t.endsWith(core))) return raw;
    } else if (w.endsWith('*')) {
      if (tokens.some((t) => t.startsWith(core))) return raw;
    } else if (tokens.includes(core)) return raw;
  }
  return null;
}

export function capsViolation(text: string, minLength: number, percent: number): boolean {
  const letters = [...text].filter((c) => /\p{L}/u.test(c) && c.toLowerCase() !== c.toUpperCase());
  if (letters.length < minLength) return false;
  const upper = letters.filter((c) => c === c.toUpperCase()).length;
  return (upper / letters.length) * 100 >= percent;
}

export function emojiCount(text: string): number {
  const custom = text.match(/<a?:\w{2,32}:\d{15,21}>/g)?.length ?? 0;
  const unicode = text.replace(/<a?:\w{2,32}:\d{15,21}>/g, '').match(/\p{Extended_Pictographic}/gu)?.length ?? 0;
  return custom + unicode;
}

/** Sliding-window tracker for flood and duplicate detection (per guild member). */
export class SpamTracker {
  private recent = new Map<string, { at: number; hash: string }[]>();

  record(key: string, content: string, now = Date.now(), keepMs = 600_000): { at: number; hash: string }[] {
    const hash = createHash('sha1').update(content.trim().toLowerCase()).digest('base64');
    const list = (this.recent.get(key) ?? []).filter((e) => now - e.at <= keepMs);
    list.push({ at: now, hash });
    if (list.length > 50) list.splice(0, list.length - 50);
    this.recent.set(key, list);
    return list;
  }

  static flood(list: { at: number }[], messages: number, seconds: number, now = Date.now()): boolean {
    return list.filter((e) => now - e.at <= seconds * 1000).length > messages;
  }

  static duplicates(list: { at: number; hash: string }[], count: number, seconds: number, now = Date.now()): boolean {
    const last = list[list.length - 1];
    if (!last) return false;
    return list.filter((e) => e.hash === last.hash && now - e.at <= seconds * 1000).length >= count;
  }

  prune(now = Date.now()): void {
    for (const [k, v] of this.recent) if (!v.length || now - v[v.length - 1]!.at > 600_000) this.recent.delete(k);
  }
}

export type RuleName = 'flood' | 'duplicates' | 'emoji' | 'caps' | 'mentions' | 'invites' | 'links' | 'badWords';

const RULE_LABEL: Record<RuleName | 'scam', [string, string]> = {
  flood: ['sending messages too fast', 'çok hızlı mesaj gönderme'],
  duplicates: ['repeated messages', 'tekrarlanan mesajlar'],
  emoji: ['too many emoji', 'çok fazla emoji'],
  caps: ['excessive capital letters', 'aşırı büyük harf'],
  mentions: ['mass mentions', 'toplu etiketleme'],
  invites: ['unauthorized server invites', 'izinsiz sunucu daveti'],
  links: ['links are not allowed here', 'burada bağlantı paylaşmak yasak'],
  badWords: ['blocked words', 'yasaklı kelimeler'],
  scam: ['a dangerous link', 'tehlikeli bağlantı'],
};

/**
 * The message pipeline: anti-scam first, then auto-mod rules, with escalating punishments
 * (strikes per member within a window). Staff (Manage Messages) are exempt from auto-mod rules
 * but not from anti-scam, because compromised staff accounts are a common scam vector.
 */
export class AutoModService {
  readonly tracker = new SpamTracker();
  private strikes = new Map<string, number[]>();
  private noticeAt = new Map<string, number>();
  private inviteCache = new Map<string, { guildId: string | null; at: number }>();
  /** Recently actioned message authors — leveling skips XP for them. */
  readonly flagged = new Map<string, number>();

  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
    private readonly mod: ModerationService,
    private readonly scam: AntiScamService,
    private readonly quarantine: QuarantineService,
  ) {
    const t = setInterval(() => this.prune(), 300_000);
    t.unref();
  }

  private prune(): void {
    const now = Date.now();
    this.tracker.prune(now);
    for (const [k, v] of this.strikes) if (!v.length || now - v[v.length - 1]! > 86_400_000) this.strikes.delete(k);
    for (const [k, at] of this.flagged) if (now - at > 120_000) this.flagged.delete(k);
    for (const [k, v] of this.inviteCache) if (now - v.at > 600_000) this.inviteCache.delete(k);
  }

  isFlagged(guildId: string, userId: string): boolean {
    const at = this.flagged.get(`${guildId}:${userId}`);
    return at !== undefined && Date.now() - at < 120_000;
  }

  /** Returns true when the message was actioned (callers should skip XP, triggers, etc.). */
  async handle(message: Message<true>): Promise<boolean> {
    const member = message.member;
    if (!member || message.author.bot || message.system) return false;
    const guild = message.guild;
    if (await this.handleScam(message, member)) return true;
    const cfg = await this.core.configs.get(guild.id, 'automod');
    if (!cfg.enabled || cfg.exemptChannelIds.includes(message.channelId) || cfg.exemptRoleIds.some((id) => member.roles.cache.has(id))) return false;
    const perms = message.channel.permissionsFor(member);
    if (perms?.has(PermissionFlagsBits.ManageMessages) || member.permissions.has(PermissionFlagsBits.Administrator)) return false;
    const rule = await this.evaluate(message, member, cfg, perms?.has(PermissionFlagsBits.MentionEveryone) ?? false);
    if (!rule) return false;
    await this.violation(message, member, cfg, rule.rule, rule.detail);
    return true;
  }

  private async evaluate(message: Message<true>, member: GuildMember, cfg: AutoModConfig, canMentionEveryone: boolean): Promise<{ rule: RuleName; detail?: string } | null> {
    const content = message.content;
    const list = this.tracker.record(`${message.guildId}:${member.id}`, content || `#${message.attachments.size}`);
    if (cfg.flood.enabled && SpamTracker.flood(list, cfg.flood.messages, cfg.flood.seconds)) return { rule: 'flood' };
    if (cfg.duplicates.enabled && content.trim().length > 0 && SpamTracker.duplicates(list, cfg.duplicates.count, cfg.duplicates.seconds)) return { rule: 'duplicates' };
    if (!content) return null;
    if (cfg.mentions.enabled) {
      if (message.mentions.users.size > cfg.mentions.maxUsers || message.mentions.roles.size > cfg.mentions.maxRoles) return { rule: 'mentions' };
      if (cfg.mentions.blockEveryone && !canMentionEveryone && /@(everyone|here)\b/.test(content)) return { rule: 'mentions', detail: 'everyone' };
    }
    if (cfg.badWords.enabled) {
      const w = matchBadWord(content, cfg.badWords.words, cfg.badWords.match);
      if (w) return { rule: 'badWords', detail: w };
    }
    if (cfg.caps.enabled && capsViolation(content, cfg.caps.minLength, cfg.caps.percent)) return { rule: 'caps' };
    if (cfg.emoji.enabled && emojiCount(content) > cfg.emoji.max) return { rule: 'emoji' };
    if (cfg.invites.enabled && cfg.invites.policy !== 'allow') {
      for (const code of extractInvites(content)) {
        if (cfg.invites.policy === 'block') return { rule: 'invites', detail: code };
        const target = await this.inviteGuild(code);
        if (target !== undefined && target !== message.guildId && !(target && cfg.invites.allowedGuildIds.includes(target))) return { rule: 'invites', detail: code };
      }
    }
    if (cfg.links.enabled && !cfg.links.allowedChannelIds.includes(message.channelId)) {
      const allow = new Set(cfg.links.allowlist);
      const bad = extractLinks(content).find((l) => l.explicit && !allow.has(l.domain) && !allow.has(l.host));
      if (bad) return { rule: 'links', detail: bad.domain };
    }
    return null;
  }

  /** Guild ID behind an invite; null = dead invite, undefined = unknown (fail open). */
  private async inviteGuild(code: string): Promise<string | null | undefined> {
    const cached = this.inviteCache.get(code);
    if (cached && Date.now() - cached.at < 600_000) return cached.guildId;
    try {
      const invite = await this.core.client.fetchInvite(code);
      const guildId = invite.guild?.id ?? null;
      this.inviteCache.set(code, { guildId, at: Date.now() });
      return guildId;
    } catch (err) {
      if ((err as { code?: number }).code === 10006) {
        this.inviteCache.set(code, { guildId: null, at: Date.now() });
        return null;
      }
      return undefined;
    }
  }

  private async handleScam(message: Message<true>, member: GuildMember): Promise<boolean> {
    if (!message.content) return false;
    const cfg = await this.core.configs.get(message.guildId, 'antiscam');
    if (!cfg.enabled || cfg.exemptChannelIds.includes(message.channelId) || cfg.exemptRoleIds.some((id) => member.roles.cache.has(id))) return false;
    const result = this.scam.check(message.content, cfg);
    if (result.verdict === 'allow') return false;
    const guild = message.guild;
    const top = result.hits.find((h) => h.verdict === 'block') ?? result.hits[0];
    const description = [
      `<@${member.id}> (${userTag(member.user)}) in <#${message.channelId}>`,
      top ? `Link: \`${top.link.host}\` · ${top.reason}${top.detail ? ` (${top.detail})` : ''}` : `Scam-like text (score ${result.textScore})`,
      result.verdict === 'flag' ? `[Jump to message](${message.url})` : '',
    ].filter(Boolean);
    const channelId = cfg.notifyChannelId;
    const embed = { title: result.verdict === 'block' ? '🚫 Dangerous link removed' : '⚠️ Suspicious link', color: result.verdict === 'block' ? COLORS.red : COLORS.orange, description: description.join('\n') };
    if (result.verdict === 'flag') {
      await this.notifyStaff(guild, channelId, embed);
      return false;
    }
    this.flagged.set(`${guild.id}:${member.id}`, Date.now());
    if (cfg.action !== 'flag') await message.delete().catch(() => undefined);
    if (top) await this.scam.recordHit(guild.id, top.link.domain, member.id);
    const me = guild.members.me!;
    const reason = `Anti-scam: ${top?.reason ?? 'scam text'} (${top?.link.host ?? 'no link'})`;
    if (cfg.action === 'delete_timeout' && member.moderatable) {
      await this.mod.timeout({ guild, member: me, source: 'antiscam', reason }, member, cfg.timeoutMinutes * 60).catch(() => undefined);
    }
    if (cfg.action === 'delete_quarantine') {
      await this.quarantine.apply(guild, member, { reason, source: 'antiscam', actor: me }).catch(() => undefined);
    }
    await this.notifyStaff(guild, channelId, embed);
    await this.noticeUser(message, member, 'scam');
    return true;
  }

  private async notifyStaff(guild: Guild, channelId: string | null, embed: { title: string; color: number; description: string }): Promise<void> {
    const channel = sendableChannel(guild, channelId);
    if (channel) await channel.send(buildMessage({ content: '', embeds: [{ ...embed, timestamp: true, fields: [] }], rows: [] })).catch(() => undefined);
    else await this.logs.send(guild.id, 'security', embed);
  }

  private async violation(message: Message<true>, member: GuildMember, cfg: AutoModConfig, rule: RuleName, detail?: string): Promise<void> {
    const guild = message.guild;
    this.flagged.set(`${guild.id}:${member.id}`, Date.now());
    this.core.stats.inc(guild.id, 'automod.violations', rule);
    if (cfg.deleteMessage) await message.delete().catch(() => undefined);
    const key = `${guild.id}:${member.id}`;
    const now = Date.now();
    const strikes = (this.strikes.get(key) ?? []).filter((t) => now - t <= cfg.strikeWindowMinutes * 60_000);
    strikes.push(now);
    this.strikes.set(key, strikes);
    if (cfg.notifyUser) await this.noticeUser(message, member, rule);
    const step = cfg.punishments.find((p) => p.strikes === strikes.length);
    let punishment = '';
    if (step) {
      const me = guild.members.me!;
      const sys = { guild, member: me, source: 'automod' as const, reason: `Auto-mod: ${rule} (${strikes.length} strikes in ${cfg.strikeWindowMinutes} min)` };
      try {
        if (step.action === 'warn') await this.mod.warn(sys, member);
        if (step.action === 'timeout') await this.mod.timeout(sys, member, Math.max(60, step.durationMinutes * 60));
        if (step.action === 'kick') await this.mod.kick(sys, member);
        if (step.action === 'ban') await this.mod.ban(sys, member.id, { durationSeconds: step.durationMinutes ? step.durationMinutes * 60 : null });
        punishment = ` → ${step.action}`;
      } catch (err) {
        punishment = ` → ${step.action} failed: ${(err as Error).message}`;
      }
    }
    void this.logs.send(guild.id, 'mod', {
      title: `Auto-mod · ${rule}${punishment}`,
      color: COLORS.orange,
      description: `<@${member.id}> (${userTag(member.user)}) in <#${message.channelId}> · strike ${strikes.length}${detail ? ` · ${detail}` : ''}`,
      fields: message.content ? [{ name: 'Excerpt', value: message.content.slice(0, 200), inline: false }] : [],
    });
  }

  private async noticeUser(message: Message<true>, member: GuildMember, rule: RuleName | 'scam'): Promise<void> {
    const key = `${message.guildId}:${member.id}`;
    if (Date.now() - (this.noticeAt.get(key) ?? 0) < 20_000) return;
    this.noticeAt.set(key, Date.now());
    const general = await this.core.configs.get(message.guildId, 'general');
    const [en, tr] = RULE_LABEL[rule];
    const text = general.locale === 'tr' ? `⚠️ <@${member.id}>, mesajın kaldırıldı: ${tr}.` : `⚠️ <@${member.id}>, your message was removed: ${en}.`;
    const notice = await message.channel.send({ content: text, allowedMentions: { users: [member.id] } }).catch(() => null);
    if (notice) setTimeout(() => void notice.delete().catch(() => undefined), 6000).unref();
  }

  // ── Discord native AutoMod ──────────────────────────────────────────────────────────────
  /** Create/update Forge Sentinel's managed native rules from the auto-mod configuration. */
  async syncNative(guild: Guild, actorId: string | null): Promise<{ created: string[]; updated: string[]; disabled: string[]; errors: string[] }> {
    const cfg = await this.core.configs.get(guild.id, 'automod');
    const out = { created: [] as string[], updated: [] as string[], disabled: [] as string[], errors: [] as string[] };
    const botId = this.core.client.user!.id;
    const existing = await guild.autoModerationRules.fetch();
    const alertActions = cfg.native.alertChannelId ? [{ type: AutoModerationActionType.SendAlertMessage, metadata: { channel: cfg.native.alertChannelId } }] : [];
    const exemptRoles = cfg.exemptRoleIds.slice(0, 20);
    const exemptChannels = cfg.exemptChannelIds.slice(0, 50);
    const desired = [
      {
        name: 'Forge Sentinel · Keywords',
        triggerType: AutoModerationRuleTriggerType.Keyword,
        enabled: cfg.native.syncBadWords && cfg.badWords.words.length > 0,
        triggerMetadata: { keywordFilter: cfg.badWords.words.slice(0, 1000).map((w) => (cfg.badWords.match === 'contains' && !w.includes('*') ? `*${w}*` : w).slice(0, 60)) },
      },
      { name: 'Forge Sentinel · Spam', triggerType: AutoModerationRuleTriggerType.Spam, enabled: cfg.native.spam, triggerMetadata: {} },
      {
        name: 'Forge Sentinel · Mention spam',
        triggerType: AutoModerationRuleTriggerType.MentionSpam,
        enabled: cfg.native.mentionSpam.enabled,
        triggerMetadata: { mentionTotalLimit: cfg.native.mentionSpam.limit, mentionRaidProtectionEnabled: cfg.native.mentionSpam.raidProtection },
      },
      {
        name: 'Forge Sentinel · Presets',
        triggerType: AutoModerationRuleTriggerType.KeywordPreset,
        enabled: cfg.native.presets.profanity || cfg.native.presets.sexualContent || cfg.native.presets.slurs,
        triggerMetadata: {
          presets: [
            ...(cfg.native.presets.profanity ? [AutoModerationRuleKeywordPresetType.Profanity] : []),
            ...(cfg.native.presets.sexualContent ? [AutoModerationRuleKeywordPresetType.SexualContent] : []),
            ...(cfg.native.presets.slurs ? [AutoModerationRuleKeywordPresetType.Slurs] : []),
          ],
        },
      },
    ];
    const singleInstance = new Set([AutoModerationRuleTriggerType.Spam, AutoModerationRuleTriggerType.MentionSpam, AutoModerationRuleTriggerType.KeywordPreset]);
    for (const d of desired) {
      const match =
        existing.find((r) => r.name === d.name && r.creatorId === botId) ??
        (singleInstance.has(d.triggerType) ? existing.find((r) => r.triggerType === d.triggerType && r.creatorId === botId) : undefined);
      try {
        if (!d.enabled) {
          if (match?.enabled) {
            await match.setEnabled(false, 'Disabled in Forge Sentinel');
            out.disabled.push(d.name);
          }
          continue;
        }
        const data = {
          name: d.name,
          eventType: AutoModerationRuleEventType.MessageSend,
          triggerMetadata: d.triggerMetadata,
          actions: [{ type: AutoModerationActionType.BlockMessage }, ...alertActions],
          enabled: true,
          exemptRoles,
          exemptChannels,
          reason: 'Forge Sentinel auto-mod sync',
        };
        if (match) {
          await match.edit(data);
          out.updated.push(d.name);
        } else {
          await guild.autoModerationRules.create({ ...data, triggerType: d.triggerType });
          out.created.push(d.name);
        }
      } catch (err) {
        out.errors.push(`${d.name}: ${(err as Error).message}`);
      }
    }
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: actorId ? 'user' : 'system', source: 'dashboard', action: 'automod.native_sync', details: out });
    return out;
  }

  /** Dashboard "test" tool: which rules would this text trigger (no side effects). */
  testContent(cfg: AutoModConfig, content: string): RuleName[] {
    const hits: RuleName[] = [];
    if (cfg.badWords.enabled && matchBadWord(content, cfg.badWords.words, cfg.badWords.match)) hits.push('badWords');
    if (cfg.caps.enabled && capsViolation(content, cfg.caps.minLength, cfg.caps.percent)) hits.push('caps');
    if (cfg.emoji.enabled && emojiCount(content) > cfg.emoji.max) hits.push('emoji');
    if (cfg.invites.enabled && cfg.invites.policy === 'block' && extractInvites(content).length) hits.push('invites');
    if (cfg.links.enabled && extractLinks(content).some((l) => l.explicit && !cfg.links.allowlist.includes(l.domain))) hits.push('links');
    if (cfg.mentions.enabled && cfg.mentions.blockEveryone && /@(everyone|here)\b/.test(content)) hits.push('mentions');
    return hits;
  }
}
