import { domainToUnicode } from 'node:url';
import { parse } from 'tldts';

/**
 * Lexical link analysis. Nothing here performs a network request: URLs posted by users are never
 * opened, resolved or downloaded (no SSRF, no malware fetch, no redirect following).
 */

const ZERO_WIDTH = /[\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{FEFF}\u{00AD}]/gu;

/** Undo common obfuscation: zero-width characters, hxxp, [.] / (dot). */
export function deobfuscate(text: string): string {
  return text
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(/\bhxxps?/gi, (m) => m.toLowerCase().replace('hxxp', 'http'))
    .replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*/gi, '.');
}

export interface ExtractedLink {
  raw: string;
  host: string;
  domain: string;
  /** Written with a scheme (clickable in Discord). */
  explicit: boolean;
  isIp: boolean;
}

const EXPLICIT = /\bhttps?:\/\/[^\s<>"'`|]+/gi;
const BARE = /(?<![@\w.-])(?:[a-z0-9\u{00A1}-\u{FFFF}-]+\.)+[a-z\u{00A1}-\u{FFFF}]{2,24}(?:\/[^\s<>"'`|]*)?/giu;

function toLink(raw: string, explicit: boolean): ExtractedLink | null {
  const withScheme = explicit ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme.replace(/[).,!?;:]+$/, ''));
  } catch {
    return null;
  }
  const host = domainToUnicode(url.hostname.toLowerCase()).replace(/\.$/, '') || url.hostname.toLowerCase();
  const info = parse(url.hostname);
  if (info.isIp) return { raw, host: url.hostname, domain: url.hostname, explicit, isIp: true };
  if (!info.domain || (!explicit && !info.isIcann)) return null;
  return { raw, host, domain: domainToUnicode(info.domain) || info.domain, explicit, isIp: false };
}

export function extractLinks(text: string): ExtractedLink[] {
  const clean = deobfuscate(text);
  const found = new Map<string, ExtractedLink>();
  for (const m of clean.matchAll(EXPLICIT)) {
    const l = toLink(m[0], true);
    if (l) found.set(`${l.host}|${m.index}`, l);
  }
  const withoutExplicit = clean.replace(EXPLICIT, ' ');
  for (const m of withoutExplicit.matchAll(BARE)) {
    const l = toLink(m[0], false);
    if (l) found.set(`${l.host}|b${m.index}`, l);
  }
  return [...found.values()];
}

const INVITE = /(?:https?:\/\/)?(?:www\.)?(?:discord(?:app)?\.com\/invite|discord\.gg)\/([a-z0-9-]{2,32})/gi;
export function extractInvites(text: string): string[] {
  return [...new Set([...deobfuscate(text).matchAll(INVITE)].map((m) => m[1]!))];
}

// ── Lookalike detection ──────────────────────────────────────────────────────────────────────
const CONFUSABLES: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ԁ: 'd', ӏ: 'l', ɡ: 'g', ս: 'u', ѕ: 's', ԛ: 'q', ԝ: 'w', ʏ: 'y', ı: 'i',
  ο: 'o', α: 'a', ν: 'v', ι: 'i', κ: 'k', τ: 't', ρ: 'p', ε: 'e', υ: 'u', η: 'n', ω: 'w', χ: 'x',
  '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's',
};

/** Visual skeleton: strips diacritics, maps confusable characters and lookalike digraphs. */
export function skeleton(input: string): string {
  let s = input.normalize('NFKD').replace(/[\u{0300}-\u{036F}]/gu, '').toLowerCase();
  s = [...s].map((c) => CONFUSABLES[c] ?? c).join('');
  return s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd').replace(/[i|]/g, 'l').replace(/[^a-z]/g, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

const label = (domain: string) => domain.split('.')[0] ?? domain;

export function isLookalike(domain: string, protectedDomains: readonly string[]): string | null {
  const l = skeleton(label(domain));
  if (l.length < 4) return null;
  for (const p of protectedDomains) {
    if (domain === p) return null;
    const pl = skeleton(label(p));
    if (pl.length < 4) continue;
    if (l === pl) return p;
    const max = pl.length >= 9 ? 2 : pl.length >= 5 ? 1 : 0;
    if (max && Math.abs(l.length - pl.length) <= max && levenshtein(l, pl) <= max) return p;
  }
  return null;
}

const BRANDS = ['discord', 'steam', 'nitro'];
const BAIT = ['gift', 'nitro', 'free', 'claim', 'promo', 'airdrop', 'giveaway', 'drop', 'reward', 'boost', 'verify', 'login', 'auth', 'trade', 'bonus'];

/** "discord-nitro-gift.xyz", "steam-trade-login.ru": brand + bait word in a non-official domain. */
export function isBrandBait(host: string): boolean {
  const s = skeleton(host.replace(/\./g, '-'));
  const brand = BRANDS.find((b) => s.includes(skeleton(b)));
  if (!brand) return false;
  return BAIT.some((w) => w !== brand && s.includes(skeleton(w)));
}

export const SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'cutt.ly', 'rb.gy', 'shorturl.at', 't.ly', 'tiny.cc', 'bl.ink',
  'rebrand.ly', 's.id', 'v.gd', 'lnkd.in', 'shorte.st', 'adf.ly', 'bc.vc', 'ouo.io', 'qrco.de', 'short.io', 'x.gd', 'u.to', 'clck.ru',
  'tr.im', 'cli.re', 'shorturl.asia', 'urlz.fr', '2u.pm', 'surl.li', 'gg.gg', 'linkr.it', 'dub.sh',
]);

export interface LinkPolicy {
  allowlist: ReadonlySet<string>;
  blocklist: ReadonlySet<string>;
  feed: ReadonlySet<string>;
  protectedDomains: readonly string[];
  lookalikes: boolean;
  shorteners: 'allow' | 'flag' | 'delete';
}

export type Verdict = 'allow' | 'flag' | 'block';
export interface LinkVerdict {
  link: ExtractedLink;
  verdict: Verdict;
  reason: string | null;
  detail?: string;
}

const inSet = (set: ReadonlySet<string>, host: string, domain: string) => {
  if (set.has(host) || set.has(domain)) return true;
  const parts = host.split('.');
  for (let i = 1; i < parts.length - 1; i++) if (set.has(parts.slice(i).join('.'))) return true;
  return false;
};

export function classifyLink(link: ExtractedLink, policy: LinkPolicy): LinkVerdict {
  const { host, domain } = link;
  const protectedSet = new Set(policy.protectedDomains);
  if (inSet(policy.allowlist, host, domain)) return { link, verdict: 'allow', reason: null };
  if (inSet(protectedSet, host, domain)) return { link, verdict: 'allow', reason: null };
  if (inSet(policy.blocklist, host, domain)) return { link, verdict: 'block', reason: 'blocklist' };
  if (inSet(policy.feed, host, domain)) return { link, verdict: 'block', reason: 'known_phishing' };
  if (link.isIp) return { link, verdict: 'flag', reason: 'ip_address' };
  for (const p of policy.protectedDomains) {
    if (host.startsWith(`${p}.`)) return { link, verdict: 'block', reason: 'subdomain_spoof', detail: p };
  }
  if (policy.lookalikes) {
    const target = isLookalike(domain, policy.protectedDomains);
    if (target) return { link, verdict: 'block', reason: 'lookalike', detail: target };
    if (isBrandBait(host)) return { link, verdict: 'block', reason: 'brand_bait' };
  }
  if (SHORTENERS.has(domain) || SHORTENERS.has(host)) {
    if (policy.shorteners === 'allow') return { link, verdict: 'allow', reason: null };
    return { link, verdict: policy.shorteners === 'delete' ? 'block' : 'flag', reason: 'shortener' };
  }
  if (host.includes('xn--') || /[^\u0000-\u007f]/.test(host)) return { link, verdict: 'flag', reason: 'internationalized_domain' };
  return { link, verdict: 'allow', reason: null };
}

/** Fake Nitro / gift messages without a link (e.g. "free nitro, DM me"). */
export function scamTextScore(text: string): number {
  const t = skeleton(text);
  let score = 0;
  if (t.includes('freenltro') || t.includes('nltrofree') || (t.includes('nltro') && t.includes('glft'))) score += 2;
  if (t.includes('steam') && (t.includes('glft') || t.includes('free'))) score += 1;
  if (/@everyone|@here/.test(text)) score += 1;
  return score;
}
