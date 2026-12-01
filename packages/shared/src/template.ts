/**
 * {variable} substitution. Deliberately tiny: no expressions, no code, no nested lookups — only
 * known keys are replaced, unknown tokens are left untouched so users see what failed.
 */
export type TemplateContext = Record<string, string | number | undefined | null>;

const TOKEN = /\{([a-zA-Z][\w.]{0,40})\}/g;

export function renderTemplate(text: string, ctx: TemplateContext): string {
  return text.replace(TOKEN, (match, key: string) => {
    const value = ctx[key];
    return value === undefined || value === null ? match : String(value);
  });
}

export function templateTokens(text: string): string[] {
  return [...text.matchAll(TOKEN)].map((m) => m[1]!);
}

export type VariableScope = 'member' | 'level' | 'ticket' | 'suggestion' | 'giveaway' | 'release' | 'event';

export interface VariableInfo {
  key: string;
  scope: VariableScope;
  example: string;
}

/** Documentation for the dashboard's variable picker; descriptions are translated in the UI. */
export const VARIABLES: VariableInfo[] = [
  { key: 'user', scope: 'member', example: '@Survivor' },
  { key: 'user.name', scope: 'member', example: 'survivor' },
  { key: 'user.displayName', scope: 'member', example: 'Survivor' },
  { key: 'user.id', scope: 'member', example: '123456789012345678' },
  { key: 'user.avatar', scope: 'member', example: 'https://cdn.discordapp.com/…' },
  { key: 'user.createdAt', scope: 'member', example: '2021-05-04' },
  { key: 'user.accountAge', scope: 'member', example: '3y 2mo' },
  { key: 'server', scope: 'member', example: 'Survivor Forge' },
  { key: 'server.id', scope: 'member', example: '123456789012345678' },
  { key: 'server.icon', scope: 'member', example: 'https://cdn.discordapp.com/…' },
  { key: 'server.memberCount', scope: 'member', example: '1024' },
  { key: 'server.rules', scope: 'member', example: '#rules' },
  { key: 'channel', scope: 'member', example: '#general' },
  { key: 'date', scope: 'member', example: '2026-12-01' },
  { key: 'time', scope: 'member', example: '18:30' },
  { key: 'level', scope: 'level', example: '12' },
  { key: 'xp', scope: 'level', example: '4520' },
  { key: 'rank', scope: 'level', example: '3' },
  { key: 'ticket.number', scope: 'ticket', example: '0042' },
  { key: 'ticket.category', scope: 'ticket', example: 'Mod Manager support' },
  { key: 'suggestion.number', scope: 'suggestion', example: '17' },
  { key: 'suggestion.status', scope: 'suggestion', example: 'Planned' },
  { key: 'giveaway.prize', scope: 'giveaway', example: 'Steam key' },
  { key: 'giveaway.winners', scope: 'giveaway', example: '@a, @b' },
  { key: 'release.name', scope: 'release', example: 'v2.1.0' },
  { key: 'release.tag', scope: 'release', example: 'v2.1.0' },
  { key: 'release.url', scope: 'release', example: 'https://github.com/…/releases/tag/v2.1.0' },
  { key: 'release.notes', scope: 'release', example: '- Fixed…' },
  { key: 'repo.name', scope: 'release', example: 'owner/repo' },
  { key: 'event.name', scope: 'event', example: 'Community night' },
  { key: 'event.start', scope: 'event', example: '<t:1767225600:F>' },
  { key: 'event.url', scope: 'event', example: 'https://discord.com/events/…' },
];

/** Sample values used for dashboard previews and automation test mode. */
export function sampleContext(): TemplateContext {
  return Object.fromEntries(VARIABLES.map((v) => [v.key, v.example]));
}
