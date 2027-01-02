import { describe, expect, it } from 'vitest';
import {
  API_TOKEN_DTO,
  API_TOKEN_LIMIT_PER_USER,
  AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST,
  AUDIOBOOK_COVER_PICK_REQUEST,
  AUDIOBOOK_COVER_STATE_DTO,
  AUDIOBOOK_COVER_URL_REQUEST,
  ARTWORK_KIND,
  BACKDROP_FEATURED_WIDTH,
  BACKDROP_TILE_WIDTH,
  CREATE_API_TOKEN_REQUEST,
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  MODULE_VISIBILITY_LIMIT,
  MODULE_VISIBILITY_REQUEST,
  MODULE_VISIBILITY_RESPONSE,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  ROOT_FOLDER_STATE,
  STATS_BOOKS_MODULE_DTO,
  STATS_DECADE_COUNT_DTO,
  STATS_HISTORY_DAY_DTO,
  STATS_HISTORY_RESPONSE_DTO,
  STATS_MODULE_STATS_DTO,
  STATS_MONTH_COUNT_DTO,
  STATS_MOVIES_MODULE_DTO,
  STATS_MUSIC_MODULE_DTO,
  STATS_OVERVIEW_RESPONSE_DTO,
  STATS_QUALITY_UNGRADED,
  STATS_TV_MODULE_DTO,
  STORAGE_FOLDER_REASON,
  SYSTEM_STATS_RESPONSE_DTO,
  authorPhotoUrl,
  artistArtworkUrl,
  artworkUrl,
  backdropUrlsFor,
  parseEpisodeNamingFormat,
  parseMovieNamingFormat,
} from './api.js';

describe('parseEpisodeNamingFormat (issue #111)', () => {
  it('accepts the default format and trims surrounding whitespace', () => {
    expect(parseEpisodeNamingFormat(EPISODE_NAMING_DEFAULT_FORMAT)).toEqual({
      ok: true,
      format: EPISODE_NAMING_DEFAULT_FORMAT,
    });
    expect(parseEpisodeNamingFormat('  {episode:00}  ')).toEqual({
      ok: true,
      format: '{episode:00}',
    });
  });

  it('accepts literal text and unpaired braces', () => {
    expect(parseEpisodeNamingFormat('Show S01E{episode:00} [GRP]')).toEqual({
      ok: true,
      format: 'Show S01E{episode:00} [GRP]',
    });
    // Unpaired braces are literal text; a `{` … `}` span is one token.
    expect(parseEpisodeNamingFormat('left { bracket')).toEqual({
      ok: true,
      format: 'left { bracket',
    });
    expect(parseEpisodeNamingFormat('lone } brace')).toEqual({
      ok: true,
      format: 'lone } brace',
    });
  });

  it('rejects empty and non-string input', () => {
    expect(parseEpisodeNamingFormat('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(42)).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects formats over the length cap', () => {
    const tooLong = '{series}'.padEnd(EPISODE_NAMING_FORMAT_MAX_LENGTH + 1, 'x');
    expect(parseEpisodeNamingFormat(tooLong)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects unknown placeholders and lists them, deduped', () => {
    expect(
      parseEpisodeNamingFormat('{series} - S{season:00}E{episode:00} - {seasn} {seasn}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{seasn}'],
    });
    expect(
      parseEpisodeNamingFormat('{Series} {episode} {simple title}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{Series}', '{episode}'],
    });
  });

  it('treats nested-brace fragments as unknown tokens', () => {
    expect(parseEpisodeNamingFormat('{a{series}}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{a{series}'],
    });
  });
});

describe('parseMovieNamingFormat (issue #37)', () => {
  it('accepts the default format and trims surrounding whitespace', () => {
    expect(parseMovieNamingFormat(MOVIE_NAMING_DEFAULT_FORMAT)).toEqual({
      ok: true,
      format: MOVIE_NAMING_DEFAULT_FORMAT,
    });
    expect(parseMovieNamingFormat('  {movie}  ')).toEqual({
      ok: true,
      format: '{movie}',
    });
  });

  it('accepts literal text and unpaired braces', () => {
    expect(parseMovieNamingFormat('The Matrix {year} [1080p]')).toEqual({
      ok: true,
      format: 'The Matrix {year} [1080p]',
    });
    // Unpaired braces are literal text; a `{` … `}` span is one token.
    expect(parseMovieNamingFormat('left { bracket')).toEqual({
      ok: true,
      format: 'left { bracket',
    });
    expect(parseMovieNamingFormat('lone } brace')).toEqual({
      ok: true,
      format: 'lone } brace',
    });
  });

  it('rejects empty and non-string input', () => {
    expect(parseMovieNamingFormat('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat(42)).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects formats over the length cap', () => {
    const tooLong = '{movie}'.padEnd(MOVIE_NAMING_FORMAT_MAX_LENGTH + 1, 'x');
    expect(parseMovieNamingFormat(tooLong)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects unknown placeholders and lists them, deduped', () => {
    expect(
      parseMovieNamingFormat('{movie} ({year}) - {production year} {production year}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{production year}'],
    });
    // Case-sensitive vocabulary: {Movie} is not {movie}.
    expect(parseMovieNamingFormat('{Movie} {year}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{Movie}'],
    });
  });

  it('does not share the episode vocabulary (issue #111 tokens are unknown here)', () => {
    expect(parseMovieNamingFormat('{series} - {simple title}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{series}', '{simple title}'],
    });
    // ...and vice versa: the movie vocabulary never leaks into episodes.
    expect(parseEpisodeNamingFormat('{movie} ({year})')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{movie}', '{year}'],
    });
  });
});

describe('API token schemas (issue #215)', () => {
  it('trims the token name and enforces the 1–100 bound', () => {
    expect(CREATE_API_TOKEN_REQUEST.parse({ name: '  agent  ' })).toEqual({ name: 'agent' });
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: '' }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: '   ' }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: 'x'.repeat(101) }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: 'x'.repeat(100) }).success).toBe(true);
  });

  it('shapes the DTO without any plaintext or hash field', () => {
    const dto = API_TOKEN_DTO.parse({
      id: 'token-1',
      userId: 'user-1',
      name: 'agent',
      tokenPrefix: 'mdr_x7Qa1B',
      createdAt: '2026-12-18T00:00:00.000Z',
      lastUsedAt: null,
    });
    expect(dto.lastUsedAt).toBeNull();
    expect(Object.keys(dto).sort()).toEqual(
      ['createdAt', 'id', 'lastUsedAt', 'name', 'tokenPrefix', 'userId'].sort(),
    );
    // A DTO missing a required field is rejected, not defaulted.
    expect(API_TOKEN_DTO.safeParse({ id: 'token-1' }).success).toBe(false);
  });

  it('pins the per-user cap the server enforces', () => {
    expect(API_TOKEN_LIMIT_PER_USER).toBe(25);
  });
});

describe('module visibility schemas (issue #166)', () => {
  it('accepts slug-shaped module ids, including ids outside the registry', () => {
    // 'games' is no longer a web module — #213 removed its stub; slug-shaped
    // ids stay valid so a previously stored hidden value keeps parsing.
    expect(MODULE_VISIBILITY_REQUEST.parse({ hidden: ['tv', 'books', 'games'] })).toEqual({
      hidden: ['tv', 'books', 'games'],
    });
    expect(MODULE_VISIBILITY_REQUEST.parse({ hidden: [] })).toEqual({ hidden: [] });
  });

  it('rejects ids that are not lowercase slugs', () => {
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['TV'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['tv shows'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['-tv'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: [''] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['tv/books'] }).success).toBe(false);
  });

  it('enforces the list cap and the body shape', () => {
    const tooMany = Array.from({ length: MODULE_VISIBILITY_LIMIT + 1 }, (_, index) => `m${index}`);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: tooMany }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: 'books' }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({}).success).toBe(false);
  });

  it('answers with the hidden list', () => {
    expect(MODULE_VISIBILITY_RESPONSE.parse({ hidden: ['books'] })).toEqual({
      hidden: ['books'],
    });
    expect(MODULE_VISIBILITY_RESPONSE.safeParse({}).success).toBe(false);
  });
});

describe('stats DTOs (issue #260)', () => {
  const pipeline = {
    grabbed: 40,
    imported: 33,
    downloading: 4,
    failed: 3,
    grabbedBytes: 12_345_678_901,
    grabbedUnknownSize: 2,
    imports: { succeeded: 33, failed: 3, filesImported: 120, filesSkipped: 4 },
  };
  const moduleStats = {
    moduleId: 'tv',
    unit: 'episodes',
    have: 27,
    missing: 5,
    percent: 84,
    monitored: 30,
    titles: 12,
    unmatched: 1,
    addedPerMonth: [
      { month: '2026-07', count: 3 },
      { month: '2026-08', count: 5 },
      { month: '2026-09', count: 2 },
      { month: '2026-10', count: 6 },
      { month: '2026-11', count: 4 },
      { month: '2026-12', count: 2 },
    ],
    decades: [{ decade: 1980, count: 4 }],
    titlesWithoutYear: 1,
    quality: [{ label: STATS_QUALITY_UNGRADED, count: 1 }],
    pipeline,
  };

  it('accepts the shared per-module stat set', () => {
    expect(STATS_MODULE_STATS_DTO.parse(moduleStats)).toEqual(moduleStats);
  });

  it('accepts each module-specific set built on the shared set', () => {
    expect(
      STATS_TV_MODULE_DTO.parse({
        ...moduleStats,
        series: 12,
        seasons: 30,
        episodes: 32,
        episodesAiringInNext7Days: 2,
        perSeriesCompletion: [
          { seriesId: 's1', seriesTitle: 'Example Show', have: 27, missing: 5 },
        ],
      }),
    ).toMatchObject({ moduleId: 'tv' });
    expect(
      STATS_MOVIES_MODULE_DTO.parse({ ...moduleStats, movies: 3, collections: 1, monitoredCollections: 1 }),
    ).toMatchObject({ moduleId: 'tv' });
    expect(
      STATS_MUSIC_MODULE_DTO.parse({
        ...moduleStats,
        unit: 'albums',
        artists: 9,
        albums: 9,
        tracks: 112,
        playtimeMs: 3_600_000,
      }),
    ).toMatchObject({ unit: 'albums' });
    expect(
      STATS_BOOKS_MODULE_DTO.parse({
        ...moduleStats,
        unit: 'books',
        authors: 8,
        books: 8,
        editions: 10,
        booksWithoutFiles: 1,
      }),
    ).toMatchObject({ unit: 'books' });
  });

  it('rejects negative counts, out-of-range percent and unknown units', () => {
    expect(STATS_MODULE_STATS_DTO.safeParse({ ...moduleStats, missing: -1 }).success).toBe(false);
    expect(STATS_MODULE_STATS_DTO.safeParse({ ...moduleStats, percent: 101 }).success).toBe(false);
    expect(STATS_MODULE_STATS_DTO.safeParse({ ...moduleStats, percent: -1 }).success).toBe(false);
    expect(STATS_MODULE_STATS_DTO.safeParse({ ...moduleStats, unit: 'games' }).success).toBe(false);
    expect(STATS_MODULE_STATS_DTO.safeParse({ ...moduleStats, pipeline: { ...pipeline, grabbedBytes: -1 } }).success).toBe(false);
  });

  it('rejects malformed month and decade values', () => {
    expect(STATS_MONTH_COUNT_DTO.safeParse({ month: '2026-7', count: 1 }).success).toBe(false);
    expect(STATS_MONTH_COUNT_DTO.safeParse({ month: '2026-13', count: 1 }).success).toBe(false);
    expect(STATS_MONTH_COUNT_DTO.safeParse({ month: '2026-12', count: 1 }).success).toBe(true);
    expect(STATS_DECADE_COUNT_DTO.safeParse({ decade: 1985, count: 1 }).success).toBe(false);
    expect(STATS_DECADE_COUNT_DTO.safeParse({ decade: 1980.5, count: 1 }).success).toBe(false);
    expect(STATS_DECADE_COUNT_DTO.parse({ decade: 1980, count: 1 })).toEqual({
      decade: 1980,
      count: 1,
    });
  });

  it('accepts snapshot rows and the history response, rejecting malformed days', () => {
    const row = {
      moduleId: 'tv',
      day: '2026-12-02',
      titles: 12,
      total: 32,
      have: 27,
      missing: 5,
      monitored: 30,
      playtimeMs: 0,
      grabbedBytes: 1_000_000_000,
      grabbedUnknownSize: 0,
      titlesAdded: 2,
    };
    expect(STATS_HISTORY_RESPONSE_DTO.parse({ firstDay: '2026-12-02', rows: [row] })).toEqual({
      firstDay: '2026-12-02',
      rows: [row],
    });
    expect(STATS_HISTORY_DAY_DTO.safeParse({ ...row, day: '2026-12-2' }).success).toBe(false);
    expect(STATS_HISTORY_DAY_DTO.safeParse({ ...row, day: '2026-12-02T00:00:00Z' }).success).toBe(false);
    expect(STATS_HISTORY_DAY_DTO.safeParse({ ...row, day: '2026-02-30' }).success).toBe(false);
    expect(STATS_HISTORY_DAY_DTO.safeParse({ ...row, day: '2026-99-99' }).success).toBe(false);
    // Before the first snapshot runs there is no first day.
    expect(STATS_HISTORY_RESPONSE_DTO.parse({ firstDay: null, rows: [] })).toEqual({
      firstDay: null,
      rows: [],
    });
  });

  it('accepts a null percent for a module with nothing to count', () => {
    expect(
      STATS_MODULE_STATS_DTO.parse({ ...moduleStats, have: 0, missing: 0, percent: null }),
    ).toMatchObject({ percent: null });
  });

  it('accepts the overview response with per-module sets and totals', () => {
    const overview = {
      modules: [moduleStats],
      totals: pipeline,
    };
    expect(STATS_OVERVIEW_RESPONSE_DTO.parse(overview)).toEqual(overview);
    expect(STATS_OVERVIEW_RESPONSE_DTO.safeParse({ modules: [moduleStats] }).success).toBe(false);
  });
});

describe('system stats DTOs (issue #266)', () => {
  const systemStats = {
    postgres: {
      databaseSizeBytes: 8_421_344,
      topTables: [{ table: 'public.library_files', sizeBytes: 2_097_152 }],
      connections: 3,
      cacheHitRatio: 0.9876,
    },
    redis: {
      usedMemoryBytes: 1_234_567,
      connectedClients: 4,
      keyspaceHits: 100,
      keyspaceMisses: 7,
      opsPerSecond: 12,
    },
    queue: {
      waiting: 2,
      active: 1,
      delayed: 5,
      // The per-job breakdown (#514): one job with recorded outcomes and
      // one that has not run — both shapes the endpoint answers.
      jobs: [
        {
          jobName: 'download.import',
          waiting: 2,
          active: 1,
          delayed: 0,
          completed: 7,
          failed: 1,
          lastRunAt: '2026-12-27T23:30:00.000Z',
          lastOutcome: 'failed',
          lastDurationMs: 1500,
          lastErrorCode: '23505',
        },
        {
          jobName: 'stats.snapshot',
          waiting: 0,
          active: 0,
          delayed: 0,
          completed: 0,
          failed: 0,
          lastRunAt: null,
          lastOutcome: null,
          lastDurationMs: null,
          lastErrorCode: null,
        },
      ],
    },
    apiTraffic: {
      requestsPerMinute: 30,
      totalRequests: 1234,
      errorRate: 0.01,
      latency: { p50Ms: 2.5, p95Ms: 18.25, p99Ms: 40 },
      topEndpoints: [{ endpoint: 'GET /api/v1/stats/system', requests: 10, errors: 0 }],
    },
    server: {
      process: { rssBytes: 120_000_000, heapUsedBytes: 40_000_000, heapTotalBytes: 60_000_000 },
      cgroup: {
        memoryCurrentBytes: 200_000_000,
        memoryLimitBytes: 512_000_000,
        cpuUsageMs: 1500.5,
        cpuThrottledMs: 0,
      },
    },
    storage: {
      filesystems: [
        {
          totalBytes: 480_103_094_400,
          usedBytes: 210_000_000_000,
          availableBytes: 250_103_094_400,
          rootFolders: [
            { path: '/media/movies', moduleId: 'movies' },
            { path: '/media/tv', moduleId: 'tv' },
          ],
        },
      ],
      unavailable: [{ path: '/media/books', moduleId: 'books', reason: 'not_found' }],
    },
  };

  it('accepts a full system-stats response', () => {
    expect(SYSTEM_STATS_RESPONSE_DTO.parse(systemStats)).toEqual(systemStats);
  });

  it('accepts the nulls the collectors answer outside a container', () => {
    // No cgroup files (a dev run outside a container), no block accesses
    // and no requests recorded yet.
    const degraded = {
      postgres: { ...systemStats.postgres, cacheHitRatio: null },
      redis: systemStats.redis,
      queue: systemStats.queue,
      apiTraffic: {
        ...systemStats.apiTraffic,
        errorRate: null,
        latency: { p50Ms: 0, p95Ms: 0, p99Ms: 0 },
        topEndpoints: [],
      },
      server: {
        process: systemStats.server.process,
        cgroup: {
          memoryCurrentBytes: null,
          memoryLimitBytes: null,
          cpuUsageMs: null,
          cpuThrottledMs: null,
        },
      },
      storage: systemStats.storage,
    };
    expect(SYSTEM_STATS_RESPONSE_DTO.parse(degraded)).toMatchObject({
      postgres: { cacheHitRatio: null },
      apiTraffic: { errorRate: null, topEndpoints: [] },
      server: { cgroup: { memoryCurrentBytes: null, memoryLimitBytes: null } },
    });
  });

  it('rejects negative sizes, out-of-range ratios and a missing section', () => {
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({ ...systemStats, queue: { ...systemStats.queue, waiting: -1 } })
        .success,
    ).toBe(false);
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({ ...systemStats, postgres: { ...systemStats.postgres, cacheHitRatio: 1.5 } })
        .success,
    ).toBe(false);
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({ ...systemStats, postgres: { ...systemStats.postgres, cacheHitRatio: -0.1 } })
        .success,
    ).toBe(false);
    // A per-job entry with a non-outcome value fails like any other field (#514).
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({
        ...systemStats,
        queue: {
          ...systemStats.queue,
          jobs: [
            {
              jobName: 'download.import',
              waiting: 0,
              active: 0,
              delayed: 0,
              completed: 0,
              failed: 0,
              lastRunAt: null,
              lastOutcome: 'exploded',
              lastDurationMs: null,
              lastErrorCode: null,
            },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({
        postgres: systemStats.postgres,
        queue: systemStats.queue,
        apiTraffic: systemStats.apiTraffic,
        server: systemStats.server,
        storage: systemStats.storage,
      }).success,
    ).toBe(false);
  });

  it('rejects a storage section with an unknown reason, a negative figure or a missing list (#513)', () => {
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({
        ...systemStats,
        storage: {
          filesystems: [],
          unavailable: [{ path: '/media/books', moduleId: 'books', reason: 'gone' }],
        },
      }).success,
    ).toBe(false);
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({
        ...systemStats,
        storage: {
          filesystems: [{ totalBytes: -1, usedBytes: 0, availableBytes: 0, rootFolders: [] }],
          unavailable: [],
        },
      }).success,
    ).toBe(false);
    expect(
      SYSTEM_STATS_RESPONSE_DTO.safeParse({
        ...systemStats,
        storage: { filesystems: [] },
      }).success,
    ).toBe(false);
  });

  it('derives the storage reason codes from the root-folder states (#513)', () => {
    // One vocabulary for one problem: the storage section's codes are the
    // root-folder states (#604) minus the two that mean the folder is
    // reachable, so the settings list and the system stats never answer
    // differently for the same folder — and a state added there arrives
    // here without a second maintenance step.
    expect(STORAGE_FOLDER_REASON.options).toEqual(
      ROOT_FOLDER_STATE.options.filter(
        (state) => state !== 'writable' && state !== 'read_only',
      ),
    );
  });
});

describe('backdropUrlsFor (issue #586)', () => {
  it('builds TMDB URLs at the tile and featured widths from a stored path', () => {
    expect(BACKDROP_TILE_WIDTH).toBe(780);
    expect(BACKDROP_FEATURED_WIDTH).toBe(1280);
    expect(backdropUrlsFor({ backdropPath: '/backdrop.jpg' })).toEqual({
      backdropUrl: 'https://image.tmdb.org/t/p/w780/backdrop.jpg',
      backdropUrlLarge: 'https://image.tmdb.org/t/p/w1280/backdrop.jpg',
    });
  });

  it('answers null without a stored path', () => {
    expect(backdropUrlsFor({ backdropPath: null })).toEqual({
      backdropUrl: null,
      backdropUrlLarge: null,
    });
  });
});

describe('authorPhotoUrl (issue #192)', () => {
  it('derives the covers URL from an OpenLibrary author key', () => {
    expect(authorPhotoUrl('OL27695A')).toBe(
      'https://covers.openlibrary.org/a/olid/OL27695A-M.jpg',
    );
  });

  it('returns null for unmatched authors', () => {
    expect(authorPhotoUrl(null)).toBeNull();
  });

  it('returns null for malformed keys rather than building a guessed URL', () => {
    expect(authorPhotoUrl('')).toBeNull();
    expect(authorPhotoUrl('OL27695')).toBeNull();
    expect(authorPhotoUrl('OL27695W')).toBeNull();
    expect(authorPhotoUrl('ol27695a')).toBeNull();
    expect(authorPhotoUrl('OL27695A/../../etc/passwd')).toBeNull();
  });
});

describe('the pictures that Mediarr keeps (issue #644)', () => {
  it('have an address with their version, and none without a picture', () => {
    expect(artworkUrl('album', 'a1', 'cover', 'v1')).toBe(
      '/api/v1/artwork/album/a1/cover?width=600&v=v1',
    );
    expect(artworkUrl('album', 'a1', 'cover', null)).toBeNull();
  });

  it('go before an album cover for an artist', () => {
    const artist = {
      id: 'x',
      artworkVersion: 'v1',
      albumCover: { albumId: 'a1', version: 'v2' },
    };
    expect(artistArtworkUrl(artist)).toContain('/artwork/artist/x/cover');
    expect(artistArtworkUrl({ ...artist, artworkVersion: null })).toContain('/artwork/album/a1/cover');
  });

  it('are the backdrop only for a title that TMDB has none of', () => {
    const own = { kind: 'movie', id: 'm1', version: 'v1' } as const;
    expect(backdropUrlsFor({ backdropPath: null, own })).toEqual({
      backdropUrl: '/api/v1/artwork/movie/m1/backdrop?width=780&v=v1',
      backdropUrlLarge: '/api/v1/artwork/movie/m1/backdrop?width=1280&v=v1',
    });
    expect(backdropUrlsFor({ backdropPath: '/b.jpg', own }).backdropUrl).toContain('tmdb.org');
  });
});

describe('the audiobook cover DTOs (issue #410)', () => {
  it('serve the audiobook kinds of picture, and no others', () => {
    expect(ARTWORK_KIND.safeParse('audiobook').success).toBe(true);
    expect(ARTWORK_KIND.safeParse('audiobookAuthor').success).toBe(true);
    expect(ARTWORK_KIND.safeParse('podcast').success).toBe(false);
  });

  it('guard the ASIN of a cover pick the way #407\'s routes guard it', () => {
    // Without one a book falls back to the ASIN it already carries.
    expect(AUDIOBOOK_COVER_PICK_REQUEST.safeParse({}).success).toBe(true);
    expect(
      AUDIOBOOK_COVER_PICK_REQUEST.safeParse({ asin: 'B08G9PH11Z', region: 'uk' }).success,
    ).toBe(true);
    expect(AUDIOBOOK_COVER_PICK_REQUEST.safeParse({ asin: 'short' }).success).toBe(false);
    expect(AUDIOBOOK_COVER_PICK_REQUEST.safeParse({ asin: 'B08G9PH11' }).success).toBe(false);
    expect(AUDIOBOOK_COVER_PICK_REQUEST.safeParse({ region: 'br' }).success).toBe(false);
  });

  it('need the ASIN for an author image, until #409 stores one', () => {
    expect(AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST.safeParse({}).success).toBe(false);
    expect(AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST.safeParse({ asin: 'B08G9PH11Z' }).success).toBe(
      true,
    );
  });

  it('take a cover address, trimmed, within its bounds', () => {
    expect(
      AUDIOBOOK_COVER_URL_REQUEST.parse({ url: '  https://x.example.com/c.jpg  ' }).url,
    ).toBe('https://x.example.com/c.jpg');
    expect(AUDIOBOOK_COVER_URL_REQUEST.safeParse({ url: '   ' }).success).toBe(false);
    expect(AUDIOBOOK_COVER_URL_REQUEST.safeParse({}).success).toBe(false);
    expect(AUDIOBOOK_COVER_URL_REQUEST.safeParse({ url: 'x'.repeat(2049) }).success).toBe(false);
  });

  it('answer the state of a cover with its source, version and address', () => {
    expect(
      AUDIOBOOK_COVER_STATE_DTO.safeParse({
        source: 'manual',
        version: 'v1',
        url: '/api/v1/artwork/audiobook/b1/cover?width=600&v=v1',
      }).success,
    ).toBe(true);
    // A title without a picture answers nulls, never a guessed address.
    expect(AUDIOBOOK_COVER_STATE_DTO.safeParse({ source: null, version: null, url: null }).success).toBe(
      true,
    );
    expect(
      AUDIOBOOK_COVER_STATE_DTO.safeParse({ source: 'guessed', version: null, url: null }).success,
    ).toBe(false);
  });
});
