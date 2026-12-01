# Discord Developer Portal setup

Forge Sentinel uses only the official Bot API and OAuth2. It never uses user tokens or self-bots.

## 1. Create the application

1. Open <https://discord.com/developers/applications> and choose **New Application**. Name it, for example, *Forge Sentinel*.
2. Under **General Information**, optionally set an icon and description.

## 2. Bot settings

On the **Bot** page:

1. **Reset Token** and copy it into `DISCORD_TOKEN` in your `.env`. Treat it like a password: anyone with it controls the bot. If it ever leaks, reset it here immediately.
2. Turn **Public Bot** off, so that only you can add the bot to servers.
3. Under **Privileged Gateway Intents**, enable:
   - **Server Members Intent**: joins, leaves and role changes (anti-raid, verification, welcome, permissions).
   - **Message Content Intent**: AutoMod, anti-scam, text triggers and message logs.

   *Presence Intent* is not needed.

Forge Sentinel also uses these non-privileged intents: guilds, moderation (bans and audit log events for anti-nuke), messages, reactions (reaction roles), voice states (voice XP), invites (raid source), webhooks, scheduled events and AutoMod.

## 3. OAuth2 for the dashboard

On the **OAuth2** page:

1. Copy the **Client ID** into `DISCORD_CLIENT_ID`.
2. **Reset Secret** and copy the **Client Secret** into `DISCORD_CLIENT_SECRET`.
3. Under **Redirects**, add your dashboard address followed by `/api/auth/callback`:

   ```
   https://forge.yusuftoktas.com.tr/api/auth/callback
   ```

   It must match `PUBLIC_URL` exactly.

The dashboard asks only for the `identify` scope (your user ID, name and avatar).

## 4. Invite the bot

After you sign in to the dashboard, the server list shows **Add the bot to a server**. That link requests the scopes `bot` and `applications.commands` with these permissions (permission integer `2833846131748086`, **no Administrator**):

View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Create Private Threads, Embed Links, Attach Files, Read Message History, Add Reactions, Use External Emojis, Manage Messages, Pin Messages, Manage Threads, Manage Channels, Manage Roles, Manage Server, Manage Webhooks, Manage Nicknames, Manage Events, Create Events, Kick Members, Ban Members, Moderate Members (timeout), View Audit Log, Mention Everyone, Create Polls.

Forge Sentinel works without Administrator on purpose. Some builder steps that need permissions the bot does not hold (for example creating a role with Administrator) are reported as warnings instead of being attempted.

## 5. Role position

Discord only lets the bot manage members and roles **below its own highest role**.

- Move the **Forge Sentinel** role above the member roles it hands out, and above **Unverified** and **Quarantine**.
- To let anti-nuke and quarantine act on a compromised staff account, the bot role must also be above those staff roles. **Security center → Bot reach** lists everyone the bot cannot act on.
- The server owner can never be moderated by any bot.

## 6. Community features

Announcement channels, forum tags with moderation, onboarding and the welcome screen need a **Community** server. The server builder can enable Community for you (it shows this step in the preview), or you can enable it in Server Settings → Enable Community.

## 7. Developer Mode (for moderators)

Some dashboard fields take Discord IDs. In Discord: User Settings → Advanced → **Developer Mode**. Then right-click a member, channel or message and choose **Copy ID**.
