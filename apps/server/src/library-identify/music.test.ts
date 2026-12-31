/**
 * Identifying music files (issue #642) against Postgres. Half of the rules
 * are in SQL — the track row a file owns, the set-when-null MBID backfills, a
 * media server's row adopted by path — so this needs TEST_DATABASE_URL, as in
 * CI. The rules themselves (the step order, the claims merge, the folder
 * memory) are covered unit-for-unit over a fake store in the module's
 * identify.test.ts; this file exercises the store's SQL and the matching,
 * where the issue's acceptance points live: the library fills from tags alone
 * with no provider in the wiring, an album's folder is one album, a compilation
 * goes under Various Artists, and a library synced from a media server ends
 * with the same albums and no duplicates. The stubbed reader hands the rules
 * what a probe would have found; the last section runs the real probe over
 * real generated MP3, FLAC and M4A files, the acceptance criterion's own
 * shape, through the real reader into the real rules.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  createMusicIdentifier,
  createMusicIdentifyStore,
  createMusicImportStore,
  runMusicImport,
  type MusicFileTags,
} from '@mediarr/module-music';
import { createProbe, type ProbeResult } from '../library-details/ffprobe.js';
import { createFileDetailsStore } from '../library-details/store.js';
import type { Logger } from '../lib/logger.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createMusicReader, type MusicReadResult, type ReadMusic } from './music-reader.js';
import { runLibraryIdentify } from './job.js';
import { createLibraryIdentifyStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

/** CI installs ffmpeg; elsewhere the generated-file half skips without it, as #605's does. */
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

const { musicArtists, musicAlbums, musicTracks, libraryFiles, rootFolders } = schema;

const NOW = new Date('2026-12-30T12:00:00Z');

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

describe.skipIf(databaseUrl === undefined)('identifying music files (#642)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let rootFolderId: string;
  const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Pick<Logger, 'info' | 'warn'>;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());
  beforeEach(async () => {
    const { db } = database;
    await db.delete(musicTracks);
    await db.delete(musicAlbums);
    await db.delete(musicArtists);
    await db.delete(libraryFiles);
    await db.delete(rootFolders);
    const [row] = await db
      .insert(rootFolders)
      .values({ moduleId: 'music', path: '/media/music' })
      .returning();
    rootFolderId = row!.id;
  });

  async function add(paths: string[]): Promise<void> {
    await database.db.insert(libraryFiles).values(
      paths.map((path) => ({
        rootFolderId,
        module: 'music' as const,
        path,
        size: 1,
        modifiedAt: new Date(),
        inode: '7',
        device: '1',
      })),
    );
  }

  async function seedArtist(name: string, facts: { artistMbid?: string | null } = {}): Promise<string> {
    const [row] = await database.db
      .insert(musicArtists)
      .values({ name, artistMbid: facts.artistMbid ?? null })
      .returning();
    return row!.id;
  }

  async function seedAlbum(
    artistId: string,
    title: string,
    facts: { year?: number | null; releaseGroupId?: string | null } = {},
  ): Promise<string> {
    const [row] = await database.db
      .insert(musicAlbums)
      .values({
        artistId,
        title,
        year: facts.year ?? null,
        releaseGroupId: facts.releaseGroupId ?? null,
      })
      .returning();
    return row!.id;
  }

  function run(reads: Map<string, MusicReadResult> = new Map(), reader?: ReadMusic) {
    const { db } = database;
    // A fresh identifier per run, the way the worker makes one per job: the
    // per-run folder memory is this run's, and the next run starts clean.
    const musicIdentify = createMusicIdentifier({
      store: createMusicIdentifyStore(db),
      now: () => NOW,
    });
    // The generated-file section hands the run its real reader; the rest
    // stand in for one, keyed by the file's path.
    const readMusic: ReadMusic =
      reader ?? (async (file) => reads.get(file.path) ?? { tags: null });
    return runLibraryIdentify({
      store: createLibraryIdentifyStore(db),
      movieIdentify: () => Promise.reject(new Error('no movies here')),
      tvIdentify: () => Promise.reject(new Error('no tv here')),
      bookIdentify: () => Promise.reject(new Error('no books here')),
      musicIdentify,
      promoteVersions: async () => 0,
      onModuleDone: async () => {},
      readNfo: async () => null,
      readBook: async () => ({ sidecar: null, file: null, fileStatus: 'ok' }),
      readMusic,
      logger,
      signal: new AbortController().signal,
    });
  }

  /**
   * What each file became: `artist/album` plus the album's release-group id —
   * its identity when the tags or the library carry one — or the file's reason
   * when nothing links it.
   */
  async function result(): Promise<Record<string, string>> {
    const { db } = database;
    const files = await db.select().from(libraryFiles);
    const tracks = await db.select().from(musicTracks);
    const albums = await db.select().from(musicAlbums);
    const artists = await db.select().from(musicArtists);
    const albumById = new Map(albums.map((album) => [album.id, album]));
    const artistById = new Map(artists.map((artist) => [artist.id, artist]));
    const trackByFile = new Map(
      tracks
        .filter((track) => track.libraryFileId !== null)
        .map((track) => [track.libraryFileId as string, track]),
    );
    const byPath = (a: { path: string }, b: { path: string }) =>
      Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));
    const out: Record<string, string> = {};
    for (const file of [...files].sort(byPath)) {
      const track = trackByFile.get(file.id);
      out[file.path] =
        track === undefined
          ? (file.reason ?? file.state)
          : (() => {
              const album = albumById.get(track.albumId);
              const artist = album === undefined ? undefined : artistById.get(album.artistId);
              return `${artist?.name}/${album?.title}[${album?.releaseGroupId ?? '-'}]`;
            })();
    }
    return out;
  }

  it('links a file to the tracked album its release-group id names, and creates nothing', async () => {
    const artistId = await seedArtist('Radiohead');
    await seedAlbum(artistId, 'OK Computer', { year: 1997, releaseGroupId: 'grp-okcomputer' });
    await add(['Radiohead/OK Computer (1997)/01 - Airbag.flac']);
    const summary = await run(
      new Map([
        [
          'Radiohead/OK Computer (1997)/01 - Airbag.flac',
          {
            tags: tags({
              album: 'OK Computer',
              albumArtist: 'Radiohead',
              musicBrainz: { releaseGroup: 'grp-okcomputer', release: null, artists: [], albumArtists: [] },
            }),
          },
        ],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 0 });
    expect(await result()).toEqual({
      'Radiohead/OK Computer (1997)/01 - Airbag.flac': 'Radiohead/OK Computer[grp-okcomputer]',
    });
    // The tracked album is the only one: no artist and no album was born here.
    expect(await database.db.select().from(musicArtists)).toHaveLength(1);
    expect(await database.db.select().from(musicAlbums)).toHaveLength(1);
    expect(await database.db.select().from(musicTracks)).toHaveLength(1);
  });

  it('creates the artist and album the tags name, with their MusicBrainz ids', async () => {
    await add(['New Artist/Some Album/01 - Song.flac']);
    const summary = await run(
      new Map([
        [
          'New Artist/Some Album/01 - Song.flac',
          {
            tags: tags({
              album: 'Some Album',
              albumArtist: 'New Artist',
              musicBrainz: { releaseGroup: 'grp-new', release: null, artists: [], albumArtists: ['mbid-new-artist'] },
            }),
          },
        ],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 1 });
    expect(await result()).toEqual({
      'New Artist/Some Album/01 - Song.flac': 'New Artist/Some Album[grp-new]',
    });
    // The ids the tags carry are the rows' identity: the artist is born with
    // its MBID, the album with its release-group id (#642).
    const [artist] = await database.db.select().from(musicArtists);
    expect(artist?.name).toBe('New Artist');
    expect(artist?.artistMbid).toBe('mbid-new-artist');
    const [album] = await database.db.select().from(musicAlbums);
    expect(album?.title).toBe('Some Album');
    expect(album?.releaseGroupId).toBe('grp-new');
  });

  it('fills an album from a folder: its files are one album, each a track', async () => {
    await add(['Radiohead/OK Computer (1997)/01 - Airbag.flac', 'Radiohead/OK Computer (1997)/02 - Creep.flac']);
    const sameAlbum = { tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead' }) };
    const summary = await run(
      new Map([
        ['Radiohead/OK Computer (1997)/01 - Airbag.flac', sameAlbum],
        ['Radiohead/OK Computer (1997)/02 - Creep.flac', sameAlbum],
      ]),
    );
    expect(summary).toMatchObject({ linked: 2, created: 1 });
    expect(await result()).toEqual({
      'Radiohead/OK Computer (1997)/01 - Airbag.flac': 'Radiohead/OK Computer[-]',
      'Radiohead/OK Computer (1997)/02 - Creep.flac': 'Radiohead/OK Computer[-]',
    });
    // One artist, one album, and a track for each file — the folder is one
    // album, never two (#642's album-by-folder rule).
    expect(await database.db.select().from(musicArtists)).toHaveLength(1);
    expect(await database.db.select().from(musicAlbums)).toHaveLength(1);
    expect(await database.db.select().from(musicTracks)).toHaveLength(2);
  });

  it('attributes a compilation to Various Artists', async () => {
    await add(['Various/Hits/01 - Song.flac']);
    const summary = await run(
      new Map([
        ['Various/Hits/01 - Song.flac', { tags: tags({ album: 'Hits', artist: 'Some Track Artist', compilation: true }) }],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 1 });
    expect(await result()).toEqual({ 'Various/Hits/01 - Song.flac': 'Various Artists/Hits[-]' });
    // The compilation goes under Various Artists, not the track's artist.
    const [artist] = await database.db.select().from(musicArtists);
    expect(artist?.name).toBe('Various Artists');
  });

  it('adopts a media server’s row by path, without a duplicate, on every run', async () => {
    const artistId = await seedArtist('Radiohead');
    const albumId = await seedAlbum(artistId, 'OK Computer', { year: 1997 });
    // What a Jellyfin sync leaves: a row named by the absolute path, no file
    // link — the scanner's job is to link the file, not to re-found the album.
    await database.db.insert(musicTracks).values({
      albumId,
      discNumber: 1,
      trackNumber: 1,
      title: 'Airbag',
      filePath: '/media/music/Radiohead/OK Computer (1997)/01 - Airbag.flac',
      libraryFileId: null,
    });
    await add(['Radiohead/OK Computer (1997)/01 - Airbag.flac']);
    const reads = new Map([
      [
        'Radiohead/OK Computer (1997)/01 - Airbag.flac',
        { tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead' }) },
      ],
    ]);
    const first = await run(reads);
    expect(first).toMatchObject({ linked: 1, created: 0 });
    const [file] = await database.db.select().from(libraryFiles);
    const tracks = await database.db.select().from(musicTracks);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.libraryFileId).toBe(file?.id);
    // The sync's artist and album stand; no second row of either was made.
    expect(await database.db.select().from(musicArtists)).toHaveLength(1);
    expect(await database.db.select().from(musicAlbums)).toHaveLength(1);

    // A second run finds the file already identified and changes nothing.
    const second = await run(reads);
    expect(second).toMatchObject({ processed: 0, linked: 0, created: 0 });
    expect(await database.db.select().from(musicArtists)).toHaveLength(1);
    expect(await database.db.select().from(musicAlbums)).toHaveLength(1);
    expect(await database.db.select().from(musicTracks)).toHaveLength(1);
  });

  it('records a file with no album claim as unidentified and the scan goes on', async () => {
    await add(['orphan.flac', 'Radiohead/OK Computer (1997)/01 - Airbag.flac']);
    const summary = await run(
      new Map([
        ['orphan.flac', { tags: null }],
        [
          'Radiohead/OK Computer (1997)/01 - Airbag.flac',
          { tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead' }) },
        ],
      ]),
    );
    expect(summary).toMatchObject({ unidentified: 1, linked: 1 });
    expect(await result()).toEqual({
      'orphan.flac': 'no_clear_match',
      'Radiohead/OK Computer (1997)/01 - Airbag.flac': 'Radiohead/OK Computer[-]',
    });
  });

  it('reports no_clear_match for a file several title-equal albums make ambiguous', async () => {
    const artistId = await seedArtist('Radiohead');
    const albumIdA = await seedAlbum(artistId, 'OK Computer', { year: null });
    const albumIdB = await seedAlbum(artistId, 'OK Computer', { year: null });
    await add(['Radiohead/OK Computer/01 - Airbag.flac']);
    const summary = await run(
      new Map([
        [
          'Radiohead/OK Computer/01 - Airbag.flac',
          { tags: tags({ album: 'OK Computer', albumArtist: 'Radiohead' }) },
        ],
      ]),
    );
    expect(summary).toMatchObject({ unidentified: 1, linked: 0 });
    expect(await result()).toEqual({ 'Radiohead/OK Computer/01 - Airbag.flac': 'no_clear_match' });
    // The tie is recorded with the tracked albums as candidates for #645's
    // person to choose, never created alongside, never a coin flip.
    expect(await database.db.select().from(musicAlbums)).toHaveLength(2);
    const [file] = await database.db.select().from(libraryFiles);
    const candidates = file?.candidates as Array<{ albumId: string }> | null;
    expect(candidates).toHaveLength(2);
    expect(candidates?.map((candidate) => candidate.albumId).sort()).toEqual(
      [albumIdA, albumIdB].sort(),
    );
  });

  it('fills the library from tags alone — no provider in the wiring, at batch scale', async () => {
    // The provider-light promise (#642): a first scan fills the library from
    // the files' own tags and folders and never waits on MusicBrainz — the
    // ids the tags lack follow in the metadata refresh's backfill sweep, not
    // here. Identification's wiring carries no provider at all, so a batch of
    // this shape — two album folders of three tracks, the album-by-folder rule
    // and the batch fill in one — settles entirely from what the files say.
    const paths: string[] = [];
    const reads = new Map<string, MusicReadResult>();
    for (const [artist, album] of [
      ['Radiohead', 'OK Computer'],
      ['Portishead', 'Dummy'],
    ] as const) {
      for (let track = 1; track <= 3; track += 1) {
        const path = `${artist}/${album}/0${track} - Track ${track}.flac`;
        paths.push(path);
        reads.set(path, { tags: tags({ album, albumArtist: artist }) });
      }
    }
    await add(paths);
    const summary = await run(reads);
    expect(summary).toMatchObject({
      processed: 6,
      linked: 6,
      created: 2,
      unidentified: 0,
      waiting: 0,
    });
    expect(await database.db.select().from(musicArtists)).toHaveLength(2);
    expect(await database.db.select().from(musicAlbums)).toHaveLength(2);
    expect(await database.db.select().from(musicTracks)).toHaveLength(6);
  });

  describe('#714 review', () => {
    const FLAC = 'Portishead/Dummy/08 - Roads.flac';
    const MP3 = 'Portishead/Dummy MP3/08 - Roads.mp3';
    const roads = { tags: tags({ album: 'Dummy', albumArtist: 'Portishead', title: 'Roads', track: 8 }) };
    const copies = new Map([[FLAC, roads], [MP3, roads]]);
    const linkedPaths = async () => {
      const rows = await database.db
        .select({ path: libraryFiles.path })
        .from(musicTracks)
        .innerJoin(libraryFiles, eq(libraryFiles.id, musicTracks.libraryFileId));
      return rows.map((row) => row.path).sort();
    };

    it('keeps the better of two copies, and falls back on the other when it is gone', async () => {
      // The MP3 comes first, and gives its place up.
      await add([FLAC, MP3]);
      expect(await run(copies)).toMatchObject({ linked: 2, created: 1 });
      expect(await linkedPaths()).toEqual([FLAC]);
      // From then on it is a version, run after run.
      for (let again = 0; again < 2; again += 1) {
        expect(await run(copies)).toMatchObject({ processed: 1, versions: 1 });
      }
      expect(await linkedPaths()).toEqual([FLAC]);

      await database.db
        .update(libraryFiles)
        .set({ goneAt: new Date() })
        .where(eq(libraryFiles.path, FLAC));
      expect(await run(copies)).toMatchObject({ processed: 1, linked: 1 });
      expect(await linkedPaths()).toEqual([MP3]);
      expect(await database.db.select().from(musicAlbums)).toHaveLength(1);
    });

    it('keeps an untagged file with its folder, in this run and the next', async () => {
      const folder = 'Radiohead/OK Computer';
      const tagged = { tags: tags({ album: 'OKNOTOK', albumArtist: 'Radiohead' }) };
      const reads = new Map([[`${folder}/02 - b.mp3`, tagged]]);
      await add([`${folder}/01 - a.mp3`, `${folder}/02 - b.mp3`]);
      expect(await run(reads)).toMatchObject({ processed: 2, linked: 2, created: 1 });
      await add([`${folder}/CD2/01 - c.mp3`, `${folder}/10 d.mp3`, `${folder}/11 e.mp3`]);
      expect(await run(reads)).toMatchObject({ processed: 3, linked: 3, created: 0 });
      const rows = await database.db.select().from(musicTracks);
      expect(rows.map((row) => [row.discNumber, row.trackNumber, row.title]).sort()).toEqual([
        [1, 1, 'a'],
        [1, 10, 'd'],
        [1, 11, 'e'],
        [1, 2, 'b'],
        [2, 1, 'c'],
      ]);
    });

    it('leaves no album behind when the file goes away meanwhile', async () => {
      await add(['New/Album/01 - a.mp3']);
      await run(new Map(), async () => {
        await database.db.delete(libraryFiles);
        return { tags: tags({ album: 'Album', albumArtist: 'New' }) };
      });
      expect(await database.db.select().from(musicAlbums)).toEqual([]);
      expect(await database.db.select().from(musicArtists)).toEqual([]);
    });

    it('finds an artist by a name that is spelled another way', async () => {
      await seedArtist("Guns N' Roses");
      await seedArtist('Nirvana', { artistMbid: 'us' });
      const store = createMusicIdentifyStore(database.db);
      expect(await store.findArtistByName('Guns N’ Roses', null)).toMatchObject({
        name: "Guns N' Roses",
      });
      expect(await store.findArtistByName('Nirvana', 'uk')).toBeNull();
      expect(await store.findArtistByName('!!!', null)).toBeNull();
    });

    it('keeps one album when a media server syncs the files afterwards', async () => {
      const { db } = database;
      const folder = 'Radiohead/OK Computer (1997)';
      const claims = tags({ album: 'OK Computer OKNOTOK', albumArtist: 'Radiohead' });
      const files = [`${folder}/a.flac`, `${folder}/b.flac`];
      await add(files);
      await run(new Map(files.map((path) => [path, { tags: claims }])));

      const [server] = await db
        .insert(schema.mediaServers)
        .values({ type: 'jellyfin', name: 'server', url: 'http://server.test' })
        .returning();
      const [libraryRow] = await db
        .insert(schema.mediaLibraries)
        .values({
          mediaServerId: server!.id,
          externalId: 'lib',
          name: 'Music',
          contentType: 'music',
          moduleId: 'music',
          path: '/data/tunes',
        })
        .returning();
      try {
        // The server sees the folder under another mount, and knows a number.
        await db.insert(schema.mediaItems).values(
          files.map((path, index) => ({
            mediaLibraryId: libraryRow!.id,
            externalId: path,
            contentType: 'audio',
            title: `Song ${index + 1}`,
            details: { filePath: `/data/tunes/${path}`, episodeNumber: index + 1 },
          })),
        );
        for (let again = 0; again < 2; again += 1) {
          expect(await runMusicImport(createMusicImportStore(db))).toMatchObject({
            albumsCreated: 0,
            artistsCreated: 0,
            tracksWritten: 2,
          });
        }
        expect(await db.select().from(musicAlbums)).toHaveLength(1);
        const rows = await db.select().from(musicTracks);
        expect(rows.map((row) => [row.trackNumber, row.title]).sort()).toEqual([
          [1, 'Song 1'],
          [2, 'Song 2'],
        ]);
        expect(rows.every((row) => row.mediaItemId !== null && row.libraryFileId !== null)).toBe(true);
      } finally {
        await db.delete(schema.mediaServers).where(eq(schema.mediaServers.id, server!.id));
      }
    });

    it('corrects an artist id, unless another artist has it', async () => {
      const id = await seedArtist('Radiohead', { artistMbid: 'wrong' });
      await seedArtist('Portishead', { artistMbid: 'taken' });
      const store = createMusicImportStore(database.db);
      expect(await store.replaceArtistMbid(id, 'taken')).toBe(false);
      expect(await store.replaceArtistMbid(id, 'right')).toBe(true);
    });
  });

  describe('#714 second review', () => {
    const track = (path: string, number: number, claims: Partial<MusicFileTags>) =>
      [path, { tags: tags({ track: number, title: path, ...claims }) }] as const;
    const scan = async (...files: Array<ReturnType<typeof track>>) => {
      await add(files.map(([path]) => path));
      await run(new Map(files));
      return result();
    };
    const ids = (releaseGroup: string, artist: string) => ({
      musicBrainz: { releaseGroup, release: null, artists: [], albumArtists: [artist] },
    });

    it('files every example under the right artist and album', async () => {
      const hits = (artist: string, number: number) =>
        track(`${artist}/Greatest Hits/${number}.mp3`, number, {
          album: 'Greatest Hits',
          albumArtist: artist,
          compilation: true,
        });
      const now2 = "Now That's What I Call Music 2";
      const bands = ['Blur', 'Oasis', 'Pulp'];
      expect(
        await scan(
          hits('ABBA', 1),
          hits('Queen', 1),
          hits('Queen', 2),
          track('Jay-Z/Hits/1.mp3', 1, { album: 'Hits', artist: 'Jay-Z feat. Rihanna' }),
          track('Jay-Z/Hits/2.mp3', 2, { album: 'Hits', artist: 'Jay-Z' }),
          ...bands.map((artist, index) =>
            track(`Various Artists/Now 1/${artist}.mp3`, index + 1, { album: 'Now 1', artist }),
          ),
          ...bands.map((artist, index) =>
            track(`Compilations/Now 2/${artist}.mp3`, index + 1, { album: now2, artist }),
          ),
          ...[1, 2].map((disc) =>
            track(`The Wall/Disc ${disc}/1.mp3`, 1, {
              album: `The Wall (Disc ${disc})`,
              albumArtist: 'Pink Floyd',
            }),
          ),
        ),
      ).toEqual({
        'ABBA/Greatest Hits/1.mp3': 'ABBA/Greatest Hits[-]',
        'Queen/Greatest Hits/1.mp3': 'Queen/Greatest Hits[-]',
        'Queen/Greatest Hits/2.mp3': 'Queen/Greatest Hits[-]',
        'Jay-Z/Hits/1.mp3': 'Jay-Z/Hits[-]',
        'Jay-Z/Hits/2.mp3': 'Jay-Z/Hits[-]',
        ...Object.fromEntries(
          bands.flatMap((artist) => [
            [`Various Artists/Now 1/${artist}.mp3`, 'Various Artists/Now 1[-]'],
            [`Compilations/Now 2/${artist}.mp3`, `Various Artists/${now2}[-]`],
          ]),
        ),
        'The Wall/Disc 1/1.mp3': 'Pink Floyd/The Wall[-]',
        'The Wall/Disc 2/1.mp3': 'Pink Floyd/The Wall[-]',
      });
      // Nobody lost a number, and the Wall has two discs.
      const rows = await database.db.select().from(musicTracks);
      expect(rows.every((row) => row.trackNumber !== null)).toBe(true);
      expect(rows.filter((row) => row.discNumber === 2)).toHaveLength(1);
      expect(await database.db.select().from(musicAlbums)).toHaveLength(6);
    });

    it('gives a synced library the ids in its tags, for files with the same paths', async () => {
      const artistId = await seedArtist('Radiohead');
      const albumId = await seedAlbum(artistId, 'Kid A');
      const paths = Array.from({ length: 12 }, (_, index) => `Radiohead/Kid A/${index + 1}.mp3`);
      await database.db.insert(musicTracks).values(
        paths.map((path, index) => ({
          albumId,
          discNumber: 1,
          trackNumber: index + 1,
          title: path,
          filePath: `/media/music/${path}`,
        })),
      );
      await scan(
        ...paths.map((path, index) =>
          track(path, index + 1, {
            album: 'Kid A',
            albumArtist: 'Radiohead',
            ...ids('grp-kid-a', 'mbid-radiohead'),
          }),
        ),
      );
      const [artist] = await database.db.select().from(musicArtists);
      expect(artist?.artistMbid).toBe('mbid-radiohead');
      const [album] = await database.db.select().from(musicAlbums);
      expect(album?.releaseGroupId).toBe('grp-kid-a');
      expect(await database.db.select().from(musicTracks)).toHaveLength(12);
    });

    it('finds "The Beatles" under "Beatles, The"', async () => {
      await seedArtist('Beatles, The');
      await scan(track('x/Help!/1.mp3', 1, { album: 'Help!', albumArtist: 'The Beatles' }));
      expect(await database.db.select().from(musicArtists)).toHaveLength(1);
    });
  });

  /* eslint-disable security/detect-non-literal-fs-filename -- paths inside the throwaway temp directory the generated files live in */
  describe.skipIf(!hasFfmpeg)('real audio files on disk (#642)', () => {
    // The acceptance criterion's own shape: small generated MP3, FLAC and
    // M4A files — ids and none, a compilation, a two-disc album across its
    // disc folders — through the real probe (#605) and the real reader into
    // the real rules over real rows. The probe itself is covered by its own
    // tests; what this section proves is the chain the slice owns, file →
    // tags → library, on files that exist.
    let base: string;
    /** Where each planted file lives on disk, by its library id. */
    const tmpById = new Map<string, string>();

    beforeAll(async () => {
      base = await mkdtemp(join(tmpdir(), 'mediarr-music-identify-'));
    });
    afterAll(async () => {
      await rm(base, { recursive: true, force: true });
      tmpById.clear();
    });

    /** Synthetic MBIDs — the shape the probe's id rule keeps, one per site. */
    function mbid(n: number): string {
      return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
    }

    /** Writes one real audio file and lists it, the way a scanner would find it. */
    async function plant(
      relativePath: string,
      extension: 'mp3' | 'flac' | 'm4a',
      metadata: Record<string, string>,
    ): Promise<void> {
      const absolute = join(base, relativePath);
      await mkdir(dirname(absolute), { recursive: true });
      const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=1'];
      if (extension === 'flac') args.push('-c:a', 'flac');
      // m4a writes its tags as iTunes atoms only with this flag (#605's own test).
      if (extension === 'm4a') args.push('-movflags', 'use_metadata_tags');
      for (const [key, value] of Object.entries(metadata)) {
        args.push('-metadata', `${key}=${value}`);
      }
      args.push(absolute);
      const { status, stderr } = spawnSync('ffmpeg', args);
      if (status !== 0) throw new Error(String(stderr));
      const [row] = await database.db
        .insert(libraryFiles)
        .values({
          rootFolderId,
          module: 'music' as const,
          path: relativePath,
          size: 1,
          modifiedAt: new Date(),
          inode: '7',
          device: '1',
        })
        .returning();
      tmpById.set(row!.id, absolute);
    }

    /** The real probe through the real reader — the file→tags half, for real. */
    function realReader(): ReadMusic {
      const probe = createProbe();
      return createMusicReader({
        store: createFileDetailsStore(database.db),
        fileReader: {
          details: async (fileId: string): Promise<ProbeResult | null> => {
            const absolute = tmpById.get(fileId);
            if (absolute === undefined) return null;
            const handle = await open(absolute);
            try {
              const result = await probe(handle.fd, { background: true });
              if (result === 'stuck') throw new Error('the probe went stuck on a generated file');
              return result;
            } finally {
              await handle.close();
            }
          },
        },
      });
    }

    it('fills the library from real MP3, FLAC and M4A files, ids and all', async () => {
      await plant('Radiohead/OK Computer (1997)/01 - Airbag.mp3', 'mp3', {
        title: 'Airbag',
        artist: 'Radiohead',
        album: 'OK Computer',
        album_artist: 'Radiohead',
        date: '1997',
        track: '1/12',
        disc: '1/2',
        'MusicBrainz Release Group Id': mbid(1),
        'MusicBrainz Album Artist Id': mbid(2),
        // Several artists in one tag: the probe keeps every id, the scan goes on.
        'MusicBrainz Artist Id': `${mbid(3)};${mbid(4)}`,
      });
      await plant('Portishead/Dummy (1994)/01 - TODO.flac', 'flac', {
        title: 'TODO',
        artist: 'Portishead',
        album: 'Dummy',
        album_artist: 'Portishead',
        date: '1994',
        track: '2/12',
        disc: '1/1',
        'MusicBrainz Release Group Id': mbid(5),
        'MusicBrainz Album Artist Id': mbid(6),
      });
      await plant('Massive Attack/Mezzanine (1998)/01 - Angel.m4a', 'm4a', {
        title: 'Angel',
        artist: 'Massive Attack',
        album: 'Mezzanine',
        album_artist: 'Massive Attack',
        date: '1998',
        track: '3/12',
        disc: '1/1',
        'MusicBrainz Release Group Id': mbid(7),
        'MusicBrainz Album Artist Id': mbid(8),
      });
      const summary = await run(new Map(), realReader());
      expect(summary).toMatchObject({ linked: 3, created: 3 });
      expect(await result()).toEqual({
        'Massive Attack/Mezzanine (1998)/01 - Angel.m4a': `Massive Attack/Mezzanine[${mbid(7)}]`,
        'Portishead/Dummy (1994)/01 - TODO.flac': `Portishead/Dummy[${mbid(5)}]`,
        'Radiohead/OK Computer (1997)/01 - Airbag.mp3': `Radiohead/OK Computer[${mbid(1)}]`,
      });
      // The ids the files carry are the rows' identity, and the year and the
      // positions came from the files' own tags.
      const artists = await database.db.select().from(musicArtists);
      expect(artists.map((artist) => artist.artistMbid).sort()).toEqual(
        [mbid(2), mbid(6), mbid(8)].sort(),
      );
      const albums = await database.db.select().from(musicAlbums);
      const albumByTitle = new Map(albums.map((album) => [album.title, album]));
      expect(albumByTitle.get('OK Computer')?.year).toBe(1997);
      expect(albumByTitle.get('Dummy')?.year).toBe(1994);
      expect(albumByTitle.get('Mezzanine')?.year).toBe(1998);
      const tracks = await database.db.select().from(musicTracks);
      const trackByTitle = new Map(tracks.map((track) => [track.title, track]));
      expect(trackByTitle.get('Airbag')?.trackNumber).toBe(1);
      expect(trackByTitle.get('TODO')?.trackNumber).toBe(2);
      expect(trackByTitle.get('Angel')?.trackNumber).toBe(3);
      expect(trackByTitle.get('Airbag')?.discNumber).toBe(1);
    });

    it('links a real file that carries no ids by its names alone', async () => {
      await plant('Radiohead/OK Computer (1997)/01 - Airbag.flac', 'flac', {
        title: 'Airbag',
        artist: 'Radiohead',
        album: 'OK Computer',
        album_artist: 'Radiohead',
        date: '1997',
        track: '1/12',
        disc: '1/2',
      });
      const summary = await run(new Map(), realReader());
      expect(summary).toMatchObject({ linked: 1, created: 1 });
      expect(await result()).toEqual({
        'Radiohead/OK Computer (1997)/01 - Airbag.flac': 'Radiohead/OK Computer[-]',
      });
      // Names alone are enough to link: the rows are born without ids, and
      // the backfill sweep is what gives them one later.
      const [artist] = await database.db.select().from(musicArtists);
      expect(artist?.name).toBe('Radiohead');
      expect(artist?.artistMbid).toBeNull();
      const [album] = await database.db.select().from(musicAlbums);
      expect(album?.title).toBe('OK Computer');
      expect(album?.releaseGroupId).toBeNull();
      expect(album?.year).toBe(1997);
    });

    it('makes a two-disc album one album from real files across its disc folders', async () => {
      const claims = {
        artist: 'Radiohead',
        album: 'OK Computer',
        album_artist: 'Radiohead',
        date: '1997',
      };
      await plant('Radiohead/OK Computer (1997)/Disc 1/01 - Airbag.flac', 'flac', {
        ...claims,
        title: 'Airbag',
        track: '1/12',
        disc: '1/2',
      });
      await plant('Radiohead/OK Computer (1997)/Disc 2/01 - Creep.flac', 'flac', {
        ...claims,
        title: 'Creep',
        track: '1/12',
        disc: '2/2',
      });
      const summary = await run(new Map(), realReader());
      expect(summary).toMatchObject({ linked: 2, created: 1 });
      // One album for the folder — the disc folders are the album's own —
      // and each file's track under the disc its tags say it is on.
      expect(await database.db.select().from(musicAlbums)).toHaveLength(1);
      const tracks = await database.db.select().from(musicTracks);
      expect(
        tracks.map((track) => [track.title, track.discNumber, track.trackNumber]).sort(),
      ).toEqual([
        ['Airbag', 1, 1],
        ['Creep', 2, 1],
      ]);
    });

    it('believes the album artist of real files over the compilation flag', async () => {
      await plant('Soundtrack/Hits 2026/01 - Song.mp3', 'mp3', {
        title: 'Song',
        artist: 'Some Track Artist',
        album: 'Hits',
        album_artist: 'Radiohead',
        date: '2026',
        track: '1/10',
        disc: '1/1',
        compilation: '1',
        'MusicBrainz Release Group Id': mbid(30),
        'MusicBrainz Album Artist Id': mbid(31),
      });
      const summary = await run(new Map(), realReader());
      expect(summary).toMatchObject({ linked: 1, created: 1 });
      // The flag decides only without an album artist (#714 second review).
      expect(await result()).toEqual({
        'Soundtrack/Hits 2026/01 - Song.mp3': `Radiohead/Hits[${mbid(30)}]`,
      });
      const [artist] = await database.db.select().from(musicArtists);
      expect(artist?.name).toBe('Radiohead');
      expect(artist?.artistMbid).toBe(mbid(31));
    });

    it('keeps the scan going with a very long value, an accent and many artist ids', async () => {
      await plant('Nobody/Long/01 - Song.flac', 'flac', {
        title: 'z'.repeat(600),
        artist: 'Björk',
        album: 'Long',
        album_artist: 'Björk',
        date: '2020',
        track: '1/1',
        disc: '1/1',
        'MusicBrainz Artist Id': `${mbid(40)};${mbid(41)};${mbid(42)}`,
      });
      const summary = await run(new Map(), realReader());
      expect(summary).toMatchObject({ linked: 1, created: 1, unidentified: 0 });
      // The probe caps a value at 500 characters; the library stores what it
      // got — accents and all — and the scan goes on past the file.
      const [track] = await database.db.select().from(musicTracks);
      expect(track?.title).toHaveLength(500);
      const [artist] = await database.db.select().from(musicArtists);
      expect(artist?.name).toBe('Björk');
    });
  });
  /* eslint-enable security/detect-non-literal-fs-filename */
});
