# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - unreleased (release candidate)

First complete version. Verified with automated tests against a simulated Discord and real PostgreSQL 18; not yet run against the real Discord API (see `docs/MANUAL_ACCEPTANCE.md`).

### Added
- Bot, API, scheduler and dashboard in one Node.js 24 process; PostgreSQL as the only other service.
- Server builder with preview, idempotent re-runs, opt-in deletions, a backup before every build, and the bilingual Survivor Forge template (8 categories, 35 channels, 17 roles).
- Security: anti-raid (watch levels, verification or quarantine, never automatic bans), anti-nuke (audit log based), anti-scam (offline link analysis), AutoMod with native rule sync, lockdown with exact restore, incidents with bulk actions, observe mode.
- Moderation: all common actions, temporary bans and roles, cases with evidence, warning escalation, ban appeals with a public page, moderator statistics, audit log.
- Community: welcome and goodbye with image cards, role panels limited to safe roles, verification with an accessible challenge, tickets with transcripts, suggestions, levels and seasons, birthdays, polls, giveaways, scheduled events.
- Automation: embed builder, custom commands, scheduled messages, automation builder with dry runs, GitHub integration (signed webhooks and polling).
- Management: analytics with CSV export, configuration backups with verify and selective restore, system health, settings history, data retention and member data deletion.
- Log channels for members, messages (edits and deletions, off by default), server changes and role changes, with the responsible account from Discord's audit log.
- Dashboard in English and Turkish with light and dark themes, a command palette, live updates and phone layouts; axe-checked for WCAG 2.1 AA.
- Docker image (non-root, read-only, no capabilities), Compose stack, host backup, verify, restore and update scripts with a systemd timer, GitHub Actions CI with PostgreSQL, Playwright, audit and SBOM.

### Fixed during verification
- Deleting a member's data no longer removes their suggestion votes in other servers.
- A double click could open two tickets despite the per-member limit.
- The server failed to start when the dashboard build was present (duplicate 404 handler and static routes).
- The global rate limit also applied to static files, which could break page loads.
- Welcome and rank cards rendered without text in slim Linux containers (fonts were not found).
- Removed three settings that had no effect (default embed colour, staff alert roles, rules-acceptance switch).
- WCAG contrast of secondary text, warnings and errors in both themes; accessible names on the server switcher, language button and role filters; phone-width overflow.
