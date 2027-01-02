# Backups & restore

Mediarr's durable state lives in **Postgres**; **Redis** holds only
rebuildable runtime state. Backing the instance up therefore means one
`pg_dump` plus your `.env` file.

## What lives where

| Store | Contents | Back it up? |
|---|---|---|
| Postgres | Users and roles, the library, metadata, module settings (quality profiles, naming), indexer and download-client registrations with **encrypted** credentials (tokens, API keys, passwords), health history. | **Yes — this is the backup.** |
| `.env` | `CREDENTIAL_KEY` (the AES-256-GCM key decrypting every stored credential — indexer API keys, the passwords of download clients and the mail server), `POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, pins. | **Yes — keep it with your backups, offline.** |
| Redis | Login sessions (7-day TTL), BullMQ job queues, caches. | No — losing it means users sign in again and in-flight jobs need re-triggering. Nothing durable is only in Redis. |
| Covers | The `artwork` volume (`ARTWORK_DIR`): smaller copies of the pictures in your media folders and files, covers from the Cover Art Archive, Open Library and Audible, and the covers a hand sets for audiobooks and their authors (#410). | No. Mediarr fills an empty volume again — the automatic covers come back on their own; a hand-set one is set again by hand, see [covers](/architecture#covers). |
| Your media files | The files in your media folders. | Not by Mediarr. Back them up yourself. |

::: warning `CREDENTIAL_KEY` is not in the database.
The encrypted credentials in Postgres — indexer API keys,
download-client passwords — are useless without the key from `.env`.
Lose the key and you must re-enter every one of them; lose the database
and the re-entry is the least of it. The restore command (#569) reports
how many restored credentials still decrypt with the key you give it —
counts only, never the secrets — so a key that does not match the backup's
origin machine shows up as a count below the total. Treat `.env` as a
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

## Built-in backups

The server can run `pg_dump` for you (#568). In the web app this is under
**Settings > Backups**, for admins: make a backup, download or delete one, and
set the schedule. The same is available as admin-only routes under
`/api/v1/backups`: `POST /` queues a backup and answers 202 before the dump
runs, `GET /` lists finished backups, `GET /:name/download` serves a dump,
`DELETE /:name` removes one, and `GET /status` reports whether a dump is
waiting or running, the outcome of the last attempt (the 202 says nothing
about it), the server's time zone, and storage warnings. The list says with
`versionMatch` whether a backup comes from an older or newer Mediarr;
`newer_compatible` is a newer one that can be restored without an update,
because the database schema is the same. When a dump fails, the server log has
a `reason` such as `connection_failed` or `permission_denied`. Dumps are
custom-format (`-Fc`) files in `BACKUP_DIR`, each with a JSON sidecar manifest
holding the version stamps; the compose stack mounts the `backups` volume there. The manual `pg_dump` flow above remains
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

Set it under **Settings > Backups**, or through the admin API:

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

The server image ships the restore command (#569): it restores one of the
custom-format backups from `BACKUP_DIR` into the database named by
`DATABASE_URL`. Run it while the server is stopped — a restore replaces the
database under a running server, so there is deliberately no restore in the
UI.

### Restore a built-in backup

```bash
# 1. Stop the app (postgres and redis keep running — the command needs them)
docker compose stop server web

# 2. Restore; the name is one GET /api/v1/backups lists
docker compose run --rm server node apps/server/dist/restore.js backup-20261227T021617Z.dump

# 3. Bring the stack back up — an older backup lands on the older schema,
#    and the pending migrations apply on boot
docker compose up -d
```

The command checks everything before it touches the database, and says so
when it refuses:

- It refuses a name that is not a server-generated `backup-<stamp>.dump`,
  a backup that is not in `BACKUP_DIR`, and an archive that does not parse —
  a damaged file never reaches the database.
- It refuses a backup whose archive carries a schema **newer** than the
  running Mediarr: that backup came from a newer version this install could
  not run, let alone migrate. The version is read from the dump itself —
  the migration journal's row count inside the archive — so a backup
  without its manifest (the usual shape of a downloaded one) is checked
  all the same, and an archive whose journal cannot be read is refused too
  (`restore_schema_version_unreadable`). An **older** backup is fine — it
  lands on the older schema on purpose and the server migrates it forward
  at the next start.
- It refuses while any other connection holds the target database, so a
  server you forgot to stop cannot be restored under
  (`restore_database_connected`).
- It asks before replacing a database that is **not empty** (`--yes` skips
  the asking); an empty database restores without asking.
- The restore **empties the database and applies the archive in one
  transaction**: the public and drizzle schemas are dropped, then the
  backup's SQL runs in. A restore is a full replacement, not an overwrite —
  tables the backup does not contain are removed — and a failure halfway
  rolls the emptying back with the restore, so the old data stays in place.
  On failure the command prints the tools' own error (pg_restore and psql),
  which cannot contain the database password — the connection rides in the
  libpq environment, never an argument or a log line.
- Afterwards it **clears Redis**: login sessions are removed and the job
  queue is emptied — including a job a stopped server left running — so
  everyone signs in again and no queued job survives pointing at a row the
  restore replaced.
- It **reports the stored credentials**: how many still decrypt with the
  current `CREDENTIAL_KEY`, as counts only. A count below the total means
  the key does not match the backup's origin machine — re-enter the rest
  in Settings.

If you are also rolling the *image* back, set `MEDIARR_VERSION` to the
previous release first — see [upgrades & rollbacks](/operations/upgrades#rolling-back).

### Restore a manual plain-SQL dump

The manual `pg_dump` flow above writes plain SQL; that dump comes back
through `psql`, not the command:

```bash
docker compose stop server web
docker compose exec -T postgres psql -U mediarr -c 'DROP DATABASE IF EXISTS mediarr WITH (FORCE)'
docker compose exec -T postgres psql -U mediarr -c 'CREATE DATABASE mediarr OWNER mediarr'
docker compose exec -T postgres psql -U mediarr mediarr < mediarr-backup-YYYYMMDD.sql
docker compose up -d
```

## Move an install to another machine

The database dump plus the `.env` is the whole install:

1. Copy a backup off the old machine — the dump-download route
   (`GET /api/v1/backups/:name/download`) or the dump file out of the
   `backups` volume. The dump-download route serves the `.dump` alone: a
   dump without its manifest is still listed and restorable, and the
   restore command reads the schema version from the archive itself, so
   the newer-schema guard runs either way.
2. On the new machine, write the `.env` first — reuse the old machine's
   `CREDENTIAL_KEY`, or the stored credentials no longer decrypt and the
   restore command reports exactly how many survived.
3. Bring the stack up (`docker compose up -d`), then copy the dump into the
   backups volume: `docker compose cp backup-20261227T021617Z.dump
   server:/var/backups/mediarr/` (the `.json` beside it as well).
4. Stop the app and run the restore command as above, then
   `docker compose up -d`. The fresh database holds the bootstrap admin by
   now, so the command asks once before replacing it — or pass `--yes`.
5. Sign in with the **old** machine's passwords: the restored users table
   is not empty, so the new machine's `ADMIN_USERNAME`/`ADMIN_PASSWORD`
   bootstrap is skipped.

## Test your restores

A backup you have never restored is a hypothesis. CI restores on every pull
request (#569): a backup made through the API comes back into an empty
stack with sign-in and browsing verified; a damaged file, a newer-version
archive and one without any Mediarr journal are refused with the database
unchanged; a restore that fails halfway provably rolls back, emptying and
restore included; an older backup replaces a newer database outright and
the server migrates it forward on the next boot; a job a stopped server
left active does not block the restore; the command refuses while the
server is still connected; and the upgrade guard restores the previous
release's schema and migrates it forward. That covers the code path — not
your data.

Periodically (a quarterly restore drill is a reasonable cadence) restore
one of your real backups into a throwaway stack — `docker compose -p
mediarr-drill ...` on different ports — and confirm you can sign in and
see your libraries.

::: tip
The server image ships the Postgres 18 client tools (`pg_dump`,
`pg_restore`, `psql`), so the backup job and the restore command need no
extra tooling on the host. The restore runs single-threaded and in one
transaction on purpose: a failure rolls the whole thing back. For selective
object recovery from a custom-format dump, use `pg_restore -t` yourself —
but then you own the consistency.
:::