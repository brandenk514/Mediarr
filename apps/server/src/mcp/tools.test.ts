/**
 * Tool-layer tests for the MCP tools: the read tools (issue #217, M16
 * slice C), the add mutations (issue #218, slice D) and the manage
 * mutations (issue #220, slice E) — per-tool behaviour against fake
 * stores/providers/services, the mutation tools' admin role gates and
 * idempotent outcomes, the error paths and the internal-failure guard. The
 * same fake-seam discipline the module router tests use. The registration
 * shape over the real SDK (names, converted JSON schemas, annotations) is
 * asserted in routes.test.ts, where the transport runs.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  STATS_QUALITY_UNGRADED,
  type McpStatsTvModuleResponse,
  type StatsMoviesModuleDto,
  type StatsModuleStatsDto,
  type StatsOverviewResponseDto,
  type StatsPipelineDto,
  type StatsTvModuleDto,
} from '@mediarr/shared';
import { BooksMetadataError } from '@mediarr/module-books';
import { MovieMetadataError } from '@mediarr/module-movies';
import { MusicMetadataError } from '@mediarr/module-music';
import {
  TvMetadataError,
  type TvMissingEpisodeRow,
  type TvSeriesDetailRow,
} from '@mediarr/module-tv';
import type {
  MusicAlbumStatsRow,
  MusicAlbumTrackRow,
  MusicArtistLibraryRow,
} from '@mediarr/module-music';
import type { MovieDetailRow } from '@mediarr/module-movies';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError } from '../grabs/service.js';
import type { Logger } from '../lib/logger.js';
import { ManagementError } from '../management/service.js';
import { QualityProfileError } from '../quality-profiles/service.js';
import { StatsError, type StatsModuleResponseDto } from '../stats/service.js';
import type {
  AddArtistOutcome,
  AddAuthorOutcome,
  AddBookOutcome,
  AddMovieOutcome,
  AddSeriesOutcome,
  SetArtistMbidOutcome,
} from './add-request.js';
import type { McpManageService } from './manage.js';
import { McpGrabError } from './grab.js';
import type { ReleaseHandleStore } from './release-handle.js';
import {
  createMcpTools,
  type McpToolContext,
  type McpToolDefinition,
  type McpToolDeps,
} from './tools.js';

// RFC-4122 v4-shaped ids: z.string().uuid() guards every library id the
// tools accept, and the fixtures stay readable.
const SERIES_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MOVIE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const ARTIST_ID = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f';
const ALBUM_ID = 'd4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80';
const TRACK_ID = 'e5f6a7b8-c9d0-4e1f-8a3b-4c5d6e7f8091';
const AUTHOR_ID = 'f6a7b8c9-d0e1-4f2a-9b4c-5d6e7f8091a2';
const BOOK_ID = 'a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3';
const EDITION_ID = 'b8c9d0e1-f2a3-4b4c-9d6e-7f8091a2b3c4';
const EPISODE_ID = 'c9d0e1f2-a3b4-4c5d-8e7f-8091a2b3c4d5';
const PROFILE_ID = 'd5e6f7a8-b9c0-4d1e-8f9a-4b5c6d7e8f90';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const CREATED_AT_ISO = '2026-01-01T00:00:00.000Z';

function seriesDetail(): TvSeriesDetailRow {
  return {
    series: {
      id: SERIES_ID,
      title: 'Severance',
      tmdbId: 95557,
      monitored: true,
      qualityProfileId: null,
      qualityProfileName: null,
      overview: null,
      posterUrl: null,
      backdropPath: null,
      mediaItemId: null,
      mediaItemBackdropKey: null,
      coverVersion: null,
      backdropVersion: null,
      status: 'Returning Series',
      network: null,
      firstAiredAt: null,
      path: null,
    },
    stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
    bestQuality: null,
    episodes: [],
  };
}

function movieDetail(): MovieDetailRow {
  return {
    id: MOVIE_ID,
    tmdbId: 27205,
    title: 'Inception',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    backdropPath: null,
    year: 2010,
    theatricalReleaseDate: null,
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    mediaItemBackdropKey: null,
    coverVersion: null,
    backdropVersion: null,
    filePath: null,
    quality: null,
    createdAt: CREATED_AT,
    qualityProfileName: null,
    collectionId: null,
    collectionName: null,
    collectionMonitored: null,
  };
}

function artistRow(): MusicArtistLibraryRow {
  return {
    id: ARTIST_ID,
    artworkVersion: null,
    albumCover: null,
    artistMbid: 'b10bbbfc-cf9e-42d4-a682-388eaa2304e4',
    name: 'Radiohead',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    mediaItemThumbKey: null,
    createdAt: CREATED_AT,
  };
}

function albumRow(): MusicAlbumStatsRow {
  return {
    id: ALBUM_ID,
    artworkVersion: null,
    artistId: ARTIST_ID,
    title: 'OK Computer',
    releaseMbid: null,
    releaseGroupId: null,
    year: 1997,
    monitored: true,
    mediaItemId: null,
    mediaItemThumbKey: null,
    quality: null,
    trackCount: 1,
    tracksWithFile: 0,
    missing: true,
    createdAt: CREATED_AT,
  };
}

function trackRow(): MusicAlbumTrackRow {
  return {
    id: TRACK_ID,
    albumId: ALBUM_ID,
    discNumber: 1,
    trackNumber: 1,
    title: 'Airbag',
    durationMs: 282_000,
    isrc: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    canPlay: false,
  };
}

function calendarEpisode(
  overrides: Partial<TvMissingEpisodeRow> = {},
): TvMissingEpisodeRow {
  return {
    episodeId: EPISODE_ID,
    seriesId: SERIES_ID,
    seriesTitle: 'Severance',
    seasonNumber: 1,
    episodeNumber: '4',
    title: null,
    airDate: new Date('2026-12-15T00:00:00.000Z'),
    stillUrl: null,
    monitored: true,
    mediaItemId: null,
    filePath: null,
    libraryFileGone: false,
    quality: null,
    seriesPosterUrl: null,
    seriesBackdropPath: null,
    seriesCoverVersion: null,
    seriesBackdropVersion: null,
    ...overrides,
  };
}

// Books library reads return DTO-shaped results (the store's naming note),
// so the book fakes are plain DTO objects.
const bookAuthor = {
  id: AUTHOR_ID,
  authorKey: 'OL1A',
  name: 'Ursula K. Le Guin',
  sortName: null,
  monitored: true,
  path: null,
  qualityProfileId: null,
  createdAt: CREATED_AT_ISO,
};
const book = {
  id: BOOK_ID,
  authorId: AUTHOR_ID,
  title: 'A Wizard of Earthsea',
  workKey: 'OL1W',
  year: 1968,
  monitored: true,
  coverUrl: null,
  hasFile: false,
  formats: [],
  missing: true,
  createdAt: CREATED_AT_ISO,
};
const bookEdition = {
  id: EDITION_ID,
  bookId: BOOK_ID,
  editionKey: 'OL1M',
  isbn10: null,
  isbn13: '9780553262551',
  format: 'epub',
  mediaItemId: null,
  filePath: null,
  quality: null,
};

const libraryHit = {
  module: 'tv' as const,
  type: 'series' as const,
  id: SERIES_ID,
  title: 'Severance',
  context: null,
  year: null,
  monitored: true,
};
const tvHit = {
  tmdbId: 95557,
  title: 'Severance',
  overview: null,
  posterUrl: null,
  firstAiredAt: null,
};
const movieHit = {
  tmdbId: 27205,
  title: 'Inception',
  originalTitle: null,
  overview: null,
  posterUrl: null,
  releaseDate: null,
};
const musicHit = {
  artistMbid: 'b10bbbfc-cf9e-42d4-a682-388eaa2304e4',
  name: 'Radiohead',
  disambiguation: null,
  score: 100,
};
const bookHit = {
  workKey: 'OL1W',
  editionKey: null,
  title: 'A Wizard of Earthsea',
  authorNames: ['Ursula K. Le Guin'],
  firstPublishYear: 1968,
  coverImageUrl: null,
};
const indexerRelease = {
  title: 'Severance S01E04 1080p',
  size: 1_234_567,
  seeders: 4,
  leechers: 0,
  downloadUrl: 'magnet:xt=urn:btih:abc',
  guid: 'abc',
  category: 5040,
};

/** The neutral grab outcome (#504): a valid MCP_GRAB_RESPONSE payload the
 * neutral stub answers, so registration-level calls succeed like the other
 * neutral stubs. */
function neutralGrabOutcome() {
  return {
    module: 'tv' as const,
    id: SERIES_ID,
    title: 'Severance S01E04 1080p',
    size: 1_234_567,
    seeders: 4,
    category: 5040,
    clientId: 'client-1',
    clientName: 'Transmission',
    torrentId: 'abc',
    status: 'sent' as const,
    reason: null,
    createdAt: CREATED_AT_ISO,
  };
}

/** In-memory release-handle store fake (#504): the mint/resolve surface
 * without Redis; the tests read `values` to assert what search minted. */
function fakeReleaseHandleStore(): ReleaseHandleStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    async get(handle) {
      return values.get(handle) ?? null;
    },
    async put(handle, value) {
      values.set(handle, value);
    },
  };
}

/** The neutral stats answers (#265): empty-but-valid payloads the shared
 * DTOs accept, shaped per module like the service's — the registration
 * shape and neutral tool runs succeed with them. */
function neutralStatsOverview(): StatsOverviewResponseDto {
  return {
    modules: [],
    totals: {
      grabbed: 0,
      imported: 0,
      downloading: 0,
      failed: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 },
    },
    libraries: [],
  };
}

function neutralModuleStats(moduleId: string): StatsModuleResponseDto {
  const shared = {
    moduleId,
    have: 0,
    missing: 0,
    percent: null,
    monitored: 0,
    titles: 0,
    unmatched: 0,
    addedPerMonth: [],
    decades: [],
    titlesWithoutYear: 0,
    quality: [],
    pipeline: {
      grabbed: 0,
      imported: 0,
      downloading: 0,
      failed: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 },
    },
  };
  switch (moduleId) {
    case 'tv':
      return {
        ...shared,
        unit: 'episodes',
        series: 0,
        seasons: 0,
        episodes: 0,
        episodesAiringInNext7Days: 0,
        perSeriesCompletion: [],
      };
    case 'movies':
      return {
        ...shared,
        unit: 'movies',
        movies: 0,
        collections: 0,
        monitoredCollections: 0,
      };
    case 'music':
      return {
        ...shared,
        unit: 'albums',
        artists: 0,
        albums: 0,
        tracks: 0,
        playtimeMs: 0,
      };
    default:
      return {
        ...shared,
        unit: 'books',
        authors: 0,
        books: 0,
        editions: 0,
        booksWithoutFiles: 0,
      };
  }
}

/** Neutral stubs: transport-level tests never drive a tool, and the
 * behaviour tests override exactly what they assert on. */
function stubDeps(overrides: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    librarySearch: { search: async () => ({ results: [], truncated: false }) },
    tvSeriesStore: { getSeriesDetail: async () => null },
    tvCalendarStore: {
      listEpisodesInWindow: async () => [],
      listMissingEpisodes: async () => [],
    },
    movieLibraryStore: { getMovie: async () => null },
    musicLibraryStore: {
      getArtistWithAlbums: async () => null,
      getAlbumWithTracks: async () => null,
    },
    booksLibraryStore: {
      getAuthorWithBooks: async () => null,
      getBookWithEditions: async () => null },
    tvMetadataProvider: null,
    movieMetadataProvider: null,
    musicMetadataProvider: {
      searchArtists: async () => [],
      getArtist: async () => null,
      searchReleaseGroups: async () => [],
      listReleaseGroups: async () => [],
      getAlbum: async () => null,
      getRelease: async () => null,
    },
    booksMetadataProvider: {
      searchBooks: async () => [],
      getAuthor: async () => null,
      getWork: async () => null,
      getEdition: async () => null,
      getEditionByIsbn: async () => null,
      getWorkEditions: async () => [],
    },
    /** Neutral add stub: the add-tool tests override what they assert on. */
    addRequest: {
      addSeries: async () => ({ status: 'provider_not_configured' }),
      addMovie: async () => ({ status: 'provider_not_configured' }),
      addArtist: async () => ({ status: 'not_found' }),
      setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: '' }),
      addAuthor: async () => ({ status: 'not_found' }),
      addBook: async () => ({ status: 'not_found' }),
    },
    /** Neutral manage stub: the manage-tool tests override what they assert on. */
    manage: {
      setMonitored: async () => {},
      assignQualityProfile: async () => null,
      listQualityProfiles: async () => [],
      triggerImport: async () => 'job-id',
      triggerMetadataRefresh: async () => 'job-id',
      triggerRegrade: async () => 'job-id',
    },
    /** Neutral grab stub (#504): the grab-tool tests override what they assert on. */
    grab: { grab: async () => neutralGrabOutcome() },
    /** In-memory handle store (#504): mint/resolve without Redis. */
    releaseHandles: fakeReleaseHandleStore(),
    /** Neutral stats stub (#265): empty-but-valid answers; the stats-tool
     * tests override what they assert on. */
    stats: {
      overview: async () => neutralStatsOverview(),
      moduleStats: async (moduleId) => neutralModuleStats(moduleId),
    },
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    ...overrides,
  };
}

function tool(deps: McpToolDeps, name: string): McpToolDefinition {
  const found = createMcpTools(deps).find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`tool ${name} is not registered`);
  }
  return found;
}

function payload(result: CallToolResult): unknown {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  return JSON.parse(text);
}

function expectToolError(result: CallToolResult, code: string): void {
  expect(result.isError).toBe(true);
  expect(payload(result)).toEqual({ error: code });
}

describe('MCP read tools (issue #217)', () => {
  describe('registration', () => {
    it('registers the read, add, manage and grab tools in order, each with an agent-facing description', () => {
      const tools = createMcpTools(stubDeps());
      expect(tools.map((t) => t.name)).toEqual([
        'search_library',
        'get_item',
        'get_calendar',
        'get_missing',
        'search_metadata',
        'search_releases',
        'get_library_stats',
        'add_series',
        'add_movie',
        'add_artist',
        'set_artist_mbid',
        'add_author',
        'add_book',
        'set_monitored',
        'assign_quality_profile',
        'list_quality_profiles',
        'trigger_import',
        'trigger_metadata_refresh',
        'trigger_regrade',
        'grab_release',
      ]);
      for (const definition of tools) {
        expect(definition.description.length).toBeGreaterThan(0);
      }
    });

    it('exposes the input shapes', () => {
      const tools = createMcpTools(stubDeps());
      const shapeOf = (name: string): string[] =>
        Object.keys(tools.find((t) => t.name === name)?.inputSchema ?? {});
      expect(shapeOf('search_library')).toEqual(['query', 'module', 'limit']);
      expect(shapeOf('get_item')).toEqual(['module', 'id']);
      expect(shapeOf('get_calendar')).toEqual(['start', 'end', 'limit', 'offset']);
      expect(shapeOf('get_missing')).toEqual(['limit', 'offset']);
      expect(shapeOf('search_metadata')).toEqual(['module', 'query']);
      expect(shapeOf('search_releases')).toEqual(['query', 'module', 'limit']);
      expect(shapeOf('get_library_stats')).toEqual(['module', 'limit', 'offset']);
      expect(shapeOf('add_series')).toEqual(['tmdbId']);
      expect(shapeOf('add_movie')).toEqual(['tmdbId']);
      expect(shapeOf('add_artist')).toEqual(['artistMbid']);
      expect(shapeOf('add_author')).toEqual(['authorKey']);
      expect(shapeOf('add_book')).toEqual(['workKey']);
      expect(shapeOf('set_monitored')).toEqual(['entity', 'id', 'monitored']);
      expect(shapeOf('assign_quality_profile')).toEqual(['entity', 'id', 'profileId']);
      expect(shapeOf('list_quality_profiles')).toEqual(['module']);
      expect(shapeOf('trigger_import')).toEqual(['module']);
      expect(shapeOf('trigger_metadata_refresh')).toEqual(['module']);
      expect(shapeOf('trigger_regrade')).toEqual(['module']);
      expect(shapeOf('grab_release')).toEqual(['module', 'id', 'releaseHandle']);
    });
  });

  describe('search_library', () => {
    it('passes the query, module filter and limit to the library search', async () => {
      const search = vi.fn(async () => ({ results: [libraryHit], truncated: true }));
      const deps = stubDeps({ librarySearch: { search } });

      const result = await tool(deps, 'search_library').run({
        query: 'severance',
        module: 'tv',
        limit: 5,
      });

      expect(search).toHaveBeenCalledWith({ query: 'severance', module: 'tv', limit: 5 });
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toEqual({ results: [libraryHit], truncated: true });
    });

    it('defaults the per-entity-type limit to 25', async () => {
      const search = vi.fn(async () => ({ results: [], truncated: false }));
      const deps = stubDeps({ librarySearch: { search } });

      await tool(deps, 'search_library').run({ query: 'severance' });

      expect(search).toHaveBeenCalledWith({ query: 'severance', module: undefined, limit: 25 });
    });
  });

  describe('get_item', () => {
    it('returns the series detail for tv ids', async () => {
      const getSeriesDetail = vi.fn(async () => seriesDetail());
      const deps = stubDeps({ tvSeriesStore: { getSeriesDetail } });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: SERIES_ID });

      expect(getSeriesDetail).toHaveBeenCalledWith(SERIES_ID, expect.any(Date));
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toMatchObject({
        id: SERIES_ID,
        title: 'Severance',
        stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
        seasons: [],
      });
    });

    it('returns the movie detail for movies ids', async () => {
      const getMovie = vi.fn(async () => movieDetail());
      const deps = stubDeps({ movieLibraryStore: { getMovie } });

      const result = await tool(deps, 'get_item').run({ module: 'movies', id: MOVIE_ID });

      expect(getMovie).toHaveBeenCalledWith(MOVIE_ID);
      expect(payload(result)).toMatchObject({ id: MOVIE_ID, title: 'Inception', year: 2010 });
    });

    it('resolves music ids artist-first and stops at the artist hit', async () => {
      const getArtistWithAlbums = vi.fn(async () => ({
        artist: artistRow(),
        albums: [albumRow()],
      }));
      const getAlbumWithTracks = vi.fn(async () => null);
      const deps = stubDeps({
        musicLibraryStore: { getArtistWithAlbums, getAlbumWithTracks },
      });

      const result = await tool(deps, 'get_item').run({ module: 'music', id: ARTIST_ID });

      expect(getArtistWithAlbums).toHaveBeenCalledWith(ARTIST_ID);
      expect(getAlbumWithTracks).not.toHaveBeenCalled();
      expect(payload(result)).toMatchObject({
        artist: { id: ARTIST_ID, name: 'Radiohead' },
        albums: [{ id: ALBUM_ID, title: 'OK Computer' }],
      });
    });

    it('falls back to the album detail, in artist-first order', async () => {
      const getArtistWithAlbums = vi.fn(async () => null);
      const getAlbumWithTracks = vi.fn(async () => ({
        album: albumRow(),
        artistName: 'Radiohead',
        qualityProfileName: 'Lossless',
        tracks: [trackRow()],
      }));
      const deps = stubDeps({
        musicLibraryStore: { getArtistWithAlbums, getAlbumWithTracks },
      });

      const result = await tool(deps, 'get_item').run({ module: 'music', id: ALBUM_ID });

      expect(getArtistWithAlbums).toHaveBeenCalledWith(ALBUM_ID);
      expect(getAlbumWithTracks).toHaveBeenCalledWith(ALBUM_ID);
      expect(getArtistWithAlbums.mock.invocationCallOrder[0]).toBeLessThan(
        getAlbumWithTracks.mock.invocationCallOrder[0] as number,
      );
      expect(payload(result)).toMatchObject({
        album: { id: ALBUM_ID },
        artistName: 'Radiohead',
        qualityProfileName: 'Lossless',
        tracks: [{ id: TRACK_ID, title: 'Airbag', canPlay: false }],
      });
    });

    it('answers not_found when no music entity has the id', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'get_item').run({ module: 'music', id: ARTIST_ID });
      expectToolError(result, 'not_found');
    });

    it('resolves books ids author-first, falling back to the book detail', async () => {
      const getAuthorWithBooks = vi.fn(
        // Null-capable so the second call can flip the fake to a miss.
        async (): Promise<{ author: typeof bookAuthor; books: typeof book[] } | null> => ({
          author: bookAuthor,
          books: [book],
        }),
      );
      const getBookWithEditions = vi.fn(async () => ({
        book,
        authorName: 'Ursula K. Le Guin',
        qualityProfileName: null,
        coverUrl: null,
        editions: [bookEdition],
      }));
      const deps = stubDeps({
        booksLibraryStore: { getAuthorWithBooks, getBookWithEditions },
      });

      const asAuthor = await tool(deps, 'get_item').run({ module: 'books', id: AUTHOR_ID });
      expect(getBookWithEditions).not.toHaveBeenCalled();
      expect(payload(asAuthor)).toMatchObject({
        author: { id: AUTHOR_ID, name: 'Ursula K. Le Guin' },
        books: [{ id: BOOK_ID }],
      });

      getAuthorWithBooks.mockResolvedValueOnce(null);
      const asBook = await tool(deps, 'get_item').run({ module: 'books', id: BOOK_ID });
      expect(getAuthorWithBooks).toHaveBeenLastCalledWith(BOOK_ID);
      expect(getBookWithEditions).toHaveBeenCalledWith(BOOK_ID);
      expect(payload(asBook)).toMatchObject({
        book: { id: BOOK_ID },
        editions: [{ id: EDITION_ID, isbn13: '9780553262551' }],
      });
    });

    it('answers not_found when no books entity has the id', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'get_item').run({ module: 'books', id: BOOK_ID });
      expectToolError(result, 'not_found');
    });
  });

  describe('get_calendar', () => {
    it('defaults a bare call to yesterday through 30 days out', async () => {
      const listEpisodesInWindow = vi.fn(async () => []);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
      });

      await tool(deps, 'get_calendar').run({});

      const todayMs = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
      // The default end is a date-only bound 30 days out, expanded to the
      // end of that UTC day by parseCalendarWindow.
      expect(listEpisodesInWindow).toHaveBeenCalledWith(
        new Date(todayMs - 86_400_000),
        new Date(todayMs + 30 * 86_400_000 + 86_399_999),
      );
    });

    it('covers tonight by default when the UTC date is already tomorrow', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T01:00:00.000Z') });
      try {
        const listEpisodesInWindow = vi.fn(async () => []);
        const deps = stubDeps({
          tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
        });

        // 20:00 on 25 December in New York.
        await tool(deps, 'get_calendar').run({});

        expect(listEpisodesInWindow).toHaveBeenCalledWith(
          new Date('2026-12-25T00:00:00.000Z'),
          new Date('2027-01-25T23:59:59.999Z'),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('pages a crowded window', async () => {
      const rows = [1, 2, 3].map((n) => calendarEpisode({ episodeNumber: String(n) }));
      const deps = stubDeps({
        tvCalendarStore: {
          listEpisodesInWindow: async () => rows,
          listMissingEpisodes: async () => [],
        },
      });

      const result = await tool(deps, 'get_calendar').run({ limit: 1, offset: 1 });

      expect(payload(result)).toMatchObject({
        episodes: [{ episodeNumber: '2' }],
        total: 3,
        truncated: true,
      });
    });

    it('maps an explicit window through the shared calendar DTO', async () => {
      const listEpisodesInWindow = vi.fn(async () => [calendarEpisode()]);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
      });

      const result = await tool(deps, 'get_calendar').run({
        start: '2026-12-01',
        end: '2026-12-31',
      });

      expect(listEpisodesInWindow).toHaveBeenCalledWith(
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2026-12-31T23:59:59.999Z'),
      );
      expect(payload(result)).toEqual({
        start: '2026-12-01T00:00:00.000Z',
        end: '2026-12-31T23:59:59.999Z',
        episodes: [
          {
            episodeId: EPISODE_ID,
            seriesId: SERIES_ID,
            seriesTitle: 'Severance',
            seasonNumber: 1,
            episodeNumber: '4',
            title: null,
            airDate: '2026-12-15T00:00:00.000Z',
            stillUrl: null,
            monitored: true,
            hasFile: false,
            quality: null,
          },
        ],
        total: 1,
        truncated: false,
      });
    });

    it('answers the window reason codes as tool errors', async () => {
      const deps = stubDeps();
      const ordered = await tool(deps, 'get_calendar').run({
        start: '2026-12-02',
        end: '2026-12-01',
      });
      expectToolError(ordered, 'window_order');

      const invalid = await tool(deps, 'get_calendar').run({ start: 'not-a-date' });
      expectToolError(invalid, 'invalid_window');

      const tooLarge = await tool(deps, 'get_calendar').run({
        start: '2026-01-01',
        end: '2027-06-01',
      });
      expectToolError(tooLarge, 'window_too_large');
    });
  });

  describe('get_missing', () => {
    it('returns the missing view mapped through the shared DTO', async () => {
      const listMissingEpisodes = vi.fn(async () => [calendarEpisode()]);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow: async () => [], listMissingEpisodes },
      });

      const result = await tool(deps, 'get_missing').run({});

      expect(listMissingEpisodes).toHaveBeenCalledWith(expect.any(Date));
      expect(payload(result)).toEqual({
        episodes: [
          {
            episodeId: EPISODE_ID,
            seriesId: SERIES_ID,
            seriesTitle: 'Severance',
            seasonNumber: 1,
            episodeNumber: '4',
            title: null,
            airDate: '2026-12-15T00:00:00.000Z',
            stillUrl: null,
            monitored: true,
            hasFile: false,
            quality: null,
          },
        ],
        total: 1,
        truncated: false,
      });
    });

    it('caps a large backlog at 100 episodes and pages through the rest', async () => {
      const rows = Array.from({ length: 120 }, (_, index) =>
        calendarEpisode({ episodeNumber: String(index + 1) }),
      );
      const deps = stubDeps({
        tvCalendarStore: {
          listEpisodesInWindow: async () => [],
          listMissingEpisodes: async () => rows,
        },
      });
      const numbers = (result: CallToolResult): string[] =>
        (payload(result) as { episodes: { episodeNumber: string }[] }).episodes.map(
          (episode) => episode.episodeNumber,
        );

      const first = await tool(deps, 'get_missing').run({});
      expect(payload(first)).toMatchObject({ total: 120, truncated: true });
      expect(numbers(first)).toHaveLength(100);

      const rest = await tool(deps, 'get_missing').run({ offset: 100 });
      expect(payload(rest)).toMatchObject({ total: 120, truncated: false });
      expect(numbers(rest)).toHaveLength(20);
      expect(numbers(rest)[0]).toBe('101');
    });
  });

  describe('search_metadata', () => {
    it('routes tv search to the TMDB provider', async () => {
      const searchSeries = vi.fn(async () => [tvHit]);
      const deps = stubDeps({
        tvMetadataProvider: {
          searchSeries,
          getSeries: async () => null,
          getSeasonEpisodes: async () => [],
        },
      });

      const result = await tool(deps, 'search_metadata').run({
        module: 'tv',
        query: 'severance',
      });

      expect(searchSeries).toHaveBeenCalledWith('severance');
      expect(payload(result)).toEqual([tvHit]);
    });

    it('routes movies search to the movie TMDB provider', async () => {
      const searchMovies = vi.fn(async () => [movieHit]);
      const deps = stubDeps({
        movieMetadataProvider: {
          searchMovies,
          getMovie: async () => null,
          findByImdbId: async () => null,
        },
      });

      const result = await tool(deps, 'search_metadata').run({
        module: 'movies',
        query: 'inception',
      });

      expect(searchMovies).toHaveBeenCalledWith('inception');
      expect(payload(result)).toEqual([movieHit]);
    });

    it('answers provider_not_configured for tv and movies without a TMDB key', async () => {
      const deps = stubDeps();
      const tv = await tool(deps, 'search_metadata').run({ module: 'tv', query: 'x' });
      expectToolError(tv, 'provider_not_configured');
      const movies = await tool(deps, 'search_metadata').run({ module: 'movies', query: 'x' });
      expectToolError(movies, 'provider_not_configured');
    });

    it('searches MusicBrainz and OpenLibrary, which need no configuration', async () => {
      const searchArtists = vi.fn(async () => [musicHit]);
      const searchBooks = vi.fn(async () => [bookHit]);
      const deps = stubDeps({
        musicMetadataProvider: {
          searchArtists,
          getArtist: async () => null,
          searchReleaseGroups: async () => [],
          listReleaseGroups: async () => [],
          getAlbum: async () => null,
          getRelease: async () => null,
        },
        booksMetadataProvider: {
          searchBooks,
          getAuthor: async () => null,
          getWork: async () => null,
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      const music = await tool(deps, 'search_metadata').run({
        module: 'music',
        query: 'radiohead',
      });
      expect(searchArtists).toHaveBeenCalledWith('radiohead');
      expect(payload(music)).toEqual([musicHit]);

      const books = await tool(deps, 'search_metadata').run({
        module: 'books',
        query: 'earthsea',
      });
      expect(searchBooks).toHaveBeenCalledWith('earthsea');
      expect(payload(books)).toEqual([bookHit]);
    });

    it('maps provider failures to their static reason codes', async () => {
      const failing = (error: Error) => async () => {
        throw error;
      };
      const deps = stubDeps({
        tvMetadataProvider: {
          searchSeries: failing(new TvMetadataError('rate_limited')),
          getSeries: async () => null,
          getSeasonEpisodes: async () => [],
        },
        movieMetadataProvider: {
          searchMovies: failing(new MovieMetadataError('unauthorized')),
          getMovie: async () => null,
          findByImdbId: async () => null,
        },
        musicMetadataProvider: {
          searchArtists: failing(new MusicMetadataError('upstream')),
          getArtist: async () => null,
          searchReleaseGroups: async () => [],
          listReleaseGroups: async () => [],
          getAlbum: async () => null,
          getRelease: async () => null,
        },
        booksMetadataProvider: {
          searchBooks: failing(new BooksMetadataError('timeout')),
          getAuthor: async () => null,
          getWork: async () => null,
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      const tv = await tool(deps, 'search_metadata').run({ module: 'tv', query: 'x' });
      expectToolError(tv, 'rate_limited');
      const movies = await tool(deps, 'search_metadata').run({ module: 'movies', query: 'x' });
      expectToolError(movies, 'unauthorized');
      const music = await tool(deps, 'search_metadata').run({ module: 'music', query: 'x' });
      expectToolError(music, 'upstream');
      const books = await tool(deps, 'search_metadata').run({ module: 'books', query: 'x' });
      expectToolError(books, 'timeout');
    });
  });

  describe('search_releases', () => {
    it('delegates to the indexer fan-out with the module as mediaType', async () => {
      const search = vi.fn(async () => ({
        results: [indexerRelease],
        errors: [{ indexerId: 'idx-1', code: 'timeout' }],
      }));
      const deps = stubDeps({ indexerSearch: { search } });

      const result = await tool(deps, 'search_releases').run({
        query: 'severance',
        module: 'tv',
      });

      expect(search).toHaveBeenCalledWith({ query: 'severance', mediaType: 'tv' });
      const body = payload(result) as {
        results: Record<string, unknown>[];
        errors: unknown[];
        total: number;
        truncated: boolean;
      };
      expect(body.errors).toEqual([{ indexerId: 'idx-1', code: 'timeout' }]);
      expect(body.total).toBe(1);
      expect(body.truncated).toBe(false);
      expect(body.results).toHaveLength(1);
      const release = body.results[0];
      expect(release).toBeDefined();
      expect(release).toMatchObject({
        title: 'Severance S01E04 1080p',
        size: 1_234_567,
        seeders: 4,
        leechers: 0,
        category: 5040,
      });
      // Issue #504's handoff: the handle stands in for the stripped fields.
      expect(release?.releaseHandle).toEqual(expect.any(String));
      expect(release).not.toHaveProperty('downloadUrl');
      expect(release).not.toHaveProperty('guid');
    });

    it('mints a handle per returned release, bound to the searching user', async () => {
      const releaseHandles = fakeReleaseHandleStore();
      const deps = stubDeps({
        indexerSearch: {
          search: async () => ({
            results: [indexerRelease, { ...indexerRelease, title: 'Severance S01E04 720p' }],
            errors: [],
          }),
        },
        releaseHandles,
      });
      const ctx: McpToolContext = { userId: SERIES_ID, username: 'agent-owner', role: 'user' };

      const result = await tool(deps, 'search_releases').run({ query: 'x', module: 'tv' }, ctx);

      expect(result.isError).toBeUndefined();
      expect(releaseHandles.values.size).toBe(2);
      const entries = [...releaseHandles.values.values()].map(
        (raw) =>
          JSON.parse(raw) as { userId: string; release: { title: string; downloadUrl: string } },
      );
      expect(entries.map((entry) => entry.userId)).toEqual([ctx.userId, ctx.userId]);
      // The stored snapshot keeps the credential-bearing fields the output strips.
      expect(entries[0]?.release.downloadUrl).toBe('magnet:xt=urn:btih:abc');
    });

    it('never shows credentials carried by download links or guids', async () => {
      const deps = stubDeps({
        indexerSearch: {
          search: async () => ({
            results: [
              {
                ...indexerRelease,
                downloadUrl: 'https://indexer.example/api?t=get&id=1&apikey=fixture-secret',
                guid: 'https://indexer.example/dl/1?passkey=fixture-secret',
              },
            ],
            errors: [],
          }),
        },
      });

      const result = await tool(deps, 'search_releases').run({ query: 'x', module: 'tv' });

      expect(result.isError).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain('fixture-secret');
    });

    it('caps across all indexers, best seeded first and dead torrents last', async () => {
      const release = (title: string, seeders: number | null) => ({
        ...indexerRelease,
        title,
        seeders,
      });
      const deps = stubDeps({
        indexerSearch: {
          search: async () => ({
            results: [
              release('dead', 0),
              release('weak', 1),
              release('usenet', null),
              release('strong', 90),
            ],
            errors: [],
          }),
        },
      });
      const titles = async (args: Record<string, unknown>) => {
        const result = payload(
          await tool(deps, 'search_releases').run({ query: 'x', module: 'tv', ...args }),
        ) as { results: { title: string }[]; total: number; truncated: boolean };
        return { ...result, results: result.results.map((entry) => entry.title) };
      };

      expect(await titles({})).toMatchObject({
        results: ['strong', 'weak', 'usenet', 'dead'],
        truncated: false,
      });
      expect(await titles({ limit: 2 })).toMatchObject({
        results: ['strong', 'weak'],
        total: 4,
        truncated: true,
      });
    });

    it('answers indexer_search_unavailable when no fan-out is wired', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'search_releases').run({
        query: 'severance',
        module: 'tv',
      });
      expectToolError(result, 'indexer_search_unavailable');
    });
  });

  describe('get_library_stats (M18 stretch, #265)', () => {
    const ADMIN_CTX: McpToolContext = {
      userId: SERIES_ID,
      username: 'admin-owner',
      role: 'admin',
    };
    const USER_CTX: McpToolContext = {
      userId: MOVIE_ID,
      username: 'agent-owner',
      role: 'user',
    };

    const pipeline: StatsPipelineDto = {
      grabbed: 4,
      imported: 3,
      downloading: 1,
      failed: 0,
      grabbedBytes: 1_000_000,
      grabbedUnknownSize: 0,
      imports: { succeeded: 3, failed: 0, filesImported: 12, filesSkipped: 0 },
    };

    /** The shared set the overview's modules and /stats/:module both carry. */
    const sharedStats: StatsModuleStatsDto = {
      moduleId: 'tv',
      unit: 'episodes',
      have: 27,
      missing: 5,
      percent: 84,
      monitored: 30,
      titles: 12,
      unmatched: 1,
      addedPerMonth: [{ month: '2026-12', count: 2 }],
      decades: [{ decade: 2020, count: 12 }],
      titlesWithoutYear: 0,
      quality: [{ label: STATS_QUALITY_UNGRADED, count: 1 }],
      pipeline,
    };

    const tvStats: StatsTvModuleDto = {
      ...sharedStats,
      series: 12,
      seasons: 30,
      episodes: 32,
      episodesAiringInNext7Days: 2,
      perSeriesCompletion: [
        { seriesId: SERIES_ID, seriesTitle: 'Severance', have: 27, missing: 5 },
      ],
    };

    const moviesStats: StatsMoviesModuleDto = {
      ...sharedStats,
      moduleId: 'movies',
      unit: 'movies',
      movies: 3,
      collections: 1,
      monitoredCollections: 1,
    };

    const overview: StatsOverviewResponseDto = {
      modules: [sharedStats],
      totals: pipeline,
      libraries: [
        { name: 'TV Shows', moduleId: 'tv', lastSyncAt: '2026-12-25T04:00:00Z', itemCount: 120 },
      ],
    };

    it('answers the overview with the caller\'s role passed to the service', async () => {
      const overviewFn = vi.fn(async () => overview);
      const deps = stubDeps({
        stats: { overview: overviewFn, moduleStats: async () => tvStats },
      });

      const admin = await tool(deps, 'get_library_stats').run({}, ADMIN_CTX);
      expect(overviewFn).toHaveBeenLastCalledWith(true);
      expect(admin.isError).toBeUndefined();
      expect(payload(admin)).toEqual(overview);

      const user = await tool(deps, 'get_library_stats').run({}, USER_CTX);
      expect(overviewFn).toHaveBeenLastCalledWith(false);
      expect(payload(user)).toEqual(overview);

      // A missing context fails closed to the user view, like the mutation
      // tools' gate does.
      const anonymous = await tool(deps, 'get_library_stats').run({});
      expect(overviewFn).toHaveBeenLastCalledWith(false);
      expect(payload(anonymous)).toEqual(overview);
    });

    it('answers one module\'s stat set through moduleStats', async () => {
      const moduleStats = vi.fn(async () => tvStats);
      const deps = stubDeps({
        stats: { overview: async () => overview, moduleStats },
      });

      const result = await tool(deps, 'get_library_stats').run({ module: 'tv' }, USER_CTX);

      expect(moduleStats).toHaveBeenCalledWith('tv');
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toEqual({
        ...tvStats,
        perSeriesCompletion: {
          items: tvStats.perSeriesCompletion,
          total: 1,
          truncated: false,
        },
      });
    });

    describe('the per-series list', () => {
      const allSeries = Array.from({ length: 120 }, (_, index) => ({
        seriesId: `series-${index}`,
        seriesTitle: `Series ${String(index).padStart(3, '0')}`,
        have: index,
        missing: 1,
      }));

      async function listFor(args: Record<string, unknown>, series = allSeries) {
        const deps = stubDeps({
          stats: {
            overview: async () => overview,
            moduleStats: async () => ({ ...tvStats, series: 120, perSeriesCompletion: series }),
          },
        });
        const result = await tool(deps, 'get_library_stats').run(
          { module: 'tv', ...args },
          USER_CTX,
        );
        expect(result.isError).toBeUndefined();
        const body = payload(result) as McpStatsTvModuleResponse;
        // Paging the list leaves the module's own counts whole.
        expect(body).toMatchObject({ series: 120, have: 27, missing: 5 });
        return body.perSeriesCompletion;
      }

      it('answers 100 series by default and says that there are more', async () => {
        expect(await listFor({})).toEqual({
          items: allSeries.slice(0, 100),
          total: 120,
          truncated: true,
        });
      });

      it('answers the rest from offset', async () => {
        expect(await listFor({ offset: 100 })).toEqual({
          items: allSeries.slice(100),
          total: 120,
          truncated: false,
        });
      });

      it('answers the page that limit and offset ask for', async () => {
        expect(await listFor({ limit: 2, offset: 3 })).toEqual({
          items: allSeries.slice(3, 5),
          total: 120,
          truncated: true,
        });
      });

      it('is not truncated when the page ends with the last series', async () => {
        expect(await listFor({ limit: 20, offset: 100 })).toMatchObject({
          total: 120,
          truncated: false,
        });
      });

      it('answers an empty page past the end, and for a library without series', async () => {
        expect(await listFor({ offset: 500 })).toEqual({
          items: [],
          total: 120,
          truncated: false,
        });
        expect(await listFor({}, [])).toEqual({ items: [], total: 0, truncated: false });
      });
    });

    it('validates the module mode against that module\'s own DTO', async () => {
      const moduleStats = vi.fn(async () => moviesStats);
      const deps = stubDeps({
        stats: { overview: async () => overview, moduleStats },
      });

      const result = await tool(deps, 'get_library_stats').run({ module: 'movies' }, USER_CTX);

      expect(moduleStats).toHaveBeenCalledWith('movies');
      expect(payload(result)).toEqual(moviesStats);
      // The tv mode answering the movies shape: the tv DTO rejects it, and
      // the guard — not the agent — hears about the corruption.
      const mismatch = await tool(deps, 'get_library_stats').run({ module: 'tv' }, USER_CTX);
      expectToolError(mismatch, 'internal_error');
    });

    it('answers not_found when the service throws the registry 404', async () => {
      const notFound = (): never => {
        throw new StatsError(404, 'not_found');
      };
      const deps = stubDeps({
        stats: { overview: notFound, moduleStats: notFound },
      });

      expectToolError(await tool(deps, 'get_library_stats').run({}, USER_CTX), 'not_found');
      expectToolError(
        await tool(deps, 'get_library_stats').run({ module: 'tv' }, USER_CTX),
        'not_found',
      );
    });

    it('lets an unmapped StatsError code and an unexpected failure escape to the guard', async () => {
      const errorSpy = vi.fn();
      const deps = stubDeps({
        logger: { error: errorSpy } as unknown as Logger,
        stats: {
          overview: async () => overview,
          // A future code the whitelist does not carry reaches the agent as
          // internal_error, never as the raw code.
          moduleStats: async () => {
            throw new StatsError(503, 'redis_down');
          },
        },
      });
      const unmapped = await tool(deps, 'get_library_stats').run({ module: 'tv' }, USER_CTX);
      expectToolError(unmapped, 'internal_error');

      const thrown = stubDeps({
        logger: { error: errorSpy } as unknown as Logger,
        stats: {
          overview: async () => {
            throw new Error('connection pool exhausted');
          },
          moduleStats: async () => tvStats,
        },
      });
      const unexpected = await tool(thrown, 'get_library_stats').run({}, USER_CTX);
      expectToolError(unexpected, 'internal_error');
      expect(errorSpy).toHaveBeenCalledTimes(2);
    });

    it('answers internal_error for a module id outside the tracked four', async () => {
      // The tool vocabulary is closed like the other tools' (#265): the
      // stats engine answers four modules, and a fifth has no stat set yet.
      const deps = stubDeps({ logger: { error: vi.fn() } as unknown as Logger });
      const result = await tool(deps, 'get_library_stats').run({ module: 'games' }, USER_CTX);
      expectToolError(result, 'internal_error');
    });
  });

  describe('failure guard', () => {
    it('answers internal_error and logs when a store failure escapes', async () => {
      const errorSpy = vi.fn();
      const deps = stubDeps({
        logger: { error: errorSpy } as unknown as Logger,
        tvSeriesStore: {
          getSeriesDetail: async () => {
            throw new Error('db down');
          },
        },
      });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: SERIES_ID });

      expectToolError(result, 'internal_error');
      expect(errorSpy).toHaveBeenCalledOnce();
    });

    it('answers internal_error for args that fail the schema re-parse', async () => {
      const errorSpy = vi.fn();
      const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: 'not-a-uuid' });

      expectToolError(result, 'internal_error');
      expect(errorSpy).toHaveBeenCalledOnce();
    });
  });
});

describe('MCP add tools (issue #218)', () => {
  const ADMIN_CTX: McpToolContext = {
    userId: SERIES_ID,
    username: 'admin-owner',
    role: 'admin',
  };
  const USER_CTX: McpToolContext = {
    userId: MOVIE_ID,
    username: 'agent-owner',
    role: 'user',
  };

  /** Neutral add stubs: each test overrides the method it drives. */
  function addDeps(overrides: Partial<McpToolDeps['addRequest']> = {}): McpToolDeps {
    return stubDeps({
      addRequest: {
        addSeries: async () => ({ status: 'provider_not_configured' }),
        addMovie: async () => ({ status: 'provider_not_configured' }),
        addArtist: async () => ({ status: 'not_found' }),
        setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: '' }),
        addAuthor: async () => ({ status: 'not_found' }),
        addBook: async () => ({ status: 'not_found' }),
        ...overrides,
      },
    });
  }

  it('answers forbidden for non-admin callers and a missing context, before touching the service', async () => {
    const addSeries = vi.fn(async (): Promise<AddSeriesOutcome> => ({ status: 'not_found' }));
    const addMovie = vi.fn(async (): Promise<AddMovieOutcome> => ({ status: 'not_found' }));
    const deps = addDeps({ addSeries, addMovie });

    expectToolError(await tool(deps, 'add_series').run({ tmdbId: 95557 }, USER_CTX), 'forbidden');
    expectToolError(await tool(deps, 'add_series').run({ tmdbId: 95557 }), 'forbidden');
    expectToolError(await tool(deps, 'add_movie').run({ tmdbId: 27205 }, null), 'forbidden');
    expect(addSeries).not.toHaveBeenCalled();
    expect(addMovie).not.toHaveBeenCalled();
  });

  it('tracks a new series and answers the detail DTO with created: true', async () => {
    const addSeries = vi.fn(async (): Promise<AddSeriesOutcome> => ({
      status: 'tracked',
      created: true,
      episodesSeeded: false,
      detail: seriesDetail(),
    }));

    const result = await tool(addDeps({ addSeries }), 'add_series').run(
      // A title is no input: the sweeps match releases against the tracked one.
      { tmdbId: 95557, title: 'Severance (2022)' },
      ADMIN_CTX,
    );

    expect(addSeries).toHaveBeenCalledWith({ tmdbId: 95557 });
    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      created: true,
      episodesSeeded: false,
      series: { id: SERIES_ID, title: 'Severance', tmdbId: 95557 },
    });
  });

  it('answers created: false when the series is already tracked', async () => {
    const addSeries = vi.fn(async (): Promise<AddSeriesOutcome> => ({
      status: 'tracked',
      created: false,
      episodesSeeded: true,
      detail: seriesDetail(),
    }));

    const result = await tool(addDeps({ addSeries }), 'add_series').run(
      { tmdbId: 95557 },
      ADMIN_CTX,
    );

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({ created: false, episodesSeeded: true });
  });

  it('tracks a new movie and answers the detail DTO with created: true', async () => {
    const addMovie = vi.fn(async (): Promise<AddMovieOutcome> => ({
      status: 'tracked',
      created: true,
      detail: movieDetail(),
    }));

    const result = await tool(addDeps({ addMovie }), 'add_movie').run({ tmdbId: 27205 }, ADMIN_CTX);

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      created: true,
      movie: { id: MOVIE_ID, title: 'Inception', tmdbId: 27205 },
    });
  });

  it('maps provider_not_configured, not_found and title_conflict to reason codes', async () => {
    const conflict = addDeps({
      addSeries: async () => ({ status: 'title_conflict' }),
      addMovie: async () => ({ status: 'title_conflict' }),
    });
    expectToolError(
      await tool(conflict, 'add_series').run({ tmdbId: 95557 }, ADMIN_CTX),
      'title_conflict',
    );
    expectToolError(
      await tool(conflict, 'add_movie').run({ tmdbId: 27205 }, ADMIN_CTX),
      'title_conflict',
    );
    expectToolError(
      await tool(addDeps(), 'add_series').run({ tmdbId: 95557 }, ADMIN_CTX),
      'provider_not_configured',
    );
    expectToolError(
      await tool(addDeps({ addMovie: async () => ({ status: 'not_found' }) }), 'add_movie').run(
        { tmdbId: 27205 },
        ADMIN_CTX,
      ),
      'not_found',
    );
  });

  it('maps provider failures to their static reason codes', async () => {
    const deps = addDeps({
      addSeries: async () => {
        throw new TvMetadataError('rate_limited');
      },
      addMovie: async () => {
        throw new MovieMetadataError('unauthorized');
      },
    });

    expectToolError(await tool(deps, 'add_series').run({ tmdbId: 95557 }, ADMIN_CTX), 'rate_limited');
    expectToolError(
      await tool(deps, 'add_movie').run({ tmdbId: 27205 }, ADMIN_CTX),
      'unauthorized',
    );
  });

  it('guards escaping failures like the read tools', async () => {
    const errorSpy = vi.fn();
    const deps = stubDeps({
      logger: { error: errorSpy } as unknown as Logger,
      addRequest: {
        addSeries: async () => {
          throw new Error('db down');
        },
        addMovie: async () => ({ status: 'not_found' }),
        addArtist: async () => ({ status: 'not_found' }),
        setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: '' }),
        addAuthor: async () => ({ status: 'not_found' }),
        addBook: async () => ({ status: 'not_found' }),
      },
    });

    const result = await tool(deps, 'add_series').run({ tmdbId: 95557 }, ADMIN_CTX);

    expectToolError(result, 'internal_error');
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it('re-parses the input and guards schema failures', async () => {
    const errorSpy = vi.fn();
    const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

    const result = await tool(deps, 'add_series').run({ tmdbId: 'not-a-number' }, ADMIN_CTX);

    expectToolError(result, 'internal_error');
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});

describe('MCP music and books add tools (issue #219)', () => {
  const ADMIN_CTX: McpToolContext = {
    userId: ARTIST_ID,
    username: 'admin-owner',
    role: 'admin',
  };
  const USER_CTX: McpToolContext = {
    userId: BOOK_ID,
    username: 'agent-owner',
    role: 'user',
  };
  // The MusicBrainz id the music fixtures carry (#39's UUID guard).
  const ARTIST_MBID = 'b10bbbfc-cf9e-42d4-a682-388eaa2304e4';

  /** Neutral add stubs: each test overrides the method it drives. */
  function addDeps(overrides: Partial<McpToolDeps['addRequest']> = {}): McpToolDeps {
    return stubDeps({
      addRequest: {
        addSeries: async () => ({ status: 'provider_not_configured' }),
        addMovie: async () => ({ status: 'provider_not_configured' }),
        addArtist: async () => ({ status: 'not_found' }),
        setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: '' }),
        addAuthor: async () => ({ status: 'not_found' }),
        addBook: async () => ({ status: 'not_found' }),
        ...overrides,
      },
    });
  }

  it('answers forbidden for non-admin callers and a missing context, before touching the service', async () => {
    const addArtist = vi.fn(async (): Promise<AddArtistOutcome> => ({ status: 'not_found' }));
    const addAuthor = vi.fn(async (): Promise<AddAuthorOutcome> => ({ status: 'not_found' }));
    const addBook = vi.fn(async (): Promise<AddBookOutcome> => ({ status: 'not_found' }));
    const setArtistMbid = vi.fn(async (): Promise<SetArtistMbidOutcome> => ({
      status: 'not_found',
      musicbrainzMbid: ARTIST_MBID,
    }));
    const deps = addDeps({ addArtist, addAuthor, addBook, setArtistMbid });

    expectToolError(
      await tool(deps, 'add_artist').run({ artistMbid: ARTIST_MBID }, USER_CTX),
      'forbidden',
    );
    expectToolError(await tool(deps, 'add_author').run({ authorKey: 'OL1A' }), 'forbidden');
    expectToolError(
      await tool(deps, 'add_book').run({ workKey: 'OL1W' }, null),
      'forbidden',
    );
    expectToolError(
      await tool(deps, 'set_artist_mbid').run(
        { artistId: ARTIST_ID, artistMbid: ARTIST_MBID },
        USER_CTX,
      ),
      'forbidden',
    );
    expect(addArtist).not.toHaveBeenCalled();
    expect(addAuthor).not.toHaveBeenCalled();
    expect(addBook).not.toHaveBeenCalled();
    expect(setArtistMbid).not.toHaveBeenCalled();
  });

  it('tracks a new artist and answers the detail DTO with created: true', async () => {
    const addArtist = vi.fn(async (): Promise<AddArtistOutcome> => ({
      status: 'tracked',
      created: true,
      albumsSeeded: false,
      albumsAdded: 1,
      detail: { artist: artistRow(), albums: [albumRow()] },
    }));

    const result = await tool(addDeps({ addArtist }), 'add_artist').run(
      // The name is no input: the sweeps match releases against the tracked one.
      { artistMbid: ARTIST_MBID, name: 'Radiohead (2)' },
      ADMIN_CTX,
    );

    expect(addArtist).toHaveBeenCalledWith({ artistMbid: ARTIST_MBID });
    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      created: true,
      albumsSeeded: false,
      albumsAdded: 1,
      artist: {
        artist: { id: ARTIST_ID, name: 'Radiohead' },
        albums: [{ id: ALBUM_ID, title: 'OK Computer' }],
      },
    });
  });

  it('gives a tracked artist its MusicBrainz id and answers the DTO (#642)', async () => {
    const setArtistMbid = vi.fn(async (): Promise<SetArtistMbidOutcome> => ({
      status: 'set',
      musicbrainzMbid: ARTIST_MBID,
    }));

    const result = await tool(addDeps({ setArtistMbid }), 'set_artist_mbid').run(
      { artistId: ARTIST_ID, artistMbid: ARTIST_MBID },
      ADMIN_CTX,
    );

    expect(setArtistMbid).toHaveBeenCalledWith({ artistId: ARTIST_ID, artistMbid: ARTIST_MBID });
    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ status: 'set', musicbrainzMbid: ARTIST_MBID });
  });

  it('answers already_set with the id the artist carries — set-when-null never overwrites (#642)', async () => {
    const carried = 'f705d323-0008-45e0-b631-f41f3e7189de';
    const setArtistMbid = vi.fn(async (): Promise<SetArtistMbidOutcome> => ({
      status: 'already_set',
      musicbrainzMbid: carried,
    }));

    const result = await tool(addDeps({ setArtistMbid }), 'set_artist_mbid').run(
      { artistId: ARTIST_ID, artistMbid: ARTIST_MBID },
      ADMIN_CTX,
    );

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ status: 'already_set', musicbrainzMbid: carried });
  });

  it('maps artist_not_found and mbid_conflict to reason codes (#642)', async () => {
    const gone = addDeps({
      setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: ARTIST_MBID }),
    });
    expectToolError(
      await tool(gone, 'set_artist_mbid').run(
        { artistId: ARTIST_ID, artistMbid: ARTIST_MBID },
        ADMIN_CTX,
      ),
      'artist_not_found',
    );

    // The id belongs to another tracked artist: the unique index's guard,
    // answered as the tool's own code — never a coin flip between the two.
    const conflict = addDeps({
      setArtistMbid: async () => ({ status: 'conflict', musicbrainzMbid: ARTIST_MBID }),
    });
    expectToolError(
      await tool(conflict, 'set_artist_mbid').run(
        { artistId: ARTIST_ID, artistMbid: ARTIST_MBID },
        ADMIN_CTX,
      ),
      'mbid_conflict',
    );
  });

  it('answers why MusicBrainz did not confirm the id (#714 review)', async () => {
    const run = (setArtistMbid: () => Promise<SetArtistMbidOutcome>) =>
      tool(addDeps({ setArtistMbid }), 'set_artist_mbid').run(
        { artistId: ARTIST_ID, artistMbid: ARTIST_MBID, replace: true },
        ADMIN_CTX,
      );
    expectToolError(
      await run(async () => ({ status: 'unknown_mbid', musicbrainzMbid: ARTIST_MBID })),
      'not_found',
    );
    expectToolError(
      await run(() => Promise.reject(new MusicMetadataError('rate_limited'))),
      'rate_limited',
    );
  });

  it('tracks a new author and answers the detail DTO with created: true', async () => {
    const addAuthor = vi.fn(async (): Promise<AddAuthorOutcome> => ({
      status: 'tracked',
      created: true,
      booksSeeded: true,
      booksAdded: 1,
      detail: { author: bookAuthor, books: [book] },
    }));

    const result = await tool(addDeps({ addAuthor }), 'add_author').run(
      { authorKey: 'OL1A' },
      ADMIN_CTX,
    );

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      created: true,
      booksSeeded: true,
      booksAdded: 1,
      // The author field IS the library-detail DTO: author + its books.
      author: { author: { id: AUTHOR_ID, name: 'Ursula K. Le Guin' } },
    });
  });

  it('tracks a new book and answers the detail DTO with created: true', async () => {
    const addBook = vi.fn(async (): Promise<AddBookOutcome> => ({
      status: 'tracked',
      created: true,
      authorMonitored: false,
      detail: {
        book,
        authorName: 'Ursula K. Le Guin',
        qualityProfileName: null,
        coverUrl: null,
        editions: [bookEdition],
      },
    }));

    const result = await tool(addDeps({ addBook }), 'add_book').run(
      { workKey: 'OL1W' },
      ADMIN_CTX,
    );

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toMatchObject({
      created: true,
      authorMonitored: false,
      // The book field IS the book-detail DTO: book + its editions.
      book: { book: { id: BOOK_ID, title: 'A Wizard of Earthsea', workKey: 'OL1W' } },
    });
  });

  it('maps not_found, title_conflict and ambiguous_author to reason codes', async () => {
    const deps = addDeps({
      addArtist: async () => ({ status: 'title_conflict' }),
      addAuthor: async () => ({ status: 'not_found' }),
      addBook: async () => ({ status: 'ambiguous_author' }),
    });

    expectToolError(
      await tool(deps, 'add_artist').run({ artistMbid: ARTIST_MBID }, ADMIN_CTX),
      'title_conflict',
    );
    expectToolError(
      await tool(deps, 'add_author').run({ authorKey: 'OL1A' }, ADMIN_CTX),
      'not_found',
    );
    expectToolError(
      await tool(deps, 'add_book').run({ workKey: 'OL1W' }, ADMIN_CTX),
      'ambiguous_author',
    );

    const conflict = addDeps({
      addAuthor: async () => ({ status: 'title_conflict' }),
      addBook: async () => ({ status: 'title_conflict' }),
    });
    expectToolError(
      await tool(conflict, 'add_author').run({ authorKey: 'OL1A' }, ADMIN_CTX),
      'title_conflict',
    );
    expectToolError(
      await tool(conflict, 'add_book').run({ workKey: 'OL1W' }, ADMIN_CTX),
      'title_conflict',
    );
  });

  it('maps music and books provider failures to their static reason codes', async () => {
    const deps = addDeps({
      addArtist: async () => {
        throw new MusicMetadataError('rate_limited');
      },
      addBook: async () => {
        throw new BooksMetadataError('timeout');
      },
    });

    expectToolError(
      await tool(deps, 'add_artist').run({ artistMbid: ARTIST_MBID }, ADMIN_CTX),
      'rate_limited',
    );
    expectToolError(
      await tool(deps, 'add_book').run({ workKey: 'OL1W' }, ADMIN_CTX),
      'timeout',
    );
  });

  it('re-parses the music and books keys and guards schema failures', async () => {
    const errorSpy = vi.fn();
    const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

    // The module-route guards (#39/#43): MBIDs are UUIDs, OLIDs carry their
    // entity-type suffix — a wrong-shape key never reaches the service.
    expectToolError(
      await tool(deps, 'add_artist').run({ artistMbid: 'not-a-uuid' }, ADMIN_CTX),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'add_author').run({ authorKey: 'OL26320W' }, ADMIN_CTX),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'add_book').run({ workKey: 'OL26320A' }, ADMIN_CTX),
      'internal_error',
    );
    // The set_artist_mbid guards (#642): the artist is a library row like
    // the manage tools' entities, and the id to give it an MBID like
    // add_artist's.
    expectToolError(
      await tool(deps, 'set_artist_mbid').run(
        { artistId: 'not-a-uuid', artistMbid: ARTIST_MBID },
        ADMIN_CTX,
      ),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'set_artist_mbid').run(
        { artistId: ARTIST_ID, artistMbid: 'not-a-uuid' },
        ADMIN_CTX,
      ),
      'internal_error',
    );
    expect(errorSpy).toHaveBeenCalledTimes(5);
  });
});

describe('MCP manage tools (issue #220)', () => {
  const ADMIN_CTX: McpToolContext = {
    userId: SERIES_ID,
    username: 'admin-owner',
    role: 'admin',
  };
  const USER_CTX: McpToolContext = {
    userId: MOVIE_ID,
    username: 'agent-owner',
    role: 'user',
  };

  /** Neutral manage stubs: each test overrides the method it drives. */
  function manageDeps(overrides: Partial<McpManageService> = {}): McpToolDeps {
    return stubDeps({
      manage: {
        setMonitored: async () => {},
        assignQualityProfile: async () => null,
        listQualityProfiles: async () => [],
        triggerImport: async () => 'job-id',
        triggerMetadataRefresh: async () => 'job-id',
        triggerRegrade: async () => 'job-id',
        ...overrides,
      },
    });
  }

  it('describes trigger_import as an import of synced media-server items, not a disk scan', () => {
    // Agents pick tools by description: the import engines read the synced
    // media_items rows and never touch the filesystem.
    const description = createMcpTools(stubDeps()).find(
      (definition) => definition.name === 'trigger_import',
    )?.description;
    expect(description).toContain('synced from the media servers');
    expect(description).not.toContain('files on disk');
  });

  const MANAGE_CALLS = [
    ['set_monitored', { entity: 'series', id: SERIES_ID, monitored: true }],
    ['assign_quality_profile', { entity: 'series', id: SERIES_ID, profileId: null }],
    ['list_quality_profiles', { module: 'tv' }],
    ['trigger_import', { module: 'tv' }],
    ['trigger_metadata_refresh', { module: 'tv' }],
    ['trigger_regrade', { module: 'tv' }],
  ] as const;

  it('answers forbidden for non-admin callers and a missing context, before touching the service', async () => {
    const setMonitored = vi.fn(async () => {});
    const assignQualityProfile = vi.fn(async (): Promise<string | null> => null);
    const listQualityProfiles = vi.fn(async () => []);
    const triggerImport = vi.fn(async () => 'job-id');
    const triggerMetadataRefresh = vi.fn(async () => 'job-id');
    const triggerRegrade = vi.fn(async () => 'job-id');
    const deps = manageDeps({
      setMonitored,
      assignQualityProfile,
      listQualityProfiles,
      triggerImport,
      triggerMetadataRefresh,
      triggerRegrade,
    });

    for (const [name, args] of MANAGE_CALLS) {
      expectToolError(await tool(deps, name).run(args, USER_CTX), 'forbidden');
      expectToolError(await tool(deps, name).run(args), 'forbidden');
    }
    for (const spy of [
      setMonitored,
      assignQualityProfile,
      listQualityProfiles,
      triggerImport,
      triggerMetadataRefresh,
      triggerRegrade,
    ]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('toggles an entity and answers the resulting state', async () => {
    const setMonitored = vi.fn(async () => {});

    const result = await tool(manageDeps({ setMonitored }), 'set_monitored').run(
      { entity: 'album', id: ALBUM_ID, monitored: false },
      ADMIN_CTX,
    );

    expect(setMonitored).toHaveBeenCalledWith('album', ALBUM_ID, false);
    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ id: ALBUM_ID, monitored: false });
  });

  it('maps the management-service not-found codes and guards unmapped ones', async () => {
    const deps = manageDeps({
      setMonitored: async () => {
        throw new ManagementError(404, 'book_not_found');
      },
    });
    expectToolError(
      await tool(deps, 'set_monitored').run(
        { entity: 'book', id: BOOK_ID, monitored: true },
        ADMIN_CTX,
      ),
      'book_not_found',
    );

    // A code outside the manage vocabulary escapes to the guard: the tool's
    // static vocabulary stays closed even when the service gains codes.
    const errorSpy = vi.fn();
    const guardDeps = stubDeps({
      manage: {
        ...manageDeps().manage,
        setMonitored: async () => {
          throw new ManagementError(409, 'already_matched');
        },
      },
      logger: { error: errorSpy } as unknown as Logger,
    });
    expectToolError(
      await tool(guardDeps, 'set_monitored').run(
        { entity: 'series', id: SERIES_ID, monitored: true },
        ADMIN_CTX,
      ),
      'internal_error',
    );
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it('assigns a profile, answers it, and answers null for a reset', async () => {
    const assignQualityProfile = vi.fn(async (): Promise<string | null> => PROFILE_ID);

    const result = await tool(manageDeps({ assignQualityProfile }), 'assign_quality_profile').run(
      { entity: 'artist', id: ARTIST_ID, profileId: PROFILE_ID },
      ADMIN_CTX,
    );

    expect(assignQualityProfile).toHaveBeenCalledWith('artist', ARTIST_ID, PROFILE_ID);
    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ id: ARTIST_ID, profileId: PROFILE_ID });

    // A null assignment resets the entity to its module's default profile.
    const reset = vi.fn(async (): Promise<string | null> => null);
    const resetResult = await tool(
      manageDeps({ assignQualityProfile: reset }),
      'assign_quality_profile',
    ).run({ entity: 'series', id: SERIES_ID, profileId: null }, ADMIN_CTX);

    expect(reset).toHaveBeenCalledWith('series', SERIES_ID, null);
    expect(payload(resetResult)).toEqual({ id: SERIES_ID, profileId: null });
  });

  it('maps the assignment-service error codes', async () => {
    const deps = manageDeps({
      assignQualityProfile: async () => {
        throw new QualityProfileError(400, 'unknown_profile');
      },
    });

    expectToolError(
      await tool(deps, 'assign_quality_profile').run(
        { entity: 'series', id: SERIES_ID, profileId: PROFILE_ID },
        ADMIN_CTX,
      ),
      'unknown_profile',
    );
  });

  it('lists the module profiles against the module criteria schema', async () => {
    const tvRow = {
      id: PROFILE_ID,
      name: 'Any',
      isDefault: true,
      qualities: [{ resolution: '1080p', source: 'web' }],
      upgradeAllowed: true,
      createdAt: CREATED_AT_ISO,
    };

    const result = await tool(
      manageDeps({ listQualityProfiles: async () => [tvRow] }),
      'list_quality_profiles',
    ).run({ module: 'tv' }, ADMIN_CTX);

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual([tvRow]);

    // The same row under a module whose criteria it doesn't satisfy is data
    // corruption: the guard answers it, logged.
    const errorSpy = vi.fn();
    const deps = stubDeps({
      manage: {
        ...manageDeps().manage,
        listQualityProfiles: async () => [tvRow],
      },
      logger: { error: errorSpy } as unknown as Logger,
    });
    expectToolError(
      await tool(deps, 'list_quality_profiles').run({ module: 'music' }, ADMIN_CTX),
      'internal_error',
    );
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it('answers jobId from the triggers and the provider gate', async () => {
    const triggerImport = vi.fn(async (): Promise<string> => 'import-job');
    const triggerMetadataRefresh = vi.fn(async (): Promise<string> => 'refresh-job');
    const triggerRegrade = vi.fn(async (): Promise<string> => 'regrade-job');
    const deps = manageDeps({ triggerImport, triggerMetadataRefresh, triggerRegrade });

    expect(payload(await tool(deps, 'trigger_import').run({ module: 'books' }, ADMIN_CTX))).toEqual({
      jobId: 'import-job',
    });
    expect(triggerImport).toHaveBeenCalledWith('books');
    expect(
      payload(await tool(deps, 'trigger_metadata_refresh').run({ module: 'movies' }, ADMIN_CTX)),
    ).toEqual({ jobId: 'refresh-job' });
    expect(triggerMetadataRefresh).toHaveBeenCalledWith('movies');
    expect(payload(await tool(deps, 'trigger_regrade').run({ module: 'music' }, ADMIN_CTX))).toEqual(
      { jobId: 'regrade-job' },
    );
    expect(triggerRegrade).toHaveBeenCalledWith('music');

    // The refresh trigger's provider gate maps like the REST route's 503.
    const gated = manageDeps({
      triggerMetadataRefresh: async () => {
        throw new ManagementError(503, 'provider_not_configured');
      },
    });
    expectToolError(
      await tool(gated, 'trigger_metadata_refresh').run({ module: 'tv' }, ADMIN_CTX),
      'provider_not_configured',
    );
  });

  it('re-parses the manage inputs and guards schema failures', async () => {
    const errorSpy = vi.fn();
    const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

    // The entity/module enums are schema guards: an unknown entity kind, a
    // non-assignable entity, or a module without a refresh job never
    // reaches the service.
    expectToolError(
      await tool(deps, 'set_monitored').run(
        { entity: 'episode', id: SERIES_ID, monitored: true },
        ADMIN_CTX,
      ),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'assign_quality_profile').run(
        { entity: 'album', id: ALBUM_ID, profileId: null },
        ADMIN_CTX,
      ),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'trigger_metadata_refresh').run({ module: 'music' }, ADMIN_CTX),
      'internal_error',
    );
    expect(errorSpy).toHaveBeenCalledTimes(3);
  });
});

describe('MCP grab tool (issue #504)', () => {
  const GRAB_ADMIN: McpToolContext = {
    userId: SERIES_ID,
    username: 'admin-owner',
    role: 'admin',
  };
  const GRAB_USER: McpToolContext = {
    userId: MOVIE_ID,
    username: 'agent-owner',
    role: 'user',
  };

  const runGrab = (deps: McpToolDeps) =>
    tool(deps, 'grab_release').run(
      { module: 'tv', id: SERIES_ID, releaseHandle: 'handle-1' },
      GRAB_ADMIN,
    );

  const grabThrowing = (error: Error) =>
    stubDeps({
      grab: {
        grab: async () => {
          throw error;
        },
      },
    });

  it('forbids non-admin callers and missing contexts', async () => {
    const deps = stubDeps();

    const gated = await tool(deps, 'grab_release').run(
      { module: 'tv', id: SERIES_ID, releaseHandle: 'handle-1' },
      GRAB_USER,
    );
    expectToolError(gated, 'forbidden');

    // A missing context fails closed like the other mutation tools'.
    const ungated = await tool(deps, 'grab_release').run(
      { module: 'tv', id: SERIES_ID, releaseHandle: 'handle-1' },
      null,
    );
    expectToolError(ungated, 'forbidden');
  });

  it('grabs through the grab service and answers the safe DTO', async () => {
    const outcome = neutralGrabOutcome();
    const grab = vi.fn(async () => outcome);
    const deps = stubDeps({ grab: { grab } });

    const result = await runGrab(deps);

    expect(grab).toHaveBeenCalledWith('tv', SERIES_ID, 'handle-1', GRAB_ADMIN.userId);
    expect(payload(result)).toEqual(outcome);
  });

  it('answers release_expired when the handle resolves to nothing', async () => {
    const deps = stubDeps({
      grab: {
        grab: async () => {
          throw new McpGrabError('release_expired');
        },
      },
    });

    expectToolError(await runGrab(deps), 'release_expired');
  });

  it('passes the grab and download-client static codes through', async () => {
    expectToolError(
      await runGrab(grabThrowing(new GrabError(400, 'not_grabbable'))),
      'not_grabbable',
    );
    expectToolError(
      await runGrab(grabThrowing(new GrabError(400, 'no_default_client'))),
      'no_default_client',
    );
    expectToolError(
      await runGrab(grabThrowing(new DownloadClientError(400, 'add_rejected'))),
      'add_rejected',
    );
    expectToolError(
      await runGrab(grabThrowing(new DownloadClientError(502, 'unexpected_status_409'))),
      'unexpected_status_409',
    );

    // An unmapped code escapes the whitelist: the guard answers it, logged.
    const errorSpy = vi.fn();
    const deps = stubDeps({
      logger: { error: errorSpy } as unknown as Logger,
      grab: {
        grab: async () => {
          throw new DownloadClientError(502, 'made_up_code');
        },
      },
    });
    expectToolError(await runGrab(deps), 'internal_error');
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it('guards schema failures on the id and the handle', async () => {
    const errorSpy = vi.fn();
    const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

    expectToolError(
      await tool(deps, 'grab_release').run(
        { module: 'tv', id: 'not-a-uuid', releaseHandle: 'handle-1' },
        GRAB_ADMIN,
      ),
      'internal_error',
    );
    expectToolError(
      await tool(deps, 'grab_release').run(
        { module: 'tv', id: SERIES_ID, releaseHandle: '' },
        GRAB_ADMIN,
      ),
      'internal_error',
    );
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});

describe('server paths (#604)', () => {
  it('reach admins only', async () => {
    const deps = stubDeps({
      booksLibraryStore: {
        getAuthorWithBooks: async () => null,
        getBookWithEditions: async () => ({
          book,
          authorName: 'Ursula K. Le Guin',
          qualityProfileName: null,
          coverUrl: null,
          editions: [{ ...bookEdition, filePath: '/data/media/books/Wizard.epub' }],
        }),
      },
    });
    const filePathFor = async (role: 'admin' | 'user') =>
      payload(
        await tool(deps, 'get_item').run(
          { module: 'books', id: BOOK_ID },
          { userId: 'u1', username: 'u1', role },
        ),
      );
    expect(await filePathFor('admin')).toMatchObject({
      editions: [{ filePath: '/data/media/books/Wizard.epub' }],
    });
    expect(await filePathFor('user')).toMatchObject({ editions: [{ filePath: 'Wizard.epub' }] });
  });
});
