# Manual acceptance checklist (first live run)

Everything has been tested automatically against a simulated Discord. This checklist covers what only the real Discord API can confirm. Run it on a **test server first**, not on the live community server. Tick each item and note anything unexpected.

## Setup

- [ ] Developer Portal configured as in [discord-setup.md](discord-setup.md): intents enabled, redirect URI set, Public Bot off.
- [ ] Stack running and healthy (`docker compose ps`); `https://forge.yusuftoktas.com.tr/healthz` shows `"discord":"ready"`.
- [ ] Sign in works through Cloudflare. The consent screen lists only "Access your username, avatar, and banner" (`identify`).
- [ ] **Add the bot to a server** installs it with the listed permissions and without Administrator.
- [ ] Slash commands appear in the server. Built-in commands are registered globally on start, only when their definitions changed; custom commands are registered per server. Descriptions show in Turkish for a Turkish Discord client.

## Server builder (test server)

- [ ] Preview of Survivor Forge on an empty test server: 17 roles, 8 categories, 35 channels.
- [ ] Apply. Note the duration and any failed steps. Rate-limit pauses are expected.
- [ ] Check in Discord:
  - read-only info channels and private staff channels;
  - beta-testing visible only to Beta Tester, Developer, Administrator and Moderator;
  - forum tags, with status tags moderated;
  - the announcement channel;
  - onboarding and the welcome screen (needs Community).
- [ ] Run the template a second time: nothing is duplicated; the preview shows only "matched".
- [ ] Do the manual steps from the build result (role position, 2FA requirement, icon).

## Members and verification

- [ ] A second account joins: it gets the Unverified role, sees only the verification channel, and is greeted in #general with a card (check the card shows text).
- [ ] Pressing **Verify** removes Unverified and gives the verified roles.
- [ ] Role panel in #welcome: buttons and menus toggle only safe roles.

## Moderation

- [ ] `/warn`, `/timeout 10m`, `/kick` on the test account; DM received if enabled; cases appear in the dashboard and in #moderation-logs.
- [ ] `/ban` with `duration: 5m`: the unban happens automatically, also after `docker compose restart app` in between.
- [ ] Appeal: the banned account opens the link from its DM, submits the form, and staff accept it in the dashboard, which unbans it.
- [ ] A moderator cannot act on an administrator (role hierarchy) and cannot open owner-level pages.

## Security (test server only)

- [ ] Anti-raid in observe mode: about 10 test joins in 30 s raise the watch level and open an incident without actions.
- [ ] Anti-scam: posting `https://dlscord-gift.com/x` from the test account deletes it and times out the sender (with default settings).
- [ ] AutoMod: a flood of 6 messages in 5 s gives a strike; **Sync to Discord** creates native rules visible in Server Settings → AutoMod.
- [ ] Lockdown: start on two channels, try posting with the test account, lift, and check the permissions are back exactly.
- [ ] Anti-nuke with a test staff account below the bot: deleting 4 channels quickly strips its roles and opens an incident. Restore the channels from a configuration backup.

## Community and automation

- [ ] Ticket from the #faq panel: private channel, claim, close, transcript in the dashboard, rating DM.
- [ ] Suggestion with `/suggest`, votes, status change by staff, DM to the author.
- [ ] Giveaway for 2 minutes: join, automatic draw, reroll.
- [ ] Scheduled message (once, 2 minutes ahead) is posted. An automation (member joins → message) passes a dry run and runs live.
- [ ] GitHub integration: the webhook from a test repository with the shown secret posts a release; polling works without a webhook.
- [ ] Log channels: joins, leaves, an edited and a deleted message (if message logs are on), a channel created by a person, all with the right author.

## Operations

- [ ] `forgesentinel-backup.timer` ran; `backup-status.json` is shown on System health; `verify-backup.sh` passes on the newest dump.
- [ ] Restic includes `/DATA/AppData/ForgeSentinel/backups` and `/srv/appdata/forgesentinel`, and excludes `/srv/databases/forgesentinel`.
- [ ] After 24 hours: note app and database memory (`docker stats --no-stream`) and the System health numbers; add them to [PERFORMANCE.md](PERFORMANCE.md).
- [ ] Cloudflare Access (if used): staff pages ask for Access; `/appeal/<serverId>` works for a non-staff account; a GitHub webhook delivery succeeds.

Only after this list passes on the test server: invite the bot to the Survivor Forge server and run the builder there, starting with the preview.
