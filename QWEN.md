# QWEN.md — Mediarr architecture & conventions

Context for AI sessions working in this repository. Read this before making
changes; it maps the pieces so you don't reinvent what exists.

## What this is

Mediarr: a self-hosted, modular media management suite (TV, Movies, Music,
Books) targeting Sonarr/Radarr/Lidarr/Readarr parity, with its own players and a
dark web app led by artwork. Postgres + Redis backed. TypeScript monorepo (npm workspaces). GPL-3.0.

## Repository map

```
apps/server        Express 5 API (auth, health, module registry, queue worker)
apps/web           React + Vite + Tailwind SPA (dark, artwork first; design in docs/design)
packages/shared    Zod schemas + DTOs shared by server and web (@mediarr/shared)
packages/db        Drizzle ORM schema, client, migrations (@mediarr/db)
packages/queue     BullMQ queue/worker wrappers + Redis URL parsing (@mediarr/queue)
packages/tmdb      TMDB transport shared by the TV/movies metadata clients (@mediarr/tmdb)
packages/module-api  The MediarrModule contract every media module implements
modules/tv         TV module (Sonarr parity)
modules/movies     Movies module (Radarr parity)
modules/music      Music module (Lidarr parity)
modules/books      Books module (Readarr parity)
modules/audiobooks Audiobooks module (audiobookshelf parity; M24 in flight)
modules/discover   Discover module: titles of TMDB, MusicBrainz and OpenLibrary with their library status (M20)
```

Build order matters: `shared` → `db` → `module-api` → `queue` → `tmdb` →
`module-tv` → `module-movies` → `module-music` → `module-books` →
`module-audiobooks` → `module-discover` → `server` → `web` (root
`npm run build` encodes this).

## Key design decisions

- **Sessions**: opaque 32-byte random tokens stored in Redis
  (`session:<token>` → JSON, 7-day TTL), sent as the `mediarr_session`
  httpOnly cookie. `apps/server/src/auth/sessions.ts` defines a `SessionStore`
  interface so session logic is testable without Redis.
- **API tokens (M16, #215)**: agents and programmatic clients authenticate
  with `Authorization: Bearer` tokens from the `api_tokens` table (SHA-256
  hashed at rest — high-entropy machine secrets, not bcrypt; plaintext shown
  once at creation). Bearer is accepted on every authenticated REST route and
  the MCP endpoint (`/api/v1/mcp`, slices #216+); tokens survive
  password/role changes and auth-epoch bumps — only explicit revocation or
  user deletion ends them. `apps/server/src/api-tokens/`.
- **Admin bootstrap**: first boot creates an admin from `ADMIN_USERNAME` /
  `ADMIN_PASSWORD` env when the users table is empty
  (`apps/server/src/db/bootstrap.ts`).
- **Credential encryption**: AES-256-GCM, key from `CREDENTIAL_KEY` (32-byte
  hex). `apps/server/src/lib/crypto.ts` — used for the credentials of
  indexers, download clients and the mail server. Format: `base64(iv).base64(tag).base64(ciphertext)`.
- **Modules**: implement `MediarrModule` from `@mediarr/module-api`
  (descriptor + `createRouter(ctx)` + optional `onStartup`). Registered in
  `apps/server/src/modules/registry.ts`, mounted at
  `/api/v1/modules/:id`. New media types = new `modules/<name>` workspace.
- **TMDB transport (#340)**: `packages/tmdb` owns the shared TMDB wire core —
  URL builder, v3/v4 credentials, timeout, throttle queue, bounded TTL cache,
  static error codes. The server builds one transport per process from
  `TMDB_API_KEY` and injects it into the TV/movies providers (module routes,
  worker jobs, MCP tools), so every caller shares one throttle and cache.
  Jobs use its `background` side, which waits where a user's lookup is
  refused; the modules keep their response schemas and domain mapping.
- **Email and e-readers (#442)**: `apps/server/src/email/` owns the mail
  server's settings and `sendEmail`, the only code that sends email; it
  reports an `EmailFailure` and never the server's own words, which can hold
  addresses. `apps/server/src/ereaders/` decides who may send which book
  where; the job `book.send` holds only the id of its `ereader_sends` row.
  Tests use the real SMTP server in `email/test-mail-server.ts`.
- **Media files (#604)**: whatever opens a media file, itself or through a
  program, first passes the stored path to `resolve()` in
  `apps/server/src/media-files/access.ts` and opens the path it returns.
  Filesystem calls on media folders outside an import go through the one
  `FsGate` of the process, so a dead network drive cannot use up libuv's
  threads. The state of each root folder comes from `RootFolderMonitor`.
  Server paths reach admins only: `redactPathsForUsers` strips `path` and
  `filePath` from the module routes and the MCP tools for everyone else.
- **Library scanner (#637)**: `apps/server/src/library-scan/` lists the media
  files of the root folders in `library_files`. It is the only code that walks
  media folders; what it leaves out is in `skip-rules.ts`, and which files
  belong to a module is in `media-files/media-types.ts`. It walks the disk and
  reads the table in the same byte order, so `path` is collated `"C"`. Only a
  row with `gone_at` is gone; `missing_since` alone may be a bad mount. To scan
  one folder, call `LibraryScanTrigger.scanFolder`. Work that adds rows itself
  sets `last_seen_at` to now, or a scan that is running takes them for missing.
  `LibraryScanControl` (`jobs.ts`) knows how far a scan is and stops it (#645);
  a stopped scan ends before the step that marks files as missing.
- **Look of the web app (M23, #581)**: the colors, the font and the side margin are
  Tailwind theme tokens in `apps/web/src/index.css`, which says what each is for
  (`bg-surface`, `text-ink-muted`, `border-line`). Shared parts are in
  `apps/web/src/components/`: `Button`, `fields.tsx`, `Dialog`, `TitlePopUp`,
  `TileRow`, `TileGrid`, `PosterTile`, `ListRow`, `Tabs`, `ViewPills`, `Switch`,
  `states.tsx` for loading, empty and failed, and `icons.tsx`. Settings pages also
  use `pages/settings/SettingsSection.tsx`. Pages do not define colors, buttons,
  fields or dialogs of their own, and do not use Tailwind's colors such as `zinc-*`:
  extend the shared part. `docs/design/README.md` has the approved screens. Yellow
  is for the main action, white for Play, Resume, Listen and Read.
- **Pop-ups and addresses**: a movie, series, album or book opens over the page that
  it was opened from, at an address of its own (`lib/pop-up.ts`). Link to one with
  `TitleLink`. Artists, authors, people and collections are pages.
- **Media folders in the web app (#645)**: the interface says "media folder",
  the code and the API say root folder. Reading them, their scans and the texts
  about both go through `apps/web/src/lib/library-scans.ts`.
- **Identifying files (#640, #641)**: `apps/server/src/library-identify/` runs
  over the files without a title; the rules are in `import/identify.ts` of the
  module. TV decides the series once per folder. A TV file that is `identified`
  but that no episode links to is a second version: each run offers it again,
  so it takes over when the episode's file is gone. It never takes over from a
  present file that was found later: a person or an upgrade chose that one.
- **Unmatched files (#645)**: `apps/server/src/unmatched-files/` is what a person
  decides about files: which title they are, or that Mediarr leaves them alone.
  `library_files.title_id` is the title a file belongs to, and `choice` says that
  a person chose it and how it was before, for Undo. Identification and scans
  must leave both alone; only another type for the media folder clears them. In
  the web app, `TitleChooser` asks which title files are, on the page and in the
  Manage tabs.
- **Libraries from before the scans (#648)**: `apps/server/src/library-match/`.
  `library.match` in `settings` says whether the titles of such a library still
  have to be matched to the media folders; no row means there is nothing to do.
  Until an admin has gone through the result, start a job that searches for wanted
  titles only through `work-gate.ts` there. `library_old_files` holds where the
  files were before.
- **What is inside a file (#605)**: `apps/server/src/library-details/` reads each
  file once into `library_file_details`. For a player, call
  `FileReader.details(fileId)`, which reads the file at once if need be. To read
  more from a file, extend `ffprobe.ts` and raise `READER_VERSION`; do not probe
  files elsewhere. ffmpeg's programs are run through `media-files/run-tool.ts`
  with the open file from `MediaFileAccess.open()`: a path, or the `file`
  protocol, would let a playlist open other files.
- **Covers (#644)**: `apps/server/src/artwork/` finds one picture for each title,
  in its folder, in its files or from a provider, and keeps smaller JPEGs in
  `ARTWORK_DIR`. The table `artwork` says which. Pages get the address from
  `artworkUrl` in `packages/shared` with the version from `artworkVersion` in
  `packages/db`; never put another service's picture address in a DTO for a title
  in the library. Everything that comes in is drawn anew by ffmpeg in `pictures.ts`,
  which opens the file again for each run: ffmpeg goes on reading where the last
  program with the same descriptor stopped. A provider's address, and each one it
  redirects to, has to be on the list in `provider.ts`.
- **Playback (#606)**: `apps/server/src/playback/` starts a session for a title
  and streams its file, under `/api/v1/playback/sessions`. Sessions live in
  memory, belong to one user and end after five minutes without a keep-alive.
  A long answer checks again who it is for: `req.checkSession`, and
  `createModuleAccess` in `setup/module-access.ts`, where the check of #557
  belongs.
  Read media files with the `read()` of `MediaFileAccess.open()`, and close them
  with its `close()`: both take their turn at the `FsGate`.
- **Playing audiobooks (#418)**: a session plays one file of the book.
  `playback/audiobook-parts.ts` says where each file begins; it must follow the rule
  by which `modules/audiobooks/src/reading/chapters.ts` lays out the chapters, and
  both take their files from `audiobookTimelineFiles`, or saved places would move.
  `playback/audiobook-files.ts` reads what the scan has not, without keeping the
  player waiting. In a session's answer, only the times in `audiobook` are in the
  whole book.
- **Converting (#609)**: `playback/plan.ts` decides how little has to be
  converted, `ffmpeg-args.ts` turns that into arguments, and `conversions.ts` runs
  one ffmpeg for each session, outside the job queue. It writes HLS segments from
  one position on; a viewer who goes elsewhere gets a new session with `replaces`.
  A session's time is therefore `conversion.startMs` plus that of the `<video>`.
  Its folder is made in `index.ts`, not in `createApp`, so that tests make none.
  With a graphics card (#610, #627), only reading and writing the picture changes:
  `DEVICE`, `DECODER`, `ENCODER` and `FOR_ENCODER` in `ffmpeg-args.ts`. When it fails before the first
  segment, `conversions.ts` starts again without it. `playback/hardware.ts` finds
  the cards, which are tried one after the other, knows what the drivers' messages mean and has the test for admins. A new kind of card
  needs an entry in `CONVERSION_HARDWARE`, in those lists, and its messages.
- **Subtitles and audio tracks (#611)**: `playback/tracks.ts` says which ones a
  title has and which to play, by what the user picked or `playback/preferences.ts`
  remembers. Text goes to the player a piece at a time, always as plain text;
  pictures are drawn into the video by the conversion. Subtitle files next to a
  video are found by `media-files/subtitle-files.ts` only, and languages are read
  by `media-files/languages.ts`. The numbers of tracks count only in the file with
  the session's `fileId`: a title can get another file while it plays. What a user chose for themselves goes in
  `user_preferences`, with a key of its own and no new table.
- **Video player (#608)**: `apps/web/src/pages/Watch.tsx` is the player,
  at `/watch/…` over the page it was opened from (`lib/watch.ts`), and
  `lib/video-player.ts` does the work: session, position, and starting over
  after a lost connection. It stays open from one episode to the next (#612), and
  with it full screen, speed and other choices kept in its state; what belongs to
  one title goes by the title's id. `nextEpisode` of `playback/store.ts` says what
  comes next. Each title gets a `createVideoPlayer` of its own, which waits for
  `released` of the one before, whose conversion takes up room until then.
  Link to the player with `PlayLink`. Every player calls
  `takeOver` of `lib/now-playing.ts` when it starts, so that only one plays.
- **Music player (#613)**: `lib/audio-player.ts` is the queue. It plays each item
  with `createVideoPlayer` and loads the next one ahead in a second `<audio>`.
  `AudioPlayerProvider` holds it around all pages; reach it with `useAudio` and
  `useAudioState` of `lib/audio.ts`. An open `<dialog>` makes the page behind it
  inert, so `Dialog` draws an `AudioBar` of its own. What sticks to the bottom of
  the window leaves room with `var(--audio-bar)`. A track can be played when
  `canPlay` is true, which takes a `library_file_id`. For audiobooks and podcasts,
  add a `type` to `AudioItem` and `AudioList`.
- **Progress (#607)**: `apps/server/src/progress/` holds what each user watched
  and read, under `/api/v1/progress`. The rules for one title are in `rules.ts`;
  what to continue is SQL in `store.ts`. A row belongs to a title, never to a
  file. A new kind of title adds a column to `title_progress` and
  `title_not_interested` and extends their check, instead of a table of its own.
  Every change runs in `asUser`, one at a time per user, and locks its titles
  with `hold`. What is only for listening (#417) is in `title_bookmarks` and
  `listening_sessions`: `report` writes a session in the transaction of its
  position, and `listening-store.ts` has the rest. No route takes a user
  id: keep it that way.
- **Book reader (#440)**: `/reading` on the server sends the EPUB or PDF of an
  edition by its id and keeps each user's text settings; the place in a book is
  saved with `/progress`. `pages/Read.tsx` is the page, and `lib/reader/` holds a
  view for each format. An EPUB is a web page from outside: `epub-content.ts`
  copies only listed elements and attributes into a frame that allows neither
  scripts nor network. Never add `allow-scripts` to that frame, and never put
  anything of a book but plain text into the page itself. A place is a number of characters in
  a chapter, not a page, so it holds on every screen; it is saved with the
  edition it is in. Safari runs no listener in that frame, so there the links
  are buttons of the page over it. jsdom lays nothing out:
  try changes to the views in a real browser.
- **Progress in the web app (#614)**: draw a title of the library with
  `LibraryTile`, which adds its progress bar or check mark; `useTileProgress`
  asks for many titles in one request. "Mark as played" and "Not interested"
  come from `lib/marks.ts`. What changes progress calls `refreshProgress` of
  `lib/progress.ts`, which also refreshes Home. Short messages, with or without
  Undo, go through `useShowToast` of `lib/toast.ts`: a message outside an open
  pop-up can be neither clicked nor heard, so each pop-up shows them itself.
- **Requests (#343)**: `apps/server/src/requests/`, under `/api/v1/requests`. An
  approval adds the title through the one `AddRequestService` of the process
  (`setup/add-request.ts`), which the MCP tools share. Whatever changes a request
  runs in `forTitle`, one at a time per title, because an approval waits for TMDB
  in the middle. "Requested" is a library status of Discover
  (`library-status.ts`); whether a title can be watched is never stored.
- **Requests in the web app (#344)**: `RequestButton` is the button for any title of
  Discover; `lib/requests.ts` knows who asked for it. Discover's own status only says
  that someone did. What changes a request calls `refreshRequests`; what
  changes what the library has of a title calls `refreshLibraryStatus`. The page keeps
  what was just decided in its place (`lib/request-decisions.ts`). If a button goes
  away when it is used, `watchFocus` of `lib/lost-focus.ts` finds the focus a place.
- **Albums and books in Discover and requests (#616)**: `modules/discover/src/works.ts`
  asks MusicBrainz and OpenLibrary through the one client of each that the process has
  (`deps.metadataProviders`), because their limit is for the whole server. Never make a
  second client. In the web app they are "works" (`lib/works.ts`), each type with its own
  query, so that a slow provider holds up nobody. A requested title is added without the
  other titles of its artist or author: `addRequestedAlbum` and `addRequestedBook`.
- **Watchlist (#533)**: `apps/server/src/watchlist/`, under `/api/v1/watchlist`. No
  route takes a user id: keep it that way. In the web app, `PosterTile` adds the
  bookmark itself to a movie or series when it gets a `tmdbId`, so pass it wherever a
  cover is drawn. What undoes itself through a message uses `useMark` of `lib/marks.ts`.
  Routes about the signed-in user are built with `sessionRoute` of
  `lib/session-route.ts`, which answers a `CodedError` with its code.
- **What Discover shows (#522)**: `apps/server/src/discover/settings.ts` merges a
  user's own regions and languages with the admin's; the module gets the result
  through its `settings` option. What TMDB filters goes into the address of the
  request, which is the key of the cache; what belongs to one user or the library is
  applied after it. In the web app, a list of titles is loaded with `filledPage` of
  `lib/discover.ts`, which goes on when most of a page is hidden.
- **Filters of Discover (#523)**: `DISCOVER_FILTERS` and `unfitFilters` in
  `packages/shared` say what a filter can be. The server refuses the rest, and the web
  app, whose address has the same names, leaves it out. `browseQuery` in the module's
  `tmdb.ts` turns them into TMDB's. TMDB ignores what it doesn't know instead of
  failing: age ratings do nothing for series. A new filter needs all three, and a
  button in `activeFilters` of `lib/discover-filters.ts`.
- **Background jobs**: BullMQ on Redis via `@mediarr/queue`. Job names live in
  `JOB_NAMES`. Workers are created in `apps/server/src/index.ts`. Work that can
  take hours, such as scans, gets a queue and worker of its own: the shared
  worker runs two jobs at a time. Other long jobs
  on media files join `MEDIA_FILE_QUEUE_NAME`. Add new queues to `QUEUE_NAMES`.
- **API**: everything under `/api/v1`. DTOs and request schemas live in
  `packages/shared` — change them there, both sides follow.
- **Migrations**: Drizzle Kit generates SQL into `packages/db/drizzle/`
  (`npm run db:generate`); the server applies pending migrations at startup;
  CI verifies them against a clean Postgres.

## Non-negotiable conventions

- ESM + TypeScript strict. Relative imports use `.js` extensions
  (NodeNext resolution). `import type` where types are erased.
- Unused vars are lint **errors**. Warnings must be resolved or explicitly
  suppressed with a `-- reason` comment.
- Text in the web app goes in `apps/web/src/locales/en.json` and is used with
  `t()`; new pages and components start that way (#572). How to:
  `CONTRIBUTING.md`, "Text in the web app".
- Tests: security-sensitive and decision logic first (crypto, auth, config,
  queue parsing). Every bug fix gets a reproducing test.
- Database changes: edit `packages/db/src/schema.ts`, regenerate migrations,
  never hand-edit generated SQL.
- API namespaces: three tiers — top-level `/api/v1/<resource>` = global
  infrastructure (needed by 2+ modules or by none); `/api/v1/<module>/…` =
  module-scoped configuration + operations; `/api/v1/modules/:id/…` =
  user-facing module content. Never add a new flat top-level path for a
  module-only resource.
- Settings structure: admin settings are the tabbed area at `/settings`
  (General / Infrastructure / Unmatched files / Activity / Backups / Users / one
  tab per module; module tabs derive
  from the module registry ∩ the web's `SETTINGS_MODULE_IDS`, minus the
  hidden modules of #166). Storage: the generic `settings` table with
  dot-namespaced `<module>.<setting>` keys (module visibility lives under
  `modules.hidden`, served by `/api/v1/modules/visibility`) and the shared
  `quality_profiles` table with a `module` discriminator — one parameterized
  implementation per shared concept, never per-module copies.
  Full rules: `docs/architecture.md` (API namespaces, Settings
  architecture).
- Gates: `npm run preflight` runs exactly what CI runs
  (lint → translations → build → typecheck → test → prod audit). The
  pre-push hook and the Qwen Code hook (`scripts/push-gate.sh` via
  `.qwen/settings.json`) enforce it — pushes that fail gates are blocked by design; fix, don't bypass.
- Dependency audits: prod deps are audited at high severity in CI and must
  stay clean; a full `npm audit` is clean too as of 2026-12-18. Two scoped
  npm overrides in the root `package.json` keep it that way — keep both:
  `esbuild ^0.25.12` under `@esbuild-kit/core-utils` (the former
  drizzle-kit GHSA-67mh-4wv8-2f99 exposure) and `vite 6.4.6` under
  `vitepress` (the docs-site vite/esbuild subtree from issue #53 —
  vitepress 1.6.4 declares `vite ^5.4.14` but builds fine on 6.4.6, and
  its `@vitejs/plugin-vue` 5.x peers allow vite 6). If drizzle-kit later
  drops `@esbuild-kit`, or vitepress ships a vite with esbuild ≥ 0.24.3
  natively, the corresponding override can be removed.

## Deployment

`compose.yml` at the repo root is the single deployment source (Postgres 18,
Redis 8, server, nginx-served web). `Dockerfile.server` / `Dockerfile.web`
build from the same lockfile CI uses. Never let a deployment file drift from
what you test locally — CI builds both images on every PR.