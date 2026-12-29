import { describe, expect, it, vi } from 'vitest';
import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';
import { qualityRank } from '../quality/grade.js';
import { MovieMetadataError, type MovieMetadataProvider } from '../metadata/types.js';
import { foldTitle } from './filename.js';
import {
  identifyMovieFile,
  promoteSurvivingVersions,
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
  /**
   * The absolute path the row carries; findMovieForFile matches on it —
   * the relative path in two root folders is two files (#687 review).
   */
  filePath: string | null;
  addedAt: Date | null;
}

interface FakeState {
  movies: FakeMovie[];
  /** The versions identification kept beside the slot (#640). */
  versions: MovieVersionWrite[];
  /** The file-slot writes identification made (#640). */
  links: IdentifiedFileLinkWrite[];
  /** The library_files rows the scanner marked gone (#687 review). */
  goneFiles: string[];
  /** The paths the version files carry, for findVersionToPromote. */
  versionPaths: Record<string, string>;
}

function fakeStore(state: Partial<FakeState> = {}): MovieImportStore & { state: FakeState } {
  const full: FakeState = {
    movies: [],
    versions: [],
    links: [],
    goneFiles: [],
    versionPaths: {},
    ...state,
  };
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
      folded === ''
        ? []
        : // The real store folds the rows in JS with the same pure function
          // (#687 review) — the fake mirrors that, not SQL's lower().
          full.movies
            .filter((movie) => foldTitle(movie.title) === folded)
            .map((movie): MovieTitleRow => movie),
    findMovieForFile: async ({ libraryFileId, absolutePath }) =>
      full.movies.find(
        (movie) =>
          movie.libraryFileId === libraryFileId ||
          (movie.libraryFileId === null &&
            movie.filePath !== null &&
            movie.filePath === absolutePath),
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
    movieFileGone: async (libraryFileId: string) => full.goneFiles.includes(libraryFileId),
    findVersionToPromote: async (movieId: string) => {
      // The real store's pick: the best-graded version whose file is not
      // gone, a tie falling to the file id (#687 review). The fake mirrors
      // it so the promotion rules are tested the way the table behaves.
      const candidates = full.versions.filter(
        (version) => version.movieId === movieId && !full.goneFiles.includes(version.libraryFileId),
      );
      if (candidates.length === 0) {
        return null;
      }
      const rankOf = (quality: MovieVersionWrite['quality']): number | null =>
        quality === null ? null : qualityRank(quality);
      let best = candidates[0]!;
      for (const candidate of candidates.slice(1)) {
        const candidateRank = rankOf(candidate.quality);
        const bestRank = rankOf(best.quality);
        const better = candidateRank !== null && (bestRank === null || candidateRank < bestRank);
        const tieBreak = candidateRank === bestRank && candidate.libraryFileId < best.libraryFileId;
        if (better || tieBreak) {
          best = candidate;
        }
      }
      return {
        libraryFileId: best.libraryFileId,
        quality: best.quality,
        filePath: full.versionPaths[best.libraryFileId] ?? `/media/movies/${best.libraryFileId}.mkv`,
      };
    },
    findMoviesToPromote: async () =>
      full.movies.filter(
        (movie) =>
          (movie.libraryFileId === null
            ? movie.mediaItemId === null
            : full.goneFiles.includes(movie.libraryFileId)) &&
          full.versions.some(
            (version) =>
              version.movieId === movie.id && !full.goneFiles.includes(version.libraryFileId),
          ),
      ),
    removeMovieVersion: async (movieId: string, libraryFileId: string) => {
      full.versions = full.versions.filter(
        (version) =>
          !(version.movieId === movieId && version.libraryFileId === libraryFileId),
      );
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
  originalTitle: string | null = null,
): MovieMetadataSearchHit {
  return { tmdbId, title, originalTitle, overview: null, posterUrl: null, releaseDate };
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

  it('sets the file link on a movie the sync reported by path (#687 review)', async () => {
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
    // The sync reported the path but never linked the file, and playback
    // needs that link — identification sets it here (#687 review).
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({ movieId: 'movie-1', libraryFileId: 'lf-1' });
    expect(store.state.movies[0]?.libraryFileId).toBe('lf-1');
  });

  it('does not match a movie by the same relative path in another root folder (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Something Else',
          filePath: '/media/other/Dune.2021.1080p.BluRay.x264.mkv',
        }),
      ],
    });
    const outcome = await identifyMovieFile(depsFor(store, null), evidence());
    // The absolute path carries the root folder in itself: the movie under
    // /media/other is not the file under /media/movies, and the file is
    // born from its own name beside it (#687 review).
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-2', created: true });
    expect(store.state.movies[0]?.libraryFileId).toBeNull();
    expect(store.state.movies[1]).toMatchObject({ title: 'Dune', libraryFileId: 'lf-1' });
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

  it('does not link an id to a movie of that title with another id (#687 review)', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ title: 'Dune', tmdbId: 438631, year: 2021 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({ fileName: 'Dune.1080p.BluRay.mkv', nameIds: { tmdbId: 841, imdbId: null } }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-2', created: true });
    expect(store.state.movies[1]).toMatchObject({ title: 'Dune', tmdbId: 841 });
  });

  it('titles a movie born with an id as the provider does (#687 review)', async () => {
    const file = {
      folderName: 'The Matrix (1999) {tmdb-603}',
      fileName: 'movie.mkv',
      nameIds: { tmdbId: 603, imdbId: null },
    };
    const details = { title: 'The Matrix', releaseDate: '1999-03-31' } as MovieMetadata;
    const known = fakeStore();
    await identifyMovieFile(
      depsFor(known, fakeProvider({ getMovie: vi.fn(async () => details) })),
      evidence(file),
    );
    expect(known.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603, year: 1999 });

    // The id is enough to go on when the provider cannot be reached.
    const offline = fakeStore();
    const getMovie = vi.fn(async () => {
      throw new MovieMetadataError('unreachable');
    });
    const outcome = await identifyMovieFile(
      depsFor(offline, fakeProvider({ getMovie })),
      evidence(file),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(offline.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603 });
  });

  it('does not look up an IMDb id beside a TMDB id (#687 review)', async () => {
    const provider = fakeProvider();
    const store = fakeStore();
    await identifyMovieFile(
      depsFor(store, provider),
      evidence({ nameIds: { tmdbId: 438631, imdbId: 'tt0000001' } }),
    );
    expect(provider.findByImdbId).not.toHaveBeenCalled();
    expect(store.state.movies[0]?.tmdbId).toBe(438631);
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

  it('falls through to the title rules when the cross-reference answers not_found (#687 review)', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      findByImdbId: vi.fn(async () => {
        throw new MovieMetadataError('not_found');
      }),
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
    // not_found is an answer — the provider said it does not know the id —
    // never a failure to wait on: the title rules get their turn exactly
    // as they do after a null (#687 review).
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
      expect(outcome).toEqual({ outcome: 'waiting', reason });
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

  it('matches a title folded for accents and punctuation (#687 review)', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'Amélie', year: 2001 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Amelie.2001.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Amelie.2001.1080p.BluRay.x264.mkv',
        fileName: 'Amelie.2001.1080p.BluRay.x264.mkv',
      }),
    );
    // A file name cannot hold every character a library title can: the
    // fold reaches accents and punctuation, on both sides (#687 review).
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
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

  it('takes the title and year of the file over a folder that names another movie (#687 review)', async () => {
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
    // The folder names the first movie, but the file says which one it is.
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-2', created: false });
  });

  it('does not link a file to the movie its franchise folder is named after (#687 review)', async () => {
    const store = fakeStore({
      movies: [trackedMovie({ id: 'movie-1', title: 'Dune', year: 2021 })],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Dune/Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Dune/Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
        folderName: 'Dune',
        fileName: 'Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
      }),
    );
    // "Dune" without a year matches the lone tracked Dune, but the file
    // names another movie, which is not tracked.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('moves past a folder whose name is no movie title (#687 review)', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async (query: string) =>
        query === 'Heat' ? [hit(2748, 'Heat', '1995-09-14')] : [],
      ),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Action/Heat.1995.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Action/Heat.1995.1080p.BluRay.x264.mkv',
        folderName: 'Action',
        fileName: 'Heat.1995.1080p.BluRay.x264.mkv',
      }),
    );
    // "Action" is a collection name, not a movie: a movie of that name must
    // not get every file in it, so it is not searched for (#687 review).
    expect(provider.searchMovies).toHaveBeenCalledExactlyOnceWith('Heat', { year: 1995 });
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'Heat', tmdbId: 2748, year: 1995 });
  });

  it.each([
    ['The Matrix (1999)', 'The.Matrix.1999.mkv', 'The Matrix', 1999],
    ['Heat (1995)', 'VTS_01_1.VOB', 'Heat', 1995],
  ])('creates from %s/%s without a provider (#687 review)', async (folderName, fileName, title, year) => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({ filePath: `${folderName}/${fileName}`, folderName, fileName }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title, year });
  });

  it('never creates a movie from the file name of a disc (#687 review)', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({ filePath: 'VIDEO_TS/VTS_01_1.VOB', fileName: 'VTS_01_1.VOB' }),
    );
    expect(outcome).toMatchObject({ outcome: 'unidentified' });
    expect(store.state.movies).toHaveLength(0);
  });

  it('takes the year from the file when the folder of that title has none (#687 review)', async () => {
    const provider = fakeProvider();
    await identifyMovieFile(depsFor(fakeStore(), provider), evidence({ folderName: 'Dune' }));
    expect(provider.searchMovies).toHaveBeenNthCalledWith(1, 'Dune', { year: 2021 });
  });

  it('does not create from a folder name without a provider (#687 review)', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({
        filePath: 'Collection/1080p.mkv',
        absolutePath: '/media/movies/Collection/1080p.mkv',
        folderName: 'Collection',
        fileName: '1080p.mkv',
      }),
    );
    // The file's name parses to nothing and the folder holds several
    // titles: without a provider the file waits unidentified rather than
    // being born from the folder's name.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(store.state.movies).toHaveLength(0);
  });

  it('creates from the name of the file itself, not the folder, without a provider (#687 review)', async () => {
    const store = fakeStore();
    const outcome = await identifyMovieFile(
      depsFor(store, null),
      evidence({
        filePath: 'Collection/Heat.1995.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Collection/Heat.1995.1080p.BluRay.x264.mkv',
        folderName: 'Collection',
        fileName: 'Heat.1995.1080p.BluRay.x264.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'Heat', tmdbId: null, year: 1995 });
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

  it('matches a hit by its ORIGINAL title (#687 review)', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [
        hit(1949, 'Le Fabuleux Destin dAmélie Poulain', '2001-04-25', 'Amélie'),
      ]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Amelie.2001.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Amelie.2001.1080p.BluRay.x264.mkv',
        fileName: 'Amelie.2001.1080p.BluRay.x264.mkv',
      }),
    );
    // The claim "Amelie" folds to "amelie"; the hit's title is the French
    // one, but its ORIGINAL title folds to the claim — a search answered
    // in one language names the movie in another (#687 review).
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({
      title: 'Le Fabuleux Destin dAmélie Poulain',
      tmdbId: 1949,
      year: 2001,
    });
  });

  it('searches again without the year when nothing clear comes back (#687 review)', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async (_query: string, options?: { year?: number }) =>
        options?.year === undefined
          ? [hit(603, 'The Matrix', '1999-03-31')]
          : [hit(603, 'The Matrix', '1997-01-01')],
      ),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        fileName: 'The.Matrix.1999.1080p.BluRay.x264.mkv',
      }),
    );
    // The year-filtered search answers a 1997 Matrix — two years off,
    // never clear. The search runs once more without the year and finds
    // the real one: TMDB's year filter can hide what it dates apart
    // (#687 review).
    expect(provider.searchMovies).toHaveBeenNthCalledWith(1, 'The Matrix', { year: 1999 });
    expect(provider.searchMovies).toHaveBeenNthCalledWith(2, 'The Matrix', {});
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(store.state.movies[0]).toMatchObject({ title: 'The Matrix', tmdbId: 603, year: 1999 });
  });

  it('does not let a wider search settle several movies of that year (#687 review)', async () => {
    const provider = fakeProvider({
      searchMovies: vi.fn(async (_query: string, options?: { year?: number }) =>
        options?.year === undefined
          ? [hit(1, 'Home', '2009-01-01')]
          : [hit(1, 'Home', '2009-01-01'), hit(2, 'Home', '2009-06-05')],
      ),
    });
    const outcome = await identifyMovieFile(
      depsFor(fakeStore(), provider),
      evidence({ fileName: 'Home.2009.1080p.mkv' }),
    );
    expect(outcome).toMatchObject({ outcome: 'unidentified' });
    expect(provider.searchMovies).toHaveBeenCalledOnce();
  });

  it('searches once when the first search is already clear', async () => {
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
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: true });
    expect(provider.searchMovies).toHaveBeenCalledTimes(1);
  });

  it('does not search again without the year when the claim carries none', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchMovies: vi.fn(async () => [] as MovieMetadataSearchHit[]),
    });
    const outcome = await identifyMovieFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The.Matrix.mkv',
        absolutePath: '/media/movies/The.Matrix.mkv',
        fileName: 'The.Matrix.mkv',
      }),
    );
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(provider.searchMovies).toHaveBeenCalledTimes(1);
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
      expect(outcome).toEqual({ outcome: 'waiting', reason });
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

  it('promotes a version over the gone file the movie points at (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-gone',
          quality: BLURAY_1080,
          // The gone file's own path — the incoming file is a different
          // file, so step 1 does not catch it before the gone rules run.
          filePath: '/media/movies/Dune.2021.1080p.BluRay.x264-OLD.mkv',
        }),
      ],
      versions: [{ movieId: 'movie-1', libraryFileId: 'lf-version', quality: BLURAY_2160 }],
      goneFiles: ['lf-gone'],
      versionPaths: { 'lf-version': '/media/movies/Dune.2021.2160p.BluRay.x264.mkv' },
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({
        filePath: 'Dune.2021.1080p.BluRay.x264.mkv',
        absolutePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
        fileName: 'Dune.2021.1080p.BluRay.x264.mkv',
      }),
    );
    // The movie's own file is gone: the version takes the slot over, and
    // the incoming file is kept beside it — the movie ends up pointing at
    // a file that is there, which is the whole point.
    expect(outcome).toEqual({ outcome: 'version', movieId: 'movie-1' });
    expect(store.state.movies[0]).toMatchObject({
      libraryFileId: 'lf-version',
      quality: BLURAY_2160,
      filePath: '/media/movies/Dune.2021.2160p.BluRay.x264.mkv',
    });
    // The gone file stays as a version, for it may come back.
    expect(store.state.versions).toEqual([
      { movieId: 'movie-1', libraryFileId: 'lf-gone', quality: BLURAY_1080 },
      { movieId: 'movie-1', libraryFileId: 'lf-1', quality: BLURAY_1080 },
    ]);
  });

  it('prefers a better incoming file to a version when the slot file is gone (#687 review)', async () => {
    const dvd = { resolution: '480p', source: 'dvd', gradedFrom: 'filename' } as const;
    const store = fakeStore({
      movies: [
        trackedMovie({ title: 'Dune', year: 2021, libraryFileId: 'lf-gone', quality: BLURAY_1080 }),
      ],
      versions: [{ movieId: 'movie-1', libraryFileId: 'lf-version', quality: dvd }],
      goneFiles: ['lf-gone'],
    });
    const outcome = await identifyMovieFile(depsFor(store), evidence());
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.movies[0]).toMatchObject({
      libraryFileId: 'lf-1',
      filePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
    });
    expect(store.state.versions.map((version) => version.libraryFileId)).toEqual([
      'lf-version',
      'lf-gone',
    ]);
  });

  it('keeps a better file that only the media server knows (#687 review)', async () => {
    const synced = {
      title: 'Dune',
      year: 2021,
      mediaItemId: 'mi-1',
      filePath: '/plex/Dune.mkv',
    };
    const better = fakeStore({ movies: [trackedMovie({ ...synced, quality: BLURAY_2160 })] });
    expect(await identifyMovieFile(depsFor(better), evidence())).toEqual({
      outcome: 'version',
      movieId: 'movie-1',
    });
    expect(better.state.movies[0]).toMatchObject({
      libraryFileId: null,
      quality: BLURAY_2160,
      filePath: '/plex/Dune.mkv',
    });

    // The same grade is most likely the same file, under the server's path.
    const same = fakeStore({ movies: [trackedMovie({ ...synced, quality: BLURAY_1080 })] });
    expect(await identifyMovieFile(depsFor(same), evidence())).toMatchObject({ outcome: 'linked' });
  });

  it('gives a movie without an id the one a version carries (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({ title: 'Dune', year: 2021, libraryFileId: 'lf-0', quality: BLURAY_2160 }),
      ],
    });
    const outcome = await identifyMovieFile(
      depsFor(store),
      evidence({ nameIds: { tmdbId: 438631, imdbId: null } }),
    );
    expect(outcome).toEqual({ outcome: 'version', movieId: 'movie-1' });
    expect(store.state.movies[0]?.tmdbId).toBe(438631);
  });

  it('promotes the surviving version of a movie whose file is gone (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({ title: 'Dune', libraryFileId: 'lf-gone', quality: BLURAY_2160 }),
        trackedMovie({ id: 'movie-2', title: 'Heat', libraryFileId: 'lf-2', quality: BLURAY_1080 }),
      ],
      versions: [
        { movieId: 'movie-1', libraryFileId: 'lf-version', quality: BLURAY_1080 },
        { movieId: 'movie-2', libraryFileId: 'lf-3', quality: null },
      ],
      goneFiles: ['lf-gone'],
      versionPaths: { 'lf-version': '/media/movies/Dune.1080p.mkv' },
    });
    expect(await promoteSurvivingVersions(store, () => NOW)).toBe(1);
    expect(store.state.movies).toMatchObject([
      { libraryFileId: 'lf-version', filePath: '/media/movies/Dune.1080p.mkv' },
      { libraryFileId: 'lf-2' },
    ]);
    expect(store.state.versions).toContainEqual({
      movieId: 'movie-1',
      libraryFileId: 'lf-gone',
      quality: BLURAY_2160,
    });
    expect(await promoteSurvivingVersions(store, () => NOW)).toBe(0);
  });

  it('lets any incoming file take the place of a gone one, quality aside (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-gone',
          quality: BLURAY_2160,
          filePath: '/media/movies/Dune.2021.2160p.BluRay.x264.mkv',
        }),
      ],
      goneFiles: ['lf-gone'],
    });
    const outcome = await identifyMovieFile(depsFor(store), evidence());
    // The 2160p file is gone and no version is there: the 1080p incoming
    // file takes the place — a movie that keeps pointing at a gone file
    // counts as missing and would be searched for again.
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.movies[0]).toMatchObject({ libraryFileId: 'lf-1', quality: BLURAY_1080 });
    // The scanner does not offer it again when it returns, so it is kept.
    expect(store.state.versions).toEqual([
      { movieId: 'movie-1', libraryFileId: 'lf-gone', quality: BLURAY_2160 },
    ]);
  });

  it('does not promote a version whose file is gone too (#687 review)', async () => {
    const store = fakeStore({
      movies: [
        trackedMovie({
          id: 'movie-1',
          title: 'Dune',
          year: 2021,
          libraryFileId: 'lf-gone',
          quality: BLURAY_1080,
          filePath: '/media/movies/Dune.2021.1080p.BluRay.x264-OLD.mkv',
        }),
      ],
      versions: [{ movieId: 'movie-1', libraryFileId: 'lf-version', quality: BLURAY_2160 }],
      goneFiles: ['lf-gone', 'lf-version'],
    });
    const outcome = await identifyMovieFile(depsFor(store), evidence());
    // The only version is gone as well: promoting it would recreate the
    // very state the promotion fixes — the incoming file takes over.
    expect(outcome).toEqual({ outcome: 'linked', movieId: 'movie-1', created: false });
    expect(store.state.movies[0]).toMatchObject({ libraryFileId: 'lf-1' });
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

describe('a movie that is removed while its file is identified (#521)', () => {
  const removedOnLink = (movie: Partial<FakeMovie>) => {
    const store = fakeStore({
      movies: [
        {
          id: 'movie-9', tmdbId: 438631, year: 2021, mediaItemId: null, libraryFileId: null,
          quality: null, title: 'Dune', filePath: null, addedAt: null, ...movie,
        },
      ],
    });
    const link = store.linkIdentifiedFile;
    store.linkIdentifiedFile = async (write) => {
      store.state.movies = [];
      return link(write);
    };
    return store;
  };

  it.each([
    ['found by its title', {}],
    ['found by its path', { filePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv' }],
  ])('leaves the file for the next run: %s', async (_name, movie) => {
    await expect(
      identifyMovieFile(depsFor(removedOnLink(movie), fakeProvider()), evidence()),
    ).rejects.toThrow('removed');
  });
});
