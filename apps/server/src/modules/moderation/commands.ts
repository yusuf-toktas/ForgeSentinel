import { formatDuration, parseDuration } from '@forge/shared';
import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
  type GuildTextBasedChannel,
  type Role,
  type SlashCommandAttachmentOption,
  type SlashCommandBooleanOption,
  type SlashCommandChannelOption,
  type SlashCommandIntegerOption,
  type SlashCommandRoleOption,
  type SlashCommandStringOption,
  type SlashCommandUserOption,
} from 'discord.js';
import { command, d } from '../../discord/builders';
import type { CommandContext, InteractionRegistry } from '../../discord/registry';
import { COLORS, fetchMember } from '../../discord/utils';
import type { EvidenceService } from './evidence';
import { caseToDTO, ModerationError, type Actor, type ModerationService } from './service';

export interface TempRoleAssigner {
  addTemporary(actor: Actor, target: GuildMember, role: Role, durationSeconds: number): Promise<void>;
}

const P = PermissionFlagsBits;

async function run(ctx: CommandContext, fn: () => Promise<string>): Promise<void> {
  await ctx.interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const message = await fn();
    if (message) await ctx.interaction.editReply(message);
  } catch (err) {
    if (err instanceof ModerationError) await ctx.interaction.editReply(`⛔ ${err.message}`);
    else throw err;
  }
}

const actorOf = (ctx: CommandContext, reason?: string | null): Actor => ({ guild: ctx.guild, member: ctx.member, source: 'command', reason });

async function targetMember(ctx: CommandContext, name = 'user'): Promise<GuildMember> {
  const user = ctx.interaction.options.getUser(name, true);
  const member = await fetchMember(ctx.guild, user.id);
  if (!member) throw new ModerationError(ctx.t('That user is not a member of this server.', 'Bu kullanıcı sunucunun üyesi değil.'), 'not_found');
  return member;
}

function durationOption(i: ChatInputCommandInteraction, name: string, required: boolean): number | null {
  const raw = i.options.getString(name, required);
  if (!raw) return null;
  const s = parseDuration(raw);
  if (s === null) throw new ModerationError(`Invalid duration "${raw}". Examples: 10m, 2h, 7d.`, 'invalid');
  return s;
}

function textChannelOption(ctx: CommandContext): GuildTextBasedChannel {
  const ch = (ctx.interaction.options.getChannel('channel') ?? ctx.interaction.channel) as GuildTextBasedChannel | null;
  if (!ch || !ch.isTextBased()) throw new ModerationError('Pick a text channel.', 'invalid');
  return ch;
}

export function registerModerationCommands(
  registry: InteractionRegistry,
  mod: ModerationService,
  evidence: EvidenceService,
  roles: TempRoleAssigner,
): void {
  const userOpt = (b: any, required = true) => b.addUserOption((o: any) => d(o.setName('user').setRequired(required), 'Member', 'Üye'));
  const reasonOpt = (b: any) => b.addStringOption((o: any) => d(o.setName('reason').setMaxLength(1000), 'Reason', 'Sebep'));

  registry.addCommand({
    data: reasonOpt(
      userOpt(command('ban', 'Ban a user (optionally temporary)', 'Kullanıcıyı yasakla (isteğe bağlı süreli)', P.BanMembers))
        .addStringOption((o: SlashCommandStringOption) => d(o.setName('duration').setMaxLength(20), 'Temporary ban length, e.g. 7d', 'Geçici yasak süresi, örn. 7d'))
        .addIntegerOption((o: SlashCommandIntegerOption) =>
          d(o.setName('delete_messages'), 'Delete their recent messages', 'Son mesajlarını sil').addChoices(
            { name: 'None', value: 0, name_localizations: { tr: 'Hiçbiri' } },
            { name: 'Last hour', value: 3600, name_localizations: { tr: 'Son 1 saat' } },
            { name: 'Last 24 hours', value: 86400, name_localizations: { tr: 'Son 24 saat' } },
            { name: 'Last 7 days', value: 604800, name_localizations: { tr: 'Son 7 gün' } },
          ),
        ),
    ).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const i = ctx.interaction;
        const user = i.options.getUser('user', true);
        const durationSeconds = durationOption(i, 'duration', false);
        const c = await mod.ban(actorOf(ctx, i.options.getString('reason')), user.id, { durationSeconds, deleteMessageSeconds: i.options.getInteger('delete_messages') ?? 0 });
        return ctx.t(
          `✅ Banned **${user.username}**${durationSeconds ? ` for ${formatDuration(durationSeconds)}` : ''} · case #${c.caseNumber}`,
          `✅ **${user.username}** yasaklandı${durationSeconds ? ` (${formatDuration(durationSeconds)})` : ''} · vaka #${c.caseNumber}`,
        );
      }),
  });

  registry.addCommand({
    data: reasonOpt(
      command('unban', 'Lift a ban', 'Yasağı kaldır', P.BanMembers).addStringOption((o: SlashCommandStringOption) => d(o.setName('user_id').setRequired(true).setMaxLength(21), 'User ID', 'Kullanıcı ID')),
    ).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const id = ctx.interaction.options.getString('user_id', true).trim();
        const c = await mod.unban(actorOf(ctx, ctx.interaction.options.getString('reason')), id);
        return ctx.t(`✅ Unbanned \`${id}\` · case #${c.caseNumber}`, `✅ \`${id}\` yasağı kaldırıldı · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(userOpt(command('kick', 'Kick a member', 'Üyeyi at', P.KickMembers))).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const target = await targetMember(ctx);
        const c = await mod.kick(actorOf(ctx, ctx.interaction.options.getString('reason')), target);
        return ctx.t(`✅ Kicked **${target.user.username}** · case #${c.caseNumber}`, `✅ **${target.user.username}** atıldı · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(
      userOpt(command('timeout', 'Time out a member', 'Üyeye zaman aşımı uygula', P.ModerateMembers)).addStringOption((o: SlashCommandStringOption) =>
        d(o.setName('duration').setRequired(true).setMaxLength(20), 'Length, e.g. 10m, 2h, 1d (max 28d)', 'Süre, örn. 10m, 2h, 1d (en fazla 28d)'),
      ),
    ).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const target = await targetMember(ctx);
        const seconds = durationOption(ctx.interaction, 'duration', true)!;
        const c = await mod.timeout(actorOf(ctx, ctx.interaction.options.getString('reason')), target, seconds);
        return ctx.t(`✅ Timed out **${target.user.username}** for ${formatDuration(seconds)} · case #${c.caseNumber}`, `✅ **${target.user.username}** ${formatDuration(seconds)} susturuldu · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(userOpt(command('untimeout', 'Remove a timeout', 'Zaman aşımını kaldır', P.ModerateMembers))).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const target = await targetMember(ctx);
        const c = await mod.untimeout(actorOf(ctx, ctx.interaction.options.getString('reason')), target);
        return ctx.t(`✅ Timeout removed · case #${c.caseNumber}`, `✅ Zaman aşımı kaldırıldı · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(userOpt(command('warn', 'Warn a member', 'Üyeyi uyar', P.ModerateMembers))).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const target = await targetMember(ctx);
        const r = await mod.warn(actorOf(ctx, ctx.interaction.options.getString('reason')), target);
        const esc = r.escalation ? ctx.t(` Escalated: ${r.escalation.type} (case #${r.escalation.caseNumber}).`, ` Kademeli ceza: ${r.escalation.type} (vaka #${r.escalation.caseNumber}).`) : '';
        return ctx.t(`⚠️ Warned **${target.user.username}** · case #${r.case.caseNumber} · ${r.activeWarnings} active warning(s).${esc}`, `⚠️ **${target.user.username}** uyarıldı · vaka #${r.case.caseNumber} · ${r.activeWarnings} aktif uyarı.${esc}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(command('unwarn', 'Remove a warning', 'Uyarıyı kaldır', P.ModerateMembers).addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('case').setRequired(true).setMinValue(1), 'Warning case number', 'Uyarı vaka numarası'))).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const c = await mod.unwarn(actorOf(ctx, ctx.interaction.options.getString('reason')), ctx.interaction.options.getInteger('case', true));
        return ctx.t(`✅ Warning removed · case #${c.caseNumber}`, `✅ Uyarı kaldırıldı · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: userOpt(command('warnings', 'Show a member’s warnings', 'Üyenin uyarılarını göster', P.ModerateMembers)).toJSON(),
    policy: 'moderation.view',
    execute: (ctx) =>
      run(ctx, async () => {
        const user = ctx.interaction.options.getUser('user', true);
        const { items } = await mod.listCases(ctx.guild.id, { page: 1, pageSize: 15, type: ['warn'], targetId: user.id, status: 'active' });
        if (!items.length) return ctx.t(`**${user.username}** has no active warnings.`, `**${user.username}** için aktif uyarı yok.`);
        return items.map((c) => `#${c.caseNumber} · <t:${Math.floor(Date.parse(c.createdAt) / 1000)}:d> · ${c.reason ?? '—'}`).join('\n').slice(0, 1900);
      }),
  });

  registry.addCommand({
    data: userOpt(command('note', 'Add a private moderator note', 'Gizli moderatör notu ekle', P.ModerateMembers))
      .addStringOption((o: SlashCommandStringOption) => d(o.setName('text').setRequired(true).setMaxLength(1000), 'Note', 'Not'))
      .toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const user = ctx.interaction.options.getUser('user', true);
        const c = await mod.note(actorOf(ctx), user.id, ctx.interaction.options.getString('text', true));
        return ctx.t(`📝 Note saved · case #${c.caseNumber}`, `📝 Not kaydedildi · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(
      command('purge', 'Bulk delete recent messages', 'Son mesajları toplu sil', P.ManageMessages)
        .addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('amount').setRequired(true).setMinValue(1).setMaxValue(100), 'How many (1–100)', 'Kaç tane (1–100)'))
        .addUserOption((o: SlashCommandUserOption) => d(o.setName('user'), 'Only messages from this user', 'Yalnızca bu kullanıcının mesajları'))
        .addStringOption((o: SlashCommandStringOption) => d(o.setName('contains').setMaxLength(100), 'Only messages containing text', 'Yalnızca bu metni içerenler'))
        .addBooleanOption((o: SlashCommandBooleanOption) => d(o.setName('bots'), 'Only bot messages', 'Yalnızca bot mesajları')),
    ).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const i = ctx.interaction;
        const channel = i.channel as GuildTextBasedChannel;
        const r = await mod.purge(actorOf(ctx, i.options.getString('reason')), channel, i.options.getInteger('amount', true), {
          userId: i.options.getUser('user')?.id,
          contains: i.options.getString('contains') ?? undefined,
          bots: i.options.getBoolean('bots') ?? undefined,
        });
        return ctx.t(`🧹 Deleted ${r.deleted} message(s) · case #${r.case.caseNumber} (messages older than 14 days cannot be bulk deleted)`, `🧹 ${r.deleted} mesaj silindi · vaka #${r.case.caseNumber} (14 günden eski mesajlar toplu silinemez)`);
      }),
  });

  registry.addCommand({
    data: reasonOpt(
      command('slowmode', 'Set channel slowmode', 'Kanal yavaş modunu ayarla', P.ManageChannels)
        .addStringOption((o: SlashCommandStringOption) => d(o.setName('duration').setRequired(true).setMaxLength(10), 'e.g. 0, 5s, 1m, 6h', 'örn. 0, 5s, 1m, 6h'))
        .addChannelOption((o: SlashCommandChannelOption) => d(o.setName('channel').addChannelTypes(ChannelType.GuildText), 'Channel (default: here)', 'Kanal (varsayılan: burası)')),
    ).toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const raw = ctx.interaction.options.getString('duration', true).trim();
        const seconds = raw === '0' ? 0 : (parseDuration(/^\d+$/.test(raw) ? `${raw}s` : raw) ?? -1);
        const channel = textChannelOption(ctx);
        const c = await mod.slowmode(actorOf(ctx, ctx.interaction.options.getString('reason')), channel, seconds);
        return ctx.t(`🐢 Slowmode ${seconds ? formatDuration(seconds) : 'off'} in <#${channel.id}> · case #${c.caseNumber}`, `🐢 <#${channel.id}> yavaş mod ${seconds ? formatDuration(seconds) : 'kapalı'} · vaka #${c.caseNumber}`);
      }),
  });

  for (const lock of [true, false]) {
    registry.addCommand({
      data: reasonOpt(
        command(lock ? 'lock' : 'unlock', lock ? 'Lock a channel for everyone' : 'Unlock a channel', lock ? 'Kanalı herkese kilitle' : 'Kanal kilidini aç', P.ManageChannels).addChannelOption((o: SlashCommandChannelOption) =>
          d(o.setName('channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement), 'Channel (default: here)', 'Kanal (varsayılan: burası)'),
        ),
      ).toJSON(),
      policy: 'moderation.act',
      execute: (ctx) =>
        run(ctx, async () => {
          const channel = textChannelOption(ctx);
          const c = await mod.lock(actorOf(ctx, ctx.interaction.options.getString('reason')), channel, lock);
          return `${lock ? '🔒' : '🔓'} <#${channel.id}> · case #${c.caseNumber}`;
        }),
    });
  }

  registry.addCommand({
    data: userOpt(command('nick', 'Change or reset a nickname', 'Takma adı değiştir veya sıfırla', P.ManageNicknames))
      .addStringOption((o: SlashCommandStringOption) => d(o.setName('nickname').setMaxLength(32), 'New nickname (empty to reset)', 'Yeni takma ad (sıfırlamak için boş)'))
      .toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const target = await targetMember(ctx);
        const c = await mod.setNickname(actorOf(ctx), target, ctx.interaction.options.getString('nickname') || null);
        return ctx.t(`✏️ Nickname updated · case #${c.caseNumber}`, `✏️ Takma ad güncellendi · vaka #${c.caseNumber}`);
      }),
  });

  registry.addCommand({
    data: command('role', 'Add or remove a member role', 'Üyeye rol ekle veya kaldır', P.ManageRoles)
      .addSubcommand((s) =>
        d(s.setName('add'), 'Give a role (optionally temporary)', 'Rol ver (isteğe bağlı süreli)')
          .addUserOption((o: SlashCommandUserOption) => d(o.setName('user').setRequired(true), 'Member', 'Üye'))
          .addRoleOption((o: SlashCommandRoleOption) => d(o.setName('role').setRequired(true), 'Role', 'Rol'))
          .addStringOption((o: SlashCommandStringOption) => d(o.setName('duration').setMaxLength(20), 'Remove automatically after, e.g. 7d', 'Otomatik kaldırma süresi, örn. 7d'))
          .addStringOption((o: SlashCommandStringOption) => d(o.setName('reason').setMaxLength(1000), 'Reason', 'Sebep')),
      )
      .addSubcommand((s) =>
        d(s.setName('remove'), 'Remove a role', 'Rolü kaldır')
          .addUserOption((o: SlashCommandUserOption) => d(o.setName('user').setRequired(true), 'Member', 'Üye'))
          .addRoleOption((o: SlashCommandRoleOption) => d(o.setName('role').setRequired(true), 'Role', 'Rol'))
          .addStringOption((o: SlashCommandStringOption) => d(o.setName('reason').setMaxLength(1000), 'Reason', 'Sebep')),
      )
      .toJSON(),
    policy: 'moderation.act',
    execute: (ctx) =>
      run(ctx, async () => {
        const i = ctx.interaction;
        const target = await targetMember(ctx);
        const role = i.options.getRole('role', true) as Role;
        const add = i.options.getSubcommand() === 'add';
        const actor = actorOf(ctx, i.options.getString('reason'));
        const duration = add ? durationOption(i, 'duration', false) : null;
        const c = await mod.changeRole(actor, target, role, add);
        if (duration) await roles.addTemporary(actor, target, role, duration);
        return `${add ? '➕' : '➖'} ${role.name} · ${target.user.username} · case #${c.caseNumber}${duration ? ` · ${formatDuration(duration)}` : ''}`;
      }),
  });

  registry.addCommand({
    data: command('case', 'View or edit a moderation case', 'Moderasyon vakasını görüntüle veya düzenle', P.ModerateMembers)
      .addSubcommand((s) => d(s.setName('view'), 'Show a case', 'Vakayı göster').addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('number').setRequired(true).setMinValue(1), 'Case number', 'Vaka numarası')))
      .addSubcommand((s) =>
        d(s.setName('reason'), 'Change a case reason', 'Vaka sebebini değiştir')
          .addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('number').setRequired(true).setMinValue(1), 'Case number', 'Vaka numarası'))
          .addStringOption((o: SlashCommandStringOption) => d(o.setName('reason').setRequired(true).setMaxLength(1000), 'New reason', 'Yeni sebep')),
      )
      .addSubcommand((s) =>
        d(s.setName('evidence'), 'Attach evidence to a case', 'Vakaya kanıt ekle')
          .addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('number').setRequired(true).setMinValue(1), 'Case number', 'Vaka numarası'))
          .addAttachmentOption((o: SlashCommandAttachmentOption) => d(o.setName('file'), 'Image, PDF or text (max 8 MB)', 'Görsel, PDF veya metin (en fazla 8 MB)'))
          .addStringOption((o: SlashCommandStringOption) => d(o.setName('link').setMaxLength(1000), 'Link to evidence', 'Kanıt bağlantısı')),
      )
      .toJSON(),
    policy: (i) => (i.options.getSubcommand() === 'view' ? 'moderation.view' : 'moderation.act'),
    execute: (ctx) =>
      run(ctx, async () => {
        const i = ctx.interaction;
        const n = i.options.getInteger('number', true);
        const c = await mod.getCase(ctx.guild.id, n);
        if (!c) return ctx.t(`Case #${n} not found.`, `Vaka #${n} bulunamadı.`);
        const sub = i.options.getSubcommand();
        if (sub === 'reason') {
          await mod.updateReason(ctx.guild.id, n, i.options.getString('reason', true), ctx.member.id);
          return ctx.t(`✅ Case #${n} reason updated.`, `✅ Vaka #${n} sebebi güncellendi.`);
        }
        if (sub === 'evidence') {
          const file = i.options.getAttachment('file');
          const link = i.options.getString('link');
          if (!file && !link) return ctx.t('Attach a file or give a link.', 'Dosya ekle veya bağlantı ver.');
          if (file) await evidence.addDiscordAttachment(ctx.guild.id, c.id, file.url, file.name, ctx.member.id);
          if (link) await evidence.addUrl(ctx.guild.id, c.id, link, ctx.member.id);
          return ctx.t(`📎 Evidence added to case #${n}.`, `📎 Vaka #${n} için kanıt eklendi.`);
        }
        const dto = caseToDTO(c);
        const embed = new EmbedBuilder()
          .setTitle(`Case #${dto.caseNumber} · ${dto.type}`)
          .setColor(COLORS.gold)
          .addFields(
            { name: 'Target', value: `${dto.targetTag} \`${dto.targetId}\``, inline: true },
            { name: 'Moderator', value: dto.moderatorTag, inline: true },
            { name: 'Status', value: dto.status, inline: true },
            { name: 'Reason', value: dto.reason ?? '—' },
          )
          .setTimestamp(new Date(dto.createdAt));
        await i.editReply({ embeds: [embed] });
        return '';
      }),
  });

  registry.addCommand({
    data: userOpt(command('history', 'Punishment history of a user', 'Kullanıcının ceza geçmişi', P.ModerateMembers)).toJSON(),
    policy: 'moderation.view',
    execute: (ctx) =>
      run(ctx, async () => {
        const user = ctx.interaction.options.getUser('user', true);
        const { items, total } = await mod.listCases(ctx.guild.id, { page: 1, pageSize: 20, targetId: user.id });
        if (!total) return ctx.t(`No cases for **${user.username}**.`, `**${user.username}** için vaka yok.`);
        const lines = items.map((c) => `#${c.caseNumber} · **${c.type}** · <t:${Math.floor(Date.parse(c.createdAt) / 1000)}:d> · ${c.status} · ${(c.reason ?? '—').slice(0, 80)}`);
        return `**${user.username}** · ${total} case(s)\n${lines.join('\n')}`.slice(0, 1990);
      }),
  });

  registry.addCommand({
    data: command('modstats', 'Moderator statistics', 'Moderatör istatistikleri', P.ModerateMembers)
      .addIntegerOption((o: SlashCommandIntegerOption) => d(o.setName('days').setMinValue(1).setMaxValue(365), 'Period in days (default 30)', 'Gün cinsinden süre (varsayılan 30)'))
      .toJSON(),
    policy: 'moderation.view',
    execute: (ctx) =>
      run(ctx, async () => {
        const days = ctx.interaction.options.getInteger('days') ?? 30;
        const rows = await mod.moderatorStats(ctx.guild.id, days);
        const byMod = new Map<string, { tag: string; total: number; types: string[] }>();
        for (const r of rows) {
          const e = byMod.get(r.moderatorId) ?? { tag: r.moderatorTag, total: 0, types: [] };
          e.total += r.n;
          e.types.push(`${r.type} ${r.n}`);
          byMod.set(r.moderatorId, e);
        }
        if (!byMod.size) return ctx.t('No moderation actions in this period.', 'Bu dönemde moderasyon işlemi yok.');
        return [...byMod.values()]
          .sort((a, b) => b.total - a.total)
          .slice(0, 15)
          .map((m) => `**${m.tag}** · ${m.total} · ${m.types.join(', ')}`)
          .join('\n')
          .slice(0, 1990);
      }),
  });
}
