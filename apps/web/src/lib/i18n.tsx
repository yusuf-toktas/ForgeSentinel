import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { TR } from './tr';

export type Lang = 'en' | 'tr';
type Vars = Record<string, string | number | null | undefined>;

interface I18n {
  lang: Lang;
  setLang(lang: Lang): void;
  /** Source strings are English; Turkish comes from the dictionary (falls back to English). */
  t(en: string, vars?: Vars): string;
  locale: string;
}

const Ctx = createContext<I18n | null>(null);

function detect(): Lang {
  try {
    const saved = localStorage.getItem('fs-lang');
    if (saved === 'en' || saved === 'tr') return saved;
  } catch {
    /* storage unavailable */
  }
  return navigator.languages?.some((l) => l.toLowerCase().startsWith('tr')) ? 'tr' : 'en';
}

export function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detect);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem('fs-lang', l);
    } catch {
      /* ignore */
    }
  }, []);
  const t = useCallback((en: string, vars?: Vars) => interpolate(lang === 'tr' ? (TR[en] ?? en) : en, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t, locale: lang === 'tr' ? 'tr-TR' : 'en-GB' }), [lang, setLang, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('I18nProvider missing');
  return ctx;
}

export const useT = () => useI18n().t;
