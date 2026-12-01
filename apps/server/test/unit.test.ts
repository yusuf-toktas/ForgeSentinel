import { describe, expect, it } from 'vitest';
import { stableStringify, sha256Json, secureSample, SecretBox, hmacSha256, safeEqual } from '../src/core/crypto';
import { loadConfig } from '../src/config';
import { safeReturnTo } from '../src/http/auth';
import { escapeXml, fitText, welcomeCardSvg } from '../src/modules/cards';
import { textMatches } from '../src/modules/custom-commands';
import { conditionsPass, triggerMatches } from '../src/modules/automation';
import { levelFromXp, multiplierFor, totalXpForLevel, xpForLevel } from '../src/modules/leveling/xp';
import { capsViolation, emojiCount, matchBadWord, SpamTracker } from '../src/modules/security/automod';
import { classifyLink, deobfuscate, extractInvites, extractLinks, isBrandBait, isLookalike, skeleton } from '../src/modules/security/links';
import { assessWave } from '../src/modules/security/raid-detector';
import { assessRisk, makeChallenge } from '../src/modules/verification/risk';
import { topoSort } from '../src/modules/builder/executor';
import { renderTranscriptHtml } from '../src/modules/tickets/transcript';
import { sniffMime } from '../src/modules/moderation/evidence';
import { cardConfigSchema, DEFAULT_PROTECTED_DOMAINS } from '@forge/shared';

describe('verification risk', () => {
  const base = { now: Date.now(), hasAvatar: true, username: 'alice', globalName: 'Alice', isBot: false, raidLevel: 'normal' as const, minAccountAgeDays: 7, flagDefaultAvatar: true };
  it('never flags on account age alone', () => {
    expect(assessRisk({ ...base, accountCreatedAt: Date.now() - 3600_000 }).score).toBeLessThan(50);
  });
  it('combines signals', () => {
    const r = assessRisk({ ...base, accountCreatedAt: Date.now() - 3600_000, hasAvatar: false, globalName: null, username: 'user48213' });
    expect(r.score).toBeGreaterThanOrEqual(50);
    expect(r.reasons).toEqual(expect.arrayContaining(['account_younger_than_1_day', 'default_avatar', 'generated_username']));
  });
  it('makes solvable accessible challenges', () => {
    let n = 0;
    const rng = (max: number) => n++ % max;
    for (const type of ['math', 'word'] as const) {
      const c = makeChallenge(type, rng);
      expect(c.options).toHaveLength(4);
      expect(new Set(c.options).size).toBe(4);
      expect(c.answer).toBeGreaterThanOrEqual(0);
      if (type === 'math') {
        const [a, b] = c.question.match(/\d+/g)!.map(Number) as [number, number];
        expect(Number(c.options[c.answer])).toBe(a + b);
      }
    }
  });
});

describe('raid detection', () => {
  const t = { windowSeconds: 30, elevatedJoins: 5, highJoins: 15, newAccountDays: 7, newAccountRatio: 0.6 };
  const now = Date.now();
  const NAMES = ['alice', 'bjorn', 'chen', 'dmitri', 'elif', 'farah', 'gustavo', 'hana', 'ivan', 'jules'];
  const sample = (i: number, young: boolean, invite: string | null = null) => ({ userId: String(i), at: now - i * 100, accountAgeDays: young ? 1 : 900, hasAvatar: !young, username: young ? `bot${1000 + i}` : NAMES[i]!, inviteCode: invite });
  it('a burst of old accounts is only elevated (e.g. a release announcement)', () => {
    expect(assessWave(Array.from({ length: 8 }, (_, i) => sample(i, false)), t, now).level).toBe('elevated');
  });
  it('young accounts or one invite escalate to high', () => {
    expect(assessWave(Array.from({ length: 8 }, (_, i) => sample(i, true)), t, now).level).toBe('high');
    expect(assessWave(Array.from({ length: 8 }, (_, i) => sample(i, false, 'abc')), t, now).signals).toContain('single_invite');
  });
  it('ignores joins outside the window', () => {
    const old = Array.from({ length: 20 }, (_, i) => ({ ...sample(i, true), at: now - 120_000 }));
    expect(assessWave(old, t, now).level).toBe('normal');
  });
});

describe('link analysis (no network access)', () => {
  const policy = { allowlist: new Set<string>(), blocklist: new Set(['evil.test']), feed: new Set(['known-phish.xyz']), protectedDomains: DEFAULT_PROTECTED_DOMAINS, lookalikes: true, shorteners: 'flag' as const };
  const verdict = (text: string) => extractLinks(text).map((l) => classifyLink(l, policy));
  it('extracts explicit, bare and obfuscated links', () => {
    expect(extractLinks('see https://example.com/a and www.test.org').map((l) => l.domain)).toEqual(['example.com', 'test.org']);
    expect(deobfuscate('hxxps://bad[.]site/x')).toBe('https://bad.site/x');
    expect(extractInvites('join discord.gg/abc123 now')).toEqual(['abc123']);
  });
  it('detects lookalike and impersonating domains', () => {
    expect(skeleton('dlscord')).toBe(skeleton('discord'));
    expect(isLookalike('disc0rd.com', DEFAULT_PROTECTED_DOMAINS)).toBe('discord.com');
    expect(isLookalike('steamcommunlty.com', DEFAULT_PROTECTED_DOMAINS)).toBe('steamcommunity.com');
    expect(isLookalike('discord.com', DEFAULT_PROTECTED_DOMAINS)).toBeNull();
    expect(isBrandBait('discord-nitro-gift.xyz')).toBe(true);
    expect(isBrandBait('discordjs.guide')).toBe(false);
    // Cyrillic "і" instead of Latin "i".
    expect(verdict(`https://d${String.fromCharCode(0x456)}scord.com/login`)[0]!.verdict).toBe('block');
  });
  it('applies lists, shorteners and allows official domains', () => {
    expect(verdict('https://evil.test/x')[0]!.reason).toBe('blocklist');
    expect(verdict('https://sub.known-phish.xyz')[0]!.reason).toBe('known_phishing');
    expect(verdict('https://bit.ly/abc')[0]!.reason).toBe('shortener');
    expect(verdict('https://discord.com.verify-login.ru/x')[0]!.reason).toBe('subdomain_spoof');
    expect(verdict('https://github.com/yusuf-toktas')[0]!.verdict).toBe('allow');
    expect(verdict('https://www.nexusmods.com/stateofdecay2/mods/1816')[0]!.verdict).toBe('allow');
  });
});

describe('auto-mod rules', () => {
  it('bad words support whole-word, wildcards and leetspeak', () => {
    expect(matchBadWord('you are a sc4mmer', ['scammer'], 'word')).toBe('scammer');
    expect(matchBadWord('classic', ['ass'], 'word')).toBeNull();
    expect(matchBadWord('freebies everywhere', ['free*'], 'word')).toBe('free*');
  });
  it('caps and emoji', () => {
    expect(capsViolation('THIS IS VERY LOUD TEXT', 15, 75)).toBe(true);
    expect(capsViolation('Hi THERE', 15, 75)).toBe(false);
    expect(emojiCount('🎉🎉 <:pog:123456789012345678> hi 🔥')).toBe(4);
  });
  it('flood and duplicate tracking', () => {
    const tr = new SpamTracker();
    const now = Date.now();
    let list: { at: number; hash: string }[] = [];
    for (let i = 0; i < 7; i++) list = tr.record('g:u', 'same', now + i);
    expect(SpamTracker.flood(list, 6, 5, now + 10)).toBe(true);
    expect(SpamTracker.duplicates(list, 3, 30, now + 10)).toBe(true);
  });
});

describe('leveling maths', () => {
  it('curve and level from xp', () => {
    expect(xpForLevel(0)).toBe(100);
    expect(totalXpForLevel(2)).toBe(100 + 155);
    expect(levelFromXp(254)).toEqual({ level: 1, xpInLevel: 154, xpForNext: 155 });
    expect(levelFromXp(255).level).toBe(2);
  });
  it('multipliers: best role × channel, 0 disables', () => {
    const m = [
      { type: 'role' as const, id: 'r1', multiplier: 1.5 },
      { type: 'role' as const, id: 'r2', multiplier: 2 },
      { type: 'channel' as const, id: 'c1', multiplier: 0 },
    ];
    expect(multiplierFor(m, ['r1', 'r2'], 'c2')).toBe(2);
    expect(multiplierFor(m, ['r1'], 'c1')).toBe(0);
  });
});

describe('automation & custom command matching', () => {
  it('trigger matching', () => {
    expect(triggerMatches({ type: 'message_contains', keywords: ['crash'], channelIds: [] }, { type: 'message_contains', guildId: 'g', content: 'it CRASHED' })).toBe(true);
    expect(triggerMatches({ type: 'role_added', roleId: 'a' }, { type: 'role_added', guildId: 'g', roleId: 'b' })).toBe(false);
    expect(triggerMatches({ type: 'level_up', minLevel: 5 }, { type: 'level_up', guildId: 'g', level: 4 })).toBe(false);
  });
  it('conditions without a member fail safely', () => {
    expect(conditionsPass([{ type: 'has_role', roleId: 'x' }], null, null).ok).toBe(false);
    expect(conditionsPass([{ type: 'chance', percent: 50 }], null, null, () => 10).ok).toBe(true);
    expect(conditionsPass([{ type: 'chance', percent: 50 }], null, null, () => 90).ok).toBe(false);
  });
  it('text trigger modes', () => {
    expect(textMatches('!Rules', '!rules', 'exact')).toBe(true);
    expect(textMatches('where is the download link?', 'download', 'word')).toBe(true);
    expect(textMatches('downloads', 'download', 'word')).toBe(false);
  });
});

describe('builder executor ordering', () => {
  it('topological order respects dependencies regardless of plan order', () => {
    const ops = [
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b', 'x'] },
      { id: 'a', dependsOn: [] },
    ] as any[];
    expect(topoSort(ops).map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('security helpers', () => {
  it('stable hashing ignores key order (jsonb)', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } })).toBe('{"a":{"c":[1,{"e":2,"f":1}],"d":2},"b":1}');
    expect(sha256Json({ a: 1, b: 2 })).toBe(sha256Json({ b: 2, a: 1 }));
  });
  it('secret box round-trips and detects tampering', () => {
    const box = new SecretBox('x'.repeat(40));
    const sealed = box.encrypt('webhook-secret');
    expect(box.decrypt(sealed)).toBe('webhook-secret');
    expect(() => box.decrypt(sealed.slice(0, -2) + (sealed.endsWith('A') ? 'B' : 'A'))).toThrow();
    expect(() => new SecretBox('y'.repeat(40)).decrypt(sealed)).toThrow();
  });
  it('secure sample draws distinct items', () => {
    const picked = secureSample([1, 2, 3, 4, 5], 3, (n) => Math.floor(Math.random() * n));
    expect(new Set(picked).size).toBe(3);
    expect(secureSample([1], 5, () => 0)).toEqual([1]);
  });
  it('HMAC compare is constant-time safe', () => {
    expect(safeEqual(hmacSha256('k', 'body'), hmacSha256('k', 'body'))).toBe(true);
    expect(safeEqual('a', 'ab')).toBe(false);
  });
  it('rejects open redirects', () => {
    expect(safeReturnTo('/servers/1')).toBe('/servers/1');
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/x\r\nSet-Cookie: a']) expect(safeReturnTo(bad)).toBe('/');
  });
  it('sniffs real file types', () => {
    expect(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.mime).toBe('image/png');
    expect(sniffMime(Buffer.from('%PDF-1.7'))?.mime).toBe('application/pdf');
    expect(sniffMime(Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0]))).toBeNull();
  });
  it('escapes user content in cards and transcripts', () => {
    expect(escapeXml('<b>"&\'')).toBe('&lt;b&gt;&quot;&amp;&apos;');
    const svg = welcomeCardSvg(cardConfigSchema.parse({}), { title: '<script>x</script>', subtitle: 's', displayName: 'n', avatar: null, background: null });
    expect(svg).not.toContain('<script>');
    expect(fitText('a'.repeat(200), 300, 52, 26).text.endsWith('…')).toBe(true);
    const html = renderTranscriptHtml({ guildName: 'G', ticketNumber: 1, category: 'c', openerTag: 'o', openedAt: 'a', closedAt: 'b', closedBy: 'x', reason: null }, [{ id: '1', authorId: '2', authorName: '<img src=x onerror=alert(1)>', bot: false, at: 'now', content: '<script>', attachments: [], embeds: [] }]);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
  });
});

describe('configuration', () => {
  const base = { DATABASE_URL: 'postgres://x', SESSION_SECRET: 'z'.repeat(40) };
  it('refuses unsafe production settings', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://forge.example' })).toThrow(/https/);
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'https://forge.example', DISCORD_TOKEN: 'x'.repeat(60), DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 's'.repeat(32), DISCORD_API_BASE: 'http://127.0.0.1:1/api' }),
    ).toThrow(/tests only/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: 'short' })).toThrow(/32/);
  });
  it('parses trust proxy forms', () => {
    expect(loadConfig({ ...base, TRUST_PROXY: '1' }).trustProxy).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '172.18.0.0/16, 127.0.0.1' }).trustProxy).toEqual(['172.18.0.0/16', '127.0.0.1']);
    expect(loadConfig({ ...base }).trustProxy).toBe(false);
  });
});

describe('card rendering', () => {
  it('draws text with the available fonts (no blank names on cards)', async () => {
    const { Resvg } = await import('@resvg/resvg-js');
    const { CARD_FONT_OPTIONS } = await import('../src/modules/cards');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="60"><text x="10" y="42" font-family="DejaVu Sans, Segoe UI, sans-serif" font-size="32" fill="#000">Hoş geldin, Ğüşİ</text></svg>';
    const img = new Resvg(svg, { font: CARD_FONT_OPTIONS }).render();
    let inked = 0;
    for (let i = 3; i < img.pixels.length; i += 4) if (img.pixels[i]! > 0) inked++;
    expect(inked).toBeGreaterThan(500);
  });
});
