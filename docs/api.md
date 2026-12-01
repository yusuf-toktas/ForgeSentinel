# HTTP API

The dashboard uses the same API that is documented here. All routes are under `/api`, exchange JSON, and are scoped to one Discord server with `/api/guilds/:guildId/...`.

## Authentication

- **Session**: sign in with Discord at `GET /api/auth/login?returnTo=/path`, which redirects back to `GET /api/auth/callback`. The session is an `HttpOnly` cookie (`fs_session`).
- **CSRF**: every request that changes something (`POST`, `PUT`, `PATCH`, `DELETE`) must send:
  - the header `x-csrf-token` with the value from `GET /api/auth/me` (`csrfToken`);
  - an `Origin` matching `PUBLIC_URL`.
- **Permissions**: each route requires a dashboard permission (listed below). Servers you cannot access answer `404`.
- **Re-authentication**: sensitive routes answer `403` with `"reauth": true` when your last Discord sign-in is older than `REAUTH_MINUTES`. Repeat the request after signing in again with `?reauth=1`.

## Errors and pagination

```json
{ "error": "validation", "message": "Invalid request", "issues": [{ "path": "channelId", "message": "Invalid Discord ID" }] }
```

Lists use `?page=1&pageSize=25` and return `{ "items": [], "total": 0, "page": 1, "pageSize": 25 }`.

Status codes:
- `400`: validation.
- `401`: not signed in.
- `403`: missing permission, or re-authentication needed.
- `404`: not found or not accessible.
- `409`: settings changed by someone else (send the current `version`).
- `429`: rate limited.
- `502`: Discord refused the action.

## Account

| Method and path | Purpose |
|---|---|
| `GET /api/auth/me` | Current user, CSRF token, invite URL |
| `POST /api/auth/logout`, `POST /api/auth/logout-all` | Sign out here or everywhere |
| `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id` | List or revoke your sessions |
| `GET /api/guilds` | Servers you can manage |
| `GET /api/appeals/mine`, `GET /api/appeals/:guildId`, `POST /api/appeals/:guildId` | Public ban-appeal flow (any signed-in user) |

## Server context and settings

| Method and path | Permission |
|---|---|
| `GET /context`: server, your permissions, the bot's missing permissions, channels, roles | any |
| `GET /modules/:module`, `PUT /modules/:module` (`{ config, version }`) | module view and edit permissions |
| `GET /modules/:module/revisions`, `GET /modules/:module/revisions/:id` | module edit permission |

Modules:
- `general`, `logging`, `privacy`, `access`;
- `welcome`, `roles`, `verification`, `moderation`;
- `antiraid`, `antinuke`, `antiscam`, `automod`, `lockdown`;
- `tickets`, `suggestions`, `leveling`, `birthdays`, `giveaways`, `events`;
- `backups`, `integrations`.

The schemas (with defaults and limits) are in `packages/shared/src/configs.ts`.

## Members and roles

| Route | Permission |
|---|---|
| `GET /members?q=&roleId=&filter=all\|new\|timedout\|bots`, `GET /members/:userId` | `members.view` |
| `PATCH /roles/:roleId` (name, color, hoist, mentionable, permissions) | `roles.manage`, plus Discord parity |
| `GET/POST /role-panels`, `PUT/DELETE /role-panels/:id` | `community.view` / `community.manage` |
| `GET /temp-roles`, `DELETE /temp-roles/:id` | `community.view` / `community.manage` |

## Moderation

| Route | Permission |
|---|---|
| `GET /cases?type=&status=&userId=&q=`, `GET /cases/:n`, `PATCH /cases/:n` | `moderation.view` / `moderation.act` |
| `POST /cases/:n/evidence` (multipart file or `{ url }`), `GET /cases/:n/evidence/:id` | `moderation.act` / `moderation.view` |
| `POST /actions` with `type`: `ban`, `unban`, `kick`, `timeout`, `untimeout`, `warn`, `unwarn`, `note`, `nick`, `role`, `purge`, `slowmode`, `lock`, `unlock` | `moderation.act` |
| `GET /bans?q=&refresh=1`, `GET /moderators?days=30` | `moderation.view` |
| `GET /appeals?status=`, `POST /appeals/:id/decision` (`{ accept, note }`) | `appeals.view` / `appeals.manage` |
| `GET /audit-logs?action=&actorId=&q=&from=&to=` | `auditlog.view` |

## Security

| Route | Permission |
|---|---|
| `GET /security/overview`, `GET /antiraid/state`, `GET /lockdown`, `GET /quarantines` | `security.view` |
| `POST /antiraid/level`, `POST /quarantines`, `POST /quarantines/:userId/release`, `POST /automod/native-sync` | `security.manage` |
| `POST /lockdown` (`{ reason, durationMinutes?, channelIds? }`), `POST /lockdown/lift` | `lockdown.manage` |
| `GET /incidents?status=&kind=`, `GET /incidents/:id`, `PATCH /incidents/:id` | `incidents.view` / `incidents.manage` |
| `POST /incidents/:id/actions` (`ban`, `kick`, `quarantine`, `release`, `verify` for up to 200 members) | `moderation.act` (bans and kicks need re-auth) |
| `POST /antiscam/test`, `POST /automod/test`, `GET /automod/native` | `security.view` |

## Community

- **Welcome**: `POST /welcome/preview`, `POST /welcome/test`, `POST /uploads`, `GET /uploads/:id`.
- **Verification**: `GET /verifications`, `POST /verifications/:id/decision`, `POST /verification/panel`.
- **Tickets**:
  - `GET /tickets`, `GET /tickets/stats`, `GET /tickets/:id`, `GET /tickets/:id/transcript` (`tickets.transcripts`);
  - `POST /tickets/:id/actions` (`close`, `reopen`, `claim`, `delete`, `priority`, `add_member`, `remove_member`);
  - `GET/POST /ticket-panels`, `PUT/DELETE /ticket-panels/:id`.
- **Leveling**: `GET /leveling/leaderboard`, `GET /leveling/members/:userId`, `GET /leveling/rank-card/:userId` (PNG), `POST /leveling/xp`, `POST /leveling/reset` (re-auth), `GET/POST /leveling/seasons`, `POST /leveling/seasons/:id/end`.
- **Birthdays and polls**: `GET /birthdays`, `GET/POST /polls`.
- **Giveaways**: `GET/POST /giveaways`, `POST /giveaways/:id/end`, `/reroll`, `/cancel`.
- **Events**: `GET/POST /events`, `DELETE /events/:eventId`.
- **Suggestions**: `GET /suggestions?status=&q=&sort=new|top`, `GET /suggestions/stats`, `PATCH /suggestions/:id` (`suggestions.manage`).

## Automation and integrations

- **Embeds**: `GET/POST /embeds/templates`, `PUT/DELETE /embeds/templates/:id`, `POST /embeds/templates/:id/duplicate`, `POST /embeds/validate`, `POST /embeds/send`, `GET /embeds/messages`, `PUT /embeds/messages/:id`.
- **Scheduled messages**: `GET/POST /scheduled-messages`, `PUT/DELETE /scheduled-messages/:id`, `POST /scheduled-messages/:id/run-now`.
- **Custom commands**: `GET/POST /custom-commands`, `PUT/DELETE /custom-commands/:id`.
- **Automations**: `GET/POST /automations`, `PUT/DELETE /automations/:id`, `POST /automations/:id/test` (dry run), `GET /automations/:id/runs`.
- **Integrations**: `GET/POST /integrations`, `PATCH/DELETE /integrations/:id`, `POST /integrations/:id/rotate-secret`, `POST /integrations/:id/test`, `POST /integrations/poll`.
- **GitHub webhook receiver** (public, authenticated only by the HMAC signature): `POST /api/webhooks/github/:hookId`.

## Builder, backups, analytics, system

- **Builder**: `GET /builder/templates`, `GET/DELETE /builder/templates/:id`, `POST /builder/templates` (import), `GET /builder/export`, `POST /builder/plan`, `POST /builder/apply` (`{ templateId, options, opIds }`; deletions need `builder.destructive` and re-auth), `GET /builder/runs`, `GET /builder/runs/:id`, `GET /builder/bindings?scope=`.
- **Backups**:
  - `GET/POST /backups`, `POST /backups/:id/verify`, `GET /backups/:id/download`, `DELETE /backups/:id`;
  - `POST /backups/:id/preview`;
  - `POST /backups/:id/restore` (re-auth, owner or Discord administrator).
- **Analytics**: `GET /analytics/overview?from=&to=&granularity=day|week|month`, `GET /analytics/top?metric=`, `GET /analytics/interest`, `GET /analytics/export.csv`.
- **System**: `GET /system/health` (`system.view`), `POST /privacy/delete-user` (`system.manage`, re-auth). Public probes: `GET /healthz`, `GET /readyz`.

## Live updates (WebSocket)

`GET /api/ws` with the session cookie (same-origin only).

**Client messages**: `{ "type": "subscribe", "guildId": "…" }`, `unsubscribe`, `ping`.

**Server messages**:
- `hello` and `bot_status`: bot online, gateway ping, uptime.
- `subscribed`.
- `access_revoked`: your permissions in that server were removed.
- `event`.
- `pong`.
- `error`.

Event names:
- `case.created`, `case.updated`;
- `incident.created`, `incident.updated`, `lockdown.changed`, `security.level`;
- `builder.progress`, `builder.finished`;
- `ticket.updated`, `appeal.updated`, `config.updated`;
- `member.joined`, `member.left`;
- `backup.finished`, `permissions.changed`, `notification`.

Events are only delivered to members whose permissions allow them to see the area.

Shared TypeScript types for all of this live in `packages/shared/src/api.ts`.
