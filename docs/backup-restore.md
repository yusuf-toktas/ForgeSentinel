# Backup and restore

There are two kinds of backup, for different jobs.

| | Configuration backups (in the app) | Database dumps (on the host) |
|---|---|---|
| Contains | Server structure (roles, channels, overwrites, forum tags, settings) and every Forge Sentinel setting, for one Discord server | Everything in PostgreSQL for all servers: cases, tickets, XP, settings, audit logs |
| Made by | Automatically (every 24 h by default, newest 14 kept), before every build and restore, or with "Back up now" | `deploy/backup.sh` (systemd timer, daily) |
| Restore with | Dashboard → Backup & restore → Restore (preview first, nothing deleted) | `deploy/restore.sh` (replaces the whole database) |
| Stored in | The database itself | `/DATA/AppData/ForgeSentinel/backups`, for Restic |

Neither can bring back Discord messages, members or message history: Discord offers no way to restore them.

## Configuration backups

**Backup & restore** lists every backup with its type: manual, automatic, before a build, or before a restore.

- **Check** recomputes the checksum and validates the content against the current schema.
- **Download** exports the backup as JSON with its checksum.
- **Restore**:
  1. Choose roles, channels and permissions, server settings, and which Forge Sentinel settings to bring back.
  2. **Preview restore** shows exactly what will be created or updated.
  3. Confirm by typing RESTORE, then sign in with Discord again.

  Missing channels and roles are recreated (with new IDs); existing ones are updated to match; nothing is deleted. A backup of the current state is taken first.

Restores can be run by the server owner or a Discord administrator who has the restore permission in the dashboard.

Automatic backups are configured under the **Settings** tab (interval and how many to keep).

## Database dumps

`deploy/backup.sh`, run daily by `forgesentinel-backup.timer`:
1. Creates a consistent `pg_dump` archive while the app keeps running.
2. Reads the archive back to make sure it is valid before keeping it.
3. Keeps the newest 14 (`KEEP`).
4. Writes `backup-status.json`, which the dashboard shows on **System health** and **Backup & restore**.
5. Optionally runs `restic backup` itself if `RESTIC_REPOSITORY` and its password variables are set for the service.

Otherwise, include these paths in your existing Restic job:
- `/DATA/AppData/ForgeSentinel/backups` (database dumps)
- `/srv/appdata/forgesentinel` (uploads, evidence, transcripts)

Do not back up `/srv/databases/forgesentinel` with Restic while PostgreSQL runs.

### Testing a dump (non-destructive)

```bash
sudo /srv/compose/forgesentinel/verify-backup.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp>.dump
```

This restores into a temporary database, prints row counts and drops it. The live database is never touched, so it is safe on the production server.

### Restoring a dump (destructive)

```bash
sudo /srv/compose/forgesentinel/restore.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp>.dump --yes
```

This takes a safety dump, stops the app, replaces the whole database, and starts the app (pending migrations run automatically). Run `verify-backup.sh` on the archive first.

### Restoring from Restic

Restore the dump file from your Restic repository (for example `restic restore latest --tag forgesentinel --target /tmp/restore`), then run `verify-backup.sh` and `restore.sh` on it. Restore `/srv/appdata/forgesentinel` from Restic as well if evidence files or transcripts were lost.

## What has been verified

Locally, against a PostgreSQL 18 container running the production Compose hardening:
- `backup.sh` produced and verified a dump and wrote the status file;
- `verify-backup.sh` restored it into a temporary database;
- `restore.sh` refused without `--yes`, and with it restored the database and the app came back ready;
- retention kept exactly `KEEP` dumps.

Configuration backup, verify, tamper detection and restore are covered by the automated test suite. None of this has been run on the production server.
