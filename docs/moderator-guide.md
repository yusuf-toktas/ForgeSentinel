# Moderator guide

Forge Sentinel records every moderation action as a **case** with the moderator, member, reason and time. Actions taken in Discord with slash commands and in the dashboard end up in the same place.

## Slash commands

| Command | What it does |
|---|---|
| `/warn` | Warn a member; escalation steps set by administrators (for example a timeout at 3 warnings) run automatically |
| `/warnings` | Show a member's active warnings |
| `/unwarn` | Remove a warning (it stops counting towards escalation) |
| `/timeout`, `/untimeout` | Time out a member (up to 28 days) or remove the timeout |
| `/kick` | Kick a member |
| `/ban`, `/unban` | Ban (optionally for a set time; the unban is automatic and survives restarts) or lift a ban |
| `/note` | Add a private note only staff can see |
| `/history` | A member's punishment history |
| `/case` | View or edit the reason of a case |
| `/nick` | Change or reset a nickname |
| `/role` | Add or remove a role, optionally for a set time |
| `/purge` | Delete recent messages (up to 100; filter by member, text or bots) |
| `/slowmode` | Set slowmode for a channel |
| `/lock`, `/unlock` | Lock or unlock one channel |
| `/modstats` | Moderator statistics |
| `/ticket close`, `claim`, `add`, `remove` | Manage the current support ticket |
| `/suggestion` | Update a suggestion's status |

Durations accept `30m`, `2h`, `7d` or combinations like `2h30m`.

You can only act on members below your highest role, and only with permissions you have in Discord. Forge Sentinel checks both.

## Dashboard

- **Members**: search by name or ID. A member's page shows account age, roles, risk signals, case history, level and verification status, with buttons to warn, time out, kick, ban, note or quarantine.
- **Cases**: filter by type, status or member. A case page shows details and evidence. Attach screenshots (PNG, JPEG, GIF, WEBP), PDFs or text files up to 8 MB, or links. Evidence is visible to staff only.
- **Warnings** and **Bans**: active warnings and the current ban list with quick unban.
- **Appeals**: banned members appeal through a link in their ban message. Read their answers, add a note and accept (unbans them) or reject.
- **Security incidents**: review what the protections detected:
  - acknowledge, resolve or mark as a false alarm;
  - act on the members of a raid in bulk: send to verification, quarantine, release, kick, or ban (bans and kicks ask you to confirm with Discord).
- **Tickets**: tickets of the categories you support; claim, set priority, add members, close with a reason, read transcripts.

## Good practice

- Always give a reason; members see it in their DM if DMs are enabled.
- Use notes for context that should not reach the member.
- Prefer timeouts and quarantine during raids: they are reversible.
- Escalate to an administrator for anything involving staff accounts or permissions.
