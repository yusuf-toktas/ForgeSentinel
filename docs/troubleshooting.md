# Troubleshooting

## The app does not start

- **"Invalid production configuration"** in `docker compose logs app`: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` must be set, and `PUBLIC_URL` must start with `https://`.
- **"SESSION_SECRET must be at least 32 characters"**: generate one with `openssl rand -hex 32`.
- **"Database not reachable yet, retrying"** repeating: check `docker compose ps db`. If PostgreSQL cannot write its data directory, fix the owner: `sudo chown -R 70:70 /srv/databases/forgesentinel && sudo chmod 700 /srv/databases/forgesentinel`.
- **EACCES on `/data`**: `sudo chown -R 10001:10001 /srv/appdata/forgesentinel`.

## I cannot sign in

- **"The sign-in link expired"**: start again from the same browser. The sign-in has to finish within 10 minutes and in the browser where it started.
- **Discord shows "Invalid OAuth2 redirect_uri"**: the redirect in the Developer Portal must be exactly `PUBLIC_URL` + `/api/auth/callback`.
- **Signed in but no servers listed**:
  - the bot must be in the server;
  - your roles must give you at least one dashboard permission (the owner always has all);
  - members with Discord's Administrator or moderation permissions get access only if those options are on under Dashboard access.
- **"Cloudflare Access authentication required"**: `CF_ACCESS_*` is set but your Access application is missing or your session expired. See [cloudflare.md](cloudflare.md).

## The bot shows as offline

- Check the token: reset it in the Developer Portal and update `.env`, then `docker compose up -d app`.
- Make sure **Server Members Intent** and **Message Content Intent** are enabled in the Developer Portal; without them Discord refuses the connection.
- System health shows the gateway status and latency.

## The bot cannot do something

- **"Discord refused: Forge Sentinel is missing a permission or its role is too low"**: give the bot the permission (see the list in [discord-setup.md](discord-setup.md)) and move its role above the roles and members it should manage. The Overview lists missing permissions.
- **Members at or above the bot role** cannot be moderated or protected (Security center → Bot reach).
- **A role cannot be added to a panel or automatic roles**: only roles without dangerous permissions, not managed by an integration and below the bot are allowed.
- **Announcement channels, forum tag moderation, onboarding** need a Community server.

## Builds and restores

- **Failed steps** are listed in the build result with Discord's reason. Fix the cause and run the template again; finished steps are skipped.
- **Builds are slow**: Discord limits how fast channels and roles can be created. The builder waits as Discord asks; a full Survivor Forge build takes a few minutes on a real server.

## Live updates do not arrive

The dashboard shows "Live updates paused, reconnecting…". Check that WebSockets are enabled in Cloudflare and that nothing strips the `Upgrade` header between Cloudflare Tunnel and the app.

## Welcome or rank cards have no text

The Docker image includes the DejaVu fonts. If you run the app outside Docker on Linux, install them (`apt install fonts-dejavu-core`).

## Phishing feed errors

System health → Phishing lists shows the last error. The default list is hosted on GitHub; if your server cannot reach `raw.githubusercontent.com`, set `SCAM_FEED_URLS=` to disable feeds. Heuristics and your block list keep working.

## Getting help

Collect the output of `docker compose ps` and `docker compose logs --tail 200 app` (it contains no secrets), plus a screenshot of System health, and open an issue or a ticket.
