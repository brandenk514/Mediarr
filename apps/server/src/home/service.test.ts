import { describe, expect, it, vi } from 'vitest';
import type { ModuleDto } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { createHomeService, type HomeServiceDeps } from './service.js';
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
  const shared = { id: title, tmdbId: null, title, year: null };
  return {
    addedAt: new Date(Date.UTC(2026, 11, day)),
    title: { ...shared, kind, creator: null, artworkUrl: null, posterUrl: null },
    featured:
      hasBackdrop && (kind === 'series' || kind === 'movie')
        ? { ...shared, kind, overview: null, seasons: null, resolution: null, artworkUrl: '/art' }
        : null,
  };
}

const SESSION = { username: 'x', epoch: '0', createdAt: '' };
const USER: SessionData = { ...SESSION, userId: 'u', role: 'user' };
const ADMIN: SessionData = { ...SESSION, userId: 'a', role: 'admin' };

const NEW = { positionMs: null, durationMs: null, place: null, progress: null, played: false };

/** A title the user has started; without artwork unless it is given. */
function started(kind: 'series' | 'movie' | 'book', title: string, artworkUrl: string | null = null) {
  const tile = { ...entry(kind, title, 1).title, artworkUrl };
  return { ...NEW, title: tile, episode: null, canPlay: true, positionMs: 60_000 };
}

function setup(
  store: Partial<HomeStore> = {},
  hidden: string[] = [],
  modules = MODULES,
  notInterested: (userId: string) => string[] = () => [],
  progress: Partial<HomeServiceDeps['progress']> = {},
) {
  const error = vi.fn();
  const full: HomeStore = {
    recentSeries: vi.fn(async () => []),
    recentMovies: vi.fn(async () => []),
    recentAlbums: vi.fn(async () => []),
    recentBooks: vi.fn(async () => []),
    featured: vi.fn(async () => null),
    hasRootFolder: vi.fn(async () => true),
    ...store,
  };
  const service = createHomeService({
    store: full,
    registry: { list: () => modules },
    visibility: { getHidden: async () => hidden },
    progress: {
      toContinue: async () => ({ items: [] }),
      lookUp: async () => ({ titles: [] }),
      ...progress,
    },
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
    expect(home.needsMediaFolder).toBe(false);
    expect(error).toHaveBeenCalledWith({ err: failure, row: 'recent-series' }, expect.any(String));
    expect(JSON.stringify(home)).not.toContain('relation');
  });

  it('tells only an admin with an empty library that a media folder is missing', async () => {
    const none = { hasRootFolder: async () => false };
    expect((await setup(none).service.home(ADMIN)).needsMediaFolder).toBe(true);
    expect((await setup(none).service.home(USER)).needsMediaFolder).toBe(false);
    expect((await setup().service.home(ADMIN)).needsMediaFolder).toBe(false);
    // Titles that came in as downloads: the page isn't empty.
    const withTitles = { ...none, recentBooks: async () => [entry('book', 'Dracula', 1)] };
    expect((await setup(withTitles).service.home(ADMIN)).needsMediaFolder).toBe(false);
  });
});

describe('what to pick up again on Home (#614)', () => {
  const recent = { recentMovies: async () => [entry('movie', 'Newest', 5, true)] };
  const featured: HomeStore['featured'] = async (kind, id) =>
    ({ ...entry(kind, id, 1, true).featured! });

  it('comes first, and features the latest title with a backdrop', async () => {
    const items = [
      started('book', 'Dracula', '/cover'),
      started('movie', 'No backdrop'),
      started('series', 'Sherlock Holmes', '/wide'),
    ];
    const toContinue = vi.fn(async () => ({ items }));
    const { service } = setup({ ...recent, featured }, [], MODULES, () => [], { toContinue });
    const home = await service.home(USER);
    expect(home.continue).toEqual({ failed: false, items });
    expect(home.featured).toMatchObject({
      ...{ title: 'Sherlock Holmes', play: { ...NEW, positionMs: 60_000, episode: null } },
    });
    expect(toContinue).toHaveBeenCalledWith(expect.any(Number), USER, [
      // No audiobooks until they have a page (#413).
      ...['series', 'movie', 'book'],
    ]);
  });

  it('has no Play for what has no file to play', async () => {
    const items = [{ ...started('movie', 'Nosferatu', '/wide'), canPlay: false }];
    const { service } = setup({ ...recent, featured }, [], MODULES, () => [], {
      toContinue: async () => ({ items }),
    });
    expect((await service.home(USER)).featured).toMatchObject({ title: 'Nosferatu', play: null });
  });

  it('features the newest title otherwise, with Play if there is something to play', async () => {
    const lookUp = vi.fn(async (titles: readonly { type: 'series' | string; id: string }[]) => ({
      titles: titles.map(({ id }) => ({
        ...{ ...NEW, type: 'movie' as const, id, canPlay: id === 'Newest', episode: null },
      })),
    }));
    const { service } = setup(recent, [], MODULES, () => [], { lookUp });
    expect((await service.home(USER)).featured).toMatchObject({
      ...{ title: 'Newest', play: { ...NEW, episode: null } },
    });
    const other = setup({ recentMovies: async () => [entry('movie', 'Unplayable', 5, true)] }, [], MODULES, () => [], { lookUp });
    expect((await other.service.home(USER)).featured).toMatchObject({ title: 'Unplayable', play: null });
  });

  it('keeps the page when it fails', async () => {
    const { service, error } = setup(recent, [], MODULES, () => [], {
      toContinue: async () => {
        throw new Error('no');
      },
    });
    const home = await service.home(USER);
    expect(home.continue).toEqual({ failed: true, items: [] });
    expect(home.featured?.title).toBe('Newest');
    expect(error).toHaveBeenCalledOnce();
  });

  it('keeps the page when nothing about progress or the featured title loads', async () => {
    const fail = async () => {
      throw new Error('no');
    };
    const broken = setup(recent, [], MODULES, () => [], { toContinue: fail, lookUp: fail });
    const home = await broken.service.home(USER);
    expect(home).toMatchObject({
      ...{ continue: { failed: true }, featured: { title: 'Newest', play: null } },
    });
    expect(home.rows).toHaveLength(1);

    const items = [started('movie', 'Nosferatu', '/wide')];
    const other = setup({ ...recent, featured: fail }, [], MODULES, () => [], {
      toContinue: async () => ({ items }),
    });
    expect(await other.service.home(USER)).toMatchObject({
      ...{ continue: { failed: false, items }, featured: { title: 'Newest' } },
    });
  });
});
