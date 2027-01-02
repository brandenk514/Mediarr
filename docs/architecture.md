# Architecture overview

Mediarr is one modular application: a single Express API server, a single
React SPA, one Postgres, and one Redis — with each media type implemented as
a **module** that plugs into the same contract. This page explains how the
pieces fit together; the [operations pages](/operations/deployment) cover
running it in production.

## At a glance

- **One app instead of five.** TV, movies, music, and books are modules
  (`modules/*`) implementing a shared module API — not separate services.
  New media types (audiobooks, podcasts) arrive the same way.
- **Postgres is the source of truth.** Users, libraries, metadata, settings,
  and encrypted credentials live there; the schema is
  migration-versioned and migrations run on server startup.
- **Redis holds runtime state.** Login sessions, BullMQ job queues, and
  caches — everything rebuildable, nothing durable.
- **The web container is the only public entry point.** nginx serves the SPA
  and proxies `/api` to the server; the server, Postgres, and Redis stay on
  the internal Docker network.

## Monorepo map

| Workspace | Role |
|---|---|
| `apps/server` | Express 5 API: auth, sessions, media folders, indexers, module registry, queue worker, startup migrations |
| `apps/web` | React + Vite + Tailwind SPA (dark, artwork first; shared parts in `src/components`), built to static files and served by nginx |
| `packages/shared` | Zod schemas + DTOs shared by server and web — the wire contract |
| `packages/db` | Drizzle ORM schema, client, and migrations |
| `packages/module-api` | The `MediarrModule` contract every media module implements |
| `packages/queue` | BullMQ queue/worker wrappers + Redis URL parsing |
| `packages/tmdb` | TMDB v3 transport (URL building, credentials, throttle, bounded cache) shared by the TV/movies metadata clients and Discover |
| `modules/tv` … `modules/books` | The four media modules: TV, movies, music, books |
| `modules/discover` | Discover: titles from TMDB, each with its status in the library |
| `docs` | This documentation site (VitePress) |

The root `npm run build` encodes the dependency order: shared → db →
module-api → queue → tmdb → modules → server → web.

## The module system

Every media type implements `MediarrModule` from `@mediarr/module-api`:

- a **descriptor** — a stable machine `id` (`tv`, `movies`, `music`,
  `books`), a display `name`, and a `description`;
- `createRouter(ctx)` — returns the module's Express router;
- an optional `onStartup(ctx)` hook, awaited at boot.

The server mounts each module router at **`/api/v1/modules/:id`** behind
authentication, and `GET /api/v1/modules` lists the registered modules
(descriptors + mount paths). Module data is user-scoped content: nothing
under `/modules` is public.

The `ctx` a module receives carries the Drizzle `db`, a minimal `logger`, an
`enqueueJob` function for queue work, and — when indexers are configured —
`indexerSearch` for release search. A new media type is a new workspace
implementing this contract; the server discovers and mounts it at startup.

## API namespaces

Every route under `/api/v1` sits in one of three tiers (normalized pre-1.0
in issue #205, from the settings/API structure decision in #117):

| Tier | Path | What lives there | Access |
|---|---|---|---|
| Global infrastructure | `/api/v1/<resource>` | `health` (public), `auth`, `users`, `indexers`, `root-folders`, `library-scans`, `library-match`, `unmatched-files`, `title-files`, `stats`, `home`, `search`, `calendar`, `playback`, `reading`, `progress`, `requests`, `watchlist` | mixed — health is public, `stats`, `home`, `search`, `calendar`, `playback`, `reading`, `progress`, `requests` and `watchlist` any signed-in user; the rest are admin-only |
| Module configuration | `/api/v1/<module>/…` | naming, quality-profile management and assignment, monitored toggles, refresh / regrade triggers — e.g. `/api/v1/tv/naming`, `/api/v1/movies/quality-profiles` | admin-only |
| Module content | `/api/v1/modules/<id>/…` | user-facing reads: libraries, metadata lookups, release search | any signed-in user |

Most of what any signed-in user may call only reads. **`progress` is the first
that users write to**: it holds what each of them watched and read, across all
modules. Its routes work on the signed-in user's own rows and take no user id,
so nobody can read or change those of someone else, admins included. See
[Progress](#progress).

The tier split follows a **"two-or-more modules" rule**: a resource or
setting needed by two or more modules — or by none — is **global**
infrastructure at the top level; something belonging to exactly one module
lives under that module's prefix. Quality profiles follow the same split:
profile *management* is module-scoped CRUD
(`/api/v1/<module>/quality-profiles`), while per-item *assignment* stays on
the module prefix next to the entity it assigns to — a profile to a series,
movie, artist, or author.

The old flat paths from before the normalization (`/api/v1/quality-profiles`,
`/api/v1/movie-quality-profiles`, …) now 404 — Mediarr is pre-1.0, which is
what makes the breaking URL change acceptable.

## Settings architecture

Admin configuration lives in one **tabbed settings area** at `/settings`
(Sonarr/Radarr-like; decision #117, UI split #206) instead of scattered
across module pages:

| Tab | Contents |
|---|---|
| **General** | for admins, which modules are shown (#166) and the limits for converting videos; for everyone, API tokens, and system health with the version |
| **Infrastructure** | media folders with "Scan now", when Mediarr looks for new files (#645), indexers, download clients, download import; for a library from before the scans also [matching it](#matching-an-older-library) |
| **Unmatched files** | the files whose title Mediarr is not sure about, and those it ignores (#645) |
| **Activity** | the scans that are running or waiting, with "Stop" (#645), what every download client holds, recent imports, and the library jobs that can be started by hand (#600) |
| **Backups** | the backups with download and delete, their schedule, and what to know before a restore (#571) |
| **Users** | every user with their role and password (#599); for anyone but an admin it is called **Account** and shows only themselves. Below, everyone chooses the regions and languages of their own Discover (#522) |
| **Discover** | what Discover shows: regions, languages and what is hidden (#522) |
| **TV, Movies, Music, Books** | quality profiles and file names — plus matching episodes by file name on the TV tab |

Tabs are deep-linkable (`/settings/tv` and friends). The module tabs derive
from the server module registry intersected with the web's
`SETTINGS_MODULE_IDS` list, so a registered module without web settings gets
no tab. Non-admins see General and Account; the other tabs still answer by
address with an "Only admins can…" message.

**Activity** asks every download client separately, every five seconds while
the page is visible, so a client that does not answer leaves the others'
downloads alone; its own stay as they last were. A client that refuses the
sign-in is not asked again by itself, because qBittorrent blocks an address
after five failures. `GET /api/v1/download-clients/:id/torrents` also says which
torrents Mediarr started, going by its grabs, for which kind of media, and
which it imported.
Removing a download only takes it out of its client; files are never deleted.
Every group on the page is a component of its own.

Module visibility (#166) is a **global setting**: the hidden-module list
lives under the `modules.hidden` settings key and is served by
`/api/v1/modules/visibility` — readable by any signed-in user (the web
renders its navigation and module tabs from it), admin-only to write. Hiding is presentational: direct URLs, module APIs and
background jobs keep working for hidden modules, and the registry listing
stays unfiltered so an admin can always un-hide. The server
leaves hidden modules out of its cross-module answers only: they have no row
on Home (`/api/v1/home`, #587) and are never featured there, and the search
for the whole library (`/api/v1/search`, #588) does not find them; hidden
modules drop out of `/api/v1/stats/overview` and its totals and of
`/api/v1/stats/history`'s default module scope (#261/#263, decision #510),
while `/api/v1/stats/:module` — and history asked for one module by name —
still answer for a hidden module, like every other module surface. The daily
`stats.snapshot` job likewise records hidden modules, so un-hiding one
leaves no gap in its charts.

The global-vs-module split mirrors the API rule: settings used by
two-or-more modules are **global** (Infrastructure tab, top-level routes);
settings belonging to one module live on that module's tab and under
`/api/v1/<module>/`.

Two storage patterns back all of it:

- **One generic `settings` table** (key + jsonb value) with **dot-namespaced
  keys** — `<module>.<setting>`, e.g. `tv.episode-naming-format`,
  `movies.naming-format`, `tv.filename-series-attribution`, `modules.hidden`.
  A new module setting adds a key, never a new table.
- **One shared `quality_profiles` table** with a `module` discriminator and
  `unique(module, name)` — the four modules share the profile *shape*, not
  four tables. Each module's seeded default ("Any") is deletion-protected
  and is the fallback whenever an assignment is missing.

Both are built as **one implementation parameterized per module**, never
per-module copies: on the server, a shared store/service/route factory
(`apps/server/src/quality-profiles`) driven by per-module definitions
(`modules.ts`); on the web, one generic profile manager and naming manager
driven by `apps/web/src/pages/settings/module-config.ts`. A new media type
(such as audiobooks and podcasts in M24) adds a definition to each
side — not another copy of the code.

## Request path

```text
browser
  → your reverse proxy (TLS termination — see deployment)
  → web container: nginx :80  (published as MEDIARR_PORT, default 8080)
      ├─ static SPA (Vite build, history fallback)
      └─ /api/*  →  server:3001   (Host preserved — the CSRF guard needs it)
  → server: Express 5
      ├─ helmet security headers
      ├─ Origin/Host CSRF guard (all non-GET methods)
      ├─ request logging with cookie/authorization redaction
      ├─ zod-validated JSON bodies (1 MB cap)
      └─ /api/v1 routes: health (public), global infrastructure
         (auth, users, indexers, root-folders, library-scans,
         stats), /<module>/ config surfaces, modules/:id module content
  → Postgres (Drizzle ORM)  +  Redis (sessions, BullMQ)
```

Everything lives under `/api/v1`; health is the only public endpoint — the
rest require a session, and most require admin. New routes follow the
[API namespace](#api-namespaces) tiers. Errors answer a
stable envelope — `{ "error": "<reason_code>" }` with a static reason code;
upstream bodies, URLs, and values never leak into responses. The full
contract is inventoried in the
[stability contract](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#stability-contract).

## Auth and sessions

- Signing in sets the `mediarr_session` cookie: httpOnly, `sameSite=lax`,
  secure in production unless `ALLOW_INSECURE_HTTP` is on, 7-day TTL. The token is 32 random bytes; sessions
  live in Redis.
- Two roles: `admin` and `user`. Every signed-in user gets module reads
  (libraries, metadata lookups, release search); everything that changes
  configuration — media folders, indexers, quality profiles,
  naming, users — is admin-only.
- Changing a password, changing a role, or deleting a user bumps an auth
  epoch that invalidates all of that user's *other* sessions at once.
- An admin can set a password for someone else, confirmed with the admin's own
  password. API tokens keep working after any password change.
- The only rate-limited surface is checking a password: signing in, and the
  two routes that change one. Signing in counts per IP **and** per username;
  confirming your password while signed in counts per user, apart from sign-in,
  so failed sign-ins by others cannot block it. Both have an escalating lockout
  (`LOGIN_*` configuration knobs), and an admin's new password for someone
  forgets that user's failed attempts.
  There is no global API rate limiter — the deployment assumption is a
  trusted network behind a proxy.

## Background work

The job types registered in `JOB_NAMES` (`packages/queue`) run mostly on
one BullMQ queue (`mediarr`) with a single worker (concurrency 2): the
platform jobs (`indexer.health`, `download-client.health`, `root-folder.check`,
`download.import`, `backup.create`, `stats.snapshot`) and the per-module
jobs — `regrade` and `wanted-search` for each of the four
modules, plus TV and movies `metadata-refresh`.

Work that is slow, or that opens media files, gets a queue and worker of
its own so it cannot hold up the shared worker:

| Queue | Jobs |
|---|---|
| `mediarr-library-scan` | Scans of the media folders (`root-folder.scan`), one at a time — one can take hours, and a scan that a restart cuts off starts again with the server, with the folder or the confirmed number it was asked for — plus `library-scan.sweep`, the scheduled sweep of every root folder (#647) |
| `mediarr-audiobook-scan` | `audiobooks.scan` — groups the files a library scan recorded into audiobook books (#404), one at a time, then reads each book — probing the audio files and the sidecars beside them and folding every source in the precedence setting's order into the book's metadata (#405); scans of audiobook folders start it, so a scan of another medium does not run it, and the rows it writes persist, so a restart leaves the library as the last scan left it |
| `mediarr-media-files` | `media-file.read` — reading what is inside the files takes longer still |
| `mediarr-library-identify` | `library-file.identify` — provider calls pace a library-wide run far longer than a scan (#640) |
| `mediarr-artwork` | `artwork.refresh`: finds [covers](#covers); a new library asks the providers for hours (#644) |
| `mediarr-metadata-refresh` | Music and books `metadata-refresh` — an album or an edition is one provider call each, and a large library makes the sweep run for hours (#596) |
| `mediarr-wanted-get` | `wanted.get` — titles that an admin gets by hand, so that they do not wait behind the other jobs (#595) |
| `mediarr-email` | `book.send`: sends a book to an [e-reader](/modules/books#sending-books-to-an-e-reader); a mail server can take minutes for a large file (#442) |

Scheduled work (idempotent schedulers, re-armed on every boot):

| Job | Cadence |
|---|---|
| `indexer.health` | hourly — plus a check at every boot, an hour being too long to show pre-restart results |
| `download-client.health` | every 5 minutes |
| `root-folder.check` | every 5 minutes — plus a check at every boot; a disk can go away or turn read-only long after the folder was saved (#604) |
| `download.import` | every 5 minutes — checks every client for finished torrents and places their files |
| `tv.wanted-search`, `movie.wanted-search`, `music.wanted-search`, `books.wanted-search` | every 15 minutes each — the auto-search sweeps |
| `tv.metadata-refresh`, `movie.metadata-refresh` | every 24 hours — only when a TMDB key is configured |
| `music.metadata-refresh`, `books.metadata-refresh` | every 24 hours — no configuration needed |
| `media-file.read` | every 6 hours, after every scan and at startup — reads only files that are new or changed |
| `library-file.identify` | every 6 hours, after every scan and at startup — identifies the files that carry no title yet (#640) |
| `artwork.refresh` | every 6 hours, after files were identified and at startup (#644) |
| `stats.snapshot` | every 24 hours (daily `library_stats_daily` rollup — history only; current stats stay live-computed) |
| `library-scan.sweep` | from the settings (#647): daily or weekly at a chosen time, or every 12 hours — daily at 04:00 by default |
| `backup.create` | from the settings (#570): daily or weekly at a chosen time — off by default |

Everything else is on demand: admin triggers enqueue refresh/regrade
jobs behind fixed dedupe ids (repeat clicks collapse into the running job),
and editing, deleting, or reassigning a quality profile automatically
enqueues the affected module's regrade job.

## Data model (short version)

- **Platform:** `users`, `indexers` and `download_clients` (credentials encrypted
  AES-256-GCM with `CREDENTIAL_KEY`), `root_folders` (configured in
  Settings; whether each can be reached is checked in the background and kept
  in memory), `library_files` (the media files found in them, and the title
  that each belongs to),
  `library_file_details` (what is inside each), `artwork` (which cover each title
  has and where it came from; the pictures are in `ARTWORK_DIR`), `library_scans` (the latest
  scan of each), `library_stats_daily` (one row per module per UTC day —
  the statistics page's history, written by the `stats.snapshot` job), and
  a generic `settings` table (key + jsonb value; keys are
  dot-namespaced per module). The mail server is in it under `email.server`, its
  password encrypted like the others.
- **Per user:** `api_tokens`, `title_progress` (how far a user is in an episode,
  movie, album, book or audiobook, and whether it was played), `title_not_interested`,
  `title_bookmarks` and `listening_sessions` (when a user listened to an audiobook).
  All of it is deleted with the user, and with the title. `watchlist_titles` is
  what a user wants to remember; it is deleted with the user only. `ereaders` holds
  each user's own e-readers and, without an owner, the shared ones, with `ereader_users`
  for who may use those. `ereader_sends` is what was sent to them.
- **Requests:** `media_requests`, what users asked for and what an admin decided.
  They are deleted with the user who asked, but not with the title.
- **Per module:** series/seasons/episodes (TV), movies, artists/albums/
  tracks (music), authors/books/editions (books) — plus shared
  `quality_profiles` rows: one table with a `module` discriminator, not
  four per-module tables (#205).
- Schema changes ship as Drizzle migrations applied on startup. CI's
  `upgrade-path` job exercises the real upgrade from the latest stable release tag
  on every pull request.

## Progress

`/api/v1/progress` remembers what each user watched, read and listened to (#607, #417).
It belongs to Mediarr's own episode, movie, album, book or audiobook and not to a file, so it survives
a rescan and a better file. When an import finds the files of a book or an album
to be of another one and deletes the old title, the progress moves to the new one.

| Route | What it does |
|---|---|
| `POST /progress` | saves a position: a time for video and audiobooks, a place for a book |
| `POST /progress/played` | marks a title, a season or a series as played or not played |
| `POST /progress/reset` | forgets position and played, as if the title had never been started |
| `POST /progress/not-interested` | takes a title off what to continue, or puts it back |
| `POST /progress/undo/:undoId` | puts back exactly what one of the three above changed |
| `GET /progress/continue` | what to go on with, the latest first; Home leaves out audiobooks until they have a page (#413) |
| `GET /progress/lookup?titles=movie:<id>,series:<id>` | the user's progress in up to 100 titles at once, and what Play opens for each: tiles, search and the calendar use it |
| `GET /progress/:type/:id` | the user's progress in a title; `series` lists its episodes |
| `GET /progress/audiobook/:id/bookmarks` | the user's bookmarks in an audiobook, in its order |
| `POST /progress/bookmarks` | adds one, with a note or without; `PATCH` and `DELETE /progress/bookmarks/:id` change its note and delete it |
| `GET /progress/sessions` | when the user listened to what, the latest first; `type` and `id` for one title, `limit` and `offset`. `DELETE /progress/sessions/:id` deletes one |

- **Played** is set from 90 % on, or by hand. The title then has no position any
  more, except for a book: it counts as read, but keeps its place until the last
  page. Audiobooks have a rule of their own, below. When a file holds several episodes, all of them count as played.
- **Audiobooks** are played when 10 seconds or less are left, as in audiobookshelf.
  With `playedFromPercent` in `/api/v1/audiobooks/settings` they are also played from
  that percentage on, but keep their position until those last 10 seconds. Another
  percentage counts from the next position on: what was played stays played, and who
  is in the middle of a book stays there. Positions are
  in the whole book, whose length is the one that Mediarr read from its files, whatever
  the player says. While Mediarr does not know it, because a file is new or cannot be
  read, a book becomes played by hand only, and the length from the player is just for
  the progress bar.
- **Lists of audiobooks** at `/api/v1/modules/audiobooks/books` take `progress`
  (`notStarted`, `inProgress` or `played`) and sort by `progress` and `listened`, the
  time the user last listened. A book that is listened to again is in progress.
- **Listening sessions** come with `POST /progress`: the player chooses an id when it
  starts and sends the whole session with each position, so a lost or repeated update
  does no harm. It is kept also when a newer position is there already, and never
  has more listening than time has passed. Deleting one leaves the position alone.
- **Several devices:** each update says when it was recorded, and one that is
  older than what is stored is ignored. A time in the future counts as now.
  Marking a title by hand counts as an update too, also when it changes nothing.
- **To continue**, a series has its unfinished episode, or else the first one
  not played after the episode finished last. While that one has no file, the
  series is left out, even if a later episode is there. Specials are not part of
  the order. The series takes its place in the list from what was played last,
  also when that is not the unfinished episode.
- **Not interested** also keeps a title from being featured on Home. The position
  is kept. Playing the title again ends it; a new episode does not.
- **Undo** works for an hour. It leaves alone what was played in the meantime.

## Playing files

`/api/v1/playback` plays episodes, movies, music and audiobooks, and `/api/v1/reading` serves books.
Both are for every signed-in user, and neither takes or returns a path.

| Route | What it does |
|---|---|
| `POST /playback/sessions` | starts playing a title. The browser says which formats it knows, and the answer has the address to play, the tracks and the qualities |
| `GET /playback/sessions/:id/stream` | the file as it is, in parts (`Range`) |
| `GET /playback/sessions/:id/hls/:name` | a converted title: HLS with MP4 segments |
| `GET /playback/sessions/:id/subtitles/:subtitlesId` | subtitles that are text, a piece at a time |
| `POST /playback/sessions/:id/keep-alive`, `DELETE /playback/sessions/:id` | keeps the session, or ends it |
| `GET /playback/episodes/:id/next` | what comes after an episode |
| `PUT /playback/preferences` | the languages for sound and subtitles |
| `/playback/settings`, `/playback/hardware` | limits for converting and the graphics card, for admins |
| `GET /reading/editions/:id/file` | an EPUB or PDF |

- **As little work as possible:** the file as it is, else packed anew, else with other
  sound, and only then with another picture. When a movie has several files, the one with
  the best quality plays, whatever the browser knows.
- **An audiobook** plays as one book, whatever files it has (#418). The position to start
  from is in the whole book, or where the user stopped if there is none, and the answer
  has the chapters and where each file begins. A session plays one file; the player names
  the next one that is `playable` in `part`, also ahead of time, and the book is over when
  there is none. A file that only the last scan missed keeps its place in the book, so that
  saved positions stay right, and is passed over. When many files have yet to be read, the
  answer is `503 still_reading`, and the player asks again. Position and listening time are
  saved with `POST /progress`.
- **Converting** runs one ffmpeg for each viewer. It is paused when it is about 90 seconds
  ahead, and what was seen is deleted. Going elsewhere in the film starts a new one.
- **Sessions** are in memory and belong to one user. Without a sign of life they end after
  five minutes, and a conversion with them. Signing out alone does not end them sooner, but each
  request needs a signed-in user who may see this media type, and while a file is being
  sent, Mediarr keeps checking that.
- **Opening a file:** the stored path has to be inside a media folder, and so does the
  real one after following links. Whether a folder is offline is known for each, so a disk
  that hangs does not hold up the others. Only admins are told what is wrong with a file.
- **ffmpeg and ffprobe** get the open file and not its path, are told to open nothing else
  (`-protocol_whitelist fd`), and run without a shell and without being passed the server's
  environment. They are not in a sandbox: they run as the server's user.
- **A book** is shown in the browser without its scripts.

[Playing media](/playing) is the guide for whoever runs the server.

## Requests

With `/api/v1/requests`, users ask for a movie, series, album or book that is not
in the library, and admins decide (#343, #616).

| Route | Who | What it does |
|---|---|---|
| `POST /requests` | everyone | asks for a title, by `module` and `tmdbId`, or `providerId` for `music` (a release group of MusicBrainz) and `books` (a work of OpenLibrary); an admin's own request is approved at once |
| `GET /requests` | everyone | one's own requests, the newest first; `scope=all` lists everyone's, for admins only; `status`, `library`, `limit` and `offset` narrow it |
| `DELETE /requests/:id` | everyone | takes back one's own request while it is pending |
| `POST /requests/:id/approve` | admins | adds the title to the library, monitored |
| `POST /requests/:id/decline` | admins | declines it; the title can be requested again |
| `POST /requests/:id/undo` | admins | makes a decided request pending again |

- **One title** is pending only once, whoever asks. A title in the library cannot
  be requested, with a file or without. A user can have 25 requests pending, not
  counting those of modules that are hidden.
- **Approving** uses the same add flow as the MCP tools. When it fails, the
  request stays pending and the answer says why. `title_conflict` means that a
  title in the library without a TMDB match may be the same one: an admin has to
  identify that first. When an admin's own request cannot be approved at once,
  the answer has the reason in `approvalError`.
- **An album or a book** comes with its artist or author. One who is new to the
  library is added and monitored, but only the requested title is added with them,
  so nothing else is downloaded. A title of several goes to one whom the library
  has, a monitored one first. One who is there keeps their quality profile; when
  they are not monitored, the answer is `creator_not_monitored`. Undo removes an
  artist or author whom the approval added, unless they have other titles by now.
- **The same name** by the same artist or author counts as the same title, because
  imports and searches know albums and books by name. An artist has one album of
  each title, whatever the year. A book from another year is another book only when
  the library's one has its OpenLibrary key: until then its year may be that of the
  edition. A title that a path cannot hold, such as "?", is refused with
  `unusable_title`.
- **Undo** of an approval removes the title again. It is refused when the title was
  in the library before, has a file, or had anything grabbed for it. A decision
  cannot be undone either while the library has the title in another way, such as
  through a later request.
- **Whether it can be watched** is not stored: each request comes with the status
  that the library has now. `library=on_the_way` lists only those whose title is in
  the library without a file, `library=ready` those with something to watch.

## Watchlist

With `/api/v1/watchlist`, each user keeps a list of movies and series to remember,
in the library or not (#533). Every route is about one's own list. Nobody can read
or change someone else's, admins included.

| Route | What it does |
|---|---|
| `GET /watchlist` | the titles, the last added first, with what the library has of each; `q`, `limit` and `offset` narrow it |
| `GET /watchlist/ids` | the `module` and `tmdbId` of every title, for the buttons on the covers |
| `PUT /watchlist/:module/:tmdbId` | adds a title, and answers whether it was `added`; one that is on the list already keeps its place |
| `DELETE /watchlist/:module/:tmdbId` | removes a title, and answers an `undoId`, or null when it was not on the list |
| `POST /watchlist/undo/:undoId` | puts a removed title back in its place; works for an hour |

- **Adding** requests nothing. The title, date and pictures come from the library,
  or from TMDB for a title that is not in there, and stay as they were then.
- **A list** holds up to 1,000 titles. Those of a hidden module are left out of
  `GET /watchlist` until it is shown again.

## Discover settings

What Discover shows is configured under `/api/v1/discover` (#522). The titles
themselves are on `/api/v1/modules/discover`.

| Route | Who | What it does |
|---|---|---|
| `GET`, `PUT /discover/settings` | admins | the regions, languages and what is hidden, for everyone |
| `GET`, `PUT /discover/preferences` | everyone | one's own regions and languages, where null follows the admin's, together with the admin's |

- **Stored** in `settings` under `discover.*`, and in `user_preferences` under
  `discover.titles`. The region for release dates is `movies.release-date-country`,
  which the metadata refresh reads as well (#519).
- **Unknown codes** answer 400. One that is stored anyway counts as not set.
- **The cache** of TMDB's answers goes by the address, which holds the region and
  the languages, so no user gets a list made for another. Trending has no filter
  by language at TMDB; the server applies it to the answer.
- **Hiding** happens after the cache. A page keeps its number and the number of
  pages, so an empty one is not the end of the list. `hideInLibrary=true` or
  `false` on a list goes before the setting.
- **Filters** (#523) of `GET /modules/discover/browse` are `DISCOVER_FILTERS` in
  `packages/shared`. An unknown value, a range in the wrong order, and a filter that
  the type does not have answer 400 without a request to TMDB's lists. An age rating
  is first looked up in TMDB's list for the region. `/services`, `/ratings`,
  `/keywords`, `/studios` and `/networks/:id` next to it serve the filter panel.

## Library scanner

The library comes from your media folders (#636). Which names are recognised is in
[folders and file names](/media-folders). A scanner lists the media files of each root folder in
`library_files`. In the interface a root folder is a "media folder". A scan
starts when a folder is added, on the schedule, when files change on the disk,
and from **Settings → Infrastructure**, which sends `POST /api/v1/library-scans`
with `{"moduleId": "tv"}` or `{"rootFolderId": "…"}`. `GET /api/v1/library-scans`
answers the latest scan of every root folder, how far a running one is, and how
many files are in the library, unmatched, ignored or still to be looked up.
`POST /api/v1/library-scans/<root folder>/stop` stops a scan, or takes a waiting
one off the list; it answers `not_running` when there is none.

- **It only reads.** A scan changes no file and no modification time, and only
  writes to the database what changed.
- **It leaves out** hidden files and folders, folders that hold an empty file
  named `.ignore`, system folders of NAS devices, unfinished downloads, and for
  TV and movies also samples, trailers and extras. Patterns in an `.ignore` file
  are not read: such a folder is scanned as a whole.
- **Moved and renamed files keep their row.** They are recognised by their
  inode, size and modification time, or else by their name, size and
  modification time. A copy that does not keep the time counts as a new file.
- **Missing files** are marked by the first scan that does not find them, and
  count as gone after the second.
- **A missing disk is not a missing library.** A scan of a folder that is empty,
  cannot be read or goes away in between marks nothing. When more than 10 files
  and more than 20 % of a root folder are gone at once, the scan stops with
  `many_missing` until an admin confirms it in Settings, or with
  `POST /api/v1/library-scans/<root folder>/confirm-missing`.
- **A stopped scan** keeps the files it found and marks nothing as missing.

### Covers

Mediarr finds and keeps covers itself (#644). It takes the first that there is:

| Title | Where from |
|---|---|
| Album | a picture named `cover`, `folder` or `front` in its folder, the one inside its music files, the [Cover Art Archive](https://coverartarchive.org) |
| Book | the same names, or that of the book's file, in its folder; the one inside an EPUB; [Open Library](https://openlibrary.org) |
| Audiobook | the same names in its folder, or above the disc folders inside it; the cover inside its audio files; Audible's cover of the book's ASIN, via Audnexus (#410) |
| Artist | `artist`, `folder`, `poster` or `cover` in the folder above the albums, or else the cover of an album |
| Movie, series | the poster and backdrop of TMDB. Only for a title without them: `poster`, `folder` or `cover`, and `fanart` or `backdrop`, in its folder. For movies also `<file name>-poster` and `<file name>-fanart` |

- **Pictures** are JPEG, PNG, WebP or GIF files of up to 20 MB and 40 megapixels.
  What a file is called does not count, only what is in it, and SVG is refused.
- **A folder with several titles** says nothing about which of them its `cover.jpg`
  belongs to, so there only pictures with a title's file name are used.
- **Nothing is written** to the media folders. ffmpeg makes smaller JPEGs, which
  are kept in `ARTWORK_DIR` with a folder for each module. The folder can be emptied
  at any time: Mediarr fills it again.
- **The providers are asked slowly**, one question every one to three seconds, in
  the background. No page waits for them, and a title without a cover shows its
  placeholder. A title they have no cover of is asked for again after 30 days.
  One that got no answer is asked for again in the next run, after all the others.
- **A new picture** in a folder is found within a day, or as soon as a file next to
  it is new.
- **A cover set by hand** (#410) — picked from the provider's results, uploaded,
  or set by an address on the open web — lives under `/api/v1/audiobooks`, for
  audiobooks and their authors. Scans and the matching leave it alone until it
  is removed. An address is checked like any upload: never an internal one, on
  the first request or on a redirect. The volume stays disposable: losing it
  brings the automatic covers back, and a hand-set one is gone until it is set
  again. Author images are set by hand for now — an author row carries no
  provider key until the matching (#409) stores one.

`GET /api/v1/artwork/<kind>/<title>/<cover or backdrop>` serves them to signed-in
users.

### Unmatched files

A file whose title Mediarr is not sure about waits in **Settings → Unmatched
files**, with the reason. An admin says which title it is, or that Mediarr should
ignore it. The **Manage** tab of a title lists its files, moves one to another
title with "Wrong title", and scans only the folder of this title. None of this
moves or changes a file on the disk.

- **A choice lasts.** Later scans keep it, also when the file is moved or
  renamed. Undo puts the file back as it was, with its reason and its
  guesses, and takes back what the match added to the library.
- **Season and episode** still come from the file names when a series folder is
  matched. A file whose name does not say which episode it is stays on the list
  until someone fills in the numbers.
- **A title that loses its last file** this way is no longer monitored, so that
  Mediarr does not download it again.
- **API**, for admins: `GET /api/v1/unmatched-files?list=tv` (or `movies`, `music`,
  `books`, `ignored`), `POST /api/v1/unmatched-files/match`, `/undo`, `/ignore` and
  `/stop-ignoring`, and `GET /api/v1/title-files?module=…&titleId=…`. One request
  matches up to 2,000 files, or ignores up to 20,000.

### What is inside the files

After a scan, a background job runs ffprobe on every new or changed file and
stores its length, container, video, audio and subtitle tracks, and for music the
tags, in `library_file_details`.

- **Slow on purpose.** One file at a time, with a rest after each that is as long
  as the file took. The table shows what is left, so a restart loses nothing.
- **Read again** when the size or date changes, or when a new version of Mediarr
  reads more (`READER_VERSION`).
- **A file that cannot be read** is stored with a reason, such as
  `not_recognized` or `timed_out`, and the job goes on. Reasons that may have
  been the disk's fault are tried again after a day. When a folder does not
  answer, nothing is stored about its files, and the next run starts after the
  file where it stopped, in case only that one hangs.
- **Files are untrusted.** ffprobe gets the open file instead of its path, may
  open nothing else, neither files nor addresses, and knows no playlist formats.
  It runs without a shell and without the server's environment, and is ended
  after 30 seconds.
- **Not read:** HDR10+ is stored as HDR10, and the MusicBrainz recording id of
  MP3 files is missing, because ffprobe does not give either.

## Matching an older library

Versions up to 0.11 could take the library from another program instead of the media
folders. Its titles are matched to the files in the media folders once (#648), in
`apps/server/src/library-match/`. The setting `library.match` says how far that is:
`match`, `review` or `done`; an install without the setting has nothing to match.
The upgrade keeps where the files were in `library_old_files`. Everything is for
admins, under `/api/v1/library-match`:

- `GET /check` compares and changes nothing. An old title belongs to the file at the
  same path, or to the one whose path ends the same after another start
  (`/data/movies/…` and `/media/movies/…`), or else to the file that a scan gave to
  the same movie, episode, track or edition. It answers `problems`; the blocking ones
  are a folder that is out of reach, not scanned completely or still being scanned, and
  an install without any media folder. Of two files with the same path in
  different media folders, the one whose folder is called the same is taken, and none
  when that says nothing either.
- `POST /` links the files in one transaction, while no import, search or
  identification runs (`library_busy` when one does not finish in time). A title that
  a scan had added next to the old one is joined with it. Titles without a file
  lose their old path and added date. When folders were not found or could not be
  opened, it needs `{"acceptMissing": true}`. When nothing of a media type was found,
  which also happens when its disk is not mounted, it needs `"acceptNothingFound": true`
  as well (`findsNothing` in the check says so): the files may be gone for good.
- **The searches wait.** Until `POST /start-searches`, the automatic search does
  nothing and "Get all" answers `searches_paused`, so that a folder that was forgotten
  does not lead to a library that is downloaded again. Getting one title works. Media
  types without a media folder are not searched either, and "Get all" answers
  `no_media_folder` for them.

## Indexers and release search

Indexers — admin-configured Torznab/Newznab/RSS/scraper sources — power
each module's release search. A query fans out per media type through
each category-aware indexer's category mapping (RSS feed and scraper
indexers are not category-filtered — a feed's configured URL and a
scraper definition's per-media-type mapping decide what they search);
results merge and dedupe, and a failing indexer degrades the response (its
error is reported alongside) instead of failing the search. Search returns
release metadata and download links; grabbing a result hands it to a
[download client](#downloads).

The scraper protocol's definitions are curated and code-reviewed: 1337x
(routed through the solver), The Pirate Bay's public JSON API and Nyaa
ship built-in; new sites are future definition files, never user-authored
selectors.

Cloudflare-protected sites can route through an optional self-hosted
[FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) solver:
configure its URL under Settings → Infrastructure and searches and health
checks retry challenged requests through the solver, reported with distinct
`solver_unreachable`/`solver_error` codes. Without a solver configured,
every request stays direct — the integration is strictly additive.

A site whose search rows link only to their detail page — 1337x —
declares the detail-page shape in its definition: grabbing a result
resolves the page through the solver at grab time (one round-trip per
grab, gated to the indexer's own stored origin) and pushes the magnet the
page carries, recording the resolved info hash as the torrent's identity.
A page that carries no usable magnet fails the grab as `link_unresolved`,
and the item's auto-search tries another release. When the site is down or
blocks the request, the grab answers `indexer_unavailable` and records
nothing, so the release stays eligible for auto-search.

## Downloads

Transmission and qBittorrent are supported as download clients. A download
passes through three steps:

1. **Grab.** An admin picks a release from a module's release search, or
   auto-search picks one. Mediarr sends it to a download client, tagged with
   the module's category, and records it in the item's grab history.
2. **Download.** The client does the work. Every five minutes Mediarr checks
   its clients for finished torrents.
3. **Import.** Mediarr hardlinks the media files into the module's root
   folder (or moves them, if you choose that mode), named with the module's
   naming format, and links them to the item at once.

**Auto-search** runs every 15 minutes for each module. It searches up to 10
missing, monitored items per run and waits at least six hours before it
searches for the same item again, or a day after a download for it was
imported, if it is still missing something. It only takes releases that match the item
and its quality profile. It never replaces a file you already have.

**Get** and **Upgrade** search for one title right away, whenever it was last
searched for. Get also finds a movie that is not released yet. Upgrade takes a
release only when it is better than the file you have by the title's quality
profile. The better file is imported next to the old one, with its quality at
the end of its name, and the library uses the new one. Mediarr never deletes
the old file. An album keeps the tracks it already has in the release's format
and gets the others. **Get all** puts every missing title of a list at the
front of auto-search and starts it at once, though not more than once in 15
minutes per module, so that indexers don't block it. Each run takes 10 titles.

**Torrents you add yourself** are imported too, if their category in the
client names a module: `tv`, `movies`, `music` or `books`, or the matching
`sonarr`, `radarr`, `lidarr` or `readarr`.

The server has to be able to read the client's download folder: see
[Media & download paths](/operations/deployment#media-download-paths).

## Web UI

The SPA (React + TanStack Query) is what the [tour of the interface](/interface)
shows. It ships with the server at the same version; it is not a separate API.

- **Pages** are Home, Discover, one per media type, the calendar, statistics,
  requests, the watchlist, the search and the [settings](#settings-architecture).
  Hidden modules have no entry in the navigation.
- **A title opens in a pop-up** over the page that it was opened from, at an address
  of its own: opened directly, `/movies/:id` has the library behind it. Artists,
  authors, people and collections are pages. The video player and the book reader
  lie over both, so closing them returns to the same place.
- **The music player** stays in a bar at the bottom while the pages change.
- **Lists** of the library, of missing titles and of better versions can be searched
  and are shown a page at a time. The search, page and view are part of the address,
  so a list can be bookmarked and Back returns to it as it was. Their endpoints take
  the same optional parameters, `q`, `limit` (1–200) and `offset`; without them they
  answer with everything.
- **Colors and font** are theme tokens in `apps/web/src/index.css`, and shared parts
  are in `apps/web/src/components`. Pages define neither. The approved design is in
  [docs/design](https://github.com/brandenk514/Mediarr/blob/main/docs/design/README.md).

Three endpoints under `/api/v1` answer for all modules at once, to any signed-in user, and leave
hidden modules out:

| Route | What it answers |
|---|---|
| `GET /home` | the title in large (`featured`), what the user can go on with (`continue`), and rows with the 20 series, movies, albums and books added last. A row that fails says `failed` and does not take the others down. `needsMediaFolder` tells an admin of an empty library to add a folder |
| `GET /search?q=…` | the titles in the library that match, up to 20 of each kind: exact matches first, then those that start with the text. `truncated` says that there are more. Titles that are not in the library come from [Discover](/modules/discover#on-the-other-pages) |
| `GET /calendar?start=…&end=…` | releases in the library between two dates, at most 366 days: episodes, movies (in cinemas, digital and on disc), albums and books. `mediaType` (`tv`, `movie`, `music` or `book`) narrows it. Each has a `status`: `in_library`, `missing`, `not_out_yet` or `untracked` |

## What is not here yet

The roadmap (see the milestone table in the README) puts these further out:

- **Renaming existing files** — naming formats apply to files that download
  import places; files already in the library keep their names.
- **Automatic upgrades** — auto-search looks for missing items only; a better
  file is one press on Upgrade away.
- **Audiobooks and podcasts** — M24. The server already accepts folders with
  audiobooks, but nothing in the interface offers them until they have a page.
- **Finding subtitles** — M13. Subtitles inside a video or next to it can be shown
  already.
- **Downloads for watching offline** — planned for later.
- **TVDB metadata** — TMDB only for now, behind a provider interface that
  can add TVDB later.