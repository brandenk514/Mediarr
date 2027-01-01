import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['admin', 'user']);
export const mediaServerTypeEnum = pgEnum('media_server_type', ['plex', 'jellyfin']);
export const mediaLibrarySyncStateEnum = pgEnum('media_library_sync_state', [
  'idle',
  'syncing',
  'error',
]);
// Mirrors ROOT_FOLDER_MODULE from @mediarr/shared (issue #22; 'audiobooks'
// added by M24 slice A, #403); keep in sync.
export const rootFolderModuleEnum = pgEnum('root_folder_module', [
  'tv',
  'movies',
  'music',
  'books',
  'audiobooks',
]);
// Mirrors AUDIOBOOK_FILE_ROLE from @mediarr/shared (issue #403); keep in sync.
export const audiobookFileRoleEnum = pgEnum('audiobook_file_role', [
  'audio',
  'ebook',
  'cover',
  'metadata',
  'other',
]);
// Mirror LIBRARY_FILE_STATE and LIBRARY_SCAN_STATUS from @mediarr/shared
// (issue #637); keep in sync.
export const libraryFileStateEnum = pgEnum('library_file_state', [
  'new',
  'identified',
  'unidentified',
  'ignored',
]);
export const libraryScanStatusEnum = pgEnum('library_scan_status', [
  'running',
  'completed',
  'stopped',
]);
// Mirrors MEDIA_REQUEST_STATUS from @mediarr/shared (issue #343); keep in sync.
export const mediaRequestStatusEnum = pgEnum('media_request_status', [
  'pending',
  'approved',
  'declined',
]);
// Mirrors INDEXER_PROTOCOL from @mediarr/shared (issue #76; 'rss' added by
// M17 slice C, #243, 'scraper' by M17 slice D, #244); keep in sync.
export const indexerProtocolEnum = pgEnum('indexer_protocol', [
  'torznab',
  'newznab',
  'rss',
  'scraper',
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRoleEnum('role').notNull().default('user'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// API tokens for programmatic access (M16, issue #215): the bearer
// credentials agents (and the MCP endpoint) authenticate with. The plaintext
// is never stored — only its SHA-256 hex digest, the right tool for
// high-entropy machine secrets (bcrypt stays reserved for low-entropy human
// passwords). token_prefix is the token's first 8 characters, enough to tell
// tokens apart in listings without exposing them. Deleting a row is the
// revocation; the cascade removes tokens with their user. Tokens deliberately
// survive auth-epoch bumps (password/role changes): the service synthesizes
// each request's session from the live user row, so only revocation or user
// deletion ever ends a token.
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    // Throttled usage marker, updated when a request authenticates with the
    // token; null until first use.
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index().on(table.userId)],
);

// Populated in M2 (Plex & Jellyfin integration). Credentials are stored as
// AES-256-GCM ciphertext (base64, see apps/server/src/lib/crypto.ts).
export const mediaServers = pgTable('media_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  type: mediaServerTypeEnum('type').notNull(),
  url: text('url').notNull(),
  credential: text('credential'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Last health-check outcome (MEDIA_SERVER_HEALTH shape from @mediarr/shared),
  // null until the first check runs. Written by the media-server.health job.
  health: jsonb('health'),
});

// One row per library/section discovered on a media server (issue #20).
// contentType keeps the raw server value; moduleId is the mapped Mediarr
// module id ('tv', 'movies', ...) or null when no module matches.
export const mediaLibraries = pgTable(
  'media_libraries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaServerId: uuid('media_server_id')
      .notNull()
      .references(() => mediaServers.id, { onDelete: 'cascade' }),
    // Server-stable identifier: Plex section key / Jellyfin virtual-folder id.
    externalId: text('external_id').notNull(),
    contentType: text('content_type').notNull(),
    moduleId: text('module_id'),
    name: text('name').notNull(),
    // Jellyfin folder locations; null for Plex.
    path: text('path'),
    syncState: mediaLibrarySyncStateEnum('sync_state').notNull().default('idle'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    // Static reason code only — never an upstream body or URL.
    lastError: text('last_error'),
    itemCount: integer('item_count').notNull().default(0),
  },
  (table) => [unique().on(table.mediaServerId, table.externalId)],
);

// The pictures Mediarr keeps itself (M25, issue #644), one row per title and
// type, written by the artwork job only. A row without a `version` says that
// the title was looked at and has no picture. The files are in the image
// folder, which may be lost: the job makes them again from this table.
export const artwork = pgTable(
  'artwork',
  {
    kind: text('kind', { enum: ['movie', 'series', 'artist', 'album', 'book'] }).notNull(),
    // A row of the table that `kind` names; no foreign key, because there are
    // five of them.
    titleId: uuid('title_id').notNull(),
    type: text('type', { enum: ['cover', 'backdrop'] }).notNull(),
    source: text('source', { enum: ['folder', 'file', 'provider'] }),
    // Which file or address the picture is from, and as of when.
    sourceKey: text('source_key'),
    // Changes with the picture; part of the file's name and of its address.
    version: text('version'),
    // The title's files as they were when the job last looked into them.
    filesKey: text('files_key'),
    // The ids that the provider was last asked for, and when it answered.
    providerKey: text('provider_key'),
    providerCheckedAt: timestamp('provider_checked_at', { withTimezone: true }),
    // When it was last asked without an answer; null once it answers.
    providerFailedAt: timestamp('provider_failed_at', { withTimezone: true }),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.titleId, table.type] })],
);

// Generic media items synced from media servers (issue #20). Typed per-module
// tables arrive with M3+; `details` holds the server-specific payload subset.
export const mediaItems = pgTable(
  'media_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaLibraryId: uuid('media_library_id')
      .notNull()
      .references(() => mediaLibraries.id, { onDelete: 'cascade' }),
    // Plex ratingKey / Jellyfin item id.
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    sortTitle: text('sort_title'),
    contentType: text('content_type').notNull(),
    year: integer('year'),
    guid: text('guid'),
    thumbKey: text('thumb_key'),
    // Jellyfin BackdropImageTags / Plex art attribute — the item's wide
    // backdrop image (#586); null when the server reports none.
    backdropKey: text('backdrop_key'),
    addedAt: timestamp('added_at', { withTimezone: true }),
    // Incremental-sync cursor source (server-side mtime).
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    // Fingerprint of the server-observable listing fields (issue #97): the
    // change signal for servers that report no mtime (Jellyfin 12.x drops
    // DateModified). null for Plex and older rows.
    changeKey: text('change_key'),
    details: jsonb('details'),
  },
  (table) => [
    unique().on(table.mediaLibraryId, table.externalId),
    index().on(table.mediaLibraryId, table.updatedAt),
  ],
);

// Root folders: where each module's content lives (issue #22). The module
// enum mirrors ROOT_FOLDER_MODULE from @mediarr/shared; path is normalized
// and duplicates/overlaps are rejected at write time by the root-folder
// service, so the unique constraint alone suffices here.
export const rootFolders = pgTable('root_folders', {
  id: uuid('id').primaryKey().defaultRandom(),
  moduleId: rootFolderModuleEnum('module_id').notNull(),
  path: text('path').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Text that sorts by its bytes, whatever the database's locale is: a scan
 * walks the disk and the table side by side in this order.
 */
const bytewiseText = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});

// The media files found in the root folders (M25, issue #637), one row per
// path. The scanner owns the file facts and the missing marks; `state` and
// `reason` belong to what identifies files (#640 to #643). A moved or renamed
// file keeps its row, so links to it survive.
export const libraryFiles = pgTable(
  'library_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rootFolderId: uuid('root_folder_id')
      .notNull()
      .references(() => rootFolders.id, { onDelete: 'cascade' }),
    module: rootFolderModuleEnum('module').notNull(),
    // Relative to the root folder. A name that is not valid UTF-8 is stored
    // with its bytes escaped, and cannot be opened by this path.
    path: bytewiseText('path').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    modifiedAt: timestamp('modified_at', { withTimezone: true }).notNull(),
    // Text, because both are unsigned 64-bit numbers.
    inode: text('inode').notNull(),
    device: text('device').notNull(),
    state: libraryFileStateEnum('state').notNull().default('new'),
    // A LIBRARY_FILE_REASON code while the state is `unidentified`.
    reason: text('reason'),
    // The identification's best guesses for an `unidentified` file (#640 to
    // #643), shaped by LIBRARY_FILE_CANDIDATES in @mediarr/shared; null
    // otherwise. #645 offers them for a person to choose.
    candidates: jsonb('candidates'),
    // The movie, series, album or book, by `module`, that the file was
    // identified as; no foreign key, because there are four tables. The links
    // of the titles decide what plays. This also knows the files that no
    // episode or track uses, because another one is better (#645).
    titleId: uuid('title_id'),
    // Set when a person decided about the file, shaped by StoredChoice in
    // apps/server/src/library-identify/choice.ts: identification keeps to it,
    // and Undo finds what was there before (#645).
    choice: jsonb('choice'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    // A scan does not write rows that did not change. While the file is there,
    // the last scan of its root folder that completed saw it as well.
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    // Set by the first scan that did not find the file, cleared when it is back.
    missingSince: timestamp('missing_since', { withTimezone: true }),
    // Set by the second one. Only now may a search look for a replacement: a
    // bad mount must not download a whole library again.
    goneAt: timestamp('gone_at', { withTimezone: true }),
  },
  (table) => [
    unique().on(table.rootFolderId, table.path),
    // A moved file is found by its inode, then by its size and name.
    index().on(table.inode),
    index().on(table.rootFolderId, table.size),
    index().on(table.module, table.state),
    index().on(table.titleId),
  ],
);

// What is inside each file of `library_files` (M25, issue #605), written by the
// file reader only. No row: not read yet. The facts say which version of the
// file was read; when they differ from the scanner's, it is read again.
export const libraryFileDetails = pgTable('library_file_details', {
  fileId: uuid('file_id')
    .primaryKey()
    .references(() => libraryFiles.id, { onDelete: 'cascade' }),
  size: bigint('size', { mode: 'number' }).notNull(),
  modifiedAt: timestamp('modified_at', { withTimezone: true }).notNull(),
  inode: text('inode').notNull(),
  device: text('device').notNull(),
  readAt: timestamp('read_at', { withTimezone: true }).notNull(),
  // The READER_VERSION that wrote the row; older ones are read again.
  readerVersion: integer('reader_version').notNull(),
  // A LIBRARY_FILE_READ_ERROR code when the file cannot be read; the columns
  // below are then empty.
  error: text('error'),
  container: text('container'),
  durationMs: integer('duration_ms'),
  bitRate: bigint('bit_rate', { mode: 'number' }),
  // Shaped by FileDetails in the server's `library-details/details.ts`.
  video: jsonb('video'),
  audio: jsonb('audio').notNull().default([]),
  subtitles: jsonb('subtitles').notNull().default([]),
  tags: jsonb('tags'),
  // The chapters embedded in the file and the OverDrive media markers its
  // tags carry, both relative to the file itself (#405); shaped by
  // FileChapter and OverdriveMarker in the server's
  // `library-details/details.ts`. The audiobook scan folds them into
  // `audiobook_chapters` across a book's files.
  chapters: jsonb('chapters'),
  overdriveMarkers: jsonb('overdrive_markers'),
});

// The latest scan of each whole root folder (issue #637). A row that says
// `running` when the server starts belongs to a scan that was cut off, and is
// started again.
export const libraryScans = pgTable('library_scans', {
  rootFolderId: uuid('root_folder_id')
    .primaryKey()
    .references(() => rootFolders.id, { onDelete: 'cascade' }),
  status: libraryScanStatusEnum('status').notNull(),
  // A LIBRARY_SCAN_REASON code while the status is `stopped`.
  reason: text('reason'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  // When a scan last completed; a later one that stopped leaves it alone.
  completedAt: timestamp('completed_at', { withTimezone: true }),
  files: integer('files').notNull().default(0),
  added: integer('added').notNull().default(0),
  changed: integer('changed').notNull().default(0),
  moved: integer('moved').notNull().default(0),
  restored: integer('restored').notNull().default(0),
  // Marked as missing; when the scan stopped because of them, not marked.
  missing: integer('missing').notNull().default(0),
  unreadable: integer('unreadable').notNull().default(0),
});

// Quality profiles (issue #205; consolidates #109/#37/#41/#45): one shared
// table for every media module. `module` is the module-registry id
// ('tv'/'movies'/'music'/'books'), so a name may exist once per module —
// unique(module, name) replaces the old per-table unique(name). `qualities`
// is a jsonb allow-list shaped by the module's criteria schema in
// @mediarr/shared (QUALITY for tv/movies, MUSIC_QUALITY, BOOK_QUALITY) —
// the db package doesn't depend on shared, so the service layer enforces
// the shape. The per-module seeded defaults ("Any", created at startup by
// the server bootstrap) are protected from deletion and are the fallback
// whenever qualityProfileId is null or the referenced profile is deleted;
// the service keeps "at most one default per module".
export const qualityProfiles = pgTable(
  'quality_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    module: text('module').notNull(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    qualities: jsonb('qualities').notNull(),
    upgradeAllowed: boolean('upgrade_allowed').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.module, table.name)],
);

// TV module library tables (issue #24). Series are the anchor; seasons and
// episodes hang off them. tmdbId is the provider key from the metadata
// integration (issue #23) and stays null until a series is matched; the
// unique index tolerates many nulls, so unmatched series coexist.
export const tvSeries = pgTable(
  'tv_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id'),
    title: text('title').notNull(),
    sortTitle: text('sort_title'),
    overview: text('overview'),
    posterUrl: text('poster_url'),
    // TMDB backdrop image path (e.g. "/abc.jpg"), filled by the metadata
    // refresh (#586); null until then. Stored as the bare TMDB path so the
    // serving layer builds the tile- and featured-size URLs from it.
    backdropPath: text('backdrop_path'),
    firstAiredAt: timestamp('first_aired_at', { withTimezone: true }),
    network: text('network'),
    // Provider-defined series status ('continuing', 'ended', ...); kept as
    // free text so provider vocabularies don't force enum migrations.
    status: text('status'),
    monitored: boolean('monitored').notNull().default(true),
    // Series folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the series has a home.
    path: text('path'),
    // Quality profile (issue #109, shared table #205); null → the module's
    // default profile. Deleting a profile nulls this (set null), falling
    // the series back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.tmdbId)],
);

// Season 0 is the specials season, matching Sonarr's convention.
export const tvSeasons = pgTable(
  'tv_seasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seriesId: uuid('series_id')
      .notNull()
      .references(() => tvSeries.id, { onDelete: 'cascade' }),
    seasonNumber: integer('season_number').notNull(),
  },
  (table) => [unique().on(table.seriesId, table.seasonNumber)],
);

// Episodes follow Sonarr's tracking model: air dates, per-episode file
// state, and a quality slot that stays null until quality profiles land
// (issue #27). episodeNumber is text because multi-episode rows use
// ranges ("5-6") and imported files can be ambiguous (issue #25).
export const tvEpisodes = pgTable(
  'tv_episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seasonId: uuid('season_id')
      .notNull()
      .references(() => tvSeasons.id, { onDelete: 'cascade' }),
    episodeNumber: text('episode_number').notNull(),
    title: text('title'),
    overview: text('overview'),
    airDate: timestamp('air_date', { withTimezone: true }),
    stillUrl: text('still_url'),
    // Provenance (issue #131): true only for rows the metadata-refresh
    // engine created from the provider. Set once at insert; the import
    // engine's upsert never touches it. A TMDB-id replacement purges
    // these rows while they still have no file.
    providerCreated: boolean('provider_created').notNull().default(false),
    monitored: boolean('monitored').notNull().default(true),
    // Set when the episode is matched to a synced media-server item
    // (issue #25); cleared again when the file goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    // When the linked item was added to the media server (issue #638):
    // copied from the item at link time, so stats and Home order and
    // bucket episodes without walking media_items. Null until linked;
    // #639 sets it when a file link arrives.
    addedAt: timestamp('added_at', { withTimezone: true }),
    filePath: text('file_path'),
    // The library_files row this episode's file is (issue #638); null
    // until #639 links files. Not unique — one file can hold several
    // episodes of a multi-episode row.
    libraryFileId: uuid('library_file_id').references(() => libraryFiles.id, {
      onDelete: 'set null',
    }),
    // Quality placeholder (jsonb) until issue #27 defines its shape.
    quality: jsonb('quality'),
    // Wanted-episode auto-search (#29): when the sweep last searched this
    // episode. Null means never searched — the sweep searches those first
    // and skips episodes searched within its cooldown, so a backlog of
    // unmatchable releases can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
  },
  (table) => [
    unique().on(table.seasonId, table.episodeNumber),
    // Calendar queries (#26) scan by air date.
    index().on(table.airDate),
    index().on(table.mediaItemId),
    // Home's dated walk (#638) reads the newest linked episodes on and
    // stops after a few, however large the table is.
    index()
      .on(table.addedAt.desc())
      .where(sql`${table.addedAt} is not null`),
    // Files without a date yet: a handful, among what can be a hundred
    // thousand missing episodes, that Home's undated walk reads per
    // series (#638). #639 broadens the file rule; broaden this with it.
    index('tv_episodes_unlinked_file_index')
      .on(table.seasonId)
      .where(
        sql`${table.addedAt} is null and (${table.filePath} is not null or ${table.mediaItemId} is not null)`,
      ),
    index().on(table.libraryFileId),
  ],
);

// TMDB collections (franchises) group movies (M5, issue #36). Rows are
// upserted by the movie metadata-refresh engine from TMDB movie details;
// unlike tv_series.tmdbId a collection always has a provider id, so the
// column is not-null-unique. The monitored flag is Radarr-parity basics:
// it describes the collection as a whole, not its members (#36).
export const movieCollections = pgTable('movie_collections', {
  id: uuid('id').primaryKey().defaultRandom(),
  tmdbId: integer('tmdb_id').notNull(),
  name: text('name').notNull(),
  monitored: boolean('monitored').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique().on(table.tmdbId)]);

// Movies module library table (M5, issue #35). Movies are flat — no
// season/episode hierarchy — so one row carries the provider key, the
// monitoring flag, and the file state that tv_episodes spreads across its
// rows. tmdbId is the provider key from the metadata integration (issue
// #34) and stays null until a movie is matched; the unique index tolerates
// many nulls, so unmatched movies coexist (same convention as tv_series).
export const movies = pgTable('movies', {
  id: uuid('id').primaryKey().defaultRandom(),
  tmdbId: integer('tmdb_id'),
  title: text('title').notNull(),
  sortTitle: text('sort_title'),
  overview: text('overview'),
  posterUrl: text('poster_url'),
  // TMDB backdrop image path (e.g. "/abc.jpg"), filled by the metadata
  // refresh (#586); null until then. Stored as the bare TMDB path so the
  // serving layer builds the tile- and featured-size URLs from it.
  backdropPath: text('backdrop_path'),
  year: integer('year'),
  // Cinema/digital/physical release dates for the release-date country
  // (#519): TMDB's per-country release dates as YYYY-MM-DD strings, filled
  // by the daily metadata refresh from the movies.release-date-country
  // setting; null until a refresh reports them. They are the INPUTS to the
  // released rule (movieReleased in @mediarr/module-movies), which is
  // computed at query time and never stored — a moved date or a rule tweak
  // needs no backfill.
  theatricalReleaseDate: date('theatrical_release_date'),
  digitalReleaseDate: date('digital_release_date'),
  physicalReleaseDate: date('physical_release_date'),
  monitored: boolean('monitored').notNull().default(true),
  // Movie folder on disk; assigned later from the root-folder mapping
  // (issue #22). Null until the movie has a home.
  path: text('path'),
  // Quality profile (issue #37, shared table #205); null → the module's
  // default profile. Deleting a profile nulls this (set null), falling
  // the movie back to the default.
  qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
    onDelete: 'set null',
  }),
  // Set when the movie is matched to a synced media-server item (issue
  // #144); cleared again when the file goes away.
  mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
    onDelete: 'set null',
  }),
  // When the linked item was added to the media server (issue #638):
  // copied from the item at link time, null until linked. Movies keep
  // their own created_at as the fallback date.
  addedAt: timestamp('added_at', { withTimezone: true }),
  filePath: text('file_path'),
  // The library_files row this movie's file is (issue #638); null until
  // #639 links files.
  libraryFileId: uuid('library_file_id').references(() => libraryFiles.id, {
    onDelete: 'set null',
  }),
  // Franchise this movie belongs to (issue #36); null for stand-alone
  // movies. Deleting a collection unlinks its members (set null).
  collectionId: uuid('collection_id').references(() => movieCollections.id, {
    onDelete: 'set null',
  }),
  // Quality slot (jsonb) until movie quality profiles (issue #37) define
  // its shape — same convention as tv_episodes.quality.
  quality: jsonb('quality'),
  // Wanted-movie auto-search (#145): when the sweep last searched this
  // movie. Mirrors tv_episodes.last_wanted_search_at — null means never
  // searched; the sweep searches those first and skips movies searched
  // within its cooldown, so a backlog of unmatchable releases can't
  // starve the rest of the queue.
  lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique().on(table.tmdbId),
  index().on(table.mediaItemId),
  index().on(table.collectionId),
  // Home's dated walk (#638) reads the newest linked movies on.
  index()
    .on(table.addedAt.desc())
    .where(sql`${table.addedAt} is not null`),
  index().on(table.libraryFileId),
]);

// A movie's files beyond the one that plays by default (M25, issue #640):
// the best-quality file takes the movies.library_file_id slot, and the rest
// — older versions, the other parts — stay here, so #645 can show and switch
// between them. Identification writes these rows; a file's grade is the
// #144 token grade it carried when it was identified.
export const movieVersions = pgTable(
  'movie_versions',
  {
    movieId: uuid('movie_id')
      .notNull()
      .references(() => movies.id, { onDelete: 'cascade' }),
    libraryFileId: uuid('library_file_id')
      .notNull()
      .references(() => libraryFiles.id, { onDelete: 'cascade' }),
    // The file's graded quality (MOVIE_FILE_QUALITY); null when no tokens parse.
    quality: jsonb('quality'),
  },
  // The composite index also serves a movie's walk (its leftmost column).
  (table) => [unique().on(table.movieId, table.libraryFileId)],
);

// Music module library tables (M6, issue #40). Lidarr-parity hierarchy:
// artists anchor albums, albums anchor tracks. MusicBrainz MBIDs are the
// provider keys from the metadata integration (#39) and stay null until a
// row is matched; the unique indexes tolerate many nulls, so unmatched
// rows coexist (same convention as tv_series.tmdbId / movies.tmdbId).
export const musicArtists = pgTable(
  'music_artists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    artistMbid: text('artist_mbid'),
    name: text('name').notNull(),
    sortName: text('sort_name'),
    monitored: boolean('monitored').notNull().default(true),
    // Artist folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the artist has a home.
    path: text('path'),
    // Quality profile (issue #41, shared table #205); null → the module's
    // default profile. Lidarr assigns profiles per artist, so the FK lives
    // here rather than on albums or tracks. Deleting a profile nulls this
    // (set null), falling the artist back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    // Set when the artist is matched to a synced media-server item (issue
    // #172 — the musicartist container row the import engine links by path
    // prefix); cleared again when the item goes away, same convention as
    // music_albums.media_item_id (#160).
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.artistMbid), index().on(table.mediaItemId)],
);

export const musicAlbums = pgTable(
  'music_albums',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    artistId: uuid('artist_id')
      .notNull()
      .references(() => musicArtists.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // MusicBrainz release MBID — the provider key (#39); null until matched.
    releaseMbid: text('release_mbid'),
    // MusicBrainz release-group MBID: groups the different editions
    // (deluxe, remaster, ...) of one album. Informational until the
    // metadata integration (#39) decides edition handling.
    releaseGroupId: text('release_group_id'),
    year: integer('year'),
    // MusicBrainz first-release-date (#596), parsed to a calendar day and
    // its precision by the music metadata refresh: at month precision the
    // first of the month, at year precision the first of the year — the
    // precision column records which, and the calendar (#596) places only
    // 'day' rows. Both null until a refresh reports a date; a successful
    // run writes them null-inclusive so a moved or withdrawn date follows
    // the provider.
    firstReleaseDate: date('first_release_date'),
    firstReleasePrecision: text('first_release_precision'),
    monitored: boolean('monitored').notNull().default(true),
    // Set when the album is matched to a synced media-server item
    // (issue #160); cleared again when the item goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    // When the linked item was added to the media server (issue #638):
    // copied from the item at link time, null until linked. Album files
    // live on the tracks, so the album carries no library_file_id; albums
    // keep their own created_at as the fallback date.
    addedAt: timestamp('added_at', { withTimezone: true }),
    // Quality slot (jsonb) until music quality profiles (issue #41)
    // define its shape — music grades on format/bitrate, not resolution,
    // same convention as tv_episodes.quality / movies.quality.
    quality: jsonb('quality'),
    // Wanted-album auto-search (#161): when the sweep last searched this
    // album. Mirrors movies.last_wanted_search_at (#145) — null means
    // never searched; the sweep searches those first and skips albums
    // searched within its cooldown, so a backlog of unmatchable releases
    // can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique().on(table.releaseMbid),
    index().on(table.artistId),
    index().on(table.releaseGroupId),
    index().on(table.mediaItemId),
    // Home's dated walk (#638) reads the newest linked albums on.
    index()
      .on(table.addedAt.desc())
      .where(sql`${table.addedAt} is not null`),
  ],
);

export const musicTracks = pgTable(
  'music_tracks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    albumId: uuid('album_id')
      .notNull()
      .references(() => musicAlbums.id, { onDelete: 'cascade' }),
    discNumber: integer('disc_number').notNull().default(1),
    // Null when tag parsing can't establish a position (lenient like
    // tv_episodes.episodeNumber); the unique index tolerates the nulls.
    trackNumber: integer('track_number'),
    title: text('title'),
    durationMs: integer('duration_ms'),
    // ISRC identifies the recording (#39/#160). Not unique: reissues and
    // dirty tag data repeat ISRCs, so dedup is the import engine's job.
    isrc: text('isrc'),
    // Set when the track file is matched to a synced media-server item
    // (issue #160); cleared again when the file goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    filePath: text('file_path'),
    // The library_files row this track's file is (issue #638); null until
    // #639 links files.
    libraryFileId: uuid('library_file_id').references(() => libraryFiles.id, {
      onDelete: 'set null',
    }),
    // Quality slot — same convention as music_albums.quality (issue #41).
    quality: jsonb('quality'),
  },
  (table) => [
    unique().on(table.albumId, table.discNumber, table.trackNumber),
    index().on(table.isrc),
    index().on(table.mediaItemId),
    index().on(table.libraryFileId),
  ],
);

// Books module library tables (M7, issue #44). Readarr-parity hierarchy:
// authors anchor books, books anchor editions/files. OpenLibrary keys are
// the provider keys from the metadata integration (#43) and stay null
// until a row is matched; the unique indexes tolerate many nulls, so
// unmatched rows coexist (same convention as music_artists.artistMbid).
export const bookAuthors = pgTable(
  'book_authors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // OpenLibrary author key — the bare OLID (e.g. "OL1A") without the
    // "/authors/" URL prefix; null until matched (#43/#175).
    authorKey: text('author_key'),
    name: text('name').notNull(),
    sortName: text('sort_name'),
    monitored: boolean('monitored').notNull().default(true),
    // Author folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the author has a home.
    path: text('path'),
    // Quality profile (issue #45, shared table #205); null → the module's
    // default profile. Readarr assigns profiles per author, so the FK lives
    // here rather than on books or editions. Deleting a profile nulls this
    // (set null), falling the author back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.authorKey)],
);

export const bookBooks = pgTable(
  'book_books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => bookAuthors.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // OpenLibrary work key (bare OLID ending in W); groups the editions
    // of one book. Null until matched (#43/#175).
    workKey: text('work_key'),
    year: integer('year'),
    // OpenLibrary first-publish date (#596 review), parsed to a calendar
    // day and its precision by the books metadata refresh — the date of a
    // tracked book that carries no edition rows, which is what add_book
    // (#219) and the author-seed create for a book not out yet: their work
    // key is all there is to fetch a date from. Same day/month/year
    // precision contract as book_editions.publish_date, and the calendar
    // (#596) places only 'day' rows. Both null until a refresh reports a
    // date; a successful run writes them null-inclusive.
    publishDate: date('publish_date'),
    publishPrecision: text('publish_precision'),
    monitored: boolean('monitored').notNull().default(true),
    // Wanted-book auto-search (#176): when the sweep last searched this
    // book. Mirrors music_albums.last_wanted_search_at (#161) — null means
    // never searched; the sweep searches those first and skips books
    // searched within its cooldown, so a backlog of unmatchable releases
    // can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.workKey), index().on(table.authorId)],
);

export const bookEditions = pgTable(
  'book_editions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => bookBooks.id, { onDelete: 'cascade' }),
    // OpenLibrary edition key (bare OLID ending in M — the /books/
    // endpoint). Null until matched (#43/#175).
    editionKey: text('edition_key'),
    // ISBNs identifying the edition. Not unique: reprints and dirty data
    // repeat ISBNs, so dedup is the import engine's job (same rationale
    // as music_tracks.isrc).
    isbn10: text('isbn_10'),
    isbn13: text('isbn_13'),
    // OpenLibrary publish_date (#596), parsed to a calendar day and its
    // precision by the books metadata refresh — same day/month/year
    // precision contract as music_albums.first_release_date, and the
    // calendar (#596) places only 'day' rows. Both null until a refresh
    // reports a date; a successful run writes them null-inclusive so a
    // moved or withdrawn date follows the provider.
    publishDate: date('publish_date'),
    publishPrecision: text('publish_precision'),
    // File format ('epub', 'pdf', …); free text until book quality
    // profiles (issue #45) define the graded vocabulary.
    format: text('format'),
    // Set when the edition file is matched to a synced media-server item
    // (issue #175); cleared again when the item goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    // When the linked item was added to the media server (issue #638):
    // copied from the item at link time, null until linked. Books keep
    // their own created_at as the fallback date.
    addedAt: timestamp('added_at', { withTimezone: true }),
    filePath: text('file_path'),
    // The library_files row this edition's file is (issue #638); null
    // until #639 links files.
    libraryFileId: uuid('library_file_id').references(() => libraryFiles.id, {
      onDelete: 'set null',
    }),
    // Quality placeholder (jsonb) until issue #45 defines its shape —
    // books grade on format, not resolution, same convention as
    // tv_episodes.quality / movies.quality / music_tracks.quality.
    quality: jsonb('quality'),
  },
  (table) => [
    unique().on(table.editionKey),
    index().on(table.bookId),
    index().on(table.isbn10),
    index().on(table.isbn13),
    index().on(table.mediaItemId),
    // Home's dated walk (#638) reads the newest linked editions on.
    index()
      .on(table.addedAt.desc())
      .where(sql`${table.addedAt} is not null`),
    index().on(table.libraryFileId),
  ],
);

// Audiobooks module library tables (M24, issue #403). Audiobookshelf
// parity: books anchor, and authors, narrators and series hang off them
// through link tables — a book can have several of each, and deleting a
// book must leave the authors, narrators and series other books use. The
// file facts live in the shared library_files table (#661): audiobook_files
// adds only the role, disc and track number and play order. The ASIN is
// the provider key #409 matches by, but it is not unique (#404 review):
// one folder is one book, and the scan reads the ASIN from the folder
// name, so the same book as MP3 and as M4B is two folders carrying the
// same ASIN. A plain index serves the lookup.
export const audiobooks = pgTable(
  'audiobooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    description: text('description'),
    publisher: text('publisher'),
    // Publish date at the precision the provider reported (#596's
    // convention): at year precision the first of the year — the
    // published year. Both null until the metadata provider (#407)
    // reports one.
    publishDate: date('publish_date'),
    publishPrecision: text('publish_precision'),
    language: text('language'),
    asin: text('asin'),
    // Not unique: reprints and dirty data repeat ISBNs (the same
    // rationale as book_editions.isbn10/isbn13).
    isbn: text('isbn'),
    explicit: boolean('explicit').notNull().default(false),
    abridged: boolean('abridged').notNull().default(false),
    genres: text('genres').array().notNull().default([]),
    tags: text('tags').array().notNull().default([]),
    // The book's total playtime in ms; null until a read (#405)
    // establishes it.
    durationMs: integer('duration_ms'),
    // The book's folder on disk; null until a scan (#404) or an add
    // assigns one. Not unique: a single audio file directly in a root
    // folder is a book too, so books can share a folder.
    path: text('path'),
    monitored: boolean('monitored').notNull().default(true),
    // Set by the first scan that did not find the book's folder (#404),
    // cleared when it is back. Books are flagged missing, never deleted.
    missingSince: timestamp('missing_since', { withTimezone: true }),
    // Fields a person edited by hand; the metadata refresh (#409) leaves
    // them alone (#408). Field names — the service layer checks the
    // shape.
    lockedFields: text('locked_fields').array().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index().on(table.asin)],
);

// The names a book can carry several of (#403): authors, narrators and
// series. Provider keys arrive with the metadata integration (#407);
// names for now.
export const audiobookAuthors = pgTable('audiobook_authors', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  sortName: text('sort_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const audiobookNarrators = pgTable('audiobook_narrators', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  sortName: text('sort_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const audiobookSeries = pgTable('audiobook_series', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  sortName: text('sort_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// The link tables (#403): deleting a book removes its links, and the
// entity rows other books use stay. The author, narrator and series pages
// (#413) look books up by the entity id, so each carries an index on it.
// The author and narrator links carry the credit's order on the book,
// first is 1 (#404 review): "Terry Pratchett & Neil Gaiman" must keep
// which name comes first. The scan fills it from the order of the folder
// name or of the tags; null when nothing says.
export const audiobookBookAuthors = pgTable(
  'audiobook_book_authors',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => audiobooks.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => audiobookAuthors.id, { onDelete: 'cascade' }),
    position: integer('position'),
  },
  (table) => [primaryKey({ columns: [table.bookId, table.authorId] }), index().on(table.authorId)],
);

export const audiobookBookNarrators = pgTable(
  'audiobook_book_narrators',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => audiobooks.id, { onDelete: 'cascade' }),
    narratorId: uuid('narrator_id')
      .notNull()
      .references(() => audiobookNarrators.id, { onDelete: 'cascade' }),
    position: integer('position'),
  },
  (table) => [
    primaryKey({ columns: [table.bookId, table.narratorId] }),
    index().on(table.narratorId),
  ],
);

// The series link carries the sequence as text, because "0.5" and "1-3"
// are real values (the same rationale as tv_episodes.episodeNumber).
export const audiobookBookSeries = pgTable(
  'audiobook_book_series',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => audiobooks.id, { onDelete: 'cascade' }),
    seriesId: uuid('series_id')
      .notNull()
      .references(() => audiobookSeries.id, { onDelete: 'cascade' }),
    sequence: text('sequence'),
  },
  (table) => [primaryKey({ columns: [table.bookId, table.seriesId] }), index().on(table.seriesId)],
);

// The files that make up a book (#403). The file facts — path, size,
// times and inode — are the shared library_files table's (#661); this
// adds only the audiobook's own facts. One library file belongs to one
// book; when its file row goes, this row goes with it — the book stays,
// flagged missing by the scan (#404).
export const audiobookFiles = pgTable(
  'audiobook_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => audiobooks.id, { onDelete: 'cascade' }),
    libraryFileId: uuid('library_file_id')
      .notNull()
      .references(() => libraryFiles.id, { onDelete: 'cascade' }),
    role: audiobookFileRoleEnum('role').notNull(),
    discNumber: integer('disc_number'),
    trackNumber: integer('track_number'),
    // The track's position in the book across discs; null for the files
    // that do not play (covers, sidecars). #404 fills it.
    playOrder: integer('play_order'),
  },
  (table) => [unique().on(table.libraryFileId), index().on(table.bookId)],
);

// A book's chapters (#403): #405 reads them from the audio files and
// sidecars; the chapter editor (#423) edits them.
export const audiobookChapters = pgTable(
  'audiobook_chapters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => audiobooks.id, { onDelete: 'cascade' }),
    chapterOrder: integer('chapter_order').notNull(),
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
    title: text('title'),
    // Where the chapter came from — an AUDIOBOOK_CHAPTER_SOURCE value in
    // @mediarr/shared (#405); the provider lookup (#407) adds its own.
    source: text('source'),
  },
  (table) => [unique().on(table.bookId, table.chapterOrder)],
);

// Indexers (M4, issue #76): Torznab/Newznab/RSS/scraper sources for the
// indexer search service (#78; the rss protocol arrived with M17 slice C,
// #243, the scraper protocol with M17 slice D, #244). The API key is
// AES-256-GCM ciphertext (see apps/server/src/lib/crypto.ts), null for
// public indexers that authenticate nothing (#238); `categories` is a
// jsonb array of Torznab/Newznab category ids — the db package doesn't
// depend on shared, so the service layer enforces the shape (same as
// quality_profiles). `definition` names the built-in scraper definition
// (#244) a scraper row searches; null for every other protocol.
export const indexers = pgTable(
  'indexers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    protocol: indexerProtocolEnum('protocol').notNull(),
    definition: text('definition'),
    baseUrl: text('base_url').notNull(),
    apiKey: text('api_key'),
    categories: jsonb('categories').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Last health-check outcome (INDEXER_HEALTH shape from @mediarr/shared,
    // issue #79), null until the first check runs. Written by the
    // indexer.health job and the manual test route.
    health: jsonb('health'),
  },
  (table) => [unique().on(table.name)],
);

// Download clients (M10, issues #30/#31): torrent clients the modules grab
// through. Global infrastructure like media servers and indexers; the
// password is AES-256-GCM ciphertext (see apps/server/src/lib/crypto.ts),
// while the username — Transmission basic-auth or qBittorrent Web-API
// login — is not secret and stays plain text. The (username, password)
// pair is all-or-nothing — the service enforces it.
export const downloadClientTypeEnum = pgEnum('download_client_type', [
  'transmission',
  'qbittorrent',
]);

export const downloadClients = pgTable('download_clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  type: downloadClientTypeEnum('type').notNull(),
  url: text('url').notNull(),
  username: text('username'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Last health-check outcome (DOWNLOAD_CLIENT_HEALTH shape from
  // @mediarr/shared), null until the first check runs.
  health: jsonb('health'),
  // Seed limits applied when a grab adds this client's torrents (#33);
  // null = no limit. Enforcement ships with the grab slices — the clients
  // differ in what they can apply per torrent.
  seedRatioLimit: real('seed_ratio_limit'),
  seedLimitMinutes: integer('seed_limit_minutes'),
  // Remote path mappings (#336): ordered client-path → server-path
  // prefix pairs the import pipeline applies when resolving a torrent's
  // save path; an empty list means client and server see the same paths.
  remotePathMappings: jsonb('remote_path_mappings').notNull().default(sql`'[]'::jsonb`),
});

// Download import tracking (M10, issue #32): one row per processed
// completed torrent — the pipeline's report surface. Failed imports carry
// a static reason code (DOWNLOAD_IMPORT_REASON in @mediarr/shared) as
// plain text, the same posture as media_libraries.last_error: the
// vocabulary can grow without an ALTER TYPE. moduleId reuses the
// root-folder module enum — it is the same module content domain —
// and stays null for torrents whose category maps to no module.
export const downloadImportStatusEnum = pgEnum('download_import_status', [
  'imported',
  'failed',
]);

export const downloadImports = pgTable(
  'download_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => downloadClients.id, { onDelete: 'cascade' }),
    /** Client-stable torrent identifier: the info hash. */
    torrentId: text('torrent_id').notNull(),
    /** The torrent's name at import time. */
    name: text('name').notNull(),
    moduleId: rootFolderModuleEnum('module_id'),
    status: downloadImportStatusEnum('status').notNull(),
    reason: text('reason'),
    filesImported: integer('files_imported').notNull().default(0),
    filesSkipped: integer('files_skipped').notNull().default(0),
    // Set when this torrent put files in the library, cleared once the
    // media-server scan for them is queued (#294). On the row so that a
    // sweep that stops half way still leaves its scans to the next one.
    scanPending: boolean('scan_pending').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // One row per torrent per client: the unique pair is what makes the
  // sweep's "untracked torrents" filter race-free at the DB level.
  (table) => [unique().on(table.clientId, table.torrentId)],
);

// Grab records (M10, issue #29): one row per release pushed to a download
// client — the acquisition half's tracking surface, mirroring
// download_imports' posture (static reason codes as plain text, the
// vocabulary can grow without an ALTER TYPE). The import sweep stamps the
// status from its own outcome, so `sent` rows become `imported`/`failed`
// exactly once per torrent. `module_id` reuses the root-folder enum; the
// scope columns grow additively per module's grab slice (#29 shipped TV's
// series scope, #145 movies', #161 music's), and the service layer
// validates the scope per module. A movie or music grab's in-flight dedupe
// reads the row's own scope column — no mapping table (that stays TV-only,
// #29).
export const downloadGrabStatusEnum = pgEnum('download_grab_status', [
  'sent',
  'imported',
  'failed',
]);

export const downloadGrabs = pgTable(
  'download_grabs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    moduleId: rootFolderModuleEnum('module_id').notNull(),
    // The series the release was grabbed for. Nullable at the DB level so
    // the shared table can grow scope columns for other modules; the TV
    // grab service requires it. Deleting a series removes its grabs.
    seriesId: uuid('series_id').references(() => tvSeries.id, { onDelete: 'cascade' }),
    // The movie the release was grabbed for (#145). Nullable like the TV
    // scope column; the movies grab service requires it. Deleting a movie
    // removes its grabs.
    movieId: uuid('movie_id').references(() => movies.id, { onDelete: 'cascade' }),
    // The album the release was grabbed for (#161). Nullable like the TV
    // scope column; the music grab service requires it. Deleting an album
    // removes its grabs.
    albumId: uuid('album_id').references(() => musicAlbums.id, { onDelete: 'cascade' }),
    // The book the release was grabbed for (#176). Nullable like the TV
    // scope column; the books grab service requires it. Deleting a book
    // removes its grabs.
    bookId: uuid('book_id').references(() => bookBooks.id, { onDelete: 'cascade' }),
    // Release snapshot — indexer search results are not persisted, so the
    // grab row carries what the search produced at grab time.
    title: text('title').notNull(),
    downloadUrl: text('download_url').notNull(),
    guid: text('guid'),
    // Release size in bytes — bigint: releases routinely exceed 4 GiB,
    // which integer would overflow. Null when the feed reported none.
    size: bigint('size', { mode: 'number' }),
    seeders: integer('seeders'),
    /** The release's Torznab/Newznab category id, when the feed carried one. */
    category: integer('category'),
    clientId: uuid('client_id')
      .notNull()
      .references(() => downloadClients.id, { onDelete: 'cascade' }),
    // Client-stable torrent identifier once known: the add result, or a
    // magnet's xt= info hash. Null until the client reports it (qBittorrent
    // .torrent adds return no id up front); the import sweep's name-match
    // fallback backfills it.
    torrentId: text('torrent_id'),
    status: downloadGrabStatusEnum('status').notNull(),
    reason: text('reason'),
    // Import placement override (#32 deferred root-folder choice at grab
    // time to the grab pipelines): null → the sweep's earliest-root-folder
    // default. Deleting the root folder falls the grab back to the default.
    rootFolderId: uuid('root_folder_id').references(() => rootFolders.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // When the import sweep stamped the grab `imported` (#294): the wanted
    // sweeps' shield counts from here, not from createdAt — a download can
    // take days. Null until then.
    importedAt: timestamp('imported_at', { withTimezone: true }),
  },
  (table) => [
    index().on(table.seriesId),
    // The movies grab history + in-flight dedupe query by movie (#145).
    index().on(table.movieId),
    // The music grab history + in-flight dedupe query by album (#161).
    index().on(table.albumId),
    // The books grab history + in-flight dedupe query by book (#176).
    index().on(table.bookId),
    // The import sweep's attribution join.
    index().on(table.clientId, table.torrentId),
  ],
);

// Grab episode scope (#29): the wanted-episode sweep records which episodes
// a grab targets, so in-flight dedupe never re-searches them. Manual grabs
// carry no episode rows — the user picks the release, the import's filename
// attribution decides what landed.
export const downloadGrabEpisodes = pgTable(
  'download_grab_episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grabId: uuid('grab_id')
      .notNull()
      .references(() => downloadGrabs.id, { onDelete: 'cascade' }),
    episodeId: uuid('episode_id')
      .notNull()
      .references(() => tvEpisodes.id, { onDelete: 'cascade' }),
  },
  (table) => [
    unique().on(table.grabId, table.episodeId),
    // The in-flight dedupe queries by episode.
    index().on(table.episodeId),
  ],
);

// How far each user is in what they watch and read (M22, issue #607). A row is
// attached to Mediarr's own episode, movie, album or book, never to a file, so
// it survives a rescan and a better file. Exactly one of the title columns is
// set. A new kind, such as audiobooks (#417) and podcast episodes (#462), adds
// a column of its own; bookmarks and listening sessions go in tables beside
// this one. Only its own user may read or change a row, admins included.
export const titleProgress = pgTable(
  'title_progress',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    episodeId: uuid('episode_id').references(() => tvEpisodes.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => movies.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id').references(() => musicAlbums.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id').references(() => bookBooks.id, { onDelete: 'cascade' }),
    // Where the user stopped, for what has a length in time. This and `place`
    // are null for a title the user is not in the middle of: not started, or
    // played to the end.
    positionMs: integer('position_ms'),
    durationMs: integer('duration_ms'),
    // Where the user stopped in a book, in the reader's own terms (#440), and
    // how far into the book that is, from 0 to 1.
    place: text('place'),
    fraction: real('fraction'),
    // When the title was last finished or marked as played; null if it is not
    // played. Someone who watches it again has a position as well.
    playedAt: timestamp('played_at', { withTimezone: true }),
    // When the device recorded what this row says. Older updates are ignored.
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    // The title comes first, so that deleting one finds its rows.
    unique().on(table.episodeId, table.userId),
    unique().on(table.movieId, table.userId),
    unique().on(table.albumId, table.userId),
    unique().on(table.bookId, table.userId),
    index().on(table.userId),
    check(
      'title_progress_one_title',
      sql`num_nonnulls(${table.episodeId}, ${table.movieId}, ${table.albumId}, ${table.bookId}) = 1`,
    ),
  ],
);

// The titles a user is not interested in (issue #607): they stay off what to
// continue and off the top of Home, for this user only. Apart from the progress,
// which is kept, and for a whole series instead of its episodes. New kinds add
// a column, as in `title_progress`.
export const titleNotInterested = pgTable(
  'title_not_interested',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    seriesId: uuid('series_id').references(() => tvSeries.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => movies.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id').references(() => musicAlbums.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id').references(() => bookBooks.id, { onDelete: 'cascade' }),
    // Playing the title after this moment removes the row.
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique().on(table.seriesId, table.userId),
    unique().on(table.movieId, table.userId),
    unique().on(table.albumId, table.userId),
    unique().on(table.bookId, table.userId),
    index().on(table.userId),
    check(
      'title_not_interested_one_title',
      sql`num_nonnulls(${table.seriesId}, ${table.movieId}, ${table.albumId}, ${table.bookId}) = 1`,
    ),
  ],
);

// What users asked for (M20, issue #343), one row per request. It is apart from
// the library: a request outlives the title that its approval added, and
// whether the title can be watched is read from the library.
export const mediaRequests = pgTable(
  'media_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    module: rootFolderModuleEnum('module').notNull(),
    // The id at the module's metadata provider: TMDB's number for a movie or a
    // series, MusicBrainz's release group, OpenLibrary's work (#616).
    providerId: text('provider_id').notNull(),
    // As the provider had them when the request was made.
    title: text('title').notNull(),
    year: integer('year'),
    posterUrl: text('poster_url'),
    // The seasons that were asked for (#526); null for all of them.
    seasons: integer('seasons').array(),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    status: mediaRequestStatusEnum('status').notNull().default('pending'),
    // Null while the request is pending, and when that admin was deleted.
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    // The title that the approval added, for Undo to remove; null when
    // it was in the library already. Written before the title is added, so a
    // pending request can have the id of a title that is not there (yet). No
    // reference: the kinds have tables of their own, and the title may be removed.
    addedTitleId: uuid('added_title_id'),
    // Only for music and books (#616). The artist or author, by name and by
    // the provider's id, as they were when the request was made.
    creator: text('creator'),
    creatorId: text('creator_id'),
    // The artist or author that the approval added along with the title, for
    // Undo to remove once nothing of theirs is left. Written before, as above.
    addedCreatorId: uuid('added_creator_id'),
    // The album or book in the library that the approval added or found. One
    // that was found by name can be there without the provider's id.
    libraryTitleId: uuid('library_title_id'),
  },
  (table) => [
    // One title is pending only once, whoever asks.
    uniqueIndex()
      .on(table.module, table.providerId)
      .where(sql`${table.status} = 'pending'`),
    index().on(table.requestedBy),
    index().on(table.decidedBy),
    index().on(table.requestedAt),
  ],
);

// What each user wants to remember (M20, issue #533), whether the library has it
// or not: whether it does is read from the library. Only its own user may read
// or change a row, admins included.
export const watchlistTitles = pgTable(
  'watchlist_titles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    module: rootFolderModuleEnum('module').notNull(),
    // As in `media_requests`, but only ever TMDB's number.
    providerId: text('provider_id').notNull(),
    // As they were when the title was added.
    title: text('title').notNull(),
    year: integer('year'),
    // The whole date where it is known: a title can still be to come.
    releaseDate: date('release_date'),
    posterUrl: text('poster_url'),
    // Bare TMDB image path, as on `movies`.
    backdropPath: text('backdrop_path'),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Also serves everything that is asked about one user's list.
    unique().on(table.userId, table.module, table.providerId),
  ],
);

// Daily library-stats rollup (M18, issue #260): one row per module per UTC
// day, written by the stats-snapshot job (#263). History only — current
// stats stay computed live, so a row is never a second source of truth.
// `module` is text, like media_libraries.module_id, so future modules (#430,
// #469) need no enum change; the unique (module, day) key is what makes the
// snapshot's upsert-on-day idempotent (#510).
export const libraryStatsDaily = pgTable(
  'library_stats_daily',
  {
    module: text('module').notNull(),
    day: date('day').notNull(),
    // Titles in the library: at least one file or media-server item. The
    // growth chart counts titles, while the state counts below count the
    // module's file-state unit (episodes for TV, movies, albums, books).
    titles: integer('titles').notNull(),
    // The module's counts by state, per the #510 definitions.
    totalItems: integer('total_items').notNull(),
    haveFile: integer('have_file').notNull(),
    missing: integer('missing').notNull(),
    monitored: integer('monitored').notNull(),
    // Total playtime in ms (music tracks); 0 for modules without playtime.
    playtimeMs: bigint('playtime_ms', { mode: 'number' }).notNull(),
    // Bytes grabbed during this UTC day, failed grabs and null sizes left
    // out (#510). A per-day figure, never a running total: grab rows are
    // deleted with their download client, album or book, so an all-time
    // total could go down.
    grabbedBytes: bigint('grabbed_bytes', { mode: 'number' }).notNull(),
    // Grabs of that day whose release reported no size (#510).
    grabbedUnknownSize: integer('grabbed_unknown_size').notNull(),
    // Titles added during this UTC day (the #510 added-date rule).
    titlesAdded: integer('titles_added').notNull(),
  },
  (table) => [unique().on(table.module, table.day)],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// What the switch from a media server to the media folders changed (M25, issue
// #646), for switching back: one row per row that it touched. Written in the
// switch's own transaction, and empty again after switching back. #648 drops
// it together with the media server's tables.
export const librarySwitchRows = pgTable(
  'library_switch_rows',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    // The table and id of the row; no foreign key, because it may be gone. A
    // table without ids has none here either.
    tableName: text('table_name').notNull(),
    rowId: uuid('row_id'),
    // The columns as they were, by their database names.
    before: jsonb('before').notNull(),
    // The same columns after the switch; null for a row that it removed.
    after: jsonb('after'),
  },
  (table) => [unique().on(table.tableName, table.rowId)],
);

// What a user chose for themselves (issue #611), such as the language of
// subtitles. `value` is an object, checked where it is read. A new preference
// gets a key, not a table. Only its own user may read or change a row.
export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);
