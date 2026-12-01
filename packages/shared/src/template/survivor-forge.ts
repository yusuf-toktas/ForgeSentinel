import type { ServerTemplateInput } from './schema';
import type { DiscordPermissionName } from '../discord';
import type { MessagePayload } from '../message';

const GOLD = 0xd4a853;
const OLIVE = 0x8fb573;

const embed = (title: string, description: string, color = GOLD, fields: { name: string; value: string; inline?: boolean }[] = []) => ({
  title,
  description,
  color,
  fields: fields.map((f) => ({ inline: false, ...f })),
});
const payload = (...embeds: ReturnType<typeof embed>[]): MessagePayload => ({ content: '', embeds, rows: [] });

const LINKS = {
  managerGithub: 'https://github.com/yusuf-toktas/StateOfDecay2ModManager',
  managerNexus: 'https://www.nexusmods.com/stateofdecay2/mods/1816',
  fontGithub: 'https://github.com/yusuf-toktas/StateOfDecay2FontPatch',
};

const ADMIN_PERMS: DiscordPermissionName[] = [
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
  'ManageWebhooks',
  'ManageGuildExpressions',
  'CreateGuildExpressions',
  'ManageEvents',
  'CreateEvents',
  'ViewAuditLog',
  'ViewGuildInsights',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ManageMessages',
  'PinMessages',
  'ManageThreads',
  'ManageNicknames',
  'MentionEveryone',
  'MuteMembers',
  'DeafenMembers',
  'MoveMembers',
  'PrioritySpeaker',
  'BypassSlowmode',
];

const MOD_PERMS: DiscordPermissionName[] = [
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ManageMessages',
  'PinMessages',
  'ManageThreads',
  'ManageNicknames',
  'ViewAuditLog',
  'MuteMembers',
  'DeafenMembers',
  'MoveMembers',
  'BypassSlowmode',
];

const EVERYONE_PERMS: DiscordPermissionName[] = [
  'ViewChannel',
  'CreateInstantInvite',
  'ChangeNickname',
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'EmbedLinks',
  'AttachFiles',
  'AddReactions',
  'UseExternalEmojis',
  'UseExternalStickers',
  'ReadMessageHistory',
  'UseApplicationCommands',
  'SendVoiceMessages',
  'SendPolls',
  'UseExternalApps',
  'Connect',
  'Speak',
  'Stream',
  'UseVAD',
  'UseEmbeddedActivities',
  'UseSoundboard',
  'UseExternalSounds',
  'RequestToSpeak',
];

/** Members who still have to verify, or are quarantined, cannot see the rest of the server. */
const GATED = [
  { target: 'unverified', allow: [], deny: ['ViewChannel'] as DiscordPermissionName[] },
  { target: 'quarantine', allow: [], deny: ['ViewChannel'] as DiscordPermissionName[] },
];
const STAFF_THREADS = (role: string) => ({ target: role, allow: ['ManageThreads'] as DiscordPermissionName[], deny: [] });

const supportGuidelines = (product: string, productTr: string) =>
  [
    `Need help with **${product}**? Create a post and include:`,
    '• Operating system (Windows / Linux) and version',
    `• ${product} version`,
    '• What you did, what you expected and what happened (screenshots or logs help)',
    'Pick at least one tag. Staff mark resolved posts as **Solved**.',
    '',
    `**${productTr}** ile ilgili yardım mı lazım? Gönderine şunları ekle: işletim sistemi ve sürümü, ${productTr} sürümü, ne yaptığın, ne beklediğin ve ne olduğu (ekran görüntüsü veya log çok yardımcı olur). En az bir etiket seç; çözülen gönderiler yetkililer tarafından **Solved** olarak işaretlenir.`,
  ].join('\n');

export const survivorForgeTemplate: ServerTemplateInput = {
  schemaVersion: 1,
  id: 'survivor-forge',
  name: 'Survivor Forge',
  description:
    'Bilingual (English / Turkish) modding and development community with project areas, support forums, verification, staff area and security defaults.',
  locale: 'en-US',
  guild: {
    name: 'Survivor Forge',
    description: 'Independent modding & development community: free tools, game mods, translations and open-source projects.',
    verificationLevel: 'medium',
    explicitContentFilter: 'all_members',
    defaultNotifications: 'only_mentions',
    systemChannel: 'general',
    suppressJoinNotifications: true,
    community: { rulesChannel: 'rules', updatesChannel: 'staff-chat' },
  },
  everyonePermissions: EVERYONE_PERMS,
  roles: [
    { key: 'founder', name: 'Founder', color: '#D4A853', hoist: true, assignment: 'owner', description: 'Server owner only. Has no extra permissions: the owner already has every permission.' },
    { key: 'administrator', name: 'Administrator', color: '#E74C3C', hoist: true, permissions: ADMIN_PERMS, assignment: 'staff', description: 'Server management without the Administrator permission. Never assigned automatically.' },
    { key: 'developer', name: 'Developer', color: '#8FB573', hoist: true, assignment: 'staff', description: 'Project developers. Can post in project channels and manage project forum posts; no moderation powers.' },
    { key: 'moderator', name: 'Moderator', color: '#3498DB', hoist: true, permissions: MOD_PERMS, assignment: 'staff', description: 'Moderation (timeouts, kicks, bans, messages) without server management.' },
    { key: 'contributor', name: 'Contributor', color: '#9B59B6', hoist: true, assignment: 'staff', description: 'Recognised code or content contributors.' },
    { key: 'translator', name: 'Translator', color: '#1ABC9C', hoist: true, assignment: 'staff', description: 'Translation team; can post in translation channels.' },
    { key: 'beta-tester', name: 'Beta Tester', color: '#E67E22', hoist: true, assignment: 'staff', description: 'Access to #beta-testing.' },
    { key: 'bot', name: 'Bot', color: '#5865F2', hoist: true, assignment: 'bots', description: 'Display role for bot accounts. Grants no permissions.' },
    { key: 'community-member', name: 'Community Member', color: '#95A5A6', assignment: 'verification', description: 'Granted after verification.' },
    { key: 'sod2-mod-manager', name: 'SoD2 Mod Manager', color: '#A8B77A', assignment: 'self', description: 'Follows SoD2 Mod Manager.' },
    { key: 'sod2-font-patch', name: 'SoD2 Font Patch', color: '#B7A28B', assignment: 'self', description: 'Follows SoD2 Font Patch.' },
    { key: 'sod2-turkish-localization', name: 'SoD2 Turkish Localization', color: '#D35454', assignment: 'self', description: 'Follows the Turkish localization.' },
    { key: 'release-notifications', name: 'Release Notifications', assignment: 'self', description: 'Pinged for new releases.' },
    { key: 'english', name: 'English', assignment: 'self', description: 'Speaks English.' },
    { key: 'turkce', name: 'Türkçe', assignment: 'self', description: 'Türkçe konuşuyor.' },
    { key: 'unverified', name: 'Unverified', color: '#607D8B', assignment: 'system', description: 'System role: new members who have not verified yet. Can only see the INFORMATION category.' },
    { key: 'quarantine', name: 'Quarantine', color: '#2C2F33', assignment: 'system', description: 'System role: members isolated by the security system. Sees no channels.' },
  ],
  categories: [
    {
      key: 'information',
      name: 'INFORMATION',
      emoji: '📌',
      overwrites: [{ target: 'quarantine', allow: [], deny: ['ViewChannel'] }],
      channels: [
        {
          key: 'welcome',
          name: 'welcome',
          emoji: '👋',
          type: 'text',
          topic: 'Welcome to Survivor Forge · Survivor Forge’a hoş geldin',
          readOnly: true,
          writers: ['administrator'],
          messages: [
            {
              key: 'welcome-intro',
              pin: true,
              payload: payload(
                embed(
                  'Welcome to Survivor Forge',
                  [
                    '**Built by Survivors, for Survivors.**',
                    '',
                    'An independent modding and development community dedicated to creating free tools, game modifications, translations and open-source projects.',
                    '',
                    '**Getting started**',
                    '1. Read the rules in {#rules} and verify.',
                    '2. Pick your languages, projects and notifications below.',
                    '3. Downloads are in {#official-links}, answers in {#faq}.',
                    '4. Need help? Use the project support forums.',
                  ].join('\n'),
                ),
                embed(
                  'Survivor Forge’a hoş geldin',
                  [
                    '**Built by Survivors, for Survivors.**',
                    '',
                    'Ücretsiz araçlar, oyun modifikasyonları, çeviriler ve açık kaynak projeler geliştirmeye odaklanan bağımsız bir modlama ve geliştirme topluluğu.',
                    '',
                    '**Başlarken**',
                    '1. {#rules} kanalındaki kuralları oku ve doğrulamayı tamamla.',
                    '2. Aşağıdan dillerini, projelerini ve bildirim tercihini seç.',
                    '3. İndirmeler {#official-links}, sık sorulanlar {#faq} kanalında.',
                    '4. Yardım mı lazım? Proje destek forumlarını kullan.',
                  ].join('\n'),
                  OLIVE,
                ),
              ),
            },
          ],
        },
        {
          key: 'rules',
          name: 'rules',
          emoji: '📜',
          type: 'text',
          topic: 'Server rules · Sunucu kuralları',
          readOnly: true,
          writers: ['administrator'],
          messages: [
            {
              key: 'rules-en',
              payload: payload(
                embed('Server Rules', 'By taking part in Survivor Forge you agree to these rules.', GOLD, [
                  { name: '1 · Be respectful', value: 'No harassment, hate speech, discrimination or personal attacks.' },
                  { name: '2 · Keep it safe', value: 'No NSFW, gore or shocking content.' },
                  { name: '3 · No spam or advertising', value: 'No flooding, unsolicited promotion or DM advertising.' },
                  { name: '4 · Use the right channels', value: 'Support questions belong in the support forums, bug reports in the bug forums.' },
                  { name: '5 · No piracy or malware', value: 'Do not share pirated content, cheats for online play or untrusted files.' },
                  { name: '6 · Respect creators', value: 'Credit authors and follow mod licenses and Nexus Mods rules.' },
                  { name: '7 · Language', value: 'English in global channels; Turkish in #turkish and Turkish project channels.' },
                  { name: '8 · No impersonation', value: 'Do not impersonate staff, developers or other members.' },
                  { name: '9 · Privacy', value: 'Never share personal information about yourself or others.' },
                  { name: '10 · Discord rules apply', value: 'Follow the Discord Terms of Service and Community Guidelines. Moderation decisions can be appealed.' },
                ]),
              ),
            },
            {
              key: 'rules-tr',
              payload: payload(
                embed('Sunucu Kuralları', 'Survivor Forge’a katılarak bu kuralları kabul etmiş olursun.', OLIVE, [
                  { name: '1 · Saygılı ol', value: 'Taciz, nefret söylemi, ayrımcılık ve kişisel saldırı yasaktır.' },
                  { name: '2 · Güvenli içerik', value: 'NSFW, vahşet veya rahatsız edici içerik paylaşma.' },
                  { name: '3 · Spam ve reklam yok', value: 'Flood, izinsiz tanıtım ve özelden reklam yasaktır.' },
                  { name: '4 · Doğru kanalı kullan', value: 'Destek soruları destek forumlarına, hata bildirimleri hata forumlarına.' },
                  { name: '5 · Korsan ve zararlı yazılım yok', value: 'Korsan içerik, çevrim içi hile veya güvenilmeyen dosya paylaşma.' },
                  { name: '6 · Emeğe saygı', value: 'Yapımcıları belirt; mod lisanslarına ve Nexus Mods kurallarına uy.' },
                  { name: '7 · Dil', value: 'Genel kanallarda İngilizce; #turkish ve Türkçe proje kanallarında Türkçe.' },
                  { name: '8 · Taklit yok', value: 'Yetkilileri, geliştiricileri veya diğer üyeleri taklit etme.' },
                  { name: '9 · Gizlilik', value: 'Kendinin veya başkalarının kişisel bilgilerini paylaşma.' },
                  { name: '10 · Discord kuralları geçerlidir', value: 'Discord Hizmet Koşulları ve Topluluk Kuralları’na uy. Moderasyon kararlarına itiraz edebilirsin.' },
                ]),
              ),
            },
          ],
        },
        { key: 'announcements', name: 'announcements', emoji: '📢', type: 'announcement', topic: 'News and releases · Duyurular ve sürümler', readOnly: true, writers: ['administrator', 'developer'] },
        {
          key: 'official-links',
          name: 'official-links',
          emoji: '🔗',
          type: 'text',
          topic: 'The only official download links · Tek resmî indirme bağlantıları',
          readOnly: true,
          writers: ['administrator', 'developer'],
          messages: [
            {
              key: 'links',
              payload: {
                content: '',
                embeds: [
                  embed(
                    'Official links · Resmî bağlantılar',
                    'Only download Survivor Forge projects from these links. Staff will never DM you download links.\nSurvivor Forge projelerini yalnızca bu bağlantılardan indir. Yetkililer sana asla özelden indirme bağlantısı göndermez.',
                    GOLD,
                    [
                      { name: '🧰 SoD2 Mod Manager', value: `GitHub: ${LINKS.managerGithub}\nNexus Mods: ${LINKS.managerNexus}` },
                      { name: '🔤 SoD2 Font Patch', value: `GitHub: ${LINKS.fontGithub}` },
                      { name: '🌍 SoD2 Turkish Localization', value: 'Links will be shared here once the project is published.\nBağlantılar proje yayımlandığında burada paylaşılacak.' },
                    ],
                  ),
                ],
                rows: [
                  {
                    components: [
                      { type: 'button', label: 'Mod Manager · GitHub', style: 'secondary', action: { kind: 'link', url: LINKS.managerGithub } },
                      { type: 'button', label: 'Mod Manager · Nexus Mods', style: 'secondary', action: { kind: 'link', url: LINKS.managerNexus } },
                      { type: 'button', label: 'Font Patch · GitHub', style: 'secondary', action: { kind: 'link', url: LINKS.fontGithub } },
                    ],
                  },
                ],
              },
            },
          ],
        },
        {
          key: 'faq',
          name: 'faq',
          emoji: '❓',
          type: 'text',
          topic: 'Frequently asked questions · Sık sorulan sorular',
          readOnly: true,
          writers: ['administrator'],
          messages: [
            {
              key: 'faq-en',
              payload: payload(
                embed('Frequently asked questions', '', GOLD, [
                  { name: 'Where do I download SoD2 Mod Manager?', value: `From GitHub or Nexus Mods — see {#official-links}.` },
                  { name: 'Where can I get help?', value: 'Create a post in {#manager-support} or {#font-support} with your OS, version and what happened. For private matters, open a ticket below.' },
                  { name: 'How do I report a bug?', value: 'One bug per post in {#manager-bugs}, with steps to reproduce and logs or screenshots.' },
                  { name: 'Can I suggest a feature?', value: 'Yes — post in {#manager-suggestions}. The team updates the status tags.' },
                  { name: 'How can I contribute?', value: 'Code: the GitHub repositories. Translations: {#translation-discussion}. Beta testers are invited by the team.' },
                  { name: 'Is everything free?', value: 'Yes. Survivor Forge projects are free, with no paid features.' },
                  { name: 'How do I get release notifications?', value: 'Pick the **Release Notifications** role in {#welcome}.' },
                ]),
              ),
            },
            {
              key: 'faq-tr',
              payload: payload(
                embed('Sık sorulan sorular', '', OLIVE, [
                  { name: 'SoD2 Mod Manager’ı nereden indirebilirim?', value: 'GitHub veya Nexus Mods üzerinden — {#official-links} kanalına bak.' },
                  { name: 'Nereden yardım alabilirim?', value: '{#manager-support} veya {#font-support} kanalında işletim sistemini, sürümü ve ne olduğunu yazarak gönderi oluştur. Özel konular için aşağıdan destek talebi aç.' },
                  { name: 'Hata nasıl bildiririm?', value: '{#manager-bugs} kanalında her hata için ayrı gönderi aç; adımları ve log/ekran görüntüsünü ekle.' },
                  { name: 'Özellik önerebilir miyim?', value: 'Evet — {#manager-suggestions} kanalına yaz. Ekip durum etiketlerini günceller.' },
                  { name: 'Nasıl katkı sağlayabilirim?', value: 'Kod: GitHub depoları. Çeviri: {#translation-discussion}. Beta testçiler ekip tarafından davet edilir.' },
                  { name: 'Her şey ücretsiz mi?', value: 'Evet. Survivor Forge projeleri ücretsizdir ve ücretli özellik içermez.' },
                  { name: 'Sürüm bildirimlerini nasıl alırım?', value: '{#welcome} kanalından **Release Notifications** rolünü seç.' },
                ]),
              ),
            },
          ],
        },
      ],
    },
    {
      key: 'community',
      name: 'COMMUNITY',
      emoji: '💬',
      overwrites: GATED,
      channels: [
        { key: 'general', name: 'general', emoji: '💬', type: 'text', topic: 'General chat in English' },
        { key: 'turkish', name: 'turkish', emoji: '🇹🇷', type: 'text', topic: 'Türkçe sohbet' },
        { key: 'screenshots', name: 'screenshots', emoji: '📸', type: 'text', topic: 'Share your screenshots · Ekran görüntülerini paylaş', slowmode: 10 },
        { key: 'gaming', name: 'gaming', emoji: '🎮', type: 'text', topic: 'Games and gaming · Oyun sohbeti' },
        { key: 'off-topic', name: 'off-topic', emoji: '🎲', type: 'text', topic: 'Anything else (within the rules) · Konu dışı' },
      ],
    },
    {
      key: 'sod2-mod-manager',
      name: 'SOD2 MOD MANAGER',
      emoji: '🧰',
      overwrites: GATED,
      channels: [
        {
          key: 'manager-info',
          name: 'manager-info',
          emoji: 'ℹ️',
          type: 'text',
          topic: 'About SoD2 Mod Manager',
          readOnly: true,
          writers: ['developer', 'administrator'],
          messages: [
            {
              key: 'manager-intro',
              payload: payload(
                embed(
                  'SoD2 Mod Manager',
                  'A free mod manager for State of Decay 2, developed by the Survivor Forge team.\nState of Decay 2 için Survivor Forge ekibinin geliştirdiği ücretsiz mod yöneticisi.\n\nFeatures, installation steps and compatibility are documented in the README on GitHub.\nÖzellikler, kurulum adımları ve uyumluluk bilgisi GitHub’daki README dosyasındadır.',
                  GOLD,
                  [
                    { name: 'Links · Bağlantılar', value: `GitHub: ${LINKS.managerGithub}\nNexus Mods: ${LINKS.managerNexus}` },
                    { name: 'Help · Yardım', value: 'Support: {#manager-support} · Bugs: {#manager-bugs} · Ideas: {#manager-suggestions}' },
                  ],
                ),
              ),
            },
          ],
        },
        { key: 'manager-changelog', name: 'manager-changelog', emoji: '📝', type: 'text', topic: 'SoD2 Mod Manager release notes', readOnly: true, writers: ['developer', 'administrator'] },
        { key: 'manager-discussion', name: 'manager-discussion', emoji: '💭', type: 'text', topic: 'Talk about SoD2 Mod Manager' },
        {
          key: 'manager-support',
          name: 'manager-support',
          emoji: '🆘',
          type: 'forum',
          topic: supportGuidelines('SoD2 Mod Manager', 'SoD2 Mod Manager'),
          overwrites: [STAFF_THREADS('developer')],
          forum: {
            requireTag: true,
            tags: [
              { name: 'Windows', emoji: '🪟' },
              { name: 'Linux', emoji: '🐧' },
              { name: 'Installation', emoji: '📦' },
              { name: 'Nexus Mods', emoji: '🟠' },
              { name: 'Solved', emoji: '✅', moderated: true },
            ],
          },
        },
        {
          key: 'manager-bugs',
          name: 'manager-bugs',
          emoji: '🐞',
          type: 'forum',
          topic:
            'One bug per post. Include steps to reproduce, expected vs. actual result, your OS and Mod Manager version, and logs or screenshots.\nHer hata için ayrı gönderi aç: tekrar üretme adımları, beklenen ve gerçekleşen sonuç, işletim sistemi, sürüm ve log/ekran görüntüsü ekle.',
          overwrites: [STAFF_THREADS('developer')],
          forum: {
            requireTag: true,
            tags: [
              { name: 'Bug', emoji: '🐞' },
              { name: 'Crash', emoji: '💥' },
              { name: 'UI', emoji: '🎨' },
              { name: 'Performance', emoji: '⚡' },
              { name: 'Confirmed', emoji: '📌', moderated: true },
              { name: 'Fixed', emoji: '✅', moderated: true },
            ],
          },
        },
        {
          key: 'manager-suggestions',
          name: 'manager-suggestions',
          emoji: '💡',
          type: 'forum',
          topic:
            'One idea per post. Describe the problem it solves. Vote with the buttons on each post.\nHer öneri için ayrı gönderi aç ve çözdüğü sorunu anlat. Her gönderideki butonlarla oy ver.',
          overwrites: [STAFF_THREADS('developer')],
          forum: {
            requireTag: true,
            tags: [
              { name: 'Feature', emoji: '✨' },
              { name: 'Improvement', emoji: '📈' },
              { name: 'UI', emoji: '🎨' },
              { name: 'Planned', emoji: '🗓️', moderated: true },
              { name: 'Implemented', emoji: '✅', moderated: true },
            ],
          },
        },
      ],
    },
    {
      key: 'sod2-font-patch',
      name: 'SOD2 FONT PATCH',
      emoji: '🔤',
      overwrites: GATED,
      channels: [
        {
          key: 'font-info',
          name: 'font-info',
          emoji: 'ℹ️',
          type: 'text',
          topic: 'About SoD2 Font Patch',
          readOnly: true,
          writers: ['developer', 'administrator'],
          messages: [
            {
              key: 'font-intro',
              payload: payload(
                embed(
                  'SoD2 Font Patch',
                  'A free font patch for State of Decay 2 by the Survivor Forge team.\nSurvivor Forge ekibinin State of Decay 2 için hazırladığı ücretsiz yazı tipi yaması.\n\nSee the README on GitHub for details and installation.\nAyrıntılar ve kurulum için GitHub’daki README dosyasına bak.',
                  GOLD,
                  [
                    { name: 'Links · Bağlantılar', value: `GitHub: ${LINKS.fontGithub}` },
                    { name: 'Help · Yardım', value: 'Support: {#font-support}' },
                  ],
                ),
              ),
            },
          ],
        },
        { key: 'font-changelog', name: 'font-changelog', emoji: '📝', type: 'text', topic: 'SoD2 Font Patch release notes', readOnly: true, writers: ['developer', 'administrator'] },
        { key: 'font-discussion', name: 'font-discussion', emoji: '💭', type: 'text', topic: 'Talk about SoD2 Font Patch' },
        {
          key: 'font-support',
          name: 'font-support',
          emoji: '🆘',
          type: 'forum',
          topic: supportGuidelines('SoD2 Font Patch', 'SoD2 Font Patch'),
          overwrites: [STAFF_THREADS('developer')],
          forum: {
            requireTag: true,
            tags: [
              { name: 'Windows', emoji: '🪟' },
              { name: 'Linux', emoji: '🐧' },
              { name: 'Character Issue', emoji: '🔤' },
              { name: 'Installation', emoji: '📦' },
              { name: 'Solved', emoji: '✅', moderated: true },
            ],
          },
        },
      ],
    },
    {
      key: 'sod2-turkish-localization',
      name: 'SOD2 TURKISH LOCALIZATION',
      emoji: '🌍',
      overwrites: GATED,
      channels: [
        {
          key: 'translation-info',
          name: 'translation-info',
          emoji: 'ℹ️',
          type: 'text',
          topic: 'About the SoD2 Turkish Localization',
          readOnly: true,
          writers: ['translator', 'developer', 'administrator'],
          messages: [
            {
              key: 'translation-intro',
              payload: payload(
                embed(
                  'SoD2 Turkish Localization · Türkçe Yerelleştirme',
                  'A community Turkish translation for State of Decay 2.\nState of Decay 2 için topluluk tarafından hazırlanan Türkçe çeviri.\n\nRelease links will be announced in {#translation-changelog} once the project is published.\nYayın bağlantıları proje yayımlandığında {#translation-changelog} kanalında duyurulacak.',
                  GOLD,
                  [{ name: 'Feedback · Geri bildirim', value: 'Reports: {#translation-reports} · Discussion: {#translation-discussion}' }],
                ),
              ),
            },
          ],
        },
        { key: 'translation-changelog', name: 'translation-changelog', emoji: '📝', type: 'text', topic: 'Localization release notes', readOnly: true, writers: ['translator', 'developer', 'administrator'] },
        { key: 'translation-discussion', name: 'translation-discussion', emoji: '💭', type: 'text', topic: 'Çeviri sohbeti · Translation discussion' },
        {
          key: 'translation-reports',
          name: 'translation-reports',
          emoji: '📮',
          type: 'forum',
          topic:
            'Report translation problems: quote the in-game text, where it appears and your suggested fix.\nÇeviri sorunlarını bildir: oyundaki metni, nerede göründüğünü ve önerdiğin düzeltmeyi yaz.',
          overwrites: [STAFF_THREADS('translator'), STAFF_THREADS('developer')],
          forum: {
            requireTag: true,
            tags: [
              { name: 'Missing Translation', emoji: '❓' },
              { name: 'Typo', emoji: '✏️' },
              { name: 'Grammar', emoji: '📚' },
              { name: 'Context', emoji: '🧩' },
              { name: 'Fixed', emoji: '✅', moderated: true },
            ],
          },
        },
      ],
    },
    {
      key: 'development',
      name: 'DEVELOPMENT',
      emoji: '🛠️',
      overwrites: GATED,
      channels: [
        {
          key: 'development-status',
          name: 'development-status',
          emoji: '📊',
          type: 'text',
          topic: 'Project activity: issues, pull requests and status updates',
          readOnly: true,
          writers: ['developer', 'administrator'],
          messages: [
            {
              key: 'devstatus-intro',
              payload: payload(
                embed(
                  'Development status',
                  'Automatic updates from the project repositories (issues and pull requests) and status posts from the team appear here.\nProje depolarındaki issue ve pull request güncellemeleri ile ekibin durum paylaşımları burada yer alır.',
                  OLIVE,
                ),
              ),
            },
          ],
        },
        { key: 'roadmap', name: 'roadmap', emoji: '🗺️', type: 'text', topic: 'What the team plans next · Yol haritası', readOnly: true, writers: ['developer', 'administrator'] },
        {
          key: 'beta-testing',
          name: 'beta-testing',
          emoji: '🧪',
          type: 'text',
          topic: 'Pre-release builds and testing feedback (Beta Testers only)',
          private: true,
          viewers: ['beta-tester', 'developer', 'administrator', 'moderator'],
          messages: [
            {
              key: 'beta-guidelines',
              payload: payload(
                embed(
                  'Beta testing guidelines',
                  '• Do not share pre-release builds outside this channel.\n• Report one problem per message with steps and logs.\n• Pre-releases can break things — back up your saves.\n\n• Ön sürümleri bu kanal dışında paylaşma.\n• Her sorunu adımlar ve loglarla ayrı bildir.\n• Ön sürümler sorun çıkarabilir — kayıtlarını yedekle.',
                  OLIVE,
                ),
              ),
            },
          ],
        },
        {
          key: 'open-source',
          name: 'open-source',
          emoji: '🌐',
          type: 'text',
          topic: 'Source code, contributions and open-source talk',
          messages: [
            {
              key: 'open-source-intro',
              payload: payload(
                embed('Source code · Kaynak kod', 'Survivor Forge projects on GitHub. Issues and pull requests are welcome.\nGitHub’daki Survivor Forge projeleri. Issue ve pull request’lere açığız.', GOLD, [
                  { name: 'SoD2 Mod Manager', value: LINKS.managerGithub },
                  { name: 'SoD2 Font Patch', value: LINKS.fontGithub },
                ]),
              ),
            },
          ],
        },
      ],
    },
    {
      key: 'voice',
      name: 'VOICE CHANNELS',
      emoji: '🔊',
      overwrites: GATED,
      channels: [
        { key: 'voice-general', name: 'General', emoji: '🔊', type: 'voice' },
        { key: 'voice-turkish', name: 'Turkish', emoji: '🇹🇷', type: 'voice' },
        { key: 'voice-gaming', name: 'Gaming', emoji: '🎮', type: 'voice' },
      ],
    },
    {
      key: 'staff',
      name: 'STAFF',
      emoji: '🛡️',
      private: true,
      viewers: ['administrator', 'moderator'],
      channels: [
        {
          key: 'staff-chat',
          name: 'staff-chat',
          emoji: '🗨️',
          type: 'text',
          topic: 'Staff discussion',
          messages: [
            {
              key: 'staff-quickstart',
              payload: payload(
                embed(
                  'Staff quick reference',
                  'Dashboard: {dashboard}\n\n**Moderation:** `/warn`, `/timeout`, `/kick`, `/ban`, `/purge`, `/case`, `/history`\n**Security:** alerts arrive in {#moderation-logs}; lockdown and incidents are in the dashboard.\n**Tickets:** handled in the Tickets category; transcripts are saved automatically.\n\nEvery action is logged with moderator, target, reason and time.',
                  GOLD,
                ),
              ),
            },
          ],
        },
        { key: 'moderation-logs', name: 'moderation-logs', emoji: '📋', type: 'text', topic: 'Automatic moderation and security logs', readOnly: true, writers: [] },
        { key: 'internal-planning', name: 'internal-planning', emoji: '🗂️', type: 'text', topic: 'Internal planning' },
        { key: 'staff-voice', name: 'Staff Voice', emoji: '🔒', type: 'voice' },
      ],
    },
  ],
  automod: [
    { key: 'spam', name: 'Forge Sentinel · Spam filter', trigger: 'spam', actions: ['block'] },
    {
      key: 'mention-spam',
      name: 'Forge Sentinel · Mention spam',
      trigger: 'mention_spam',
      mentionLimit: 8,
      raidProtection: true,
      actions: ['block', 'alert', 'timeout'],
      timeoutSeconds: 600,
      alertChannel: 'moderation-logs',
      exemptRoles: ['administrator', 'moderator'],
    },
    {
      key: 'slurs',
      name: 'Forge Sentinel · Slurs',
      trigger: 'keyword_preset',
      presets: ['slurs'],
      actions: ['block', 'alert'],
      alertChannel: 'moderation-logs',
      exemptChannels: ['staff-chat', 'internal-planning'],
    },
  ],
  onboarding: {
    enabled: true,
    mode: 'default',
    defaultChannels: ['welcome', 'rules', 'announcements', 'official-links', 'faq', 'general', 'screenshots', 'gaming', 'off-topic', 'manager-discussion', 'font-discussion', 'translation-discussion'],
    prompts: [
      {
        key: 'language',
        title: 'Which languages do you speak? · Hangi dilleri konuşuyorsun?',
        required: true,
        options: [
          { key: 'english', title: 'English', emoji: '🇬🇧', roles: ['english'] },
          { key: 'turkce', title: 'Türkçe', emoji: '🇹🇷', roles: ['turkce'], channels: ['turkish'] },
        ],
      },
      {
        key: 'projects',
        title: 'Which projects do you follow? · Hangi projeleri takip ediyorsun?',
        options: [
          { key: 'manager', title: 'SoD2 Mod Manager', emoji: '🧰', roles: ['sod2-mod-manager'] },
          { key: 'font', title: 'SoD2 Font Patch', emoji: '🔤', roles: ['sod2-font-patch'] },
          { key: 'localization', title: 'SoD2 Turkish Localization', emoji: '🌍', roles: ['sod2-turkish-localization'] },
        ],
      },
      {
        key: 'notifications',
        title: 'Release notifications? · Sürüm bildirimleri?',
        options: [{ key: 'releases', title: 'Notify me about releases · Bildir', emoji: '🔔', roles: ['release-notifications'] }],
      },
    ],
  },
  welcomeScreen: {
    description: 'Built by Survivors, for Survivors. Free tools, mods and translations for State of Decay 2.',
    channels: [
      { channel: 'rules', description: 'Read the rules', emoji: '📜' },
      { channel: 'official-links', description: 'Official downloads', emoji: '🔗' },
      { channel: 'manager-support', description: 'Mod Manager help', emoji: '🆘' },
      { channel: 'announcements', description: 'News and releases', emoji: '📢' },
      { channel: 'general', description: 'Chat with the community', emoji: '💬' },
    ],
  },
  rolePanels: [
    {
      key: 'self-roles',
      name: 'Languages, projects & notifications',
      channel: 'welcome',
      title: 'Pick your roles · Rollerini seç',
      description:
        'Choose your languages, the projects you follow and whether you want release pings. Click again to remove a role.\nDillerini, takip ettiğin projeleri ve sürüm bildirimlerini seç. Kaldırmak için tekrar tıkla.',
      buttons: [
        { role: 'english', label: 'English', emoji: '🇬🇧' },
        { role: 'turkce', label: 'Türkçe', emoji: '🇹🇷' },
        { role: 'release-notifications', label: 'Release Notifications', emoji: '🔔', style: 'primary' },
      ],
      select: {
        placeholder: 'Projects you follow · Takip ettiğin projeler',
        minValues: 0,
        maxValues: 3,
        options: [
          { role: 'sod2-mod-manager', label: 'SoD2 Mod Manager', emoji: '🧰' },
          { role: 'sod2-font-patch', label: 'SoD2 Font Patch', emoji: '🔤' },
          { role: 'sod2-turkish-localization', label: 'SoD2 Turkish Localization', emoji: '🌍' },
        ],
      },
    },
  ],
  ticketPanels: [
    {
      key: 'support',
      name: 'Private support',
      channel: 'faq',
      title: 'Private support · Özel destek',
      description:
        'For public questions use the support forums. For private matters (reports, account issues) open a ticket below.\nGenel sorular için destek forumlarını kullan. Özel konular (şikâyet, hesap sorunları) için aşağıdan destek talebi aç.',
      style: 'buttons',
      categories: ['mod-manager', 'font-patch', 'translation', 'report', 'other'],
    },
  ],
  modules: {
    general: { locale: 'en', timezone: 'Europe/Istanbul' },
    logging: {
      modLogChannelId: '$channel:moderation-logs',
      securityLogChannelId: '$channel:moderation-logs',
      memberLogChannelId: '$channel:moderation-logs',
      serverLogChannelId: '$channel:moderation-logs',
      roleLogChannelId: '$channel:moderation-logs',
    },
    welcome: {
      enabled: true,
      channelId: '$channel:general',
      rulesChannelId: '$channel:rules',
      templates: [
        {
          id: 'default',
          name: 'Survivor Forge',
          message: {
            content: '{user}',
            embeds: [
              {
                title: 'Welcome to Survivor Forge! · Hoş geldin!',
                description: 'Read {server.rules} and verify to unlock the server.\n{server.rules} kanalını okuyup doğrulamayı tamamlayarak sunucuya erişebilirsin.',
                color: GOLD,
                imageUrl: 'attachment://welcome.png',
                fields: [],
              },
            ],
            rows: [],
          },
          card: { title: 'Welcome, {user.displayName}!', subtitle: 'Survivor #{server.memberCount} · Built by Survivors, for Survivors.' },
        },
      ],
    },
    roles: {
      autoRoles: { humans: [], bots: ['$role:bot'], waitForVerification: true },
      groups: [
        { id: 'languages', name: 'Languages', roleIds: ['$role:english', '$role:turkce'] },
        { id: 'projects', name: 'Projects', roleIds: ['$role:sod2-mod-manager', '$role:sod2-font-patch', '$role:sod2-turkish-localization'] },
        { id: 'notifications', name: 'Notifications', roleIds: ['$role:release-notifications'] },
      ],
    },
    verification: {
      enabled: true,
      mode: 'all',
      channelId: '$channel:rules',
      unverifiedRoleId: '$role:unverified',
      quarantineRoleId: '$role:quarantine',
      verifiedRoleIds: ['$role:community-member'],
      panel: {
        content: '',
        embeds: [
          {
            title: 'Verification · Doğrulama',
            description:
              'Press **Verify** to confirm you have read and accept the rules above.\nYukarıdaki kuralları okuyup kabul ettiğini onaylamak için **Verify** butonuna bas.',
            color: OLIVE,
            fields: [],
          },
        ],
        rows: [],
      },
    },
    moderation: {
      dmOnAction: true,
      warnEscalation: [
        { warnings: 3, action: 'timeout', durationMinutes: 60 },
        { warnings: 5, action: 'timeout', durationMinutes: 1440 },
      ],
      appeals: { enabled: true, notifyChannelId: '$channel:moderation-logs' },
    },
    antiraid: { enabled: true, observeOnly: false, alertChannelId: '$channel:moderation-logs', alertRoleIds: ['$role:moderator'] },
    antinuke: { enabled: true, founderRoleId: '$role:founder', alertChannelId: '$channel:moderation-logs', alertRoleIds: ['$role:administrator'] },
    antiscam: { enabled: true, notifyChannelId: '$channel:moderation-logs', exemptRoleIds: ['$role:administrator', '$role:moderator'] },
    automod: {
      enabled: true,
      exemptRoleIds: ['$role:administrator', '$role:moderator'],
      exemptChannelIds: ['$channel:staff-chat', '$channel:internal-planning'],
    },
    lockdown: {
      notifyRoleIds: ['$role:moderator', '$role:administrator'],
      excludedChannelIds: ['$channel:staff-chat', '$channel:moderation-logs', '$channel:internal-planning'],
    },
    tickets: {
      enabled: true,
      transcriptChannelId: '$channel:moderation-logs',
      logChannelId: '$channel:moderation-logs',
      categories: [
        {
          key: 'mod-manager',
          name: 'SoD2 Mod Manager help',
          emoji: '🧰',
          description: 'Private help with the Mod Manager',
          staffRoleIds: ['$role:developer', '$role:moderator'],
          questions: [
            { id: 'os', label: 'Operating system and version', style: 'short', required: true, maxLength: 100 },
            { id: 'version', label: 'Mod Manager version', style: 'short', required: true, maxLength: 50 },
            { id: 'problem', label: 'What happened?', style: 'paragraph', required: true, maxLength: 2000 },
          ],
        },
        {
          key: 'font-patch',
          name: 'SoD2 Font Patch help',
          emoji: '🔤',
          description: 'Private help with the Font Patch',
          staffRoleIds: ['$role:developer', '$role:moderator'],
          questions: [
            { id: 'os', label: 'Operating system and version', style: 'short', required: true, maxLength: 100 },
            { id: 'version', label: 'Font Patch version', style: 'short', required: true, maxLength: 50 },
            { id: 'problem', label: 'What happened?', style: 'paragraph', required: true, maxLength: 2000 },
          ],
        },
        {
          key: 'translation',
          name: 'Localization feedback',
          emoji: '🌍',
          description: 'Private feedback for the translators',
          staffRoleIds: ['$role:translator', '$role:developer'],
          questions: [{ id: 'details', label: 'Your feedback', style: 'paragraph', required: true, maxLength: 2000 }],
        },
        {
          key: 'report',
          name: 'Report a member',
          emoji: '🚩',
          description: 'Report rule violations privately',
          staffRoleIds: ['$role:moderator', '$role:administrator'],
          questions: [
            { id: 'member', label: 'Member (name or ID)', style: 'short', required: true, maxLength: 100 },
            { id: 'what', label: 'What happened?', style: 'paragraph', required: true, maxLength: 2000 },
            { id: 'evidence', label: 'Evidence links (optional)', style: 'paragraph', required: false, maxLength: 1000 },
          ],
        },
        {
          key: 'other',
          name: 'Something else',
          emoji: '✉️',
          description: 'Anything that needs staff privately',
          staffRoleIds: ['$role:moderator'],
          questions: [{ id: 'details', label: 'How can we help?', style: 'paragraph', required: true, maxLength: 2000 }],
        },
      ],
    },
    suggestions: {
      enabled: true,
      channelId: '$channel:manager-suggestions',
      watchedForumIds: ['$channel:manager-suggestions'],
      forumTagMap: { planned: 'Planned', implemented: 'Implemented' },
    },
    leveling: {
      enabled: true,
      levelUp: { mode: 'current' },
      noXpChannelIds: ['$channel:staff-chat', '$channel:internal-planning'],
    },
    events: { announceChannelId: '$channel:announcements' },
  },
  accessPolicy: [
    { role: 'administrator', preset: 'administrator' },
    { role: 'developer', preset: 'developer' },
    { role: 'moderator', preset: 'moderator' },
  ],
  integrations: [
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2ModManager', channel: 'manager-changelog', events: ['release'], mentionRole: 'release-notifications' },
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2ModManager', channel: 'beta-testing', events: ['prerelease'] },
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2ModManager', channel: 'development-status', events: ['issues', 'pull_requests'] },
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2FontPatch', channel: 'font-changelog', events: ['release'], mentionRole: 'release-notifications' },
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2FontPatch', channel: 'beta-testing', events: ['prerelease'] },
    { type: 'github', repo: 'yusuf-toktas/StateOfDecay2FontPatch', channel: 'development-status', events: ['issues', 'pull_requests'] },
  ],
  manualSteps: [
    {
      id: 'bot-role-position',
      title: 'Move the Forge Sentinel role to the top',
      description:
        'Server Settings → Roles: drag the Forge Sentinel role above every other role. The bot can only create, edit and assign roles below its own highest role, and can only protect the server against members below it.',
    },
    {
      id: 'community',
      title: 'Enable Community (one-time)',
      description:
        'Turning on the Community feature needs the Administrator permission. Either enable it yourself in Server Settings → Enable Community (choose #rules and #staff-chat), or grant the bot Administrator temporarily, run the builder, then remove it.',
    },
    {
      id: 'mfa',
      title: 'Require 2FA for moderation',
      description: 'Server Settings → Safety Setup → enable "Require 2FA for moderator actions". Only the owner can change this; bots cannot.',
    },
    {
      id: 'rules-screening',
      title: 'Optional: Discord rules screening',
      description:
        'Server Settings → Safety Setup → DM and spam protection → members must accept rules. Discord does not let bots configure this. Forge Sentinel verification works with or without it.',
    },
    {
      id: 'icon',
      title: 'Upload the server icon and banner',
      description: 'Server Settings → Server Profile. Use the Survivor Forge artwork; brand colours are gold #D4A853, olive green #8FB573 and dark #181B16.',
    },
    {
      id: 'review-onboarding',
      title: 'Review onboarding',
      description: 'Server Settings → Onboarding: check the questions, default channels and preview the flow as a new member.',
    },
  ],
};
