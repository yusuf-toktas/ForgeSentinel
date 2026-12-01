/**
 * Bot replies are bilingual. Ephemeral replies follow the user's Discord client language;
 * public messages follow the guild's configured language. Usage: `t('Saved', 'Kaydedildi')`.
 */
export type Lang = 'en' | 'tr';

export const langOf = (locale: string | null | undefined): Lang => (locale?.toLowerCase().startsWith('tr') ? 'tr' : 'en');

export type Translate = (en: string, tr: string) => string;

export const translator =
  (lang: Lang): Translate =>
  (en, tr) =>
    lang === 'tr' ? tr : en;
