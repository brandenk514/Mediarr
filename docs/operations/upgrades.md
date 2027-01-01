# Upgrades & rollbacks

The full release standard — semver semantics, the stability contract, image
signing — lives in [RELEASE.md](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md)
in the repository. This page is the operator's procedure.

## Before you upgrade

**Take a backup.** Migrations are forward-only, so your backup *is* your
rollback — see [backups & restore](/operations/backups).

```bash
docker compose exec -T postgres pg_dump -U mediarr mediarr > "mediarr-backup-$(date +%Y%m%d).sql"
```

## Upgrading

```bash
docker compose pull
docker compose up -d
```

On boot the server applies pending Drizzle migrations **before it serves
traffic**. That startup migration is the only supported upgrade mechanism —
there is no separate `migrate` step to run.

The upgrade path is tested, not assumed: CI's `upgrade-path` job builds the
latest stable release tag's schema with that tag's own migrator on every pull
request, upgrades it with the current code, boots the server against the
result, and verifies the health endpoint, an admin login round-trip, and the
migration journal.

### Updating compose.yml

`docker compose pull` updates the images, not your `compose.yml`. The server
sees only the variables that file lists, so a setting added in a newer release
does nothing in `.env` until you update the file as well:

- **From a clone:** run `git pull` before the two commands above.
- **From a copied file:** replace it with the `compose.yml` of the release you
  run. Keep changes of your own in a `compose.override.yml`, so that they
  survive this.

One line to check for is `artwork:/var/lib/mediarr/artwork` with its volume
`artwork` (#644), where Mediarr keeps [covers](/architecture#covers). Without it
everything works, but the covers stay inside the container, and after every
upgrade Mediarr has to find and download them all again. The volume needs no
backup, and rolling back needs nothing done to it.

## From Plex or Jellyfin to media folders

Mediarr finds and plays the files in your media folders itself. It no longer connects
to Plex or Jellyfin, which can keep running next to it on the same files. If you
switched to media folders in version 0.11, there is nothing to do. Otherwise, your
titles keep their matches, monitoring, quality profiles, requests and history, and an
admin matches them to the files once:

1. **Mount the folders** that Plex or Jellyfin reads into the Mediarr server
   ([deployment](/operations/deployment)). They may have another path there.
2. Add them under **Settings → Infrastructure → Media folders**, one or more for
   each media type, and wait until they have been scanned.
3. Press **Check my library** at the top of that page. It changes nothing, and shows
   for each media type how many files it found, which titles have none, and where the
   folders are now. When a whole folder is missing, it is usually not mounted.
4. Press **Match my library**. This cannot be undone, so take a backup first.
5. Go through the result. Automatic searches are paused from the upgrade until you
   press **Start searches**. Then Mediarr looks for the monitored titles that have
   no file.

::: warning This upgrade deletes the connection
The addresses and credentials of your Plex and Jellyfin servers are deleted from the
database. To go back to an older version you need the backup from before the upgrade.
:::

## Pinning versions

`MEDIARR_VERSION` in `.env` pins the image tag the stack runs (default:
`latest`). Image tags carry no `v` prefix — release `v0.7.0` is image tag
`0.7.0`. Pinning lets you stage an upgrade across hosts instead of moving
everything at once:

```bash
# .env
MEDIARR_VERSION=0.7.0
```

## Rolling back

Migrations never run backwards. Rolling back an upgrade is a **restore, not
a migration**:

1. Stop the stack: `docker compose down`
2. Restore the Postgres backup you took *before* upgrading (`psql` / `pg_restore` — see [backups & restore](/operations/backups#restore)).
3. Start the previous image again — set `MEDIARR_VERSION` in `.env` to the previous release and `docker compose up -d`.

::: warning
Running an older build against an already-migrated database is **unsupported**:
the schema can contain tables and columns the older code has never seen.
Always restore the pre-upgrade dump together with the older image.
:::

## What upgrades promise (from 1.0)

- MINOR upgrades never drop or rename existing user data — added tables and
  columns are routine; drops and renames require a MAJOR release and an
  entry in the release notes.
- The configuration surface (variable names, meanings, defaults), the
  `/api/v1` wire shapes, the session cookie contract, and the compose
  deployment contract are inventoried in the
  [stability contract](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#stability-contract).
- Until 1.0, every release can change anything — read the release notes.

## Verifying what you pulled

Release images are multi-arch manifest lists signed keylessly with cosign,
with an SPDX SBOM attached to each GitHub Release. The exact third-party
`cosign verify` commands are in
[RELEASE.md → Verifying a release](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#verifying-a-release).