# Privacy

Forge Sentinel is self-hosted: **all data stays in your own PostgreSQL database and data folder**. The software sends nothing to its authors and has no telemetry or analytics service.

This page describes what the software stores so server owners can write their own privacy notice. The server owner who runs Forge Sentinel is responsible for their community's data.

## Signing in to the dashboard

Discord OAuth with the `identify` scope only, so Forge Sentinel learns your user ID, username, display name and avatar. It never receives your email address, your server list or your messages. The Discord access token is revoked right after sign-in.

A session record stores your user ID, the hash of the session token, your IP address and browser user agent (shown to you under Settings → Sessions), and timestamps. Sessions expire after 24 hours of inactivity or 7 days at most (configurable).

## What is stored per Discord server

| Data | Why | Kept |
|---|---|---|
| Module settings and their revision history | Configuration | Until changed or deleted |
| Moderation cases (member ID and name, moderator, reason, duration) and evidence files | Moderation record | Forever by default (configurable) |
| Ticket records, form answers and HTML transcripts (message text) | Support | Transcripts 180 days by default |
| Ban appeals (answers, decision) | Appeals | Until the member's data is deleted |
| Security incidents (involved member IDs, actions) | Security review | 365 days |
| Verification records (risk score and reasons) | Verification | 90 days |
| Daily activity counts per member (number of messages, voice minutes), never message text | Analytics and levels | 90 days; can be turned off |
| XP and levels, season results, birthdays (day and month only) | Community features | Until reset or deleted |
| Suggestions (text, author) and votes | Suggestions | Not deleted automatically; votes are removed with a member's data |
| Audit log of dashboard and bot actions | Accountability | 365 days |
| Server-wide daily counters (joins, messages per channel, actions) | Analytics | Not tied to a person |

Message text is not stored in the database except in ticket transcripts, suggestions and appeals. **Edited and deleted message logs** are off by default. When enabled, they are posted only to the Discord channel you choose and not stored by Forge Sentinel.

Retention periods are set under **Settings → Privacy**. Old records are removed automatically once a day.

## Deleting a member's data

**Settings → Privacy → Delete a member's data** removes XP, activity counts, birthday, suggestion votes, verification history and appeals for one member in that server. Moderation cases are kept unless you choose to delete them too. The action is recorded in the audit log.

## Outbound connections

The server connects only to:
- Discord's API, gateway and CDN.
- GitHub's API, if you add GitHub integrations.
- The phishing-domain list URLs set by the host (`SCAM_FEED_URLS`).
- Cloudflare, if you put it in front.

Links posted in your server are never opened. Images in embed previews load in the staff member's own browser.

## Backups

Configuration backups (Backup & restore) contain your server structure and module settings. Host database dumps (`deploy/backup.sh`) contain everything above. Store them encrypted, for example in your Restic repository.
