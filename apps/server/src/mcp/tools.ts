/**
 * MCP tools: the read-only surface agents use before any mutation (issue
 * #217, M16 slice C) — library search and detail, the TV calendar and
 * missing views, provider metadata search, the indexer release fan-out,
 * and the library statistics of M18's stretch (#265)
 * — the add-new mutations of slice D (issue #218), which track a provider
 * item as a monitored library row, the manage mutations of slice E
 * (issue #220) — the library toggles, the quality-profile assignments and
 * the admin job triggers — and the grab mutation of #504, which pushes a
 * searched release into a download client, all through the REST surface's
 * own services.
 *
 * Two disciplines carry over from the REST routes: every success validates
 * against a shared DTO before serializing, and every failure answers a
 * static reason code in an isError result. The second is load-bearing — the
 * SDK turns a thrown handler error into a tool error carrying error.message
 * verbatim, which would leak internals to the agent — so every tool runs
 * behind a guard that logs and answers internal_error for anything that
 * escapes its known-error mapping.
 *
 * Deps are injected (module stores, metadata providers, the library search,
 * the indexer fan-out, the manage service, the grab service and the release
 * handles) — the same seam pattern the module routers use — so tests run
 * the tools against fakes. The stateless endpoint builds a fresh
 * McpServer per request and registers these tools on each; the deps
 * themselves are stateless and built once by app.ts.
 */
import { z } from 'zod';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { IndexerSearch } from '@mediarr/module-api';
import {
  BOOK_BOOK_DETAIL_DTO,
  BOOK_LIBRARY_DETAIL_DTO,
  BOOK_METADATA_SEARCH_HIT,
  BOOK_QUALITY_PROFILE_DTO,
  LIBRARY_SEARCH_RESPONSE,
  MCP_ADD_ARTIST_RESPONSE,
  MCP_ADD_AUTHOR_RESPONSE,
  MCP_ADD_BOOK_RESPONSE,
  MCP_ADD_MOVIE_RESPONSE,
  MCP_ADD_SERIES_RESPONSE,
  MCP_ASSIGN_QUALITY_PROFILE_RESPONSE,
  MCP_CALENDAR_RESPONSE,
  MCP_GRAB_RESPONSE,
  MCP_MISSING_RESPONSE,
  MCP_RELEASE_SEARCH_RESPONSE,
  MCP_SET_ARTIST_MBID_RESPONSE,
  MCP_SET_MONITORED_RESPONSE,
  MCP_STATS_TV_MODULE_RESPONSE,
  MOVIE_LIBRARY_DETAIL_DTO,
  MOVIE_METADATA_SEARCH_HIT,
  MOVIE_QUALITY_PROFILE_DTO,
  MUSIC_ALBUM_DETAIL_DTO,
  MUSIC_LIBRARY_DETAIL_DTO,
  MUSIC_METADATA_SEARCH_HIT,
  MUSIC_QUALITY_PROFILE_DTO,
  STATS_BOOKS_MODULE_DTO,
  STATS_MOVIES_MODULE_DTO,
  STATS_MUSIC_MODULE_DTO,
  STATS_OVERVIEW_RESPONSE_DTO,
  STATS_TV_MODULE_DTO,
  SYNC_JOB_DTO,
  TV_METADATA_SEARCH_HIT,
  TV_QUALITY_PROFILE_DTO,
  TV_SERIES_DETAIL_DTO,
  parseCalendarWindow,
  type IndexerRelease,
} from '@mediarr/shared';
import {
  toCalendarEpisodeDto,
  toSeriesDetailDto,
  TvMetadataError,
  type TvCalendarStore,
  type TvMetadataProvider,
  type TvSeriesStore,
} from '@mediarr/module-tv';
import {
  MovieMetadataError,
  toMovieDetailDto,
  type MovieLibraryStore,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import {
  MusicMetadataError,
  toMusicAlbumDto,
  toMusicArtistDto,
  toMusicLibraryAlbumDto,
  toMusicAlbumTrackDto,
  type MusicLibraryStore,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import {
  BooksMetadataError,
  type BooksLibraryStore,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError } from '../grabs/service.js';
import type { Logger } from '../lib/logger.js';
import { ManagementError } from '../management/service.js';
import { redactPaths } from '../media-files/redact-paths.js';
import { QualityProfileError } from '../quality-profiles/service.js';
import { StatsError, type StatsService } from '../stats/service.js';
import type { LibrarySearch } from '../library-search/library-search.js';
import type {
  AddArtistOutcome,
  AddAuthorOutcome,
  AddBookOutcome,
  AddMovieOutcome,
  AddRequestService,
  AddSeriesOutcome,
  SetArtistMbidOutcome,
} from './add-request.js';
import type { McpManageService } from './manage.js';
import { McpGrabError, type McpGrabService } from './grab.js';
import { putReleaseHandle, type ReleaseHandleStore } from './release-handle.js';

export interface McpToolDeps {
  librarySearch: LibrarySearch;
  tvSeriesStore: Pick<TvSeriesStore, 'getSeriesDetail'>;
  tvCalendarStore: Pick<TvCalendarStore, 'listEpisodesInWindow' | 'listMissingEpisodes'>;
  movieLibraryStore: Pick<MovieLibraryStore, 'getMovie'>;
  musicLibraryStore: Pick<MusicLibraryStore, 'getArtistWithAlbums' | 'getAlbumWithTracks'>;
  booksLibraryStore: Pick<BooksLibraryStore, 'getAuthorWithBooks' | 'getBookWithEditions'>;
  /** Null without a TMDB API key — the tv/movies metadata tools then answer provider_not_configured. */
  tvMetadataProvider: TvMetadataProvider | null;
  movieMetadataProvider: MovieMetadataProvider | null;
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  /** The module-capability indexer fan-out; absent when the server wires none. */
  indexerSearch?: IndexerSearch;
  /** The add-request service (slice D, #218/#219) behind the add tools. */
  addRequest: Omit<AddRequestService, 'addRequestedAlbum' | 'addRequestedBook'>;
  /** The manage service (slice E, #220) behind the manage tools. */
  manage: McpManageService;
  /** The grab service (#504) behind grab_release. */
  grab: McpGrabService;
  /** The release-handle store (#504): search_releases mints, grab_release consumes. */
  releaseHandles: ReleaseHandleStore;
  /** The stats service (M18 stretch, #265) behind get_library_stats — the
   * same service the REST /stats routes run. */
  stats: Pick<StatsService, 'overview' | 'moduleStats'>;
  logger: Logger;
}

/**
 * The caller a tool runs for — the session mcpAuthContext resolved, mapped
 * from the SDK's per-request AuthInfo (server.ts). Mutation tools gate on
 * `role`: slice D's add tools and slice E's manage tools are admin-only
 * through this seam.
 */
export interface McpToolContext {
  userId: string;
  username: string;
  role: 'admin' | 'user';
}

/**
 * A tool as the endpoint registers it: name, agent-facing description, the
 * zod raw shape the SDK converts to the JSON inputSchema, the wire
 * annotations, and the handler. The handler re-parses its args with the
 * same schema — the SDK's protocol validation already ran, and the re-parse
 * is what types the internals (and keeps direct calls in tests honest).
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema?: z.ZodRawShape;
  annotations: ToolAnnotations;
  run(
    args: Record<string, unknown>,
    ctx?: McpToolContext | null,
  ): Promise<CallToolResult>;
}

/**
 * The static reason codes tools answer with — the REST error envelope's
 * discipline. The metadata-provider unions ride along so a provider failure
 * reaches the agent as the same code the module routes answer.
 */
type ToolErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'provider_not_configured'
  | 'title_conflict'
  // set_artist_mbid's (#642): the id belongs to another tracked artist —
  // the unique index's own guard, answered rather than crashed on.
  | 'mbid_conflict'
  | 'ambiguous_author'
  | 'indexer_search_unavailable'
  | 'invalid_window'
  | 'window_order'
  | 'window_too_large'
  // The manage service's static codes (#220): the toggles' and the
  // assignment's entity codes, the assignment's unknown profile.
  | 'series_not_found'
  | 'movie_not_found'
  | 'artist_not_found'
  | 'album_not_found'
  | 'author_not_found'
  | 'book_not_found'
  | 'unknown_profile'
  // The grab surface's static codes (#504): the handoff's expired handle
  // and the grab/download-client services' own codes, passed through 1:1 —
  // including the unexpected_status family, whose only variable part is
  // the status number.
  | 'release_expired'
  | 'no_default_client'
  | 'not_grabbable'
  | 'solver_unreachable'
  | 'indexer_unavailable'
  | 'link_unresolved'
  | 'invalid_request'
  | 'credential_required'
  | 'credential_key_required'
  | 'add_rejected'
  | 'unauthorized'
  | 'rpc_error'
  | 'unexpected_response'
  | 'invalid_torrent_file'
  | 'unreachable'
  | 'timeout'
  | `unexpected_status_${number}`
  | 'internal_error'
  | TvMetadataError['reason']
  | MovieMetadataError['reason']
  | MusicMetadataError['reason']
  | BooksMetadataError['reason'];

function toolError(error: ToolErrorCode): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error }) }],
    isError: true,
  };
}

function toolResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/** Server paths are for admins only (issue #604), here as in the REST routes. */
function withoutPaths(result: CallToolResult): CallToolResult {
  return {
    ...result,
    content: result.content.map((block) =>
      block.type === 'text'
        ? { ...block, text: JSON.stringify(redactPaths(JSON.parse(block.text))) }
        : block,
    ),
  };
}

/**
 * Map a metadata provider failure to its static reason code; anything else
 * escapes to the tool guard (log + internal_error). The four module error
 * classes carry the same `reason` shape, one instanceof chain covers them.
 */
function metadataToolError(error: unknown): ToolErrorCode | null {
  if (
    error instanceof TvMetadataError ||
    error instanceof MovieMetadataError ||
    error instanceof MusicMetadataError ||
    error instanceof BooksMetadataError
  ) {
    return error.reason;
  }
  return null;
}

/**
 * The codes the manage service's errors can carry (#220): the toggles' and
 * the assignment's entity codes, the assignment's unknown profile, and the
 * refresh trigger's provider gate. The whitelist keeps the tool vocabulary
 * closed: any other code from those classes escapes to the guard instead.
 */
const MANAGE_ERROR_CODES: readonly string[] = [
  'series_not_found',
  'movie_not_found',
  'artist_not_found',
  'album_not_found',
  'author_not_found',
  'book_not_found',
  'unknown_profile',
  'provider_not_configured',
];

/**
 * Map a management-service failure to its static reason code — the REST
 * error mapper's discipline, minus the status (the MCP envelope carries
 * codes only). Anything unmapped escapes to the tool guard.
 */
function manageToolError(error: unknown): ToolErrorCode | null {
  if (error instanceof ManagementError || error instanceof QualityProfileError) {
    return MANAGE_ERROR_CODES.includes(error.code) ? (error.code as ToolErrorCode) : null;
  }
  return null;
}

/**
 * The codes the grab surface's errors can carry (#504): the handoff's
 * release_expired, and the grab/download-client services' static codes —
 * every one a closed-vocabulary member; the unexpected_status family
 * matches its own pattern instead. The whitelist keeps the tool vocabulary
 * closed: any other code from those classes escapes to the guard instead.
 */
const GRAB_ERROR_CODES: readonly string[] = [
  'release_expired',
  'no_default_client',
  'not_found',
  'not_grabbable',
  'solver_unreachable',
  'indexer_unavailable',
  'link_unresolved',
  'invalid_request',
  'credential_required',
  'credential_key_required',
  'add_rejected',
  'unauthorized',
  'rpc_error',
  'unexpected_response',
  'invalid_torrent_file',
  'unreachable',
  'timeout',
];
const UNEXPECTED_STATUS_PATTERN = /^unexpected_status_\d{3}$/;

/**
 * Map a grab failure to its static reason code — the GrabError/
 * DownloadClientError pass-through #504's design records. Anything unmapped
 * escapes to the tool guard.
 */
function grabToolError(error: unknown): ToolErrorCode | null {
  if (
    error instanceof McpGrabError ||
    error instanceof GrabError ||
    error instanceof DownloadClientError
  ) {
    if (GRAB_ERROR_CODES.includes(error.code)) {
      return error.code as ToolErrorCode;
    }
    if (UNEXPECTED_STATUS_PATTERN.test(error.code)) {
      return error.code as ToolErrorCode;
    }
    return null;
  }
  return null;
}

/**
 * The codes the stats service's errors can carry (#265): the registry 404
 * today — the engine answers an id it has no stat set for the same way
 * /stats/:module does (#262). The whitelist keeps the tool vocabulary
 * closed: any other code escapes to the guard instead.
 */
const STATS_ERROR_CODES: readonly string[] = ['not_found'];

/**
 * Map a stats-service failure to its static reason code — the REST error
 * mapper's discipline, minus the status (the MCP envelope carries codes
 * only). Anything unmapped escapes to the tool guard.
 */
function statsToolError(error: unknown): ToolErrorCode | null {
  if (error instanceof StatsError) {
    return STATS_ERROR_CODES.includes(error.code) ? (error.code as ToolErrorCode) : null;
  }
  return null;
}

/**
 * Run one provider search: validate the hits against the shared hit DTO,
 * answer provider failures with their reason code, let anything else
 * escape. The call is deferred so the provider-null checks stay at the
 * call sites, where the degradation is visible.
 */
async function providerSearch<T>(
  call: () => Promise<T[]>,
  hitSchema: z.ZodType<T>,
): Promise<CallToolResult> {
  try {
    return toolResult(z.array(hitSchema).parse(await call()));
  } catch (error) {
    const reason = metadataToolError(error);
    if (reason !== null) {
      return toolError(reason);
    }
    throw error;
  }
}

// The tracked modules — the same ids the registry mounts and the indexer
// category map keys on (INDEXER_MEDIA_TYPE_CATEGORIES).
const MODULE_SCHEMA = z.enum(['tv', 'movies', 'music', 'books']);
const LIBRARY_ID_SCHEMA = z.string().uuid();
// Matches the REST metadata-search bounds (issues #34/#39/#43).
const METADATA_QUERY_SCHEMA = z.string().trim().min(1).max(100);
// Matches the shared INDEXER_SEARCH_REQUEST bounds (issue #78).
const RELEASE_QUERY_SCHEMA = z.string().trim().min(1).max(200);
const RELEASE_LIMIT_SCHEMA = z.coerce.number().int().positive().max(100);

// A tool answer lands in the agent's context whole, so every episode list is
// paged: a library with a large backlog has thousands of missing episodes. The
// per-series list of the TV statistics is as long as the library, so it is too.
const PAGE_SHAPE = {
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
};

const SEARCH_LIBRARY_INPUT = z.object({
  query: RELEASE_QUERY_SCHEMA,
  module: MODULE_SCHEMA.optional(),
  limit: RELEASE_LIMIT_SCHEMA.optional(),
});
const GET_ITEM_INPUT = z.object({
  module: MODULE_SCHEMA,
  id: LIBRARY_ID_SCHEMA,
});
const GET_CALENDAR_INPUT = z.object({
  start: z.string().optional(),
  end: z.string().optional(),
  ...PAGE_SHAPE,
});
const GET_MISSING_INPUT = z.object(PAGE_SHAPE);
const SEARCH_METADATA_INPUT = z.object({
  module: MODULE_SCHEMA,
  query: METADATA_QUERY_SCHEMA,
});
const SEARCH_RELEASES_INPUT = z.object({
  query: RELEASE_QUERY_SCHEMA,
  module: MODULE_SCHEMA,
  limit: RELEASE_LIMIT_SCHEMA.optional(),
});
// The stats tool's inputs (#265): module picks the module mode; a missing
// module answers the cross-module overview. The enum is the engine's own
// capability — STATS_MODULE_IDS — closed like the other tools' module
// inputs.
const GET_LIBRARY_STATS_INPUT = z.object({
  module: MODULE_SCHEMA.optional(),
  // They page the TV answer's per-series list; no other answer has one.
  ...PAGE_SHAPE,
});
// Matches the module routes' TMDB id bounds (issues #23/#34). There is no
// title input: the tracked title is what the wanted sweeps match releases
// against, so an agent's own wording would stop every automatic grab.
const TMDB_ID_SCHEMA = z.coerce.number().int().positive().max(2_147_483_647);
const ADD_ITEM_INPUT = z.object({
  tmdbId: TMDB_ID_SCHEMA,
});
// MusicBrainz ids are UUIDs — the same guard the music module's routes put
// on their artist/release MBIDs (#39).
const ARTIST_MBID_SCHEMA = z.string().uuid();
// OpenLibrary keys are OLIDs ("OL26320A"), not UUIDs — the suffix letter
// identifies the entity type (A=author, W=work), the same guards the books
// module's routes put on their metadata routes (#43).
const AUTHOR_KEY_SCHEMA = z.string().regex(/^OL\d+A$/);
const WORK_KEY_SCHEMA = z.string().regex(/^OL\d+W$/);
const ADD_ARTIST_INPUT = z.object({ artistMbid: ARTIST_MBID_SCHEMA });
const ADD_AUTHOR_INPUT = z.object({ authorKey: AUTHOR_KEY_SCHEMA });
const ADD_BOOK_INPUT = z.object({ workKey: WORK_KEY_SCHEMA });
// The artist is a library row like the manage tools' entities; the id to
// give it is an MBID like add_artist's.
const SET_ARTIST_MBID_INPUT = z.object({
  artistId: LIBRARY_ID_SCHEMA,
  artistMbid: ARTIST_MBID_SCHEMA,
  replace: z.boolean().optional(),
});

// The entity kinds set_monitored covers (#220) — the six the REST API
// toggles. The entity decides the module, so there is no redundant module
// parameter and no invalid module+entity combination. Edition-level
// monitoring has no schema support (book_editions carries no monitored
// column) and movie collections keep their REST-only toggle.
const MANAGE_ENTITY_SCHEMA = z.enum(['series', 'movie', 'artist', 'album', 'author', 'book']);
// The entities quality profiles assign to (#205): music per artist, books
// per author — the units those modules grade.
const PROFILE_ENTITY_SCHEMA = z.enum(['series', 'movie', 'artist', 'author']);
// Only the modules that carry a metadata-refresh job (#103/#36).
const REFRESH_MODULE_SCHEMA = z.enum(['tv', 'movies']);

const SET_MONITORED_INPUT = z.object({
  entity: MANAGE_ENTITY_SCHEMA,
  id: LIBRARY_ID_SCHEMA,
  monitored: z.boolean(),
});
const ASSIGN_QUALITY_PROFILE_INPUT = z.object({
  entity: PROFILE_ENTITY_SCHEMA,
  id: LIBRARY_ID_SCHEMA,
  /** Null resets the entity to its module's default profile (#205). */
  profileId: LIBRARY_ID_SCHEMA.nullable(),
});
const LIST_QUALITY_PROFILES_INPUT = z.object({ module: MODULE_SCHEMA });
const TRIGGER_IMPORT_INPUT = z.object({ module: MODULE_SCHEMA });
const TRIGGER_METADATA_REFRESH_INPUT = z.object({ module: REFRESH_MODULE_SCHEMA });
const TRIGGER_REGRADE_INPUT = z.object({ module: MODULE_SCHEMA });
// The grab tool's inputs (#504): module + library id pick the grab service
// and the tracked entity; the handle comes from search_releases.
const GRAB_RELEASE_INPUT = z.object({
  module: MODULE_SCHEMA,
  id: LIBRARY_ID_SCHEMA,
  releaseHandle: z.string().trim().min(1).max(128),
});

/** The per-module profile DTO the list tool validates its rows against. */
const MODULE_PROFILE_DTO = {
  tv: TV_QUALITY_PROFILE_DTO,
  movies: MOVIE_QUALITY_PROFILE_DTO,
  music: MUSIC_QUALITY_PROFILE_DTO,
  books: BOOK_QUALITY_PROFILE_DTO,
} as const;

/** The stat DTO each module's answer is validated against (#265); TV's is paged, in the tool. */
const STATS_MODULE_DTO = {
  movies: STATS_MOVIES_MODULE_DTO,
  music: STATS_MUSIC_MODULE_DTO,
  books: STATS_BOOKS_MODULE_DTO,
} as const;

/** Default search_library cap per entity type; the REST grids paginate none. */
const SEARCH_LIMIT_DEFAULT = 25;
/** Default page size of get_calendar, get_missing and the per-series statistics. */
const PAGE_LIMIT_DEFAULT = 100;
/** Default search_releases cap over the merged fan-out. */
const RELEASE_LIMIT_DEFAULT = 50;
const MS_PER_DAY = 86_400_000;
/** A missing calendar end defaults to 30 days past the start — Sonarr-like. */
const CALENDAR_DEFAULT_WINDOW_DAYS = 30;

/** One page of a full list, with the facts an agent needs to ask for the rest. */
function page<T>(
  items: readonly T[],
  input: { limit?: number; offset?: number },
): { items: T[]; total: number; truncated: boolean } {
  const offset = input.offset ?? 0;
  const end = offset + (input.limit ?? PAGE_LIMIT_DEFAULT);
  return { items: items.slice(offset, end), total: items.length, truncated: items.length > end };
}

/**
 * Best availability first: seeded torrents by seeder count, then releases
 * without a swarm (usenet, feeds that report none), then dead torrents. The
 * fan-out merges in indexer order, so capping it unsorted would show the
 * first indexer's releases and drop everyone else's.
 */
function byAvailability(a: IndexerRelease, b: IndexerRelease): number {
  const score = (release: IndexerRelease): number => release.seeders ?? 0.5;
  return score(b) - score(a);
}

export function createMcpTools(deps: McpToolDeps): McpToolDefinition[] {
  const definitions: McpToolDefinition[] = [
    {
      name: 'search_library',
      description:
        'Text search across the tracked libraries — TV series, movies, music artists and albums, ' +
        'book authors and books. Each hit carries the library id that get_item consumes; pass module ' +
        'to narrow to one media type. Every entity type contributes at most limit hits (default 25), ' +
        'best title matches first; truncated is true when more matched.',
      inputSchema: SEARCH_LIBRARY_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const input = SEARCH_LIBRARY_INPUT.parse(args);
        const response = await deps.librarySearch.search({
          query: input.query,
          module: input.module,
          limit: input.limit ?? SEARCH_LIMIT_DEFAULT,
        });
        return toolResult(LIBRARY_SEARCH_RESPONSE.parse(response));
      },
    },
    {
      name: 'get_item',
      description:
        'Full detail for one tracked entity by module and library id, as search_library returns them. ' +
        'Music and books resolve artist/author and album/book alike from the same id; answers ' +
        'not_found when no tracked entity has the id.',
      inputSchema: GET_ITEM_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const input = GET_ITEM_INPUT.parse(args);
        const now = new Date();
        switch (input.module) {
          case 'tv': {
            const detail = await deps.tvSeriesStore.getSeriesDetail(input.id, now);
            if (detail === null) {
              return toolError('not_found');
            }
            return toolResult(TV_SERIES_DETAIL_DTO.parse(toSeriesDetailDto(detail)));
          }
          case 'movies': {
            const movie = await deps.movieLibraryStore.getMovie(input.id);
            if (movie === null) {
              return toolError('not_found');
            }
            return toolResult(MOVIE_LIBRARY_DETAIL_DTO.parse(toMovieDetailDto(movie)));
          }
          case 'music': {
            // Parent-first: an artist id and an album id are both uuids, so
            // the lookup order is the only disambiguation — at most one
            // extra indexed point query on a miss.
            const artist = await deps.musicLibraryStore.getArtistWithAlbums(input.id);
            if (artist !== null) {
              return toolResult(
                MUSIC_LIBRARY_DETAIL_DTO.parse({
                  artist: toMusicArtistDto(artist.artist),
                  albums: artist.albums.map(toMusicLibraryAlbumDto),
                }),
              );
            }
            const album = await deps.musicLibraryStore.getAlbumWithTracks(input.id);
            if (album === null) {
              return toolError('not_found');
            }
            return toolResult(
              MUSIC_ALBUM_DETAIL_DTO.parse({
                album: toMusicAlbumDto(album.album),
                artistName: album.artistName,
                qualityProfileName: album.qualityProfileName,
                tracks: album.tracks.map(toMusicAlbumTrackDto),
              }),
            );
          }
          case 'books': {
            const author = await deps.booksLibraryStore.getAuthorWithBooks(input.id);
            if (author !== null) {
              return toolResult(BOOK_LIBRARY_DETAIL_DTO.parse(author));
            }
            const book = await deps.booksLibraryStore.getBookWithEditions(input.id);
            if (book === null) {
              return toolError('not_found');
            }
            return toolResult(BOOK_BOOK_DETAIL_DTO.parse(book));
          }
        }
      },
    },
    {
      name: 'get_calendar',
      description:
        'TV episodes airing inside a date window over the tracked library. Bounds accept YYYY-MM-DD ' +
        'or full ISO-8601 timestamps and are read as UTC. A missing start defaults to yesterday in UTC, ' +
        'so the current day is covered in every timezone; a missing end defaults to 30 days after the ' +
        'start (or after today when the start is missing too). Windows are capped at 366 days. Answers ' +
        'at most limit episodes (default 100) by air date; when truncated is true, pass offset for more.',
      inputSchema: GET_CALENDAR_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const input = GET_CALENDAR_INPUT.parse(args);
        const startProvided = input.start !== undefined && input.start.trim() !== '';
        const endProvided = input.end !== undefined && input.end.trim() !== '';
        // An unparseable provided start falls back to "now" for the default
        // end; parseCalendarWindow answers invalid_window for it below.
        const base = startProvided ? new Date(input.start?.trim() ?? '') : new Date();
        const baseTime = Number.isNaN(base.getTime()) ? Date.now() : base.getTime();
        const parsed = parseCalendarWindow({
          // Air dates are stored as midnight UTC of the calendar day. In the
          // evening west of UTC the UTC date is already tomorrow, so
          // starting at it would leave out tonight's episodes.
          start: startProvided
            ? input.start?.trim()
            : new Date(baseTime - MS_PER_DAY).toISOString().slice(0, 10),
          end: endProvided
            ? input.end?.trim()
            : new Date(baseTime + CALENDAR_DEFAULT_WINDOW_DAYS * MS_PER_DAY)
                .toISOString()
                .slice(0, 10),
        });
        if (!parsed.ok) {
          return toolError(parsed.error);
        }
        const episodes = await deps.tvCalendarStore.listEpisodesInWindow(parsed.start, parsed.end);
        const { items, total, truncated } = page(episodes, input);
        return toolResult(
          MCP_CALENDAR_RESPONSE.parse({
            start: parsed.startEcho,
            end: parsed.endEcho,
            episodes: items.map(toCalendarEpisodeDto),
            total,
            truncated,
          }),
        );
      },
    },
    {
      name: 'get_missing',
      description:
        'The tracked TV episodes that are monitored, past their air date, and still missing a file, ' +
        'oldest first. Specials (season 0) are left out. Answers at most limit episodes (default 100); ' +
        'total counts them all, and when truncated is true, pass offset for more.',
      inputSchema: GET_MISSING_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const input = GET_MISSING_INPUT.parse(args);
        const episodes = await deps.tvCalendarStore.listMissingEpisodes(new Date());
        const { items, total, truncated } = page(episodes, input);
        return toolResult(
          MCP_MISSING_RESPONSE.parse({
            episodes: items.map(toCalendarEpisodeDto),
            total,
            truncated,
          }),
        );
      },
    },
    {
      name: 'search_metadata',
      description:
        'Search the metadata provider of a module: TMDB for TV series and movies (answers ' +
        'provider_not_configured until the server has a TMDB API key), MusicBrainz for music ' +
        'artists, OpenLibrary for books.',
      inputSchema: SEARCH_METADATA_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const input = SEARCH_METADATA_INPUT.parse(args);
        switch (input.module) {
          case 'tv': {
            const provider = deps.tvMetadataProvider;
            if (provider === null) {
              return toolError('provider_not_configured');
            }
            return providerSearch(() => provider.searchSeries(input.query), TV_METADATA_SEARCH_HIT);
          }
          case 'movies': {
            const provider = deps.movieMetadataProvider;
            if (provider === null) {
              return toolError('provider_not_configured');
            }
            return providerSearch(() => provider.searchMovies(input.query), MOVIE_METADATA_SEARCH_HIT);
          }
          case 'music': {
            const provider = deps.musicMetadataProvider;
            return providerSearch(() => provider.searchArtists(input.query), MUSIC_METADATA_SEARCH_HIT);
          }
          case 'books': {
            const provider = deps.booksMetadataProvider;
            return providerSearch(() => provider.searchBooks(input.query), BOOK_METADATA_SEARCH_HIT);
          }
        }
      },
    },
    {
      name: 'search_releases',
      description:
        'Search the configured indexers for releases of a media module — the same fan-out the ' +
        'module release-search routes use. Answers at most limit releases (default 50), best seeded ' +
        'first; total counts them all. Download links are left out because they can carry indexer ' +
        'credentials; each result carries a releaseHandle that grab_release consumes to grab ' +
        'exactly that release. Answers indexer_search_unavailable when the server has no indexer ' +
        'search wired.',
      inputSchema: SEARCH_RELEASES_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args, ctx) => {
        const input = SEARCH_RELEASES_INPUT.parse(args);
        const indexerSearch = deps.indexerSearch;
        if (!indexerSearch) {
          return toolError('indexer_search_unavailable');
        }
        const response = await indexerSearch.search({
          query: input.query,
          mediaType: input.module,
        });
        const { items, total, truncated } = page([...response.results].sort(byAvailability), {
          limit: input.limit ?? RELEASE_LIMIT_DEFAULT,
        });
        // Issue #504's handoff: every returned release gets a handle that
        // resolves back to its full snapshot — grab_release consumes it, so
        // the credential-bearing fields stay server-side. The handles bind
        // to the searching user; the endpoint itself stays stateless.
        const results = await Promise.all(
          items.map(async (release) => ({
            ...release,
            releaseHandle: await putReleaseHandle(deps.releaseHandles, {
              userId: ctx?.userId ?? '',
              release,
            }),
          })),
        );
        // The parse is what drops downloadUrl and guid (see MCP_RELEASE).
        return toolResult(
          MCP_RELEASE_SEARCH_RESPONSE.parse({
            results,
            errors: response.errors,
            total,
            truncated,
          }),
        );
      },
    },
    {
      name: 'get_library_stats',
      description:
        'Library statistics — the figures the Statistics page shows, through ' +
        'the same service the REST routes run. Without module it answers the ' +
        'cross-module overview: every visible module\'s shared stat set (have, ' +
        'missing, percent complete, monitored, titles, added-per-month, decades, ' +
        'quality distribution, and the 30-day grab/import pipeline), the pipeline ' +
        'totals, and the libraries list — which admin tokens only, like the REST ' +
        'route. With module it answers that module\'s full stat set: the shared ' +
        'figures plus its own (series, seasons, episodes and per-series completion ' +
        'for tv; movies and collections for movies; artists, albums, tracks and ' +
        'playtime for music; authors, books and editions for books). The per-series ' +
        'list is sorted by title and holds at most limit series (default 100); its ' +
        'total counts them all, and when its truncated is true, pass offset for more. ' +
        'limit and offset change nothing else. A hidden ' +
        'module is left out of the overview and still answers here, like ' +
        '/stats/:module. Answers not_found for a module id the registry does not ' +
        'know.',
      inputSchema: GET_LIBRARY_STATS_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args, ctx) => {
        const input = GET_LIBRARY_STATS_INPUT.parse(args);
        try {
          if (input.module === undefined) {
            // The overview's libraries section is admin-only information (the
            // /libraries route's posture, #63), so the role goes to the service
            // exactly like the REST route passes it (#628's rule); a missing
            // context fails closed to the user view.
            const overview = await deps.stats.overview(ctx?.role === 'admin');
            return toolResult(STATS_OVERVIEW_RESPONSE_DTO.parse(overview));
          }
          const moduleStats = await deps.stats.moduleStats(input.module);
          if (input.module === 'tv') {
            const tvStats = STATS_TV_MODULE_DTO.parse(moduleStats);
            return toolResult(
              MCP_STATS_TV_MODULE_RESPONSE.parse({
                ...tvStats,
                perSeriesCompletion: page(tvStats.perSeriesCompletion, input),
              }),
            );
          }
          return toolResult(STATS_MODULE_DTO[input.module].parse(moduleStats));
        } catch (error) {
          const reason = statsToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
      },
    },
    {
      name: 'add_series',
      description:
        'Track a new TV series from TMDB: the provider id (search_metadata returns it) becomes ' +
        'a monitored, tracked series — seasons and episodes seeded from TMDB, so aired episodes ' +
        'without files show in get_missing immediately. Admin tokens only. Re-adding an ' +
        'already-tracked series is idempotent: created is false and the existing item comes ' +
        'back. When episodesSeeded is false, TMDB failed part-way: the series is tracked, and ' +
        'adding it again later fetches the rest. Answers provider_not_configured without a TMDB ' +
        'API key, not_found when the provider does not know the id, title_conflict when the ' +
        'library holds a series with the same title but no TMDB id that may be this one — it ' +
        'has to be identified in the web UI first.',
      inputSchema: ADD_ITEM_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ADD_ITEM_INPUT.parse(args);
        let outcome: AddSeriesOutcome;
        try {
          outcome = await deps.addRequest.addSeries(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'provider_not_configured':
            return toolError('provider_not_configured');
          case 'not_found':
            return toolError('not_found');
          case 'title_conflict':
            return toolError('title_conflict');
          case 'tracked':
            return toolResult(
              MCP_ADD_SERIES_RESPONSE.parse({
                created: outcome.created,
                episodesSeeded: outcome.episodesSeeded,
                series: toSeriesDetailDto(outcome.detail),
              }),
            );
        }
      },
    },
    {
      name: 'add_movie',
      description:
        'Track a new movie from TMDB: the provider id (search_metadata returns it) becomes a ' +
        'monitored, tracked movie — linked to its franchise collection when TMDB reports one — ' +
        'so it shows in the missing and wanted views until a file is imported. Admin tokens ' +
        'only. Re-adding an already-tracked movie is idempotent: created is false and the ' +
        'existing item comes back. Answers provider_not_configured without a TMDB API key, ' +
        'not_found when the provider does not know the id, title_conflict when the library ' +
        'holds a movie with the same title but no TMDB id that may be this one — it has to be ' +
        'identified in the web UI first.',
      inputSchema: ADD_ITEM_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ADD_ITEM_INPUT.parse(args);
        let outcome: AddMovieOutcome;
        try {
          outcome = await deps.addRequest.addMovie(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'provider_not_configured':
            return toolError('provider_not_configured');
          case 'not_found':
            return toolError('not_found');
          case 'title_conflict':
            return toolError('title_conflict');
          case 'tracked':
            return toolResult(
              MCP_ADD_MOVIE_RESPONSE.parse({
                created: outcome.created,
                movie: toMovieDetailDto(outcome.detail),
              }),
            );
        }
      },
    },
    {
      name: 'add_artist',
      description:
        'Track a music artist from MusicBrainz: the MBID (search_metadata returns it) becomes ' +
        'a monitored, tracked artist, and every release group the library lacks is added as a ' +
        'file-less album that auto-search starts downloading. Admin tokens only. An artist that is ' +
        'already tracked answers created: false, but its missing albums are added and downloaded ' +
        'all the same — use search_library and get_item to only check what is there. albumsAdded ' +
        'counts them. An artist gets one album per title. When albumsSeeded is false, MusicBrainz ' +
        'failed: the artist is tracked, and only adding it again later fetches the albums. Answers ' +
        'not_found when the provider does not know the id, title_conflict when the library holds ' +
        'an artist with the same name but no MusicBrainz id that may be this one. To settle that, ' +
        'the user gives the artist its MusicBrainz id with set_artist_mbid, and adds it again.',
      inputSchema: ADD_ARTIST_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ADD_ARTIST_INPUT.parse(args);
        let outcome: AddArtistOutcome;
        try {
          outcome = await deps.addRequest.addArtist(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'not_found':
            return toolError('not_found');
          case 'title_conflict':
            return toolError('title_conflict');
          case 'tracked':
            return toolResult(
              MCP_ADD_ARTIST_RESPONSE.parse({
                created: outcome.created,
                albumsSeeded: outcome.albumsSeeded,
                albumsAdded: outcome.albumsAdded,
                artist: {
                  artist: toMusicArtistDto(outcome.detail.artist),
                  albums: outcome.detail.albums.map(toMusicLibraryAlbumDto),
                },
              }),
            );
        }
      },
    },
    {
      name: 'set_artist_mbid',
      description:
        'Give a tracked music artist its MusicBrainz id in Mediarr (#642): the id add_artist\'s ' +
        'title_conflict asks for, and what links the artist to its provider. Admin tokens only. ' +
        'The artistId is the library row search_library answers; the artistMbid is the MBID ' +
        'search_metadata returns. An artist identified already keeps its id and answers ' +
        'already_set with the id it carries; pass replace: true only when the user confirms that ' +
        'this id is wrong. Answers artist_not_found when no artist carries that library id, ' +
        'not_found when MusicBrainz has no artist with the MBID, mbid_conflict when another ' +
        'artist holds it. ' +
        'After a set, add_artist the same MBID: the artist answers tracked, and the albums it ' +
        'lacks are added and downloaded.',
      inputSchema: SET_ARTIST_MBID_INPUT.shape,
      // `replace` overwrites the id that is there.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = SET_ARTIST_MBID_INPUT.parse(args);
        let outcome: SetArtistMbidOutcome;
        try {
          outcome = await deps.addRequest.setArtistMbid(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'not_found':
            return toolError('artist_not_found');
          case 'unknown_mbid':
            return toolError('not_found');
          case 'conflict':
            return toolError('mbid_conflict');
          case 'set':
          case 'already_set':
            return toolResult(
              MCP_SET_ARTIST_MBID_RESPONSE.parse({
                status: outcome.status,
                musicbrainzMbid: outcome.musicbrainzMbid,
              }),
            );
        }
      },
    },
    {
      name: 'add_author',
      description:
        'Track a book author from OpenLibrary: the author key (an OLID ending in A) becomes a ' +
        'monitored, tracked author, and the first page of the bibliography (up to 100 works) is ' +
        'added as file-less books that auto-search starts downloading. Admin tokens only. An ' +
        'author that is already tracked answers created: false, but the missing books are added ' +
        'and downloaded all the same — use search_library and get_item to only check what is ' +
        'there. booksAdded counts them. When booksSeeded is false, OpenLibrary failed: the author ' +
        'is tracked, and only adding it again later fetches the books. Answers not_found when the ' +
        'provider does not know the key, title_conflict when the library holds an author with the ' +
        'same name whose books do not show whether it is this one. Mediarr has no way to settle ' +
        'that yet, so report it to the user instead of retrying.',
      inputSchema: ADD_AUTHOR_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ADD_AUTHOR_INPUT.parse(args);
        let outcome: AddAuthorOutcome;
        try {
          outcome = await deps.addRequest.addAuthor(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'not_found':
            return toolError('not_found');
          case 'title_conflict':
            return toolError('title_conflict');
          case 'tracked':
            return toolResult(
              MCP_ADD_AUTHOR_RESPONSE.parse({
                created: outcome.created,
                booksSeeded: outcome.booksSeeded,
                booksAdded: outcome.booksAdded,
                author: outcome.detail,
              }),
            );
        }
      },
    },
    {
      name: 'add_book',
      description:
        'Track a new book from OpenLibrary: the work key (an OLID ending in W, which ' +
        'search_metadata returns) becomes a monitored, tracked book under its author — created ' +
        'with no editions, so auto-search starts looking for it; edition attribution is left to ' +
        'the import engine. Admin tokens only. Re-adding an already-tracked book is idempotent: ' +
        'created is false and the existing item comes back. When authorMonitored is false, ' +
        'auto-search skips the book until the user monitors its author in the web UI. Answers ' +
        'not_found when the provider does not know the key, ambiguous_author when the work names ' +
        'no single author, title_conflict when the library already holds a book with the same ' +
        'title, or an author with the same name, that may be this one. Mediarr has no way to ' +
        'settle that yet, so report it to the user instead of retrying.',
      inputSchema: ADD_BOOK_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ADD_BOOK_INPUT.parse(args);
        let outcome: AddBookOutcome;
        try {
          outcome = await deps.addRequest.addBook(input);
        } catch (error) {
          const reason = metadataToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        switch (outcome.status) {
          case 'not_found':
            return toolError('not_found');
          case 'ambiguous_author':
            return toolError('ambiguous_author');
          case 'title_conflict':
            return toolError('title_conflict');
          case 'tracked':
            return toolResult(
              MCP_ADD_BOOK_RESPONSE.parse({
                created: outcome.created,
                authorMonitored: outcome.authorMonitored,
                book: outcome.detail,
              }),
            );
        }
      },
    },
    {
      name: 'set_monitored',
      description:
        'Set or clear an entity\'s monitored flag — the toggle the web UI\'s library pages use. ' +
        'entity picks the kind: series (tv), movie (movies), artist or album (music), author or ' +
        'book (books). Monitored entities feed the wanted and auto-search sweeps; unmonitored ' +
        'ones are skipped until re-enabled. Admin tokens only. Answers an <entity>_not_found ' +
        'code (series_not_found, album_not_found, …) when no such entity has the id.',
      inputSchema: SET_MONITORED_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = SET_MONITORED_INPUT.parse(args);
        try {
          await deps.manage.setMonitored(input.entity, input.id, input.monitored);
        } catch (error) {
          const reason = manageToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        return toolResult(
          MCP_SET_MONITORED_RESPONSE.parse({ id: input.id, monitored: input.monitored }),
        );
      },
    },
    {
      name: 'assign_quality_profile',
      description:
        'Assign a quality profile to an entity — the profile deciding which qualities the wanted ' +
        'searches and regrades accept. entity picks the kind: series (tv), movie (movies), artist ' +
        '(music), author (books) — music and books assign per artist/author, the units those ' +
        'modules grade. profileId comes from list_quality_profiles; null resets the entity to its ' +
        'module\'s default profile. Like the REST path, the assignment queues the module\'s ' +
        're-grade sweep. Admin tokens only. Answers <entity>_not_found or unknown_profile.',
      inputSchema: ASSIGN_QUALITY_PROFILE_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = ASSIGN_QUALITY_PROFILE_INPUT.parse(args);
        let profileId: string | null;
        try {
          profileId = await deps.manage.assignQualityProfile(
            input.entity,
            input.id,
            input.profileId,
          );
        } catch (error) {
          const reason = manageToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
        return toolResult(
          MCP_ASSIGN_QUALITY_PROFILE_RESPONSE.parse({ id: input.id, profileId }),
        );
      },
    },
    {
      name: 'list_quality_profiles',
      description:
        'List a module\'s quality profiles — id, name, isDefault, the accepted qualities and ' +
        'upgradeAllowed. assign_quality_profile consumes the ids; the seeded default ("Any") is ' +
        'what a null assignment falls back to. Admin tokens only.',
      inputSchema: LIST_QUALITY_PROFILES_INPUT.shape,
      annotations: { readOnlyHint: true },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = LIST_QUALITY_PROFILES_INPUT.parse(args);
        const profiles = await deps.manage.listQualityProfiles(input.module);
        // The parse validates the rows against the module's criteria
        // schema — stored rows are always written by the profile service,
        // so a failure here means data corruption and the guard answers it.
        const schema = MODULE_PROFILE_DTO[input.module];
        return toolResult(z.array(schema).parse(profiles));
      },
    },
    {
      name: 'trigger_import',
      description:
        'Queue a module\'s library import — turns the items already synced from the media servers ' +
        'into library entries, matching tracked ones and creating the rest. It neither scans the ' +
        'disk nor syncs the media servers first. The same job the web UI triggers and the ' +
        'post-sync chain queues: a trigger ' +
        'meeting a running import collapses into it or queues one follow-up pass, so repeat ' +
        'calls cannot amplify work. Admin tokens only. Answers jobId — the id of the job that ' +
        'will run.',
      inputSchema: TRIGGER_IMPORT_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = TRIGGER_IMPORT_INPUT.parse(args);
        const jobId = await deps.manage.triggerImport(input.module);
        return toolResult(SYNC_JOB_DTO.parse({ jobId }));
      },
    },
    {
      name: 'trigger_metadata_refresh',
      description:
        'Queue a module\'s metadata-refresh sweep — updates tracked series and movie metadata ' +
        'from TMDB. Only tv and movies have one. Without a TMDB API key the job would be a ' +
        'no-op and the tool answers provider_not_configured. Admin tokens only. Answers jobId.',
      inputSchema: TRIGGER_METADATA_REFRESH_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = TRIGGER_METADATA_REFRESH_INPUT.parse(args);
        try {
          const jobId = await deps.manage.triggerMetadataRefresh(input.module);
          return toolResult(SYNC_JOB_DTO.parse({ jobId }));
        } catch (error) {
          const reason = manageToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
      },
    },
    {
      name: 'trigger_regrade',
      description:
        'Queue a module\'s re-grade sweep — re-parses the quality tokens of tracked files and ' +
        'rewrites the stored quality where it differs. Idempotent; the same job profile edits ' +
        'queue best-effort, and the fixed job id collapses concurrent triggers into one. Admin ' +
        'tokens only. Answers jobId.',
      inputSchema: TRIGGER_REGRADE_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = TRIGGER_REGRADE_INPUT.parse(args);
        const jobId = await deps.manage.triggerRegrade(input.module);
        return toolResult(SYNC_JOB_DTO.parse({ jobId }));
      },
    },
    {
      name: 'grab_release',
      description:
        'Push a release returned by search_releases into the module\'s download client — the ' +
        'manual grab the web UI\'s release search performs, through the same grab service: the ' +
        'module\'s default download client takes the release and the import sweep later places ' +
        'the files. releaseHandle comes from search_releases and expires with it — a grab ' +
        'answering release_expired means search again. module + id name the tracked entity the ' +
        'release is grabbed for: the same library ids search_library and get_item use. Admin ' +
        'tokens only. The download link itself never appears in tool output.',
      inputSchema: GRAB_RELEASE_INPUT.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: async (args, ctx) => {
        if (ctx?.role !== 'admin') {
          return toolError('forbidden');
        }
        const input = GRAB_RELEASE_INPUT.parse(args);
        try {
          const outcome = await deps.grab.grab(
            input.module,
            input.id,
            input.releaseHandle,
            ctx?.userId ?? '',
          );
          return toolResult(MCP_GRAB_RESPONSE.parse(outcome));
        } catch (error) {
          const reason = grabToolError(error);
          if (reason !== null) {
            return toolError(reason);
          }
          throw error;
        }
      },
    },
  ];

  // The guard: the SDK would surface a thrown error's message to the agent
  // verbatim, so anything that escapes a tool's known-error mapping becomes
  // a static internal_error here, logged server-side instead.
  return definitions.map((tool) => ({
    ...tool,
    run: async (
      args: Record<string, unknown>,
      ctx?: McpToolContext | null,
    ): Promise<CallToolResult> => {
      try {
        const result = await tool.run(args, ctx);
        return ctx?.role === 'admin' ? result : withoutPaths(result);
      } catch (error) {
        deps.logger.error({ err: error }, `MCP tool ${tool.name} failed`);
        return toolError('internal_error');
      }
    },
  }));
}