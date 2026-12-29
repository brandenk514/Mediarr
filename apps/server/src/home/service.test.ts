import { describe, expect, it, vi } from 'vitest';
import type { ModuleDto } from '@mediarr/shared';
import { createHomeService } from './service.js';
import type { HomeEntry, HomeStore } from './store.js';

const MODULES = ['tv', 'movies', 'music', 'books'].map(
  (id): ModuleDto => ({ id, name: id, description: '', path: `/api/v1/modules/${id}` }),
);

function entry(
  kind: 'series' | 'movie' | 'album' | 'book',
  title: string,
  day: number,
  hasBackdrop = false,
): HomeEntry {
  const shared = { id: title, title, year: null };
  return {
    addedAt: new Date(Date.UTC(2026, 11, day)),
    title: { ...shared, kind, creator: null, artworkUrl: null, posterUrl: null },
    featured:
      hasBackdrop && (kind === 'series' || kind === 'movie')
        ? { ...shared, kind, overview: null, seasons: null, resolution: null, artworkUrl: '/art' }
        : null,
  };
}

const USER = { userId: 'u', isAdmin: false };
const ADMIN = { userId: 'a', isAdmin: true };

function setup(
  store: Partial<HomeStore> = {},
  hidden: string[] = [],
  modules = MODULES,
  notInterested: (userId: string) => string[] = () => [],
) {
  const error = vi.fn();
  const full: HomeStore = {
    recentSeries: vi.fn(async () => []),
    recentMovies: vi.fn(async () => []),
    recentAlbums: vi.fn(async () => []),
    recentBooks: vi.fn(async () => []),
    hasMediaServer: vi.fn(async () => true),
    ...store,
  };
  const service = createHomeService({
    store: full,
    registry: { list: () => modules },
    visibility: { getHidden: async () => hidden },
    notInterested: async (userId) => new Set(notInterested(userId)),
    logger: { error },
  });
  return { service, store: full, error };
}

describe('home service (#587)', () => {
  it('answers the rows in page order and leaves out the empty ones', async () => {
    const { service } = setup({
      recentBooks: async () => [entry('book', 'Dracula', 1)],
      recentSeries: async () => [entry('series', 'Sherlock Holmes', 2)],
    });
    const home = await service.home(USER);
    expect(home.rows.map((row) => [row.id, row.items.map((item) => item.title)])).toEqual([
      ['recent-series', ['Sherlock Holmes']],
      ['recent-books', ['Dracula']],
    ]);
  });

  it('features the newest title with a backdrop, whichever module it is from', async () => {
    const { service } = setup({
      recentSeries: async () => [entry('series', 'No picture', 9), entry('series', 'Older', 3, true)],
      recentMovies: async () => [entry('movie', 'Metropolis', 5, true)],
    });
    expect((await service.home(USER)).featured?.title).toBe('Metropolis');
  });

  it('does not feature what this user is not interested in, and keeps it in its row (#607)', async () => {
    const recentMovies = async () => [
      entry('movie', 'Newest', 5, true),
      entry('movie', 'Older', 3, true),
    ];
    const { service } = setup({ recentMovies }, [], MODULES, (userId) =>
      userId === USER.userId ? ['Newest'] : [],
    );
    const home = await service.home(USER);
    expect(home.featured?.title).toBe('Older');
    expect(home.rows[0]?.items).toHaveLength(2);
    expect((await service.home(ADMIN)).featured?.title).toBe('Newest');
  });

  it('features nothing when no title has a backdrop', async () => {
    const { service } = setup({ recentMovies: async () => [entry('movie', 'Metropolis', 5)] });
    expect((await service.home(USER)).featured).toBeNull();
  });

  it('gives a hidden module no row, and never features it', async () => {
    const { service, store } = setup(
      {
        recentSeries: async () => [entry('series', 'Shown', 1, true)],
        recentMovies: vi.fn(async () => [entry('movie', 'Hidden', 9, true)]),
      },
      ['movies'],
    );
    const home = await service.home(USER);
    expect(home.rows.map((row) => row.id)).toEqual(['recent-series']);
    expect(home.featured?.title).toBe('Shown');
    expect(store.recentMovies).not.toHaveBeenCalled();
  });

  it('has no row for a module that is not registered', async () => {
    const { service } = setup(
      { recentMovies: async () => [entry('movie', 'Metropolis', 5)] },
      [],
      MODULES.filter((mod) => mod.id !== 'movies'),
    );
    expect((await service.home(USER)).rows).toEqual([]);
  });

  it('keeps the page when a row fails, and logs why', async () => {
    const failure = new Error('relation does not exist');
    const { service, error } = setup({
      recentSeries: async () => {
        throw failure;
      },
      recentMovies: async () => [entry('movie', 'Metropolis', 5, true)],
    });
    const home = await service.home(ADMIN);
    expect(home.rows.map(({ id, failed }) => ({ id, failed }))).toEqual([
      { id: 'recent-series', failed: true },
      { id: 'recent-movies', failed: false },
    ]);
    expect(home.featured?.title).toBe('Metropolis');
    // A failed row is not an empty library.
    expect(home.needsMediaServer).toBe(false);
    expect(error).toHaveBeenCalledWith({ err: failure, row: 'recent-series' }, expect.any(String));
    expect(JSON.stringify(home)).not.toContain('relation');
  });

  it('tells only an admin with an empty library that a media server is missing', async () => {
    const none = { hasMediaServer: async () => false };
    expect((await setup(none).service.home(ADMIN)).needsMediaServer).toBe(true);
    expect((await setup(none).service.home(USER)).needsMediaServer).toBe(false);
    expect((await setup().service.home(ADMIN)).needsMediaServer).toBe(false);
    // Titles that came in as downloads: the page isn't empty.
    const withTitles = { ...none, recentBooks: async () => [entry('book', 'Dracula', 1)] };
    expect((await setup(withTitles).service.home(ADMIN)).needsMediaServer).toBe(false);
  });
});
