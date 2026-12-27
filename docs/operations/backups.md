# Backups & restore

Mediarr's durable state lives in **Postgres**; **Redis** holds only
rebuildable runtime state. Backing the instance up therefore means one
`pg_dump` plus your `.env` file.

## What lives where

| Store | Contents | Back it up? |
|---|---|---|
| Postgres | Users and roles, media libraries and imported items, metadata, module settings (quality profiles, naming), media-server registrations with **encrypted** credentials, health history. | **Yes — this is the backup.** |
| `.env` | `CREDENTIAL_KEY` (the AES-256-GCM key decrypting stored media-server credentials), `POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, pins. | **Yes — keep it with your backups, offline.** |
| Redis | Login sessions (7-day TTL), BullMQ job queues, caches. | No — losing it means users sign in again and in-flight jobs need re-triggering. Nothing durable is only in Redis. |
| Your media files | The actual library files, served by Plex/Jellyfin. | Not by Mediarr — back them up with whatever protects your media servers. |

::: warning `CREDENTIAL_KEY` is not in the database.
The encrypted credentials in Postgres are useless without the key from
`.env`. Lose the key and you must re-enter every media-server credential;
lose the database and the re-entry is the least of it. Treat `.env` as a
secret and store it somewhere durable.
:::

## Take a backup

With the stack running:

```bash
docker compose exec -T postgres pg_dump -U mediarr mediarr > "mediarr-backup-$(date +%Y%m%d).sql"
```

Then copy the dump **and your `.env`** off the host (off-site if the host is
a single box).

### When

- **Before every upgrade** — mandatory; the dump is the rollback
  ([upgrades & rollbacks](/operations/upgrades)).
- **On a schedule** — a cron line like `0 3 * * 0 docker compose -f /path/to/compose.yml exec -T postgres pg_dump -U mediarr mediarr | gzip > /backup/mediarr-$(date +\%F).sql.gz` keeps a weekly history. Or let Mediarr run them itself: [scheduled backups](#scheduled-backups) below (#570).

## Built-in backups (admin API)

The server can run `pg_dump` for you (#568). Admin-only routes under
`/api/v1/backups`: `POST /` queues a backup and answers 202 before the dump
runs, `GET /` lists finished backups, `GET /:name/download` serves a dump,
`DELETE /:name` removes one, and `GET /status` reports whether a dump is
running, the outcome of the last attempt (the 202 says nothing about it), and
storage warnings. Dumps are custom-format (`-Fc`) files in `BACKUP_DIR`, each
with a JSON sidecar manifest holding the version stamps; the compose stack
mounts the `backups` volume there. The manual `pg_dump` flow above remains
valid — it is the same tool, and your `.env` is still yours to keep.

::: warning The backups volume is not optional.
An install that upgrades onto a `compose.yml` without the
`backups:/var/backups/mediarr` line writes its backups **inside the
container** and loses them at the next upgrade. The directory exists in the
image, so nothing can detect this at build time — `GET /api/v1/backups/status`
warns `backup_dir_not_mounted` at runtime instead. Add the line (#568).
:::

A dump downloaded from one machine and placed into `BACKUP_DIR` on another is
recognized as a backup: it is listed with its file's time and size (the
version stamps stay unknown without a manifest) and can be downloaded or
deleted like any other. The startup sweep removes only unfinished `.partial`
dumps and manifests whose dump is gone — a dump with its final name is always
complete and is never deleted.

## Scheduled backups

Mediarr can run the built-in backup on a schedule (#570): daily or weekly,
at a time you choose, keeping the last N — and only those. It is **off by
default**; nothing runs until an admin turns it on.

Until the settings section (#571) renders it, the schedule is configured
through the admin API:

- `GET /api/v1/backups/settings` — the effective schedule. With nothing
  stored that is the default: off, daily at 03:00, keep 7.
- `PUT /api/v1/backups/settings` — a partial update: omitted fields keep
  their stored value. Fields: `enabled`, `frequency` (`daily` or `weekly`),
  `time` (`HH:MM`), `dayOfWeek` (0 = Sunday … 6 = Saturday, weekly only)
  and `keep` — how many scheduled backups to retain, at least 1.

### What timezone the time is in

The `time` is the **server's clock** — not the browser's, and not UTC by
definition. The scheduler and the missed-slot check both read the timezone
the server process runs in. The compose stack sets no `TZ`, so out of the
box that is **UTC**; to schedule around your own clock, add a `TZ` entry to
the server service's `environment` in `compose.yml` (for example
`TZ: Europe/Berlin`) and restart the stack.

### What the scheduler keeps and removes

- After every **successful** scheduled backup, the oldest scheduled backups
  beyond `keep` are removed.
- Only backups the scheduler itself made are ever removed. Manual backups
  and dumps you placed into `BACKUP_DIR` are never counted against `keep`
  and never removed — a file Mediarr did not schedule is not Mediarr's to
  delete.
- **A failed backup removes nothing** — however many fail in a row, the
  existing dumps survive until one succeeds. Lowering `keep` likewise
  removes nothing until the next good scheduled backup.
- Every scheduled attempt — success or failure — spends its slot, so a
  failed schedule is not silently re-run as if it never happened.

### Missed slots and the first run

- Turning the schedule on does **not** run a backup immediately: the first
  one comes at the next slot.
- If a slot came due while Mediarr was off, the next startup queues one
  catch-up backup. It reuses the manual trigger's one-at-a-time job id, so
  it collapses into a pending manual backup instead of queueing a second
  dump — and if a dump is already running when a scheduled slot lands, the
  scheduled run skips: the running dump *is* a fresh backup.
- The missed-slot check compares against the **later** of the last scheduled
  run and the moment the schedule was last turned on or changed: a schedule
  that has never run still catches up once a slot has come due, and moving
  the time to an hour already past today queues no spurious catch-up.

### Where the schedule lives

The settings row is the source of truth; Redis holds only the scheduler
itself. Every startup and every settings change re-applies it, and turning
the schedule off removes the scheduler together with its pending slot — no
stale schedule survives a disable, in Redis or after a restart. A queue
that is down at startup never blocks the server: the next slot, or the next
boot, re-applies the schedule.

## Restore

To restore into a fresh or existing volume:

```bash
# 1. Stop the app (keep postgres/redis running for the restore itself)
docker compose stop server web

# 2. Recreate an empty database and restore the dump
docker compose exec -T postgres psql -U mediarr -c 'DROP DATABASE IF EXISTS mediarr WITH (FORCE)'
docker compose exec -T postgres psql -U mediarr -c 'CREATE DATABASE mediarr OWNER mediarr'
docker compose exec -T postgres psql -U mediarr mediarr < mediarr-backup-YYYYMMDD.sql

# 3. Bring the stack back up (pending migrations apply on boot — a restore
#    from an older dump lands on the older schema and migrates forward)
docker compose up -d
```

If you are also rolling the *image* back, set `MEDIARR_VERSION` to the
previous release first — see [upgrades & rollbacks](/operations/upgrades#rolling-back).

## Test your restores

A backup you have never restored is a hypothesis. Periodically (a quarterly
restore drill is a reasonable cadence) restore into a throwaway stack —
`docker compose -p mediarr-drill ...` on different ports — and confirm you
can sign in and see your libraries.

::: tip
`pg_dump` ships with the Postgres 18 image the stack runs, so no extra
tooling is needed. For point-in-time recovery or larger installs,
`pg_dump --format=custom` (`-Fc`) plus `pg_restore` gives you parallel
restore and selective object recovery.
:::