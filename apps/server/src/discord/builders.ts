import { InteractionContextType, SlashCommandBuilder } from 'discord.js';

/** Slash command builder with English description + Turkish localization, guild-only. */
export function command(name: string, en: string, tr: string, defaultPermissions?: bigint | null): SlashCommandBuilder {
  const b = new SlashCommandBuilder()
    .setName(name)
    .setDescription(en)
    .setDescriptionLocalizations({ tr })
    .setContexts(InteractionContextType.Guild);
  if (defaultPermissions !== undefined) b.setDefaultMemberPermissions(defaultPermissions);
  return b;
}

/** Shorthand for option descriptions: `.setDescription(en).setDescriptionLocalizations({ tr })`. */
export function d<T extends { setDescription(v: string): T; setDescriptionLocalizations(v: Record<string, string>): T }>(o: T, en: string, tr: string): T {
  return o.setDescription(en).setDescriptionLocalizations({ tr });
}
