# Security configuration

All protections share three rules:

1. **Observe mode first.** They record and alert without acting, so you can tune thresholds safely.
2. **Reversible actions.** Quarantine keeps a snapshot of roles, lockdown keeps the exact permissions, and timeouts expire.
3. **No automatic bans by default.** Bans of a raid wave are a staff decision, confirmed with a fresh Discord sign-in.

Every detection creates an **incident** (Security → Security incidents) with the signals, the members involved and every action taken.

## Watch level and anti-raid

The detector looks at joins inside a window (default 30 s): how many, how young the accounts are, default avatars, look-alike names and whether most came through one invite.

| Level | Default trigger | Default response |
|---|---|---|
| Normal | | none |
| Elevated | 8 joins in 30 s, weighted by signals | new members go to verification |
| High | 20 joins in 30 s | new members are quarantined, invites paused |

The level drops after 15 calm minutes. Staff can set it by hand in the Security center.

Tune it under Security → Anti-raid: window, join counts, what counts as a young account, the response per level, pausing invites, starting a lockdown at high, and the alert channel and roles. The live view shows the last 50 joins with the signals the detector saw.

## Anti-nuke

Anti-nuke reads Discord's audit log events and counts actions per account within a time window. Default limits:
- channel deletions: 3 in 30 s;
- role deletions: 3 in 30 s;
- bans: 5 in 60 s;
- dangerous permission changes: 2 in 60 s.

The full list is in Security → Anti-nuke. When an account exceeds a limit, the default response is **remove their roles**. It can also be set to alert only, quarantine, kick or ban.

**Also**
- Grants of dangerous permissions (Administrator, Manage Server, Ban, and similar) by untrusted members are reverted.
- Bots added by untrusted members trigger an alert or are kicked.
- The Founder role is taken back from anyone except the server owner.

**Limits of what any bot can do**
- Anti-nuke can only act on accounts below the bot's role (Security center → Bot reach).
- It cannot undo deletions: Discord does not restore deleted channels. Use Backup & restore to recreate structure.

Changing anti-nuke settings needs the critical security permission and a fresh sign-in.

## Anti-scam

Links in messages are checked **without opening them**:
- known phishing domains from the configured feeds;
- your block and allow lists;
- look-alikes of protected sites (`disc0rd-gift.com`), brand bait in subdomains, internationalized look-alike characters, raw IP links;
- URL shorteners.

The default response deletes the message and times the sender out for 60 minutes. Several hits for one domain within 10 minutes open a "scam campaign" incident.

Use **Test a message** on the Anti-scam page to see the verdict for any text. Protected sites, allow and block lists, exempt roles and channels are configurable.

## AutoMod

- **Filters**: flood (6 messages in 5 s), repeated messages, capital letters, emoji, mass mentions and `@everyone`, invites (own server only by default), links (off by default) and word lists (whole words or substrings).
- **Strikes**: each rule break is a strike. Default punishments: a 10-minute timeout at 3 strikes and a 60-minute timeout at 5, within a 60-minute window.
- **Discord's native AutoMod**: the word list, spam and mention-spam filters and Discord's preset lists can be mirrored into native rules with **Sync to Discord**. These keep working even while the bot is offline.

## Lockdown

Lockdown denies Send Messages (and similar) for `@everyone` in every public channel or in selected ones.

- The exact previous overwrites are saved, and the bot only denies permissions it holds itself.
- Optional extras: pause invites, pause member DMs, raise the verification level, post a notice, end automatically after a set time.
- **Lifting** restores the saved permissions. Channels someone changed during the lockdown are left as they are and listed, so manual fixes are not overwritten.

## Verification and quarantine

Verification gives new members an Unverified role until they press **Verify**. Suspicious accounts (several risk signals) get an extra text question in a pop-up or a staff review.

Quarantine replaces all of a member's roles with the Quarantine role, which should see no channels, and restores them on release. Roles with dangerous permissions are only restored by someone with the critical security permission.

## Recommended rollout

1. Run the server builder, which sets up Unverified, Quarantine, logs and verification.
2. Keep anti-raid and anti-nuke in observe mode for a few days; review incidents.
3. Check **Bot reach** and move the bot role if staff accounts should be covered.
4. Switch to protective mode and set alert channels and roles.
5. Schedule database backups ([backup-restore.md](backup-restore.md)).
