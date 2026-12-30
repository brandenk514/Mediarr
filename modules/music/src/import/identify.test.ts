import { describe, expect, it } from 'vitest';
import { matchPlacedName, toPlacedName } from '@mediarr/shared';
import {
  createMusicIdentifier,
  type MusicFileEvidence,
  type MusicFileTags,
  type MusicIdentifyDeps,
} from './identify.js';
import type { MusicIdentifyStore } from './identify-store.js';
import type { MusicTrackFileLinkWrite } from './store.js';

/**
 * Music file identification (M25, issue #642): the step order, the claims
 * merge, the per-run folder memory, and the cases a person must choose
 * (#645). The fake store mirrors the real one's semantics — the placed-name
 * fallback, the set-when-null backfills with the conflict guard, the
 * file-link-first ordering, the adopt guard — so the rules are tested the way
 * the database behaves. Identification calls no provider (#642), so the rules
 * are tested over the store alone: the tags and the path are the whole input.
 */

const NOW = new Date('2026-12-30T12:00:00Z');
const ROOT = '/media/music';
const AIRBAG_PATH = 'Radiohead/OK Computer (1997)/01 - Airbag.flac';
const CREEP_PATH = 'Radiohead/OK Computer (1997)/02 - Creep.flac';

interface FakeArtist {
  id: string;
  name: string;
  artistMbid: string | null;
}

interface FakeAlbum {
  id: string;
  artistId: string;
  title: string;
  year: number | null;
  releaseGroupId: string | null;
  mediaItemId: string | null;
  addedAt: Date | null;
}

interface FakeTrack {
  id: string;
  albumId: string;
  libraryFileId: string | null;
  filePath: string | null;
}

interface FakeState {
  artists: FakeArtist[];
  albums: FakeAlbum[];
  tracks: FakeTrack[];
  /** The track-row writes identification made (#642). */
  links: MusicTrackFileLinkWrite[];
  /** The calls the rules made, in order — the authority order is the claim. */
  calls: string[];
}

function fakeStore(
  state: Partial<FakeState> = {},
  options: { adoptFails?: boolean } = {},
): MusicIdentifyStore & { state: FakeState } {
  const full: FakeState = {
    artists: [],
    albums: [],
    tracks: [],
    links: [],
    calls: [],
    ...state,
  };
  // Created ids never collide with the seeded ones — the tests seed rows by
  // hand and assert which row a write landed on (the movies fake's rule).
  const nextId = (prefix: string, taken: ReadonlyArray<{ id: string }>): string => {
    let n = 1;
    for (;;) {
      const id = `${prefix}-${n}`;
      n += 1;
      if (!taken.some((row) => row.id === id)) {
        return id;
      }
    }
  };

  const store: MusicIdentifyStore & { state: FakeState } = {
    state: full,
    async tracksOfFile({ libraryFileId, absolutePath }) {
      full.calls.push('tracksOfFile');
      return full.tracks
        .filter(
          (track) =>
            track.libraryFileId === libraryFileId ||
            (track.libraryFileId === null && track.filePath === absolutePath),
        )
        .sort(
          (a, b) =>
            // A file-linked row first — it is the file's own answer.
            (a.libraryFileId === null ? 1 : 0) - (b.libraryFileId === null ? 1 : 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(0, 2)
        .map((track) => ({
          id: track.id,
          albumId: track.albumId,
          libraryFileId: track.libraryFileId,
          filePath: track.filePath,
        }));
    },
    async adoptTrackFile(write) {
      full.calls.push(`adoptTrackFile:${write.trackId}`);
      if (options.adoptFails === true) {
        return false;
      }
      const track = full.tracks.find((row) => row.id === write.trackId);
      if (track === undefined || track.libraryFileId !== null) {
        return false;
      }
      track.libraryFileId = write.libraryFileId;
      return true;
    },
    async findArtistByMbid(artistMbid) {
      full.calls.push(`findArtistByMbid:${artistMbid}`);
      const artist = full.artists.find((row) => row.artistMbid === artistMbid);
      return artist === undefined ? null : { id: artist.id, name: artist.name };
    },
    async findArtistByName(name) {
      full.calls.push(`findArtistByName:${name}`);
      const exact = full.artists.find((row) => row.name === name);
      if (exact !== undefined) {
        return { id: exact.id, name: exact.name };
      }
      // The real store's placed-name fallback (#175): unsafe characters on
      // one side, the name as it reads on disk on the other.
      const unsafe = full.artists.filter((row) => toPlacedName(row.name) !== row.name);
      const placed = matchPlacedName(unsafe, name, (row) => row.name);
      if (placed.length !== 1) {
        return null;
      }
      const only = placed[0];
      return only === undefined ? null : { id: only.id, name: only.name };
    },
    async createArtist(row) {
      const artist: FakeArtist = {
        id: nextId('artist', full.artists),
        name: row.name,
        artistMbid: row.artistMbid,
      };
      full.artists.push(artist);
      full.calls.push(`createArtist:${artist.id}`);
      return { id: artist.id, name: artist.name };
    },
    async backfillArtistMbid(artistId, artistMbid) {
      full.calls.push(`backfillArtistMbid:${artistId}:${artistMbid}`);
      // The conflict guard first: artist_mbid is UNIQUE, and a row that took
      // the id meanwhile makes this a no-op, not a constraint error (mirrors
      // the real store).
      const conflict = full.artists.some(
        (row) => row.artistMbid === artistMbid && row.id !== artistId,
      );
      if (conflict) {
        return false;
      }
      const artist = full.artists.find((row) => row.id === artistId);
      if (artist === undefined || artist.artistMbid !== null) {
        return false;
      }
      artist.artistMbid = artistMbid;
      return true;
    },
    async findAlbumByReleaseGroupId(releaseGroupId) {
      full.calls.push(`findAlbumByReleaseGroupId:${releaseGroupId}`);
      const album = full.albums.find((row) => row.releaseGroupId === releaseGroupId);
      return album ?? null;
    },
    async findAlbumsByTitle(artistId, title) {
      full.calls.push(`findAlbumsByTitle:${artistId}:${title}`);
      const albums = full.albums.filter((row) => row.artistId === artistId);
      return matchPlacedName(albums, title, (row) => row.title);
    },
    async createAlbum(row) {
      const album: FakeAlbum = {
        id: nextId('album', full.albums),
        artistId: row.artistId,
        title: row.title,
        year: row.year,
        releaseGroupId: row.releaseGroupId,
        mediaItemId: null,
        addedAt: null,
      };
      full.albums.push(album);
      full.calls.push(`createAlbum:${album.id}`);
      return album;
    },
    async backfillAlbumReleaseGroupId(albumId, releaseGroupId) {
      full.calls.push(`backfillAlbumReleaseGroupId:${albumId}:${releaseGroupId}`);
      const album = full.albums.find((row) => row.id === albumId);
      if (album === undefined || album.releaseGroupId !== null) {
        return false;
      }
      album.releaseGroupId = releaseGroupId;
      return true;
    },
    async linkTrackFile(write) {
      full.calls.push('linkTrackFile');
      full.links.push(write);
      full.tracks.push({
        id: nextId('track', full.tracks),
        albumId: write.albumId,
        libraryFileId: write.libraryFileId,
        filePath: write.filePath,
      });
      return true;
    },
    async setAlbumAddedDate(albumId, addedAt) {
      full.calls.push(`setAlbumAddedDate:${albumId}`);
      const album = full.albums.find((row) => row.id === albumId);
      if (album === undefined || album.addedAt !== null) {
        return false;
      }
      album.addedAt = addedAt;
      return true;
    },
  };
  return store;
}

function depsFor(store: MusicIdentifyStore): MusicIdentifyDeps {
  return { store, now: () => NOW };
}

function tags(overrides: Partial<MusicFileTags> = {}): MusicFileTags {
  return {
    title: null,
    artist: null,
    album: null,
    albumArtist: null,
    date: null,
    track: null,
    disc: null,
    compilation: false,
    musicBrainz: { releaseGroup: null, artists: [], albumArtists: [] },
    ...overrides,
  };
}

function evidence(overrides: Partial<MusicFileEvidence> = {}): MusicFileEvidence {
  return {
    fileId: 'lf-1',
    filePath: AIRBAG_PATH,
    absolutePath: `${ROOT}/${AIRBAG_PATH}`,
    tags: null,
    ...overrides,
  };
}

describe('createMusicIdentifier — step 1: the link stands', () => {
  it('keeps a track that already points at the file and calls nothing else', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
      tracks: [{ id: 'track-1', albumId: 'album-1', libraryFileId: 'lf-1', filePath: null }],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(evidence());
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
    expect(store.state.calls).toEqual(['tracksOfFile']);
    expect(store.state.links).toEqual([]);
  });

  it('sets the file link on the row the sync wrote by path (#687 review)', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
      tracks: [
        { id: 'track-1', albumId: 'album-1', libraryFileId: null, filePath: `${ROOT}/${AIRBAG_PATH}` },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(evidence());
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
    // The sync reported the path but never linked the file, and playback
    // needs that link — identification sets it here. The row's album stays:
    // the server's attribution outranks a guess (the books rule, #643).
    expect(store.state.tracks[0]).toMatchObject({ libraryFileId: 'lf-1' });
    expect(store.state.albums).toHaveLength(1);
    expect(store.state.calls).toEqual(['tracksOfFile', 'adoptTrackFile:track-1']);
  });

  it('does not match a row by its path in another root folder (#687 review)', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
      tracks: [
        { id: 'track-1', albumId: 'album-1', libraryFileId: null, filePath: `/media/other/${AIRBAG_PATH}` },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(evidence());
    // The absolute path carries the root folder in itself: the row under
    // /media/other is not the file under /media/music, and the file resolves
    // on its own claims instead.
    expect(store.state.tracks[0]?.libraryFileId).toBeNull();
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
  });

  it('lets a file-linked row stand beside a path-only row', async () => {
    const store = fakeStore({
      tracks: [
        { id: 'track-1', albumId: 'album-1', libraryFileId: null, filePath: `${ROOT}/${AIRBAG_PATH}` },
        { id: 'track-2', albumId: 'album-2', libraryFileId: 'lf-1', filePath: null },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(evidence());
    // A file-linked row is the file's own answer — it stands, and the
    // path-only row stays unlinked for the file that owns it.
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-2', created: false });
    expect(store.state.tracks[0]?.libraryFileId).toBeNull();
    expect(store.state.calls).toEqual(['tracksOfFile']);
  });

  it('throws when the row gained a link meanwhile', async () => {
    const store = fakeStore(
      {
        tracks: [
          { id: 'track-1', albumId: 'album-1', libraryFileId: null, filePath: `${ROOT}/${AIRBAG_PATH}` },
        ],
      },
      { adoptFails: true },
    );
    // #521's posture: never fight a link that came in under the run — the
    // file keeps its state, and the next run identifies it again.
    await expect(
      createMusicIdentifier(depsFor(store))(evidence()),
    ).rejects.toThrow('The track was linked to another file meanwhile');
  });
});

describe('createMusicIdentifier — a file with no album claim', () => {
  it('records it unidentified with no guesses', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({ filePath: 'orphan.flac', absolutePath: `${ROOT}/orphan.flac` }),
    );
    // Nothing to go on — no album tag, no album in the path: recorded for
    // #645's person to choose, never guessed into a new artist or album.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(store.state.calls).toEqual(['tracksOfFile']);
    expect(store.state.links).toEqual([]);
  });
});

describe('createMusicIdentifier — the folder memory (#641’s pattern)', () => {
  it('the second file of an album folder links without re-resolving', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const first = await identify(evidence());
    expect(first.outcome).toBe('linked');
    expect(first).toMatchObject({ created: true });
    const albumId = first.outcome === 'linked' ? first.albumId : '';
    const callsBefore = store.state.calls.length;

    const second = await identify(
      evidence({ fileId: 'lf-2', filePath: CREEP_PATH, absolutePath: `${ROOT}/${CREEP_PATH}` }),
    );
    expect(second).toEqual({ outcome: 'linked', albumId, created: false });
    // The folder's memory supplies the album: no artist or album is looked up
    // or created a second time, and the album is not duplicated.
    expect(store.state.calls.slice(callsBefore)).toEqual([
      'tracksOfFile',
      'linkTrackFile',
      `setAlbumAddedDate:${albumId}`,
    ]);
    expect(store.state.albums).toHaveLength(1);
  });

  it('the disc subfolders of one album are one unit, each file keeping its disc', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const disc1 = 'Radiohead/OK Computer (1997)/CD1/01 - Airbag.flac';
    const disc2 = 'Radiohead/OK Computer (1997)/CD2/01 - Creep.flac';
    const first = await identify(evidence({ filePath: disc1, absolutePath: `${ROOT}/${disc1}` }));
    expect(first).toMatchObject({ outcome: 'linked', created: true });
    const albumId = first.outcome === 'linked' ? first.albumId : '';

    const second = await identify(evidence({ fileId: 'lf-2', filePath: disc2, absolutePath: `${ROOT}/${disc2}` }));
    // CD1 and CD2 are one album folder: the CD2 file links to the unit's
    // album without re-resolving.
    expect(second).toEqual({ outcome: 'linked', albumId, created: false });
    expect(store.state.albums).toHaveLength(1);
    // Each file keeps its own disc number — the folder is one album, the
    // disc is the file's own fact.
    expect(store.state.links.map((link) => link.discNumber)).toEqual([1, 2]);
  });

  it('a file whose tags clearly say otherwise resolves on its own claim, leaving the memory alone', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const first = await identify(evidence());
    const firstAlbumId = first.outcome === 'linked' ? first.albumId : '';

    // A second file in the same folder whose tags name a different album
    // resolves on its own claim — "unless the tags clearly say otherwise" is
    // a per-file rule, not a re-resolve.
    const second = await identify(
      evidence({ fileId: 'lf-2', tags: tags({ album: 'Pablo Honey', artist: 'Radiohead' }) }),
    );
    expect(second).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.albums).toHaveLength(2);

    // The memory keeps the folder's first resolution: a third file with no
    // claim of its own still links to the first album.
    const third = await identify(evidence({ fileId: 'lf-3' }));
    expect(third).toEqual({ outcome: 'linked', albumId: firstAlbumId, created: false });
    expect(store.state.albums).toHaveLength(2);
  });
});

describe('createMusicIdentifier — step 4: the artist', () => {
  it('creates the artist from a name alone', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(evidence());
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.artists).toEqual([{ id: 'artist-1', name: 'Radiohead', artistMbid: null }]);
    expect(store.state.albums).toHaveLength(1);
    expect(store.state.calls).toContain('findArtistByName:Radiohead');
    expect(store.state.calls).toContain('createArtist:artist-1');
  });

  it('uses the album-artist MBID the tags carry as identity, ahead of the track artists', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: 'mbid-radiohead' }],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({
          album: 'OK Computer',
          albumArtist: 'Radiohead',
          musicBrainz: { releaseGroup: null, artists: ['mbid-track'], albumArtists: ['mbid-radiohead'] },
        }),
      }),
    );
    // The album-artist id leads — it is the album's identity, not the track's.
    expect(outcome).toMatchObject({ outcome: 'linked' });
    expect(store.state.artists).toHaveLength(1);
    expect(store.state.calls).toContain('findArtistByMbid:mbid-radiohead');
    expect(store.state.calls.some((call) => call.startsWith('createArtist'))).toBe(false);
  });

  it('an MBID no row holds yet births the artist with it', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({
          album: 'OK Computer',
          artist: 'New Artist',
          musicBrainz: { releaseGroup: null, artists: [], albumArtists: ['mbid-new'] },
        }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.artists).toEqual([
      { id: 'artist-1', name: 'New Artist', artistMbid: 'mbid-new' },
    ]);
  });

  it('a name the library spells differently finds its row, and the id rides on it', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'AC/DC', artistMbid: null }],
    });
    // The path reads "AC DC" (the slash is not path-safe); the library tracks
    // "AC/DC". The placed-name match finds the row, and the tag's id backfills
    // it set-when-null.
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        filePath: 'AC DC/Black Ice (2008)/01 - Rock You.flac',
        absolutePath: `${ROOT}/AC DC/Black Ice (2008)/01 - Rock You.flac`,
        tags: tags({ musicBrainz: { releaseGroup: null, artists: [], albumArtists: ['mbid-acdc'] } }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.artists[0]).toMatchObject({ name: 'AC/DC', artistMbid: 'mbid-acdc' });
    expect(store.state.calls).toContain('backfillArtistMbid:artist-1:mbid-acdc');
  });

  it('a compilation goes under Various Artists, over any MBID the tags carry', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Some Track Artist', artistMbid: 'mbid-track' }],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({
          album: 'Hits',
          artist: 'Some Track Artist',
          compilation: true,
          musicBrainz: { releaseGroup: null, artists: ['mbid-track'], albumArtists: [] },
        }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    // The compilation wins over the track artist's id: the album is attributed
    // to a find-or-create "Various Artists", and the track id is never used.
    const va = store.state.artists.find((artist) => artist.name === 'Various Artists');
    expect(va).toBeDefined();
    expect(va?.artistMbid).toBeNull();
    expect(store.state.calls).toContain('findArtistByName:Various Artists');
    expect(store.state.calls).not.toContain('findArtistByMbid:mbid-track');
    const album = store.state.albums.find((row) => row.title === 'Hits');
    expect(store.state.artists.find((artist) => artist.id === album?.artistId)?.name).toBe(
      'Various Artists',
    );
  });

  it('an album-artist that reads like the name attributes the album to Various Artists', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({ tags: tags({ album: 'Hits', albumArtist: 'Various Artists' }) }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.artists.some((artist) => artist.name === 'Various Artists')).toBe(true);
    expect(store.state.calls).toContain('findArtistByName:Various Artists');
  });

  it('an id with no name anywhere is recorded unidentified, never guessed into a new artist', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        filePath: '01 - Song.flac',
        absolutePath: `${ROOT}/01 - Song.flac`,
        tags: tags({
          album: 'Some Album',
          musicBrainz: { releaseGroup: null, artists: [], albumArtists: ['mbid-orphan'] },
        }),
      }),
    );
    // An id with no name to find or create by is not a guess into a new artist.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(store.state.calls).toEqual(['tracksOfFile', 'findArtistByMbid:mbid-orphan']);
  });
});

describe('createMusicIdentifier — step 5: the album (#276’s rules)', () => {
  it('the release-group id the tags carry is identity', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: 'grp-1',
          mediaItemId: null,
          addedAt: null,
        },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({
          album: 'OK Computer',
          albumArtist: 'Radiohead',
          musicBrainz: { releaseGroup: 'grp-1', artists: [], albumArtists: [] },
        }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
    expect(store.state.calls).toContain('findAlbumByReleaseGroupId:grp-1');
    // The id is identity: no title lookup, no create.
    expect(store.state.calls.some((call) => call.startsWith('findAlbumsByTitle'))).toBe(false);
    expect(store.state.calls.some((call) => call.startsWith('createAlbum'))).toBe(false);
  });

  it('a tracked album of the same title without the id yet gets the id backfilled', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({
          album: 'OK Computer',
          albumArtist: 'Radiohead',
          date: '1997',
          musicBrainz: { releaseGroup: 'grp-9', artists: [], albumArtists: [] },
        }),
      }),
    );
    // Look before creating: the tracked row of the same title is this album,
    // and the tag's id rides the row that was already there (set-when-null).
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
    expect(store.state.albums[0]).toMatchObject({ releaseGroupId: 'grp-9' });
    expect(store.state.calls).toContain('backfillAlbumReleaseGroupId:album-1:grp-9');
  });

  it('the known year breaks a tie between two title-equal rows', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 1997,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
        {
          id: 'album-2',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 2021,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({ tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead', date: '1997' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'album-1', created: false });
  });

  it('a lone title match with a conflicting year is another album, created', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: 2021,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({ tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead', date: '1997' }) }),
    );
    // A lone match whose year disagrees is an edition of another year (#276):
    // the file's own album is born, never linked to the tracked one.
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.albums).toHaveLength(2);
    expect(store.state.albums[1]).toMatchObject({ title: 'OK Computer', year: 1997 });
  });

  it('several title-equal rows under one artist are ambiguity the file is recorded with', async () => {
    const store = fakeStore({
      artists: [{ id: 'artist-1', name: 'Radiohead', artistMbid: null }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: null,
          releaseGroupId: null,
          mediaItemId: null,
          addedAt: null,
        },
        {
          id: 'album-2',
          artistId: 'artist-1',
          title: 'OK Computer',
          year: null,
          releaseGroupId: null,
          mediaItemId: null, addedAt: null,
        },
      ],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        filePath: 'Radiohead/OK Computer/01 - Airbag.flac',
        absolutePath: `${ROOT}/Radiohead/OK Computer/01 - Airbag.flac`,
        tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead' }),
      }),
    );
    // A tie that survives the year is ambiguity: recorded with the candidates
    // for #645's person to choose, never created alongside, never a coin flip.
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, albumId: 'album-1', title: 'OK Computer', year: null },
        { tmdbId: null, movieId: null, albumId: 'album-2', title: 'OK Computer', year: null },
      ],
    });
    expect(store.state.calls.some((call) => call.startsWith('createAlbum'))).toBe(false);
  });
});

describe('createMusicIdentifier — the link write', () => {
  it('carries the disc, track, title, quality and absolute path', async () => {
    const store = fakeStore();
    const outcome = await createMusicIdentifier(depsFor(store))(
      evidence({
        tags: tags({ title: 'Airbag', track: 1, disc: 2, album: 'OK Computer', albumArtist: 'Radiohead' }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked' });
    const albumId = outcome.outcome === 'linked' ? outcome.albumId : '';
    expect(store.state.links).toEqual([
      {
        albumId,
        discNumber: 2,
        trackNumber: 1,
        title: 'Airbag',
        quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
        libraryFileId: 'lf-1',
        filePath: `${ROOT}/${AIRBAG_PATH}`,
      },
    ]);
  });

  it('puts a file that names no disc on disc 1, and leaves a null track null', async () => {
    const store = fakeStore();
    // The schema's own default: a file that names no disc is on disc 1, and a
    // track number the tags and the path both lack leaves the row on no
    // position — never guessed (#642).
    await createMusicIdentifier(depsFor(store))(
      evidence({
        filePath: 'Radiohead/OK Computer (1997)/Airbag.flac',
        absolutePath: `${ROOT}/Radiohead/OK Computer (1997)/Airbag.flac`,
      }),
    );
    const link = store.state.links[0];
    expect(link?.discNumber).toBe(1);
    expect(link?.trackNumber).toBeNull();
  });

  it('the first file link dates the album and a later file never re-dates it', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const first = await identify(evidence());
    const albumId = first.outcome === 'linked' ? first.albumId : '';
    expect(store.state.albums.find((album) => album.id === albumId)?.addedAt).toEqual(NOW);

    await identify(evidence({ fileId: 'lf-2', filePath: CREEP_PATH, absolutePath: `${ROOT}/${CREEP_PATH}` }));
    // The album keeps its first date; a later file never re-dates it.
    expect(store.state.albums.find((album) => album.id === albumId)?.addedAt).toEqual(NOW);
  });
});