import { describe, expect, it } from 'vitest';
import {
  MODULE_KEYS,
  PERMISSION_PRESETS,
  FOUNDER_ONLY,
  channelOverwrites,
  clipMessage,
  defaultModuleConfig,
  formatChannelName,
  formatDuration,
  fromDiscordJson,
  isDangerousBits,
  lintTemplate,
  normalizeName,
  parseDuration,
  permissionsToBits,
  renderMessage,
  renderTemplate,
  resolveRefs,
  serverTemplateSchema,
  survivorForgeTemplate,
  toDiscordMessage,
  validateMessage,
  bitsToPermissions,
} from '../src';

describe('message validation', () => {
  it('accepts a normal embed message', () => {
    expect(validateMessage({ content: 'hi', embeds: [{ title: 'T', description: 'D' }] })).toEqual([]);
  });

  it('rejects empty messages and empty embeds', () => {
    expect(validateMessage({ content: '  ' }).map((i) => i.path)).toContain('content');
    expect(validateMessage({ embeds: [{}] }).map((i) => i.path)).toContain('embeds.0');
  });

  it('enforces per-field and total limits', () => {
    expect(validateMessage({ embeds: [{ title: 'x'.repeat(257) }] })[0]?.path).toBe('embeds.0.title');
    const big = Array.from({ length: 2 }, () => ({ description: 'x'.repeat(4000) }));
    expect(validateMessage({ embeds: big }).some((i) => i.message.includes('6000'))).toBe(true);
  });

  it('rejects non-https image URLs but allows variables', () => {
    expect(validateMessage({ embeds: [{ title: 'a', imageUrl: 'http://x.test/a.png' }] }).length).toBe(1);
    expect(validateMessage({ embeds: [{ title: 'a', imageUrl: '{user.avatar}' }] })).toEqual([]);
    expect(validateMessage({ embeds: [{ title: 'a', imageUrl: 'javascript:alert(1)' }] }).length).toBe(1);
  });

  it('requires a select menu to be alone in its row', () => {
    const issues = validateMessage({
      content: 'x',
      rows: [
        {
          components: [
            { type: 'select', options: [{ label: 'a', roleId: '123456789012345678' }] },
            { type: 'button', label: 'b', action: { kind: 'verify' } },
          ],
        },
      ],
    });
    expect(issues.length).toBe(1);
  });

  it('renders variables only in text, never in IDs', () => {
    const msg = renderMessage(
      { content: 'Hi {user}', embeds: [], rows: [{ components: [{ type: 'button', label: '{user.name}', style: 'primary', action: { kind: 'role', roleId: '123456789012345678', mode: 'toggle' } }] }] },
      { user: '<@1>', 'user.name': 'bob' },
    );
    expect(msg.content).toBe('Hi <@1>');
    const btn = msg.rows[0]!.components[0]!;
    expect(btn.type === 'button' && btn.label).toBe('bob');
  });

  it('leaves unknown variables untouched', () => {
    expect(renderTemplate('{nope} {user}', { user: 'A' })).toBe('{nope} A');
  });

  it('clips over-long rendered messages to Discord limits', () => {
    const clipped = clipMessage({ content: 'x'.repeat(2100), embeds: [{ title: 'y'.repeat(300), fields: [] }], rows: [] });
    expect(clipped.content.length).toBe(2000);
    expect(clipped.embeds[0]!.title!.length).toBe(256);
    expect(validateMessage(clipped)).toEqual([]);
  });

  it('converts to Discord JSON with safe allowed_mentions and drops unbound actions', () => {
    const body = toDiscordMessage(
      {
        content: '@everyone hi',
        embeds: [{ title: 'T', timestamp: true, fields: [] }],
        rows: [
          {
            components: [
              { type: 'button', label: 'Site', style: 'secondary', action: { kind: 'link', url: 'https://example.com' } },
              { type: 'button', label: 'Verify', style: 'success', action: { kind: 'verify' } },
            ],
          },
        ],
      },
      () => null,
    );
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect((body.components![0] as any).components).toHaveLength(1);
    expect((body.embeds![0] as any).timestamp).toBeTypeOf('string');
  });

  it('imports Discord-style JSON', () => {
    const msg = fromDiscordJson({ content: 'a', embeds: [{ title: 'b', footer: { text: 'f', icon_url: 'https://x.test/i.png' }, fields: [{ name: 'n', value: 'v' }] }] });
    expect(msg.embeds[0]!.footer!.iconUrl).toBe('https://x.test/i.png');
    expect(validateMessage(msg)).toEqual([]);
  });
});

describe('durations', () => {
  it('parses common formats', () => {
    expect(parseDuration('10m')).toBe(600);
    expect(parseDuration('2h30m')).toBe(9000);
    expect(parseDuration('1w 2d')).toBe(777600);
    expect(parseDuration('15')).toBe(900);
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('10x')).toBeNull();
  });
  it('formats', () => {
    expect(formatDuration(93784)).toBe('1d 2h 3m');
    expect(formatDuration(0)).toBe('0s');
  });
});

describe('permissions', () => {
  it('maps names to bits and back', () => {
    const bits = permissionsToBits(['BanMembers', 'ViewChannel']);
    expect(bitsToPermissions(bits).sort()).toEqual(['BanMembers', 'ViewChannel']);
    expect(isDangerousBits(bits)).toBe(true);
    expect(isDangerousBits(permissionsToBits(['ViewChannel', 'SendMessages']))).toBe(false);
  });
  it('keeps founder-only capabilities out of the administrator preset', () => {
    for (const p of FOUNDER_ONLY) expect(PERMISSION_PRESETS.administrator).not.toContain(p);
    expect(PERMISSION_PRESETS.moderator).not.toContain('security.manage');
    expect(PERMISSION_PRESETS.developer).not.toContain('moderation.act');
  });
});

describe('module configs', () => {
  it('every module has valid defaults', () => {
    for (const key of MODULE_KEYS) expect(() => defaultModuleConfig(key)).not.toThrow();
  });
  it('fills nested defaults for partial stored configs', () => {
    const cfg = defaultModuleConfig('antinuke');
    expect(cfg.limits.channelDelete).toEqual({ count: 3, seconds: 30 });
    expect(cfg.response).toBe('strip_roles');
  });
});

describe('Survivor Forge template', () => {
  const t = serverTemplateSchema.parse(survivorForgeTemplate);
  const channels = t.categories.flatMap((c) => c.channels);

  it('parses and has no broken references', () => {
    expect(lintTemplate(t)).toEqual([]);
  });

  it('has 8 categories and exactly 35 channels', () => {
    expect(t.categories.map((c) => c.name)).toEqual([
      'INFORMATION',
      'COMMUNITY',
      'SOD2 MOD MANAGER',
      'SOD2 FONT PATCH',
      'SOD2 TURKISH LOCALIZATION',
      'DEVELOPMENT',
      'VOICE CHANNELS',
      'STAFF',
    ]);
    expect(channels).toHaveLength(35);
    expect(channels.filter((c) => c.type === 'forum').map((c) => c.key)).toEqual([
      'manager-support',
      'manager-bugs',
      'manager-suggestions',
      'font-support',
      'translation-reports',
    ]);
    expect(channels.filter((c) => c.type === 'voice')).toHaveLength(4);
    expect(channels.find((c) => c.key === 'announcements')!.type).toBe('announcement');
  });

  it('defines every requested role with the requested colours', () => {
    const colors = Object.fromEntries(t.roles.map((r) => [r.name, r.color]));
    expect(colors).toMatchObject({
      Founder: '#D4A853',
      Administrator: '#E74C3C',
      Developer: '#8FB573',
      Moderator: '#3498DB',
      Contributor: '#9B59B6',
      Translator: '#1ABC9C',
      'Beta Tester': '#E67E22',
      Bot: '#5865F2',
      'Community Member': '#95A5A6',
      'SoD2 Mod Manager': '#A8B77A',
      'SoD2 Font Patch': '#B7A28B',
      'SoD2 Turkish Localization': '#D35454',
    });
    for (const name of ['Release Notifications', 'English', 'Türkçe']) expect(colors).toHaveProperty(name);
  });

  it('applies least privilege', () => {
    const role = (k: string) => t.roles.find((r) => r.key === k)!;
    for (const r of t.roles) expect(r.permissions).not.toContain('Administrator');
    expect(role('founder').permissions).toEqual([]);
    expect(isDangerousBits(permissionsToBits(role('developer').permissions))).toBe(false);
    expect(role('moderator').permissions).not.toContain('ManageGuild');
    expect(role('moderator').permissions).not.toContain('ManageRoles');
    for (const r of t.roles.filter((x) => x.assignment === 'self')) expect(r.permissions).toEqual([]);
  });

  it('makes info/changelog channels read-only and staff/beta private', () => {
    const cat = (k: string) => t.categories.find((c) => c.key === k)!;
    for (const key of ['welcome', 'rules', 'announcements', 'manager-info', 'manager-changelog', 'font-changelog', 'translation-changelog']) {
      const c = t.categories.find((x) => x.channels.some((ch) => ch.key === key))!;
      const ow = channelOverwrites(c, c.channels.find((ch) => ch.key === key)!);
      expect(ow.find((o) => o.target === '@everyone')!.deny).toContain('SendMessages');
    }
    const staffOw = channelOverwrites(cat('staff'), cat('staff').channels[0]!);
    expect(staffOw.find((o) => o.target === '@everyone')!.deny).toContain('ViewChannel');
    expect(staffOw.find((o) => o.target === '@bot')!.allow).toContain('ViewChannel');
    const beta = cat('development').channels.find((c) => c.key === 'beta-testing')!;
    const betaOw = channelOverwrites(cat('development'), beta);
    expect(betaOw.find((o) => o.target === '@everyone')!.deny).toContain('ViewChannel');
    expect(betaOw.find((o) => o.target === 'beta-tester')!.allow).toContain('ViewChannel');
  });

  it('marks status forum tags as moderated', () => {
    const tags = channels.flatMap((c) => c.forum?.tags ?? []);
    for (const tag of tags) {
      const isStatus = ['Solved', 'Confirmed', 'Fixed', 'Planned', 'Implemented'].includes(tag.name);
      expect(tag.moderated).toBe(isStatus);
    }
  });

  it('resolves module references once keys are bound', () => {
    const channelIds = new Map(channels.map((c, i) => [c.key, String(100000000000000000n + BigInt(i))]));
    const roleIds = new Map(t.roles.map((r, i) => [r.key, String(200000000000000000n + BigInt(i))]));
    const missing: string[] = [];
    resolveRefs(t.modules, channelIds, roleIds, missing);
    expect(missing).toEqual([]);
  });

  it('formats and normalizes names for idempotent matching', () => {
    expect(formatChannelName({ name: 'general', emoji: '💬', type: 'text' })).toBe('💬・general');
    expect(normalizeName('💬・general')).toBe(normalizeName('General'));
    expect(normalizeName('🧰 SOD2 MOD MANAGER')).toBe('sod2modmanager');
  });
});
