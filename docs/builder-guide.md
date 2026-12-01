# Server builder guide

The server builder creates or updates a Discord server from a template: categories, channels, topics, permission overwrites, roles (colors, hoisting, permissions), forum tags, pinned messages and panels, onboarding, the welcome screen, AutoMod rules, module settings, the access policy and GitHub integrations.

## How it decides what to do

1. **It reads the server** and matches template items to existing ones: first by remembered bindings from earlier runs, then by normalized name ("📜・rules" matches "rules").
2. **It plans** a list of steps, each marked as create, update, matched-as-is or delete, with the exact field changes.
3. **You review the preview** and untick anything you do not want.
4. **It applies** the selected steps in dependency order:
   - a configuration backup is taken first;
   - Discord rate limits are respected;
   - each result is saved, so an interrupted build continues cleanly when run again.

Running a template again only fills the gaps: nothing is duplicated.

## Options

| Option | Default | Effect |
|---|---|---|
| Update matching channels and roles | on | Topics, permissions, colors and positions follow the template |
| Rename matches to the template names | off | Off keeps your current names |
| Update messages the builder posted before | off | Rules, FAQ and panels are edited in place |
| Set up modules from the template | on | Welcome, verification, tickets, logs and access policy, only where not configured yet |
| Overwrite existing module settings | off | Replaces settings you changed since the last build |
| Server settings | on | Verification level, notifications, system channels |
| Onboarding and welcome screen | on | Needs a Community server |
| Discord AutoMod rules | on | Creates or updates the template's native rules |

**Deletions are opt-in.** Under *Delete channels and roles that are not in the template* you can tick specific items. Deleting needs the `builder.destructive` permission, typing DELETE and a fresh Discord sign-in. Deleted channels lose their messages for good.

## The Survivor Forge template

**Roles (17)**
- Staff: Founder, Administrator, Developer, Moderator.
- Community: Contributor, Translator, Beta Tester, Bot, Community Member.
- Interests: SoD2 Mod Manager, SoD2 Font Patch, SoD2 Turkish Localization, Release Notifications.
- Language: English, Türkçe.
- System: Unverified, Quarantine.

Staff roles use the least power they need: the Administrator role does not get Discord's Administrator permission, Developer has no moderation powers, and Founder adds no extra permissions.

**Channels (35 in 8 categories)**

| Category | Channels |
|---|---|
| INFORMATION | welcome, rules, announcements (announcement), official-links, faq (read-only) |
| COMMUNITY | general, turkish, screenshots, gaming, off-topic |
| SOD2 MOD MANAGER | manager-info, manager-changelog, manager-discussion, manager-support, manager-bugs, manager-suggestions (forums) |
| SOD2 FONT PATCH | font-info, font-changelog, font-discussion, font-support (forum) |
| SOD2 TURKISH LOCALIZATION | translation-info, translation-changelog, translation-discussion, translation-reports (forum) |
| DEVELOPMENT | development-status, roadmap, beta-testing (private), open-source |
| VOICE CHANNELS | General, Turkish, Gaming |
| STAFF (private) | staff-chat, moderation-logs, internal-planning, Staff Voice |

**Also included**
- Forum tags (status tags only staff can set).
- Bilingual welcome, rules, FAQ, links and project introductions.
- Onboarding with interest and language questions.
- A role panel in #welcome and a ticket panel in #faq with five categories.
- AutoMod rules for spam, mention spam and slurs.
- Module settings: welcome, verification and logs.
- Access policy bindings and six GitHub integrations for the two projects.

**Do these yourself in Discord** (listed in the build result):
1. Move the Forge Sentinel role to the top of the bot-manageable roles.
2. Enable Community if the builder could not.
3. Require 2FA for moderation.
4. Optionally set up rules screening.
5. Upload the server icon and banner.
6. Review onboarding.

## Import and export

- **Export this server** downloads the current structure as a template (JSON), useful as a starting point or as a record.
- **Import template** checks a JSON template against the template rules (names, limits, references) and shows every problem before saving it.

## After a build

The result dialog lists failed steps with the reason and the manual steps. Fix the cause (usually the bot's role position or a missing permission) and run the template again; finished steps are not repeated. Every build is listed under **Build history**, and the backup taken before it is under **Backup & restore**.
