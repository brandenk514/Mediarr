import { z } from 'zod';
import { isCountryCode } from './countries.js';
import { isLanguageCode, LANGUAGE_CODES } from './languages.js';

export const API_PREFIX = '/api/v1';
export const SESSION_COOKIE = 'mediarr_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

/** What Mediarr keeps pictures of (issue #644), and which. The audiobook
 * kinds are #410: a book's cover and an author's image, one folder of the
 * cache for both. */
export const ARTWORK_KIND = z.enum([
  'movie',
  'series',
  'artist',
  'album',
  'book',
  'audiobook',
  'audiobookAuthor',
]);
export type ArtworkKind = z.infer<typeof ARTWORK_KIND>;
export const ARTWORK_TYPE = z.enum(['cover', 'backdrop']);
export type ArtworkType = z.infer<typeof ARTWORK_TYPE>;

/** The widths that Mediarr keeps of each picture; the first is the default. */
export const ARTWORK_WIDTHS = {
  cover: [600],
  backdrop: [780, 1280],
} as const satisfies Record<ArtworkType, readonly number[]>;

/**
 * The address of a picture that Mediarr keeps, for signed-in users; null when
 * it has none. The version makes browsers ask again once the picture is another.
 */
export function artworkUrl(
  kind: ArtworkKind,
  titleId: string,
  type: ArtworkType,
  version: string | null | undefined,
  width: number = ARTWORK_WIDTHS[type][0], // eslint-disable-line security/detect-object-injection -- a key of the table above
): string | null {
  if (!version) return null;
  return `${API_PREFIX}/artwork/${kind}/${titleId}/${type}?width=${width}&v=${version}`;
}

/** An artist's own picture, or else the cover of one of their albums. */
export function artistArtworkUrl(artist: {
  id: string;
  artworkVersion: string | null;
  albumCover: { albumId: string; version: string } | null;
}): string | null {
  const { albumCover } = artist;
  return (
    artworkUrl('artist', artist.id, 'cover', artist.artworkVersion) ??
    (albumCover && artworkUrl('album', albumCover.albumId, 'cover', albumCover.version))
  );
}

const AUTHOR_PHOTO_BASE = 'https://covers.openlibrary.org';
/** Same OLID discipline as the books module client: bare author OLIDs only. */
const AUTHOR_OLID_PATTERN = /^OL\d+A$/;

/**
 * Author photo URL derived from an OpenLibrary author key (issue #192):
 * covers.openlibrary.org serves author photos deterministically from the
 * OLID — the same no-provider-call posture as the module's cover-URL
 * derivation. Live-verified 2026-12-20: the M variant is the largest that
 * answers 200 (S is 46×58, L redirects), and an author without a photo
 * answers 200 with a 1×1 placeholder GIF — ArtworkImage downgrades that
 * to the initial tile on load. Null for unmatched (null key) or
 * malformed keys: never a guessed URL.
 */
export function authorPhotoUrl(authorKey: string | null): string | null {
  if (authorKey === null || !AUTHOR_OLID_PATTERN.test(authorKey)) {
    return null;
  }
  return `${AUTHOR_PHOTO_BASE}/a/olid/${authorKey}-M.jpg`;
}

/** The most rows one page of a library, missing or wanted list may hold. */
export const LIST_PAGE_LIMIT_MAX = 200;

const QUERY_COUNT = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number);

/**
 * Search and paging for the library, missing and wanted lists (issue #395).
 * Everything is optional: without `limit` a list answers with every match,
 * so clients written before paging keep working.
 */
export const LIST_QUERY = z.object({
  /** Case-insensitive text to look for; blank means no search. */
  q: z
    .string()
    .trim()
    .max(200)
    // Postgres text cannot hold NUL: it would fail the query, not match nothing.
    .refine((value) => !value.includes('\0'))
    .transform((value) => (value === '' ? undefined : value))
    .optional(),
  limit: QUERY_COUNT.pipe(z.number().min(1).max(LIST_PAGE_LIMIT_MAX)).optional(),
  offset: QUERY_COUNT.optional(),
});
export type ListQuery = z.infer<typeof LIST_QUERY>;

/** Matches across all pages, so a client can tell how many pages there are. */
const LIST_TOTAL = z.number().int().nonnegative();

export const USER_ROLE = z.enum(['admin', 'user']);

export const HEALTH_RESPONSE = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.object({
    database: z.enum(['up', 'down']),
    redis: z.enum(['up', 'down']),
  }),
});
export type HealthResponse = z.infer<typeof HEALTH_RESPONSE>;

export const LOGIN_REQUEST = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LOGIN_REQUEST>;

export const USER_DTO = z.object({
  id: z.string(),
  username: z.string(),
  role: USER_ROLE,
  createdAt: z.string(),
});
export type UserDto = z.infer<typeof USER_DTO>;

/**
 * Change-own-password request (issue #16). newPassword meets the same
 * minimum as ADMIN_PASSWORD. On success every other session is invalidated;
 * the caller's own session is re-stamped and stays signed in.
 */
export const CHANGE_PASSWORD_REQUEST = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024),
});
export type ChangePasswordRequest = z.infer<typeof CHANGE_PASSWORD_REQUEST>;

/**
 * An admin sets a password for someone else (issue #599). adminPassword is
 * the acting admin's own, so an open session is not enough to take over an
 * account. On success that user is signed out everywhere; their API tokens
 * keep working.
 */
export const SET_USER_PASSWORD_REQUEST = z.object({
  adminPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024),
});
export type SetUserPasswordRequest = z.infer<typeof SET_USER_PASSWORD_REQUEST>;

/** Admin user-creation request (issue #16). */
export const CREATE_USER_REQUEST = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(1024),
  role: USER_ROLE,
});
export type CreateUserRequest = z.infer<typeof CREATE_USER_REQUEST>;

/** Admin role-change request (issue #16). */
export const CHANGE_ROLE_REQUEST = z.object({ role: USER_ROLE });
export type ChangeRoleRequest = z.infer<typeof CHANGE_ROLE_REQUEST>;

/**
 * API token for programmatic access (M16, issue #215) — the bearer
 * credential agents use for the MCP endpoint and the REST API. The
 * plaintext is returned exactly once at creation and never stored or shown
 * again; `tokenPrefix` is the token's first 8 characters (e.g. "mdr_x7Qa1B"),
 * enough to identify a token in listings without exposing it. Listings never
 * carry the hash.
 */
export const API_TOKEN_DTO = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  tokenPrefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiTokenDto = z.infer<typeof API_TOKEN_DTO>;

/** API token creation request: name is the user-chosen label (issue #215). */
export const CREATE_API_TOKEN_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
});
export type CreateApiTokenRequest = z.infer<typeof CREATE_API_TOKEN_REQUEST>;

/** Creation response — `plaintext` appears here and nowhere else, ever. */
export const CREATE_API_TOKEN_RESPONSE = z.object({
  token: API_TOKEN_DTO,
  plaintext: z.string(),
});
export type CreateApiTokenResponse = z.infer<typeof CREATE_API_TOKEN_RESPONSE>;

/** Hard cap on tokens per user — bounds a runaway script's row creation. */
export const API_TOKEN_LIMIT_PER_USER = 25;

export const MODULE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  path: z.string(),
});
export type ModuleDto = z.infer<typeof MODULE_DTO>;

/**
 * Module visibility (issue #166): the global hidden-module list — a
 * presentational preference stored server-side and applied to every user.
 * The request validates id shape, not registry membership — an id the
 * registry does not know stays a valid stored value (the web-only games
 * stub was hideable this way until #213 removed it).
 */
export const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;
/** Bounds the stored list — one entry per module, with headroom for stubs. */
export const MODULE_VISIBILITY_LIMIT = 16;

export const MODULE_VISIBILITY_RESPONSE = z.object({
  hidden: z.array(z.string()),
});
export type ModuleVisibilityResponse = z.infer<typeof MODULE_VISIBILITY_RESPONSE>;

export const MODULE_VISIBILITY_REQUEST = z.object({
  hidden: z.array(z.string().regex(MODULE_ID_PATTERN)).max(MODULE_VISIBILITY_LIMIT),
});
export type ModuleVisibilityRequest = z.infer<typeof MODULE_VISIBILITY_REQUEST>;

/**
 * Response of an endpoint that starts a job (issue #63). The id may belong to an
 * already-queued job: triggers for the same target deduplicate via BullMQ
 * jobIds, so the response is the id of the job that will run.
 */
export const STARTED_JOB_DTO = z.object({
  jobId: z.string(),
});
export type StartedJobDto = z.infer<typeof STARTED_JOB_DTO>;

/**
 * Modules that may own root folders (issue #22): the set the content-type
 * mapping produces. Not-yet-installed modules may also own one, so content
 * locations can be defined before the module ships — 'audiobooks' (M24,
 * #403) is one: its root folders are usable before the module registers
 * (#411).
 */
export const ROOT_FOLDER_MODULE = z.enum(['tv', 'movies', 'music', 'books', 'audiobooks']);
export type RootFolderModule = z.infer<typeof ROOT_FOLDER_MODULE>;

/**
 * Modules whose files Mediarr matches to titles, by itself (#640) or with a
 * person's help (#645). The files of the others are only recorded: nothing
 * looks them up, so none of them is waiting for a title. 'audiobooks' joins
 * when its scanner settles files (#404).
 */
export const MATCHED_MODULE = ROOT_FOLDER_MODULE.extract(['tv', 'movies', 'music', 'books']);
export type MatchedModule = z.infer<typeof MATCHED_MODULE>;

/**
 * What the server can do with a root folder (issue #604). Everything but
 * `writable` and `read_only` means its files cannot be reached. `read_only`
 * is enough to scan and play; imports need `writable`.
 */
export const ROOT_FOLDER_STATE = z.enum([
  'writable',
  'read_only',
  'not_found',
  'not_a_directory',
  'no_permission',
  /** No answer in time, such as a network drive that is offline. */
  'unresponsive',
  'io_error',
  /** Not checked yet, or kept from it by other folders that do not answer. */
  'unknown',
]);
export type RootFolderState = z.infer<typeof ROOT_FOLDER_STATE>;

/**
 * A root folder: the directory where a module's content lives. The path is
 * normalized server-side (absolute, no "..", no trailing slash) and must not
 * duplicate or overlap another root folder — both are rejected at write time.
 */
export const ROOT_FOLDER_DTO = z.object({
  id: z.string(),
  moduleId: ROOT_FOLDER_MODULE,
  path: z.string(),
  createdAt: z.string(),
  state: ROOT_FOLDER_STATE,
  /** When the state was found, in ISO-8601; null while it is `unknown`. */
  checkedAt: z.string().nullable(),
});
export type RootFolderDto = z.infer<typeof ROOT_FOLDER_DTO>;

/** Root-folder create/edit request; path shape is validated further server-side. */
export const ROOT_FOLDER_REQUEST = z.object({
  moduleId: ROOT_FOLDER_MODULE,
  path: z.string().min(1).max(4096),
});
export type RootFolderRequest = z.infer<typeof ROOT_FOLDER_REQUEST>;

/** Asks whether the server can use a folder, before it is saved (issue #645). */
export const ROOT_FOLDER_CHECK_REQUEST = z.object({
  path: ROOT_FOLDER_REQUEST.shape.path,
  /** The root folder that is being edited: its own path is no conflict. */
  rootFolderId: z.string().uuid().optional(),
});
export type RootFolderCheckRequest = z.infer<typeof ROOT_FOLDER_CHECK_REQUEST>;

export const ROOT_FOLDER_CHECK_RESPONSE = z.object({
  /** As it would be saved. */
  path: z.string(),
  state: ROOT_FOLDER_STATE,
});
export type RootFolderCheckResponse = z.infer<typeof ROOT_FOLDER_CHECK_RESPONSE>;

/**
 * What is known about a file in a root folder (issue #637). `new` waits to be
 * identified, `ignored` is an admin's choice.
 */
export const LIBRARY_FILE_STATE = z.enum(['new', 'identified', 'unidentified', 'ignored']);
export type LibraryFileState = z.infer<typeof LIBRARY_FILE_STATE>;

/** Why a file is `unidentified`. */
export const LIBRARY_FILE_REASON = z.enum([
  /** Its name, or that of a folder it is in, is not valid UTF-8, so it cannot be opened. */
  'name_not_utf8',
  /**
   * An import placed it, but nothing it named is tracked — the title is
   * not in the library, or matches more than one row (#639). Identification
   * from the file's name and tags (#640-#643) is what settles these.
   */
  'no_tracked_match',
  /**
   * Identification ran (#640-#643) and nothing matched clearly: the file's
   * name and tags name no tracked row, and a provider search, when there is
   * one, found no clear match. The best guesses ride in `candidates` for
   * #645 to offer.
   */
  'no_clear_match',
  /**
   * The series of the file is known, but its name does not say for certain
   * which episode it is (#641): no number at all, a number without a season
   * that several seasons have, or a date on which nothing aired. Looked at
   * again with every run, because the provider may add the episode later.
   */
  'no_episode_number',
  /**
   * The file is a known ebook format, but its own details could not be read
   * out of it (#643): the container is damaged, or it is beyond the reader's
   * limits — a zip bomb, an oversized entry. Recorded with no candidates, so
   * the scan goes on past it; an admin's removal resets the file to `new`
   * (#521), which is how a replaced file is identified again.
   */
  'unreadable_file',
]);
export type LibraryFileReason = z.infer<typeof LIBRARY_FILE_REASON>;

/**
 * One best guess for an unidentified file (#640-#643), stored in
 * `library_files.candidates` and offered by #645's "Choose title". Movies and
 * TV fill it today; books fill it with #643 and music with #642.
 */
export const LIBRARY_FILE_CANDIDATE = z.object({
  /**
   * The provider's id, for a guess from TMDB: a movie's or a series', after the
   * module of the file. Null for the library's own rows.
   */
  tmdbId: z.number().nullable(),
  /** The tracked movie's id, for a guess that is a row the library already has. Null for provider guesses. */
  movieId: z.string().uuid().nullable(),
  /** The same for a tracked series (#641); absent on a guess for a movie. */
  seriesId: z.string().uuid().nullish(),
  /** The same for a tracked book (#643); absent on a guess for a movie or a series. */
  bookId: z.string().uuid().nullish(),
  /** The same for a tracked album (#642); absent on a guess for another module's row. */
  albumId: z.string().uuid().nullish(),
  /**
   * The OpenLibrary work key, for a guess from a books provider search (#643):
   * what a person's choice would track the book by. Null for the other modules'
   * guesses and for a book guess with no work behind it.
   */
  workKey: z.string().nullish(),
  /** The guess's title, as the provider or the tracked row reports it. */
  title: z.string(),
  /** The guess's release year; null when unknown. */
  year: z.number().nullable(),
});
export type LibraryFileCandidate = z.infer<typeof LIBRARY_FILE_CANDIDATE>;

/** The guesses of one file, best first — a bounded handful, never a search dump. */
export const LIBRARY_FILE_CANDIDATES = z.array(LIBRARY_FILE_CANDIDATE).max(5);
export type LibraryFileCandidates = z.infer<typeof LIBRARY_FILE_CANDIDATES>;

/** Why the inside of a file could not be read (issue #605). */
export const LIBRARY_FILE_READ_ERROR = z.enum([
  'empty_file',
  /** Damaged, or no format Mediarr knows, such as a disc image or a playlist. */
  'not_recognized',
  /** Neither video nor audio in it. */
  'no_tracks',
  'no_permission',
  /** The disk answers, but the file could not be read to the end. */
  'read_failed',
  'timed_out',
  /** ffprobe crashed on it, or answered more than a media file can hold. */
  'reader_failed',
]);
export type LibraryFileReadError = z.infer<typeof LIBRARY_FILE_READ_ERROR>;

/** Why a scan of a root folder stopped (issue #637). It then marked no file as missing. */
export const LIBRARY_SCAN_REASON = z.enum([
  'folder_not_found',
  'folder_not_a_directory',
  'folder_no_permission',
  'folder_unresponsive',
  'folder_io_error',
  /** Other folders that do not answer kept this one from being looked at. */
  'folder_not_checked',
  /** Another disk was mounted there during the scan, or the root folder was edited. */
  'folder_changed',
  /** No media files at all, where there were some. */
  'folder_empty',
  /** More files are gone than an admin has confirmed. */
  'many_missing',
  /** An admin stopped it (issue #645). */
  'stopped_by_admin',
  'internal_error',
]);
export type LibraryScanReason = z.infer<typeof LIBRARY_SCAN_REASON>;

export const LIBRARY_SCAN_STATUS = z.enum(['running', 'completed', 'stopped']);
export type LibraryScanStatus = z.infer<typeof LIBRARY_SCAN_STATUS>;

export const LIBRARY_SCAN_COUNTS = z.object({
  /** Media files the scan found. */
  files: z.number().int(),
  added: z.number().int(),
  changed: z.number().int(),
  /** Found again under another name or in another folder. */
  moved: z.number().int(),
  /** Were missing and are back. */
  restored: z.number().int(),
  /**
   * Newly marked as missing. After `folder_empty` and `many_missing`: how many
   * would be, once an admin confirms it.
   */
  missing: z.number().int(),
  /** Files and folders that could not be read. What is known about them stays as it is. */
  unreadable: z.number().int(),
});
export type LibraryScanCounts = z.infer<typeof LIBRARY_SCAN_COUNTS>;

/** The files of a root folder that are there, by what is known about them. */
export const LIBRARY_FILE_COUNTS = z.object({
  /** They belong to a title. */
  identified: z.number().int(),
  unidentified: z.number().int(),
  ignored: z.number().int(),
  /** Found, and not looked at yet. */
  new: z.number().int(),
});
export type LibraryFileCounts = z.infer<typeof LIBRARY_FILE_COUNTS>;

/** The latest scan of a whole root folder. */
export const LIBRARY_SCAN_DTO = z.object({
  rootFolderId: z.string(),
  moduleId: ROOT_FOLDER_MODULE,
  /** Null when the folder was never scanned. */
  status: LIBRARY_SCAN_STATUS.nullable(),
  reason: LIBRARY_SCAN_REASON.nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** When a scan last completed. */
  completedAt: z.string().nullable(),
  counts: LIBRARY_SCAN_COUNTS,
  /** Another scan has to end before this folder's starts. */
  waiting: z.boolean(),
  /** How far a scan of the whole folder is; null when none is running. */
  progress: z
    .object({
      checked: z.number().int(),
      /** How many files there were before; null when the folder is new. New files come on top. */
      total: z.number().int().nullable(),
    })
    .nullable(),
  files: LIBRARY_FILE_COUNTS,
});
export type LibraryScanDto = z.infer<typeof LIBRARY_SCAN_DTO>;

export const LIBRARY_SCAN_LIST_RESPONSE = z.object({ scans: z.array(LIBRARY_SCAN_DTO) });
export type LibraryScanListResponse = z.infer<typeof LIBRARY_SCAN_LIST_RESPONSE>;

/** Starts a scan of one root folder, or of every root folder of a module. */
export const LIBRARY_SCAN_REQUEST = z.union([
  z.strictObject({ rootFolderId: z.string().uuid() }),
  z.strictObject({ moduleId: ROOT_FOLDER_MODULE }),
]);
export type LibraryScanRequest = z.infer<typeof LIBRARY_SCAN_REQUEST>;

export const LIBRARY_SCAN_STARTED_RESPONSE = z.object({
  jobs: z.array(z.object({ rootFolderId: z.string(), jobId: z.string() })),
});
export type LibraryScanStartedResponse = z.infer<typeof LIBRARY_SCAN_STARTED_RESPONSE>;

/** A movie, series, album or book whose files the media folders do not have. */
export const LIBRARY_MATCH_TITLE = z.object({
  id: z.string(),
  title: z.string(),
  year: z.number().int().nullable(),
  /** How many of its episodes, tracks or editions have no file. */
  files: z.number().int(),
  /** Mediarr looks for it once the searches go on. */
  isMonitored: z.boolean(),
});
export type LibraryMatchTitle = z.infer<typeof LIBRARY_MATCH_TITLE>;

/** How many titles without a file are named; the counts cover all of them. */
export const LIBRARY_MATCH_TITLES_LIMIT = 200;

const LIBRARY_MATCH_MISSING = z.object({
  /** Titles with at least one file that was not found. */
  titles: z.number().int(),
  /** Those of them that Mediarr looks for. */
  monitored: z.number().int(),
  items: z.array(LIBRARY_MATCH_TITLE),
});

/**
 * What the titles of an older library have in the media folders. It counts
 * files: movies, episodes, tracks and book editions.
 */
export const LIBRARY_MATCH_MODULE = z.object({
  moduleId: MATCHED_MODULE,
  /** What the library had a file for, before Mediarr read the folders. */
  files: z.number().int(),
  /** Those of them that are in the media folders. */
  matched: z.number().int(),
  missing: LIBRARY_MATCH_MISSING,
  /** Files in the media folders that the library did not have. */
  newFiles: z.number().int(),
  /** Files that nobody could give a title yet. */
  unidentified: z.number().int(),
  /** Files that were not looked at yet. */
  waiting: z.number().int(),
});
export type LibraryMatchModule = z.infer<typeof LIBRARY_MATCH_MODULE>;

/** A folder that the library's files were in, by its old path. */
export const LIBRARY_MATCH_FOLDER = z.object({
  moduleId: MATCHED_MODULE,
  path: z.string(),
  files: z.number().int(),
  found: z.number().int(),
  /** Where Mediarr found most of them; null when it found none by their paths. */
  mediaFolder: z.string().nullable(),
});
export type LibraryMatchFolder = z.infer<typeof LIBRARY_MATCH_FOLDER>;

export const LIBRARY_MATCH_PROBLEM = z.object({
  code: z.enum([
    /**
     * An admin can accept these four: the files may be gone on purpose. Only
     * an install without any media folder has to add one first.
     */
    'no_media_folder',
    'folder_not_found',
    /** The scan could not open some folders in this one, and titles are missing. */
    'partly_unreadable',
    /** A media type with a scanned folder, and none of its files. */
    'nothing_found',
    'folder_unreachable',
    'not_scanned',
    'scanning',
  ]),
  moduleId: MATCHED_MODULE,
  /** The media folder, or for `folder_not_found` the old one. */
  path: z.string().nullable(),
  /** Whether matching is refused, or only has to be confirmed. */
  isBlocking: z.boolean(),
});
export type LibraryMatchProblem = z.infer<typeof LIBRARY_MATCH_PROBLEM>;

/** What matching would do, found without changing anything. */
export const LIBRARY_MATCH_CHECK = z.object({
  modules: z.array(LIBRARY_MATCH_MODULE),
  folders: z.array(LIBRARY_MATCH_FOLDER),
  problems: z.array(LIBRARY_MATCH_PROBLEM),
  /** A whole media type would lose its files, so matching needs `acceptNothingFound` too. */
  findsNothing: z.boolean(),
});
export type LibraryMatchCheck = z.infer<typeof LIBRARY_MATCH_CHECK>;

/**
 * Where an older library stands that Mediarr did not read from the media
 * folders itself (issue #648). `match`: its titles still have to be matched to
 * the files there. `review`: they are, and nobody has looked at the result.
 * `done` is every other install. Automatic searches wait until then.
 */
export const LIBRARY_MATCH_STEP = z.enum(['match', 'review', 'done']);
export type LibraryMatchStep = z.infer<typeof LIBRARY_MATCH_STEP>;

export const LIBRARY_MATCH_DTO = z.object({
  step: LIBRARY_MATCH_STEP,
  /** When an admin matched the library; null for an install that never had to. */
  matchedAt: z.string().nullable(),
  /** What came of it, as it is now; null unless the step is `review`. */
  result: z
    .object({
      modules: z.array(
        LIBRARY_MATCH_MODULE.pick({
          moduleId: true,
          files: true,
          matched: true,
          missing: true,
          waiting: true,
        }),
      ),
    })
    .nullable(),
});
export type LibraryMatchDto = z.infer<typeof LIBRARY_MATCH_DTO>;

export const LIBRARY_MATCH_REQUEST = z.strictObject({
  /** The admin has seen the problems that do not block, and goes on all the same. */
  acceptMissing: z.boolean().default(false),
  /**
   * Nothing of a media type was found, and the admin says that its files are
   * gone for good. Apart from `acceptMissing`, since a disk that is not mounted
   * looks the same.
   */
  acceptNothingFound: z.boolean().default(false),
});
export type LibraryMatchRequest = z.input<typeof LIBRARY_MATCH_REQUEST>;

/** When the scheduled library scan runs (issue #647): one schedule for every media type. */
export const LIBRARY_SCAN_FREQUENCY = z.enum(['daily', 'every12hours', 'weekly']);
export type LibraryScanFrequency = z.infer<typeof LIBRARY_SCAN_FREQUENCY>;

/** 'HH:MM' on a 24-hour clock — the time of day a scheduled library scan runs. */
export const LIBRARY_SCAN_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The library scan settings (issue #647), stored under 'library-scan.settings'
 * in the settings table. Scheduled daily at 04:00 and watching on by default:
 * file events are unreliable on NFS, SMB and some Docker hosts, so watching
 * never replaces the schedule (#647).
 */
export const LIBRARY_SCAN_SETTINGS_DTO = z.object({
  schedule: z.object({
    /** False means manual only: an admin starts the scans from the API. */
    enabled: z.boolean(),
    frequency: LIBRARY_SCAN_FREQUENCY,
    /** The time of day in the SERVER's timezone — the container's timezone,
     * UTC unless the deployment sets TZ. Read for 'daily' and 'weekly';
     * 'every12hours' runs on an interval and ignores it. */
    time: z.string().regex(LIBRARY_SCAN_TIME_PATTERN),
    /** 0 = Sunday … 6 = Saturday, cron numbering; only read when frequency
     * is 'weekly'. */
    dayOfWeek: z.number().int().min(0).max(6),
  }),
  watch: z.object({
    /** Watching the media folders for changes. Off leaves the schedule alone
     * to keep the library up to date. */
    enabled: z.boolean(),
  }),
});
export type LibraryScanSettings = z.infer<typeof LIBRARY_SCAN_SETTINGS_DTO>;

/** The effective settings when no settings row exists yet (issue #647). */
export const DEFAULT_LIBRARY_SCAN_SETTINGS: LibraryScanSettings = {
  schedule: { enabled: true, frequency: 'daily', time: '04:00', dayOfWeek: 0 },
  watch: { enabled: true },
};

/** Settings edit request; omitted fields keep their stored value (issue
 * #647, the posture of the backup schedule's #570). */
export const LIBRARY_SCAN_SETTINGS_REQUEST = z.object({
  schedule: z
    .object({
      enabled: z.boolean().optional(),
      frequency: LIBRARY_SCAN_FREQUENCY.optional(),
      time: z.string().regex(LIBRARY_SCAN_TIME_PATTERN).optional(),
      dayOfWeek: z.number().int().min(0).max(6).optional(),
    })
    .optional(),
  watch: z.object({ enabled: z.boolean().optional() }).optional(),
});
export type LibraryScanSettingsRequest = z.infer<typeof LIBRARY_SCAN_SETTINGS_REQUEST>;

/** A tracked series (issue #24). `tmdbId` stays null until the series is matched with the metadata provider (issue #23). */
export const TV_SERIES_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  firstAiredAt: z.string().nullable(),
  /** Provider-defined, e.g. 'continuing' or 'ended'; null when unknown. */
  status: z.string().nullable(),
  network: z.string().nullable(),
  monitored: z.boolean(),
  /** Series folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #109); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  createdAt: z.string(),
});
export type TvSeriesDto = z.infer<typeof TV_SERIES_DTO>;

export const TV_SEASON_DTO = z.object({
  id: z.string(),
  seriesId: z.string(),
  /** 0 is the specials season. */
  seasonNumber: z.number(),
});
export type TvSeasonDto = z.infer<typeof TV_SEASON_DTO>;

export const TV_EPISODE_DTO = z.object({
  id: z.string(),
  seasonId: z.string(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  overview: z.string().nullable(),
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
  monitored: z.boolean(),
  filePath: z.string().nullable(),
  /** Quality slot; shape lands with quality profiles (issue #27). */
  quality: z.unknown().nullable(),
});
export type TvEpisodeDto = z.infer<typeof TV_EPISODE_DTO>;

/**
 * Quality model (issue #109). A quality is a resolution/source pair; the
 * catalogs below are the static, code-managed vocabulary (no DB rows, no
 * definition CRUD — Sonarr's DB catalog exists mainly for user-defined
 * custom qualities, which Mediarr doesn't support yet). Array order is the
 * preference order, best first — grading (#110) compares against it.
 *
 * Declared before the DTOs that embed it — MOVIE_DTO below and the TV
 * calendar DTO further down — because zod schemas evaluate at module
 * load; a forward reference would throw a TDZ ReferenceError.
 */
export const QUALITY_RESOLUTIONS = ['2160p', '1080p', '720p', '576p', '480p'] as const;
export const QUALITY_SOURCES = ['bluray', 'web', 'hdtv', 'dvd'] as const;

export const QUALITY = z.object({
  resolution: z.enum(QUALITY_RESOLUTIONS),
  source: z.enum(QUALITY_SOURCES),
});
export type TvQuality = z.infer<typeof QUALITY>;

/** Every catalog combination, best first — the seeded "Any" profile's list. */
export function allQualities(): TvQuality[] {
  return QUALITY_RESOLUTIONS.flatMap((resolution) =>
    QUALITY_SOURCES.map((source) => ({ resolution, source })),
  );
}

/** The graded result stored in tv_episodes.quality (contract from #109). */
export const TV_EPISODE_QUALITY = QUALITY.extend({
  /** How the quality was determined; filename tokens for now (#110). */
  gradedFrom: z.literal('filename'),
});
export type TvEpisodeQuality = z.infer<typeof TV_EPISODE_QUALITY>;

/** The graded file quality stored in movies.quality (contract from #144). */
export const MOVIE_FILE_QUALITY = QUALITY.extend({
  /** How the quality was determined; filename tokens for now (#144). */
  gradedFrom: z.literal('filename'),
});
export type MovieFileQuality = z.infer<typeof MOVIE_FILE_QUALITY>;

/**
 * Music quality model (M6, issue #41) — format-based grading with NO
 * resolution concept, the music half of the quality vocabulary. Same
 * contract as the video catalog above (#109): static, code-managed
 * (no DB rows, no definition CRUD), array order is the preference order
 * best first, and grading compares against it. Lossless formats rank
 * above lossy ones; within lossy formats v1 ranks by FORMAT only —
 * bitrateKbps is recorded when explicitly parseable but is not a
 * ranking input (filenames rarely carry it, and a guess is never made).
 */
export const MUSIC_QUALITY_FORMATS = [
  'flac',
  'alac',
  'wav',
  'aiff',
  'mp3',
  'aac',
  'ogg',
  'opus',
] as const;

/** The formats treated as lossless — a ranking/UI label, never guessed for unknowns. */
export const MUSIC_LOSSLESS_FORMATS = ['flac', 'alac', 'wav', 'aiff'] as const;

export const MUSIC_QUALITY = z.object({
  format: z.enum(MUSIC_QUALITY_FORMATS),
});
export type MusicQuality = z.infer<typeof MUSIC_QUALITY>;

/** Every catalog format, best first — the seeded "Any" profile's list. */
export function allMusicQualities(): MusicQuality[] {
  return MUSIC_QUALITY_FORMATS.map((format) => ({ format }));
}

/** True for lossless formats; unknown formats are not lossless. */
export function isLosslessMusicFormat(format: string): boolean {
  return (MUSIC_LOSSLESS_FORMATS as readonly string[]).includes(format);
}

/** The graded file quality stored in music_tracks.quality (contract from #41). */
export const MUSIC_FILE_QUALITY = MUSIC_QUALITY.extend({
  /** Explicitly parsed bitrate in kbps; null when absent — never guessed. */
  bitrateKbps: z.number().int().positive().nullable(),
  /** How the quality was determined; filename extension for now (#41). */
  gradedFrom: z.literal('filename'),
});
export type MusicFileQuality = z.infer<typeof MUSIC_FILE_QUALITY>;

/**
 * The wide-artwork sizes (issue #586): the tile size a library grid page
 * loads, and the larger featured size the home hero and title pop-ups show.
 * Modules store the bare TMDB backdrop path and build both URLs from it at
 * serialization time, so a page of 50 tiles never downloads featured-size
 * pictures. The widths double as the artwork proxy's allow-list (#172).
 *
 * The tile width is 780, not a round 300: the wide tiles render 220–360 px
 * (TileRow.tsx) and most screens are at least 2× that in real pixels, so
 * 300 looks blurry — 780 is TMDB's next backdrop size up.
 */
export const BACKDROP_TILE_WIDTH = 780;
export const BACKDROP_FEATURED_WIDTH = 1280;

/** A TMDB image URL at one of the documented widths (w780, w1280, ...). */
export function tmdbImageUrlAt(width: number, path: string): string {
  return `https://image.tmdb.org/t/p/w${width}${path}`;
}

/**
 * The two backdrop URLs a library or detail DTO carries (issue #586): the
 * stored TMDB path wins, then the picture Mediarr keeps from the title's
 * folder (#644); with neither, both are null and the web falls back to the
 * poster on a blurred background.
 */
export function backdropUrlsFor(source: {
  backdropPath: string | null;
  /** The title's own backdrop (#644). */
  own?: { kind: ArtworkKind; id: string; version: string | null };
}): { backdropUrl: string | null; backdropUrlLarge: string | null } {
  if (source.backdropPath !== null) {
    return {
      backdropUrl: tmdbImageUrlAt(BACKDROP_TILE_WIDTH, source.backdropPath),
      backdropUrlLarge: tmdbImageUrlAt(BACKDROP_FEATURED_WIDTH, source.backdropPath),
    };
  }
  if (source.own?.version) {
    const { kind, id, version } = source.own;
    return {
      backdropUrl: artworkUrl(kind, id, 'backdrop', version, BACKDROP_TILE_WIDTH),
      backdropUrlLarge: artworkUrl(kind, id, 'backdrop', version, BACKDROP_FEATURED_WIDTH),
    };
  }
  return { backdropUrl: null, backdropUrlLarge: null };
}

/**
 * A tracked movie (M5, issue #35). Movies are flat: the row carries the
 * provider key (null until matched, issue #34), the monitoring flag, and
 * the file state the TV module spreads across episode rows.
 */
export const MOVIE_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /**
   * Wide backdrop for the tile and featured surfaces (#586): the TMDB
   * backdrop at tile size, or the one Mediarr keeps itself (#644); null when
   * the title has no backdrop at all.
   */
  backdropUrl: z.string().nullable(),
  /** The same backdrop at featured size (#586); null with `backdropUrl`. */
  backdropUrlLarge: z.string().nullable(),
  year: z.number().nullable(),
  /**
   * Cinema/digital/physical release dates for the release-date country
   * (#519), YYYY-MM-DD or null when TMDB reports none. They are the
   * inputs to `released`, which the server computes — clients never
   * re-derive the rule.
   */
  theatricalReleaseDate: z.string().nullable(),
  digitalReleaseDate: z.string().nullable(),
  physicalReleaseDate: z.string().nullable(),
  /**
   * Whether the movie counts as released (#519): at the earlier of the
   * digital and physical dates, else 90 days after the cinema date, else
   * once a year-only movie's year is over, else immediately when it has
   * no date and no year. The missing list and the wanted sweep skip
   * unreleased movies; manual search and grab do not.
   */
  released: z.boolean(),
  monitored: z.boolean(),
  /** Movie folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (MOVIE_FILE_QUALITY); null until a file is
   * imported (#144). Typed since #38: the slot's shape is the #37 contract,
   * and every producer parses it never-guessed before serializing.
   */
  quality: MOVIE_FILE_QUALITY.nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MovieDto = z.infer<typeof MOVIE_DTO>;

/** A movie search hit from the metadata provider (issue #34). */
export const MOVIE_METADATA_SEARCH_HIT = z.object({
  tmdbId: z.number(),
  title: z.string(),
  /**
   * The title in the movie's original language (#640: "titles in another
   * language" is an acceptance point) — file identification compares it
   * too, because a search answered in one language names a movie in
   * another. Null when the provider reports none.
   */
  originalTitle: z.string().nullable(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no release date. */
  releaseDate: z.string().nullable(),
});
export type MovieMetadataSearchHit = z.infer<typeof MOVIE_METADATA_SEARCH_HIT>;

/** Franchise reference carried by a movie; collection grouping lands with issue #36. */
export const MOVIE_METADATA_COLLECTION_REF = z.object({
  tmdbId: z.number(),
  name: z.string(),
});
export type MovieMetadataCollectionRef = z.infer<typeof MOVIE_METADATA_COLLECTION_REF>;

/** Full movie details from the metadata provider (issue #34). */
export const MOVIE_METADATA = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  backdropUrl: z.string().nullable(),
  /**
   * The bare TMDB backdrop image path (#586) — what the refresh stores;
   * null when TMDB reports no backdrop.
   */
  backdropPath: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no release date. */
  releaseDate: z.string().nullable(),
  /**
   * The configured country's release dates (#519), asked for through the
   * getMovie options — the refresh and the add flow store them. Absent
   * when the provider does not track release dates; null when it tracks
   * them but reports none for the country (a date TMDB withdrew is gone,
   * never kept).
   */
  theatricalReleaseDate: z.string().nullable().optional(),
  digitalReleaseDate: z.string().nullable().optional(),
  physicalReleaseDate: z.string().nullable().optional(),
  /** Runtime in minutes; null when TMDB reports none. */
  runtimeMinutes: z.number().nullable(),
  /** Genre names in TMDB order. */
  genres: z.array(z.string()),
  /** Franchise this movie belongs to; null for stand-alone movies. */
  collection: MOVIE_METADATA_COLLECTION_REF.nullable(),
});
export type MovieMetadata = z.infer<typeof MOVIE_METADATA>;

/**
 * Collection row as the admin toggle answers it (issue #36). The read view
 * carries the members on top of this summary (MOVIE_COLLECTION_DTO).
 */
export const MOVIE_COLLECTION_SUMMARY_DTO = z.object({
  id: z.string(),
  tmdbId: z.number(),
  name: z.string(),
  monitored: z.boolean(),
});
export type MovieCollectionSummaryDto = z.infer<typeof MOVIE_COLLECTION_SUMMARY_DTO>;

/** A member movie inside a collection view (issue #36) — identity plus the display and file state the UI needs. */
export const MOVIE_COLLECTION_MEMBER_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  year: z.number().nullable(),
  posterUrl: z.string().nullable(),
  monitored: z.boolean(),
  filePath: z.string().nullable(),
});
export type MovieCollectionMemberDto = z.infer<typeof MOVIE_COLLECTION_MEMBER_DTO>;

/** A TMDB collection (franchise) with its member movies (issue #36). */
export const MOVIE_COLLECTION_DTO = MOVIE_COLLECTION_SUMMARY_DTO.extend({
  movies: z.array(MOVIE_COLLECTION_MEMBER_DTO),
});
export type MovieCollectionDto = z.infer<typeof MOVIE_COLLECTION_DTO>;

/** Collection-list response: every collection, members grouped under it. */
export const MOVIE_COLLECTIONS_RESPONSE_DTO = z.object({
  collections: z.array(MOVIE_COLLECTION_DTO),
});
export type MovieCollectionsResponse = z.infer<typeof MOVIE_COLLECTIONS_RESPONSE_DTO>;

/**
 * Missing-movie list (issue #36): monitored movies without a file — the
 * movie counterpart of the TV missing view (#102). Movies have no air
 * dates, so "missing" needs no temporal predicate; quality-based upgrade
 * candidates arrive with movie quality profiles (#37).
 */
export const MOVIE_MISSING_RESPONSE_DTO = z.object({
  movies: z.array(MOVIE_DTO),
  total: LIST_TOTAL,
});
export type MovieMissingResponse = z.infer<typeof MOVIE_MISSING_RESPONSE_DTO>;

/**
 * A movie whose file could be better (issue #593), with the quality that its
 * profile prefers over the one it has.
 */
export const MOVIE_UPGRADE_CANDIDATE_DTO = MOVIE_DTO.extend({ preferredQuality: QUALITY });
export type MovieUpgradeCandidateDto = z.infer<typeof MOVIE_UPGRADE_CANDIDATE_DTO>;

/**
 * Wanted list (issue #37): the Radarr-parity pair — monitored movies with
 * no file at all (`missing`) plus movies whose graded file quality ranks
 * below their profile's cutoff (`upgradeCandidates`). Candidates come from
 * the stored filename grade, never guessed: ungraded movies are absent,
 * and the comparison is against the stored grade, not a re-verified file.
 */
export const MOVIE_WANTED_RESPONSE_DTO = z.object({
  missing: z.array(MOVIE_DTO),
  missingTotal: LIST_TOTAL,
  upgradeCandidates: z.array(MOVIE_UPGRADE_CANDIDATE_DTO),
  upgradeCandidatesTotal: LIST_TOTAL,
});
export type MovieWantedResponse = z.infer<typeof MOVIE_WANTED_RESPONSE_DTO>;

/** Admin collection monitored-toggle request (issue #36), mirrors SERIES_MONITORED_REQUEST. */
export const MOVIE_COLLECTION_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MovieCollectionMonitoredRequest = z.infer<typeof MOVIE_COLLECTION_MONITORED_REQUEST>;

/** A series search hit from the metadata provider (issue #23). */
export const TV_METADATA_SEARCH_HIT = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no first-air date. */
  firstAiredAt: z.string().nullable(),
});
export type TvMetadataSearchHit = z.infer<typeof TV_METADATA_SEARCH_HIT>;

export const TV_METADATA_SEASON_REF = z.object({
  seasonNumber: z.number(),
  episodeCount: z.number(),
});
export type TvMetadataSeasonRef = z.infer<typeof TV_METADATA_SEASON_REF>;

/** Full series details from the metadata provider (issue #23). */
export const TV_METADATA_SERIES = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** TMDB backdrop at the provider's preview size (#586); null when none. */
  backdropUrl: z.string().nullable(),
  /**
   * The bare TMDB backdrop image path (#586) — what the refresh stores;
   * null when TMDB reports no backdrop.
   */
  backdropPath: z.string().nullable(),
  firstAiredAt: z.string().nullable(),
  /** TMDB status string, e.g. 'Returning Series' or 'Ended'. */
  status: z.string().nullable(),
  /** First listed network name, when TMDB reports one. */
  network: z.string().nullable(),
  seasons: z.array(TV_METADATA_SEASON_REF),
});
export type TvMetadataSeries = z.infer<typeof TV_METADATA_SERIES>;

/** One episode within a season, from the metadata provider (issue #23). */
export const TV_METADATA_EPISODE = z.object({
  seasonNumber: z.number(),
  episodeNumber: z.number(),
  title: z.string().nullable(),
  overview: z.string().nullable(),
  /** YYYY-MM-DD, or null when unaired/unknown. */
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
});
export type TvMetadataEpisode = z.infer<typeof TV_METADATA_EPISODE>;

/**
 * One movie-library grid row (issue #38). Movies are flat, so the grid row
 * is the movie itself: identity, display state and the file state the card
 * renders. A null `tmdbId` is the needs-identify state the grid surfaces;
 * null profile id/name means the movie falls back to the default profile.
 */
export const MOVIE_LIBRARY_ITEM_DTO = z.object({
  id: z.string(),
  title: z.string(),
  /** Null until the movie is matched with the metadata provider. */
  tmdbId: z.number().nullable(),
  year: z.number().nullable(),
  posterUrl: z.string().nullable(),
  /** Wide backdrop at tile size (#586); null when the title has none. */
  backdropUrl: z.string().nullable(),
  /** The same backdrop at featured size (#586); null with `backdropUrl`. */
  backdropUrlLarge: z.string().nullable(),
  monitored: z.boolean(),
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Profile name for display; null when the movie falls back to the default. */
  qualityProfileName: z.string().nullable(),
  filePath: z.string().nullable(),
  /** False while the movie is still to come out (#519), so it can't have a file yet. */
  released: z.boolean(),
  /** Graded file quality (#37); null until the movie's file is graded. */
  quality: MOVIE_FILE_QUALITY.nullable(),
});
export type MovieLibraryItemDto = z.infer<typeof MOVIE_LIBRARY_ITEM_DTO>;

/** Movie library listing: every tracked movie, ordered by title. */
export const MOVIE_LIBRARY_LIST_RESPONSE_DTO = z.object({
  movies: z.array(MOVIE_LIBRARY_ITEM_DTO),
  total: LIST_TOTAL,
});
export type MovieLibraryListResponse = z.infer<typeof MOVIE_LIBRARY_LIST_RESPONSE_DTO>;

/**
 * Movie detail (issue #38): the full tracked row (MOVIE_DTO) plus the
 * display joins the detail page renders — the profile name for the badge
 * and the collection (franchise) when the movie belongs to one.
 */
export const MOVIE_LIBRARY_DETAIL_DTO = MOVIE_DTO.extend({
  qualityProfileName: z.string().nullable(),
  /** All three are null for a movie outside any collection. */
  collectionId: z.string().nullable(),
  collectionName: z.string().nullable(),
  collectionMonitored: z.boolean().nullable(),
});
export type MovieLibraryDetailDto = z.infer<typeof MOVIE_LIBRARY_DETAIL_DTO>;

/** Admin movie monitored-toggle request (issue #38), mirrors SERIES_MONITORED_REQUEST. */
export const MOVIE_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MovieMonitoredRequest = z.infer<typeof MOVIE_MONITORED_REQUEST>;

/** A country code as TMDB's release dates carry it in iso_3166_1 (#519). */
export const RELEASE_DATE_COUNTRY = z.string().refine(isCountryCode);

/**
 * Movie-module settings (#519): the country whose TMDB release dates the
 * metadata refresh stores. Changed through the API for now — #522 reuses
 * the key when it adds the Settings-area controls.
 */
export const MOVIE_SETTINGS_DTO = z.object({
  releaseDateCountry: RELEASE_DATE_COUNTRY,
});
export type MovieSettingsDto = z.infer<typeof MOVIE_SETTINGS_DTO>;

/** Partial movie-settings update (#519): omitted fields keep their stored value. */
export const MOVIE_SETTINGS_REQUEST = z.object({
  releaseDateCountry: RELEASE_DATE_COUNTRY.optional(),
});
export type MovieSettingsRequest = z.infer<typeof MOVIE_SETTINGS_REQUEST>;

/**
 * Admin manual-identify request (issue #38): set this provider id for the
 * movie. Movies are flat — no provider-created children to purge — so
 * re-identifying a matched movie simply replaces the match and there is no
 * replace flag (contrast SERIES_TMDB_ID_REQUEST); a 409 tmdb_id_conflict
 * fires only when another movie already holds the id.
 */
export const MOVIE_TMDB_ID_REQUEST = z.object({
  tmdbId: z.number().int().positive().max(2_147_483_647),
});
export type MovieTmdbIdRequest = z.infer<typeof MOVIE_TMDB_ID_REQUEST>;

/**
 * One episode entry in a calendar window or the missing-episode list
 * (issue #102). Calendar and missing rows always carry an air date —
 * rows without one are neither upcoming nor "missing".
 */
export const TV_CALENDAR_EPISODE_DTO = z.object({
  episodeId: z.string(),
  seriesId: z.string(),
  seriesTitle: z.string(),
  seasonNumber: z.number(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  airDate: z.string(),
  stillUrl: z.string().nullable(),
  monitored: z.boolean(),
  /** True when the episode has a file (the has-file rule, #638). */
  hasFile: z.boolean(),
  /** Graded filename quality (#110) for badges; null when ungraded. */
  quality: TV_EPISODE_QUALITY.nullable(),
});
export type TvCalendarEpisodeDto = z.infer<typeof TV_CALENDAR_EPISODE_DTO>;

/** Calendar response: the validated request window plus its episodes. */
export const TV_CALENDAR_RESPONSE_DTO = z.object({
  /** Echo of the normalized window bounds, ISO-8601. */
  start: z.string(),
  end: z.string(),
  episodes: z.array(TV_CALENDAR_EPISODE_DTO),
});
export type TvCalendarResponse = z.infer<typeof TV_CALENDAR_RESPONSE_DTO>;

/**
 * The media types the cross-module calendar lists (#596). Audiobooks and
 * podcasts join when their modules land.
 */
export const CALENDAR_MEDIA_TYPE = z.enum(['tv', 'movie', 'music', 'book']);
export type CalendarMediaType = z.infer<typeof CALENDAR_MEDIA_TYPE>;

/**
 * What a calendar entry has become (#596): the library holds it, the
 * library wants it, its date has not arrived, or — for an aired TV special
 * (#596 review) — the library is not looking for it at all: the wanted
 * sweep leaves specials out (#297), while the TV calendar (#102) lists
 * them, so the cross-module list keeps them with this status instead of
 * dropping what the module's own calendar shows. `downloading` joins with
 * #532; until then a title being fetched answers as one of these.
 */
export const CALENDAR_ITEM_STATUS = z.enum([
  'in_library',
  'missing',
  'not_out_yet',
  'untracked',
]);
export type CalendarItemStatus = z.infer<typeof CALENDAR_ITEM_STATUS>;

/** Which of a movie's three release dates a calendar entry shows (#519). */
export const CALENDAR_MOVIE_RELEASE_DATE_TYPE = z.enum(['theatrical', 'digital', 'physical']);
export type CalendarMovieReleaseDateType = z.infer<typeof CALENDAR_MOVIE_RELEASE_DATE_TYPE>;

/**
 * One entry of the cross-module calendar (#596): a tracked title whose
 * date falls in the requested window, with the state of the library's hold
 * on it. The type-specific fields are null for the other media types;
 * artwork is stored for TV and movies only — albums and books carry no
 * cover column, so their entries answer null and the page falls back to a
 * tile.
 *
 * A movie with several of its release dates in the window answers one
 * entry per date (#596 review), each carrying its `releaseDateType` — the
 * `id` repeats across those entries, so it identifies the title, never one
 * entry.
 */
export const CALENDAR_ITEM_DTO = z.object({
  mediaType: CALENDAR_MEDIA_TYPE,
  /**
   * tv: episode id; movie: movie id — repeated across a movie's one entry
   * per release date in the window; music: album id; book: edition id — or
   * the book's own id for a tracked book without any edition (#596 review).
   */
  id: z.string(),
  /** The display title: an episode's own title when it has one. */
  title: z.string(),
  /** The calendar day (YYYY-MM-DD) the entry sits on. */
  date: z.string(),
  status: CALENDAR_ITEM_STATUS,
  /** TV context (#102's episode shape, minus what the calendar does not show). */
  seriesTitle: z.string().nullable(),
  /** The series an episode belongs to (#596 review): the calendar page groups episodes by it, and two series may share a title. */
  seriesId: z.string().nullable(),
  seasonNumber: z.number().nullable(),
  episodeNumber: z.string().nullable(),
  stillUrl: z.string().nullable(),
  /** The series' artwork, as the missing list (#593) carries it — an episode without a still shows its series' poster. */
  seriesPosterUrl: z.string().nullable(),
  /** Wide backdrop at tile size (#593's shape); null when none is stored. */
  seriesBackdropUrl: z.string().nullable(),
  /** Movie context. */
  posterUrl: z.string().nullable(),
  /** Which of the three #519 release dates `date` is (#596). */
  releaseDateType: CALENDAR_MOVIE_RELEASE_DATE_TYPE.nullable(),
  /** Music context. */
  artistName: z.string().nullable(),
  /** Book context: the edition's book and its author, for linking. */
  bookId: z.string().nullable(),
  authorName: z.string().nullable(),
});
export type CalendarItemDto = z.infer<typeof CALENDAR_ITEM_DTO>;

/** Cross-module calendar response: the window echo plus its entries. */
export const CALENDAR_RESPONSE_DTO = z.object({
  /** Echo of the normalized window bounds, ISO-8601. */
  start: z.string(),
  end: z.string(),
  items: z.array(CALENDAR_ITEM_DTO),
});
export type CalendarResponse = z.infer<typeof CALENDAR_RESPONSE_DTO>;

/** A missing episode, with the artwork of its series (issue #593). */
export const TV_MISSING_EPISODE_DTO = TV_CALENDAR_EPISODE_DTO.extend({
  /** Wide backdrop at tile size; null when none is stored. */
  seriesBackdropUrl: z.string().nullable(),
  seriesPosterUrl: z.string().nullable(),
});
export type TvMissingEpisodeDto = z.infer<typeof TV_MISSING_EPISODE_DTO>;

/** Missing-episode list: monitored episodes that aired without a file. */
export const TV_MISSING_RESPONSE_DTO = z.object({
  episodes: z.array(TV_MISSING_EPISODE_DTO),
  total: LIST_TOTAL,
});
export type TvMissingResponse = z.infer<typeof TV_MISSING_RESPONSE_DTO>;

/**
 * An episode whose file could be better (issue #593), with the quality that
 * its series' profile prefers over the one it has.
 */
export const TV_UPGRADE_CANDIDATE_DTO = TV_MISSING_EPISODE_DTO.extend({
  /** A file can be there without a known air date. */
  airDate: z.string().nullable(),
  preferredQuality: QUALITY,
});
export type TvUpgradeCandidateDto = z.infer<typeof TV_UPGRADE_CANDIDATE_DTO>;

/**
 * Wanted episodes (issue #593): those whose graded file ranks below the
 * cutoff of their series' profile, by the rules of MOVIE_WANTED_RESPONSE_DTO.
 * The missing ones have a list of their own (TV_MISSING_RESPONSE_DTO).
 */
export const TV_WANTED_RESPONSE_DTO = z.object({
  upgradeCandidates: z.array(TV_UPGRADE_CANDIDATE_DTO),
  upgradeCandidatesTotal: LIST_TOTAL,
});
export type TvWantedResponse = z.infer<typeof TV_WANTED_RESPONSE_DTO>;

/**
 * Per-series episode file stats (issue #123), derived with the same
 * predicates as the calendar/missing views: "aired" means an air date
 * strictly in the past, "withFile" means the episode is linked to a file.
 */
export const TV_SERIES_STATS_DTO = z.object({
  total: z.number(),
  aired: z.number(),
  withFile: z.number(),
  /** What the missing list holds of this series (issue #593). */
  missing: z.number(),
});
export type TvSeriesStatsDto = z.infer<typeof TV_SERIES_STATS_DTO>;

/**
 * One series-library grid row (issue #123). A null `tmdbId` is the
 * needs-identify state the grid surfaces; null profile id/name means the
 * series falls back to the default quality profile.
 */
export const TV_SERIES_LIST_ITEM_DTO = z.object({
  id: z.string(),
  title: z.string(),
  /** Null until the series is matched with the metadata provider. */
  tmdbId: z.number().nullable(),
  monitored: z.boolean(),
  /** Quality profile (issue #109); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Profile name for display; null when the series falls back to the default. */
  qualityProfileName: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** Wide backdrop at tile size (#586); null when the series has none. */
  backdropUrl: z.string().nullable(),
  /** The same backdrop at featured size (#586); null with `backdropUrl`. */
  backdropUrlLarge: z.string().nullable(),
  /** Provider-defined, e.g. 'Returning Series'; null when unknown. */
  status: z.string().nullable(),
  network: z.string().nullable(),
  /** Full ISO-8601 timestamp; null when unknown. */
  firstAiredAt: z.string().nullable(),
  stats: TV_SERIES_STATS_DTO,
  /**
   * Representative quality for the grid badge (issue #124): the best
   * graded quality among episodes that have files, ranked by the #109
   * catalog order. Null when no file-bearing episode is graded.
   */
  bestQuality: TV_EPISODE_QUALITY.nullable(),
});
export type TvSeriesListItemDto = z.infer<typeof TV_SERIES_LIST_ITEM_DTO>;

/** Series library listing: every tracked series, ordered by title. */
export const TV_SERIES_LIST_RESPONSE_DTO = z.object({
  series: z.array(TV_SERIES_LIST_ITEM_DTO),
  total: LIST_TOTAL,
});
export type TvSeriesListResponse = z.infer<typeof TV_SERIES_LIST_RESPONSE_DTO>;

/**
 * One episode in a series detail (issue #123), following the calendar DTO's
 * conventions: ISO air dates, a derived `hasFile`, and the quality slot
 * parsed never-guessed (malformed jsonb reports null).
 */
export const TV_SERIES_DETAIL_EPISODE_DTO = z.object({
  episodeId: z.string(),
  seasonNumber: z.number(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  /** Full ISO-8601 timestamp; null when unaired/unknown. */
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
  /** True when the episode has a file (the has-file rule, #638). */
  hasFile: z.boolean(),
  /** Graded filename quality (#110) for badges; null when ungraded. */
  quality: TV_EPISODE_QUALITY.nullable(),
});
export type TvSeriesDetailEpisodeDto = z.infer<typeof TV_SERIES_DETAIL_EPISODE_DTO>;

/** One season within a series detail, episodes in display order. */
export const TV_SERIES_DETAIL_SEASON_DTO = z.object({
  seasonNumber: z.number(),
  episodes: z.array(TV_SERIES_DETAIL_EPISODE_DTO),
});
export type TvSeriesDetailSeasonDto = z.infer<typeof TV_SERIES_DETAIL_SEASON_DTO>;

/**
 * Series detail (issue #123): the grid-row surface plus the overview/path
 * and the full seasons→episodes tree for the detail page.
 */
export const TV_SERIES_DETAIL_DTO = TV_SERIES_LIST_ITEM_DTO.extend({
  overview: z.string().nullable(),
  /** Series folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  seasons: z.array(TV_SERIES_DETAIL_SEASON_DTO),
});
export type TvSeriesDetailDto = z.infer<typeof TV_SERIES_DETAIL_DTO>;

/**
 * Where an episode stands (issue #590). `missing` is exactly what the missing
 * list and the statistics count. `untracked` aired too, but Mediarr doesn't
 * look for it: a special, or an episode that isn't monitored. `notAired` has
 * its date ahead, or none.
 */
export const TV_EPISODE_STATE = z.enum(['inLibrary', 'missing', 'untracked', 'notAired']);
export type TvEpisodeState = z.infer<typeof TV_EPISODE_STATE>;

/** One season in a series summary: enough for a season picker (issue #590). */
export const TV_SEASON_SUMMARY_DTO = z.object({
  /** 0 holds the specials. */
  seasonNumber: z.number(),
  episodes: z.number(),
  missing: z.number(),
});
export type TvSeasonSummaryDto = z.infer<typeof TV_SEASON_SUMMARY_DTO>;

/**
 * The series detail without its episodes (issue #590), so that a series with
 * many seasons opens quickly. Each season's episodes are read on their own.
 */
export const TV_SERIES_SUMMARY_DTO = TV_SERIES_DETAIL_DTO.omit({ seasons: true }).extend({
  /** In ascending order, so the specials come first. */
  seasons: z.array(TV_SEASON_SUMMARY_DTO),
  /** The season with the newest episode that has aired; null without seasons. */
  newestSeason: z.number().nullable(),
});
export type TvSeriesSummaryDto = z.infer<typeof TV_SERIES_SUMMARY_DTO>;

/** One season's episodes in display order (issue #590). */
export const TV_SERIES_SEASON_DTO = z.object({
  seasonNumber: z.number(),
  episodes: z.array(
    TV_SERIES_DETAIL_EPISODE_DTO.extend({
      state: TV_EPISODE_STATE,
      /**
       * Whether a player of Mediarr can open it. An episode can be `inLibrary`
       * without that, when no scan has found its file yet.
       */
      canPlay: z.boolean(),
    }),
  ),
});
export type TvSeriesSeasonDto = z.infer<typeof TV_SERIES_SEASON_DTO>;
export type TvSeriesSeasonEpisodeDto = TvSeriesSeasonDto['episodes'][number];

/** Admin monitored-toggle request (issue #123). */
export const SERIES_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type SeriesMonitoredRequest = z.infer<typeof SERIES_MONITORED_REQUEST>;

/**
 * Admin manual-identify request (issue #123): adopt this provider id for
 * the series. The bound matches the integer column; conflicts are checked
 * against the library server-side. `replace` (issue #131) carries explicit
 * replacement intent: absent/false keeps the 409 already_matched default on
 * a matched series; true replaces the match, purging file-less
 * provider-created episodes and resetting provider-managed series metadata.
 */
export const SERIES_TMDB_ID_REQUEST = z.object({
  tmdbId: z.number().int().positive().max(2_147_483_647),
  replace: z.boolean().optional(),
});
export type SeriesTmdbIdRequest = z.infer<typeof SERIES_TMDB_ID_REQUEST>;

export const QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate resolution/source pairs are rejected. */
  qualities: z.array(QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type QualityProfileRequest = z.infer<typeof QUALITY_PROFILE_REQUEST>;

export const TV_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type TvQualityProfileDto = z.infer<typeof TV_QUALITY_PROFILE_DTO>;

/** Series→profile assignment; null resets the series to the default profile. */
export const SERIES_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type SeriesProfileRequest = z.infer<typeof SERIES_PROFILE_REQUEST>;

/**
 * Movie quality profile (issue #37) — the movie counterpart of the TV
 * profile (#109): same shape, separate table and seeded default. The
 * request body reuses QUALITY_PROFILE_REQUEST.
 */
export const MOVIE_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type MovieQualityProfileDto = z.infer<typeof MOVIE_QUALITY_PROFILE_DTO>;

/** Movie→profile assignment; null resets the movie to the default profile. */
export const MOVIE_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type MovieProfileRequest = z.infer<typeof MOVIE_PROFILE_REQUEST>;

/**
 * Music quality profile (M6, issue #41) — the music counterpart of the
 * movie profile (#37) on a parallel table: a format allow-list instead
 * of resolution/source, same preference-order and cutoff semantics.
 */
export const MUSIC_QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate formats are rejected. */
  qualities: z.array(MUSIC_QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type MusicQualityProfileRequest = z.infer<typeof MUSIC_QUALITY_PROFILE_REQUEST>;

export const MUSIC_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(MUSIC_QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type MusicQualityProfileDto = z.infer<typeof MUSIC_QUALITY_PROFILE_DTO>;

/**
 * Artist→profile assignment; null resets the artist to the default
 * profile. Lidarr assigns quality profiles per artist (an artist's whole
 * library shares one profile), so the music assignment lives on the
 * artist — unlike movies, where it lives on the movie.
 */
export const MUSIC_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type MusicProfileRequest = z.infer<typeof MUSIC_PROFILE_REQUEST>;

/**
 * Admin monitored-toggle request for artists and albums (issue #42) — the
 * music counterpart of MOVIE_MONITORED_REQUEST, one shape serving both
 * entities (Lidarr monitors at both levels).
 */
export const MUSIC_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MusicMonitoredRequest = z.infer<typeof MUSIC_MONITORED_REQUEST>;

/**
 * Episode naming (issue #111). One global format template renders the
 * target filename for tracked episodes; the placeholder vocabulary below
 * is the contract — the format validator rejects any `{...}` token not
 * in it, and the TV module's pure renderer implements the semantics.
 * Config + preview only: actual file renaming is M10.
 */
export const EPISODE_NAMING_PLACEHOLDERS = [
  '{series}',
  '{season:00}',
  '{episode:00}',
  '{simple title}',
] as const;

/** Sonarr-like default; reads fall back to it until the first PUT stores one. */
export const EPISODE_NAMING_DEFAULT_FORMAT =
  '{series} - S{season:00}E{episode:00} - {simple title}';

export const EPISODE_NAMING_FORMAT_MAX_LENGTH = 200;

/** Shared parse result for the per-module naming-format validators (#111, #37). */
type NamingFormatParse =
  | { ok: true; format: string }
  | {
      ok: false;
      reason: 'empty' | 'too_long' | 'unknown_placeholder';
      /** Offending tokens when the reason is unknown_placeholder, deduped. */
      unknown?: string[];
    };

/**
 * Pure format validation: non-empty, length-bounded, and every `{...}`
 * token in the given placeholder vocabulary. Tokenization mirrors the
 * modules' renderers exactly — each `{` … next `}` span is one token
 * candidate, so what validates is what renders; unpaired braces are
 * literal text and allowed. The unknown list is bounded by the length
 * cap and holds only user-typed `{...}` fragments — never paths or
 * secrets.
 */
function parseNamingFormat(
  value: unknown,
  known: readonly string[],
  maxLength: number,
): NamingFormatParse {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'empty' };
  }
  const format = value.trim();
  if (format === '') {
    return { ok: false, reason: 'empty' };
  }
  if (format.length > maxLength) {
    return { ok: false, reason: 'too_long' };
  }
  const unknown: string[] = [];
  let cursor = 0;
  for (;;) {
    const open = format.indexOf('{', cursor);
    if (open === -1) {
      break;
    }
    const close = format.indexOf('}', open);
    if (close === -1) {
      // Unpaired brace: literal text to the end.
      break;
    }
    const token = format.slice(open, close + 1);
    if (!known.includes(token) && !unknown.includes(token)) {
      unknown.push(token);
    }
    cursor = close + 1;
  }
  if (unknown.length > 0) {
    return { ok: false, reason: 'unknown_placeholder', unknown };
  }
  return { ok: true, format };
}

export type EpisodeNamingFormatParse = NamingFormatParse;

export function parseEpisodeNamingFormat(value: unknown): EpisodeNamingFormatParse {
  return parseNamingFormat(value, EPISODE_NAMING_PLACEHOLDERS, EPISODE_NAMING_FORMAT_MAX_LENGTH);
}

export const EPISODE_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type EpisodeNamingRequest = z.infer<typeof EPISODE_NAMING_REQUEST>;

export const EPISODE_NAMING_DTO = z.object({
  format: z.string(),
});
export type EpisodeNamingDto = z.infer<typeof EPISODE_NAMING_DTO>;

export const EPISODE_NAMING_PREVIEW_REQUEST = z.object({
  episodeId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (issue #112); the service validates it exactly
   * like a stored format. Omitted → the stored format renders.
   */
  format: z.string().optional(),
});
export type EpisodeNamingPreviewRequest = z.infer<typeof EPISODE_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked episode. `path` is the full target path
 * when the series has a folder assigned, null otherwise — an unassigned
 * series previews as the bare filename with no directory.
 */
export const EPISODE_NAMING_PREVIEW_DTO = z.object({
  episodeId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type EpisodeNamingPreviewDto = z.infer<typeof EPISODE_NAMING_PREVIEW_DTO>;

/**
 * Movie naming (issue #37). One global format template renders the target
 * filename for tracked movies; the vocabulary mirrors the episode one with
 * movie data. Config + preview only: actual file renaming is M10.
 */
export const MOVIE_NAMING_PLACEHOLDERS = ['{movie}', '{year}'] as const;

/** Radarr-like default; reads fall back to it until the first PUT stores one. */
export const MOVIE_NAMING_DEFAULT_FORMAT = '{movie} ({year})';

export const MOVIE_NAMING_FORMAT_MAX_LENGTH = 200;

export type MovieNamingFormatParse = NamingFormatParse;

export function parseMovieNamingFormat(value: unknown): MovieNamingFormatParse {
  return parseNamingFormat(value, MOVIE_NAMING_PLACEHOLDERS, MOVIE_NAMING_FORMAT_MAX_LENGTH);
}

export const MOVIE_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type MovieNamingRequest = z.infer<typeof MOVIE_NAMING_REQUEST>;

export const MOVIE_NAMING_DTO = z.object({
  format: z.string(),
});
export type MovieNamingDto = z.infer<typeof MOVIE_NAMING_DTO>;

export const MOVIE_NAMING_PREVIEW_REQUEST = z.object({
  movieId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issue #112 for episodes); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type MovieNamingPreviewRequest = z.infer<typeof MOVIE_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked movie. `path` is the full target path when
 * the movie has a folder assigned, null otherwise — an unassigned movie
 * previews as the bare filename with no directory.
 */
export const MOVIE_NAMING_PREVIEW_DTO = z.object({
  movieId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type MovieNamingPreviewDto = z.infer<typeof MOVIE_NAMING_PREVIEW_DTO>;

/**
 * Music naming (M6, issue #41). One global format template renders the
 * target track filename; the vocabulary mirrors the episode/movie ones
 * with music data. Config + preview only: actual file renaming is M10 —
 * and so is inserting the album-directory level a real layout needs
 * (the preview shows the artist folder, like the other modules show the
 * entity folder).
 */
export const MUSIC_NAMING_PLACEHOLDERS = [
  '{artist}',
  '{album}',
  '{year}',
  '{track:00}',
  '{title}',
] as const;

/** Kodi-library-like default; reads fall back to it until the first PUT stores one. */
export const MUSIC_NAMING_DEFAULT_FORMAT = '{artist} - {album} - {track:00} - {title}';

export const MUSIC_NAMING_FORMAT_MAX_LENGTH = 200;

export type MusicNamingFormatParse = NamingFormatParse;

export function parseMusicNamingFormat(value: unknown): MusicNamingFormatParse {
  return parseNamingFormat(value, MUSIC_NAMING_PLACEHOLDERS, MUSIC_NAMING_FORMAT_MAX_LENGTH);
}

export const MUSIC_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type MusicNamingRequest = z.infer<typeof MUSIC_NAMING_REQUEST>;

export const MUSIC_NAMING_DTO = z.object({
  format: z.string(),
});
export type MusicNamingDto = z.infer<typeof MUSIC_NAMING_DTO>;

export const MUSIC_NAMING_PREVIEW_REQUEST = z.object({
  trackId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issues #112/#37); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type MusicNamingPreviewRequest = z.infer<typeof MUSIC_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked track. `path` is the artist folder prefix
 * when the artist has one assigned, null otherwise — an unassigned artist
 * previews as the bare filename with no directory.
 */
export const MUSIC_NAMING_PREVIEW_DTO = z.object({
  trackId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type MusicNamingPreviewDto = z.infer<typeof MUSIC_NAMING_PREVIEW_DTO>;

/**
 * Indexer protocols (issue #76). Torznab serves torrent indexers, Newznab
 * serves usenet; both answer the same `api?t=query` XML shape over HTTP,
 * which the protocol clients (#77) implement. RSS (M17 slice C, #243) adds
 * native public-tracker feeds: plain RSS 2.0 fetched as-is — no api?t=
 * wire core — parsed and title-filtered client-side. Scraper (M17 slice D,
 * #244) adds definition-driven search for HTML/JSON sites — the shape that
 * used to require per-site Jackett/Prowlarr definitions — behind one
 * provider, with the definitions code-owned and curated.
 */
export const INDEXER_PROTOCOL = z.enum(['torznab', 'newznab', 'rss', 'scraper']);
export type IndexerProtocol = z.infer<typeof INDEXER_PROTOCOL>;

/**
 * One health-probe outcome (issue #79). `message` is always a static reason
 * code (an IndexerClientError code), never a response body or URL.
 */
export const INDEXER_TEST_RESULT = z.object({
  ok: z.boolean(),
  /** Indexer name at probe time; present on healthy probes only. */
  name: z.string().optional(),
  message: z.string().optional(),
});
export type IndexerTestResult = z.infer<typeof INDEXER_TEST_RESULT>;

/** The last probe outcome persisted for an indexer, stamped with when. */
export const INDEXER_HEALTH = INDEXER_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type IndexerHealth = z.infer<typeof INDEXER_HEALTH>;

/**
 * An indexer configuration (issue #76). Never carries the API key — the
 * search service (#78) decrypts it server-side, and the settings UI (#80)
 * only needs the configuration.
 */
export const INDEXER_DTO = z.object({
  id: z.string(),
  name: z.string(),
  protocol: INDEXER_PROTOCOL,
  /**
   * Built-in scraper definition id (M17 slice D, #244) — scraper rows
   * carry one; every other protocol carries null. The definition selects
   * the site, its search-URL template and its row/field mappings.
   */
  definition: z.string().nullable(),
  baseUrl: z.string(),
  /**
   * Category ids this indexer contributes to searches (the
   * Torznab/Newznab vocabulary); rss feed indexers are not category-aware
   * (#243) and always carry none.
   */
  categories: z.array(z.number().int().positive()),
  enabled: z.boolean(),
  createdAt: z.string(),
  /** Last health-check outcome (issue #79), or null when never checked. */
  health: INDEXER_HEALTH.nullable(),
});
export type IndexerDto = z.infer<typeof INDEXER_DTO>;

/**
 * Indexer create/edit request. The base URL must be a plain http(s) URL
 * without userinfo or fragment; query parameters are allowed for rss only
 * (#243 — public feed URLs commonly carry them, e.g. category feeds) and
 * stay refused for torznab/newznab, whose clients append the api path.
 * `apiKey` is optional: public indexers that authenticate nothing are
 * stored and queried keyless (#238) — the slot generalizes to "protocol
 * secret", unused by public rss feeds (#243); on edit, omitting it keeps
 * the stored key. PUT is a full replace: omitted categories/enabled fall
 * back to their defaults ([] / true). `definition` is required for
 * scraper rows — a built-in definition id (#244) — and refused on every
 * other protocol.
 */
export const INDEXER_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  protocol: INDEXER_PROTOCOL,
  /** Built-in scraper definition id (#244); required for scraper, refused otherwise. */
  definition: z.string().trim().min(1).max(64).optional(),
  baseUrl: z.url(),
  apiKey: z.string().min(1).max(4096).optional(),
  categories: z.array(z.number().int().positive()).default([]),
  enabled: z.boolean().default(true),
});
export type IndexerRequest = z.infer<typeof INDEXER_REQUEST>;

/**
 * A built-in scraper definition summary (M17 slice D, #244) — what the
 * settings UI lists when configuring a scraper indexer. Definitions are
 * code-owned and curated (never user-authored): the summary carries the
 * id, the display name, the response format and the canonical site URL
 * that seeds the base-URL field.
 */
export const INDEXER_DEFINITION_DTO = z.object({
  id: z.string(),
  displayName: z.string(),
  format: z.enum(['html', 'json']),
  defaultBaseUrl: z.string(),
  /**
   * The site is known to throw Cloudflare challenges at non-browser
   * clients (M17 slice E, #245) — the settings UI marks it as needing the
   * FlareSolverr solver. Omitted when the definition needs none.
   */
  needsSolver: z.boolean().optional(),
  /**
   * The definition's per-media-type category mapping (M17 slice F, #246):
   * the media-type key maps to the site's own category value its search
   * URL carries for that type. The settings UI shows it read-only — the
   * mapping is code-owned, never user-authored. Omitted when the
   * definition maps none.
   */
  categories: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type IndexerDefinitionDto = z.infer<typeof INDEXER_DEFINITION_DTO>;

/**
 * The FlareSolverr solver settings (M17 slice E, #245): the optional
 * self-hosted container that solves Cloudflare challenges for protected
 * indexers. A null url disables the solver — every request then stays
 * direct, exactly as without the feature.
 */
export const INDEXER_SOLVER_DTO = z.object({
  /** The solver base URL; null = the solver is disabled. */
  url: z.string().nullable(),
});
export type IndexerSolverDto = z.infer<typeof INDEXER_SOLVER_DTO>;

export const INDEXER_SOLVER_REQUEST = z.object({
  /** The new solver base URL; null disables the solver. */
  url: z.url().nullable(),
});
export type IndexerSolverRequest = z.infer<typeof INDEXER_SOLVER_REQUEST>;

/**
 * One normalized release from an indexer search (issue #77). Torznab and
 * Newznab feeds parse into this shape; fields a feed doesn't carry are
 * null rather than guessed. The M4 search service (#78) aggregates these
 * across configured indexers.
 */
export const INDEXER_RELEASE = z.object({
  title: z.string(),
  /** Bytes; null when the feed reports no size. */
  size: z.number().int().nonnegative().nullable(),
  /** Torrent feeds only; null for Newznab or feeds without the attribute. */
  seeders: z.number().int().nonnegative().nullable(),
  leechers: z.number().int().nonnegative().nullable(),
  /** Grabbable link: enclosure .torrent/.nzb URL, magnet, or comments page
   * (Torznab/Newznab); rss items resolve to an enclosure or magnet (#243). */
  downloadUrl: z.string(),
  /** Feed guid — info-hash reference or NZB message id; null when absent. */
  guid: z.string().nullable(),
  /** Category id when the feed carries one; null when the item has none. */
  category: z.number().int().nonnegative().nullable(),
});
export type IndexerRelease = z.infer<typeof INDEXER_RELEASE>;

/**
 * Per-media-type category mapping for indexer searches (issue #78). Values
 * follow the standard Newznab/Torznab category scheme — the two public
 * references agree: 5000 TV root + 5030 TV/SD + 5040 TV/HD for the TV
 * module, 2000 Movies root + 2040 Movies/HD + 2050 Movies/Blu-Ray for
 * movies (issue #38), 3000 Audio root + 3010 Audio/MP3 + 3040
 * Audio/Lossless for music (issue #42), 7000 Books root + 7020 Books/EBook
 * for books (issue #46) — the root plus the categories covering the modern
 * quality catalog. The search service intersects these with each indexer's
 * configured categories; an indexer whose configuration doesn't overlap
 * carries no such content and is skipped. Both references place the ebook
 * block at 7020 — the older mirror labels the 7000 block "Other" where the
 * Torznab 1.3 spec names it "Books"; the ids are identical either way.
 * Mags (7010) and Comics (7030) share the books block but are content
 * types the module doesn't track; music audiobooks (3030) stay out until
 * M11. The map gates category-aware indexers only: rss feed providers are
 * not category-aware (#243) and the intersection never skips them.
 */
export const INDEXER_MEDIA_TYPE_CATEGORIES: Record<string, number[]> = {
  tv: [5000, 5030, 5040],
  movies: [2000, 2040, 2050],
  music: [3000, 3010, 3040],
  books: [7000, 7020],
};

export const INDEXER_SEARCH_REQUEST = z.object({
  query: z.string().trim().min(1).max(200),
  /** Media module id the search is for ('tv', …); must exist in the map. */
  mediaType: z.string().min(1).max(32),
  limit: z.number().int().positive().max(100).optional(),
});
export type IndexerSearchRequest = z.infer<typeof INDEXER_SEARCH_REQUEST>;

/** One indexer's search failure — a static reason code from the protocol clients. */
export const INDEXER_SEARCH_ERROR = z.object({
  indexerId: z.string(),
  code: z.string(),
});
export type IndexerSearchError = z.infer<typeof INDEXER_SEARCH_ERROR>;

/**
 * Download clients (M10, issues #30/#31): torrent clients modules grab
 * through. Global infrastructure like indexers — top-level
 * routes, credentials encrypted at rest.
 */
export const DOWNLOAD_CLIENT_TYPE = z.enum(['transmission', 'qbittorrent']);
export type DownloadClientType = z.infer<typeof DOWNLOAD_CLIENT_TYPE>;

/**
 * One health-probe outcome. `message` is always a static reason code
 * (unreachable, timeout, unauthorized, unexpected_status_<n>, rpc_error),
 * never a response body or URL.
 */
export const DOWNLOAD_CLIENT_TEST_RESULT = z.object({
  ok: z.boolean(),
  /** Client software version at probe time; present on healthy probes only. */
  version: z.string().optional(),
  message: z.string().optional(),
});
export type DownloadClientTestResult = z.infer<typeof DOWNLOAD_CLIENT_TEST_RESULT>;

/** The last probe outcome persisted for a client, stamped with when. */
export const DOWNLOAD_CLIENT_HEALTH = DOWNLOAD_CLIENT_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type DownloadClientHealth = z.infer<typeof DOWNLOAD_CLIENT_HEALTH>;

/**
 * One remote path mapping (#336): a path prefix as the download client
 * reports it, and the path prefix the Mediarr server sees the same files
 * under. The import pipeline resolves a torrent's save path through these
 * (longest matching prefix wins) before any filesystem operation; a
 * client with no mappings is assumed to share paths 1:1 with the server.
 * Both sides are absolute Linux paths — the server and its download
 * clients run containers on one host. The length cap is Linux's PATH_MAX.
 */
export const REMOTE_PATH_MAPPING = z.object({
  clientPath: z.string().max(4096),
  serverPath: z.string().max(4096),
});
export type RemotePathMapping = z.infer<typeof REMOTE_PATH_MAPPING>;

/**
 * A download-client configuration. Never carries the password — only the
 * fact that one is configured; the username is not secret and is exposed
 * so the settings UI (#33) can show it.
 */
export const DOWNLOAD_CLIENT_DTO = z.object({
  id: z.string(),
  name: z.string(),
  type: DOWNLOAD_CLIENT_TYPE,
  url: z.string(),
  /** Login username (Transmission basic-auth, qBittorrent Web-API login);
   *  null when no auth is configured. */
  username: z.string().nullable(),
  createdAt: z.string(),
  /** Last health-check outcome, or null when never checked. */
  health: DOWNLOAD_CLIENT_HEALTH.nullable(),
  /**
   * Seed limits stored for this client (#33): null = no limit. Enforcement
   * ships with the grab slices that add torrents — both implemented
   * clients apply them per torrent (Transmission through a torrent-set
   * follow-up, qBittorrent through add-endpoint fields).
   */
  seedRatioLimit: z.number().nullable(),
  /**
   * Maximum idle-seeding time in minutes (#33); null = no limit.
   * qBittorrent before 4.6 has no idle limit and applies it to the total
   * seeding time.
   */
  seedLimitMinutes: z.number().nullable(),
  /**
   * Remote path mappings (#336): ordered client-path → server-path
   * prefix pairs applied when the import pipeline resolves a torrent's
   * save path; empty = paths assumed 1:1.
   */
  remotePathMappings: z.array(REMOTE_PATH_MAPPING),
});
export type DownloadClientDto = z.infer<typeof DOWNLOAD_CLIENT_DTO>;

/**
 * Add/edit request. `username` + `password` are the client's login
 * credentials (Transmission RPC basic-auth, qBittorrent Web-API login):
 * both or neither — supplying exactly one is rejected. On edit, omitting
 * both keeps the stored credential; there is no credential-clearing path.
 */
export const DOWNLOAD_CLIENT_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  type: DOWNLOAD_CLIENT_TYPE,
  url: z.url(),
  username: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(1).max(1024).optional(),
  // Seed limits (#33). On update: omitted keeps the stored value, null
  // clears it. Both are optional everywhere — a client without limits is
  // the common case.
  seedRatioLimit: z.number().finite().positive().nullable().optional(),
  seedLimitMinutes: z.number().int().positive().nullable().optional(),
  // Remote path mappings (#336). On update: omitted keeps the stored
  // list, an empty array clears it. The count cap keeps a malformed
  // request from stuffing the settings row; the service enforces the
  // path semantics (absolute, normalized, unambiguous prefixes).
  remotePathMappings: z.array(REMOTE_PATH_MAPPING).max(100).optional(),
});
export type DownloadClientRequest = z.infer<typeof DOWNLOAD_CLIENT_REQUEST>;

/**
 * Acquisition defaults (#33): which download client each module grabs
 * through by default, and the category grabs tag torrents with. Stored in
 * the settings table under download.default-client.<module> /
 * download.category.<module>. The GET view is the EFFECTIVE settings: an
 * unset category reads as its module id (the default — it classifies back
 * to the module in the import pipeline's map, #32), and an unset default
 * client reads as null ("pick one at grab time").
 */
export const DOWNLOAD_ACQUISITION_DEFAULTS = z.object({
  defaultClients: z.object({
    tv: z.string().nullable(),
    movies: z.string().nullable(),
    music: z.string().nullable(),
    books: z.string().nullable(),
    audiobooks: z.string().nullable(),
  }),
  categories: z.object({
    tv: z.string(),
    movies: z.string(),
    music: z.string(),
    books: z.string(),
    audiobooks: z.string(),
  }),
});
export type DownloadAcquisitionDefaults = z.infer<typeof DOWNLOAD_ACQUISITION_DEFAULTS>;

/**
 * Partial update: an omitted module keeps its stored value. A null default
 * client clears it; a null category restores the module-id default. A
 * default client must name an existing client, and a category must classify
 * to its OWN module (#32's map) — so every grab stays importable.
 */
export const DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST = z.object({
  defaultClients: z
    .object({
      tv: z.string().nullable().optional(),
      movies: z.string().nullable().optional(),
      music: z.string().nullable().optional(),
      books: z.string().nullable().optional(),
      audiobooks: z.string().nullable().optional(),
    })
    .optional(),
  categories: z
    .object({
      tv: z.string().nullable().optional(),
      movies: z.string().nullable().optional(),
      music: z.string().nullable().optional(),
      books: z.string().nullable().optional(),
      audiobooks: z.string().nullable().optional(),
    })
    .optional(),
});
export type DownloadAcquisitionDefaultsRequest = z.infer<
  typeof DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST
>;

/**
 * Normalized torrent state across download clients — Transmission reports
 * numeric statuses, qBittorrent string ones (#31); both map onto this set.
 */
export const TORRENT_STATUS = z.enum([
  'paused',
  'queued',
  'verifying',
  'downloading',
  'seeding',
  'error',
]);
export type TorrentStatus = z.infer<typeof TORRENT_STATUS>;

/**
 * A torrent as reported by a download client (issue #30). Reads are live
 * from the client — Mediarr keeps no local torrent rows until the import
 * pipeline (#32) needs to track grabs.
 */
export const TORRENT_DTO = z.object({
  /** Client-stable torrent identifier: the info hash. */
  id: z.string(),
  /**
   * The v1 info hash, present only when `id` is a different one:
   * qBittorrent lists a hybrid torrent by its truncated v2 hash, while the
   * magnet that added it names the v1 hash.
   */
  infoHashV1: z.string().optional(),
  name: z.string(),
  status: TORRENT_STATUS,
  /** Fraction complete, 0..1. */
  progress: z.number().min(0).max(1),
  /** Where the client writes the data; null when the client doesn't report it. */
  downloadPath: z.string().nullable(),
  /** The client's category/label; null when the torrent carries none. */
  category: z.string().nullable(),
  addedAt: z.string().nullable(),
  /** When the download completed; null until it has. */
  completedAt: z.string().nullable(),
  /** Uploaded over downloaded; absent when the client doesn't know it. */
  ratio: z.number().min(0).optional(),
  /** Set when a torrent with status `error` is also stopped: it can be resumed, not paused. */
  isStopped: z.boolean().optional(),
});
export type TorrentDto = z.infer<typeof TORRENT_DTO>;

/** What is in a download client, with what Mediarr knows about it (#600). */
export const CLIENT_DOWNLOAD_DTO = TORRENT_DTO.extend({
  /** The kind of media its category stands for; null when it stands for none. */
  moduleId: ROOT_FOLDER_MODULE.nullable(),
  /** False for a torrent that was added to the client by other means. */
  startedByMediarr: z.boolean(),
  /** Whether its files were imported into the library. */
  isImported: z.boolean(),
});
export type ClientDownloadDto = z.infer<typeof CLIENT_DOWNLOAD_DTO>;

/**
 * Add-torrent request (issue #30). `link` is a magnet URI or an http(s) URL
 * of a .torrent file — the client fetches URLs itself. `category` maps to
 * the client's category/label concept, `path` to the download directory, and
 * `paused` adds the torrent stopped — the "delayed start" knob; release
 * aging at grab time belongs to the grab pipelines (#29 and friends).
 */
export const TORRENT_ADD_REQUEST = z.object({
  link: z.string().trim().min(1).max(8192),
  category: z.string().trim().min(1).max(100).optional(),
  path: z.string().trim().min(1).max(1024).optional(),
  paused: z.boolean().optional(),
  // Seed limits (#33 store-now/apply-at-grab, enforced by the grab slices):
  // the grab service fills these from the client's stored limits. A client
  // applies them per-torrent where its RPC supports it — see the client
  // implementations for what Transmission and qBittorrent actually accept.
  seedRatioLimit: z.number().finite().positive().optional(),
  seedLimitMinutes: z.number().int().positive().optional(),
});
export type TorrentAddRequest = z.infer<typeof TORRENT_ADD_REQUEST>;

/**
 * Outcome of adding a torrent. Transmission reports the added torrent's
 * identity immediately; qBittorrent's add endpoint returns no body, so
 * `id` is parsed from a magnet's info hash when present and `name` stays
 * null until the client fetches metadata. `duplicate` is best-effort —
 * qBittorrent 5.2+ reports it through a 409; pre-5.2 confirms a magnet
 * add by listing its torrents, and a refused URL add surfaces as an
 * error (#284).
 */
export const TORRENT_ADD_RESULT = z.object({
  id: z.string().nullable(),
  name: z.string().nullable(),
  duplicate: z.boolean(),
});
export type TorrentAddResult = z.infer<typeof TORRENT_ADD_RESULT>;

/**
 * Import placement mode (#32). `hardlink` keeps the download in the client
 * so seeding continues — the default posture; `move` transfers ownership.
 * Across filesystems both modes copy: files always arrive, and only `move`
 * removes the download-side copy.
 */
export const DOWNLOAD_IMPORT_MODE = z.enum(['hardlink', 'move']);
export type DownloadImportMode = z.infer<typeof DOWNLOAD_IMPORT_MODE>;

/** One processed torrent's outcome — success or a static failure reason. */
export const DOWNLOAD_IMPORT_STATUS = z.enum(['imported', 'failed']);
export type DownloadImportStatus = z.infer<typeof DOWNLOAD_IMPORT_STATUS>;

/**
 * Static failure reasons (#32) — the same never-derive-from-upstream-text
 * posture as every other reason code surface. Failed imports are reported,
 * never silently dropped: fixable ones retry on their own (#281), and any
 * failed row can be retried by hand through its retry route.
 */
export const DOWNLOAD_IMPORT_REASON = z.enum([
  'no_category',
  'unknown_category',
  'no_save_path',
  'no_files',
  'no_root_folder',
  // The root folder was checked before placing anything (#604): it can only
  // be read, or it cannot be reached at all.
  'root_folder_read_only',
  'root_folder_unavailable',
  'unparseable',
  'target_conflict',
  'io_error',
  // Grab-expiry verdicts (#281): the torrent left the download client
  // before it could be imported, or never completed within the stale
  // window. Release faults — the item is still wanted, so the wanted
  // sweeps look for another release.
  'torrent_gone',
  'stale',
  // Grab-time verdict (#284): the download client refused the release, so
  // there was never a torrent to import. A release fault as well.
  'add_rejected',
  // Grab-time verdict (#252): the site's detail page carried no usable
  // magnet, so there was never a torrent to push. A release fault — the
  // guid enters the failed-grab cooldown and the sweeps try another.
  'link_unresolved',
  // The files were placed, but this installation could not record or link
  // them in the library (#639). A local fault: the re-run places nothing
  // and re-links what is in place, so the next sweep tries again.
  'link_failed',
  // The module's import pipeline does not exist yet (M24, #403): an
  // audiobook download is recorded as failed with this reason until the
  // slice lands (#415) — never guessed into another module. A local
  // fault: until then, any release would fail the same way.
  'module_not_supported',
]);
export type DownloadImportReason = z.infer<typeof DOWNLOAD_IMPORT_REASON>;

/**
 * Import settings (#32): the placement mode and the optional file mode
 * (octal, applied via chmod after placement; null leaves permissions
 * untouched). Ownership/chown is deliberately absent — it needs root and
 * uid configuration and follows as its own issue.
 */
export const DOWNLOAD_IMPORT_SETTINGS = z.object({
  mode: DOWNLOAD_IMPORT_MODE,
  fileMode: z.string().nullable(),
});
export type DownloadImportSettings = z.infer<typeof DOWNLOAD_IMPORT_SETTINGS>;

/** 3–4 octal digits, leading zero optional ("644", "0644", "0755"). */
export const DOWNLOAD_IMPORT_FILE_MODE_PATTERN = /^0?[0-7]{3,4}$/;

/** Settings edit request; omitted fields keep their stored value. */
export const DOWNLOAD_IMPORT_SETTINGS_REQUEST = z.object({
  mode: DOWNLOAD_IMPORT_MODE.optional(),
  fileMode: z.string().regex(DOWNLOAD_IMPORT_FILE_MODE_PATTERN).nullable().optional(),
});
export type DownloadImportSettingsRequest = z.infer<typeof DOWNLOAD_IMPORT_SETTINGS_REQUEST>;

/**
 * One tracked download import (#32): the outcome of processing one
 * completed torrent. `moduleId` is null when the torrent carried no
 * category or one that maps to no module — the row still exists so the
 * failure is reported, never dropped.
 */
export const DOWNLOAD_IMPORT_DTO = z.object({
  id: z.string(),
  clientId: z.string(),
  torrentId: z.string(),
  /** The torrent's name at import time. */
  name: z.string(),
  moduleId: ROOT_FOLDER_MODULE.nullable(),
  status: DOWNLOAD_IMPORT_STATUS,
  reason: DOWNLOAD_IMPORT_REASON.nullable(),
  filesImported: z.number().int().min(0),
  /** Media files skipped: unparseable, or already present with equal size. */
  filesSkipped: z.number().int().min(0),
  createdAt: z.string(),
});
export type DownloadImportDto = z.infer<typeof DOWNLOAD_IMPORT_DTO>;

/**
 * The 202 answer to a retry that takes longer than a request should: it goes
 * on, and the import's row gets a new `createdAt` with the outcome.
 */
export const DOWNLOAD_IMPORT_RUNNING = z.object({ isRunning: z.literal(true) });
export type DownloadImportRunning = z.infer<typeof DOWNLOAD_IMPORT_RUNNING>;

export const DOWNLOAD_IMPORT_LIST_RESPONSE = z.object({
  imports: z.array(DOWNLOAD_IMPORT_DTO),
});
export type DownloadImportListResponse = z.infer<typeof DOWNLOAD_IMPORT_LIST_RESPONSE>;

/**
 * Grab records (#29): a release pushed to a download client. The status
 * lifecycle is the import pipeline's verdict stamped onto the grab —
 * `sent` until the sweep processes the torrent, then `imported` or
 * `failed` with the same static reason vocabulary as download imports.
 * Module-neutral vocabulary (#145): every module's grab rows share it,
 * and #161/#176 reuse it unchanged.
 */
export const GRAB_STATUS = z.enum(['sent', 'imported', 'failed']);
export type GrabStatus = z.infer<typeof GRAB_STATUS>;

/**
 * The release-snapshot base every module's grab request carries
 * (#29/#145/#161): indexer search results are not persisted, so the grab
 * carries what the search produced. `clientId` overrides the module's
 * default client; `rootFolderId` overrides where the import sweep places
 * the files (#32 deferred root-folder-at-grab-time to the grab pipelines);
 * both are optional. Each module extends the base with its own scope id —
 * the wire DTOs stay module-explicit (`seriesId`/`movieId`/`albumId`/`bookId`).
 */
export const GRAB_REQUEST_BASE = z.object({
  title: z.string().trim().min(1).max(500),
  downloadUrl: z.string().trim().min(1).max(8192),
  guid: z.string().trim().min(1).max(500).nullable().optional(),
  size: z.number().int().nonnegative().nullable().optional(),
  seeders: z.number().int().nonnegative().nullable().optional(),
  /** The release's Torznab/Newznab category id, when the feed carried one. */
  category: z.number().int().nonnegative().nullable().optional(),
  rootFolderId: z.string().uuid().nullable().optional(),
  clientId: z.string().uuid().optional(),
});

/** Grab request (#29): the release snapshot plus the series it targets. */
export const TV_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  seriesId: z.string().uuid(),
});
export type TvGrabRequest = z.infer<typeof TV_GRAB_REQUEST>;

/** Grab request (#145): the release snapshot plus the movie it targets. */
export const MOVIE_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  movieId: z.string().uuid(),
});
export type MovieGrabRequest = z.infer<typeof MOVIE_GRAB_REQUEST>;

/** Grab request (#161): the release snapshot plus the album it targets. */
export const MUSIC_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  albumId: z.string().uuid(),
});
export type MusicGrabRequest = z.infer<typeof MUSIC_GRAB_REQUEST>;

/** Grab request (#176): the release snapshot plus the book it targets. */
export const BOOK_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  bookId: z.string().uuid(),
});
export type BookGrabRequest = z.infer<typeof BOOK_GRAB_REQUEST>;

/**
 * The grab-DTO fields every module's history surface shares (#29/#145/#161).
 * `clientName` is joined server-side so the history surface never needs
 * the client list; `torrentId` is null until the client reports the
 * torrent's identity (qBittorrent .torrent adds return no id up front).
 */
const GRAB_DTO_BASE = z.object({
  id: z.string(),
  title: z.string(),
  downloadUrl: z.string(),
  guid: z.string().nullable(),
  size: z.number().nullable(),
  seeders: z.number().nullable(),
  category: z.number().nullable(),
  clientId: z.string(),
  clientName: z.string(),
  torrentId: z.string().nullable(),
  status: GRAB_STATUS,
  reason: DOWNLOAD_IMPORT_REASON.nullable(),
  rootFolderId: z.string().nullable(),
  createdAt: z.string(),
});

/** One TV grab (#29); the scope id names the series. */
export const TV_GRAB_DTO = GRAB_DTO_BASE.extend({
  seriesId: z.string(),
});
export type TvGrabDto = z.infer<typeof TV_GRAB_DTO>;

/** One movie grab (#145); the scope id names the movie. */
export const MOVIE_GRAB_DTO = GRAB_DTO_BASE.extend({
  movieId: z.string(),
});
export type MovieGrabDto = z.infer<typeof MOVIE_GRAB_DTO>;

/** One music grab (#161); the scope id names the album. */
export const MUSIC_GRAB_DTO = GRAB_DTO_BASE.extend({
  albumId: z.string(),
});
export type MusicGrabDto = z.infer<typeof MUSIC_GRAB_DTO>;

/** One book grab (#176); the scope id names the book. */
export const BOOK_GRAB_DTO = GRAB_DTO_BASE.extend({
  bookId: z.string(),
});
export type BookGrabDto = z.infer<typeof BOOK_GRAB_DTO>;

export const TV_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(TV_GRAB_DTO),
});
export type TvGrabListResponse = z.infer<typeof TV_GRAB_LIST_RESPONSE>;

export const MOVIE_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(MOVIE_GRAB_DTO),
});
export type MovieGrabListResponse = z.infer<typeof MOVIE_GRAB_LIST_RESPONSE>;

export const MUSIC_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(MUSIC_GRAB_DTO),
});
export type MusicGrabListResponse = z.infer<typeof MUSIC_GRAB_LIST_RESPONSE>;

export const BOOK_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(BOOK_GRAB_DTO),
});
export type BookGrabListResponse = z.infer<typeof BOOK_GRAB_LIST_RESPONSE>;

/**
 * Search fan-out outcome: merged, deduplicated releases plus per-indexer
 * failures. A search where some indexers failed still answers 200 — the
 * errors array says which indexers didn't contribute.
 */
export const INDEXER_SEARCH_RESPONSE = z.object({
  results: z.array(INDEXER_RELEASE),
  errors: z.array(INDEXER_SEARCH_ERROR),
});
export type IndexerSearchResponse = z.infer<typeof INDEXER_SEARCH_RESPONSE>;

/**
 * Library text-search hit (M16 slice C, issue #217): one tracked entity
 * matching a query. `type` says which entity the id addresses — a music
 * artist and a music album are different types, and so are an audiobook,
 * its author and its series (#411) — and `context` carries the parent's
 * name for child entities (an album's artist, a book's author), null for
 * top-level entities. The id is the library row's primary key: the same key
 * the get_item MCP tool resolves.
 */
export const LIBRARY_SEARCH_HIT = z.object({
  module: z.enum(['tv', 'movies', 'music', 'books', 'audiobooks']),
  type: z.enum([
    'series',
    'movie',
    'artist',
    'album',
    'author',
    'book',
    'audiobook',
    'audiobookAuthor',
    'audiobookSeries',
  ]),
  id: z.string(),
  /** The entity's title — or name, for artists and authors. */
  title: z.string(),
  /** Parent name for child entities; null for top-level entities. */
  context: z.string().nullable(),
  /** Release year for movies, albums and books; null otherwise or unknown. */
  year: z.number().nullable(),
  /**
   * Whether the entity is monitored. Audiobook authors and series answer
   * false: monitoring for them arrives with the requests work (#416).
   */
  monitored: z.boolean(),
});
export type LibrarySearchHit = z.infer<typeof LIBRARY_SEARCH_HIT>;

/**
 * Library search outcome: hits grouped by module and entity type, each
 * group ordered exact title match first, then prefix matches, then the
 * rest by title. `truncated` is true when any group had more matches than
 * the limit. The MCP search_library tool's output shape.
 */
export const LIBRARY_SEARCH_RESPONSE = z.object({
  results: z.array(LIBRARY_SEARCH_HIT),
  truncated: z.boolean(),
});
export type LibrarySearchResponse = z.infer<typeof LIBRARY_SEARCH_RESPONSE>;

/**
 * The size facts every capped MCP list carries (issue #217): how many items
 * exist in total, and whether this answer leaves any of them out.
 */
const MCP_PAGE_FIELDS = {
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
};

/** The MCP get_calendar output: one page of the REST calendar response. */
export const MCP_CALENDAR_RESPONSE = TV_CALENDAR_RESPONSE_DTO.extend(MCP_PAGE_FIELDS);
export type McpCalendarResponse = z.infer<typeof MCP_CALENDAR_RESPONSE>;

/** The MCP get_missing output: one page of the REST missing response. */
export const MCP_MISSING_RESPONSE = TV_MISSING_RESPONSE_DTO.extend({
  // Without the artwork, which is for the web app.
  episodes: z.array(TV_CALENDAR_EPISODE_DTO),
  ...MCP_PAGE_FIELDS,
});
export type McpMissingResponse = z.infer<typeof MCP_MISSING_RESPONSE>;

/**
 * A release as the MCP search_releases tool shows it. Private indexers and
 * proxies sign download links — and guids, which are often links too — with
 * the account's API key or passkey, and tool output ends up with a model
 * provider, so neither field leaves the server here. `releaseHandle` is the
 * server-side handoff that replaces them (#504): grab_release resolves it
 * back into the full snapshot, so an agent grabs exactly what it saw
 * without ever holding the signed link.
 */
export const MCP_RELEASE = INDEXER_RELEASE.omit({ downloadUrl: true, guid: true }).extend({
  releaseHandle: z.string(),
});
export type McpRelease = z.infer<typeof MCP_RELEASE>;

export const MCP_RELEASE_SEARCH_RESPONSE = INDEXER_SEARCH_RESPONSE.extend({
  results: z.array(MCP_RELEASE),
  ...MCP_PAGE_FIELDS,
});
export type McpReleaseSearchResponse = z.infer<typeof MCP_RELEASE_SEARCH_RESPONSE>;

/**
 * The MCP grab_release outcome (#504): the REST grab DTO minus the
 * credential-bearing fields — downloadUrl and guid never reach tool output
 * (the rule MCP_RELEASE enforces on searches). `module` + `id` name the
 * tracked entity the release was grabbed for.
 */
export const MCP_GRAB_RESPONSE = z.object({
  module: z.enum(['tv', 'movies', 'music', 'books']),
  id: z.string(),
  title: z.string(),
  size: z.number().nullable(),
  seeders: z.number().nullable(),
  category: z.number().nullable(),
  clientId: z.string(),
  clientName: z.string(),
  torrentId: z.string().nullable(),
  status: GRAB_STATUS,
  reason: DOWNLOAD_IMPORT_REASON.nullable(),
  createdAt: z.string(),
});
export type McpGrabResponse = z.infer<typeof MCP_GRAB_RESPONSE>;

/**
 * An MCP add-tool outcome (M16 slice D1, issue #218): `created` says
 * whether this call inserted the row or found it already tracked —
 * re-adding is idempotent and never errors. The detail is the same shape
 * get_item answers for the library id, so an agent can chain get_item or
 * the slice-E manage tools straight off an add.
 */
export const MCP_ADD_SERIES_RESPONSE = z.object({
  created: z.boolean(),
  /**
   * False when the provider failed before every season was in: the series is
   * tracked, and re-adding it (or the daily refresh) fetches the rest.
   */
  episodesSeeded: z.boolean(),
  series: TV_SERIES_DETAIL_DTO,
});
export type McpAddSeriesResponse = z.infer<typeof MCP_ADD_SERIES_RESPONSE>;

export const MCP_ADD_MOVIE_RESPONSE = z.object({
  created: z.boolean(),
  movie: MOVIE_LIBRARY_DETAIL_DTO,
});
export type McpAddMovieResponse = z.infer<typeof MCP_ADD_MOVIE_RESPONSE>;

/**
 * A tracked music artist (M6, issue #40). Artists anchor the Lidarr-parity
 * album/track hierarchy; artistMbid is the MusicBrainz provider key (#39),
 * null until the artist is matched.
 */
export const MUSIC_ARTIST_DTO = z.object({
  id: z.string(),
  artistMbid: z.string().nullable(),
  name: z.string(),
  sortName: z.string().nullable(),
  monitored: z.boolean(),
  /** Artist folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #41); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /**
   * The picture Mediarr keeps of the artist, or else one of their album
   * covers (artistArtworkUrl, #644). Null rows render the initial tile.
   */
  artworkUrl: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MusicArtistDto = z.infer<typeof MUSIC_ARTIST_DTO>;

/** A tracked music album (M6, issue #40); hangs off an artist. */
export const MUSIC_ALBUM_DTO = z.object({
  id: z.string(),
  artistId: z.string(),
  title: z.string(),
  releaseMbid: z.string().nullable(),
  /** MusicBrainz release-group MBID; groups alternate editions of one album. */
  releaseGroupId: z.string().nullable(),
  year: z.number().nullable(),
  monitored: z.boolean(),
  /**
   * The cover Mediarr keeps of the album (#644). Null rows render the
   * initial tile.
   */
  artworkUrl: z.string().nullable(),
  /**
   * Quality slot (MUSIC_FILE_QUALITY, issue #41). Albums carry no grade
   * of their own in v1 — tracks are the files — so this stays null and
   * is typed for the slot's contract, never-guessed like every producer.
   */
  quality: MUSIC_FILE_QUALITY.nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MusicAlbumDto = z.infer<typeof MUSIC_ALBUM_DTO>;

/** A tracked music track (M6, issue #40); hangs off an album. */
export const MUSIC_TRACK_DTO = z.object({
  id: z.string(),
  albumId: z.string(),
  discNumber: z.number(),
  /** Null when tag parsing can't establish a track position. */
  trackNumber: z.number().nullable(),
  title: z.string().nullable(),
  durationMs: z.number().nullable(),
  /** ISRC identifying the recording; nullable, never guessed. */
  isrc: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (MUSIC_FILE_QUALITY, issue #41); null until the
   * file is imported or re-graded. Typed since #41: every producer parses
   * it never-guessed before serializing.
   */
  quality: MUSIC_FILE_QUALITY.nullable(),
});
export type MusicTrackDto = z.infer<typeof MUSIC_TRACK_DTO>;

/** A track of an album's own list (issue #613). */
export const MUSIC_ALBUM_TRACK_DTO = MUSIC_TRACK_DTO.extend({
  /** There is a file that a player of Mediarr can open, which takes more than `filePath`. */
  canPlay: z.boolean(),
});
export type MusicAlbumTrackDto = z.infer<typeof MUSIC_ALBUM_TRACK_DTO>;

/**
 * Library views (issue #42): the artist grid the Music page consumes and
 * the artist/album detail reads behind it. Artwork rides along on the
 * artist/album DTOs (issue #172): the server computes `artworkUrl`, so
 * the grid renders art without any client-side derivation.
 */
export const MUSIC_LIBRARY_ARTIST_DTO = MUSIC_ARTIST_DTO.extend({
  albumCount: z.number(),
  /** What the missing list holds of this artist (issue #594). */
  missingCount: z.number(),
});
export type MusicLibraryArtistDto = z.infer<typeof MUSIC_LIBRARY_ARTIST_DTO>;

/** An album with how much of it is in the library (issue #594). */
export const MUSIC_LIBRARY_ALBUM_DTO = MUSIC_ALBUM_DTO.extend({
  trackCount: z.number(),
  tracksWithFile: z.number(),
  /** Whether the missing list holds it: monitored, and a track or more has no file. */
  missing: z.boolean(),
});
export type MusicLibraryAlbumDto = z.infer<typeof MUSIC_LIBRARY_ALBUM_DTO>;

export const MUSIC_LIBRARY_LIST_RESPONSE_DTO = z.object({
  artists: z.array(MUSIC_LIBRARY_ARTIST_DTO),
  total: LIST_TOTAL,
});
export type MusicLibraryListResponse = z.infer<typeof MUSIC_LIBRARY_LIST_RESPONSE_DTO>;

export const MUSIC_LIBRARY_DETAIL_DTO = z.object({
  artist: MUSIC_ARTIST_DTO,
  albums: z.array(MUSIC_LIBRARY_ALBUM_DTO),
});
export type MusicLibraryDetailDto = z.infer<typeof MUSIC_LIBRARY_DETAIL_DTO>;

/** An album in a list that mixes the albums of many artists (issue #594). */
export const MUSIC_ALBUM_LIST_ITEM_DTO = MUSIC_LIBRARY_ALBUM_DTO.extend({
  artistName: z.string(),
});
export type MusicAlbumListItemDto = z.infer<typeof MUSIC_ALBUM_LIST_ITEM_DTO>;

/** Albums across all artists: every one, or only the missing ones (issue #594). */
export const MUSIC_ALBUM_LIST_RESPONSE_DTO = z.object({
  albums: z.array(MUSIC_ALBUM_LIST_ITEM_DTO),
  total: LIST_TOTAL,
});
export type MusicAlbumListResponse = z.infer<typeof MUSIC_ALBUM_LIST_RESPONSE_DTO>;

/**
 * An MCP add-artist outcome (M16 slice D2, issue #219): the same contract
 * MCP_ADD_SERIES_RESPONSE's `created` carries — re-adding is idempotent
 * and never errors — with the detail get_item answers for the library id,
 * so an agent can chain the manage tools straight off an add.
 */
export const MCP_ADD_ARTIST_RESPONSE = z.object({
  created: z.boolean(),
  /**
   * False when the provider failed before every album was in: the artist is
   * tracked, and only re-adding it fetches the rest.
   */
  albumsSeeded: z.boolean(),
  /** How many albums this call added, and so queued for auto-search. */
  albumsAdded: z.number().int(),
  artist: MUSIC_LIBRARY_DETAIL_DTO,
});
export type McpAddArtistResponse = z.infer<typeof MCP_ADD_ARTIST_RESPONSE>;

/**
 * An MCP set-artist-mbid outcome (#642): a tracked artist given its
 * MusicBrainz id in Mediarr — the id add_artist's title_conflict asks
 * for. `already_set` answers an artist that is identified already, with
 * the id it carries (only a call that asks to replace it overwrites one);
 * `musicbrainzMbid` is the id the artist carries after the call either way.
 */
export const MCP_SET_ARTIST_MBID_RESPONSE = z.object({
  status: z.enum(['set', 'already_set']),
  musicbrainzMbid: z.string(),
});
export type McpSetArtistMbidResponse = z.infer<typeof MCP_SET_ARTIST_MBID_RESPONSE>;

export const MUSIC_ALBUM_DETAIL_DTO = z.object({
  album: MUSIC_ALBUM_DTO,
  artistName: z.string(),
  /** The artist's quality profile, which their albums follow; null → the default profile. */
  qualityProfileName: z.string().nullable(),
  tracks: z.array(MUSIC_ALBUM_TRACK_DTO),
});
export type MusicAlbumDetailDto = z.infer<typeof MUSIC_ALBUM_DETAIL_DTO>;

/**
 * A wanted-list row with its hierarchy context (issue #42): track fields
 * plus the artist/album names. Track titles are nullable and meaningless
 * without context, so the UI renders rows from these fields — the JSON is
 * a superset of MUSIC_TRACK_DTO, the #41 fields unchanged.
 */
export const MUSIC_WANTED_TRACK_DTO = MUSIC_TRACK_DTO.extend({
  artistName: z.string(),
  albumTitle: z.string(),
  /** The album's artwork (issue #594). */
  albumArtworkUrl: z.string().nullable(),
  /** The format that the artist's profile prefers over the one it has (issue #594). */
  preferredQuality: MUSIC_QUALITY,
});
export type MusicWantedTrackDto = z.infer<typeof MUSIC_WANTED_TRACK_DTO>;

/**
 * Wanted list (issue #41): tracks whose stored grade ranks below their
 * artist's EFFECTIVE profile cutoff (assigned profile, else the seeded
 * default) and upgrades are allowed. Candidates come from the stored
 * filename grade, never guessed — ungraded tracks are absent. The missing
 * albums have a list of their own (MUSIC_ALBUM_LIST_RESPONSE_DTO).
 */
export const MUSIC_WANTED_RESPONSE_DTO = z.object({
  upgradeCandidates: z.array(MUSIC_WANTED_TRACK_DTO),
  upgradeCandidatesTotal: LIST_TOTAL,
});
export type MusicWantedResponse = z.infer<typeof MUSIC_WANTED_RESPONSE_DTO>;

/**
 * A MusicBrainz artist search hit (M6, issue #39). MusicBrainz search
 * answers with a relevance score and a disambiguation comment — the UI
 * needs both to tell same-name artists apart.
 */
export const MUSIC_METADATA_SEARCH_HIT = z.object({
  artistMbid: z.string(),
  name: z.string(),
  /** MB disambiguation comment; null when the artist has none. */
  disambiguation: z.string().nullable(),
  /** MB relevance score (0–100); null when the endpoint omits it. */
  score: z.number().int().nullable(),
});
export type MusicMetadataSearchHit = z.infer<typeof MUSIC_METADATA_SEARCH_HIT>;

/**
 * A MusicBrainz release-group search hit (#642): the album-level search the
 * release-group backfill runs — "which group is this album", by artist and
 * title. artistNames carries the credited artists when the search answers
 * them; the clear-match rule checks the claimed artist against them, and a
 * hit without credits rests on the title and the query's own artist
 * qualifier.
 */
export const MUSIC_RELEASE_GROUP_SEARCH_HIT = z.object({
  releaseGroupId: z.string(),
  title: z.string(),
  /** MB disambiguation comment; null when the group has none. */
  disambiguation: z.string().nullable(),
  /** The group's first-release year; null when MusicBrainz has none. */
  firstReleaseYear: z.number().int().nullable(),
  /** The credited artist names, in MB order; empty when the answer omits them. */
  artistNames: z.array(z.string()),
  /** The whole credit as MusicBrainz prints it, "Jay-Z & Kanye West"; null when omitted. */
  artistCredit: z.string().nullable(),
  /** MB relevance score (0–100); null when the endpoint omits it. */
  score: z.number().int().nullable(),
});
export type MusicReleaseGroupSearchHit = z.infer<typeof MUSIC_RELEASE_GROUP_SEARCH_HIT>;

/** A release-group reference under an artist (M6, issue #39). */
export const MUSIC_METADATA_RELEASE_REF = z.object({
  releaseGroupId: z.string(),
  title: z.string(),
  disambiguation: z.string().nullable(),
});
export type MusicMetadataReleaseRef = z.infer<typeof MUSIC_METADATA_RELEASE_REF>;

/**
 * One entry of an artist's full discography (issue #219). The type and the
 * year tell release groups with the same title apart: an album and its
 * title track's single share theirs.
 */
export interface MusicReleaseGroupRef extends MusicMetadataReleaseRef {
  /** MB primary type ("Album", "Single", "EP", …); null when unset. */
  primaryType: string | null;
  firstReleaseYear: number | null;
  /**
   * The group's first-release date as MusicBrainz stores it ("1992-06-03"
   * or "1992"); null when unknown. The add_artist flow (#219) stores it on
   * the albums it seeds, so a new title does not wait for the next metadata
   * refresh to get its calendar date (#596 review).
   */
  firstReleaseDate: string | null;
}

/**
 * Full artist details from MusicBrainz (M6, issue #39). MusicBrainz stores
 * life-span dates as free-form strings ("1992", "1992-06"); beginDate is
 * passed through as stored, never normalized or guessed.
 */
export const MUSIC_METADATA = z.object({
  artistMbid: z.string(),
  name: z.string(),
  sortName: z.string().nullable(),
  disambiguation: z.string().nullable(),
  /** MB artist type ("Person", "Group", …); free text, null when absent. */
  type: z.string().nullable(),
  country: z.string().nullable(),
  /** Life-span begin date as MusicBrainz stores it; null when unknown. */
  beginDate: z.string().nullable(),
  /** Release groups credited to the artist. */
  releases: z.array(MUSIC_METADATA_RELEASE_REF),
});
export type MusicMetadata = z.infer<typeof MUSIC_METADATA>;

/** One edition (release) under a release group (M6, issue #39). */
export const MUSIC_ALBUM_RELEASE_REF = z.object({
  releaseMbid: z.string(),
  title: z.string(),
  /** Edition marker ("mono, 1st press", …); null when MB has none. */
  disambiguation: z.string().nullable(),
  /** Release date as MusicBrainz stores it ("1992", "1992-06-03"); null when unknown. */
  date: z.string().nullable(),
  country: z.string().nullable(),
});
export type MusicAlbumReleaseRef = z.infer<typeof MUSIC_ALBUM_RELEASE_REF>;

/**
 * Album (release-group) detail with Cover Art Archive artwork (M6, issue
 * #39). coverArtUrl is the CASA front cover (500px preferred); null when
 * CASA has no art for the group — cover art is best-effort, never guessed.
 */
export const MUSIC_ALBUM_METADATA = z.object({
  releaseGroupId: z.string(),
  title: z.string(),
  disambiguation: z.string().nullable(),
  /** Year of the group's primary release event; null when MB reports none. */
  firstReleaseYear: z.number().int().nullable(),
  /**
   * The group's first-release-date as MusicBrainz stores it ("1973-03-01"
   * or "1973"); the metadata refresh parses it to a day-and-precision pair
   * for the calendar (#596). Null when MB reports none.
   */
  firstReleaseDate: z.string().nullable(),
  coverArtUrl: z.string().nullable(),
  /** Editions (releases) of this group, in MB order. */
  releases: z.array(MUSIC_ALBUM_RELEASE_REF),
});
export type MusicAlbumMetadata = z.infer<typeof MUSIC_ALBUM_METADATA>;

/**
 * A track on a release (M6, issue #39) — the recording-level data #160's
 * import uses for MusicBrainz-first attribution.
 */
export const MUSIC_RELEASE_TRACK = z.object({
  /** MusicBrainz recording MBID; null when MB omits it. */
  recordingMbid: z.string().nullable(),
  /** Empty string when MB provides no title — never invented. */
  title: z.string(),
  /** Track position within its medium; null when unknown. */
  position: z.number().int().nullable(),
  /** Track length in milliseconds; null when MB reports none. */
  durationMs: z.number().int().nullable(),
  /** Credited artist names joined in MB order; null when absent. */
  artistCredit: z.string().nullable(),
});
export type MusicReleaseTrack = z.infer<typeof MUSIC_RELEASE_TRACK>;

/** A medium (disc) of a release with its tracks (M6, issue #39). */
export const MUSIC_RELEASE_MEDIA = z.object({
  /** Medium position (disc number); null when unknown. */
  position: z.number().int().nullable(),
  tracks: z.array(MUSIC_RELEASE_TRACK),
});
export type MusicReleaseMedia = z.infer<typeof MUSIC_RELEASE_MEDIA>;

/** Full release detail with its track list (M6, issue #39). */
export const MUSIC_RELEASE_METADATA = z.object({
  releaseMbid: z.string(),
  title: z.string(),
  /** Release date as MusicBrainz stores it; null when unknown. */
  date: z.string().nullable(),
  country: z.string().nullable(),
  /** Media (discs) with tracks, in MB order. */
  media: z.array(MUSIC_RELEASE_MEDIA),
});
export type MusicReleaseMetadata = z.infer<typeof MUSIC_RELEASE_METADATA>;

/**
 * Book quality model (M7, issue #45) — format-based grading with NO
 * resolution concept, the books half of the quality vocabulary. Same
 * contract as the video catalog (#109) and music (#41): static,
 * code-managed (no DB rows, no definition CRUD), array order is the
 * preference order best first, and grading compares against it.
 *
 * Unlike audio, book formats have no objective quality hierarchy — the
 * ranking is a documented product decision (user-approved 2026-12-16):
 * portability first. EPUB (the open reflowable standard) ranks above
 * PDF (universal fixed-layout), which ranks above the Kindle formats —
 * AZW3 (the modern one) above MOBI (the legacy one; Amazon ended MOBI
 * support for Send-to-Kindle). Audiobook formats (m4b, …) belong to
 * M11's vocabulary and grade null here — never guessed (mirrors the
 * music-audiobooks deferral).
 */
export const BOOK_QUALITY_FORMATS = ['epub', 'pdf', 'azw3', 'mobi'] as const;

export const BOOK_QUALITY = z.object({
  format: z.enum(BOOK_QUALITY_FORMATS),
});
export type BookQuality = z.infer<typeof BOOK_QUALITY>;

/** Every catalog format, best first — the seeded "Any" profile's list. */
export function allBookQualities(): BookQuality[] {
  return BOOK_QUALITY_FORMATS.map((format) => ({ format }));
}

/** The graded file quality stored in book_editions.quality (contract from #45). */
export const BOOK_FILE_QUALITY = BOOK_QUALITY.extend({
  /** How the quality was determined; filename extension for now (#45). */
  gradedFrom: z.literal('filename'),
});
export type BookFileQuality = z.infer<typeof BOOK_FILE_QUALITY>;

/**
 * Book quality profile (M7, issue #45) — the books counterpart of the
 * music profile (#41) on a parallel table: a format allow-list instead
 * of resolution/source, same preference-order and cutoff semantics.
 */
export const BOOK_QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate formats are rejected. */
  qualities: z.array(BOOK_QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type BookQualityProfileRequest = z.infer<typeof BOOK_QUALITY_PROFILE_REQUEST>;

export const BOOK_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(BOOK_QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type BookQualityProfileDto = z.infer<typeof BOOK_QUALITY_PROFILE_DTO>;

/**
 * Author→profile assignment; null resets the author to the default
 * profile. Readarr assigns quality profiles per author (an author's whole
 * library shares one profile), so the books assignment lives on the
 * author — like music (#41), unlike movies (#37) where it lives on the
 * movie.
 */
export const BOOK_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type BookProfileRequest = z.infer<typeof BOOK_PROFILE_REQUEST>;

/**
 * Admin monitored-toggle request for authors and books (issue #46) — the
 * books counterpart of MUSIC_MONITORED_REQUEST, one shape serving both
 * entities (Readarr monitors at both levels).
 */
export const BOOK_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type BookMonitoredRequest = z.infer<typeof BOOK_MONITORED_REQUEST>;

/**
 * Book naming (M7, issue #45). One global format template renders the
 * target edition filename; the vocabulary mirrors the episode/movie/
 * music ones with book data. Config + preview only: actual file renaming
 * is M10 — and so is the per-book directory level a real layout needs
 * (the preview shows the author folder, like the other modules show the
 * entity folder).
 */
export const BOOK_NAMING_PLACEHOLDERS = ['{author}', '{title}', '{year}'] as const;

/** Readarr-like default; reads fall back to it until the first PUT stores one. */
export const BOOK_NAMING_DEFAULT_FORMAT = '{author} - {title}';

export const BOOK_NAMING_FORMAT_MAX_LENGTH = 200;

export type BookNamingFormatParse = NamingFormatParse;

export function parseBookNamingFormat(value: unknown): BookNamingFormatParse {
  return parseNamingFormat(value, BOOK_NAMING_PLACEHOLDERS, BOOK_NAMING_FORMAT_MAX_LENGTH);
}

export const BOOK_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type BookNamingRequest = z.infer<typeof BOOK_NAMING_REQUEST>;

export const BOOK_NAMING_DTO = z.object({
  format: z.string(),
});
export type BookNamingDto = z.infer<typeof BOOK_NAMING_DTO>;

export const BOOK_NAMING_PREVIEW_REQUEST = z.object({
  editionId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issues #112/#37/#41); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type BookNamingPreviewRequest = z.infer<typeof BOOK_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked edition. `path` is the author folder prefix
 * when the author has one assigned, null otherwise — an unassigned author
 * previews as the bare filename with no directory.
 */
export const BOOK_NAMING_PREVIEW_DTO = z.object({
  editionId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type BookNamingPreviewDto = z.infer<typeof BOOK_NAMING_PREVIEW_DTO>;

/**
 * A tracked book author (M7, issue #44). Authors anchor the Readarr-parity
 * book/edition hierarchy; authorKey is the OpenLibrary provider key (#43),
 * null until the author is matched.
 */
export const BOOK_AUTHOR_DTO = z.object({
  id: z.string(),
  /** OpenLibrary author key (bare OLID); null until matched. */
  authorKey: z.string().nullable(),
  name: z.string(),
  sortName: z.string().nullable(),
  monitored: z.boolean(),
  /** Author folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #45); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type BookAuthorDto = z.infer<typeof BOOK_AUTHOR_DTO>;

/** A tracked book (M7, issue #44); hangs off an author. */
export const BOOK_DTO = z.object({
  id: z.string(),
  authorId: z.string(),
  title: z.string(),
  /** OpenLibrary work key; groups the editions of one book. */
  workKey: z.string().nullable(),
  year: z.number().nullable(),
  monitored: z.boolean(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type BookDto = z.infer<typeof BOOK_DTO>;

/** A tracked book edition/file (M7, issue #44); hangs off a book. */
export const BOOK_EDITION_DTO = z.object({
  id: z.string(),
  bookId: z.string(),
  /** OpenLibrary edition key; null until matched. */
  editionKey: z.string().nullable(),
  isbn10: z.string().nullable(),
  isbn13: z.string().nullable(),
  /**
   * Extension-derived format token (#175). Free text by design: it records
   * what the file IS — including formats outside the graded vocabulary
   * (#45: 'azw', 'fb2', …) — while `quality` grades only catalog formats,
   * never-guessed.
   */
  format: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (BOOK_FILE_QUALITY); null until a file is imported
   * or re-graded (#45/#175). Typed since #45: the slot's shape is the #45
   * contract, and every producer parses it never-guessed before serializing.
   */
  quality: BOOK_FILE_QUALITY.nullable(),
});
export type BookEditionDto = z.infer<typeof BOOK_EDITION_DTO>;

/**
 * Library views (issue #46): the author grid the Books page consumes and
 * the author/book detail reads behind it. authorKey doubles as the
 * OpenLibrary photo key — the grid derives each matched author's photo
 * URL from it (#192). A book's cover comes from its editions (#591).
 */
export const BOOK_LIBRARY_AUTHOR_DTO = BOOK_AUTHOR_DTO.extend({
  bookCount: z.number(),
  /** What the missing list holds of this author (issue #594). */
  missingCount: z.number(),
});
export type BookLibraryAuthorDto = z.infer<typeof BOOK_LIBRARY_AUTHOR_DTO>;

/** A book with its cover and what is in the library of it (issue #594). */
export const BOOK_LIBRARY_BOOK_DTO = BOOK_DTO.extend({
  /** The picture of one of its editions; null when none has one. */
  coverUrl: z.string().nullable(),
  /** One edition with a file is enough. */
  hasFile: z.boolean(),
  /** The known formats of the editions with a file, such as "epub". */
  formats: z.array(z.string()),
  /** Whether the missing list holds it: monitored, and without any file. */
  missing: z.boolean(),
});
export type BookLibraryBookDto = z.infer<typeof BOOK_LIBRARY_BOOK_DTO>;

export const BOOK_LIBRARY_LIST_RESPONSE_DTO = z.object({
  authors: z.array(BOOK_LIBRARY_AUTHOR_DTO),
  total: LIST_TOTAL,
});
export type BookLibraryListResponse = z.infer<typeof BOOK_LIBRARY_LIST_RESPONSE_DTO>;

export const BOOK_LIBRARY_DETAIL_DTO = z.object({
  author: BOOK_AUTHOR_DTO,
  books: z.array(BOOK_LIBRARY_BOOK_DTO),
});
export type BookLibraryDetailDto = z.infer<typeof BOOK_LIBRARY_DETAIL_DTO>;

/** A book in a list that mixes the books of many authors (issue #594). */
export const BOOK_LIST_ITEM_DTO = BOOK_LIBRARY_BOOK_DTO.extend({ authorName: z.string() });
export type BookListItemDto = z.infer<typeof BOOK_LIST_ITEM_DTO>;

/** Books across all authors: every one, or only the missing ones (issue #594). */
export const BOOK_LIST_RESPONSE_DTO = z.object({
  books: z.array(BOOK_LIST_ITEM_DTO),
  total: LIST_TOTAL,
});
export type BookListResponse = z.infer<typeof BOOK_LIST_RESPONSE_DTO>;

export const BOOK_BOOK_DETAIL_DTO = z.object({
  book: BOOK_DTO,
  authorName: z.string(),
  /** The author's quality profile, which their books follow; null → the default profile. */
  qualityProfileName: z.string().nullable(),
  /** The picture of one of its editions; null when none has one. */
  coverUrl: z.string().nullable(),
  editions: z.array(BOOK_EDITION_DTO),
});
export type BookBookDetailDto = z.infer<typeof BOOK_BOOK_DETAIL_DTO>;

/**
 * The MCP add-author and add-book outcomes (M16 slice D2, issue #219):
 * the same contract MCP_ADD_SERIES_RESPONSE's `created` carries —
 * re-adding is idempotent and never errors — with the detail get_item
 * answers for the library id.
 */
export const MCP_ADD_AUTHOR_RESPONSE = z.object({
  created: z.boolean(),
  /**
   * False when the provider failed before the books were in: the author is
   * tracked, and only re-adding it fetches them.
   */
  booksSeeded: z.boolean(),
  /** How many books this call added, and so queued for auto-search. */
  booksAdded: z.number().int(),
  author: BOOK_LIBRARY_DETAIL_DTO,
});
export type McpAddAuthorResponse = z.infer<typeof MCP_ADD_AUTHOR_RESPONSE>;

export const MCP_ADD_BOOK_RESPONSE = z.object({
  created: z.boolean(),
  /** Auto-search skips every book of an author who is not monitored. */
  authorMonitored: z.boolean(),
  book: BOOK_BOOK_DETAIL_DTO,
});
export type McpAddBookResponse = z.infer<typeof MCP_ADD_BOOK_RESPONSE>;

/**
 * The MCP set_monitored outcome (M16 slice E, issue #220): the entity's
 * resulting monitored state. The REST toggles echo the entity under its
 * own id key (seriesId, albumId, …); the MCP caller already named the
 * entity, so one unified shape serves every kind.
 */
export const MCP_SET_MONITORED_RESPONSE = z.object({
  id: z.string().uuid(),
  monitored: z.boolean(),
});
export type McpSetMonitoredResponse = z.infer<typeof MCP_SET_MONITORED_RESPONSE>;

/**
 * The MCP assign_quality_profile outcome (M16 slice E, issue #220): the
 * profile the entity now carries — null after a reset, meaning the
 * module's seeded default profile applies.
 */
export const MCP_ASSIGN_QUALITY_PROFILE_RESPONSE = z.object({
  id: z.string().uuid(),
  profileId: z.string().uuid().nullable(),
});
export type McpAssignQualityProfileResponse = z.infer<typeof MCP_ASSIGN_QUALITY_PROFILE_RESPONSE>;

/**
 * A book search hit from OpenLibrary (M7, issue #43). Search answers with
 * works and editions alike; exactly one of workKey/editionKey is set per
 * hit (bare OLIDs, same convention as the library tables). Author names
 * and the first-publish year come from the search index; coverImageUrl is
 * built from the hit's cover id and null when OpenLibrary has no art.
 */
export const BOOK_METADATA_SEARCH_HIT = z.object({
  workKey: z.string().nullable(),
  editionKey: z.string().nullable(),
  title: z.string(),
  /** Empty when the index carries no author names — never invented. */
  authorNames: z.array(z.string()),
  firstPublishYear: z.number().int().nullable(),
  /** How many editions the index lists under the work; absent when it says nothing. */
  editionCount: z.number().int().optional(),
  coverImageUrl: z.string().nullable(),
});
export type BookMetadataSearchHit = z.infer<typeof BOOK_METADATA_SEARCH_HIT>;

/** One work under an author's bibliography (M7, issue #43). */
export const BOOK_AUTHOR_WORK_REF = z.object({
  workKey: z.string(),
  title: z.string(),
  coverImageUrl: z.string().nullable(),
});
export type BookAuthorWorkRef = z.infer<typeof BOOK_AUTHOR_WORK_REF>;

/**
 * Full author details from OpenLibrary (M7, issue #43). Birth/death dates
 * are passed through as OpenLibrary stores them ("3 January 1892") —
 * free-form strings, never normalized or guessed, same posture as
 * MusicMetadata.beginDate. `works` is the first page of the bibliography
 * (the provider caps it; pagination is a later slice's concern).
 */
export const BOOK_AUTHOR_METADATA = z.object({
  authorKey: z.string(),
  name: z.string(),
  personalName: z.string().nullable(),
  alternateNames: z.array(z.string()),
  birthDate: z.string().nullable(),
  deathDate: z.string().nullable(),
  works: z.array(BOOK_AUTHOR_WORK_REF),
});
export type BookAuthorMetadata = z.infer<typeof BOOK_AUTHOR_METADATA>;

/**
 * Work-level details from OpenLibrary (M7, issue #43). A work groups the
 * editions of one book; author references are keys only (the work record
 * carries no author names — resolving them would cost one call per author,
 * same posture as MusicMetadataReleaseRef).
 */
export const BOOK_WORK_METADATA = z.object({
  workKey: z.string(),
  title: z.string(),
  /** Parsed from OpenLibrary's free-form first-publish date; null when absent. */
  firstPublishYear: z.number().int().nullable(),
  /**
   * OpenLibrary's first-publish date as stored ("January 1938", "2012") —
   * the date of the work's earliest edition. Work metadata only: the data
   * check (#596) found it empty for nearly every work, so the books
   * metadata refresh picks the calendar dates of tracked books without
   * editions from the work's editions instead; never normalized here, like
   * the other free-form dates.
   */
  firstPublishDate: z.string().nullable(),
  coverImageUrl: z.string().nullable(),
  authors: z.array(z.object({ authorKey: z.string() })),
});
export type BookWorkMetadata = z.infer<typeof BOOK_WORK_METADATA>;

/**
 * Edition-level details from OpenLibrary (M7, issue #43). An edition is
 * one physical/publishing record (an ISBN); ISBN lists are passed through
 * as stored. publishDate is the free-form string OpenLibrary stores
 * ("2012", "1964"), never normalized.
 */
export const BOOK_EDITION_METADATA = z.object({
  editionKey: z.string(),
  title: z.string(),
  publishDate: z.string().nullable(),
  publishers: z.array(z.string()),
  isbn10: z.array(z.string()),
  isbn13: z.array(z.string()),
  coverImageUrl: z.string().nullable(),
  /** The work this edition belongs to; null when the record omits it. */
  workKey: z.string().nullable(),
  authors: z.array(z.object({ authorKey: z.string() })),
});
export type BookEditionMetadata = z.infer<typeof BOOK_EDITION_METADATA>;

/** Kinds of media that Mediarr can search indexers for by itself. */
export const WANTED_MODULE = z.enum(['tv', 'movies', 'music', 'books']);
export type WantedModule = z.infer<typeof WANTED_MODULE>;

/** Why a Get or an Upgrade (issue #595) found or grabbed nothing. */
export const WANTED_GET_REASON = z.enum([
  'nothing_found',
  /** Nothing suitable, but not every indexer answered. */
  'some_indexers_failed',
  'indexers_failed',
  'no_indexer',
  'credential_key_required',
  'no_default_client',
  'client_failed',
  /** The client answered, but turned this release down. */
  'release_refused',
  'link_unresolved',
  'solver_unreachable',
  'indexer_unavailable',
  'no_profile',
  /** Until an older library is matched to the media folders and an admin has seen the result (#648). */
  'searches_paused',
  /** After that, for a media type that no media folder is for. */
  'no_media_folder',
  /** An episode row that covers several episodes; no single search names it. */
  'several_episodes',
  'has_file',
  'nothing_better_wanted',
  /** Its download arrived, but this server could not import it. */
  'import_failed',
  'gone',
  'internal_error',
]);
export type WantedGetReason = z.infer<typeof WANTED_GET_REASON>;

/**
 * Where the search for one episode, movie, album or book stands (issue #595).
 * `queued` waits for the automatic search, which takes a few titles at a time.
 */
export const WANTED_GET_DTO = z.object({
  id: z.string(),
  state: z.enum(['queued', 'searching', 'grabbed', 'failed']),
  /** Only with `failed`. */
  reason: WANTED_GET_REASON.nullable(),
});
export type WantedGetDto = z.infer<typeof WANTED_GET_DTO>;

/** Every title of a module that is being looked for, was grabbed, or failed lately. */
export const WANTED_GET_LIST_RESPONSE = z.object({ items: z.array(WANTED_GET_DTO) });
export type WantedGetListResponse = z.infer<typeof WANTED_GET_LIST_RESPONSE>;

export const WANTED_GET_REQUEST = z.object({
  /** Look for a better file instead of a missing one. */
  upgrade: z.boolean().default(false),
});
export type WantedGetRequest = z.input<typeof WANTED_GET_REQUEST>;

/** Everything missing that a search of the Wanted page finds, or of one series. */
export const WANTED_GET_ALL_REQUEST = z.object({
  q: LIST_QUERY.shape.q,
  /** TV only. */
  seriesId: z.string().uuid().optional(),
});
export type WantedGetAllRequest = z.input<typeof WANTED_GET_ALL_REQUEST>;

export const WANTED_GET_ALL_RESPONSE = z.object({
  /** How many titles wait for the automatic search now. */
  queued: z.number().int().nonnegative(),
});
export type WantedGetAllResponse = z.infer<typeof WANTED_GET_ALL_RESPONSE>;

export const ERROR_RESPONSE = z.object({
  error: z.string(),
  message: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ERROR_RESPONSE>;

/**
 * A wanted-list row with its hierarchy context (issue #46): edition fields
 * plus the author/book names. The JSON is a superset of BOOK_EDITION_DTO,
 * the #45 fields unchanged — the same additive path MUSIC_WANTED_TRACK_DTO
 * took (#42).
 */
export const BOOK_WANTED_EDITION_DTO = BOOK_EDITION_DTO.extend({
  authorName: z.string(),
  bookTitle: z.string(),
  /** The book's cover (issue #594). */
  coverUrl: z.string().nullable(),
  /** The format that the author's profile prefers over the one it has (issue #594). */
  preferredQuality: BOOK_QUALITY,
});
export type BookWantedEditionDto = z.infer<typeof BOOK_WANTED_EDITION_DTO>;

/**
 * Wanted-list response (M7, issue #45): editions whose stored grade ranks
 * below their author's effective profile cutoff — the books counterpart of
 * the music wanted response (#41). The missing books have a list of their
 * own (BOOK_LIST_RESPONSE_DTO), and the rows carry their hierarchy context
 * (#46).
 */
export const BOOK_WANTED_RESPONSE_DTO = z.object({
  upgradeCandidates: z.array(BOOK_WANTED_EDITION_DTO),
  upgradeCandidatesTotal: LIST_TOTAL,
});
export type BookWantedResponse = z.infer<typeof BOOK_WANTED_RESPONSE_DTO>;

/**
 * Audiobooks (M24, issue #403) — the data contracts of the audiobooks
 * module: what a book is, the authors, narrators and series it names, and
 * the files and chapters that make it up. The module registers with slice
 * I (#411); these shapes are the data model every later slice builds on.
 * The file facts — path, size, times, inode — live in the shared
 * library_files table (#661), so a file row here adds only the audiobook's
 * own facts.
 */

/**
 * What a file in a book's folder is for (#403), following audiobookshelf's
 * scanner lists: audio files play, an ebook edition rides along, images
 * are covers and sidecar files carry metadata. `other` is in the
 * vocabulary for a file that fits none of them; no extension maps to it
 * yet — the scanner records only the four it can name.
 */
export const AUDIOBOOK_FILE_ROLE = z.enum(['audio', 'ebook', 'cover', 'metadata', 'other']);
export type AudiobookFileRole = z.infer<typeof AUDIOBOOK_FILE_ROLE>;

/** An author of audiobooks; one book can name several (#403). */
export const AUDIOBOOK_AUTHOR_DTO = z.object({
  id: z.string(),
  name: z.string(),
  sortName: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
  /**
   * The address that serves the author's image to signed-in users (#410,
   * #644); null when there is none.
   */
  coverUrl: z.string().nullable(),
});
export type AudiobookAuthorDto = z.infer<typeof AUDIOBOOK_AUTHOR_DTO>;

/** A narrator of audiobooks; one book can be read by several (#403). */
export const AUDIOBOOK_NARRATOR_DTO = z.object({
  id: z.string(),
  name: z.string(),
  sortName: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type AudiobookNarratorDto = z.infer<typeof AUDIOBOOK_NARRATOR_DTO>;

/** A series a book belongs to; one book can belong to several (#403). */
export const AUDIOBOOK_SERIES_DTO = z.object({
  id: z.string(),
  name: z.string(),
  sortName: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type AudiobookSeriesDto = z.infer<typeof AUDIOBOOK_SERIES_DTO>;

/**
 * A file of a book (#403): its `library_files` row (#661) carries the
 * path, size, times and inode; this adds the audiobook's own facts. One
 * library file belongs to one book.
 */
export const AUDIOBOOK_FILE_DTO = z.object({
  id: z.string(),
  bookId: z.string(),
  /** The library_files row this file is. */
  libraryFileId: z.string(),
  role: AUDIOBOOK_FILE_ROLE,
  discNumber: z.number().nullable(),
  trackNumber: z.number().nullable(),
  /** The track's position in the book across discs; null for files that do not play. */
  playOrder: z.number().nullable(),
});
export type AudiobookFileDto = z.infer<typeof AUDIOBOOK_FILE_DTO>;

/**
 * Where a chapter came from (#405): the OverDrive media markers a file's
 * tags carry, chapters embedded in the audio files, one chapter per file
 * when the files carry no embedded chapters, or a `metadata.json`
 * sidecar. The provider lookup (#407) adds its own value with #423.
 */
export const AUDIOBOOK_CHAPTER_SOURCE = z.enum(['overdrive', 'embedded', 'file', 'metadata_json']);
export type AudiobookChapterSource = z.infer<typeof AUDIOBOOK_CHAPTER_SOURCE>;

/**
 * A chapter of a book (#403). #405 reads them from the audio files and
 * sidecars; the chapter editor (#423) edits them.
 */
export const AUDIOBOOK_CHAPTER_DTO = z.object({
  id: z.string(),
  bookId: z.string(),
  /** The chapter's position in the book, first is 1. */
  order: z.number(),
  startMs: z.number(),
  endMs: z.number(),
  title: z.string().nullable(),
  /**
   * Where the chapter came from (#405); null for a chapter that was
   * written before the vocabulary landed, or by hand (#423).
   */
  source: AUDIOBOOK_CHAPTER_SOURCE.nullable(),
});
export type AudiobookChapterDto = z.infer<typeof AUDIOBOOK_CHAPTER_DTO>;

/** A tracked audiobook (M24, issue #403). */
export const AUDIOBOOK_DTO = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  description: z.string().nullable(),
  publisher: z.string().nullable(),
  /**
   * YYYY-MM-DD, as the providers report it (#596's convention): at year
   * precision the first of the year — the published year.
   */
  publishDate: z.string().nullable(),
  /** How precisely the date was reported: 'day', 'month' or 'year' (#596). */
  publishPrecision: z.string().nullable(),
  language: z.string().nullable(),
  /** The edition's ASIN; #409 matches books to providers by it. Null until matched. */
  asin: z.string().nullable(),
  /** Not unique: reprints and dirty data repeat ISBNs (book_editions' rationale). */
  isbn: z.string().nullable(),
  explicit: z.boolean(),
  abridged: z.boolean(),
  genres: z.array(z.string()),
  tags: z.array(z.string()),
  /** The book's total playtime in ms; null until a read establishes it (#405). */
  durationMs: z.number().nullable(),
  /** The book's folder on disk; null until a scan or an add assigns one (#404). */
  path: z.string().nullable(),
  monitored: z.boolean(),
  /**
   * Set when a scan cannot find the book's folder (#404), cleared when it
   * is back. Books are flagged missing, never deleted.
   */
  missingSince: z.string().nullable(),
  /**
   * Fields a person edited by hand; the metadata refresh (#409) leaves
   * them alone (#408). Field names, checked by the service layer.
   */
  lockedFields: z.array(z.string()),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type AudiobookDto = z.infer<typeof AUDIOBOOK_DTO>;

/**
 * A credit a book carries into its lists (#411 review): the name's id and
 * its name — what a tile prints under the title and what a link needs. The
 * store reads the credits of a page in one query per list, so a page needs
 * no request per book, which the last acceptance point rules out.
 */
export const AUDIOBOOK_CREDIT_DTO = z.object({
  id: z.string(),
  name: z.string(),
});
export type AudiobookCreditDto = z.infer<typeof AUDIOBOOK_CREDIT_DTO>;

/**
 * A series a book belongs to, with the sequence the book holds in it
 * (#411 review): "Book 2" is the series and this. Null when the book holds
 * no number in the series.
 */
export const AUDIOBOOK_SERIES_CREDIT_DTO = AUDIOBOOK_CREDIT_DTO.extend({
  sequence: z.string().nullable(),
});
export type AudiobookSeriesCreditDto = z.infer<typeof AUDIOBOOK_SERIES_CREDIT_DTO>;

/**
 * A book as the lists carry it (#411 review): the book without its folder
 * path — the acceptance point keeps paths out of every list answer — and
 * with the credits the tiles read: its authors in credit order, and its
 * series with the sequence each holds, so "Book 2" needs no request of its
 * own. The book detail carries the folder path and the full names.
 */
export const AUDIOBOOK_LIST_BOOK_DTO = AUDIOBOOK_DTO.omit({ path: true }).extend({
  authors: z.array(AUDIOBOOK_CREDIT_DTO),
  series: z.array(AUDIOBOOK_SERIES_CREDIT_DTO),
  /**
   * The address that serves the book's cover to signed-in users (#410,
   * #644); null when there is none. The books module's rule for its cover
   * (#46): the lists carry the address, never the picture itself.
   */
  coverUrl: z.string().nullable(),
});
export type AudiobookListBookDto = z.infer<typeof AUDIOBOOK_LIST_BOOK_DTO>;

/**
 * Browse, search and filter of the audiobook library (#411): the shared
 * search and paging parameters (#395) plus the filters and sorts of the
 * library page, and the answers those reads give. Filters and paging run in
 * SQL, and every order ends in the book's id, so paging never repeats or
 * skips a book.
 */

/** A boolean as it comes in a query: only 'true' and 'false' count. */
const AUDIOBOOK_BOOLEAN = z.enum(['true', 'false']).transform((value) => value === 'true');

/**
 * A filter value the list query takes (#411 review): trimmed, within the
 * edit's bound for the field — a value /filters answers must be one /books
 * accepts — and without the NUL the Postgres text type rejects, which fails
 * the query rather than matching nothing: a 400 at the gate, the way `q`
 * refuses one (the edit's rule, #408 review).
 */
function filterText(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => !value.includes('\u0000'));
}

/**
 * The sorts of the library page (#411): the field, then the direction — the
 * shape Discover's sorts use (#523). `random` has no direction: it is a
 * stable shuffle of the books by a hash of their ids, so the order stays the
 * same while paging.
 */
export const AUDIOBOOK_SORT = z.enum([
  'title.asc',
  'title.desc',
  'author.asc',
  'author.desc',
  'year.asc',
  'year.desc',
  'added.asc',
  'added.desc',
  'duration.asc',
  'duration.desc',
  'size.asc',
  'size.desc',
  'series.asc',
  'series.desc',
  // Of the signed-in user (#417): how far they are, and when they last listened.
  'progress.asc',
  'progress.desc',
  'listened.asc',
  'listened.desc',
  'random',
]);
export type AudiobookSort = z.infer<typeof AUDIOBOOK_SORT>;

/**
 * How far the signed-in user is in a book (#417); each book is in one of them.
 * One that is listened to again is in progress.
 */
export const AUDIOBOOK_PROGRESS = z.enum(['notStarted', 'inProgress', 'played']);
export type AudiobookProgress = z.infer<typeof AUDIOBOOK_PROGRESS>;

/**
 * The book list of the library page (#411). `q` looks at the titles, the
 * authors, the narrators, the series, the tags and the genres. The filters
 * combine: a book answers when it meets every one given.
 */
export const AUDIOBOOK_LIST_QUERY = LIST_QUERY.extend({
  authorId: z.string().uuid().optional(),
  narratorId: z.string().uuid().optional(),
  seriesId: z.string().uuid().optional(),
  /** A book in this root folder; the root folder of its files decides. */
  rootFolderId: z.string().uuid().optional(),
  // The filter bounds are the edit's bounds (#408): a value /filters
  // answers must be one /books accepts, and the edit is what writes the
  // library (#411 review).
  genre: filterText(200).optional(),
  tag: filterText(200).optional(),
  language: filterText(100).optional(),
  publisher: filterText(500).optional(),
  /**
   * A decade as its first year: 1990 is the 1990s. The range covers every
   * decade /filters can answer — the years a book can carry run from 0001
   * to 9999 (#405 review refuses year 0000), so 1890 and 0 are both real
   * answers and both must be askable (#411 review).
   */
  decade: QUERY_COUNT.pipe(z.number().int().min(0).max(9990)).optional(),
  abridged: AUDIOBOOK_BOOLEAN.optional(),
  explicit: AUDIOBOOK_BOOLEAN.optional(),
  /** Books nothing established anything for: no ASIN, description, publisher or language. */
  missingMetadata: AUDIOBOOK_BOOLEAN.optional(),
  /** Books no audio file of theirs is on disk (#638's rule, the gone mark aside). */
  missingFiles: AUDIOBOOK_BOOLEAN.optional(),
  progress: AUDIOBOOK_PROGRESS.optional(),
  sort: AUDIOBOOK_SORT.optional(),
  /** Order titles without their leading article ("The", "A"). */
  ignoreArticles: AUDIOBOOK_BOOLEAN.optional(),
});
export type AudiobookListQuery = z.infer<typeof AUDIOBOOK_LIST_QUERY>;

/** One page of the book list (#411). */
export const AUDIOBOOK_LIST_RESPONSE_DTO = z.object({
  books: z.array(AUDIOBOOK_LIST_BOOK_DTO),
  total: LIST_TOTAL,
});
export type AudiobookListResponse = z.infer<typeof AUDIOBOOK_LIST_RESPONSE_DTO>;

/** One page of the author list (#411). */
export const AUDIOBOOK_AUTHOR_LIST_RESPONSE_DTO = z.object({
  authors: z.array(AUDIOBOOK_AUTHOR_DTO),
  total: LIST_TOTAL,
});
export type AudiobookAuthorListResponse = z.infer<typeof AUDIOBOOK_AUTHOR_LIST_RESPONSE_DTO>;

/** One page of the narrator list (#411). */
export const AUDIOBOOK_NARRATOR_LIST_RESPONSE_DTO = z.object({
  narrators: z.array(AUDIOBOOK_NARRATOR_DTO),
  total: LIST_TOTAL,
});
export type AudiobookNarratorListResponse = z.infer<typeof AUDIOBOOK_NARRATOR_LIST_RESPONSE_DTO>;

/** One page of the series list (#411). */
export const AUDIOBOOK_SERIES_LIST_RESPONSE_DTO = z.object({
  series: z.array(AUDIOBOOK_SERIES_DTO),
  total: LIST_TOTAL,
});
export type AudiobookSeriesListResponse = z.infer<typeof AUDIOBOOK_SERIES_LIST_RESPONSE_DTO>;

/**
 * Where a cover or an author image is from (#410): the folder, the audio's
 * embedded picture, the provider, or a person's hand. The cover routes and
 * the detail answers share this one vocabulary.
 */
export const AUDIOBOOK_COVER_SOURCE = z.enum(['folder', 'file', 'provider', 'manual']);
export type AudiobookCoverSource = z.infer<typeof AUDIOBOOK_COVER_SOURCE>;

/**
 * One book with everything its detail shows (#411): the names it credits in
 * credit order, the series it belongs to with the sequence it holds in each
 * (#411 review — the page shows "Book 2"), the files that make it up in
 * play order, and its chapters in book order. The cover the detail shows
 * (#414): its address, and where it is from — 'manual' for one a hand set,
 * which the page may offer to remove (#826 review).
 */
export const AUDIOBOOK_DETAIL_DTO = z.object({
  book: AUDIOBOOK_DTO,
  authors: z.array(AUDIOBOOK_AUTHOR_DTO),
  narrators: z.array(AUDIOBOOK_NARRATOR_DTO),
  series: z.array(AUDIOBOOK_SERIES_CREDIT_DTO),
  files: z.array(AUDIOBOOK_FILE_DTO),
  chapters: z.array(AUDIOBOOK_CHAPTER_DTO),
  /** The address that serves the book's cover (#410, #644); null when there is none. */
  coverUrl: z.string().nullable(),
  /** Where the cover is from (#410); null when there is none. */
  coverSource: AUDIOBOOK_COVER_SOURCE.nullable(),
});
export type AudiobookDetailDto = z.infer<typeof AUDIOBOOK_DETAIL_DTO>;

/** One author with their books (#411); the books page like the list. The
 * author's image answers with its address and, on the detail, where it is
 * from — 'manual' for one a hand set, which the page may offer to remove
 * (#826 review). */
export const AUDIOBOOK_AUTHOR_DETAIL_DTO = z.object({
  author: AUDIOBOOK_AUTHOR_DTO,
  books: z.array(AUDIOBOOK_LIST_BOOK_DTO),
  total: LIST_TOTAL,
  /** Where the author's image is from (#410); null when there is none. */
  coverSource: AUDIOBOOK_COVER_SOURCE.nullable(),
});
export type AudiobookAuthorDetailDto = z.infer<typeof AUDIOBOOK_AUTHOR_DETAIL_DTO>;

/** One narrator with the books they read (#411); the books page like the list. */
export const AUDIOBOOK_NARRATOR_DETAIL_DTO = z.object({
  narrator: AUDIOBOOK_NARRATOR_DTO,
  books: z.array(AUDIOBOOK_LIST_BOOK_DTO),
  total: LIST_TOTAL,
});
export type AudiobookNarratorDetailDto = z.infer<typeof AUDIOBOOK_NARRATOR_DETAIL_DTO>;

/** One series with its books (#411), in sequence order; the books page like the list. */
export const AUDIOBOOK_SERIES_DETAIL_DTO = z.object({
  series: AUDIOBOOK_SERIES_DTO,
  books: z.array(AUDIOBOOK_LIST_BOOK_DTO),
  total: LIST_TOTAL,
});
export type AudiobookSeriesDetailDto = z.infer<typeof AUDIOBOOK_SERIES_DETAIL_DTO>;

/**
 * The filter values the library page offers (#411): what the library
 * actually holds, distinct and ordered.
 */
export const AUDIOBOOK_FILTER_VALUES_DTO = z.object({
  genres: z.array(z.string()),
  tags: z.array(z.string()),
  languages: z.array(z.string()),
  publishers: z.array(z.string()),
  decades: z.array(z.number().int()),
});
export type AudiobookFilterValuesDto = z.infer<typeof AUDIOBOOK_FILTER_VALUES_DTO>;

/**
 * The audiobook scan (M24, issue #404). The scan groups the files a
 * library scan (#637/#661) recorded into books — one folder one book, the
 * folders below it its discs, the folders above it its author and series.
 * The trigger starts the library scans of the audiobook root folders; the
 * grouping follows each of them, on a queue of its own.
 */

/** Starts the audiobook scan: every audiobook root folder, or one by id. */
export const AUDIOBOOK_SCAN_REQUEST = z.strictObject({
  /** The root folder to scan; omitted scans every audiobook root folder. */
  rootFolderId: z.string().uuid().optional(),
});
export type AudiobookScanRequest = z.infer<typeof AUDIOBOOK_SCAN_REQUEST>;

/** The library scans the trigger started; the grouping follows each of them. */
export const AUDIOBOOK_SCAN_STARTED_RESPONSE = z.object({
  jobs: z.array(z.object({ rootFolderId: z.string(), jobId: z.string() })),
});
export type AudiobookScanStartedResponse = z.infer<typeof AUDIOBOOK_SCAN_STARTED_RESPONSE>;

/**
 * The metadata sources a scan folds into a book's fields (#405): each
 * source in turn overwrites what the sources before it said, so the last
 * source in the list wins — audiobookshelf's `metadataPrecedence` under
 * another name. `folder_names` is what the scan writes from the folder
 * and file names; `audio_tags` is the audio files' own tags; the rest are
 * the sidecar files beside them.
 */
export const AUDIOBOOK_METADATA_SOURCE = z.enum([
  'folder_names',
  'audio_tags',
  'nfo',
  'txt',
  'opf',
  'metadata_json',
]);
export type AudiobookMetadataSource = z.infer<typeof AUDIOBOOK_METADATA_SOURCE>;

/** The default order (#405): folder names, audio tags, then the sidecars. */
export const DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE: AudiobookMetadataSource[] = [
  'folder_names',
  'audio_tags',
  'nfo',
  'txt',
  'opf',
  'metadata_json',
];

/**
 * A precedence names every source exactly once: reordering the list is
 * the setting, and a list that drops or repeats a source would lose or
 * double that source's fields (#405). A damaged stored value falls back
 * to the default, the settings store's rule (#404).
 */
export const AUDIOBOOK_METADATA_PRECEDENCE = z
  .array(AUDIOBOOK_METADATA_SOURCE)
  .refine(
    (value) =>
      value.length === DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE.length &&
      new Set(value).size === value.length &&
      DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE.every((source) => value.includes(source)),
  );

/**
 * The Audible store regions the audiobook metadata provider (#407) looks
 * up in: ASINs are per-store — the same book carries a different ASIN in
 * each region — so the setting decides which catalog a lookup means. The
 * set audiobookshelf supports, under another name.
 */
export const AUDIOBOOK_METADATA_REGION = z.enum([
  'us',
  'ca',
  'uk',
  'au',
  'fr',
  'de',
  'jp',
  'it',
  'in',
  'es',
]);
export type AudiobookMetadataRegion = z.infer<typeof AUDIOBOOK_METADATA_REGION>;

/**
 * The audiobook settings (#404), in the generic settings table under
 * 'audiobooks.*' keys, the way the other module settings are stored.
 */
export const AUDIOBOOK_SETTINGS = z.object({
  /**
   * `Title - Subtitle` in a folder name is a subtitle. Off by default
   * (#404): a dash inside a title stays part of it until an admin turns
   * this on.
   */
  subtitleFromFolder: z.boolean(),
  /** The order the metadata sources fold in; the last one wins (#405). */
  metadataPrecedence: AUDIOBOOK_METADATA_PRECEDENCE,
  /** The store region the metadata provider (#407) looks ASINs up in. */
  metadataRegion: AUDIOBOOK_METADATA_REGION,
  /**
   * A book counts as played in its last 10 seconds (#417), and with this also
   * from that percentage on. Null, the default, is the 10 seconds alone.
   */
  playedFromPercent: z.number().int().min(50).max(100).nullable(),
});
export type AudiobookSettings = z.infer<typeof AUDIOBOOK_SETTINGS>;

/** The effective settings when no settings row exists yet (#404). */
export const DEFAULT_AUDIOBOOK_SETTINGS: AudiobookSettings = {
  subtitleFromFolder: false,
  metadataPrecedence: DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE,
  metadataRegion: 'us',
  playedFromPercent: null,
};

/** Settings edit request; omitted fields keep their stored value (#404). */
export const AUDIOBOOK_SETTINGS_REQUEST = z.object({
  subtitleFromFolder: z.boolean().optional(),
  metadataPrecedence: AUDIOBOOK_METADATA_PRECEDENCE.optional(),
  metadataRegion: AUDIOBOOK_METADATA_REGION.optional(),
  playedFromPercent: AUDIOBOOK_SETTINGS.shape.playedFromPercent.optional(),
});
export type AudiobookSettingsRequest = z.infer<typeof AUDIOBOOK_SETTINGS_REQUEST>;

/**
 * The online metadata provider (M24, issue #407): Audnexus answers the
 * search that finds the ASIN, over Audible's catalog on its side, and the
 * book, author and chapter data by ASIN. It is the only source. The
 * provider interface carries no Audible specifics, so another store source
 * can land behind it; every description arrives sanitized (#408's
 * sanitizer decodes the entity codes these sources carry, which is where
 * the named-entity handling #408 deferred was built).
 */

/** One credit — an author or a narrator — the provider names (#407). */
export const AUDIOBOOK_METADATA_CREDIT = z.object({
  /** Null when the source names no ASIN for the credit. */
  asin: z.string().nullable(),
  name: z.string(),
});
export type AudiobookMetadataCredit = z.infer<typeof AUDIOBOOK_METADATA_CREDIT>;

/** A series and the book's position in it (#407). */
export const AUDIOBOOK_METADATA_SERIES = z.object({
  name: z.string(),
  /**
   * The position as a plain number: the sources carry "Book 1" and
   * "2, Dramatized Adaptation", and a position that is not one number —
   * a compilation's "1-3" — is null, never guessed.
   */
  sequence: z.number().nullable(),
});
export type AudiobookMetadataSeries = z.infer<typeof AUDIOBOOK_METADATA_SERIES>;

/** One search hit: enough to pick a book, nothing more (#407). */
export const AUDIOBOOK_METADATA_SEARCH_HIT = z.object({
  asin: z.string(),
  title: z.string(),
  /** Empty when the source carries no author names — never invented. */
  authorNames: z.array(z.string()),
  coverImageUrl: z.string().nullable(),
  runtimeMinutes: z.number().nullable(),
  /** ISO-8601 as the source carries it; null when it says nothing. */
  releaseDate: z.string().nullable(),
});
export type AudiobookMetadataSearchHit = z.infer<typeof AUDIOBOOK_METADATA_SEARCH_HIT>;

/** A book by its ASIN (#407): what the matching (#409) fills a book with. */
export const AUDIOBOOK_BOOK_METADATA = z.object({
  asin: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  /** Sanitized plain text: the source's full blurb when it carries one. */
  description: z.string().nullable(),
  /** In credit order, as the source names them. */
  authors: z.array(AUDIOBOOK_METADATA_CREDIT),
  narrators: z.array(AUDIOBOOK_METADATA_CREDIT),
  publisher: z.string().nullable(),
  /** ISO-8601 as the source carries it; null when it says nothing. */
  releaseDate: z.string().nullable(),
  language: z.string().nullable(),
  isbn: z.string().nullable(),
  /** The source's genre categories; empty when it names none. */
  genres: z.array(z.string()),
  /** Everything else the source tags the book with, deduped (#407). */
  tags: z.array(z.string()),
  /** True "abridged", false "unabridged", null when the source says neither. */
  abridged: z.boolean().nullable(),
  explicit: z.boolean().nullable(),
  runtimeMinutes: z.number().nullable(),
  /** The primary series first, then the secondary; empty when the book is in none. */
  series: z.array(AUDIOBOOK_METADATA_SERIES),
  coverImageUrl: z.string().nullable(),
});
export type AudiobookBookMetadata = z.infer<typeof AUDIOBOOK_BOOK_METADATA>;

/** An author the search answers with, by name (#407); details follow the ASIN. */
export const AUDIOBOOK_AUTHOR_SEARCH_HIT = z.object({
  asin: z.string(),
  name: z.string(),
});
export type AudiobookAuthorSearchHit = z.infer<typeof AUDIOBOOK_AUTHOR_SEARCH_HIT>;

/** An author by ASIN (#407): the biography and the image. */
export const AUDIOBOOK_AUTHOR_METADATA = z.object({
  asin: z.string(),
  name: z.string(),
  /** Sanitized plain text; null when the source carries no biography. */
  biography: z.string().nullable(),
  imageUrl: z.string().nullable(),
});
export type AudiobookAuthorMetadata = z.infer<typeof AUDIOBOOK_AUTHOR_METADATA>;

/** One chapter of a book, at times relative to the whole book (#407). */
export const AUDIOBOOK_CHAPTER_METADATA = z.object({
  startMs: z.number(),
  /** Null when the source gives the chapter no length to end at. */
  endMs: z.number().nullable(),
  title: z.string().nullable(),
});
export type AudiobookChapterMetadata = z.infer<typeof AUDIOBOOK_CHAPTER_METADATA>;

/**
 * Audiobook covers and author images (M24, issue #410). A book's cover
 * comes from its folder, an image embedded in its audio, the provider, or
 * a person's hand — the hand on the cover routes under
 * /api/v1/audiobooks, which answer in the shapes below. The pictures
 * themselves are served by the artwork route (#644) under the
 * `audiobook` and `audiobookAuthor` kinds, to signed-in users.
 */

/**
 * The ASIN of a provider result, in the shape #407's routes guard: ten
 * characters of letters and digits. The client re-guards before any
 * request leaves.
 */
const AUDIOBOOK_COVER_ASIN = z.string().regex(/^[A-Za-z0-9]{10}$/);

/**
 * The state of one cover or author image: where it is from, and where to
 * get it. A null `url` says the title has no picture — the routes answer
 * it after a removal, and a fetch of what is not there.
 */
export const AUDIOBOOK_COVER_STATE_DTO = z.object({
  /** Where the picture is from; 'manual' for one a person set by hand. */
  source: AUDIOBOOK_COVER_SOURCE.nullable(),
  /** Changes with the picture; null when there is none. */
  version: z.string().nullable(),
  /** The address that serves it to signed-in users (#644); null when there is none. */
  url: z.string().nullable(),
});
export type AudiobookCoverState = z.infer<typeof AUDIOBOOK_COVER_STATE_DTO>;

/**
 * Picking a book's cover from the provider's results (#410). The ASIN
 * names the result the search answered with; without one a book falls back
 * to the ASIN it already carries. The region decides which catalog
 * answers — the setting's (#407) when the body does not name one.
 */
export const AUDIOBOOK_COVER_PICK_REQUEST = z.object({
  asin: AUDIOBOOK_COVER_ASIN.optional(),
  region: AUDIOBOOK_METADATA_REGION.optional(),
});
export type AudiobookCoverPickRequest = z.infer<typeof AUDIOBOOK_COVER_PICK_REQUEST>;

/**
 * Picking an author's image from the provider's results (#410): the ASIN
 * is required — an author row carries none of its own until the matching
 * (#409) stores one.
 */
export const AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST = z.object({
  asin: AUDIOBOOK_COVER_ASIN,
  region: AUDIOBOOK_METADATA_REGION.optional(),
});
export type AudiobookAuthorCoverPickRequest = z.infer<typeof AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST>;

/**
 * Setting a cover by an address on the open web (#410). The server checks
 * what the address resolves to — never an internal one, on the first
 * request or on a redirect — and the image it answers with.
 */
export const AUDIOBOOK_COVER_URL_REQUEST = z.object({
  url: z.string().trim().min(1).max(2048),
});
export type AudiobookCoverUrlRequest = z.infer<typeof AUDIOBOOK_COVER_URL_REQUEST>;

/**
 * The metadata editing API (M24, issue #408): correcting books by hand.
 * Every field an edit writes is locked on the book — scans and the
 * provider matching (#409) leave locked fields alone — and a lock can be
 * lifted again through the locks route. The edit routes answer in the
 * `AUDIOBOOK_*_DTO` shapes above; a description is sanitized on the way
 * in, so every reader gets safe text whatever the writer sent.
 */

/**
 * The fields a book can lock (#408). The names are the book's own fields
 * and the three credit lists plus the chapters and the files' play order —
 * exactly what the scan's grouping and the read step (#405) write, so a
 * locked field is one no scan can change. The service layer checks the
 * shape, the way the stored `locked_fields` column's comment says.
 */
export const AUDIOBOOK_LOCKABLE_FIELDS = z.enum([
  'title',
  'subtitle',
  'description',
  'publisher',
  'publishDate',
  'publishPrecision',
  'language',
  'asin',
  'isbn',
  'explicit',
  'abridged',
  'genres',
  'tags',
  'authors',
  'narrators',
  'series',
  'chapters',
  'playOrder',
]);
export type AudiobookLockableField = z.infer<typeof AUDIOBOOK_LOCKABLE_FIELDS>;

/**
 * A publish date as the providers report it (#596's convention): a real
 * calendar day at whatever precision the edit says it was reported at.
 * The date and its precision are one value — an edit carries both or
 * neither, the way the fold treats them (#405), and a cleared pair
 * clears both together (#408 review: a wrong date must be clearable).
 */
const AUDIOBOOK_EDIT_PUBLISH_DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    if (year === undefined || month === undefined || day === undefined) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    );
  });

const AUDIOBOOK_EDIT_PUBLISH_PRECISION = z.enum(['day', 'month', 'year']);

/**
 * The date and its precision are one value (#596, #408 review): an edit
 * names both or neither, and a null in one is a null in the other — a
 * date without its precision, or the other way round, is no date.
 */
function publishDatePair(value: {
  publishDate?: string | null;
  publishPrecision?: 'day' | 'month' | 'year' | null;
}): boolean {
  return (value.publishDate === undefined) === (value.publishPrecision === undefined);
}

function publishDatePairMatches(value: {
  publishDate?: string | null;
  publishPrecision?: 'day' | 'month' | 'year' | null;
}): boolean {
  return (value.publishDate === null) === (value.publishPrecision === null);
}

/**
 * A string an edit writes: trimmed, `min`–`max` characters, and without
 * the NUL — the byte sequence the Postgres text type rejects, which a
 * hand-written value can carry (#408 review: the store answered 500 for
 * one, and the answer must be a 400 at the gate, the way the list query
 * refuses one in `q`).
 */
function editText(minLength: number, maxLength: number) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .refine((value) => value.length >= minLength && !value.includes('\u0000'));
}

/** One series a book belongs to, at the sequence its owner gives it (#408). */
const AUDIOBOOK_SERIES_ENTRY = z.object({
  name: editText(1, 500),
  /** Null or absent: the book belongs to the series with no sequence. */
  sequence: editText(0, 100).nullable().optional(),
});

/**
 * The fields one edit can write (#408), each optional: a field the
 * request names is written and locked, a field it leaves out keeps its
 * stored value. Names carry no id: an author, narrator or series is found
 * or created by its exact name, the way the scan resolves them, so an
 * edit and a scan agree on who is who. A list is trimmed and deduped on
 * the way in; the credit order is the list's order, first is 1 (#404). An
 * empty text lands as null, so that matching (#409) sees the field as
 * empty rather than as one with nothing in it (#408 review).
 */
const AUDIOBOOK_EDIT_FIELDS = {
  title: editText(1, 500).optional(),
  subtitle: editText(0, 500).nullable().optional(),
  /** Sanitized on the way in (#408): providers and sidecars carry HTML. */
  description: z.string().nullable().optional(),
  publisher: editText(0, 500).nullable().optional(),
  publishDate: AUDIOBOOK_EDIT_PUBLISH_DATE.nullable().optional(),
  publishPrecision: AUDIOBOOK_EDIT_PUBLISH_PRECISION.nullable().optional(),
  language: editText(0, 100).nullable().optional(),
  /** Upper-cased on the way in, the way the `metadata.json` sidecar reads it (#405). */
  asin: editText(0, 32).nullable().optional(),
  isbn: editText(0, 32).nullable().optional(),
  explicit: z.boolean().optional(),
  abridged: z.boolean().optional(),
  genres: z.array(editText(1, 200)).max(100).optional(),
  tags: z.array(editText(1, 200)).max(100).optional(),
  /** In credit order, first is 1 (#404). */
  authors: z.array(editText(1, 500)).max(100).optional(),
  narrators: z.array(editText(1, 500)).max(100).optional(),
  series: z.array(AUDIOBOOK_SERIES_ENTRY).max(100).optional(),
};

/** Whether an edit or a batch names at least one field to write. */
function namesAField(value: Record<string, unknown>): boolean {
  return Object.values(value).some((field) => field !== undefined);
}

/**
 * Edit one book (#408): every field the request names is written and
 * locked; every field it leaves out keeps its stored value. The date and
 * its precision are one value — both or neither, null together clears
 * them both (#596, #408 review). An edit that names no field is a
 * mistake, not a no-op.
 */
export const AUDIOBOOK_EDIT_REQUEST = z
  .strictObject(AUDIOBOOK_EDIT_FIELDS)
  .refine(namesAField)
  .refine((value) => publishDatePair(value))
  .refine((value) => publishDatePairMatches(value));
export type AudiobookEditRequest = z.infer<typeof AUDIOBOOK_EDIT_REQUEST>;

/**
 * The lock set of one book (#408): PUT replaces the whole list, so an
 * empty list lifts every lock and a field absent from the request can be
 * locked without being edited. The edit routes lock what they write on
 * their own; this route is the hand on the rest.
 */
export const AUDIOBOOK_LOCKS_REQUEST = z.strictObject({
  lockedFields: z.array(AUDIOBOOK_LOCKABLE_FIELDS),
});
export type AudiobookLocksRequest = z.infer<typeof AUDIOBOOK_LOCKS_REQUEST>;

/**
 * How many books one batch edit may name (#408). The same cap the list
 * routes carry (LIST_PAGE_LIMIT_MAX): a batch is one transaction that
 * applies to every named book or to none, and the cap keeps that
 * transaction bounded.
 */
export const AUDIOBOOK_BATCH_EDIT_LIMIT = 200;

/**
 * Batch edit across many books (#408): `set` replaces the fields it names
 * on every book, `add` appends to the lists it names — genres and tags
 * join what is there without a repeat, credits join the book's credits
 * after the ones it has. Both are optional; a batch that names neither
 * changes nothing and is a mistake. Every field a book's batch touches is
 * locked on it, the way a single edit locks what it writes.
 */
export const AUDIOBOOK_BATCH_EDIT_REQUEST = z
  .strictObject({
    bookIds: z.array(z.string().uuid()).min(1).max(AUDIOBOOK_BATCH_EDIT_LIMIT),
    set: z.strictObject(AUDIOBOOK_EDIT_FIELDS).optional(),
    // The added values carry the same edits carry (#408 review's NUL
    // rule): the gate refuses the byte sequence the Postgres text type
    // rejects whatever the request writes it through, so an added value
    // never reaches the store with one in it.
    add: z
      .strictObject({
        genres: z.array(editText(1, 200)).max(100).optional(),
        tags: z.array(editText(1, 200)).max(100).optional(),
        authors: z.array(editText(1, 500)).max(100).optional(),
        narrators: z.array(editText(1, 500)).max(100).optional(),
        series: z.array(AUDIOBOOK_SERIES_ENTRY).max(100).optional(),
      })
      .optional(),
  })
  .refine((value) => namesAField(value.set ?? {}) || namesAField(value.add ?? {}))
  .refine((value) => value.set === undefined || publishDatePair(value.set))
  .refine((value) => value.set === undefined || publishDatePairMatches(value.set));
export type AudiobookBatchEditRequest = z.infer<typeof AUDIOBOOK_BATCH_EDIT_REQUEST>;

/**
 * Rename an author, narrator or series (#408). Renaming to a name that
 * already exists merges the two: every book link moves to the row that
 * keeps the name, and the row that gave its name up goes. `sortName`
 * absent keeps the stored one; null clears it (#408 review: the old
 * sort name stayed behind a null).
 */
export const AUDIOBOOK_RENAME_REQUEST = z.strictObject({
  name: editText(1, 500),
  sortName: editText(0, 500).nullable().optional(),
});
export type AudiobookRenameRequest = z.infer<typeof AUDIOBOOK_RENAME_REQUEST>;

/**
 * Rename a tag or a genre across the library (#408). Tags and genres are
 * free text on the books, not rows of their own, so the rename and the
 * removal run over every book that carries the value: renaming to a value
 * a book already carries merges the two there, without a repeat.
 */
export const AUDIOBOOK_TAG_RENAME_REQUEST = z.strictObject({
  from: editText(1, 200),
  to: editText(1, 200),
});
export type AudiobookTagRenameRequest = z.infer<typeof AUDIOBOOK_TAG_RENAME_REQUEST>;

/** Remove a tag or a genre from every book that carries it (#408). */
export const AUDIOBOOK_TAG_REMOVE_REQUEST = z.strictObject({
  value: editText(1, 200),
});
export type AudiobookTagRemoveRequest = z.infer<typeof AUDIOBOOK_TAG_REMOVE_REQUEST>;

/**
 * Correct a book's play order (#408): the book's audio files in the order
 * they should play, first is 1. The list must name every audio file of
 * the book exactly once — a partial order would leave the rest of the
 * book's files guessing. The correction locks the book's play order, so
 * the read step (#405) keeps it; a file that joins the book later joins
 * the end of the corrected order, and a file that leaves never renumbers
 * what is left.
 */
export const AUDIOBOOK_PLAY_ORDER_REQUEST = z.strictObject({
  libraryFileIds: z.array(z.string().uuid()).min(1).max(10_000),
});
export type AudiobookPlayOrderRequest = z.infer<typeof AUDIOBOOK_PLAY_ORDER_REQUEST>;

/**
 * How many books an operation wrote (#408): the batch edit and the
 * library-wide tag and genre operations answer in this shape. An
 * operation that matches nothing answers 0, not an error — a rename of a
 * value no book carries is a no-op, the same one a repeated request makes.
 */
export const AUDIOBOOK_COUNT_RESPONSE = z.object({ updated: z.number().int().min(0) });
export type AudiobookCountResponse = z.infer<typeof AUDIOBOOK_COUNT_RESPONSE>;

/**
 * Library statistics (M18, issue #260) — the data contracts behind the
 * Statistics page and the daily snapshot rollup. Every definition here was
 * settled in #510: "have" and "missing" use each module's file-state unit
 * (episodes for TV, movies, albums, books) with the page/wanted-sweep
 * predicates; sizes are grabbed release bytes only, failed grabs left out;
 * the daily row carries that UTC day's figures, never running totals and
 * never a second source of truth for current stats. Module ids are plain
 * text, like root_folders.module_id, so future modules slot in without
 * an enum change (#510).
 */

/** The unit a module's have/missing counts are expressed in (the page's cards). */
export const STATS_COUNT_UNIT = z.enum(['episodes', 'movies', 'albums', 'books']);
export type StatsCountUnit = z.infer<typeof STATS_COUNT_UNIT>;

/** The quality label for items no grade has landed on yet (#510). */
export const STATS_QUALITY_UNGRADED = 'ungraded';

const STATS_COUNT = z.number().int().nonnegative();

/** One bar of the added-per-month chart: a UTC calendar month and its titles. */
export const STATS_MONTH_COUNT_DTO = z.object({
  /** UTC calendar month, "YYYY-MM" — the month part is 01–12. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  count: STATS_COUNT,
});
export type StatsMonthCountDto = z.infer<typeof STATS_MONTH_COUNT_DTO>;

/** One bar of the release-decade chart: a decade and its titles. */
export const STATS_DECADE_COUNT_DTO = z.object({
  /** The decade's first year, e.g. 1980. */
  decade: z.number().int().refine((value) => value % 10 === 0),
  count: STATS_COUNT,
});
export type StatsDecadeCountDto = z.infer<typeof STATS_DECADE_COUNT_DTO>;

/** One bar of the quality chart: a graded slot label, or the ungraded group. */
export const STATS_QUALITY_COUNT_DTO = z.object({
  /** Display label of the quality slot ("1080p Web", "FLAC", "EPUB", …). */
  label: z.string(),
  count: STATS_COUNT,
});
export type StatsQualityCountDto = z.infer<typeof STATS_QUALITY_COUNT_DTO>;

/**
 * Import-pipeline figures for a window (#261): download_imports outcomes
 * plus the files they moved. Import rows with no module_id count only in
 * the cross-module totals (#510).
 */
export const STATS_IMPORTS_DTO = z.object({
  succeeded: STATS_COUNT,
  failed: STATS_COUNT,
  filesImported: STATS_COUNT,
  filesSkipped: STATS_COUNT,
});
export type StatsImportsDto = z.infer<typeof STATS_IMPORTS_DTO>;

/**
 * Grab pipeline figures for a window, per module and in total — the page's
 * "Grabs and imports" card and its grabbed-size caption. `grabbed` counts
 * every grab in the window; the result counts split it. `grabbedBytes`
 * leaves failed grabs and unknown sizes out, with `grabbedUnknownSize`
 * saying how many grabs had none (#510).
 */
export const STATS_PIPELINE_DTO = z.object({
  grabbed: STATS_COUNT,
  imported: STATS_COUNT,
  /** Sent to a download client, not stamped imported or failed yet. */
  downloading: STATS_COUNT,
  failed: STATS_COUNT,
  /** Bytes of grabbed releases, failed grabs and null sizes left out. */
  grabbedBytes: STATS_COUNT,
  grabbedUnknownSize: STATS_COUNT,
  imports: STATS_IMPORTS_DTO,
});
export type StatsPipelineDto = z.infer<typeof STATS_PIPELINE_DTO>;

/**
 * The stat set every module shares — the Statistics page draws the same
 * charts for every media type, so this is what both endpoints answer with
 * (the overview per module, /stats/:module as its base). The page sums the
 * per-module sets for its "All" view.
 */
export const STATS_MODULE_STATS_DTO = z.object({
  /** Module-registry id ('tv', 'movies', …); text so future modules slot in. */
  moduleId: z.string(),
  unit: STATS_COUNT_UNIT,
  have: STATS_COUNT,
  missing: STATS_COUNT,
  /**
   * have ÷ (have + missing), rounded down; null when there is nothing to
   * count, which #510's formula would divide by zero. Rounding down keeps
   * the figure below 100 while anything is missing: 100 means nothing is
   * missing.
   */
  percent: z.number().min(0).max(100).nullable(),
  /** Monitored units in the module's file-state unit (#261). */
  monitored: STATS_COUNT,
  /** Titles in the library: at least one file. */
  titles: STATS_COUNT,
  /** Rows with no provider id yet — the needs-identify state (#261). */
  unmatched: STATS_COUNT,
  /** Titles added per month, last 6 months including the current one, oldest first. */
  addedPerMonth: z.array(STATS_MONTH_COUNT_DTO),
  decades: z.array(STATS_DECADE_COUNT_DTO),
  /** Titles left out of `decades` because they carry no release year (#261). */
  titlesWithoutYear: STATS_COUNT,
  /** Quality distribution, including the ungraded group (#510). */
  quality: z.array(STATS_QUALITY_COUNT_DTO),
  pipeline: STATS_PIPELINE_DTO,
});
export type StatsModuleStatsDto = z.infer<typeof STATS_MODULE_STATS_DTO>;

/**
 * One row of the per-series completion list (#262). Uses the shared
 * have/missing definitions rather than TV_SERIES_STATS_DTO, whose withFile
 * counts specials and unaired episodes and whose ratio can pass 100% —
 * #510 rejected that for the same reason. Every series appears, the list
 * sorted by title; a series with nothing tracked answers 0/0.
 */
export const STATS_SERIES_COMPLETION_DTO = z.object({
  seriesId: z.string(),
  seriesTitle: z.string(),
  have: STATS_COUNT,
  missing: STATS_COUNT,
});
export type StatsSeriesCompletionDto = z.infer<typeof STATS_SERIES_COMPLETION_DTO>;

/** The TV module's own figures on top of the shared set (#262). */
export const STATS_TV_MODULE_DTO = STATS_MODULE_STATS_DTO.extend({
  series: STATS_COUNT,
  seasons: STATS_COUNT,
  episodes: STATS_COUNT,
  /** Monitored episodes with an air date in the next 7 days (#262). */
  episodesAiringInNext7Days: STATS_COUNT,
  perSeriesCompletion: z.array(STATS_SERIES_COMPLETION_DTO),
});
export type StatsTvModuleDto = z.infer<typeof STATS_TV_MODULE_DTO>;

/**
 * The MCP get_library_stats output for TV (#265): the module's stat set with
 * the per-series list paged, because a tool answer lands in the agent's
 * context whole. The page facts sit beside the list they describe: a bare
 * `total` among the module's own counts would read as one of them.
 */
export const MCP_STATS_TV_MODULE_RESPONSE = STATS_TV_MODULE_DTO.extend({
  perSeriesCompletion: z.object({
    items: z.array(STATS_SERIES_COMPLETION_DTO),
    ...MCP_PAGE_FIELDS,
  }),
});
export type McpStatsTvModuleResponse = z.infer<typeof MCP_STATS_TV_MODULE_RESPONSE>;

/** The movies module's own figures (#262); collections are Radarr parity. */
export const STATS_MOVIES_MODULE_DTO = STATS_MODULE_STATS_DTO.extend({
  movies: STATS_COUNT,
  collections: STATS_COUNT,
  monitoredCollections: STATS_COUNT,
});
export type StatsMoviesModuleDto = z.infer<typeof STATS_MOVIES_MODULE_DTO>;

/** The music module's own figures (#262); playtime is summed track duration. */
export const STATS_MUSIC_MODULE_DTO = STATS_MODULE_STATS_DTO.extend({
  artists: STATS_COUNT,
  albums: STATS_COUNT,
  tracks: STATS_COUNT,
  /** Total playtime in ms across music_tracks.duration_ms (#262). */
  playtimeMs: STATS_COUNT,
});
export type StatsMusicModuleDto = z.infer<typeof STATS_MUSIC_MODULE_DTO>;

/**
 * The books module's own figures (#262); formats ride the shared quality
 * set. `booksWithoutFiles` differs from the shared `missing`, which leaves
 * unmonitored books out.
 */
export const STATS_BOOKS_MODULE_DTO = STATS_MODULE_STATS_DTO.extend({
  authors: STATS_COUNT,
  books: STATS_COUNT,
  editions: STATS_COUNT,
  /** Books with no file-bearing edition, monitored or not (#262). */
  booksWithoutFiles: STATS_COUNT,
});
export type StatsBooksModuleDto = z.infer<typeof STATS_BOOKS_MODULE_DTO>;

/**
 * One library_stats_daily rollup row (#260, written by #263's job): the
 * module's state on a UTC day. The state counts use the module's file-state
 * unit per #510; the grabbed figures are that day's, not running totals.
 */
export const STATS_HISTORY_DAY_DTO = z.object({
  moduleId: z.string(),
  /** The UTC day the row rolls up, a real "YYYY-MM-DD" date. */
  day: z.iso.date(),
  titles: STATS_COUNT,
  total: STATS_COUNT,
  have: STATS_COUNT,
  missing: STATS_COUNT,
  monitored: STATS_COUNT,
  playtimeMs: STATS_COUNT,
  grabbedBytes: STATS_COUNT,
  grabbedUnknownSize: STATS_COUNT,
  titlesAdded: STATS_COUNT,
});
export type StatsHistoryDayDto = z.infer<typeof STATS_HISTORY_DAY_DTO>;

/**
 * History response (#263): chart data oldest-day-first, one row per module
 * per day. The page sums rows across modules for "All" and drops days
 * without a row instead of sending zeros.
 */
export const STATS_HISTORY_RESPONSE_DTO = z.object({
  /**
   * The first recorded day — since when Mediarr counts. Null until the
   * first snapshot has recorded one (#263).
   */
  firstDay: z.iso.date().nullable(),
  rows: z.array(STATS_HISTORY_DAY_DTO),
});
export type StatsHistoryResponseDto = z.infer<typeof STATS_HISTORY_RESPONSE_DTO>;

/**
 * Overview response (#261): one shared set per visible module — hidden
 * modules drop out here, the one server-side exception to presentational
 * hiding (#510) — plus cross-module pipeline totals that include import
 * rows with no module_id.
 */
export const STATS_OVERVIEW_RESPONSE_DTO = z.object({
  modules: z.array(STATS_MODULE_STATS_DTO),
  totals: STATS_PIPELINE_DTO,
});
export type StatsOverviewResponseDto = z.infer<typeof STATS_OVERVIEW_RESPONSE_DTO>;

/**
 * System statistics (M19, issue #266) — the data contracts behind
 * `GET /api/v1/stats/system`, the admin-only system stats: what the
 * infrastructure Mediarr runs on looks like right now, collected in-app
 * with zero new privileges (SQL catalog queries, Redis INFO, BullMQ job
 * counts, in-process metrics, the server container's own cgroup files).
 * Table names, endpoint usage and infrastructure details are admin
 * information, unlike the library stats above — user content.
 *
 * The shape is additive-only by design: the env-gated Docker tier (#267)
 * adds a per-container section, the sampling tier (#515) turns the
 * in-memory traffic aggregates into history, and #514 adds per-job-name
 * queue outcomes — each a new field or section, never a rework of these.
 */

/** One table's stored size among the largest tables (#266). */
export const SYSTEM_TABLE_SIZE_DTO = z.object({
  /** Schema-qualified table name, e.g. "public.library_files". */
  table: z.string(),
  /** The table's total stored size: the table, its indexes and its toast. */
  sizeBytes: STATS_COUNT,
});
export type SystemTableSizeDto = z.infer<typeof SYSTEM_TABLE_SIZE_DTO>;

/**
 * The Postgres section (#266): the current database's size and activity,
 * from `pg_database_size` and `pg_stat_database` — catalog queries only,
 * no new privileges.
 */
export const SYSTEM_POSTGRES_STATS_DTO = z.object({
  /** The whole current database, toast tables and WAL-less catalogs included. */
  databaseSizeBytes: STATS_COUNT,
  /** The largest user tables, biggest first — capped by the endpoint. */
  topTables: z.array(SYSTEM_TABLE_SIZE_DTO),
  /** Backends connected to the current database (`numbackends`, active + idle). */
  connections: STATS_COUNT,
  /**
   * `blks_hit / (blks_hit + blks_read)`, rounded to four decimals; null
   * while the database has had no block accesses at all.
   */
  cacheHitRatio: z.number().min(0).max(1).nullable(),
});
export type SystemPostgresStatsDto = z.infer<typeof SYSTEM_POSTGRES_STATS_DTO>;

/**
 * The Redis section (#266): one `INFO` reading. The keyspace counters are
 * cumulative since the server started; `opsPerSecond` is the instantaneous
 * rate Redis reports — the live gauge, not a history (#515 owns history).
 */
export const SYSTEM_REDIS_STATS_DTO = z.object({
  usedMemoryBytes: STATS_COUNT,
  connectedClients: STATS_COUNT,
  keyspaceHits: STATS_COUNT,
  keyspaceMisses: STATS_COUNT,
  opsPerSecond: STATS_COUNT,
});
export type SystemRedisStatsDto = z.infer<typeof SYSTEM_REDIS_STATS_DTO>;

/**
 * One job's slice of the queue section (#514): its live state and its
 * recorded outcomes. The counters come from the worker's own events —
 * BullMQ's `getJobCounts` counts by state for the whole queue, and the
 * jobs' `removeOnComplete`/`removeOnFail` (#289) keep its completed and
 * failed counts at or near zero however many jobs run.
 */
export const SYSTEM_JOB_STATS_DTO = z.object({
  jobName: z.string(),
  /** This job's jobs in each live state right now, grouped by name (#514). */
  waiting: STATS_COUNT,
  active: STATS_COUNT,
  delayed: STATS_COUNT,
  /** Cumulative recorded completions (#514). */
  completed: STATS_COUNT,
  /** Cumulative recorded final failures — retried attempts are not (#514). */
  failed: STATS_COUNT,
  /** Full ISO-8601 timestamp of the last recorded outcome. */
  lastRunAt: z.string().nullable(),
  lastOutcome: z.enum(['completed', 'failed']).nullable(),
  lastDurationMs: z.number().nonnegative().nullable(),
  /**
   * The static error code of the last failure (#288's extraction), never a
   * raw message. Null when the last outcome was a completion or the
   * failure carried no static code.
   */
  lastErrorCode: z.string().nullable(),
});
export type SystemJobStatsDto = z.infer<typeof SYSTEM_JOB_STATS_DTO>;

/**
 * The queue section (#266): whole-queue job counts by state from BullMQ's
 * `getJobCounts`, added up over the shared queue and the one for scans (#637), plus the per-job-name breakdown (#514). The whole-queue
 * totals keep answering the three live states — the completed and failed
 * outcomes are the per-job records #514 adds, because the jobs'
 * `removeOnComplete`/`removeOnFail` (#289) keep the queue's own outcome
 * counts at or near zero however many jobs run.
 */
export const SYSTEM_QUEUE_STATS_DTO = z.object({
  waiting: STATS_COUNT,
  active: STATS_COUNT,
  delayed: STATS_COUNT,
  /**
   * One entry per `JOB_NAMES` member, including jobs that have not run yet
   * (#514). The live counts group the queue's current jobs by name; a job
   * enqueued under a name outside `JOB_NAMES` stays out of the breakdown —
   * the whole-queue counts above include it.
   */
  jobs: z.array(SYSTEM_JOB_STATS_DTO),
});
export type SystemQueueStatsDto = z.infer<typeof SYSTEM_QUEUE_STATS_DTO>;

/**
 * Latency percentiles over the API-traffic sample ring (#266): nearest-rank
 * over the most recent samples kept in memory, milliseconds. The aggregates
 * are in-process until #515 keeps their history in Redis.
 */
export const SYSTEM_API_LATENCY_DTO = z.object({
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  p99Ms: z.number().nonnegative(),
});
export type SystemApiLatencyDto = z.infer<typeof SYSTEM_API_LATENCY_DTO>;

/**
 * One endpoint's traffic (#266). `endpoint` is the method plus the full
 * route pattern with its mount prefix — "GET /api/v1/stats/system" — so
 * parameterized routes aggregate under one label instead of per value.
 * `errors` counts 5xx responses: 4xx is client behavior, not server health.
 */
export const SYSTEM_API_ENDPOINT_TRAFFIC_DTO = z.object({
  endpoint: z.string(),
  requests: STATS_COUNT,
  errors: STATS_COUNT,
});
export type SystemApiEndpointTrafficDto = z.infer<typeof SYSTEM_API_ENDPOINT_TRAFFIC_DTO>;

/**
 * The API-traffic section (#266): what the request-logging middleware has
 * seen since the process started. `requestsPerMinute` counts the samples
 * still kept in the ring (the most recent ones — a bounded memory, not a
 * history); `errorRate` is the cumulative 5xx share and null until the
 * first request. The health endpoint stays out, the same as pino-http's
 * access log.
 */
export const SYSTEM_API_TRAFFIC_DTO = z.object({
  requestsPerMinute: STATS_COUNT,
  totalRequests: STATS_COUNT,
  errorRate: z.number().min(0).max(1).nullable(),
  latency: SYSTEM_API_LATENCY_DTO,
  /** The busiest endpoints, most-requested first, capped by the endpoint. */
  topEndpoints: z.array(SYSTEM_API_ENDPOINT_TRAFFIC_DTO),
});
export type SystemApiTrafficDto = z.infer<typeof SYSTEM_API_TRAFFIC_DTO>;

/** The server process's own memory (#266), from `process.memoryUsage()`. */
export const SYSTEM_SERVER_PROCESS_DTO = z.object({
  rssBytes: STATS_COUNT,
  heapUsedBytes: STATS_COUNT,
  heapTotalBytes: STATS_COUNT,
});
export type SystemServerProcessDto = z.infer<typeof SYSTEM_SERVER_PROCESS_DTO>;

/**
 * The server container's own cgroup stats (#266) — self-only by design: a
 * container can never see its neighbours'. Every figure is null when the
 * cgroup file is absent or unreadable (a dev run outside a container), and
 * a memory limit is null while the container runs unlimited.
 */
export const SYSTEM_SERVER_CGROUP_DTO = z.object({
  /**
   * Cgroup memory usage minus the inactive file cache — the reclaimable
   * page cache — the way `docker stats` computes it, so the two agree
   * (#515). Null like every other figure when the cgroup is unreadable.
   */
  memoryCurrentBytes: z.number().int().nonnegative().nullable(),
  /** Null while unlimited ("max" in cgroup v2, the kernel sentinel in v1). */
  memoryLimitBytes: z.number().int().nonnegative().nullable(),
  /** CPU time used since the container started; null when unreadable. */
  cpuUsageMs: z.number().nonnegative().nullable(),
  /** Time the container's cgroup was CPU-throttled; null when unreadable. */
  cpuThrottledMs: z.number().nonnegative().nullable(),
});
export type SystemServerCgroupDto = z.infer<typeof SYSTEM_SERVER_CGROUP_DTO>;

/** The server itself (#266): the process and its own container. */
export const SYSTEM_SERVER_STATS_DTO = z.object({
  process: SYSTEM_SERVER_PROCESS_DTO,
  cgroup: SYSTEM_SERVER_CGROUP_DTO,
});
export type SystemServerStatsDto = z.infer<typeof SYSTEM_SERVER_STATS_DTO>;

/**
 * Why a root folder could not be measured (#513). The codes are the root
 * folder states (#604) minus the two that mean the folder is reachable —
 * one vocabulary for one problem, so the storage section and the root
 * folder list never answer differently for the same folder — and they are
 * static: the wire never carries an errno or a filesystem message. Each one
 * degrades a single folder: the storage section answers with the folders it
 * measured plus these, and never fails the reading over one of them.
 * `unresponsive` is the filesystem gate's timeout, not an errno; `unknown`
 * means no thread was left to check the folder at all.
 */
export const STORAGE_FOLDER_REASON = ROOT_FOLDER_STATE.exclude(['writable', 'read_only']);
export type StorageFolderReason = z.infer<typeof STORAGE_FOLDER_REASON>;

/** A configured root folder as the storage section lists it (#513). */
export const SYSTEM_STORAGE_ROOT_FOLDER_DTO = z.object({
  path: z.string(),
  moduleId: ROOT_FOLDER_MODULE,
});
export type SystemStorageRootFolderDto = z.infer<typeof SYSTEM_STORAGE_ROOT_FOLDER_DTO>;

/**
 * One filesystem the root folders live on (#513): whole-filesystem figures,
 * `df`'s own arithmetic, because folders sharing a device share one entry —
 * one disk with four media folders is counted once. `availableBytes` is the
 * space the server's user can still write (`bavail`, not `bfree`), which is
 * what makes the totals agree with `df` inside the container.
 */
export const SYSTEM_STORAGE_FILESYSTEM_DTO = z.object({
  totalBytes: STATS_COUNT,
  usedBytes: STATS_COUNT,
  availableBytes: STATS_COUNT,
  rootFolders: z.array(SYSTEM_STORAGE_ROOT_FOLDER_DTO),
});
export type SystemStorageFilesystemDto = z.infer<typeof SYSTEM_STORAGE_FILESYSTEM_DTO>;

/** A root folder the collector could not measure, with its static reason (#513). */
export const SYSTEM_STORAGE_UNAVAILABLE_DTO = SYSTEM_STORAGE_ROOT_FOLDER_DTO.extend({
  reason: STORAGE_FOLDER_REASON,
});
export type SystemStorageUnavailableDto = z.infer<typeof SYSTEM_STORAGE_UNAVAILABLE_DTO>;

/**
 * The storage section (#513): the disk space behind the configured root
 * folders, measured with statfs over each path — the Docker tier's volume
 * figures (#267) never see bind-mounted media, which is where most installs
 * keep their largest filesystem. A folder that cannot be measured rides in
 * `unavailable` with a reason code instead of failing the reading.
 */
export const SYSTEM_STORAGE_DTO = z.object({
  filesystems: z.array(SYSTEM_STORAGE_FILESYSTEM_DTO),
  unavailable: z.array(SYSTEM_STORAGE_UNAVAILABLE_DTO),
});
export type SystemStorageDto = z.infer<typeof SYSTEM_STORAGE_DTO>;

/**
 * System stats response (#266): one section per in-app collector, read at
 * request time — nothing here is cached or sampled beyond the traffic
 * middleware's own ring. Version and uptime stay on `/health`. New sections
 * arrive additively; storage (#513) is the second.
 */
export const SYSTEM_STATS_RESPONSE_DTO = z.object({
  postgres: SYSTEM_POSTGRES_STATS_DTO,
  redis: SYSTEM_REDIS_STATS_DTO,
  queue: SYSTEM_QUEUE_STATS_DTO,
  apiTraffic: SYSTEM_API_TRAFFIC_DTO,
  server: SYSTEM_SERVER_STATS_DTO,
  storage: SYSTEM_STORAGE_DTO,
});
export type SystemStatsResponseDto = z.infer<typeof SYSTEM_STATS_RESPONSE_DTO>;

/**
 * What triggered a backup (#570): the schedule, or an admin's create
 * request. Retention counts and removes 'scheduled' backups only — a
 * manual backup, a dump copied back from another machine for a restore
 * (#569), and every manifest written before #570 carry no 'scheduled'
 * origin and are never removed by the schedule.
 */
export const BACKUP_ORIGIN = z.enum(['manual', 'scheduled']);
export type BackupOrigin = z.infer<typeof BACKUP_ORIGIN>;

/**
 * One backup as the admin API lists and downloads it (#568). A finished
 * run carries its manifest: version stamps and the time it completed. A
 * dump whose manifest is missing — a backup copied back from another
 * machine for a restore (#569) — is listed too, by its file alone: the
 * size and the file's own time, with the versions unknown (null).
 */
export const BACKUP_DTO = z.object({
  name: z.string(),
  /** Full ISO-8601 timestamp of the completed backup; a manifest-less dump
   * carries its file's modification time instead. */
  createdAt: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  mediarrVersion: z.string().nullable(),
  /** Count of applied database migrations at backup time. */
  schemaVersion: z.number().int().nonnegative().nullable(),
  postgresVersion: z.string().nullable(),
  /** What triggered the backup (#570); absent on manifests written before
   * #570 and on dumps listed by their file alone. */
  origin: BACKUP_ORIGIN.optional(),
});
export type BackupDto = z.infer<typeof BACKUP_DTO>;

/**
 * A backup's version next to the running one (#571); unknown without a
 * manifest. The restore command refuses only 'newer', which has a newer
 * database schema; 'newer_compatible' is a newer release with the same schema.
 */
export const BACKUP_VERSION_MATCH = z.enum([
  'same',
  'older',
  'newer',
  'newer_compatible',
  'unknown',
]);
export type BackupVersionMatch = z.infer<typeof BACKUP_VERSION_MATCH>;

/** One backup in the list of the admin API. */
export const BACKUP_LIST_ITEM_DTO = BACKUP_DTO.extend({ versionMatch: BACKUP_VERSION_MATCH });
export type BackupListItemDto = z.infer<typeof BACKUP_LIST_ITEM_DTO>;

/**
 * What a backup contains — and the one thing it cannot (#568): the dump
 * carries password hashes and CREDENTIAL_KEY-encrypted credentials, but
 * never the key itself. The API states this so the settings section
 * (#571) warns from the server's own words instead of copying them.
 */
export const BACKUP_INFO_DTO = z.object({
  credentialKeyIncluded: z.literal(false),
  note: z.string(),
});
export type BackupInfoDto = z.infer<typeof BACKUP_INFO_DTO>;

/**
 * The outcome of the last backup attempt (#568), stored in the settings
 * table: the create request answers 202 before the dump runs, so the
 * result has to outlive the job — a full disk, a failed dump or a version
 * mismatch must stay visible. #570 and #571 read it from there.
 */
export const BACKUP_LAST_RESULT_DTO = z.object({
  /** Full ISO-8601 timestamp of when the attempt ended. */
  at: z.string(),
  ok: z.boolean(),
  /** The static failure code; null when the attempt succeeded. */
  code: z.string().nullable(),
  /** What triggered the attempt (#570), so the settings section can say a
   * SCHEDULED backup failed; absent on results recorded before #570. */
  origin: BACKUP_ORIGIN.optional(),
});
export type BackupLastResultDto = z.infer<typeof BACKUP_LAST_RESULT_DTO>;

/**
 * Backup health as the admin API reports it (#568, #571): whether a dump is
 * running now, the last finished attempt, and static warnings about the
 * backup directory itself — a directory baked into the image loses its
 * backups at the next upgrade, and nothing else in Mediarr would say so.
 */
export const BACKUP_STATUS_DTO = z.object({
  running: z.boolean(),
  /** One was asked for and has not ended: it waits for a free worker, or runs. */
  queued: z.boolean(),
  /** The last finished attempt; null when none ran or its record is unreadable. */
  lastResult: BACKUP_LAST_RESULT_DTO.nullable(),
  /** Static warning codes, e.g. backup_dir_not_mounted. */
  warnings: z.array(z.string()),
  /** The time zone that the schedule's time is in, e.g. 'UTC'. */
  timeZone: z.string(),
});
export type BackupStatusDto = z.infer<typeof BACKUP_STATUS_DTO>;

/** 'HH:MM' on a 24-hour clock — the time of day a scheduled backup runs. */
export const BACKUP_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const BACKUP_FREQUENCY = z.enum(['daily', 'weekly']);
export type BackupFrequency = z.infer<typeof BACKUP_FREQUENCY>;

/**
 * The scheduled-backup settings (#570), stored under 'backups.schedule' in
 * the settings table. Off by default — a schedule is an explicit choice.
 */
export const BACKUP_SCHEDULE_DTO = z.object({
  enabled: z.boolean(),
  frequency: BACKUP_FREQUENCY,
  /** The time of day in the SERVER's timezone — the container's timezone,
   * UTC unless the deployment sets TZ. Documented in
   * docs/operations/backups.md; the scheduler and the catch-up check both
   * read the clock this way. */
  time: z.string().regex(BACKUP_TIME_PATTERN),
  /** 0 = Sunday … 6 = Saturday, cron numbering; only read when frequency
   * is 'weekly'. */
  dayOfWeek: z.number().int().min(0).max(6),
  /** How many SCHEDULED backups to keep (#570): after a successful backup
   * the oldest beyond this count are removed. Manual backups are never
   * counted and never removed. */
  keep: z.number().int().min(1),
});
export type BackupSchedule = z.infer<typeof BACKUP_SCHEDULE_DTO>;

/** The effective schedule when no settings row exists yet (#570): off. */
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = {
  enabled: false,
  frequency: 'daily',
  time: '03:00',
  dayOfWeek: 0,
  keep: 7,
};

/** Settings edit request; omitted fields keep their stored value (#570,
 * the download-import settings' posture). */
export const BACKUP_SCHEDULE_REQUEST = z.object({
  enabled: z.boolean().optional(),
  frequency: BACKUP_FREQUENCY.optional(),
  time: z.string().regex(BACKUP_TIME_PATTERN).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  keep: z.number().int().min(1).optional(),
});
export type BackupScheduleRequest = z.infer<typeof BACKUP_SCHEDULE_REQUEST>;

/** What a title on Home is; decides its shape and where it leads (#587). */
export const HOME_TITLE_KIND = z.enum(['series', 'movie', 'album', 'book']);
export type HomeTitleKind = z.infer<typeof HOME_TITLE_KIND>;

/** One tile in a Home row (#587). */
export const HOME_TITLE_DTO = z.object({
  kind: HOME_TITLE_KIND,
  id: z.string(),
  /** Series and movies only; null until the title is matched. */
  tmdbId: z.number().int().nullable(),
  title: z.string(),
  /** First aired, released or published; null when unknown. */
  year: z.number().nullable(),
  /** The artist of an album or the author of a book; null for TV and movies. */
  creator: z.string().nullable(),
  /** In the shape of the kind: a wide backdrop, or an album or book cover. */
  artworkUrl: z.string().nullable(),
  /** Series and movies only: stands in when there is no backdrop. */
  posterUrl: z.string().nullable(),
});
export type HomeTitleDto = z.infer<typeof HOME_TITLE_DTO>;

/** One tile in the search results (#588); like Home's, plus artists and authors. */
export const SEARCH_TITLE_DTO = HOME_TITLE_DTO.extend({ kind: LIBRARY_SEARCH_HIT.shape.type });
export type SearchTitleDto = z.infer<typeof SEARCH_TITLE_DTO>;

/**
 * The titles in the library that match a search (#588), in one list: exact
 * matches first, then the ones that start with the text, then the rest.
 * Hidden modules (#166) are left out.
 */
export const SEARCH_RESPONSE_DTO = z.object({
  results: z.array(SEARCH_TITLE_DTO),
  /** True when there were more matches than an answer holds. */
  truncated: z.boolean(),
});
export type SearchResponseDto = z.infer<typeof SEARCH_RESPONSE_DTO>;

/**
 * Playing a title (M22, issue #606). Containers and codecs go by ffmpeg's
 * names, except that WebM is told apart from Matroska: browsers play the one
 * and mostly not the other.
 */
export const PLAYBACK_CONTAINER = z.enum([
  'mp4',
  'webm',
  'matroska',
  'mpegts',
  'ogg',
  'mp3',
  'flac',
  'wav',
  'aac',
]);
export type PlaybackContainer = z.infer<typeof PLAYBACK_CONTAINER>;

const PLAYBACK_CODEC = z.string().min(1).max(50);

/** What a browser can play in one container. */
export const PLAYBACK_FORMAT = z.object({
  container: PLAYBACK_CONTAINER,
  /** Such as `h264` with 8 bits and `hevc` with 10. */
  video: z
    .array(z.object({ codec: PLAYBACK_CODEC, maxBitDepth: z.number().int().min(8).max(16) }))
    .max(30),
  audio: z.array(PLAYBACK_CODEC).max(50),
});
export type PlaybackFormat = z.infer<typeof PLAYBACK_FORMAT>;

/** A picture height such as 1080, in the sense of "1080p". */
const PLAYBACK_HEIGHT = z.number().int().min(1).max(10_000);

/** The lower qualities to choose from (issue #609). */
export const PLAYBACK_HEIGHTS = [1080, 720, 480] as const;

/**
 * Converting a larger picture without a graphics card is slower than playing
 * it on most servers, so it takes a user who asks for it.
 */
export const DEFAULT_CONVERTED_HEIGHT = 1080;

export const PLAYBACK_TITLE_TYPE = z.enum(['episode', 'movie', 'track', 'audiobook']);
export type PlaybackTitleType = z.infer<typeof PLAYBACK_TITLE_TYPE>;

/** POST /playback/sessions */
export const PLAYBACK_START_REQUEST = z.object({
  title: z.object({ type: PLAYBACK_TITLE_TYPE, id: z.string().uuid() }),
  /** What the browser can play as it is. */
  formats: z.array(PLAYBACK_FORMAT).max(PLAYBACK_CONTAINER.options.length),
  /**
   * What it can play of a stream in segments (HLS with MP4 segments, issue
   * #609). Without it, a file that does not play as it is, is refused.
   */
  segments: PLAYBACK_FORMAT.omit({ container: true }).nullish(),
  /** The highest picture wanted; without it, the best that makes sense. */
  maxHeight: PLAYBACK_HEIGHT.nullish(),
  /**
   * Where to begin. Counts for a stream in segments; a file has every place. In
   * an audiobook it is a place in the whole book and says which of its files to
   * play (issue #418); without it, the book goes on where the user stopped.
   */
  positionMs: z.number().int().min(0).max(2_147_483_647).nullish(),
  /**
   * For an audiobook, in place of `positionMs`: one of its `parts`, and where to
   * begin in that file. This is how to go on with the next one, which may not say
   * its length and then has no place of its own in the book.
   */
  part: z
    .object({
      id: z.string().uuid(),
      positionMs: z.number().int().min(0).max(2_147_483_647).default(0),
    })
    .nullish(),
  /** The session that this one takes the place of. It ends first. */
  replaces: z.string().uuid().nullish(),
  /**
   * The `index` of an audio track and the `id` of subtitles (issue #611). Null
   * for no subtitles. Without them, the server goes by what the user chose for
   * the titles before.
   */
  audio: z.number().int().min(0).optional(),
  subtitles: z.string().max(100).nullable().optional(),
  /**
   * The `fileId` of the session that they were picked in. In any other file,
   * the same number may be another language, so they do not count there.
   */
  fileId: z.string().max(100).optional(),
});
export type PlaybackStartRequest = z.infer<typeof PLAYBACK_START_REQUEST>;

const PLAYBACK_TRACK = z.object({
  /** A language tag such as `en` or `pt-BR`; null when unknown. */
  language: z.string().nullable(),
  name: z.string().nullable(),
  default: z.boolean(),
  commentary: z.boolean(),
});

export const PLAYBACK_SESSION_DTO = z.object({
  id: z.string().uuid(),
  /** Another one when the title got another file, or this one was changed. */
  fileId: z.string(),
  /**
   * For the `src` of a player, while the session lives: the file, which answers
   * range requests, or an HLS playlist when `conversion` is not null.
   */
  streamUrl: z.string(),
  contentType: z.string(),
  /** Null when the file plays as it is. */
  conversion: z
    .object({
      /** Where in the title the stream begins: at or shortly before `positionMs`. */
      startMs: z.number().int().min(0),
      /** What is converted, and not only packed anew. */
      picture: z.boolean(),
      sound: z.boolean(),
    })
    .nullable(),
  quality: z.object({
    /** For `maxHeight`, the best first. Null is the picture as it is in the file. */
    options: z.array(PLAYBACK_HEIGHT.nullable()),
    /** One of them. */
    current: PLAYBACK_HEIGHT.nullable(),
  }),
  durationMs: z.number().int().nullable(),
  /** How often to call keep-alive, also while paused; a session without it ends. */
  keepAliveSeconds: z.number().int(),
  /** Of the file. Null for one that no browser plays, such as AVI. */
  container: PLAYBACK_CONTAINER.nullable(),
  video: z
    .object({
      codec: z.string().nullable(),
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      hdr: z.enum(['hdr10', 'hlg', 'dolby_vision']).nullable(),
    })
    .nullable(),
  /** Those that can be played. */
  audio: z.array(
    PLAYBACK_TRACK.extend({
      /** The number of the track in the file. */
      index: z.number().int(),
      codec: z.string().nullable(),
      channels: z.number().int().nullable(),
      audioDescription: z.boolean(),
    }),
  ),
  /** Those in the file and those in files next to it, if they can be shown. */
  subtitles: z.array(
    PLAYBACK_TRACK.extend({
      id: z.string(),
      /** Only for what is said in another language than that of the audio. */
      forced: z.boolean(),
      hearingImpaired: z.boolean(),
      /**
       * Pictures instead of text. The server draws them into the video, so
       * showing or hiding them takes a new session.
       */
      isPicture: z.boolean(),
    }),
  ),
  /** What plays now. */
  selection: z.object({
    audio: z.number().int().nullable(),
    subtitles: z.string().nullable(),
    /** Shown as long as `subtitles` is null; they go with the audio. */
    forcedSubtitles: z.string().nullable(),
  }),
  /**
   * Only for an audiobook (issue #418), which can have several files. A session
   * plays one of them, and all of the above is about that one, also the times.
   * The times in here are in the whole book, as progress and bookmarks have them.
   */
  audiobook: z
    .object({
      /** Null while the length of a file is unknown. */
      durationMs: z.number().int().nullable(),
      /** Where to begin: what was asked for, or else where the user stopped. */
      positionMs: z.number().int().min(0),
      /** The one of `parts` that this session plays. */
      part: z.number().int().min(0),
      /**
       * The files in the order they play. When one ends, go on with the next that
       * is `playable`, by its `id` in `part` of the request. Without any, the book
       * is over.
       */
      parts: z.array(
        z.object({
          id: z.string(),
          startMs: z.number().int().min(0),
          /**
           * Null for a file that does not say it or cannot be read. It takes up no
           * time in the book, so progress in it can only be saved as its `startMs`.
           */
          durationMs: z.number().int().nullable(),
          /** False for a damaged file, and for one that the last scan did not find. */
          playable: z.boolean(),
        }),
      ),
      /** Independent of the files: one can hold many, or a part of one. */
      chapters: z.array(
        z.object({ title: z.string().nullable(), startMs: z.number().int(), endMs: z.number().int() }),
      ),
    })
    .nullable(),
});
export type PlaybackSessionDto = z.infer<typeof PLAYBACK_SESSION_DTO>;

/** GET /playback/sessions/:id/subtitles/:subtitlesId?fromMs=, for those that are text. */
export const PLAYBACK_CUES_QUERY = z.object({
  fromMs: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
});
export const PLAYBACK_CUES_DTO = z.object({
  /** In the title's time, sorted by when they start. */
  cues: z.array(
    z.object({
      startMs: z.number().int(),
      endMs: z.number().int(),
      /** Plain text with line breaks: never to be read as markup. */
      text: z.string(),
    }),
  ),
  /** Where to ask for more; null when these are all up to the end. */
  untilMs: z.number().int().nullable(),
});
export type PlaybackCuesDto = z.infer<typeof PLAYBACK_CUES_DTO>;
export type PlaybackCue = PlaybackCuesDto['cues'][number];

const PLAYBACK_LANGUAGE = z
  .string()
  .regex(/^[A-Za-z0-9-]{2,35}$/)
  .nullable();

/**
 * PUT /playback/preferences: what the signed-in user wants to hear and read in
 * the titles to come (issue #611). What is left out stays as it was.
 */
export const PLAYBACK_PREFERENCES = z.object({
  audio: z.object({ language: PLAYBACK_LANGUAGE, audioDescription: z.boolean() }).optional(),
  /** Null for none. */
  subtitles: z
    .object({ language: PLAYBACK_LANGUAGE, forced: z.boolean(), hearingImpaired: z.boolean() })
    .nullable()
    .optional(),
});
export type PlaybackPreferences = z.infer<typeof PLAYBACK_PREFERENCES>;

/**
 * What converts pictures (issues #610 and #627): the processor alone, or a graphics
 * card. `vaapi` is for AMD and older Intel chips, `quick_sync` for newer Intel ones.
 */
export const CONVERSION_HARDWARE = z.enum(['none', 'nvidia', 'quick_sync', 'vaapi']);
export type ConversionHardware = z.infer<typeof CONVERSION_HARDWARE>;

/** GET and PUT /playback/settings, for admins: limits on converting (issue #609). */
export const PLAYBACK_SETTINGS = z.object({
  /** How many videos may have their picture converted at once. */
  maxVideos: z.number().int().min(1).max(50),
  /** Temporary disk space for all conversions together. */
  maxDiskGb: z.number().int().min(1).max(10_000),
  /** Missing in what was stored before there was a choice. */
  hardware: CONVERSION_HARDWARE.default('none'),
});
export type PlaybackSettings = z.infer<typeof PLAYBACK_SETTINGS>;
export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
  ...{ maxVideos: 2, maxDiskGb: 10 },
  hardware: 'none',
};

/** Why a graphics card did not convert something. */
export const HARDWARE_FAILURE = z.enum([
  /** The server sees no card: no driver on the host, or not handed to the container. */
  'no_access',
  /** It sees the card, but its user may not open it. */
  'no_permission',
  /** No driver in the container is for this card. */
  'no_driver',
  /** The container got the driver without its video part. */
  'no_video_capability',
  'driver_too_old',
  'no_card',
  'card_cannot_encode',
  /** It converts as many videos as it can. */
  'busy',
  'too_slow',
  'failed',
]);
export type HardwareFailure = z.infer<typeof HARDWARE_FAILURE>;

/** POST /playback/hardware/test, for admins: converts a short clip. */
export const HARDWARE_TEST_REQUEST = z.object({
  hardware: CONVERSION_HARDWARE.exclude(['none']),
});
export type HardwareTestRequest = z.infer<typeof HARDWARE_TEST_REQUEST>;
/** Speeds are times as fast as the clip plays. */
export type HardwareTestResult =
  | { ok: true; speed: number; /** Null when it took too long. */ cpuSpeed: number | null }
  | { ok: false; reason: HardwareFailure };

/** GET /playback/hardware, for admins. */
export interface HardwareStatusDto {
  /** When the processor last had to stand in for the card, since the server started. */
  lastFallback: {
    at: string;
    hardware: ConversionHardware;
    reason: HardwareFailure;
    count: number;
  } | null;
}

/**
 * Reading books in the browser (M22, issue #440). What a user chose for the
 * text; it does not apply to a PDF, except for the theme and the layout.
 */
export const READING_TEXT_SIZE = { min: 14, max: 36, step: 2 } as const;
export const READING_PREFERENCES = z.object({
  theme: z.enum(['dark', 'sepia', 'light']),
  font: z.enum(['serif', 'sans']),
  /** In pixels. */
  size: z.number().int().min(READING_TEXT_SIZE.min).max(READING_TEXT_SIZE.max),
  layout: z.enum(['pages', 'scrolling']),
});
export type ReadingPreferences = z.infer<typeof READING_PREFERENCES>;
export const DEFAULT_READING_PREFERENCES: ReadingPreferences = {
  theme: 'dark',
  font: 'serif',
  size: 20,
  layout: 'pages',
};

/** The formats that the reader opens. */
export const READING_FORMAT = z.enum(['epub', 'pdf']);
export type ReadingFormat = z.infer<typeof READING_FORMAT>;

/** GET /reading/books/:id: what it takes to open a book, for the signed-in user. */
export const READING_BOOK_DTO = z.object({
  title: z.string(),
  author: z.string(),
  /** Those that the reader can open, the one to open by default first. */
  editions: z.array(z.object({ id: z.string(), format: READING_FORMAT })),
  /** Where the user stopped, in the terms of the reader that saved it. */
  place: z.string().nullable(),
  /** How far into the book that is, from 0 to 1, for a file that `place` is not about. */
  fraction: z.number().min(0).max(1).nullable(),
  preferences: READING_PREFERENCES,
});
export type ReadingBookDto = z.infer<typeof READING_BOOK_DTO>;

/**
 * Sending email (M22, issue #442): the mail server that Mediarr sends with. For
 * admins. Books go out with it; notifications can use it later (#437).
 */
export const EMAIL_ADDRESS = z.string().trim().max(254).pipe(z.email());
/** `tls` from the start (port 465), `starttls` after connecting (587), or `none` at all. */
export const EMAIL_ENCRYPTION = z.enum(['starttls', 'tls', 'none']);
export type EmailEncryption = z.infer<typeof EMAIL_ENCRYPTION>;

const EMAIL_SERVER = {
  /** A name or an IP address. */
  host: z.string().trim().max(253).regex(/^[a-z0-9._:-]+$/i),
  port: z.number().int().min(1).max(65_535),
  encryption: EMAIL_ENCRYPTION,
  /** Null for a server that asks for no sign-in. */
  username: z.string().trim().min(1).max(320).nullable(),
  /** Who the messages come from. */
  sender: EMAIL_ADDRESS,
  /** The largest file to attach; many mail servers refuse more than 25 MB. */
  maxAttachmentMb: z.number().int().min(1).max(200),
};
export const EMAIL_SETTINGS_REQUEST = z.object({
  ...EMAIL_SERVER,
  /** Left out, the stored one stays, as long as it is for the same server and user. */
  password: z.string().min(1).max(1024).optional(),
});
export type EmailSettingsRequest = z.infer<typeof EMAIL_SETTINGS_REQUEST>;

/** GET and PUT /email/settings. Never holds the password. */
export const EMAIL_SETTINGS_DTO = z.object(EMAIL_SERVER);
export type EmailSettingsDto = z.infer<typeof EMAIL_SETTINGS_DTO>;
export const EMAIL_SETTINGS_RESPONSE = z.object({ settings: EMAIL_SETTINGS_DTO.nullable() });
export type EmailSettingsResponse = z.infer<typeof EMAIL_SETTINGS_RESPONSE>;

/** Why a message did not go out. */
export const EMAIL_FAILURE = z.enum([
  'not_configured',
  /** CREDENTIAL_KEY is missing or not the one the password was saved with. */
  'password_unreadable',
  'unreachable',
  'timeout',
  /** No encryption, or a certificate that cannot be trusted. */
  'encryption_failed',
  'sign_in_failed',
  'sender_refused',
  'recipient_refused',
  'too_large',
  'refused',
  /** The whole message went out, but no answer came back: it may arrive all the same. */
  'unconfirmed',
  'failed',
]);
export type EmailFailure = z.infer<typeof EMAIL_FAILURE>;

/** POST /email/test: a message from the sender to the sender. */
export const EMAIL_TEST_RESULT = z.object({ ok: z.boolean(), reason: EMAIL_FAILURE.optional() });
export type EmailTestResult = z.infer<typeof EMAIL_TEST_RESULT>;

/** E-readers that take books by email (issue #442). */
export const EREADER_LIMIT_PER_USER = 10;
/** Books that one user can send, so that nobody's mailbox is flooded. */
export const EREADER_SEND_LIMIT = { perHour: 20, perDay: 60 } as const;

export const EREADER_REQUEST = z.object({
  name: z.string().trim().min(1).max(60),
  address: EMAIL_ADDRESS,
});
export type EreaderRequest = z.infer<typeof EREADER_REQUEST>;
export const EREADER_DTO = z.object({ id: z.string(), name: z.string(), address: z.string() });
export type EreaderDto = z.infer<typeof EREADER_DTO>;

/** GET /books/ereaders: the signed-in user's own. */
export const EREADERS_DTO = z.object({
  /** Whom the e-reader has to accept messages from; null while Mediarr cannot send any. */
  sender: z.string().nullable(),
  ereaders: z.array(EREADER_DTO),
});
export type EreadersDto = z.infer<typeof EREADERS_DTO>;

/** An e-reader that an admin set up, for everyone or for some. */
export const SHARED_EREADER_REQUEST = EREADER_REQUEST.extend({
  everyone: z.boolean(),
  /** Counts while it is not for everyone. */
  userIds: z.array(z.string().uuid().toLowerCase()).max(1000),
});
export type SharedEreaderRequest = z.infer<typeof SHARED_EREADER_REQUEST>;
export const SHARED_EREADER_DTO = EREADER_DTO.extend({
  everyone: z.boolean(),
  userIds: z.array(z.string()),
});
export type SharedEreaderDto = z.infer<typeof SHARED_EREADER_DTO>;

/** Amazon's: these take fewer formats, and only from senders their owner approved. */
export function isKindleAddress(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return domain === 'kindle.com' || domain.endsWith('.kindle.com');
}
/** What Amazon takes of the formats that books come in; no longer MOBI or AZW3. */
const KINDLE_FORMATS: readonly string[] = ['epub', 'pdf'];
/** Amazon's limit for a message. */
const KINDLE_MAX_BYTES = 50_000_000;

export const EREADER_PROBLEM = z.enum(['format_not_supported', 'too_large']);
export type EreaderProblem = z.infer<typeof EREADER_PROBLEM>;

/** Why this file cannot go to this e-reader; null when it can. */
export function ereaderProblem(
  file: { format: string; size: number },
  ereader: { isKindle: boolean },
  maxAttachmentMb: number,
): EreaderProblem | null {
  if (ereader.isKindle && !KINDLE_FORMATS.includes(file.format)) return 'format_not_supported';
  const limit = maxAttachmentMb * 1_000_000;
  return file.size > (ereader.isKindle ? Math.min(limit, KINDLE_MAX_BYTES) : limit)
    ? 'too_large'
    : null;
}

export const BOOK_SEND_FAILURE = z.enum([
  ...EMAIL_FAILURE.options,
  ...EREADER_PROBLEM.exclude(['too_large']).options,
  /** It was deleted, or is no longer for this user. */
  'ereader_gone',
  'file_gone',
  'file_unreachable',
  /** Mediarr was stopped in the middle, or its queue was emptied. */
  'interrupted',
]);
export type BookSendFailure = z.infer<typeof BOOK_SEND_FAILURE>;

export const BOOK_SEND_DTO = z.object({
  id: z.string(),
  ereaderName: z.string(),
  format: z.string(),
  status: z.enum(['sending', 'sent', 'failed']),
  reason: BOOK_SEND_FAILURE.nullable(),
  createdAt: z.string(),
});
export type BookSendDto = z.infer<typeof BOOK_SEND_DTO>;

/** GET /books/sending/:bookId: what the signed-in user can send, and where to. */
export const BOOK_SENDING_DTO = z.object({
  sender: z.string().nullable(),
  maxAttachmentMb: z.number(),
  /** The user's own first, then those shared with them, whose address they do not get. */
  ereaders: z.array(
    z.object({ id: z.string(), name: z.string(), shared: z.boolean(), isKindle: z.boolean() }),
  ),
  /** Those with a file, the best one to send first. */
  editions: z.array(z.object({ id: z.string(), format: z.string(), size: z.number() })),
  /** What the user sent of this book lately, the newest first. */
  sends: z.array(BOOK_SEND_DTO),
});
export type BookSendingDto = z.infer<typeof BOOK_SENDING_DTO>;

/** POST /books/sending. Takes the id of an e-reader, never an address. */
export const BOOK_SEND_REQUEST = z.object({
  editionId: z.string().uuid().toLowerCase(),
  ereaderId: z.string().uuid().toLowerCase(),
});
export type BookSendRequest = z.infer<typeof BOOK_SEND_REQUEST>;

/**
 * What a user has watched and read (M22, issue #607). Everything here is about
 * the signed-in user alone.
 */
export const PROGRESS_TITLE_TYPE = z.enum(['episode', 'movie', 'album', 'book', 'audiobook']);
export type ProgressTitleType = z.infer<typeof PROGRESS_TITLE_TYPE>;

/** In lower case, as the database writes them: the server compares the two. */
export const PROGRESS_TITLE_ID = z.string().uuid().toLowerCase();

/** Not from before any clock starts at: the database does not hold every year. */
const RECORDED_AT = z
  .string()
  .datetime({ offset: true })
  .refine((text) => Date.parse(text) >= 0);

/** Up to 24 days, which is what the database holds. */
const MILLISECONDS = z.number().int().max(2_147_483_647);

/** Text for the database, which cannot hold a NUL. */
const freeText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !text.includes('\u0000'))
    .transform((text) => (text === '' ? null : text));

/** What has bookmarks and listening sessions (#417); podcast episodes join with #462. */
export const LISTENING_TITLE_TYPE = z.enum(['audiobook']);
export type ListeningTitleType = z.infer<typeof LISTENING_TITLE_TYPE>;

/**
 * The time from Play until the player is closed (#417), as a whole with every
 * report, so that one that is lost or sent twice does no harm.
 */
export const LISTENING_SESSION_REPORT = z.object({
  /** Chosen by the player, which may be offline. */
  id: PROGRESS_TITLE_ID,
  startedAt: RECORDED_AT,
  startPositionMs: MILLISECONDS.min(0),
  /**
   * How long it played so far, by the clock and not by the position: an hour of
   * a book at double speed is half an hour. Never more than the time since `startedAt`.
   */
  listenedMs: MILLISECONDS.min(0),
  deviceName: freeText(100).nullish(),
});
export type ListeningSessionReport = z.infer<typeof LISTENING_SESSION_REPORT>;

/**
 * POST /progress: where the user is now. `recordedAt` is when the device saved
 * the position, which can be long before it is sent; an update older than what
 * the server has is ignored, and a time in the future counts as now.
 */
export const PROGRESS_REPORT_REQUEST = z.union([
  z.object({
    title: z.object({ type: z.enum(['episode', 'movie']), id: PROGRESS_TITLE_ID }),
    positionMs: MILLISECONDS.min(0),
    /** Without it, the length that Mediarr read from the file counts. */
    durationMs: MILLISECONDS.min(1).nullish(),
    recordedAt: RECORDED_AT,
  }),
  z.object({
    title: z.object({ type: z.literal('book'), id: PROGRESS_TITLE_ID }),
    /** In the reader's own terms, such as an EPUB CFI or a page. */
    place: z
      .string()
      .min(1)
      .max(2000)
      // The database cannot hold it.
      .refine((text) => !text.includes('\u0000')),
    /** How far into the book that is, from 0 to 1. */
    fraction: z.number().min(0),
    recordedAt: RECORDED_AT,
  }),
  z.object({
    title: z.object({ type: LISTENING_TITLE_TYPE, id: PROGRESS_TITLE_ID }),
    /** In the whole book, not in one of its files. */
    positionMs: MILLISECONDS.min(0),
    /**
     * Only for the progress bar, and only while Mediarr does not know the length
     * of the book itself: it does not make the book count as played.
     */
    durationMs: MILLISECONDS.min(1).nullish(),
    recordedAt: RECORDED_AT,
    /** Kept also when a newer position is there already. */
    session: LISTENING_SESSION_REPORT.optional(),
  }),
]);
export type ProgressReportRequest = z.infer<typeof PROGRESS_REPORT_REQUEST>;

export const PROGRESS_STATE_DTO = z.object({
  /**
   * Null when the user is not in the middle of the title. An audiobook that
   * counts as played keeps it until its last 10 seconds.
   */
  positionMs: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  /** In a book. Kept from 90 % on, when it counts as read, until its last page. */
  place: z.string().nullable(),
  /**
   * From 0 to 1, for a progress bar; null without a length, and when the user
   * is not in the middle of the title.
   */
  progress: z.number().min(0).max(1).nullable(),
  /** Stays true while the user watches or reads it again. */
  played: z.boolean(),
});
export type ProgressStateDto = z.infer<typeof PROGRESS_STATE_DTO>;

export const PROGRESS_REPORT_RESPONSE_DTO = z.object({
  /** False when the server already had something newer. */
  applied: z.boolean(),
  /** What counts now. */
  state: PROGRESS_STATE_DTO,
});
export type ProgressReportResponseDto = z.infer<typeof PROGRESS_REPORT_RESPONSE_DTO>;

/** POST /progress/played: marks as played, or as not played. */
export const PROGRESS_PLAYED_REQUEST = z.object({
  title: z.union([
    z.object({ type: PROGRESS_TITLE_TYPE, id: PROGRESS_TITLE_ID }),
    /** Every episode with a file, of one season or of the whole series. */
    z.object({
      type: z.literal('series'),
      id: PROGRESS_TITLE_ID,
      seasonNumber: z.number().int().min(0).max(100_000).optional(),
    }),
  ]),
  played: z.boolean(),
  /** For a device that was offline; without it, now. */
  recordedAt: RECORDED_AT.optional(),
});
export type ProgressPlayedRequest = z.infer<typeof PROGRESS_PLAYED_REQUEST>;

/**
 * POST /progress/reset: as if it had never been started. Bookmarks and
 * listening sessions stay.
 */
export const PROGRESS_RESET_REQUEST = z.object({
  title: z.object({ type: PROGRESS_TITLE_TYPE, id: PROGRESS_TITLE_ID }),
  /** For a device that was offline; without it, now. */
  recordedAt: RECORDED_AT.optional(),
});
export type ProgressResetRequest = z.infer<typeof PROGRESS_RESET_REQUEST>;

/** What someone can be not interested in: for a series, all of it. */
export const PROGRESS_FLAG_TYPE = z.enum([...HOME_TITLE_KIND.options, 'audiobook']);
export type ProgressFlagType = z.infer<typeof PROGRESS_FLAG_TYPE>;

/** POST /progress/not-interested */
export const PROGRESS_NOT_INTERESTED_REQUEST = z.object({
  title: z.object({ type: PROGRESS_FLAG_TYPE, id: PROGRESS_TITLE_ID }),
  notInterested: z.boolean(),
});
export type ProgressNotInterestedRequest = z.infer<typeof PROGRESS_NOT_INTERESTED_REQUEST>;

/** All three of the above can be taken back for an hour: POST /progress/undo/:undoId */
export const PROGRESS_UNDO_DTO = z.object({ undoId: z.string().uuid() });
export type ProgressUndoDto = z.infer<typeof PROGRESS_UNDO_DTO>;

/** GET /progress/:type/:id */
export const PROGRESS_TITLE_DTO = PROGRESS_STATE_DTO.extend({
  /** For an episode, that of its series. */
  notInterested: z.boolean(),
  /** Only a title with a file can be marked as played. */
  hasFile: z.boolean(),
});
export type ProgressTitleDto = z.infer<typeof PROGRESS_TITLE_DTO>;

export const PROGRESS_EPISODE_DTO = z.object({
  id: z.string(),
  seasonNumber: z.number().int(),
  episodeNumber: z.string(),
  title: z.string().nullable(),
  stillUrl: z.string().nullable(),
});
export type ProgressEpisodeDto = z.infer<typeof PROGRESS_EPISODE_DTO>;

/** GET /playback/episodes/:id/next: what the player goes on with (issue #612). */
export const PLAYBACK_NEXT_EPISODE_DTO = z.object({
  /**
   * The next one that can play, also when it was played before. Null after the
   * last one, and after a special: those are not part of the order.
   */
  episode: PROGRESS_EPISODE_DTO.nullable(),
  /** How many episodes in between have no file that can play. */
  skipped: z.number().int(),
});
export type PlaybackNextEpisodeDto = z.infer<typeof PLAYBACK_NEXT_EPISODE_DTO>;

/** GET /progress/series/:id */
export const PROGRESS_SERIES_DTO = z.object({
  notInterested: z.boolean(),
  /** The episode to go on with; null when there is none, or its file is missing. */
  current: PROGRESS_EPISODE_DTO.nullable(),
  /**
   * What Play starts: `current`, or else the first episode that can play,
   * unplayed ones first. Null when `current` cannot play.
   */
  play: PROGRESS_EPISODE_DTO.nullable(),
  /** Every episode with a file is played, specials aside. */
  played: z.boolean(),
  hasFile: z.boolean(),
  /** Only the episodes that were started or played. */
  episodes: z.array(PROGRESS_STATE_DTO.extend({ episodeId: z.string() })),
});
export type ProgressSeriesDto = z.infer<typeof PROGRESS_SERIES_DTO>;

/** GET /progress/continue: what to go on with, the latest first. */
export const PROGRESS_CONTINUE_DTO = z.object({
  items: z.array(
    PROGRESS_STATE_DTO.extend({
      title: HOME_TITLE_DTO.extend({ kind: PROGRESS_FLAG_TYPE }),
      /** What plays next of a series; without a position when it is a new one. */
      episode: PROGRESS_EPISODE_DTO.nullable(),
      /** There is a file that a player of Mediarr can open. */
      canPlay: z.boolean(),
    }),
  ),
});
export type ProgressContinueDto = z.infer<typeof PROGRESS_CONTINUE_DTO>;

/** What a tile or a Play button can stand for (#614). */
export const PROGRESS_LOOKUP_TYPE = z.enum(['series', ...PROGRESS_TITLE_TYPE.options]);
export type ProgressLookupType = z.infer<typeof PROGRESS_LOOKUP_TYPE>;

export const PROGRESS_LOOKUP_MAX = 100;

/** GET /progress/lookup?titles=movie:<id>,series:<id> */
export const PROGRESS_LOOKUP_QUERY = z.object({
  titles: z
    .string()
    .transform((text) =>
      text.split(',').map((title) => {
        const [type, ...id] = title.split(':');
        return { type, id: id.join(':') };
      }),
    )
    .pipe(
      z
        .array(z.object({ type: PROGRESS_LOOKUP_TYPE, id: PROGRESS_TITLE_ID }))
        .max(PROGRESS_LOOKUP_MAX),
    ),
});

/**
 * The user's progress in many titles at once, for tiles. A series has the
 * position of the episode that Play starts, and is played when every episode
 * with a file is, specials aside.
 */
export const PROGRESS_LOOKUP_DTO = z.object({
  /** Without the titles of modules that are hidden from the user. */
  titles: z.array(
    PROGRESS_STATE_DTO.extend({
      type: PROGRESS_LOOKUP_TYPE,
      id: z.string(),
      /** There is a file that a player of Mediarr can open. */
      canPlay: z.boolean(),
      /** What Play starts of a series; null for everything else. */
      episode: PROGRESS_EPISODE_DTO.nullable(),
    }),
  ),
});
export type ProgressLookupDto = z.infer<typeof PROGRESS_LOOKUP_DTO>;
export type ProgressLookupTitleDto = ProgressLookupDto['titles'][number];

/** A place that the user marked in an audiobook (#417). */
export const LISTENING_BOOKMARK_DTO = z.object({
  id: z.string(),
  /** In the whole book. */
  positionMs: z.number().int(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type ListeningBookmarkDto = z.infer<typeof LISTENING_BOOKMARK_DTO>;

/** GET /progress/:type/:id/bookmarks: in the order of the book. */
export const LISTENING_BOOKMARKS_DTO = z.object({ bookmarks: z.array(LISTENING_BOOKMARK_DTO) });
export type ListeningBookmarksDto = z.infer<typeof LISTENING_BOOKMARKS_DTO>;

const BOOKMARK_NOTE = freeText(500).nullable();

/**
 * POST /progress/bookmarks. There is one bookmark per position: adding it again
 * answers with the one that is there, with the new note if there is one.
 */
export const LISTENING_BOOKMARK_REQUEST = z.object({
  title: z.object({ type: LISTENING_TITLE_TYPE, id: PROGRESS_TITLE_ID }),
  /** Beyond the end of the book counts as the end. */
  positionMs: MILLISECONDS.min(0),
  note: BOOKMARK_NOTE.optional(),
});
export type ListeningBookmarkRequest = z.infer<typeof LISTENING_BOOKMARK_REQUEST>;

/** PATCH /progress/bookmarks/:id */
export const LISTENING_BOOKMARK_EDIT_REQUEST = z.object({ note: BOOKMARK_NOTE });

/** GET /progress/sessions: of one title with both `type` and `id`, or else of all. */
export const LISTENING_SESSIONS_QUERY = z
  .object({
    type: LISTENING_TITLE_TYPE.optional(),
    id: PROGRESS_TITLE_ID.optional(),
    limit: LIST_QUERY.shape.limit.transform((limit) => limit ?? 50),
    offset: LIST_QUERY.shape.offset.transform((offset) => offset ?? 0),
  })
  .refine(({ type, id }) => (type === undefined) === (id === undefined));
export type ListeningSessionsQuery = z.infer<typeof LISTENING_SESSIONS_QUERY>;

/** When the user listened to what (#417), the latest first. */
export const LISTENING_SESSIONS_DTO = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      title: z.object({ type: LISTENING_TITLE_TYPE, id: z.string(), name: z.string() }),
      startPositionMs: z.number().int(),
      positionMs: z.number().int(),
      listenedMs: z.number().int(),
      deviceName: z.string().nullable(),
      startedAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
  total: LIST_TOTAL,
});
export type ListeningSessionsDto = z.infer<typeof LISTENING_SESSIONS_DTO>;

/** The title across the top of Home (#587). */
export const HOME_FEATURED_DTO = z.object({
  kind: z.enum(['series', 'movie']),
  id: z.string(),
  /** Null until the title is matched. */
  tmdbId: z.number().int().nullable(),
  title: z.string(),
  overview: z.string().nullable(),
  year: z.number().nullable(),
  /** Seasons with something to watch, specials left out; null for a movie. */
  seasons: z.number().nullable(),
  /** The resolution of a movie's file; null for a series or an ungraded file. */
  resolution: QUALITY.shape.resolution.nullable(),
  /** The backdrop at featured size. */
  artworkUrl: z.string(),
  /** What Play or Resume starts, and where the user is in it; null when nothing can play. */
  play: PROGRESS_STATE_DTO.extend({ episode: PROGRESS_EPISODE_DTO.nullable() }).nullable(),
});
export type HomeFeaturedDto = z.infer<typeof HOME_FEATURED_DTO>;

export const HOME_ROW_ID = z.enum([
  'recent-series',
  'recent-movies',
  'recent-albums',
  'recent-books',
]);
export type HomeRowId = z.infer<typeof HOME_ROW_ID>;

/** "Pick up where you left off" (#614): the latest first. */
export const HOME_CONTINUE_DTO = z.object({
  /** True when the row could not be loaded; `items` is empty then. */
  failed: z.boolean(),
  items: PROGRESS_CONTINUE_DTO.shape.items,
});
export type HomeContinueDto = z.infer<typeof HOME_CONTINUE_DTO>;

/**
 * Everything on Home, in one answer (#587). The rows come in the order they
 * are shown; later slices add theirs. A row with nothing in it is left out,
 * and so are the rows of hidden modules (#166).
 */
export const HOME_RESPONSE_DTO = z.object({
  /**
   * The title that the user is in the middle of (#614), or else the newest in
   * the rows. Only one with a backdrop; null when none has.
   */
  featured: HOME_FEATURED_DTO.nullable(),
  continue: HOME_CONTINUE_DTO,
  rows: z.array(
    z.object({
      id: HOME_ROW_ID,
      /** True when the row could not be loaded; `items` is empty then. */
      failed: z.boolean(),
      items: z.array(HOME_TITLE_DTO),
    }),
  ),
  /** Nothing to show and no root folder yet. Only ever true for an admin. */
  needsMediaFolder: z.boolean(),
});
export type HomeResponseDto = z.infer<typeof HOME_RESPONSE_DTO>;

/** The Discover module (#341): titles from TMDB, in the library or not. */
export const DISCOVER_TITLE_TYPE = z.enum(['movie', 'series']);
export type DiscoverTitleType = z.infer<typeof DISCOVER_TITLE_TYPE>;

/**
 * Whether a title is in the library, matched by TMDB id. `not_released` is for
 * a tracked title that is not out yet: a movie by the rule of #519, a series
 * whose first episode has yet to air. A series is `partly_available` when it has
 * episodes, but not every one that has aired, and an album without all its tracks. `requested` is for a title
 * that is not in the library, but waits for an admin's approval (#343).
 */
export const DISCOVER_LIBRARY_STATUS = z.enum([
  'not_in_library',
  'requested',
  'not_released',
  'missing',
  'partly_available',
  'available',
]);
export type DiscoverLibraryStatus = z.infer<typeof DISCOVER_LIBRARY_STATUS>;

export const DISCOVER_TITLE_DTO = z.object({
  type: DISCOVER_TITLE_TYPE,
  tmdbId: z.number().int(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  backdropUrl: z.string().nullable(),
  backdropUrlLarge: z.string().nullable(),
  /** First release or first episode as YYYY-MM-DD; null when unknown. */
  releaseDate: z.string().nullable(),
  /** The average of TMDB's users, 0 to 10; null until someone voted. */
  score: z.number().nullable(),
  status: DISCOVER_LIBRARY_STATUS,
  /** The movie or series in the library; null when it is not in there. */
  libraryId: z.string().nullable(),
});
export type DiscoverTitleDto = z.infer<typeof DISCOVER_TITLE_DTO>;

/** TMDB answers no page beyond this one. */
export const DISCOVER_MAX_PAGE = 500;

/**
 * One page of titles. A page can hold fewer than the others, or none, because
 * people and adult titles are left out: `totalPages` says when to stop.
 */
export const DISCOVER_PAGE_DTO = z.object({
  page: z.number().int(),
  totalPages: z.number().int(),
  titles: z.array(DISCOVER_TITLE_DTO),
});
export type DiscoverPageDto = z.infer<typeof DISCOVER_PAGE_DTO>;

/** A page of titles that match filters (#523). */
export const DISCOVER_BROWSE_DTO = DISCOVER_PAGE_DTO.extend({
  /** On all pages, with the ones that are hidden; null when TMDB does not say. */
  totalTitles: z.number().int().nullable(),
});
export type DiscoverBrowseDto = z.infer<typeof DISCOVER_BROWSE_DTO>;

export const DISCOVER_SERIES_STATUS = z.enum([
  'returning',
  'planned',
  'in_production',
  'ended',
  'canceled',
  'pilot',
]);
export type DiscoverSeriesStatus = z.infer<typeof DISCOVER_SERIES_STATUS>;

export const DISCOVER_SORT = z.enum([
  'popularity.desc',
  'popularity.asc',
  'date.desc',
  'date.asc',
  'score.desc',
  'score.asc',
  'title.asc',
  'title.desc',
]);
export type DiscoverSort = z.infer<typeof DISCOVER_SORT>;

/**
 * So many votes a title needs when its score counts, unless `minVotes` says
 * otherwise: a single vote of 10 would come before everything else.
 */
export const DISCOVER_SCORED_VOTES = 100;

/** As they are in an address: digits only, because "" and " " would count as 0. */
const wholeNumber = (min: number, max: number) =>
  z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.number().min(min).max(max));
const DISCOVER_ID = wholeNumber(1, 2_147_483_647);
const DISCOVER_SCORE = z
  .string()
  .regex(/^\d{1,2}(\.\d)?$/)
  .transform(Number)
  .pipe(z.number().max(10));
/** So many keywords can be included, and as many left out. */
export const DISCOVER_MAX_KEYWORDS = 10;
/** "9715,818". The order means nothing, and is always the same for the cache. */
const DISCOVER_IDS = z
  .string()
  .max(200)
  .transform((ids) => ids.split(','))
  .pipe(z.array(DISCOVER_ID).max(DISCOVER_MAX_KEYWORDS))
  .transform((ids) => [...new Set(ids)].sort((a, b) => a - b));

/**
 * The filters of Discover (#523) as text, the same in the address of the page
 * and in the request to the server. Use `unfitFilters` as well: it checks what
 * one value alone does not show.
 */
export const DISCOVER_FILTERS = z.object({
  genre: DISCOVER_ID.optional(),
  /** The first release or first episode, both days included. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  /** The original language, instead of those in the settings. */
  language: z.string().refine(isLanguageCode).optional(),
  /** In minutes; for series, the length of an episode. */
  minRuntime: wholeNumber(0, 1000).optional(),
  maxRuntime: wholeNumber(1, 1000).optional(),
  minScore: DISCOVER_SCORE.optional(),
  maxScore: DISCOVER_SCORE.optional(),
  minVotes: wholeNumber(0, 1_000_000).optional(),
  /** An age rating in the region for release dates. The server knows which there are. */
  rating: z.string().min(1).max(20).optional(),
  /** Titles that have all of these. */
  keywords: DISCOVER_IDS.optional(),
  /** Titles that have none of these. */
  withoutKeywords: DISCOVER_IDS.optional(),
  studio: DISCOVER_ID.optional(),
  network: DISCOVER_ID.optional(),
  /** A streaming service, in the region for those. */
  service: DISCOVER_ID.optional(),
  status: DISCOVER_SERIES_STATUS.optional(),
  sort: DISCOVER_SORT.optional(),
});
export type DiscoverFilters = z.infer<typeof DISCOVER_FILTERS>;

/** TMDB ignores age ratings for series, and would answer with all of them. */
const MOVIE_FILTERS = ['rating'] as const;
const SERIES_FILTERS = ['network', 'status'] as const;

/** The filters that don't go with this type, and both ends of a range in the wrong order. */
export function unfitFilters(
  type: DiscoverTitleType,
  filters: DiscoverFilters,
): (keyof DiscoverFilters)[] {
  const { from, to, minRuntime, maxRuntime, minScore, maxScore } = filters;
  const unfit: (keyof DiscoverFilters)[] = [
    ...(type === 'movie' ? SERIES_FILTERS : MOVIE_FILTERS),
  ].filter((name) => filters[name] !== undefined);
  if (from !== undefined && to !== undefined && from > to) unfit.push('from', 'to');
  if (minRuntime !== undefined && maxRuntime !== undefined && minRuntime > maxRuntime) {
    unfit.push('minRuntime', 'maxRuntime');
  }
  if (minScore !== undefined && maxScore !== undefined && minScore > maxScore) {
    unfit.push('minScore', 'maxScore');
  }
  return unfit;
}

export const DISCOVER_GENRE_DTO = z.object({ id: z.number().int(), name: z.string() });
export type DiscoverGenreDto = z.infer<typeof DISCOVER_GENRE_DTO>;

/** A studio, network, keyword or streaming service (#523), by its id on TMDB. */
export const DISCOVER_NAMED_DTO = z.object({ id: z.number().int(), name: z.string() });
export type DiscoverNamedDto = z.infer<typeof DISCOVER_NAMED_DTO>;

/** What a search for keywords or studios finds, best match first. */
export const DISCOVER_NAMES_DTO = z.object({ items: z.array(DISCOVER_NAMED_DTO) });
export type DiscoverNamesDto = z.infer<typeof DISCOVER_NAMES_DTO>;

/** The streaming services of the user's region, most used first. The data is JustWatch's. */
export const DISCOVER_SERVICES_DTO = z.object({
  region: z.string(),
  services: z.array(DISCOVER_NAMED_DTO),
});
export type DiscoverServicesDto = z.infer<typeof DISCOVER_SERVICES_DTO>;

/** The age ratings that movies get in the user's region, mildest first; empty where TMDB has none. */
export const DISCOVER_RATINGS_DTO = z.object({ region: z.string(), ratings: z.array(z.string()) });
export type DiscoverRatingsDto = z.infer<typeof DISCOVER_RATINGS_DTO>;

/** TMDB numbers the genres of movies and series separately. */
export const DISCOVER_GENRES_DTO = z.object({
  movie: z.array(DISCOVER_GENRE_DTO),
  series: z.array(DISCOVER_GENRE_DTO),
});
export type DiscoverGenresDto = z.infer<typeof DISCOVER_GENRES_DTO>;

export const DISCOVER_PERSON_DTO = z.object({
  tmdbId: z.number().int(),
  name: z.string(),
  photoUrl: z.string().nullable(),
});
export type DiscoverPersonDto = z.infer<typeof DISCOVER_PERSON_DTO>;

/** `character` has several names when someone plays more than one. */
export const DISCOVER_CAST_DTO = DISCOVER_PERSON_DTO.extend({ character: z.string().nullable() });
export type DiscoverCastDto = z.infer<typeof DISCOVER_CAST_DTO>;

/** `knownFor` is TMDB's name of a department, such as "Acting" or "Directing". */
export const DISCOVER_FOUND_PERSON_DTO = DISCOVER_PERSON_DTO.extend({
  knownFor: z.string().nullable(),
});
export type DiscoverFoundPersonDto = z.infer<typeof DISCOVER_FOUND_PERSON_DTO>;

/** What a search finds (#524): titles, and the people with that name. */
export const DISCOVER_SEARCH_DTO = DISCOVER_PAGE_DTO.extend({
  people: z.array(DISCOVER_FOUND_PERSON_DTO),
});
export type DiscoverSearchDto = z.infer<typeof DISCOVER_SEARCH_DTO>;

/** The longest search that Discover takes. */
export const DISCOVER_SEARCH_MAX_LENGTH = 100;

export interface TitleIdSearch {
  source: 'tmdb' | 'imdb' | 'tvdb';
  /** Digits only; an IMDb id without its "tt". */
  id: string;
}

/** A search for one title by its id (#524), as in Seerr: "tmdb:603", "imdb:tt0133093" or "tvdb:81189". */
export function parseTitleIdSearch(search: string): TitleIdSearch | null {
  const match = /^(?:(tmdb|tvdb):\s*|(imdb):\s*(?:tt)?)(\d{1,10})$/i.exec(search.trim());
  if (!match) return null;
  return {
    source: (match[1] ?? match[2])!.toLowerCase() as TitleIdSearch['source'],
    id: match[3]!,
  };
}

export const DISCOVER_SEASON_DTO = z.object({
  /** 0 for the specials. */
  seasonNumber: z.number().int(),
  /** Null when TMDB lists the season without its episodes. */
  episodeCount: z.number().int().nullable(),
});
export type DiscoverSeasonDto = z.infer<typeof DISCOVER_SEASON_DTO>;

export const DISCOVER_TITLE_DETAIL_DTO = DISCOVER_TITLE_DTO.extend({
  genres: z.array(DISCOVER_GENRE_DTO),
  /** Null for a series, and when unknown. */
  runtimeMinutes: z.number().int().nullable(),
  /** Without specials; null for a movie. */
  seasonCount: z.number().int().nullable(),
  /** The directors of a movie, or who created a series. */
  makers: z.array(DISCOVER_PERSON_DTO),
  /** The leading roles, most important first. */
  cast: z.array(DISCOVER_CAST_DTO),
  /** On YouTube. */
  trailerUrl: z.string().nullable(),
  /** The film series that a movie belongs to (#524). */
  collection: z.object({ tmdbId: z.number().int(), name: z.string() }).nullable(),
  /** The seasons of a series, specials last; empty for a movie. */
  seasons: z.array(DISCOVER_SEASON_DTO),
  /** These three lead to more titles of the same kind (#523). */
  studios: z.array(DISCOVER_NAMED_DTO),
  /** The channels and services that a series is made for; empty for a movie. */
  networks: z.array(DISCOVER_NAMED_DTO),
  /** What it is about, in TMDB's words. */
  keywords: z.array(DISCOVER_NAMED_DTO),
  recommendations: z.array(DISCOVER_TITLE_DTO),
  /** Alike by genre and subject. None of them is among the recommendations. */
  similar: z.array(DISCOVER_TITLE_DTO),
});
export type DiscoverTitleDetailDto = z.infer<typeof DISCOVER_TITLE_DETAIL_DTO>;

/** Everyone who worked on a title (#524). Nobody is twice in the cast, or twice in one department. */
export const DISCOVER_CREDITS_DTO = z.object({
  title: DISCOVER_TITLE_DTO,
  /** Who created a series; empty for a movie. */
  creators: z.array(DISCOVER_PERSON_DTO),
  cast: z.array(DISCOVER_CAST_DTO),
  /** Departments and jobs are in TMDB's words. */
  crew: z.array(
    z.object({
      department: z.string(),
      people: z.array(DISCOVER_PERSON_DTO.extend({ jobs: z.array(z.string()) })),
    }),
  ),
});
export type DiscoverCreditsDto = z.infer<typeof DISCOVER_CREDITS_DTO>;

/** One season of a series on TMDB (#524). */
export const DISCOVER_EPISODES_DTO = z.object({
  episodes: z.array(
    z.object({
      episodeNumber: z.number().int(),
      title: z.string().nullable(),
      /** As YYYY-MM-DD; null when unknown. */
      airDate: z.string().nullable(),
    }),
  ),
});
export type DiscoverEpisodesDto = z.infer<typeof DISCOVER_EPISODES_DTO>;

/** A title that someone worked on. `role` has their characters or their jobs. */
export const DISCOVER_CREDIT_DTO = DISCOVER_TITLE_DTO.extend({ role: z.string().nullable() });
export type DiscoverCreditDto = z.infer<typeof DISCOVER_CREDIT_DTO>;

/** Someone's page (#524). A title is once in each list, newest first. */
export const DISCOVER_PERSON_DETAIL_DTO = DISCOVER_FOUND_PERSON_DTO.extend({
  biography: z.string().nullable(),
  /** As YYYY-MM-DD; null when unknown. */
  birthday: z.string().nullable(),
  deathday: z.string().nullable(),
  acting: z.array(DISCOVER_CREDIT_DTO),
  crew: z.array(DISCOVER_CREDIT_DTO),
});
export type DiscoverPersonDetailDto = z.infer<typeof DISCOVER_PERSON_DETAIL_DTO>;

/** A film series with all of its movies (#524), oldest first and undated ones last. */
export const DISCOVER_COLLECTION_DTO = z.object({
  tmdbId: z.number().int(),
  name: z.string(),
  overview: z.string().nullable(),
  titles: z.array(DISCOVER_TITLE_DTO),
});
export type DiscoverCollectionDto = z.infer<typeof DISCOVER_COLLECTION_DTO>;

const DISCOVER_REGION = z.string().refine(isCountryCode);
/** Original languages; an empty list means all of them. */
const DISCOVER_LANGUAGES = z
  .array(z.string().refine(isLanguageCode))
  .max(LANGUAGE_CODES.size)
  .transform((codes) => [...new Set(codes)].sort());

/** What Discover shows (#522): the admin's choice, which holds for everyone. */
export const DISCOVER_SETTINGS = z.object({
  /** Whose release dates count. The same setting as `releaseDateCountry` of the movies (#519). */
  releaseRegion: DISCOVER_REGION,
  /** Whose streaming services count. */
  streamingRegion: DISCOVER_REGION,
  languages: DISCOVER_LANGUAGES,
  /** Leaves out titles that the library has, with a file or without. */
  hideInLibrary: z.boolean(),
  /** Leaves out titles that were asked for and are not there yet. */
  hideRequested: z.boolean(),
});
export type DiscoverSettings = z.infer<typeof DISCOVER_SETTINGS>;

export const DEFAULT_DISCOVER_SETTINGS: DiscoverSettings = {
  releaseRegion: 'US',
  streamingRegion: 'US',
  languages: [],
  hideInLibrary: false,
  hideRequested: false,
};

/** What users can choose for themselves; null follows the admin's choice, also when it changes. */
export const DISCOVER_PREFERENCES = z.object({
  releaseRegion: DISCOVER_REGION.nullable(),
  streamingRegion: DISCOVER_REGION.nullable(),
  languages: DISCOVER_LANGUAGES.nullable(),
});
export type DiscoverPreferences = z.infer<typeof DISCOVER_PREFERENCES>;

export const DISCOVER_PREFERENCES_DTO = z.object({
  own: DISCOVER_PREFERENCES,
  defaults: DISCOVER_SETTINGS,
});
export type DiscoverPreferencesDto = z.infer<typeof DISCOVER_PREFERENCES_DTO>;

/** The albums and books of Discover (#616), which are not from TMDB. */
export const DISCOVER_WORK_TYPE = z.enum(['album', 'book']);
export type DiscoverWorkType = z.infer<typeof DISCOVER_WORK_TYPE>;

/** A release group of MusicBrainz: the album, in whichever edition. */
export const ALBUM_PROVIDER_ID = z.guid().toLowerCase();
/** A work of OpenLibrary: the book, in whichever edition. */
export const BOOK_PROVIDER_ID = z.string().regex(/^OL\d{1,15}W$/);

/** An artist or an author, with the id at MusicBrainz or OpenLibrary. */
export const DISCOVER_CREATOR_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** Tells people of the same name apart; null when the provider has nothing. */
  note: z.string().nullable(),
});
export type DiscoverCreatorDto = z.infer<typeof DISCOVER_CREATOR_DTO>;

export const DISCOVER_WORK_DTO = z.object({
  type: DISCOVER_WORK_TYPE,
  providerId: z.string(),
  title: z.string(),
  /** Tells albums of the same name apart; null for books, and when there is nothing to tell. */
  note: z.string().nullable(),
  /** Artists or authors, the main one first. */
  creators: z.array(DISCOVER_CREATOR_DTO.pick({ id: true, name: true })),
  /** Null for books, and for an album that MusicBrainz has no kind for. */
  kind: z.enum(['album', 'ep']).nullable(),
  /** The first release, as exact as it is known: `1973`, `1973-03` or `1973-03-01`. */
  releaseDate: z.string().nullable(),
  /** There may be no picture at this address: only MusicBrainz's archive knows. */
  posterUrl: z.string().nullable(),
  status: DISCOVER_LIBRARY_STATUS,
  /** The album or book in the library; null when it is not in there. */
  libraryId: z.string().nullable(),
});
export type DiscoverWorkDto = z.infer<typeof DISCOVER_WORK_DTO>;

export const DISCOVER_WORK_SEARCH_DTO = z.object({
  /** The best match first. */
  works: z.array(DISCOVER_WORK_DTO),
  creators: z.array(DISCOVER_CREATOR_DTO),
});
export type DiscoverWorkSearchDto = z.infer<typeof DISCOVER_WORK_SEARCH_DTO>;

export const DISCOVER_CREATOR_DETAIL_DTO = DISCOVER_CREATOR_DTO.extend({
  works: z.array(DISCOVER_WORK_DTO),
  /** There are more works than the list has. */
  isCut: z.boolean(),
});
export type DiscoverCreatorDetailDto = z.infer<typeof DISCOVER_CREATOR_DETAIL_DTO>;

/** The modules whose titles come from TMDB. */
export const VIDEO_MODULE = z.enum(['movies', 'tv']);
export type VideoModule = z.infer<typeof VIDEO_MODULE>;

/** Requests for titles that are not in the library (#343, and #616 for music and books). */
export const MEDIA_REQUEST_MODULE = z.enum([...VIDEO_MODULE.options, 'music', 'books']);
export type MediaRequestModule = z.infer<typeof MEDIA_REQUEST_MODULE>;

export const MEDIA_REQUEST_STATUS = z.enum(['pending', 'approved', 'declined']);
export type MediaRequestStatus = z.infer<typeof MEDIA_REQUEST_STATUS>;

/** How many requests of one user can wait for approval at once. */
export const MEDIA_REQUEST_PENDING_LIMIT = 25;

/** The server looks up the title and the poster itself. */
export const CREATE_MEDIA_REQUEST = z.union([
  z.object({
    module: VIDEO_MODULE,
    /** Up to the largest number that the library can store. */
    tmdbId: z.number().int().positive().max(2_147_483_647),
  }),
  z.object({ module: z.literal('music'), providerId: ALBUM_PROVIDER_ID }),
  z.object({ module: z.literal('books'), providerId: BOOK_PROVIDER_ID }),
]);
export type CreateMediaRequest = z.infer<typeof CREATE_MEDIA_REQUEST>;

export const MEDIA_REQUEST_LIST_QUERY = LIST_QUERY.pick({ limit: true, offset: true }).extend({
  /** Everyone's requests, for admins only. */
  scope: z.enum(['own', 'all']).default('own'),
  status: MEDIA_REQUEST_STATUS.optional(),
  /**
   * Only requests whose title is in the library: `on_the_way` while it has
   * nothing to watch, `ready` once at least some of it can be watched.
   */
  library: z.enum(['on_the_way', 'ready']).optional(),
});
export type MediaRequestListQuery = z.infer<typeof MEDIA_REQUEST_LIST_QUERY>;

const MEDIA_REQUEST_USER = z.object({ id: z.string(), username: z.string() });

export const MEDIA_REQUEST_DTO = z.object({
  id: z.string(),
  module: MEDIA_REQUEST_MODULE,
  /** The id at the provider: TMDB's number, a release group or an OpenLibrary work. */
  providerId: z.string(),
  /** Null for music and books. */
  tmdbId: z.number().int().nullable(),
  /** The title, year, poster and creator are from when the request was made. */
  title: z.string(),
  /** The artist or author; null for movies and series. */
  creator: z.string().nullable(),
  year: z.number().int().nullable(),
  posterUrl: z.string().nullable(),
  status: MEDIA_REQUEST_STATUS,
  requestedBy: MEDIA_REQUEST_USER,
  requestedAt: z.string(),
  /** For admins only; also null while pending, and when that admin was deleted. */
  decidedBy: MEDIA_REQUEST_USER.nullable(),
  decidedAt: z.string().nullable(),
  /** Whether the title can be watched by now, which the request itself does not say. */
  libraryStatus: DISCOVER_LIBRARY_STATUS,
  /** The movie, series, album or book in the library; null when it is not in there. */
  libraryId: z.string().nullable(),
  /**
   * The quality profile of the artist or author, or the default of the module
   * while the library does not know them; null for movies and series.
   */
  profileName: z.string().nullable(),
});
export type MediaRequestDto = z.infer<typeof MEDIA_REQUEST_DTO>;

export const MEDIA_REQUEST_LIST_DTO = z.object({
  /** The newest first. */
  requests: z.array(MEDIA_REQUEST_DTO),
  total: LIST_TOTAL,
});
export type MediaRequestListDto = z.infer<typeof MEDIA_REQUEST_LIST_DTO>;

export const CREATE_MEDIA_REQUEST_RESPONSE = z.object({
  request: MEDIA_REQUEST_DTO,
  /**
   * An admin's own request is approved at once. When that failed, the request
   * is pending and this says why, with a code that approving can answer.
   */
  approvalError: z.string().nullable(),
});
export type CreateMediaRequestResponse = z.infer<typeof CREATE_MEDIA_REQUEST_RESPONSE>;

/** The titles a user wants to remember (#533): movies and series. */
export const WATCHLIST_TITLE = z.object({
  module: VIDEO_MODULE,
  /** Up to the largest number that the library can store. */
  tmdbId: z.number().int().positive().max(2_147_483_647),
});
export type WatchlistTitle = z.infer<typeof WATCHLIST_TITLE>;

/** How many titles one list can hold. */
export const WATCHLIST_LIMIT = 1000;

export const WATCHLIST_TITLE_DTO = WATCHLIST_TITLE.extend({
  /** The title, date and pictures are from when it was added. */
  title: z.string(),
  year: z.number().int().nullable(),
  /** First release or first episode as YYYY-MM-DD; null when unknown. */
  releaseDate: z.string().nullable(),
  posterUrl: z.string().nullable(),
  backdropUrl: z.string().nullable(),
  libraryStatus: DISCOVER_LIBRARY_STATUS,
  /** The movie or series in the library; null when it is not in there. */
  libraryId: z.string().nullable(),
});
export type WatchlistTitleDto = z.infer<typeof WATCHLIST_TITLE_DTO>;

export const WATCHLIST_DTO = z.object({
  /** The last added first. */
  titles: z.array(WATCHLIST_TITLE_DTO),
  total: LIST_TOTAL,
});
export type WatchlistDto = z.infer<typeof WATCHLIST_DTO>;

/** Everything on the list, in no particular order: what the buttons on the covers need. */
export const WATCHLIST_IDS_DTO = z.object({ titles: z.array(WATCHLIST_TITLE) });
export type WatchlistIdsDto = z.infer<typeof WATCHLIST_IDS_DTO>;

export const WATCHLIST_ADD_RESPONSE = z.object({
  /** False when the title was on the list already: then there is nothing to undo. */
  added: z.boolean(),
});
export type WatchlistAddResponse = z.infer<typeof WATCHLIST_ADD_RESPONSE>;

export const WATCHLIST_REMOVE_RESPONSE = z.object({
  /** Puts the title back in its place, for an hour. Null when it was not on the list. */
  undoId: z.string().nullable(),
});
export type WatchlistRemoveResponse = z.infer<typeof WATCHLIST_REMOVE_RESPONSE>;

/** Which files the "Unmatched files" page shows (#645): one media type's, or the ignored ones of all. */
export const UNMATCHED_LIST = z.enum([...MATCHED_MODULE.options, 'ignored']);
export type UnmatchedList = z.infer<typeof UNMATCHED_LIST>;
export const UNMATCHED_LIST_QUERY = z.object({ list: UNMATCHED_LIST });

/** The most files that one list has, and that can be ignored at once. */
export const UNMATCHED_LIST_LIMIT = 20_000;
/** The most files that can be matched to a title at once. */
export const UNMATCHED_MATCH_LIMIT = 2000;

/** One file, or the files of one series or album folder. */
export const UNMATCHED_ENTRY = z.object({
  module: MATCHED_MODULE,
  fileIds: z.array(z.string()),
  /** The name of the folder, or of a single file. */
  name: z.string(),
  /** The folder on the server. */
  path: z.string(),
  /** The names of the first few files. */
  fileNames: z.array(z.string()),
  /** Null for a file that was ignored before Mediarr looked at it. */
  reason: LIBRARY_FILE_REASON.nullable(),
});
export type UnmatchedEntry = z.infer<typeof UNMATCHED_ENTRY>;

export const UNMATCHED_LIST_DTO = z.object({
  /** How many files each list has. */
  counts: z.record(UNMATCHED_LIST, z.number()),
  entries: z.array(UNMATCHED_ENTRY),
});
export type UnmatchedListDto = z.infer<typeof UNMATCHED_LIST_DTO>;

const FILE_IDS = z.array(z.string().uuid()).min(1);

/** A title that files can be matched to: the library's, or one that the match would add to it. */
export const TITLE_CHOICE = z.object({
  /** The id in the library; null when it is not there yet. */
  titleId: z.string().nullable(),
  /** The id at TMDB, MusicBrainz or OpenLibrary. */
  providerId: z.string().nullable(),
  title: z.string(),
  year: z.number().nullable(),
  /** The artist or the author. */
  creator: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** For series: how many seasons there are, without the specials. */
  seasons: z.number().nullable(),
  /** For series: how many of the files have a number that it has an episode for. */
  episodesFit: z.object({ fit: z.number(), of: z.number() }).nullable(),
});
export type TitleChoice = z.infer<typeof TITLE_CHOICE>;

export const TITLE_GUESSES_REQUEST = z.object({
  module: MATCHED_MODULE,
  fileIds: FILE_IDS.max(UNMATCHED_MATCH_LIMIT),
});
export const TITLE_SEARCH_REQUEST = TITLE_GUESSES_REQUEST.extend({
  query: z.string().trim().min(1).max(300),
});
export const TITLE_CHOICES_DTO = z.object({
  titles: z.array(TITLE_CHOICE),
  /** Why the provider was not asked or did not answer; the library's own titles are there anyway. */
  providerError: z.string().nullable(),
});
export type TitleChoicesDto = z.infer<typeof TITLE_CHOICES_DTO>;

export const MATCH_FILES_REQUEST = z.object({
  module: MATCHED_MODULE,
  fileIds: FILE_IDS.max(UNMATCHED_MATCH_LIMIT),
  title: z.union([
    z.object({ titleId: z.string().uuid() }),
    z.object({ providerId: z.string().min(1).max(100), year: z.number().int().nullable() }),
  ]),
  /** For one TV file whose name does not say which episode it is. */
  episode: z
    .object({
      season: z.number().int().min(0).max(9999),
      episode: z.number().int().min(0).max(99_999),
    })
    .nullable(),
});
export type MatchFilesRequest = z.infer<typeof MATCH_FILES_REQUEST>;

export const MATCH_FILES_RESPONSE = z.object({
  titleId: z.string(),
  title: z.string(),
  /** The files that changed, for Undo. */
  fileIds: z.array(z.string()),
  /** How many of them belong to the series now, but to no episode: they stay on the list. */
  withoutEpisode: z.number(),
  /** The titles that lost their last file, so that Mediarr no longer looks for them. */
  stoppedMonitoring: z.array(z.string()),
});
export type MatchFilesResponse = z.infer<typeof MATCH_FILES_RESPONSE>;

export const FILE_IDS_REQUEST = z.object({ fileIds: FILE_IDS.max(UNMATCHED_LIST_LIMIT) });

/** Which title the "Files" of a Manage tab are about. */
export const TITLE_FILES_QUERY = z.object({
  module: MATCHED_MODULE,
  titleId: z.string().uuid(),
});
export type TitleFilesQuery = z.infer<typeof TITLE_FILES_QUERY>;

export const TITLE_FILE = z.object({
  id: z.string(),
  name: z.string(),
  /** The whole path on the server. */
  path: z.string(),
  size: z.number(),
  /** What the file's name says; null when it says nothing. */
  quality: z.union([QUALITY, MUSIC_FILE_QUALITY, BOOK_FILE_QUALITY]).nullable(),
  /**
   * `default` and `other` where the title has several versions of the same
   * thing; `no_episode` for one that belongs to the series, but to no episode.
   */
  role: z.enum(['default', 'other', 'no_episode']).nullable(),
  /** Whether the last scan did not find it. */
  isMissing: z.boolean(),
});
export type TitleFile = z.infer<typeof TITLE_FILE>;
export const TITLE_FILES_DTO = z.object({ files: z.array(TITLE_FILE) });
export type TitleFilesDto = z.infer<typeof TITLE_FILES_DTO>;
