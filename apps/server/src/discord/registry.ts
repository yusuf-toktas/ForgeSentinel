import type { DashboardPermission } from '@forge/shared';
import {
  MessageFlags,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Interaction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { systemState } from '../db/schema';
import type { Logger } from '../logger';
import type { PermissionService } from '../core/permissions';
import type { Stats } from '../core/stats';
import { sha256 } from '../core/crypto';
import { langOf, translator, type Translate } from './i18n';

export interface CommandContext {
  interaction: ChatInputCommandInteraction;
  guild: Guild;
  member: GuildMember;
  permissions: Set<DashboardPermission>;
  t: Translate;
}

export interface SlashCommand {
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  /** Forge Sentinel policy permission required in addition to Discord's default_member_permissions. */
  policy?: DashboardPermission | ((interaction: ChatInputCommandInteraction) => DashboardPermission | null);
  execute(ctx: CommandContext): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction): Promise<void>;
}

export type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction | MessageComponentInteraction;

export interface ComponentContext<I extends ComponentInteraction = ComponentInteraction> {
  interaction: I;
  guild: Guild;
  member: GuildMember;
  args: string[];
  t: Translate;
}

type ComponentHandler = (ctx: ComponentContext<any>) => Promise<void>;

/** Build a component custom_id: `fs:<module>:<action>:<args…>` (max 100 chars). */
export function customId(module: string, action: string, ...args: (string | number)[]): string {
  const id = ['fs', module, action, ...args].join(':');
  if (id.length > 100) throw new Error(`custom_id too long: ${id}`);
  return id;
}

export class InteractionRegistry {
  readonly commands = new Map<string, SlashCommand>();
  private components = new Map<string, ComponentHandler>();
  /** Guild-scoped dynamic commands (custom commands), checked when no built-in matches. */
  dynamicCommand: ((interaction: ChatInputCommandInteraction, t: Translate) => Promise<boolean>) | null = null;

  constructor(
    private readonly log: Logger,
    private readonly permissions: PermissionService,
    private readonly stats: Stats,
  ) {}

  addCommand(command: SlashCommand): void {
    if (this.commands.has(command.data.name)) throw new Error(`Duplicate command ${command.data.name}`);
    this.commands.set(command.data.name, command);
  }

  onComponent<I extends ComponentInteraction>(module: string, action: string, handler: (ctx: ComponentContext<I>) => Promise<void>): void {
    const key = `${module}:${action}`;
    if (this.components.has(key)) throw new Error(`Duplicate component handler ${key}`);
    this.components.set(key, handler as ComponentHandler);
  }

  async handle(interaction: Interaction): Promise<void> {
    if (!interaction.inCachedGuild()) {
      if (interaction.isRepliable()) {
        await interaction.reply({ content: 'Forge Sentinel commands work inside servers only.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
      return;
    }
    const t = translator(langOf(interaction.locale));
    try {
      if (interaction.isChatInputCommand()) return await this.handleCommand(interaction, t);
      if (interaction.isAutocomplete()) {
        await this.commands.get(interaction.commandName)?.autocomplete?.(interaction);
        return;
      }
      if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
        const [prefix, module, action, ...args] = interaction.customId.split(':');
        if (prefix !== 'fs' || !module || !action) return;
        const handler = this.components.get(`${module}:${action}`);
        if (!handler) {
          await interaction.reply({ content: t('This control is no longer active.', 'Bu kontrol artık geçerli değil.'), flags: MessageFlags.Ephemeral });
          return;
        }
        this.stats.inc(interaction.guildId, 'components', `${module}:${action}`);
        await handler({ interaction, guild: interaction.guild, member: interaction.member, args, t });
      }
    } catch (err) {
      this.log.error({ err, guildId: interaction.guildId, type: interaction.type }, 'Interaction failed');
      if (interaction.isRepliable()) {
        const content = t('Something went wrong. The error was logged for the server team.', 'Bir hata oluştu. Hata sunucu ekibi için kaydedildi.');
        if (interaction.deferred || interaction.replied) await interaction.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
    }
  }

  private async handleCommand(interaction: ChatInputCommandInteraction<'cached'>, t: Translate): Promise<void> {
    const command = this.commands.get(interaction.commandName);
    if (!command) {
      if (this.dynamicCommand && (await this.dynamicCommand(interaction, t))) return;
      await interaction.reply({ content: t('Unknown command.', 'Bilinmeyen komut.'), flags: MessageFlags.Ephemeral });
      return;
    }
    const member = interaction.member;
    const permissions = await this.permissions.resolve(member);
    const policy = typeof command.policy === 'function' ? command.policy(interaction) : command.policy;
    if (policy && !permissions.has(policy)) {
      await interaction.reply({
        content: t(`You need the Forge Sentinel permission \`${policy}\` for this.`, `Bunun için Forge Sentinel \`${policy}\` yetkisi gerekiyor.`),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    this.stats.inc(interaction.guildId, 'commands', interaction.commandName);
    await command.execute({ interaction, guild: interaction.guild, member, permissions, t });
  }

  definitions(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
    return [...this.commands.values()].map((c) => c.data).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Register global commands only when their definitions changed (avoids needless API calls). */
  async syncGlobalCommands(client: Client<true>, db: Db): Promise<boolean> {
    const defs = this.definitions();
    const hash = sha256(JSON.stringify(defs));
    const [row] = await db.select().from(systemState).where(eq(systemState.key, 'commands_hash'));
    if ((row?.value as { hash?: string } | undefined)?.hash === hash) return false;
    await client.application.commands.set(defs);
    await db
      .insert(systemState)
      .values({ key: 'commands_hash', value: { hash, count: defs.length } })
      .onConflictDoUpdate({ target: systemState.key, set: { value: { hash, count: defs.length }, updatedAt: new Date() } });
    this.log.info({ count: defs.length }, 'Registered global slash commands');
    return true;
  }
}
