import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MusicMetadataError,
  type AddedAlbumsCursor,
  type MusicMetadataProvider,
  type MusicRefreshStore,
} from '@mediarr/module-music';
import {
  ADDED_ALBUMS_PER_RUN,
  createAddedAlbumsPosition,
  runAddedAlbumsRefresh,
} from './added-albums.js';

/** A library of albums without a release group, as a first scan leaves them. */
function library(count: number) {
  const albums = Array.from({ length: count }, (_, index) => ({
    id: `album-${index}`,
    createdAt: String(index).padStart(5, '0'),
    title: `Title ${index}`,
    releaseGroupId: null as string | null,
    date: null as string | null,
  }));
  const among = (ids?: readonly string[]) =>
    albums.filter(({ id }) => ids === undefined || ids.includes(id));
  const store: MusicRefreshStore = {
    listAddedAlbums: async (after, limit) =>
      albums
        .filter(({ createdAt }) => createdAt > after.createdAt)
        .slice(0, limit)
        .map(({ id, createdAt }) => ({ id, createdAt })),
    listAlbumsWithoutReleaseGroup: async (ids) =>
      among(ids)
        .filter(({ releaseGroupId }) => releaseGroupId === null)
        .map(({ id, title }) => ({ id, title, artistName: 'Artist', year: null })),
    listAlbumsWithReleaseGroup: async (_cutoff, ids) =>
      among(ids).flatMap(({ id, releaseGroupId, date }) =>
        releaseGroupId === null || date !== null ? [] : [{ id, releaseGroupId }],
      ),
    setAlbumReleaseGroup: async (id, releaseGroupId) => {
      albums.find((album) => album.id === id)!.releaseGroupId = releaseGroupId;
      return true;
    },
    updateAlbumReleaseDate: async (id, _group, { firstReleaseDate }) => {
      albums.find((album) => album.id === id)!.date = firstReleaseDate;
      return true;
    },
  };
  return { albums, store };
}

describe('runAddedAlbumsRefresh', () => {
  let cursor: AddedAlbumsCursor;
  let shutdown: AbortController;
  const searched: string[] = [];
  const onAlbumsMatched = vi.fn(async () => {});
  let search: (title: string) => void;

  beforeEach(() => {
    cursor = { createdAt: '', id: '' };
    shutdown = new AbortController();
    searched.length = 0;
    onAlbumsMatched.mockClear();
    search = () => {};
  });

  const provider = {
    searchReleaseGroups: async (_artist: string, title: string) => {
      searched.push(title);
      search(title);
      return [
        {
          ...{ releaseGroupId: `group of ${title}`, title, firstReleaseYear: null },
          ...{ artistNames: ['Artist'], artistCredit: 'Artist' },
        },
      ];
    },
    getAlbum: async () => ({ firstReleaseDate: '1999-01-01' }),
  } as unknown as MusicMetadataProvider;

  const run = (store: MusicRefreshStore) =>
    runAddedAlbumsRefresh({
      ...{ store, provider, onAlbumsMatched, signal: shutdown.signal },
      logger: { info: vi.fn() },
      position: {
        read: async () => cursor,
        save: async (next) => void (cursor = next),
      },
    });

  it('takes a large library in parts, and every album once', async () => {
    const { albums, store } = library(ADDED_ALBUMS_PER_RUN * 2 + 1);
    expect(await run(store)).toBe('more');
    expect(searched).toHaveLength(ADDED_ALBUMS_PER_RUN);
    // The covers of the first part do not wait for the others.
    expect(onAlbumsMatched).toHaveBeenCalledTimes(1);
    expect(await run(store)).toBe('more');
    expect(await run(store)).toBe('done');
    expect(new Set(searched).size).toBe(albums.length);
    expect(searched).toHaveLength(albums.length);
    expect(albums.every(({ date }) => date === '1999-01-01')).toBe(true);
  });

  it('asks only for the album that came after the others', async () => {
    const { albums, store } = library(3);
    await run(store);
    searched.length = 0;
    albums.push({ ...albums[0]!, id: 'late', createdAt: '9', title: 'Late', releaseGroupId: null });
    expect(await run(store)).toBe('done');
    expect(searched).toEqual(['Late']);
    expect(await run(store)).toBe('done');
    expect(searched).toEqual(['Late']);
  });

  it('goes on after a shutdown with the albums that were left', async () => {
    const { albums, store } = library(5);
    search = (title) => {
      if (title === 'Title 1') shutdown.abort();
    };
    expect(await run(store)).toBe('interrupted');
    expect(searched).toEqual(['Title 0', 'Title 1']);
    expect(cursor.id).toBe('');

    shutdown = new AbortController();
    expect(await run(store)).toBe('done');
    // Those that were found already are not searched again.
    expect(searched).toEqual(['Title 0', 'Title 1', 'Title 2', 'Title 3', 'Title 4']);
    expect(albums.every(({ date }) => date !== null)).toBe(true);
  });

  it.each([1, 2, 5])('keeps its place while MusicBrainz is down, with %i albums', async (count) => {
    const { store } = library(count);
    search = () => {
      throw new MusicMetadataError('unreachable');
    };
    expect(await run(store)).toBe('unanswered');
    expect(cursor.id).toBe('');
    search = () => {};
    expect(await run(store)).toBe('done');
    expect(cursor.id).toBe(`album-${count - 1}`);
  });

  it('is not held up by one album that never gets an answer', async () => {
    const { store } = library(3);
    search = (title) => {
      if (title === 'Title 2') throw new MusicMetadataError('timeout');
    };
    expect(await run(store)).toBe('done');
    expect(cursor.id).toBe('album-2');
  });
});

describe('createAddedAlbumsPosition', () => {
  it('starts at the present once, and stays where it was after a long time off', async () => {
    const values = new Map<string, string>();
    const redis = {
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: string, mode?: string) => {
        if (mode !== 'NX' || !values.has(key)) values.set(key, value);
      },
    } as unknown as Parameters<typeof createAddedAlbumsPosition>[0];
    const at = (day: string) =>
      createAddedAlbumsPosition(redis, () => new Date(`${day}T00:00:00.000Z`));

    const start = { createdAt: '2026-12-01T00:00:00.000Z', id: expect.any(String) };
    expect(await at('2026-12-01').read()).toEqual(start);
    expect(await at('2026-12-20').read()).toEqual(start);
    const next = { createdAt: '2026-12-21 10:00:00.123456+00', id: 'album' };
    await at('2026-12-21').save(next);
    expect(await at('2027-02-01').read()).toEqual(next);
  });
});
