import { describe, expect, it, vi } from 'vitest';
import type { MusicAlbumMetadata } from '@mediarr/shared';
import { runMusicMetadataRefresh } from './refresh.js';
import { MusicMetadataError, type MusicMetadataProvider } from './types.js';
import type {
  AlbumReleaseDateValues,
  MusicRefreshRow,
  MusicRefreshStore,
} from './refresh-store.js';

function meta(overrides: Partial<MusicAlbumMetadata> = {}): MusicAlbumMetadata {
  return {
    releaseGroupId: 'group-1',
    title: 'Kind of Blue',
    disambiguation: null,
    firstReleaseYear: 1959,
    firstReleaseDate: '1959-08-17',
    coverArtUrl: null,
    releases: [],
    ...overrides,
  };
}

interface FakeState {
  albums: MusicRefreshRow[];
  updates: Array<{ albumId: string; releaseGroupId: string; values: AlbumReleaseDateValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): MusicRefreshStore & { state: FakeState } {
  const full: FakeState = { albums: [], updates: [], ...state };
  const store: MusicRefreshStore & { state: FakeState } = {
    state: full,
    listAlbumsWithReleaseGroup: vi.fn(async () => full.albums),
    updateAlbumReleaseDate: vi.fn(
      async (albumId: string, releaseGroupId: string, values: AlbumReleaseDateValues) => {
        full.updates.push({ albumId, releaseGroupId, values });
        return true;
      },
    ),
  };
  return store;
}

function albumRow(overrides: Partial<MusicRefreshRow> = {}): MusicRefreshRow {
  return { id: 'album-1', releaseGroupId: 'group-1', ...overrides };
}

function fakeProvider(getAlbum: MusicMetadataProvider['getAlbum']): MusicMetadataProvider {
  return {
    searchArtists: vi.fn().mockResolvedValue([]),
    getArtist: vi.fn().mockResolvedValue(null),
    listReleaseGroups: vi.fn().mockResolvedValue([]),
    getAlbum,
    getRelease: vi.fn().mockResolvedValue(null),
  };
}

describe('runMusicMetadataRefresh — release dates (#596)', () => {
  it('stores a day-precision date as the day and records its precision', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates).toEqual([
      {
        albumId: 'album-1',
        releaseGroupId: 'group-1',
        values: { firstReleaseDate: '1959-08-17', firstReleasePrecision: 'day' },
      },
    ]);
    expect(summary).toEqual({
      albumsScanned: 1,
      albumsRefreshed: 1,
      albumsFailed: 0,
      albumsUpdated: 1,
    });
  });

  it('keeps a year-only or month-only date as a placeholder with its precision', async () => {
    // The calendar places only 'day' rows (#596), so a year stays a year:
    // the placeholder date plus the precision is what says "not a day".
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1994' })),
    );
    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: '1994-01-01',
      firstReleasePrecision: 'year',
    });

    const monthly = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      monthly,
      fakeProvider(async () => meta({ firstReleaseDate: 'March 1999' })),
    );
    expect(monthly.state.updates[0]?.values).toEqual({
      firstReleaseDate: '1999-03-01',
      firstReleasePrecision: 'month',
    });
  });

  it('writes the null pair when MusicBrainz reports no date — null is an answer', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: null })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: null,
      firstReleasePrecision: null,
    });
    expect(summary.albumsUpdated).toBe(1);
  });

  it('follows a moved release date on the next run', async () => {
    // #596's acceptance case: the date moves, the calendar moves with it —
    // a successful run writes through instead of keeping the stale day.
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1991-05-14' })),
    );
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1992-06-02' })),
    );

    expect(store.state.updates.map((update) => update.values.firstReleaseDate)).toEqual([
      '1991-05-14',
      '1992-06-02',
    ]);
    expect(store.state.updates[1]?.values.firstReleasePrecision).toBe('day');
  });

  it('never guesses: an unparseable value is the null pair', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: 'sometime in the nineties' })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: null,
      firstReleasePrecision: null,
    });
  });
});

describe('runMusicMetadataRefresh — failure isolation', () => {
  it('counts an album the provider no longer knows as failed, never writes it', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => null));

    expect(summary.albumsFailed).toBe(1);
    expect(summary.albumsRefreshed).toBe(0);
    expect(store.state.updates).toEqual([]);
  });

  it('keeps sweeping after one album hits a provider error', async () => {
    const store = fakeStore({
      albums: [albumRow({ id: 'album-1' }), albumRow({ id: 'album-2', releaseGroupId: 'group-2' })],
    });
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId === 'group-1') throw new MusicMetadataError('rate_limited');
      return meta({ releaseGroupId: 'group-2', firstReleaseDate: '2001-02-26' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(summary.albumsFailed).toBe(1);
    expect(summary.albumsRefreshed).toBe(1);
    expect(store.state.updates.map((update) => update.albumId)).toEqual(['album-2']);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    await expect(
      runMusicMetadataRefresh(store, fakeProvider(async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });

  it('does not count a write the store declined because the album was re-matched', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    store.updateAlbumReleaseDate = vi.fn(async () => false);
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    // The id the metadata was fetched for guards the write (#519's guard).
    expect(store.updateAlbumReleaseDate).toHaveBeenCalledWith(
      'album-1',
      'group-1',
      expect.anything(),
    );
    expect(summary).toMatchObject({ albumsRefreshed: 1, albumsUpdated: 0 });
  });
});

describe("runMusicMetadataRefresh — the review's run-shape rules (#596)", () => {
  it('leaves the cover art out — the refresh throws it away', async () => {
    // The CASA request would double the throttle-bound cost of a large
    // sweep for a value the refresh discards (#596 review).
    const store = fakeStore({ albums: [albumRow()] });
    const getAlbum = vi.fn(async () => meta());
    await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledWith('group-1', { includeCoverArt: false });
  });

  it('forwards the daily cutoff to the store', async () => {
    // The daily scope (#596 review): the cutoff narrows the list to the
    // albums worth a daily look — dateless, or dated on/after the cutoff.
    const store = fakeStore();
    await runMusicMetadataRefresh(store, fakeProvider(async () => meta()), {
      cutoffDay: '2026-12-01',
    });

    expect(store.listAlbumsWithReleaseGroup).toHaveBeenCalledWith('2026-12-01');
  });

  it('asks for every album when there is no cutoff — the full sweep', async () => {
    const store = fakeStore();
    await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.listAlbumsWithReleaseGroup).toHaveBeenCalledWith(undefined);
  });

  it('stops the run after three provider-down answers in a row, skipping the rest', async () => {
    // The identify job's #687 rule: while the provider cannot be reached,
    // every further album would fail the same way. The rest wait for the
    // next run.
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
        albumRow({ id: 'a3', releaseGroupId: 'g3' }),
        albumRow({ id: 'a4', releaseGroupId: 'g4' }),
      ],
    });
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId !== 'g4') throw new MusicMetadataError('timeout');
      return meta({ releaseGroupId: 'g4', firstReleaseDate: '2020-01-01' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledTimes(3);
    expect(summary.albumsScanned).toBe(3);
    expect(summary.endedReason).toBe('timeout');
    expect(store.state.updates).toEqual([]);
  });

  it('does not stop on a per-album reason even three times — only provider-down answers count', async () => {
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
        albumRow({ id: 'a3', releaseGroupId: 'g3' }),
      ],
    });
    const getAlbum = vi.fn(async () => {
      throw new MusicMetadataError('not_found');
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledTimes(3);
    expect(summary.albumsFailed).toBe(3);
    expect(summary.endedReason).toBeUndefined();
  });

  it('stops between albums when the shutdown signal aborts, keeping a partial summary', async () => {
    // SIGTERM (#596 review): the run stops between two albums instead of
    // holding its worker through a whole sweep. The albums not asked keep
    // their dates.
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
      ],
    });
    const controller = new AbortController();
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId === 'g1') {
        controller.abort(); // the shutdown lands during the first album
        return meta({ releaseGroupId: 'g1', firstReleaseDate: '2020-01-01' });
      }
      return meta({ releaseGroupId: 'g2', firstReleaseDate: '2021-01-01' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum), {
      signal: controller.signal,
    });

    expect(getAlbum).toHaveBeenCalledTimes(1);
    expect(summary.albumsScanned).toBe(1);
    expect(summary.albumsUpdated).toBe(1);
    expect(store.state.updates.map((update) => update.albumId)).toEqual(['a1']);
  });
});