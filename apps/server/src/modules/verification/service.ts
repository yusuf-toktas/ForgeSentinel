import { type MessagePayload } from '@forge/shared';
import { ButtonStyle, MessageFlags, type ButtonInteraction, type Guild, type GuildMember, type Role } from 'discord.js';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { isSafeAssignableRole } from '../../core/permissions';
import { quarantines, verifications } from '../../db/schema';
import { customId, type ComponentContext, type InteractionRegistry } from '../../discord/registry';
import { buildMessage, COLORS, fetchMember, sendableChannel, userTag } from '../../discord/utils';
import type { Core } from '../../types';
import type { LogService } from '../logging';
import type { ModerationService } from '../moderation/service';
import { ModerationError } from '../moderation/service';
import { assessRisk, makeChallenge, type Challenge } from './risk';

export type VerificationRow = typeof verifications.$inferSelect;
type RaidLevelProvider = (guildId: string) => 'normal' | 'elevated' | 'high';

const OPEN = ['pending', 'challenge', 'manual_pending', 'failed'];

/**
 * Member verification: rules acceptance by button, risk-based extra challenge, optional manual
 * staff approval, timeout handling and full history. Unverified members carry a "deny" role so
 * the server stays compatible with Discord Onboarding.
 */
export class VerificationService {
  raidLevel: RaidLevelProvider = () => 'normal';

  constructor(
    private readonly core: Core,
    private readonly logs: LogService,
    private readonly mod: ModerationService,
  ) {
    core.scheduler.register<{ verificationId: number }>('verification.timeout', (job) => this.onTimeout(job.payload.verificationId));
  }

  registerComponents(registry: InteractionRegistry): void {
    registry.onComponent<ButtonInteraction<'cached'>>('verify', 'start', (ctx) => this.onStart(ctx));
    registry.onComponent<ButtonInteraction<'cached'>>('verify', 'ans', (ctx) => this.onAnswer(ctx));
    registry.onComponent<ButtonInteraction<'cached'>>('verify', 'approve', (ctx) => this.onReview(ctx, true));
    registry.onComponent<ButtonInteraction<'cached'>>('verify', 'reject', (ctx) => this.onReview(ctx, false));
  }

  private async latest(guildId: string, userId: string): Promise<VerificationRow | null> {
    const [row] = await this.core.db
      .select()
      .from(verifications)
      .where(and(eq(verifications.guildId, guildId), eq(verifications.userId, userId)))
      .orderBy(desc(verifications.id))
      .limit(1);
    return row ?? null;
  }

  async onMemberJoin(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const cfg = await this.core.configs.get(member.guild.id, 'verification');
    if (!cfg.enabled || !cfg.unverifiedRoleId) return;
    const [prior] = await this.core.db
      .select({ id: quarantines.id })
      .from(quarantines)
      .where(and(eq(quarantines.guildId, member.guild.id), eq(quarantines.userId, member.id)))
      .limit(1);
    const risk = assessRisk({
      accountCreatedAt: member.user.createdTimestamp,
      hasAvatar: Boolean(member.user.avatar),
      username: member.user.username,
      globalName: member.user.globalName,
      isBot: false,
      raidLevel: this.raidLevel(member.guild.id),
      minAccountAgeDays: cfg.risk.minAccountAgeDays,
      flagDefaultAvatar: cfg.risk.flagDefaultAvatar,
      previouslyQuarantined: Boolean(prior),
    });
    const suspicious = risk.score >= cfg.risk.suspiciousScore;
    if (cfg.mode === 'suspicious' && !suspicious) return;
    await this.gate(member, cfg.unverifiedRoleId, risk.score, risk.reasons, suspicious);
  }

  /** Put a member behind the verification gate (also used by anti-raid "verify" responses). */
  async gate(member: GuildMember, unverifiedRoleId: string, score: number, reasons: string[], suspicious: boolean): Promise<VerificationRow | null> {
    const cfg = await this.core.configs.get(member.guild.id, 'verification');
    const me = member.guild.members.me;
    const role = member.guild.roles.cache.get(unverifiedRoleId);
    if (!me || !role || !isSafeAssignableRole(me, role).ok) {
      this.core.log.warn({ guildId: member.guild.id }, 'Unverified role missing or not manageable; cannot gate member');
      return null;
    }
    const existing = await this.latest(member.guild.id, member.id);
    if (existing && OPEN.includes(existing.status)) {
      if (!member.roles.cache.has(role.id)) await member.roles.add(role, 'Verification required');
      return existing;
    }
    await member.roles.add(role, suspicious ? 'Verification required (risk signals)' : 'Verification required');
    const manual = cfg.manualApproval.enabled && score >= cfg.manualApproval.minScore;
    const expiresAt = cfg.timeout.minutes > 0 ? new Date(Date.now() + cfg.timeout.minutes * 60_000) : null;
    const [row] = await this.core.db
      .insert(verifications)
      .values({ guildId: member.guild.id, userId: member.id, status: manual ? 'manual_pending' : 'pending', riskScore: score, riskReasons: reasons, expiresAt })
      .returning();
    if (expiresAt) {
      await this.core.scheduler.schedule('verification.timeout', { verificationId: row!.id }, { runAt: expiresAt, guildId: member.guild.id, uniqueKey: `verify-timeout:${row!.id}` });
    }
    if (manual) await this.postReview(member, row!);
    return row!;
  }

  private async postReview(member: GuildMember, row: VerificationRow): Promise<void> {
    const cfg = await this.core.configs.get(member.guild.id, 'verification');
    const channel = sendableChannel(member.guild, cfg.manualApproval.reviewChannelId);
    if (!channel) return;
    await channel.send({
      embeds: [
        {
          title: 'Verification review',
          color: COLORS.orange,
          description: `<@${member.id}> (${userTag(member.user)}) needs manual approval.`,
          fields: [
            { name: 'Account created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'Risk score', value: String(row.riskScore), inline: true },
            { name: 'Signals', value: (row.riskReasons as string[]).join(', ') || '—' },
          ],
        },
      ],
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: ButtonStyle.Success, label: 'Approve', custom_id: customId('verify', 'approve', row.id) },
            { type: 2, style: ButtonStyle.Danger, label: 'Reject (kick)', custom_id: customId('verify', 'reject', row.id) },
          ],
        },
      ] as any,
      allowedMentions: { parse: [] },
    });
  }

  private async onStart(ctx: ComponentContext<ButtonInteraction<'cached'>>): Promise<void> {
    const { interaction, guild, member, t } = ctx;
    const cfg = await this.core.configs.get(guild.id, 'verification');
    if (!cfg.enabled || !cfg.unverifiedRoleId) {
      await interaction.reply({ content: t('Verification is not active on this server.', 'Bu sunucuda doğrulama aktif değil.'), flags: MessageFlags.Ephemeral });
      return;
    }
    let row = await this.latest(guild.id, member.id);
    const gated = member.roles.cache.has(cfg.unverifiedRoleId);
    if (!gated && (!row || !OPEN.includes(row.status))) {
      await interaction.reply({ content: t('✅ You are already verified.', '✅ Zaten doğrulandın.'), flags: MessageFlags.Ephemeral });
      return;
    }
    if (!row || !OPEN.includes(row.status)) {
      row = (await this.gate(member, cfg.unverifiedRoleId, 0, [], false))!;
    }
    if (row.status === 'manual_pending') {
      await interaction.reply({ content: t('⏳ A staff member will review your join shortly.', '⏳ Katılımın kısa süre içinde bir yetkili tarafından incelenecek.'), flags: MessageFlags.Ephemeral });
      return;
    }
    if (row.status === 'failed') {
      await interaction.reply({ content: t('⛔ Too many wrong answers. Please wait for a staff member.', '⛔ Çok fazla yanlış cevap. Lütfen bir yetkiliyi bekle.'), flags: MessageFlags.Ephemeral });
      return;
    }
    const needsChallenge = cfg.challenge.enabled && row.riskScore >= cfg.risk.suspiciousScore;
    if (!needsChallenge) {
      await this.complete(guild, member, row, 'button');
      await interaction.reply({ content: t('✅ Verified — welcome!', '✅ Doğrulandın — hoş geldin!'), flags: MessageFlags.Ephemeral });
      return;
    }
    const challenge = makeChallenge(cfg.challenge.type, randomInt);
    await this.core.db.update(verifications).set({ status: 'challenge', challenge }).where(eq(verifications.id, row.id));
    await interaction.reply({
      content: `🧩 ${t(challenge.question, challenge.questionTr)}`,
      components: [
        {
          type: 1,
          components: challenge.options.map((label, i) => ({ type: 2, style: ButtonStyle.Secondary, label, custom_id: customId('verify', 'ans', row!.id, i) })),
        },
      ] as any,
      flags: MessageFlags.Ephemeral,
    });
  }

  private async onAnswer(ctx: ComponentContext<ButtonInteraction<'cached'>>): Promise<void> {
    const { interaction, guild, member, t, args } = ctx;
    const id = Number(args[0]);
    const choice = Number(args[1]);
    const [row] = await this.core.db.select().from(verifications).where(and(eq(verifications.guildId, guild.id), eq(verifications.id, id)));
    if (!row || row.userId !== member.id || row.status !== 'challenge') {
      await interaction.update({ content: t('This challenge expired. Press Verify again.', 'Bu soru geçersiz. Tekrar Doğrula butonuna bas.'), components: [] });
      return;
    }
    const cfg = await this.core.configs.get(guild.id, 'verification');
    const challenge = row.challenge as Challenge;
    if (choice === challenge.answer) {
      await this.complete(guild, member, row, 'challenge');
      await interaction.update({ content: t('✅ Correct — you are verified!', '✅ Doğru — doğrulandın!'), components: [] });
      return;
    }
    const attempts = row.attempts + 1;
    if (attempts >= cfg.challenge.maxAttempts) {
      await this.core.db.update(verifications).set({ attempts, status: 'failed' }).where(eq(verifications.id, row.id));
      await interaction.update({ content: t('⛔ Too many wrong answers. A staff member has been notified.', '⛔ Çok fazla yanlış cevap. Yetkililere bildirildi.'), components: [] });
      void this.logs.send(guild.id, 'security', { title: 'Verification failed', color: COLORS.orange, description: `<@${member.id}> failed the verification challenge ${attempts} times. Approve manually in the dashboard if this is a real person.` });
      return;
    }
    await this.core.db.update(verifications).set({ attempts, status: 'pending' }).where(eq(verifications.id, row.id));
    await interaction.update({ content: t(`❌ Wrong answer (${attempts}/${cfg.challenge.maxAttempts}). Press Verify to try again.`, `❌ Yanlış cevap (${attempts}/${cfg.challenge.maxAttempts}). Tekrar denemek için Doğrula'ya bas.`), components: [] });
  }

  private async onReview(ctx: ComponentContext<ButtonInteraction<'cached'>>, approve: boolean): Promise<void> {
    const { interaction, guild, member, t, args } = ctx;
    const perms = await this.core.permissions.resolve(member);
    if (!perms.has('community.manage') && !perms.has('moderation.act')) {
      await interaction.reply({ content: t('You cannot review verifications.', 'Doğrulamaları inceleme yetkin yok.'), flags: MessageFlags.Ephemeral });
      return;
    }
    try {
      const row = await this.decide(guild, Number(args[0]), approve, member);
      await interaction.update({ content: `${approve ? '✅ Approved' : '⛔ Rejected'} by <@${member.id}> · <@${row.userId}>`, components: [], allowedMentions: { parse: [] } });
    } catch (err) {
      await interaction.reply({ content: `⛔ ${(err as Error).message}`, flags: MessageFlags.Ephemeral });
    }
  }

  /** Staff decision (dashboard or review buttons). */
  async decide(guild: Guild, verificationId: number, approve: boolean, reviewer: GuildMember): Promise<VerificationRow> {
    const [row] = await this.core.db.select().from(verifications).where(and(eq(verifications.guildId, guild.id), eq(verifications.id, verificationId)));
    if (!row) throw new ModerationError('Verification not found', 'not_found');
    if (!OPEN.includes(row.status)) throw new ModerationError('This verification is already closed', 'invalid');
    const member = await fetchMember(guild, row.userId);
    if (approve) {
      if (!member) throw new ModerationError('The member left the server', 'not_found');
      await this.complete(guild, member, row, 'manual', reviewer.id);
    } else {
      await this.core.db.update(verifications).set({ status: 'rejected', reviewerId: reviewer.id, completedAt: new Date() }).where(eq(verifications.id, row.id));
      if (member) await this.mod.kick({ guild, member: reviewer, source: 'verification', reason: 'Verification rejected by staff' }, member);
    }
    await this.core.audit.record({ guildId: guild.id, actorId: reviewer.id, actorType: 'user', source: 'dashboard', action: approve ? 'verification.approve' : 'verification.reject', targetType: 'user', targetId: row.userId });
    const [updated] = await this.core.db.select().from(verifications).where(eq(verifications.id, row.id));
    return updated!;
  }

  async complete(guild: Guild, member: GuildMember, row: VerificationRow, method: string, reviewerId?: string): Promise<void> {
    const cfg = await this.core.configs.get(guild.id, 'verification');
    const me = guild.members.me!;
    if (cfg.unverifiedRoleId && member.roles.cache.has(cfg.unverifiedRoleId)) await member.roles.remove(cfg.unverifiedRoleId, `Verified (${method})`);
    const grant = cfg.verifiedRoleIds.map((id) => guild.roles.cache.get(id)).filter((r): r is Role => Boolean(r) && isSafeAssignableRole(me, r!).ok && !member.roles.cache.has(r!.id));
    if (grant.length) await member.roles.add(grant, `Verified (${method})`);
    await this.core.db
      .update(verifications)
      .set({ status: 'passed', method, reviewerId: reviewerId ?? null, completedAt: new Date() })
      .where(eq(verifications.id, row.id));
    await this.core.scheduler.cancel(`verify-timeout:${row.id}`);
    this.core.stats.inc(guild.id, 'verification.passed', method);
    this.core.events.emit('member.verified', { guildId: guild.id, userId: member.id, method });
  }

  private async onTimeout(verificationId: number): Promise<void> {
    const [row] = await this.core.db.select().from(verifications).where(eq(verifications.id, verificationId));
    if (!row || !OPEN.includes(row.status)) return;
    const guild = this.core.client.guilds.cache.get(row.guildId);
    if (!guild?.members.me) throw new Error('Guild unavailable');
    const cfg = await this.core.configs.get(row.guildId, 'verification');
    await this.core.db.update(verifications).set({ status: 'expired', completedAt: new Date() }).where(eq(verifications.id, row.id));
    if (cfg.timeout.action === 'kick') {
      const member = await fetchMember(guild, row.userId);
      if (member) {
        await this.mod
          .kick({ guild, member: guild.members.me, source: 'verification', reason: `Verification not completed within ${cfg.timeout.minutes} minutes` }, member)
          .catch((err) => this.core.log.warn({ err, guildId: guild.id }, 'Verification timeout kick failed'));
      }
    }
  }

  /** Post (or refresh) the verification panel with a Verify button. */
  async publishPanel(guild: Guild, actorId: string | null, existingMessageId?: string): Promise<{ channelId: string; messageId: string }> {
    const cfg = await this.core.configs.get(guild.id, 'verification');
    const channel = sendableChannel(guild, cfg.channelId);
    if (!channel) throw new ModerationError('Set a verification channel the bot can post in.', 'invalid');
    const verifyRow: MessagePayload['rows'][number] = { components: [{ type: 'button', label: 'Verify', emoji: '✅', style: 'success', action: { kind: 'verify' } }] };
    const payload: MessagePayload = {
      ...cfg.panel,
      rows: [...cfg.panel.rows.filter((r) => !r.components.some((c) => c.type === 'button' && c.action.kind === 'verify')), verifyRow].slice(0, 5),
    };
    const built = buildMessage(payload);
    const existing = existingMessageId ? await channel.messages.fetch(existingMessageId).catch(() => null) : null;
    const message = existing ? await existing.edit({ content: built.content, embeds: built.embeds, components: built.components }) : await channel.send(built);
    await this.core.audit.record({ guildId: guild.id, actorId, actorType: actorId ? 'user' : 'system', source: actorId ? 'dashboard' : 'builder', action: 'verification.panel_publish', targetType: 'channel', targetId: channel.id });
    return { channelId: channel.id, messageId: message.id };
  }

  async list(guildId: string, statuses?: string[]) {
    return this.core.db
      .select()
      .from(verifications)
      .where(and(eq(verifications.guildId, guildId), statuses?.length ? inArray(verifications.status, statuses) : undefined))
      .orderBy(desc(verifications.id))
      .limit(300);
  }
}
