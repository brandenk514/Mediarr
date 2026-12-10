# E2E scripts

Deployment-path end-to-end verification for library sync (issues #64/#20,
v0.1.0 scope in #67). These scripts stand up the real stack and a real media
server — no fakes — and assert the done-when of #20 through the public API
and direct Postgres inspection.

## Scripts

| Script | Purpose |
| --- | --- |
| `jellyfin-fixture.sh` | Starts a version-pinned Jellyfin container with a generated sample media tree, automates the first-run wizard over its REST API, creates Movies + Shows libraries and waits for the scan. Runnable standalone for manual testing. |
| `library-sync-e2e.sh` | Full deployment-path E2E: compose stack (nginx-served) + Jellyfin fixture on the stack network, then verifies credential exchange, connectivity probe, server- and library-level sync, module mapping, Postgres rows, and incremental re-sync with zero churn. Tears everything down afterwards. |

## Requirements

- Docker (daemon running), `ffmpeg` on the host (sample media generation),
  `curl`, `node`.
- First `library-sync-e2e.sh` run builds both Docker images from the repo
  (several minutes; later runs reuse layer caches).

## Usage

```bash
# Full E2E (builds, runs, verifies, tears down):
scripts/e2e/library-sync-e2e.sh

# Keep stack + fixture for debugging after the run (tear down by hand):
scripts/e2e/library-sync-e2e.sh --keep
docker compose -p mediarr-e2e -f compose.yml down -v
scripts/e2e/jellyfin-fixture.sh down

# Fixture standalone (manual poking against http://127.0.0.1:8098):
scripts/e2e/jellyfin-fixture.sh up
scripts/e2e/jellyfin-fixture.sh down
```

`library-sync-e2e.sh` uses a throwaway compose project (`mediarr-e2e`) with
runtime-generated secrets, so it never touches a locally running `mediarr`
stack or its volumes.

## What the E2E proves

1. **Credential exchange** — creating a media server with username+password
   exercises `exchangeJellyfinToken` against real Jellyfin (the saved token
   is the only credential persisted).
2. **Connectivity probe** — `POST /media-servers/:id/test` authenticates the
   exchanged token against the live server.
3. **Sync** — server-level trigger discovers both libraries; items are walked
   per library; `movies`→`movies` and `tvshows`→`tv` module mapping lands in
   `media_libraries`.
4. **Persistence** — libraries and items are asserted both through
   `GET /api/v1/libraries` and via `psql` in the stack's Postgres (the UI
   reads the same endpoints; no item-browsing UI exists in this slice).
5. **Incrementality (#20's done-when)** — adding a file and re-syncing
   produces exactly one new `media_items` row; every previously synced row
   is byte-identical (business-column hash comparison before/after).

## Jellyfin fixture notes

- The image is **version-pinned** (`jellyfin/jellyfin:12.4` by default,
  override with `JELLYFIN_IMAGE`) — never `:latest`, so the fixture is
  reproducible. The verification bar for #20 was met against Jellyfin 12.4.
- Jellyfin 12.x API facts the fixture relies on (discovered while building
  it, and mirrored by Mediarr's client code):
  - device identity travels in the standard `Authorization` header
    (`MediaBrowser Client="…", Device="…", DeviceId="…", Version="…"`) —
    authentication throws a 500 without it;
  - the login password field is `Pw`, not `Password`;
  - API auth uses `Token="…"` inside that same header; the legacy
    `X-Emby-Token` header is rejected (Mediarr sends both, so 10.x keeps
    working — 10.x itself is not covered by this fixture);
  - a dashboard API key is not attached to a user: `/Users/me` answers it
    with 400 (401 to the legacy header alone), while authenticated
    `/System/Info` accepts both API keys and user access tokens — so
    Mediarr's connection probe validates credentials there (#81);
  - library creation takes query parameters (`name`, `collectionType`);
    media paths are added via `POST /Library/VirtualFolders/Paths`;
  - the first-run wizard is scriptable: `GET /Startup/User` (initializes the
    first user), `POST /Startup/User` (one-shot name+password),
    `POST /Startup/Complete`. Wait for `GET /Startup/User` to answer 200
    before touching it — early boot 503s, and `Kestrel` answering
    `/System/Info/Public` is not a readiness signal.
  - recursive `/Items` results include container items (`Folder`, `Series`,
    `Season`), so item counts run higher than the number of real media files.
- Plex is verified via unit fixtures only until a real Plex server is
  available (recorded decision); this fixture covers Jellyfin.
- The fixture is always fresh: `up` removes any previous container, config
  volume and media tree first (the wizard is one-shot per config volume).
  Credentials are handed to the runner via a 0600 file inside the fixture
  workdir, never via command lines or logs.

## Troubleshooting

- `--keep` preserves everything; inspect with
  `docker compose -p mediarr-e2e logs`, `docker logs mediarr-e2e-jellyfin`.
- If a run dies mid-way, clean with `library-sync-e2e.sh`'s preflight (it
  always starts clean) or manually:
  `docker compose -p mediarr-e2e -f compose.yml down -v && scripts/e2e/jellyfin-fixture.sh down`.
- Jellyfin rejecting the fixture's first-run calls usually means the
  container was reused with a stale config volume — `down` then `up`.