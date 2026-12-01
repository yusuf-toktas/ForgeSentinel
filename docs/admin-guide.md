# Administrator guide

For server owners and administrators who configure Forge Sentinel through the dashboard.

## Who can do what

**Founder**: the server owner always has every permission, including the owner-level ones:
- managing dashboard access and backups;
- restores;
- critical security settings;
- builder deletions;
- system and privacy settings.

**Roles & permissions → Dashboard access** binds Discord roles to presets:

| Preset | Gives |
|---|---|
| Administrator | Everything except owner-level permissions |
| Developer | Embeds, scheduled messages, integrations, suggestions, ticket and community viewing |
| Moderator | Members, moderation actions, appeals, tickets, incidents, audit log, security viewing |
| Custom | Exactly the permissions you tick |

You can add extra permissions to a preset, grant permissions to individual members by user ID, and decide whether members with Discord's Administrator or Ban/Kick/Timeout permissions automatically get the Administrator or Moderator preset (both on by default).

Dashboard permissions never override Discord. To ban someone through Forge Sentinel, a moderator also needs Discord's Ban Members permission and a higher role than the target.

## Settings that are saved with history

Every module page saves through a sticky bar:
- **Save changes** asks the server to validate the settings and shows field errors.
- **Discard changes** reverts your edits.
- **History** lists earlier versions; load one, review it and save it to restore.

If someone else saved in the meantime, you are told and your edits are kept.

## Main areas

- **Overview**: what needs attention right now (lockdown, open incidents, missing bot permissions, protections off or in observe mode, failed jobs, old backups, waiting appeals, reviews and tickets).
- **Security**: see [security-guide.md](security-guide.md).
- **Moderation**: cases with evidence, warnings and escalation steps, bans, appeals (settings in the Appeals tab), moderator statistics, audit log.
- **Community**: welcome and goodbye (message, image card with live preview, DM, goodbye), role selection (panels, automatic roles, role groups), verification, tickets (categories with staff roles and questions, panels, transcripts), levels and XP (rewards, seasons, birthdays, polls), giveaways, events, suggestions.
- **Automation**: embed builder (save templates, post, edit posted messages), custom commands, scheduled messages (cron with presets), automation builder (trigger → conditions → actions, dry run, run history), GitHub integrations.
- **Management**: analytics and CSV export, backup and restore, system health, settings:
  - language of public notices and the time zone;
  - log channels: moderation, security, members, server changes, role changes, and edited or deleted messages (off by default);
  - data retention;
  - your sessions.

## Log channels

Settings → Logging. Use private staff channels.

- **Moderation and security**: every action, case and incident.
- **Members**: joins (with account age) and leaves (with the roles they had).
- **Server changes**: channels created, changed and deleted, permission overwrites, webhooks and server settings, with the account that made the change from Discord's audit log.
- **Role changes**: roles created, changed and deleted, and member role changes made by people. Roles given by panels and automatic roles are logged separately when "Log role changes made by panels" is on.
- **Messages** (off by default; contains message text): edits with before and after, deletions with the text if the bot still had the message in its recent-message cache, and bulk deletions.

Changes made by Forge Sentinel itself (builds, lockdowns) are not repeated in the server and role logs; they are in the audit log, the build history and the security log.

## Sensitive actions

These need a Discord sign-in from the last 10 minutes; the dashboard asks you to confirm and brings you back:
- changing the access policy, anti-nuke, privacy or backup settings;
- restores and builder deletions;
- bans and kicks from an incident;
- resetting XP, and deleting a member's data.

## Privacy

Settings → Privacy sets retention periods and has **Delete a member's data**. See [PRIVACY.md](../PRIVACY.md).
