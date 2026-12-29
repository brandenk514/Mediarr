import { describe, expect, it, vi } from 'vitest';
import { linkImportedMovieFile } from './link.js';
import type { MovieFileLinkWrite, MovieImportStore } from './store.js';

/**
 * The import-time movie link (#639): the engine's certainty rules on the
 * placement's inputs, minus the create. The fakes fail loudly on the
 * methods the link must never call — a created movie is the bug these
 * tests exist to prevent.
 */

interface FakeState {
  /** Seeded as the store would answer findMoviesByTitle; title drives the match. */
  movies: Array<{ id: string; title: string; year: number | null }>;
  links: MovieFileLinkWrite[];
}

function movie(id: string, title: string, year: number | null) {
  return { id, title, year };
}

function never(): never {
  throw new Error('the link step must never call this');
}

function fakeStore(state: Partial<FakeState> = {}): MovieImportStore & { state: FakeState } {
  const full: FakeState = { movies: [], links: [], ...state };
  const store: MovieImportStore & { state: FakeState } = {
    state: full,
    listMovieItems: vi.fn(() => never()),
    findMovieByTmdbId: vi.fn(() => never()),
    findMoviesByTitle: vi.fn(async (title: string) =>
      full.movies
        .filter((row) => row.title === title)
        .map(({ id, year }) => ({
          id,
          tmdbId: null,
          year,
          mediaItemId: null,
          libraryFileId: null,
          quality: null,
        })),
    ),
    createMovie: vi.fn(() => never()),
    updateMovieFile: vi.fn(() => never()),
    linkImportedFile: vi.fn(async (write: MovieFileLinkWrite) => {
      full.links.push(write);
      return true;
    }),
    findMoviesByFoldedTitle: vi.fn(() => never()),
    findMovieForFile: vi.fn(() => never()),
    linkIdentifiedFile: vi.fn(() => never()),
    addMovieVersion: vi.fn(() => never()),
    movieFileGone: vi.fn(() => never()),
    findVersionToPromote: vi.fn(() => never()),
    findMoviesToPromote: vi.fn(() => never()),
    removeMovieVersion: vi.fn(() => never()),
    backfillMovieTmdbId: vi.fn(() => never()),
  };
  return store;
}

function linkInput(overrides: Partial<Parameters<typeof linkImportedMovieFile>[1]> = {}) {
  return {
    libraryFileId: 'lf-1',
    filePath: '/library/The Matrix (1999)/The Matrix.mkv',
    releasePath: '/dl/The.Matrix.1999.1080p.BluRay.x264-GROUP.mkv',
    title: 'The Matrix',
    year: 1999 as number | null,
    movieId: null as string | null,
    ...overrides,
  };
}

describe('linkImportedMovieFile — identity', () => {
  it('links the movie the grab recorded without a title lookup', async () => {
    const store = fakeStore();

    const linked = await linkImportedMovieFile(store, linkInput({ movieId: 'movie-9' }));

    expect(linked).toBe(true);
    expect(store.findMoviesByTitle).not.toHaveBeenCalled();
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({ movieId: 'movie-9', libraryFileId: 'lf-1' });
  });

  it('matches the tracked title and grades the release name', async () => {
    const store = fakeStore({ movies: [movie('movie-1', 'The Matrix', 1999)] });

    const linked = await linkImportedMovieFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({
      movieId: 'movie-1',
      libraryFileId: 'lf-1',
      filePath: '/library/The Matrix (1999)/The Matrix.mkv',
      // The placed name carries no quality tokens; the release name does.
      quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
    });
    expect(store.state.links[0]?.addedAt).toBeInstanceOf(Date);
  });

  it('leaves a year-disagreeing lone match unmatched (the remake veto, #276)', async () => {
    const store = fakeStore({ movies: [movie('movie-2003', 'The Matrix', 2003)] });

    const linked = await linkImportedMovieFile(
      store,
      linkInput({ filePath: '/library/The Matrix (2003)/The Matrix 2.mkv' }),
    );

    expect(linked).toBe(false);
    expect(store.state.links).toEqual([]);
  });

  it('breaks a remake tie with the known year', async () => {
    const store = fakeStore({
      movies: [movie('movie-1982', 'Blade Runner', 1982), movie('movie-2017', 'Blade Runner', 2017)],
    });

    const linked = await linkImportedMovieFile(
      store,
      linkInput({ title: 'Blade Runner', year: 2017 }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ movieId: 'movie-2017' });
  });

  it('keeps a tie the year cannot break (an unknown year resolves nothing)', async () => {
    const store = fakeStore({
      movies: [movie('movie-1982', 'Blade Runner', 1982), movie('movie-2017', 'Blade Runner', 2017)],
    });

    const linked = await linkImportedMovieFile(store, linkInput({ title: 'Blade Runner', year: null }));

    expect(linked).toBe(false);
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when nothing tracked carries the title', async () => {
    const store = fakeStore();

    const linked = await linkImportedMovieFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.findMoviesByTitle).toHaveBeenCalledWith('The Matrix');
    expect(store.state.links).toEqual([]);
  });
});

describe('linkImportedMovieFile — grading', () => {
  it('goes by the grabbed release when the file does not say its quality (#595)', async () => {
    const store = fakeStore({ movies: [movie('movie-1', 'The Matrix', 1999)] });
    const releaseTitle = 'The.Matrix.1999.720p.WEB-DL.x264-GROUP';
    await linkImportedMovieFile(store, linkInput({ releasePath: '/dl/Matrix.mkv', releaseTitle }));
    await linkImportedMovieFile(store, linkInput({ releaseTitle }));
    expect(store.state.links.map(({ quality }) => quality?.resolution)).toEqual(['720p', '1080p']);
  });

  it('grades nothing from a release name without the tokens', async () => {
    const store = fakeStore({ movies: [movie('movie-1', 'The Matrix', 1999)] });

    const linked = await linkImportedMovieFile(
      store,
      linkInput({ releasePath: '/dl/The.Matrix.mkv' }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ quality: null });
  });
});

describe('linkImportedMovieFile — a link that writes nothing (#521)', () => {
  it.each([
    ['settles the file when a movie has it already', true],
    ['does not when the movie was removed during the import', false],
  ])('%s', async (_name, hasMovie) => {
    const store = fakeStore();
    vi.mocked(store.linkImportedFile).mockResolvedValue(false);
    vi.mocked(store.findMovieForFile).mockResolvedValue(
      hasMovie
        ? { id: 'movie-9', tmdbId: null, year: null, mediaItemId: null, libraryFileId: 'lf-1', quality: null }
        : null,
    );
    expect(await linkImportedMovieFile(store, linkInput({ movieId: 'movie-9' }))).toBe(hasMovie);
  });
});
