import { describe, expect, it, vi } from 'vitest';
import type { MovieMetadataSearchHit } from '@mediarr/shared';
import { MovieMetadataError, type MovieMetadataProvider } from '../metadata/types.js';
import {
  identifyMovieFile,
  type MovieFileEvidence,
  type MovieIdentifyDeps,
} from './identify.js';
import type {
  IdentifiedFileLinkWrite,
  MovieFileLinkWrite,
  MovieImportStore,
  MovieRow,
  MovieTitleRow,
  MovieVersionWrite,
} from './store.js';

/**
 * Movie file identification (M25, issue #640): the five-step order, the
 * quality-based slot management, and the cases a person must choose (#645).
 * The fake store mirrors the real one's semantics — the coalescing add date,
 * the set-when-null backfill with its collision skip — so the rules are
 * tested the way the database behaves.
 */

interface FakeMovie extends MovieRow {
  title: string;
  /** The path the row carries; findMovieForFile matches on it (#640 step 1). */
  filePath: string | null;
  addedAt: Date | null;
}

interface FakeState {
  movies: FakeMovie[];
  /** The versions identification kept beside the slot (#640). */
  versions: MovieVersionWrite[];
  /** The file-slot writes identification made (#640). */
  links: IdentifiedFileLinkWrite[];
}

function fakeStore(state: Partial<FakeState> = {}): MovieImportStore & { state: FakeState } {
  const full: FakeState = { movies: [], versions: [], links: [], ...state };
  // Created ids never collide with the seeded ones — the tests seed rows by
  // hand and assert which row a link landed on.
  let nextId = 1;
  const createdId = (): string => {
    let id = `movie-${nextId}`;
    while (full.movies.some((movie) => movie.id === id)) {
      nextId += 1;
      id = `movie-${nextId}`;
    }
    nextId += 1;
    return id;
  };
  const unexpected = (method: string): never => {
    throw new Error(`identification must never call ${method}`);
  };
  const store: MovieImportStore & { state: FakeState } = {
    state: full,
    listMovieItems: () => unexpected('listMovieItems'),
    findMovieByTmdbId: async (tmdbId: number) =>
      full.movies.find((movie) => movie.tmdbId === tmdbId) ?? null,
    findMoviesByTitle: () => unexpected('findMoviesByTitle'),
    findMoviesByFoldedTitle: async (folded: string) =>
      full.movies
        .filter((movie) => movie.title.toLowerCase() === folded)
        .map((movie): MovieTitleRow => movie),
    findMovieForFile: async ({ libraryFileId, filePaths }) =>
      full.movies.find(
        (movie) =>
          movie.libraryFileId === libraryFileId ||
          (movie.filePath !== null && filePaths.includes(movie.filePath)),
      ) ?? null,
    createMovie: async (row: { title: string; tmdbId: number | null; year: number | null }) => {
      const created: FakeMovie = {
        id: createdId(),
        tmdbId: row.tmdbId,
        year: row.year,
        mediaItemId: null,
        libraryFileId: null,
        quality: null,
        title: row.title,
        filePath: null,
        addedAt: null,
      };
      full.movies.push(created);
      return created;
    },
    updateMovieFile: () => unexpected('updateMovieFile'),
    linkImportedFile: (write: MovieFileLinkWrite) => unexpected(`linkImportedFile (${write.movieId})`),
    linkIdentifiedFile: async (write: IdentifiedFileLinkWrite) => {
      full.links.push(write);
      // The replaced file stays as a version (#640), as the real store does.
      if (write.replacedFile !== undefined && write.replacedFile !== null) {
        full.versions.push({
          movieId: write.movieId,
          libraryFileId: write.replacedFile.libraryFileId,
          quality: write.replacedFile.quality,
        });
      }
      const movie = full.movies.find((row) => row.id === write.movieId);
      if (movie === undefined) {
        return false;
      }
      movie.filePath = write.filePath;
      movie.quality = write.quality;
      movie.libraryFileId = write.libraryFileId;
      // The date is set at the first link and never moved (#639's rule).
      movie.addedAt = movie.addedAt ?? write.addedAt;
      return true;
    },
    addMovieVersion: async (write: MovieVersionWrite) => {
      full.versions.push(write);
    },
    backfillMovieTmdbId: async (movieId: string, tmdbId: number) => {
      // Mirror the real store: skip when another row holds the id (UNIQUE),
      // and set-when-null so an existing id is never overwritten.
      const holder = full.movies.find(
        (movie) => movie.tmdbId === tmdbId && movie.id !== movieId,
      );
      if (holder !== undefined) {
        return false;
      }
      const row = full.movies.find((movie) => movie.id === movieId);
      if (row === undefined || row.tmdbId !== null) {
        return false;
      }
      row.tmdbId = tmdbId;
      return true;
    },
  };
  return store;
}

function fakeProvider(overrides: Partial<MovieMetadataProvider> = {}): MovieMetadataProvider {
  return {
    searchMovies: vi.fn(async () => [] as MovieMetadataSearchHit[]),
    getMovie: vi.fn(async () => null),
    findByImdbId: vi.fn(async () => null),
    ...overrides,
  };
}

const NOW = new Date('2026-12-28T12:00:00Z');

function hit(
  tmdbId: number,
  title: string,
  releaseDate: string | null = null,
): MovieMetadataSearchHit {
  return { tmdbId, title, overview: null, posterUrl: null, releaseDate };
}

function evidence(overrides: Partial<MovieFileEvidence> = {}): MovieFileEvidence {
  return {
    fileId: 'lf-1',
    filePath: 'Dune.2021.1080p.BluRay.x264.mkv',
    absolutePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
    folderName: null,
    fileName: 'Dune.2021.1080p.BluRay.x264.mkv',
    nameIds: { tmdbId: null, imdbId: null },
    nfo: null,
    ...overrides,
  };
}

function depsFor(
  store: MovieImportStore,
  provider: MovieMetadataProvider | null = fakeProvider(),
): MovieIdentifyDeps {
  return { store, metadataProvider: provider, now: () => NOW };
}

function trackedMovie(overrides: Partial<FakeMovie> & { title: string }): FakeMovie {
  const { id = 'movie-1', ...rest } = overrides;
  return {
    id,
    tmdbId: null,
    year: null,
    mediaItemId: null,
    libraryFileId: null,
    quality: null,
    filePath: null,
    addedAt: null,
    ...rest,
  };
}

const BLURAY_1080 = { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' } as const;
const BLURAY_2160 = { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' } as const;

describe('identifyMovieFile — step 1: the link stands', () => {
  it('keeps a movie that already points at the file and calls nothing', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ title: 'Dune', libraryFileId: 'lf-1' })],
    });
    const provider = fakeProvider();
    const outcome = await identifyMovieFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(provider.searchMovies).not.toHaveBeenCalled();
    expect(provider.findByImdbId).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('recognizes the file by the absolute path a media server reports', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          title: 'Dune',
          filePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
        }),
      ],
    });
    const outcome = await identifyMovieFile(depsFor(store), evidence());
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.links).toEqual([]);
  });
});

describe('identifyMovieFile — step 2: a provider id is identity', () => {
  it('links a tracked movie by the TMDB id, without a search', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-7', title: 'Dune', tmdbId: 43863 })],
    });
    const provider = fakeProvider();
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({ nameIds: { tmdbId: 43863, imdbId: null }, folderName: 'Dune (2021)' }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-7', created: false });
    expect(provider.searchMovies).not.toHaveBeenCalled();
    expect(store.state.movies[0]?.libraryFileId).toBe('lf-1');
    expect(store.state.movies[0]?.addedAt).toEqual(NOW);
  });

  it('is born with a TMDB id no movie carries yet', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({ nameIds: { tmdbId: 43863, imdbId: null } }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({
      title: 'Dune',
      tmdbId: 43863,
      year: 2021,
      libraryFileId: 'lf-1',
      quality: BLURAY_1080,
    });
  });

  it('adopts a title-only row with the id the name carries', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'Dune', year: 2021 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({ nameIds: { tmdbId: 43863, imdbId: null } }),
    );
    // The id resolves to no row, but the title rule finds one: it takes
    // the id instead of a duplicate being born beside it (#640).
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.movies).toHaveLength(1);
    expect(store.state.movies[0]?.tmdbId).toBe(43863);
  });

  it('resolves an IMDb id through the provider', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-7', title: 'The Matrix', tmdbId: 603, year: 1999 })],
    });
    const provider = fakeProvider({
      findByImdbId: vi.fn(async () => ({ tmdbId: 603, title: 'The Matrix', year: 1999 })),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        nameIds: { tmdbId: null, imdbId: 'tt0133093' },
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-7', created: false });
    expect(provider.searchMovies).not.toHaveBeenCalled();
  });

  it('falls through to the title rules when TMDB does not know the IMDb id', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [hit(603, 'The Matrix', '1999-03-31')]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        nameIds: { tmdbId: null, imdbId: 'tt0133093' },
      }),
    );
    expect(provider.findByImdbId).toHaveBeenCalledWith('tt0133093');
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603, year: 1999 });
  });

  it.each(
    ['unreachable', 'timeout', 'rate_limited', 'unauthorized', 'upstream', 'invalid_response'] as const,
  )('waits when the cross-reference answers %s', async (reason) => {
      const store = fakeStore({
        movies: [trackedMovie({ title: 'The Matrix', tmdbId: 603, year: 1999 })],
      });
      const provider = fakeProvider({
        findByImdbId: vi.fn(async () => {
          throw new MovieMetadataError(reason);
        }),
      });
      const outcome = await identifyMovieFile(
        depsFor(store, provider),
        evidence({
          filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
          absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
          fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
          nameIds: { tmdbId: null, imdbId: 'tt0133093' },
        }),
      );
      expect(outcome).toEqual({ outcome: 'waiting' });
      expect(provider.searchMovies).not.toHaveBeenCalled();
      expect(store.state.links).toEqual([]);
    },
  );

  it('ignores the IMDb id without a provider and is born from the name', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({ nameIds: { tmdbId: null, imdbId: 'tt0133093' } }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'Dune', tmdbId: null, year: 2021 });
  });
});

describe('identifyMovieFile — step 3: the NFO outranks the name', () => {
  it('takes title and year from the NFO, not the file name', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'whatever.mkv',
        absolutePath: '/media/movies/whatever.mkv',
        fileName: 'whatever.mkv',
        nfo: { tmdbId: null, imdbId: null, title: 'The Matrix', year: 1999 },
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
  });

  it('takes the NFO id over the name tag', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-7', title: 'Dune', tmdbId: 43863 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        nameIds: { tmdbId: 555, imdbId: null },
        nfo: { tmdbId: 43863, imdbId: null, title: 'Dune', year: 2021 },
      }),
    );
    // The NFO's id is the curated one: movie-7 links, and no 555 is born.
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-7', created: false });
    expect(store.state.movies).toHaveLength(1);
  });
});

describe('identifyMovieFile — step 4: title and year against tracked movies', () => {
  it('matches a scene name case-folded, without a provider call', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 })],
    });
    const provider = fakeProvider();
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'the.matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/the.matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'the.matrix.1999.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(provider.searchMovies).not.toHaveBeenCalled();
  });

  it('matches a title in another language as written', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: '기생충', year: 2019 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: '기생충.2019.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/기생충.2019.1080p.BluRay.x264.mkv',
        fileName: '기생충.2019.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
  });

  it('lets a title that is its year stand without vetoing itself', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: '1917', year: 2019 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: '1917.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/1917.1080p.BluRay.x264.mkv',
        fileName: '1917.1080p.BluRay.x264.mkv',
      }),
    );
    // The parsed year 1917 belongs to the title, not the release (#640).
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
  });

  it('takes the folder name over the file name', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({ id: 'movie-1', title: 'Dune', year: 2021 }),
        trackedMovie({ id: 'movie-2', title: 'Dune Part Two', year: 2024 }),
      ],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Dune (2021)/Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Dune (2021)/Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
        folderName: 'Dune (2021)',
        fileName: 'Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
  });

  it('refuses a lone match whose year disagrees and records it as a candidate', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 })],
    });
    const provider = fakeProvider();
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.2010.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [{ tmdbId: null, movieId: 'movie-1', title: 'The Matrix', year: 1999 }],
    });
    expect(provider.searchMovies).toHaveBeenCalledWith('The Matrix', { year: 2010 });
  });

  it('gives a remake its own row without a provider', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({
        filePath: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.2010.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-2', created: true });
    expect(store.state.movies).toHaveLength(2);
    expect(store.state.movies[1]).toMatchObject({ title: 'The Matrix', year: 2010 });
  });

  it('breaks a same-title tie by the year', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 }),
        trackedMovie({ id: 'movie-2', title: 'The Matrix', year: 2010 }),
      ],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.2010.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.2010.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-2', created: false });
  });

  it('lets a person choose when a tie survives the year, even with a clear hit', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({ id: 'movie-1', title: 'The Matrix', year: 1999 }),
        trackedMovie({ id: 'movie-2', title: 'The Matrix', year: 2010 }),
      ],
    });
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [hit(603, 'The Matrix', '1999-03-31')]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.mkv',
        absolutePath: '/media/movies/The.Matrix.mkv',
        fileName: 'The.Matrix.mkv',
      }),
    );
    // No parsed year: the tie stands, and the hit does not settle the rows.
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: 'movie-1', title: 'The Matrix', year: 1999 },
        { tmdbId: null, movieId: 'movie-2', title: 'The Matrix', year: 2010 },
        { tmdbId: 603, movieId: null, title: 'The Matrix', year: 1999 },
      ],
    });
    expect(store.state.movies).toHaveLength(2);
  });
});

describe('identifyMovieFile — step 5: the provider search', () => {
  it.each([
    ['the same year', '1999-03-31', 1999],
    ['one year apart with nothing closer', '2000-01-01', 2000],
  ])('is born from a clear match at %s', async (_case, releaseDate, year) => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [hit(603, 'The Matrix', releaseDate)]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603, year });
  });

  it('is ambiguous between two candidates one year apart', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [
        hit(603, 'The Matrix', '1998-01-01'),
        hit(703, 'The Matrix', '2000-01-01'),
      ]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: 603, movieId: null, title: 'The Matrix', year: 1998 },
        { tmdbId: 703, movieId: null, title: 'The Matrix', year: 2000 },
      ],
    });
    expect(store.state.movies).toHaveLength(0);
  });

  it.each(
    ['unreachable', 'timeout', 'rate_limited', 'unauthorized', 'upstream', 'invalid_response'] as const,
  )('waits when the search answers %s — the file keeps its state (#640)', async (reason) => {
      const store = fakeStore();
      const provider = fakeProvider({
        searchMovies: vi.fn(async () => {
          throw new MovieMetadataError(reason);
        }),
      });
      const outcome = await identifyMovieFile(depsFor(store, provider), evidence());
      expect(outcome).toEqual({ outcome: 'waiting' });
      expect(store.state.links).toEqual([]);
    },
  );

  it('reads not_found as no hits', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => {
        throw new MovieMetadataError('not_found');
      }),
    });
    const outcome = await identifyMovieFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('creates from the file name when no provider is configured', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(depsFor(store, null), evidence());
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'Dune', tmdbId: null, year: 2021 });
  });
});

describe('identifyMovieFile — the file slot and versions (#640)', () => {
  it('takes the better file into the slot and keeps the old one as a version', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-old',
          quality: BLURAY_1080,
          filePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
          addedAt: new Date('2026-01-01T00:00:00Z'),
        }),
      ],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Dune.2021.2160p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Dune.2021.2160p.BluRay.x264.mkv',
        fileName: 'Dune.2021.2160p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.movies[0]).toMatchObject({
      libraryFileId: 'lf-1',
      quality: BLURAY_2160,
      // The first link's date never moves (#639's rule).
      addedAt: new Date('2026-01-01T00:00:00Z'),
    });
    expect(store.state.versions).toEqual([
      { movieId: 'movie-1', libraryFileId: 'lf-old', quality: BLURAY_1080 },
    ]);
  });

  it('keeps a worse file as a version without touching the slot', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-better',
          quality: BLURAY_2160,
          filePath: '/media/movies/Dune.2021.2160p.BluRay.x264.mkv',
        }),
      ],
    });
    const outcome = await identifyMovieFile(depsFor(store), evidence());
    expect(outcome).toEqual({ outcome: 'version', movieId: 'movie-1' });
    expect(store.state.movies[0]?.libraryFileId).toBe('lf-better');
    expect(store.state.versions).toEqual([
      { movieId: 'movie-1', libraryFileId: 'lf-1', quality: BLURAY_1080 },
    ]);
    expect(store.state.links).toEqual([]);
  });

  it('never churns the link with an ungraded file', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-better',
          quality: BLURAY_2160,
          filePath: '/media/movies/Dune.2021.2160p.BluRay.x264.mkv',
        }),
      ],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Dune (2021).mkv',
        absolutePath: '/media/movies/Dune (2021).mkv',
        fileName: 'Dune (2021).mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'version', movieId: 'movie-1' });
    expect(store.state.movies[0]?.libraryFileId).toBe('lf-better');
  });
});

describe('identifyMovieFile — nothing to go on', () => {
  it('records a file whose name parses to nothing as unidentified', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: '1080p.mkv',
        absolutePath: '/media/movies/1080p.mkv',
        fileName: '1080p.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(provider.searchMovies).not.toHaveBeenCalled();
  });

  it('is born with the provider title when the name parses to nothing but the id resolves', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      findByImdbId: vi.fn(async () => ({ tmdbId: 603, title: 'The Matrix', year: 1999 })),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: '1080p.mkv',
        absolutePath: '/media/movies/1080p.mkv',
        fileName: '1080p.mkv',
        nameIds: { tmdbId: null, imdbId: 'tt0133093' },
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603, year: 1999 });
  });
});