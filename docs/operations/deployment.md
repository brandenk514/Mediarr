# Deployment

How the compose stack fits together, how to put it behind TLS, and what to
lock down. For day-two operations see
[backups & restore](/operations/backups) and
[upgrades & rollbacks](/operations/upgrades).

## Topology

```text
your users / devices
   │
   ▼  HTTPS
your reverse proxy (TLS termination)
   │
   ▼  http://host:MEDIARR_PORT
web container — nginx :80          ← the ONLY published port
   ├─ serves the React SPA (static Vite build, history fallback)
   └─ proxies /api/* → server:3001  (internal Docker network)
                         │
        ┌────────────────┴────────────────┐
        ▼                                 ▼
  postgres :5432                    redis :6379
  (volume: pgdata)                  (sessions, queues, caches)
```

| Component | Published to the host? | Notes |
|---|---|---|
| web (nginx) | yes — `${MEDIARR_PORT:-8080}:80` | Serves the SPA, proxies `/api`, adds `nosniff` / `X-Frame-Options: DENY` / `no-referrer` headers |
| server (API) | no | Internal `:3001` only; runs as a non-root `node` user |
| postgres | no | Postgres 18; the `pgdata` volume mounts `/var/lib/postgresql` so future major upgrades can use `pg_upgrade --link` |
| redis | no | Redis 8 |

The server also mounts your media and download folders, see the next section.

## Media & download paths

Mediarr works with the files themselves, so the server container has to see
your media folders, and the finished downloads it imports.

**One shared directory, the same path in every container.** Set
`MEDIARR_DATA_DIR` in `.env` to the host directory that holds both:

```bash
# .env
MEDIARR_DATA_DIR=/srv/mediarr-data
```

`compose.yml` mounts it into the server as `/data`. Mount the same directory
into your download client container, also as `/data`. Keep downloads and root
folders inside it, for example `/srv/mediarr-data` holding `downloads/` and
`media/`. Root folders in Mediarr are then saved as the paths the server
sees (`/data/media/tv`, …).

Without the variable the stack starts as well, with an empty volume at
`/data`. If your `compose.yml` is older and still has the `MEDIARR_DATA_DIR`
line commented out, uncomment it or take the line from the current file.

### Media on several disks

Add a mount for each disk in a `compose.override.yml` next to `compose.yml`.
Docker Compose reads it on its own, and upgrades leave it alone:

```yaml
# compose.override.yml
services:
  server:
    volumes:
      - /mnt/disk2/movies:/media/disk2/movies
      - /mnt/nas/music:/media/nas/music:ro
```

Then add `/media/disk2/movies` and `/media/nas/music` as media folders. Three
things to know:

- `:ro` mounts a folder read-only. Mediarr can still scan and play it, but
  not import into it.
- Imports into a disk other than the one with the downloads copy the file
  instead of hardlinking it, see below.
- A symlink inside a root folder is followed only while it stays inside that
  folder. Do not link other disks into a root folder; mount them and add them
  as root folders of their own.

### What Mediarr checks

**Root folders are checked when you save them.** The save is refused when the
server cannot read the folder: `path_not_found`, `not_a_directory`,
`path_not_readable`, `path_unresponsive` when a disk or network share does
not answer, or `path_io_error` when it reports an error. `path_not_checked`
means that other root folders do not answer and kept Mediarr from looking:
bring their disks back online, or remove those folders and restart the server.
Mediarr never creates a missing folder: inside a container that folder would
land in the writable layer and vanish on the next rebuild, so wire the mount
first, then save the root folder.

**They are checked again every five minutes and before each import.** The
result is shown under **Settings → Infrastructure → Media folders**. While a
folder is read-only or cannot be reached, imports into it fail with
`root_folder_read_only` or `root_folder_unavailable`, nothing is copied, and
Mediarr tries again by itself.

A network drive that is offline holds a file access thread of the server for
each root folder on it. The image has 16 (`UV_THREADPOOL_SIZE`), and Mediarr
lets checks of media folders use half of them. The check before an import may
use four more, so imports into a folder that works go on. When those are taken
too, finished downloads wait until a drive is back.

### How imports use the folders

**Why one shared mount:** the default import mode *hardlinks* each finished
download into its root folder — instant, no extra disk use, and seeding
continues from the original file. Hardlinks only work within a single
filesystem: when the server sees the download and the root folder on
different filesystems or through separate mounts, the import falls back to
copying (a cross-device `EXDEV` error), which is slow and briefly doubles
the download's disk use. Sharing one directory avoids the fallback.

**Why the same path:** Mediarr looks for a finished download at exactly the
path the client reports. If the client saves to `/downloads/…` and the
server has those files under `/data/downloads/…`, the import does not fall
back to copying — it fails with `io_error`.

**Cannot use the same path? Remote path mappings.** Every download client
carries *remote path mappings* in its settings (**Settings → Infrastructure
→ Download clients → the client's form**): ordered *client path → server
path* prefix pairs that Mediarr applies when it resolves a torrent's save
path, before touching the filesystem. The longest matching client path
wins, so a broad directory can be mapped and narrower overrides kept inside
it. Example: the client container reports
`/downloads/complete/Movie.Name.1080p` while the server sees those files
under `/data/torrents/complete/Movie.Name.1080p` — one `/downloads` →
`/data/torrents` mapping makes the import work. A client with no mappings
is assumed to share paths 1:1 with the server, exactly as before.

**Ownership:** the server runs as the unprivileged `node` user (UID 1000).
Create the host directory yourself and make it writable by that UID
(`mkdir -p /srv/mediarr-data && chown -R 1000:1000 /srv/mediarr-data`) —
Docker auto-creates a missing bind-mount source as a root-owned directory,
which the server cannot write into.

Run your download client with the same UID (1000). If it needs a different
one, run it with GID 1000 and a umask of `002`, and make `downloads/`
group-writable (`chmod g+w`), so that both can write there and the files the
client creates are group-writable too. The directory alone is not enough:
most Linux hosts (`fs.protected_hardlinks=1`) refuse to hardlink a file the
server neither owns nor can both read and write, and the import then
silently copies instead.

The container path (`/data` above) is a convention, not a requirement —
whatever you choose must be identical in the server and the download
client.

## Reverse proxy and TLS

Terminating TLS at your own proxy is the supported pattern. A minimal nginx
example:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name mediarr.example.com;
    # ssl_certificate / ssl_certificate_key: your choice (e.g. certbot)

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

::: warning The Host header must survive every proxy hop.
The server enforces an Origin/Host CSRF guard: a request whose `Origin` does
not exactly equal its `Host` is rejected with `cross_origin_rejected`
(403). Proxies that rewrite `Host` — or a public URL that differs from what
the server sees — break every non-GET request. The bundled nginx config
already preserves `$http_host`; keep that behavior in front of it.
:::

More details worth knowing:

- **Set `TRUST_PROXY_HOPS=2` in `.env` when you add your own proxy.** The
  login rate limiter works per client IP, and the default of `1` counts only
  the bundled nginx, so every user would share your proxy's address and one
  person's failed logins could block everyone. Add one for each further proxy,
  but never go above the real number, or clients can forge their IP. Keep
  `MEDIARR_PORT` reachable only through your proxy for the same reason. See
  the [configuration reference](/configuration#reverse-proxies).
- **Playing films** needs no more than this with nginx. For other proxies, see
  [behind a reverse proxy](/playing#behind-a-reverse-proxy).
- No WebSocket configuration is needed — the UI talks plain REST.

## Without HTTPS

Browsers keep Mediarr's session cookie only over HTTPS or on `localhost`. At a
plain address such as `http://192.168.1.20:8080`, signing in ends with "Your
password is right, but your browser didn't keep you signed in".

HTTPS is the better fix. If you cannot use it, set this in `.env` and run
`docker compose up -d`:

```bash
ALLOW_INSECURE_HTTP=true
```

The server gets the setting only if your `compose.yml` passes it on. A file from
an earlier release does not, and nothing warns you about it:
[update it first](/operations/upgrades#updating-compose-yml). To check that the
setting arrived, run this. It prints `true`:

```bash
docker compose exec server printenv ALLOW_INSECURE_HTTP
```

::: warning Only on a network you trust
Passwords and sessions then cross the network unencrypted. Anyone who can
listen in can read a password or take over a session, an admin's too. Never
combine this with a port that is open to the internet.
:::

Leave it `false` behind a TLS proxy: it applies to every address, so it would
take the protection away from the HTTPS one as well.

### Going back to HTTPS

Setting it back to `false` protects only new sign-ins. A browser that signed in
before keeps its unprotected cookie for up to 7 days, and still sends it to a
plain `http://` address. Once HTTPS works and the setting is off:

1. Have everyone sign out on each of their devices, then sign in again over
   HTTPS. Signing out ends the session on the server too.
2. If someone may have listened in, change the passwords after that. Changing
   your own password signs out your other devices but keeps the session you do
   it from, so sign out there first.

## Hardening checklist

- [ ] **Never expose Mediarr directly to the internet.** This is a design
      assumption, not a suggestion: run it on a trusted network behind a VPN,
      or behind a reverse proxy with TLS and access control. See
      [SECURITY.md](https://github.com/brandenk514/Mediarr/blob/main/SECURITY.md).
- [ ] Strong `POSTGRES_PASSWORD` and `ADMIN_PASSWORD`; change the admin
      password after first boot (changing it invalidates that user's other
      sessions).
- [ ] Treat `CREDENTIAL_KEY` as a secret: 64 hex characters from
      `openssl rand -hex 32`, out of version control, backed up separately —
      losing it means re-entering every stored credential.
- [ ] Schedule and periodically test backups:
      [backups & restore](/operations/backups).
- [ ] Decide deliberately whether to track `latest` or pin
      `MEDIARR_VERSION`; upgrades are covered in
      [upgrades & rollbacks](/operations/upgrades).
- [ ] Monitor with the public health endpoint: `GET /api/v1/health` answers
      `{ status, version, uptimeSeconds, checks: { database, redis } }` and
      returns 503 when degraded. It is unauthenticated by design and
      excluded from access logs — but it does expose your version and
      uptime, so gate it at the proxy if that matters to you.

## Resource notes

The stack is small: two application containers plus Postgres and Redis. A
modest VPS or NAS handles it comfortably, except for one thing: **converting
videos** that a browser cannot play. Sound alone takes next to nothing, but a
picture takes several processor cores for as long as someone watches. Measured on
a 2.1 GHz Intel Xeon with synthetic 24 fps HEVC video, without a graphics card:

| Conversion | Cores needed | Memory |
|---|---|---|
| Sound only | 0.04 | 0.1 GB |
| 1080p to 1080p | 1.6 | 0.5 GB |
| 4K to 1080p | 2.3 | 0.7 GB |
| 4K HDR to 1080p | 3.1 | 0.8 GB |
| 4K to 4K, only when a viewer asks for it | 4.8 | 1.5 GB |

In **Settings → General → Playing videos**, an admin sets how many pictures
may be converted at once and how much disk space conversions may take together
(10 GB by default). Mediarr also stops converting when less than 1 GB is free on
that disk. The parts are kept in `CONVERSION_DIR`, which in the container is
`/tmp` unless you set it; to keep them off the system disk, mount another folder
in the server container that its `node` user (UID 1000) can write to.

To build from source instead of pulling published images:
`docker compose up -d --build`.

### Converting with a graphics card

::: warning Untested
Mediarr has not been tried on a real NVIDIA, AMD or Intel chip yet. The setting is off by default, and the
processor takes over when the card fails.
:::

A graphics card, or the graphics part of a processor, can read and write the video
instead of the processor cores. First give it to the server container.

**NVIDIA:**

1. Install the NVIDIA driver on the host, and the
   [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
2. Remove the `#` in front of the `deploy` lines of the `server` service in
   `compose.yml`, and run `docker compose up -d`. The `video` capability in them is what
   makes converting possible.

**AMD and Intel**, on PCs only, since the image for ARM has no drivers for them:

1. On the host, run `stat -c %g /dev/dri/renderD128`. It prints the number of the group
   that may use the card. Without that file, the host has no driver for it.
2. Remove the `#` in front of the `devices` and `group_add` lines of the `server`
   service in `compose.yml`, put that number in, and run `docker compose up -d`.

With several cards of the kind that you choose, Mediarr tries one after the other until
one works. To keep it from using one, pass only the others to the container, such as
`/dev/dri/renderD129:/dev/dri/renderD129`.

None of them needs a root user or `privileged`. Then turn it on:

1. In **Settings → General → Playing videos**, choose the card:
   **NVIDIA**, **Intel, 11th generation or newer**, or **AMD or older Intel**.
2. Press **Test the card**. The test converts a short clip, compares the speed with that
   of the processor, and otherwise says what is missing. Then save.

The processor still scales the picture, turns HDR into normal colors and draws
subtitles, so it is not idle. Formats that the card cannot read are left to it as well.

When the card does not work or already converts as many videos as it can, the processor
converts the video instead. The same settings page then says when and why. **Videos
converted at once** counts for the card and the processor together, so do not set it
much higher than what the processor could do alone.

## Which version am I running?

`GET /api/v1/health` (the `version` field) and **Settings → General → System health**
report it.
Release images bake in the release they were built from; source/local builds
report `dev` unless `MEDIARR_VERSION` is set.