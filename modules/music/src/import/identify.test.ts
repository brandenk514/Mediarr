import { describe, expect, it } from 'vitest';
import {
  foldTitle,
  matchPlacedName,
  type MusicFileQuality,
} from '@mediarr/shared';
import { articleFirst } from '../matching.js';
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
  discNumber?: number;
  trackNumber?: number | null;
  title?: string | null;
  quality?: MusicFileQuality | null;
  mediaItemId?: string | null;
}

interface FakeState {
  artists: FakeArtist[];
  albums: FakeAlbum[];
  tracks: FakeTrack[];
  /** The files of the root folder: path by id, for the folder reads. */
  files: Map<string, string>;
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
    files: new Map(),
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

  const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
  // The placed form first, then the fold, as the real store goes.
  const alike = <T>(rows: T[], name: string, nameOf: (row: T) => string): T[] => {
    const placed = matchPlacedName(rows, name, nameOf);
    const folded = foldTitle(articleFirst(name));
    return placed.length > 0 || folded === ''
      ? placed
      : rows.filter((row) => foldTitle(articleFirst(nameOf(row))) === folded);
  };
  const named = (album: FakeAlbum) => ({
    albumId: album.id,
    title: album.title,
    artistName: full.artists.find((artist) => artist.id === album.artistId)?.name ?? '',
    releaseGroupId: album.releaseGroupId,
  });

  const store: MusicIdentifyStore & { state: FakeState } = {
    state: full,
    transaction: (work) => work(store),
    async fileOfTrack({ albumId, discNumber, trackNumber }) {
      const track = full.tracks.find(
        (row) =>
          row.albumId === albumId &&
          row.discNumber === discNumber &&
          row.trackNumber === trackNumber,
      );
      if (track === undefined || (track.libraryFileId === null && track.mediaItemId == null)) {
        return null;
      }
      return {
        libraryFileId: track.libraryFileId,
        title: track.title ?? null,
        quality: track.quality ?? null,
      };
    },
    async albumsUnderFolder({ folder }) {
      return full.tracks.flatMap((track) => {
        const path = full.files.get(track.libraryFileId ?? '');
        const album = full.albums.find((row) => row.id === track.albumId);
        return path === undefined || album === undefined || !path.startsWith(`${folder}/`)
          ? []
          : [{ ...named(album), folder: folderOf(path) }];
      });
    },
    async albumIds(albumId) {
      const album = full.albums.find((row) => row.id === albumId);
      const artist = full.artists.find((row) => row.id === album?.artistId);
      return album === undefined || artist === undefined
        ? null
        : {
            artistId: artist.id,
            artistName: artist.name,
            artistMbid: artist.artistMbid,
            releaseGroupId: album.releaseGroupId,
          };
    },
    async filesInFolder({ folder }) {
      return [...full.files.values()].filter((path) => folderOf(path) === folder);
    },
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
    async findArtistByName(name, artistMbid) {
      full.calls.push(`findArtistByName:${name}`);
      const rows = full.artists.filter(
        (row) => artistMbid === null || row.artistMbid === null || row.artistMbid === artistMbid,
      );
      const [only, ...others] = alike(rows, name, (row) => row.name);
      return only === undefined || others.length > 0 ? null : { id: only.id, name: only.name };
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
      return album === undefined ? null : named(album);
    },
    async findAlbumsByTitle(artistId, title) {
      full.calls.push(`findAlbumsByTitle:${artistId}:${title}`);
      const albums = full.albums.filter((row) => row.artistId === artistId);
      return alike(albums, title, (row) => row.title);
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
      // The real store's conflict target: a position holds one row.
      full.tracks = full.tracks.filter(
        (track) =>
          write.trackNumber === null ||
          track.albumId !== write.albumId ||
          track.discNumber !== write.discNumber ||
          track.trackNumber !== write.trackNumber,
      );
      full.tracks.push({ id: nextId('track', full.tracks), ...write });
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
    originalDate: null,
    track: null,
    disc: null,
    compilation: false,
    musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: [] },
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
    const lucky = 'Radiohead/OK Computer (1997)/11 - Lucky.flac';
    const third = await identify(
      evidence({ fileId: 'lf-3', filePath: lucky, absolutePath: `${ROOT}/${lucky}` }),
    );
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
          musicBrainz: { releaseGroup: null, release: null, artists: ['mbid-track'], albumArtists: ['mbid-radiohead'] },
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
          musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: ['mbid-new'] },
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
        tags: tags({ musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: ['mbid-acdc'] } }),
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
          musicBrainz: { releaseGroup: null, release: null, artists: ['mbid-track'], albumArtists: [] },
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
          musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: ['mbid-orphan'] },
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
          musicBrainz: { releaseGroup: 'grp-1', release: null, artists: [], albumArtists: [] },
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
          musicBrainz: { releaseGroup: 'grp-9', release: null, artists: [], albumArtists: [] },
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

/** One file of a run, under the test root. */
function fileAt(
  filePath: string,
  claims: Partial<MusicFileTags> | null = null,
  fileId = filePath,
): MusicFileEvidence {
  return {
    fileId,
    filePath,
    absolutePath: `${ROOT}/${filePath}`,
    tags: claims === null ? null : tags(claims),
  };
}

function seeded(id: string, artistId: string, facts: Partial<FakeAlbum> = {}): FakeAlbum {
  return {
    id,
    artistId,
    title: id,
    year: null,
    releaseGroupId: null,
    mediaItemId: null,
    addedAt: null,
    ...facts,
  };
}

/** Each album as `artist/title`, with the names of its files. */
function library(state: FakeState): Record<string, string[]> {
  return Object.fromEntries(
    state.albums.map((album) => [
      `${state.artists.find((artist) => artist.id === album.artistId)?.name}/${album.title}`,
      state.tracks
        .filter((track) => track.albumId === album.id)
        .map((track) => track.filePath?.split('/').at(-1) ?? ''),
    ]),
  );
}

describe('createMusicIdentifier — two files for one track (#714 review)', () => {
  const claims = { album: 'Dummy', albumArtist: 'Portishead', title: 'Roads', track: 8 };

  it('keeps the better file on the track, whichever comes first', async () => {
    for (const order of [
      ['Portishead/Dummy/08.flac', 'Portishead/Dummy MP3/08.mp3'],
      ['Portishead/Dummy MP3/08.mp3', 'Portishead/Dummy/08.flac'],
    ]) {
      const store = fakeStore();
      const identify = createMusicIdentifier(depsFor(store));
      const outcomes = [];
      for (const path of order) {
        outcomes.push((await identify(fileAt(path, claims))).outcome);
      }
      expect(library(store.state)).toEqual({ 'Portishead/Dummy': ['08.flac'] });
      expect(outcomes).toEqual(
        order[0]?.endsWith('.flac') ? ['linked', 'version'] : ['linked', 'linked'],
      );
      // The MP3 is asked about again, and stays a version.
      expect(await identify(fileAt('Portishead/Dummy MP3/08.mp3', claims))).toMatchObject({
        outcome: 'version',
      });
    }
  });

  it('gives another song with the same number a track of its own', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const album = { album: 'The Wall', albumArtist: 'Pink Floyd', track: 1 };
    await identify(fileAt('Pink Floyd/The Wall/Disc One/a.flac', { ...album, title: 'In the Flesh?' }));
    await identify(fileAt('Pink Floyd/The Wall/Disc Two/b.flac', { ...album, title: 'Hey You' }));
    expect(library(store.state)).toEqual({ 'Pink Floyd/The Wall': ['a.flac', 'b.flac'] });
    expect(store.state.links.map((link) => link.trackNumber)).toEqual([1, null]);
  });

  it('leaves the track to a better file that only the media server knows', async () => {
    const store = fakeStore({
      artists: [{ id: 'a', name: 'Portishead', artistMbid: null }],
      albums: [seeded('b', 'a', { title: 'Dummy' })],
      tracks: [
        {
          id: 't',
          albumId: 'b',
          libraryFileId: null,
          filePath: '/server/08.flac',
          discNumber: 1,
          trackNumber: 8,
          quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
          mediaItemId: 'item',
        },
      ],
    });
    const identify = createMusicIdentifier(depsFor(store));
    expect(await identify(fileAt('Portishead/Dummy/08.mp3', claims))).toEqual({
      outcome: 'version',
      albumId: 'b',
    });
    // An equal one is most likely the same file.
    expect(await identify(fileAt('Portishead/Dummy/08.flac', claims))).toMatchObject({
      outcome: 'linked',
    });
  });
});

describe('createMusicIdentifier — whose album it is (#714 review)', () => {
  it('keeps two artists apart whose albums share a title and a folder', async () => {
    for (const nameTag of ['albumArtist', 'artist'] as const) {
      const store = fakeStore();
      const identify = createMusicIdentifier(depsFor(store));
      await identify(fileAt('Unsorted/q1.mp3', { album: 'Greatest Hits', [nameTag]: 'Queen' }));
      await identify(fileAt('Unsorted/a1.mp3', { album: 'Greatest Hits', [nameTag]: 'ABBA' }));
      await identify(fileAt('Unsorted/q2.mp3', { album: 'Greatest Hits', [nameTag]: 'Queen' }));
      // Neither has a claim on a song by someone else that names no album.
      expect(await identify(fileAt('Unsorted/x.mp3', { artist: 'Beck' }))).toMatchObject({
        outcome: 'unidentified',
      });
      expect(library(store.state)).toEqual({
        'Queen/Greatest Hits': ['q1.mp3', 'q2.mp3'],
        'ABBA/Greatest Hits': ['a1.mp3'],
      });
    }
  });

  it('keeps an album together when a guest is the track artist', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    await identify(fileAt('Santana/Supernatural/1.mp3', { album: 'Supernatural', artist: 'Santana' }));
    await identify(
      fileAt('Santana/Supernatural/2.mp3', { album: 'Supernatural', artist: 'Santana feat. Rob Thomas' }),
    );
    expect(library(store.state)).toEqual({ 'Santana/Supernatural': ['1.mp3', '2.mp3'] });
  });

  it('tells albums apart whose titles are symbols', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    for (const [file, album] of [['1.mp3', '+'], ['2.mp3', '÷'], ['3.mp3', '='], ['4.mp3', '+']]) {
      await identify(fileAt(`Ed Sheeran/${file}`, { album: album!, albumArtist: 'Ed Sheeran' }));
    }
    expect(library(store.state)).toEqual({
      'Ed Sheeran/+': ['1.mp3', '4.mp3'],
      'Ed Sheeran/÷': ['2.mp3'],
      'Ed Sheeran/=': ['3.mp3'],
    });
  });

  it('never gives the album artist the id of the track artist', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const ids = (artists: string[], albumArtists: string[] = []) => ({
      musicBrainz: { releaseGroup: null, release: null, artists, albumArtists },
    });
    await identify(
      fileAt('A/1.mp3', { album: 'Hot Space', albumArtist: 'Queen', artist: 'David Bowie', ...ids(['bowie']) }),
    );
    // Two ids name two artists, not the one the tag spells.
    await identify(
      fileAt('B/1.mp3', { album: 'Watch the Throne', albumArtist: 'Jay-Z & Kanye West', ...ids([], ['jay', 'ye']) }),
    );
    await identify(fileAt('C/1.mp3', { album: 'Low', artist: 'David Bowie', ...ids(['bowie']) }));
    expect(store.state.artists.map(({ name, artistMbid }) => [name, artistMbid])).toEqual([
      ['Queen', null],
      ['Jay-Z & Kanye West', null],
      ['David Bowie', 'bowie'],
    ]);
  });

  it('finds an artist and album whose names are spelled another way', async () => {
    const store = fakeStore({
      artists: [{ id: 'a', name: "Guns N' Roses", artistMbid: null }],
      albums: [seeded('b', 'a', { title: 'Use Your Illusion I' })],
    });
    const outcome = await createMusicIdentifier(depsFor(store))(
      fileAt('x/1.mp3', {
        album: 'Use your illusion I',
        albumArtist: 'Guns N’ Roses',
        musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: ['gnr'] },
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'b', created: false });
    expect(store.state.artists).toEqual([{ id: 'a', name: "Guns N' Roses", artistMbid: 'gnr' }]);
  });

  it('takes an artist of the same name with another id for someone else', async () => {
    const store = fakeStore({ artists: [{ id: 'a', name: 'Nirvana', artistMbid: 'us' }] });
    await createMusicIdentifier(depsFor(store))(
      fileAt('x/1.mp3', {
        album: 'All of Us',
        albumArtist: 'Nirvana',
        musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: ['uk'] },
      }),
    );
    expect(store.state.artists.map((artist) => artist.artistMbid)).toEqual(['us', 'uk']);
  });

  it('creates no artist for a file whose release group is tracked', async () => {
    const store = fakeStore({
      artists: [{ id: 'a', name: 'The Beatles', artistMbid: null }],
      albums: [seeded('b', 'a', { title: 'Abbey Road', releaseGroupId: 'grp' })],
    });
    const identify = createMusicIdentifier(depsFor(store));
    const claims = {
      album: 'Abbey Road (Remastered)',
      albumArtist: 'Beatles',
      musicBrainz: { releaseGroup: 'grp', release: null, artists: [], albumArtists: [] },
    };
    await identify(fileAt('x/1.mp3', claims));
    // One that lacks the id is known by the names the first came with.
    await identify(fileAt('x/2.mp3', { album: claims.album, albumArtist: claims.albumArtist }));
    expect(library(store.state)).toEqual({ 'The Beatles/Abbey Road': ['1.mp3', '2.mp3'] });
    expect(store.state.artists).toHaveLength(1);
  });

  it('takes a title-equal album with another release group for another album', async () => {
    const group = (releaseGroup: string, release: string | null = null) => ({
      album: 'Closer',
      albumArtist: 'X',
      musicBrainz: { releaseGroup, release, artists: [], albumArtists: [] },
    });
    const seed = () =>
      fakeStore({
        artists: [{ id: 'a', name: 'X', artistMbid: null }],
        albums: [seeded('b', 'a', { title: 'Closer', releaseGroupId: 'album' })],
      });
    const single = seed();
    expect(await createMusicIdentifier(depsFor(single))(fileAt('x/1.mp3', group('single')))).toMatchObject(
      { outcome: 'linked', created: true },
    );
    // A synced row can hold the release's id instead: that is no conflict.
    const synced = seed();
    expect(
      await createMusicIdentifier(depsFor(synced))(fileAt('x/1.mp3', group('group', 'album'))),
    ).toEqual({ outcome: 'linked', albumId: 'b', created: false });
  });

  it('knows a reissue by the year the album first came out', async () => {
    const store = fakeStore({
      artists: [{ id: 'a', name: 'Pink Floyd', artistMbid: null }],
      albums: [seeded('b', 'a', { title: 'The Dark Side of the Moon', year: 1973 })],
    });
    const identify = createMusicIdentifier(depsFor(store));
    const claims = { album: 'The Dark Side of the Moon', albumArtist: 'Pink Floyd', date: '2011' };
    expect(await identify(fileAt('x/1.mp3', { ...claims, originalDate: '1973-03-01' }))).toEqual({
      outcome: 'linked',
      albumId: 'b',
      created: false,
    });
    const fresh = fakeStore();
    await createMusicIdentifier(depsFor(fresh))(
      fileAt('x/1.mp3', { ...claims, originalDate: '1973-03-01' }),
    );
    expect(fresh.state.albums[0]?.year).toBe(1973);
  });
});

describe('createMusicIdentifier — files whose tags name no album (#714 review)', () => {
  const tagged = { album: 'OK Computer OKNOTOK 1997 2017', albumArtist: 'Radiohead' };
  const folder = 'Radiohead/OK Computer';

  it('puts them on the album of their folder, not on one named after it', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    await identify(fileAt(`${folder}/02.mp3`, tagged));
    await identify(fileAt(`${folder}/03.mp3`));
    expect(Object.values(library(store.state))).toEqual([['02.mp3', '03.mp3']]);
  });

  it('come back after the others of the folder, when the caller can wait', async () => {
    const store = fakeStore();
    const identify = createMusicIdentifier(depsFor(store));
    const untagged = fileAt(`${folder}/01.mp3`);
    expect(await identify(untagged, { canComeBack: true })).toEqual({
      outcome: 'later',
      isAlbumTagged: false,
    });
    expect(store.state.albums).toEqual([]);
    await identify(fileAt(`${folder}/02.mp3`, tagged), { canComeBack: true });
    await identify(untagged, { canComeBack: false });
    expect(Object.values(library(store.state))).toEqual([['02.mp3', '01.mp3']]);
  });

  it('find the album an earlier run gave the folder', async () => {
    const store = fakeStore({
      artists: [{ id: 'a', name: 'Radiohead', artistMbid: null }],
      albums: [seeded('b', 'a', { title: tagged.album }), seeded('c', 'a', { title: 'Kid A' })],
      tracks: [
        { id: 't1', albumId: 'c', libraryFileId: 'sub', filePath: null },
        { id: 't2', albumId: 'b', libraryFileId: 'known', filePath: null },
      ],
      // The subfolder's album is not this folder's; a disc folder's would be.
      files: new Map([
        ['sub', `${folder}/Extras/1.mp3`],
        ['known', `${folder}/CD1/1.mp3`],
      ]),
    });
    const outcome = await createMusicIdentifier(depsFor(store))(fileAt(`${folder}/02.mp3`));
    expect(outcome).toEqual({ outcome: 'linked', albumId: 'b', created: false });
  });

  it('read a number like "10 Title" by the other files of the folder', async () => {
    const paths = ['01 Airbag', '09 Climbing', '10 No Surprises', '12 The Tourist', '99 Problems'].map(
      (name) => `${folder}/${name}.mp3`,
    );
    const store = fakeStore({ files: new Map(paths.map((path) => [path, path])) });
    const identify = createMusicIdentifier(depsFor(store));
    for (const path of paths) {
      await identify(fileAt(path));
    }
    expect(store.state.links.map((link) => [link.trackNumber, link.title])).toEqual([
      [1, 'Airbag'],
      [9, 'Climbing'],
      [10, 'No Surprises'],
      [null, null],
      [null, null],
    ]);
  });
});

/** A whole run, as the job does one: those that wait come back at the end, album tags first. */
async function runAll(store: ReturnType<typeof fakeStore>, files: MusicFileEvidence[]) {
  const identify = createMusicIdentifier(depsFor(store));
  const later: Array<{ file: MusicFileEvidence; isAlbumTagged: boolean }> = [];
  for (const file of files) {
    const outcome = await identify(file, { canComeBack: true });
    if (outcome.outcome === 'later') {
      later.push({ file, isAlbumTagged: outcome.isAlbumTagged });
    }
  }
  for (const isAlbumTagged of [true, false]) {
    for (const held of later.filter((entry) => entry.isAlbumTagged === isAlbumTagged)) {
      await identify(held.file);
    }
  }
  return library(store.state);
}

const song = (path: string, track: number, claims: Partial<MusicFileTags>) =>
  fileAt(path, { track, title: path, ...claims });
const ids = (own: Partial<MusicFileTags['musicBrainz']>) => ({
  musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: [], ...own },
});

describe('createMusicIdentifier — the album artist (#714 second review)', () => {
  it('believes a named album artist over the compilation flag', async () => {
    const store = fakeStore();
    const files = ['ABBA', 'Queen'].flatMap((albumArtist) =>
      [1, 2].map((track) =>
        song(`${albumArtist}/Greatest Hits/${albumArtist} ${track}.mp3`, track, {
          album: 'Greatest Hits',
          albumArtist,
          artist: albumArtist,
          compilation: true,
        }),
      ),
    );
    expect(await runAll(store, files)).toEqual({
      'ABBA/Greatest Hits': ['ABBA 1.mp3', 'ABBA 2.mp3'],
      'Queen/Greatest Hits': ['Queen 1.mp3', 'Queen 2.mp3'],
    });
    expect(store.state.links.map((link) => link.trackNumber)).toEqual([1, 2, 1, 2]);
  });

  it('takes the folder’s artist for the album of a track with guests', async () => {
    for (const guests of ['Jay-Z feat. Rihanna', 'Jay-Z ft. Rihanna', 'Jay-Z & Rihanna', 'Jay-Z, Rihanna', 'Jay-Z (feat. Rihanna)']) {
      const store = fakeStore();
      const library = await runAll(store, [
        song('Jay-Z/Hits/1.mp3', 1, { album: 'Hits', artist: guests, ...ids({ artists: ['one-of-them'] }) }),
        song('Jay-Z/Hits/2.mp3', 2, { album: 'Hits', artist: 'Jay-Z', ...ids({ artists: ['jay'] }) }),
      ]);
      expect(library).toEqual({ 'Jay-Z/Hits': ['1.mp3', '2.mp3'] });
      // The id is that of the track that is by the artist alone.
      expect(store.state.artists).toEqual([{ id: 'artist-1', name: 'Jay-Z', artistMbid: 'jay' }]);
    }
  });

  it('leaves a band with "&" and "," in its name whole', async () => {
    const store = fakeStore();
    const files = [1, 2].map((track) =>
      song(`Earth, Wind & Fire/Gratitude/${track}.mp3`, track, {
        album: 'Gratitude',
        artist: track === 1 ? 'Earth, Wind & Fire' : 'Earth, Wind & Fire feat. The Emotions',
      }),
    );
    expect(await runAll(store, files)).toEqual({ 'Earth, Wind & Fire/Gratitude': ['1.mp3', '2.mp3'] });
  });

  const bands = ['Blur', 'Oasis', 'Pulp'];
  const now = (folder: string, album: string, artists = bands) =>
    artists.map((artist, index) =>
      song(`${folder}/${artist}.mp3`, index + 1, { album, artist }),
    );

  it('counts a folder called "Various Artists" as the compilation flag', async () => {
    expect(await runAll(fakeStore(), now('Various Artists/Now 1', 'Now 1'))).toEqual({
      'Various Artists/Now 1': ['Blur.mp3', 'Oasis.mp3', 'Pulp.mp3'],
    });
  });

  it('makes one album of files with one album tag and several artists', async () => {
    const title = "Now That's What I Call Music 2";
    const files = now('Compilations/Now 2', title);
    // One without any tag sorts first, and joins the others all the same.
    const untagged = fileAt('Compilations/Now 2/00 - Intro.mp3');
    expect(await runAll(fakeStore(), [untagged, ...files])).toEqual({
      [`Various Artists/${title}`]: ['Blur.mp3', 'Oasis.mp3', 'Pulp.mp3', '00 - Intro.mp3'],
    });
  });

  it('keeps two albums with one title in one folder apart', async () => {
    const file = (folder: string, artist: string, track: number) =>
      song(`${folder}/${artist} ${track}.mp3`, track, { album: 'Greatest Hits', artist });
    for (const folder of ['Unsorted', 'Unsorted/Greatest Hits']) {
      // Queen's has a track more than ABBA's.
      const files = [file(folder, 'ABBA', 1), file(folder, 'ABBA', 2)].concat(
        [1, 2, 3].map((track) => file(folder, 'Queen', track)),
      );
      expect(await runAll(fakeStore(), files)).toEqual({
        'ABBA/Greatest Hits': ['ABBA 1.mp3', 'ABBA 2.mp3'],
        'Queen/Greatest Hits': ['Queen 1.mp3', 'Queen 2.mp3', 'Queen 3.mp3'],
      });
    }
  });

  const six = ['Blur', 'Oasis', 'Pulp', 'Suede', 'Elastica', 'Supergrass'];
  it.each([
    ['two discs without disc tags', [1, 2, 3, 1, 2, 3]],
    ['one wrong number', [1, 2, 3, 4, 4, 6]],
  ])('keeps a compilation together with %s', async (_, numbers) => {
    const store = fakeStore();
    const files = six.map((artist, index) =>
      song(`Compilations/Britpop/${artist}.mp3`, numbers[index]!, { album: 'Britpop', artist }),
    );
    expect(await runAll(store, files)).toEqual({
      'Various Artists/Britpop': six.map((artist) => `${artist}.mp3`),
    });
    expect(store.state.artists).toHaveLength(1);
  });

  it('keeps two singles with one title in one folder apart', async () => {
    const files = ['Adele', 'Lionel Richie'].map((artist) =>
      song(`Singles/Pop/${artist}.mp3`, 1, { album: 'Hello', artist }),
    );
    expect(await runAll(fakeStore(), files)).toEqual({
      'Adele/Hello': ['Adele.mp3'],
      'Lionel Richie/Hello': ['Lionel Richie.mp3'],
    });
  });

  it('knows one artist with changing guests in a folder of another name', async () => {
    const store = fakeStore();
    const files = ['Jay-Z feat. Rihanna', 'Jay-Z feat. Alicia Keys', 'Jay-Z'].map((artist, index) =>
      song(`Downloads/Hits/${index}.mp3`, index + 1, {
        album: 'Hits',
        artist,
        ...(artist === 'Jay-Z' ? ids({ artists: ['jay'] }) : {}),
      }),
    );
    expect(await runAll(store, files)).toEqual({ 'Jay-Z/Hits': ['0.mp3', '1.mp3', '2.mp3'] });
    expect(store.state.artists[0]?.artistMbid).toBe('jay');
  });

  it('lets the release group decide before the track numbers', async () => {
    const group = (path: string, artist: string, releaseGroup: string, track: number) =>
      song(path, track, { album: 'Hits', artist, ...ids({ releaseGroup }) });
    // Two discs of one release, without a disc number anywhere.
    expect(
      await runAll(fakeStore(), [
        group('X/Y/1.mp3', 'Blur', 'one', 1),
        group('X/Y/2.mp3', 'Oasis', 'one', 1),
      ]),
    ).toEqual({ 'Various Artists/Hits': ['1.mp3', '2.mp3'] });
    expect(
      await runAll(fakeStore(), [
        group('X/Y/1.mp3', 'Blur', 'one', 1),
        group('X/Y/2.mp3', 'Oasis', 'two', 2),
      ]),
    ).toEqual({ 'Blur/Hits': ['1.mp3'], 'Oasis/Hits': ['2.mp3'] });
  });

  it('takes "Beatles, The" and "The Beatles" for one artist', async () => {
    for (const names of [['Beatles, The', 'The Beatles'], ['The Beatles', 'Beatles, The']]) {
      const files = names.map((albumArtist, index) =>
        song(`${index}/x/${index}.mp3`, 1, { album: `Album ${index}`, albumArtist }),
      );
      const store = fakeStore();
      await runAll(store, files);
      expect(store.state.artists.map((artist) => artist.name)).toEqual(['The Beatles']);
    }
    const synced = fakeStore({ artists: [{ id: 'a', name: 'Beatles, The', artistMbid: null }] });
    await runAll(synced, [song('x/y/1.mp3', 1, { album: 'Help!', albumArtist: 'The Beatles' })]);
    expect(synced.state.artists).toHaveLength(1);
  });
});

describe('createMusicIdentifier — discs (#714 second review)', () => {
  const positions = (state: FakeState) =>
    state.links.map((link) => [link.discNumber, link.trackNumber]);

  it('reads the disc at the end of an album tag', async () => {
    for (const folder of ['The Wall', 'Pink Floyd/The Wall']) {
      for (const [one, two] of [
        ['The Wall (Disc 1)', 'The Wall (Disc 2)'],
        ['The Wall [CD 1]', 'The Wall [CD 2]'],
        ['The Wall, Disc 1', 'The Wall, Disc 2'],
      ]) {
        const store = fakeStore();
        const claims = { albumArtist: 'Pink Floyd', title: null };
        const library = await runAll(store, [
          song(`${folder}/Disc 1/1.mp3`, 1, { ...claims, album: one! }),
          song(`${folder}/Disc 2/2.mp3`, 1, { ...claims, album: two! }),
        ]);
        expect(library).toEqual({ 'Pink Floyd/The Wall': ['1.mp3', '2.mp3'] });
        expect(positions(store.state)).toEqual([[1, 1], [2, 1]]);
      }
    }
  });

  it('takes the folder for the disc when the tags name the album', async () => {
    const claims = { album: 'The Wall', albumArtist: 'Pink Floyd', title: null };
    const store = fakeStore();
    const library = await runAll(store, [
      song('The Wall/CD1/1.mp3', 1, claims),
      song('The Wall/CD2/2.mp3', 1, claims),
    ]);
    expect(library).toEqual({ 'Pink Floyd/The Wall': ['1.mp3', '2.mp3'] });
    expect(positions(store.state)).toEqual([[1, 1], [2, 1]]);

    // An album that has the folder's name is not its own disc.
    const named = fakeStore();
    await runAll(named, [song('Someone/CD2/1.mp3', 1, { album: 'CD2', albumArtist: 'Someone' })]);
    expect(positions(named.state)).toEqual([[1, 1]]);
  });
});

describe('createMusicIdentifier — the ids of a synced library (#714 second review)', () => {
  const PATHS = ['Radiohead/Kid A/1.mp3', 'Radiohead/Kid A/2.mp3'];
  const synced = (artist: Partial<FakeState['artists'][number]> = {}, album: Partial<FakeAlbum> = {}) =>
    fakeStore({
      artists: [
        { id: 'a', name: 'Radiohead', artistMbid: null, ...artist },
        { id: 'z', name: 'Other', artistMbid: 'taken' },
      ],
      albums: [
        seeded('b', 'a', { title: 'Kid A', ...album }),
        seeded('y', 'z', { title: 'Other', releaseGroupId: 'taken' }),
      ],
      tracks: PATHS.map((path, index) => ({
        id: `t${index}`,
        albumId: 'b',
        libraryFileId: null,
        filePath: `${ROOT}/${path}`,
      })),
    });
  const files = (releaseGroup: string, artistMbid: string, albumArtist = 'Radiohead') =>
    PATHS.map((path, index) =>
      song(path, index + 1, {
        album: 'Kid A',
        albumArtist,
        ...ids({ releaseGroup, albumArtists: [artistMbid] }),
      }),
    );
  const idsOf = ({ state }: ReturnType<typeof fakeStore>) => [
    state.artists[0]?.artistMbid,
    state.albums[0]?.releaseGroupId,
  ];

  it('fills them in from the tags of the files it takes over', async () => {
    const store = synced();
    await runAll(store, files('kid-a', 'radiohead'));
    expect(idsOf(store)).toEqual(['radiohead', 'kid-a']);
    expect(store.state.tracks.map((track) => track.libraryFileId)).toEqual(PATHS);
  });

  it('keeps those that are there, and takes none that another row has', async () => {
    const complete = synced({ artistMbid: 'old' }, { releaseGroupId: 'old' });
    await runAll(complete, files('kid-a', 'radiohead'));
    expect(idsOf(complete)).toEqual(['old', 'old']);

    const taken = synced();
    await runAll(taken, files('taken', 'taken'));
    expect(idsOf(taken)).toEqual([null, null]);
  });

  it('gives the artist none when the tags name another album artist', async () => {
    const store = synced();
    await runAll(store, files('kid-a', 'thom', 'Thom Yorke'));
    expect(idsOf(store)).toEqual([null, 'kid-a']);
  });
});
