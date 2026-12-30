import { describe, expect, it, vi } from 'vitest';
import { linkImportedMusicFile } from './link.js';
import type {
  MusicAlbumRow,
  MusicImportStore,
  MusicTrackFileLinkWrite,
} from './store.js';

/**
 * The import-time album link (#639): the engine's album match minus the
 * create, and the album dated once by its first file (#638). The fakes
 * fail loudly on the methods the link must never call — a created artist
 * or album is the bug these tests exist to prevent.
 */

interface FakeState {
  artists: Array<{ id: string; name: string }>;
  albums: Array<{ id: string; artistId: string; title: string; year: number | null }>;
  links: MusicTrackFileLinkWrite[];
  albumDates: Array<{ albumId: string; addedAt: Date }>;
}

function album(id: string, artistId: string, title: string, year: number | null): MusicAlbumRow {
  return { id, artistId, title, year, releaseGroupId: null, mediaItemId: null };
}

function never(): never {
  throw new Error('the link step must never call this');
}

function fakeStore(state: Partial<FakeState> = {}): MusicImportStore & { state: FakeState } {
  const full: FakeState = { artists: [], albums: [], links: [], albumDates: [], ...state };
  const store: MusicImportStore & { state: FakeState } = {
    state: full,
    listMusicAudioItems: vi.fn(() => never()),
    listMusicContainerItems: vi.fn(() => never()),
    linkArtistMediaItem: vi.fn(() => never()),
    linkAlbumMediaItem: vi.fn(() => never()),
    backfillArtistMbid: vi.fn(() => never()),
    backfillAlbumReleaseGroupId: vi.fn(() => never()),
    replaceArtistMbid: vi.fn(() => never()),
    findLinkedTracks: vi.fn(() => never()),
    linkTrackItem: vi.fn(() => never()),
    findArtistByMbid: vi.fn(() => never()),
    findArtistByName: vi.fn(async (name: string) => {
      const match = full.artists.find((artist) => artist.name === name);
      return match === undefined ? null : { id: match.id, name: match.name };
    }),
    createArtist: vi.fn(() => never()),
    findAlbumByReleaseGroupId: vi.fn(() => never()),
    findAlbumsByTitle: vi.fn(async (artistId: string, title: string) =>
      full.albums
        .filter((row) => row.artistId === artistId && row.title === title)
        .map((row) => album(row.id, row.artistId, row.title, row.year)),
    ),
    createAlbum: vi.fn(() => never()),
    upsertTrack: vi.fn(() => never()),
    linkTrackFile: vi.fn(async (write: MusicTrackFileLinkWrite) => {
      full.links.push(write);
      return true;
    }),
    setAlbumAddedDate: vi.fn(async (albumId: string, addedAt: Date) => {
      full.albumDates.push({ albumId, addedAt });
      return true;
    }),
    deleteStaleTracksForItem: vi.fn(() => never()),
    deleteAlbumIfEmpty: vi.fn(() => never()),
  };
  return store;
}

function linkInput(overrides: Partial<Parameters<typeof linkImportedMusicFile>[1]> = {}) {
  return {
    libraryFileId: 'lf-1',
    filePath: '/library/Artist/Album (2020)/01 - Track.flac',
    releasePath: '/dl/Artist - Album (2020) [FLAC]/01 - Track.flac',
    artist: 'Artist',
    album: 'Album',
    albumYear: null as number | null,
    discNumber: 1 as number | null,
    trackNumber: 1 as number | null,
    title: 'Track' as string | null,
    albumId: null as string | null,
    ...overrides,
  };
}

describe('linkImportedMusicFile — identity', () => {
  it('links the album the grab recorded without a lookup', async () => {
    const store = fakeStore();

    const linked = await linkImportedMusicFile(store, linkInput({ albumId: 'album-9' }));

    expect(linked).toBe(true);
    expect(store.findArtistByName).not.toHaveBeenCalled();
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({ albumId: 'album-9', libraryFileId: 'lf-1' });
  });

  it('matches the tracked album by artist and title', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Artist' }],
      albums: [{ id: 'album-1', artistId: 'artist-1', title: 'Album', year: 2020 }],
    });

    const linked = await linkImportedMusicFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.findArtistByName).toHaveBeenCalledWith('Artist');
    expect(store.findAlbumsByTitle).toHaveBeenCalledWith('artist-1', 'Album');
    expect(store.state.links[0]).toMatchObject({ albumId: 'album-1', libraryFileId: 'lf-1' });
  });

  it('leaves a year-disagreeing lone match unmatched (#276)', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Artist' }],
      albums: [{ id: 'album-2019', artistId: 'artist-1', title: 'Album', year: 2019 }],
    });

    const linked = await linkImportedMusicFile(store, linkInput({ albumYear: 2020 }));

    expect(linked).toBe(false);
    expect(store.state.links).toEqual([]);
  });

  it('breaks a same-title tie with the known year', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Artist' }],
      albums: [
        { id: 'album-2015', artistId: 'artist-1', title: 'Album', year: 2015 },
        { id: 'album-2020', artistId: 'artist-1', title: 'Album', year: 2020 },
      ],
    });

    const linked = await linkImportedMusicFile(store, linkInput({ albumYear: 2020 }));

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ albumId: 'album-2020' });
  });

  it('keeps a tie the year cannot break (an unknown year resolves nothing)', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Artist' }],
      albums: [
        { id: 'album-2015', artistId: 'artist-1', title: 'Album', year: 2015 },
        { id: 'album-2020', artistId: 'artist-1', title: 'Album', year: 2020 },
      ],
    });

    const linked = await linkImportedMusicFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when the artist is not tracked', async () => {
    const store = fakeStore();

    const linked = await linkImportedMusicFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.findArtistByName).toHaveBeenCalledWith('Artist');
    expect(store.findAlbumsByTitle).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when nothing tracked carries the album title', async () => {
    const store = fakeStore({ artists: [{ id: 'artist-1', name: 'Artist' }] });

    const linked = await linkImportedMusicFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.findAlbumsByTitle).toHaveBeenCalledWith('artist-1', 'Album');
    expect(store.state.links).toEqual([]);
  });
});

describe('linkImportedMusicFile — files', () => {
  it('grades the quality from the release name', async () => {
    const store = fakeStore();

    const linked = await linkImportedMusicFile(
      store,
      linkInput({ albumId: 'album-1', releasePath: '/dl/Artist - Album/01 - Track 320kbps.mp3' }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({
      quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' },
    });
  });

  it('grades nothing from an extension outside the catalog', async () => {
    const store = fakeStore();

    const linked = await linkImportedMusicFile(
      store,
      linkInput({ albumId: 'album-1', releasePath: '/dl/Artist - Album/01 - Track.txt' }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ quality: null });
  });

  it('passes a release name without a track position through', async () => {
    const store = fakeStore();

    const linked = await linkImportedMusicFile(
      store,
      linkInput({ albumId: 'album-1', trackNumber: null, title: null, discNumber: null }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ trackNumber: null, title: null });
    // The schema's disc default, like the engine's fallback (#160).
    expect(store.state.links[0]).toMatchObject({ discNumber: 1 });
  });

  it('dates the album through its first file link (#638)', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Artist' }],
      albums: [{ id: 'album-1', artistId: 'artist-1', title: 'Album', year: 2020 }],
    });

    const linked = await linkImportedMusicFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.setAlbumAddedDate).toHaveBeenCalledWith('album-1', expect.any(Date));
  });
});
