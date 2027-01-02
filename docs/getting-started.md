# Getting started

Mediarr finds the TV, movies, music and books in your media folders, adds
metadata, tracks what is missing and plays them. This page gets a fresh instance
running; the [module guides](/modules/tv) cover what each media type does
once it is up. If you use Plex or Jellyfin today, read
[moving from Plex or Jellyfin](/moving-from-plex-or-jellyfin) as well.

## Requirements

- A Linux host (bare metal, VM, or NAS) on **amd64 or arm64** — release
  images are multi-arch manifest lists.
- **Docker Engine** with the Compose plugin.
- Strong passwords for the admin account and Postgres.

Node.js ≥ 24 is only needed to run from source (see
[Development](#development) below).

## 1. Get the compose file

```bash
git clone https://github.com/brandenk514/Mediarr.git
cd Mediarr
```

Only `compose.yml` and `.env.example` are needed at runtime — copying those
two files into an empty directory works just as well as a clone.

## 2. Create your `.env`

```bash
cp .env.example .env
```

Fill in every value the compose file requires:

| Variable | What to put |
|---|---|
| `POSTGRES_PASSWORD` | Any strong password for the `mediarr` Postgres user. |
| `ADMIN_PASSWORD` | The first admin's password (minimum 8 characters). |
| `CREDENTIAL_KEY` | Generate with `openssl rand -hex 32` — 64 hex characters. Encrypts the stored credentials of indexers, download clients and the mail server. |
| `TMDB_API_KEY` | Optional but recommended: gives movies and series their names, pictures and descriptions, and enables Discover. Set it before you add your folders. A v3 API key or a v4 read token both work. |
| `MEDIARR_DATA_DIR` | The directory on this machine that holds your media and downloads, such as `/srv/mediarr-data`. Mediarr sees it as `/data`. Media on several disks: see [deployment](/operations/deployment#media-on-several-disks). |
| `MEDIARR_PORT` | Optional; defaults to `8080`. |

The full variable reference — including the login-throttling and logging
knobs — lives on the [configuration](/configuration) page.

::: warning
`CREDENTIAL_KEY` is the only key that protects the stored credentials
of your indexers and download clients. Lose it and those credentials must be re-entered; back it up
with your [.env backup](/operations/backups#what-lives-where).
:::

## 3. Start the stack

```bash
docker compose pull
docker compose up -d
```

The server applies database migrations automatically on first boot and
creates the admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD` when no
users exist yet.

## 4. Sign in

Open **`http://localhost:8080`** (or your `MEDIARR_PORT`) and sign in with
`ADMIN_USERNAME` / `ADMIN_PASSWORD`. Change the password under
**Settings → Users → Change password**.

The admin account is created on **first boot only**. If you ever need to
recover access, the users table in Postgres is the source of truth — see
[backups & restore](/operations/backups).

## 5. First steps

1. **Show Mediarr where your media is.** Choose **Add a media folder** on Home, and add
   one folder for each media type. Give the path as Mediarr sees it: what is in
   `MEDIARR_DATA_DIR` is in `/data`, so `/srv/mediarr-data/media/tv` on your machine is
   `/data/media/tv`. Mediarr scans the folder right away, and the titles appear on Home.
   Later, the folders are under **Settings → Infrastructure**.
2. **Look at what was not recognised.** Files that Mediarr is not sure about wait under
   **Settings → Unmatched files**. [Folders and file names](/media-folders) explains
   which names it recognises.
3. **Put it behind TLS.** Mediarr is *not* designed to be exposed directly
   to the internet — run it behind a reverse proxy on a trusted network.
   See [deployment](/operations/deployment). On a home network without a
   certificate, other devices can sign in only with
   [`ALLOW_INSECURE_HTTP`](/operations/deployment#without-https).
4. **Take a backup.** Turn on a schedule under **Settings → Backups**, and keep a
   copy of your `.env`: [backups & restore](/operations/backups).
5. **Add people.** Under **Settings → Users**, everyone gets an account of their own,
   with their own place in every title, watchlist and requests.

![The media folders in Settings, each with its number of files and the last scan](/screenshots/media-folders.webp)

## Pinning a version

Release images are tagged **without** the `v` prefix (`0.7.0`, not `v0.7.0`).
By default `compose.yml` runs `latest`; to pin a specific release, set it in
`.env`:

```bash
MEDIARR_VERSION=0.7.0
```

Upgrading and rolling back are covered on the
[upgrades & rollbacks](/operations/upgrades) page.

## Development

To run from source instead of the published images:

```bash
npm ci
bash scripts/install-hooks.sh        # one-time: pre-push runs all CI gates
docker compose up -d postgres redis  # just the data stores
ADMIN_USERNAME=admin ADMIN_PASSWORD=dev-password-only npm run dev:server
npm run dev:web                      # http://localhost:5173, proxies /api to :3001
```

`npm run preflight` runs every gate locally in one pass (lint → build →
typecheck → test → production-dependency audit). Contribution workflow lives
in [CONTRIBUTING.md](https://github.com/brandenk514/Mediarr/blob/main/CONTRIBUTING.md).

## Where to go next

- [Folders and file names](/media-folders) — what Mediarr recognises, and what it skips.
- [Playing media](/playing) — what plays in which browser, what converting costs, and what to check when something does not play.
- [A tour of the interface](/interface) — where everything is.
- [Configuration reference](/configuration) — every variable, its default, and what it does.
- [Module guides](/modules/tv) — TV, movies, music, and books in detail.
- [Operations](/operations/deployment) — deployment hardening, backups, upgrades.
- [Security policy](https://github.com/brandenk514/Mediarr/blob/main/SECURITY.md) — private vulnerability reporting.