/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { and, eq as sqlEq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { createBooksLibraryStore } from '@mediarr/module-books';
import { createMovieLibraryStore, toMovieGridItemDto } from '@mediarr/module-movies';
import { createMusicLibraryStore, toMusicArtistDto } from '@mediarr/module-music';
import { createTvSeriesStore, toSeriesListItemDto } from '@mediarr/module-tv';
import { buildZip, enc } from '../library-identify/test-book-files.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import {
  createMediaFileAccess,
  MediaFileError,
  type MediaFileAccess,
  type MediaFileErrorCode,
} from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createTitleStore } from '../titles/store.js';
import { createArtworkCache } from './cache.js';
import { runArtwork } from './job.js';
import { CoverProviderError, type CoverProvider } from './provider.js';
import { artworkRoutes } from './routes.js';
import { createArtworkStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const run = promisify(execFile);
const ffmpeg = (...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args]);

const {
  artwork,
  audiobookAuthors,
  audiobooks,
  bookAuthors,
  bookBooks,
  bookEditions,
  libraryFiles,
  movies,
  musicAlbums,
} = schema;
const {
  audiobookFiles,
  musicArtists,
  musicTracks,
  rootFolders,
  tvEpisodes,
  tvSeasons,
  tvSeries,
} = schema;

describe.skipIf(databaseUrl === undefined || !hasFfmpeg)('covers kept by Mediarr (#644)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let base: string;
  /** Pictures and songs to copy, made once. */
  let samples: string;
  let media: string;
  let cacheFolder: string;
  let now: Date;
  const cover = vi.fn<CoverProvider['cover']>();

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    samples = await mkdtemp(join(tmpdir(), 'mediarr-artwork-samples-'));
    const make = (name: string, color: string, size: string) =>
      ffmpeg(
        '-f',
        'lavfi',
        '-i',
        `color=${color}:size=${size}`,
        '-frames:v',
        '1',
        join(samples, name),
      );
    await Promise.all([
      make('red.jpg', 'red', '900x900'),
      make('green.png', 'green', '900x900'),
      make('blue.jpg', 'blue', '300x300'),
      make('wide.jpg', 'red', '1920x1080'),
      make('huge.png', 'red', '9000x9000'),
      ffmpeg('-f', 'lavfi', '-i', 'sine=d=1', join(samples, 'plain.mp3')),
    ]);
    await ffmpeg(
      ...['-f', 'lavfi', '-i', 'sine=d=1', '-i', join(samples, 'blue.jpg')],
      ...['-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic'],
      join(samples, 'covered.mp3'),
    );
  }, 60_000);
  afterAll(async () => {
    await database?.close();
    if (samples) await rm(samples, { recursive: true, force: true });
  });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'mediarr-artwork-'));
    media = join(base, 'media');
    cacheFolder = join(base, 'cache');
    now = new Date('2026-12-31T12:00:00Z');
    cover.mockReset().mockResolvedValue(null);
  });
  afterEach(async () => {
    for (const table of [
      artwork,
      audiobooks,
      audiobookAuthors,
      tvSeries,
      movies,
      musicArtists,
      bookAuthors,
      rootFolders,
    ]) {
      await db.delete(table);
    }
    await rm(base, { recursive: true, force: true });
  });

  const later = (hours: number) => void (now = new Date(now.getTime() + hours * 3_600_000));

  const sample = async (name: string, to: string) => {
    await mkdir(dirname(join(media, to)), { recursive: true });
    await cp(join(samples, name), join(media, to));
  };

  async function addFile(module: 'music' | 'books' | 'movies' | 'tv' | 'audiobooks', path: string) {
    const rootPath = join(media, module);
    let [root] = await db.select().from(rootFolders).where(eqPath(rootPath));
    root ??= (
      await db.insert(rootFolders).values({ moduleId: module, path: rootPath }).returning()
    )[0];
    const { size, mtime, ino, dev } = await stat(join(rootPath, path));
    const [file] = await db
      .insert(libraryFiles)
      .values({
        ...{ rootFolderId: root!.id, module, path, size, modifiedAt: mtime },
        ...{ inode: String(ino), device: String(dev), state: 'identified' },
      })
      .returning();
    return file!.id;
  }
  const eqPath = (path: string) => sqlEq(rootFolders.path, path);

  async function addArtist(name = 'Abba') {
    const [artist] = await db.insert(musicArtists).values({ name }).returning();
    return artist!.id;
  }
  async function addAlbum(artistId: string, title: string, tracks: string[], year = 1976) {
    const [album] = await db
      .insert(musicAlbums)
      .values({ artistId, title, year, releaseGroupId: randomUUID() })
      .returning();
    for (const [index, path] of tracks.entries()) {
      const libraryFileId = await addFile('music', path);
      await db.insert(musicTracks).values({
        albumId: album!.id,
        trackNumber: index + 1,
        libraryFileId,
      });
    }
    return album!.id;
  }

  /** One audiobook of the module's root folder, with its audio files (#410). */
  async function addAudiobook(folder: string, asin: string | null, files: readonly string[]) {
    const [book] = await db.insert(audiobooks).values({ title: folder, asin }).returning();
    for (const path of files) {
      const libraryFileId = await addFile('audiobooks', path);
      await db.insert(audiobookFiles).values({ bookId: book!.id, libraryFileId, role: 'audio' });
    }
    return book!.id;
  }

  /** An author row: no files of its own, and no provider key until #409 (#410). */
  async function addAudiobookAuthor(name: string) {
    const [author] = await db.insert(audiobookAuthors).values({ name }).returning();
    return author!.id;
  }

  const store = () => createArtworkStore(db);
  const disk = () =>
    createMediaFileAccess({
      rootFolderStore: createRootFolderStore(db),
      gate: createFsGate(),
    });
  /** The disk, where everything with `part` in its path fails. */
  function failingAt(part: string, code: MediaFileErrorCode): MediaFileAccess {
    const access = disk();
    const check = (path: string) => {
      if (path.includes(part)) throw new MediaFileError(code);
      return path;
    };
    return {
      ...access,
      open: async (path) => access.open(check(path)),
      filesIn: async (path) => access.filesIn(check(path)),
    };
  }
  const look = (isNextWaiting?: () => boolean, access = disk()) =>
    runArtwork({
      store: store(),
      cache: createArtworkCache(cacheFolder),
      access,
      provider: { cover },
      logger: { info: () => undefined, warn: () => undefined },
      signal: new AbortController().signal,
      ...(isNextWaiting && { isNextWaiting }),
      now: () => now,
    });
  const rowOf = async (titleId: string, type = 'cover') =>
    (await store().rows()).find((row) => row.titleId === titleId && row.type === type);
  const lost = vi.fn(async () => undefined);
  /** One request to a server of its own. */
  async function get(path: string, status: number) {
    const app = express().use(
      '/api/v1/artwork',
      artworkRoutes({
        store: store(),
        cache: createArtworkCache(cacheFolder),
        onLost: lost,
      }),
    );
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      const answer = await fetch(`http://127.0.0.1:${String(port)}${path}`);
      const body = Buffer.from(await answer.arrayBuffer());
      expect(answer.status, path).toBe(status);
      return { headers: answer.headers, body };
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }

  it('takes the picture in the folder, then the one in the file, then the provider', async () => {
    const artist = await addArtist();
    await sample('covered.mp3', 'music/Abba/One/1.mp3');
    await sample('red.jpg', 'music/Abba/One/Cover.JPG');
    await sample('covered.mp3', 'music/Abba/Two/1.mp3');
    await sample('plain.mp3', 'music/Abba/Three/1.mp3');
    const one = await addAlbum(artist, 'One', ['Abba/One/1.mp3']);
    const two = await addAlbum(artist, 'Two', ['Abba/Two/1.mp3']);
    const three = await addAlbum(artist, 'Three', ['Abba/Three/1.mp3']);
    const wanted = await addAlbum(artist, 'Wanted', []);
    cover.mockResolvedValue(await readFile(join(samples, 'green.png')));

    expect(await look()).toMatchObject({ found: 4, skipped: 0 });
    const sources = await Promise.all(
      [one, two, three, wanted].map(async (id) => (await rowOf(id))?.source),
    );
    expect(sources).toEqual(['folder', 'file', 'provider', 'provider']);
    expect(cover).toHaveBeenCalledTimes(2);

    // Nothing changed: nobody is asked, and nothing is made again.
    later(24);
    expect(await look()).toEqual({ found: 0, skipped: 0, removed: 0 });
    expect(cover).toHaveBeenCalledTimes(2);

    // Someone puts a picture next to the files of an album with another one.
    await sample('red.jpg', 'music/Abba/Three/folder.jpg');
    later(24);
    expect(await look()).toMatchObject({ found: 1, removed: 1 });
    expect((await rowOf(three))?.source).toBe('folder');

    // And takes it away again.
    await rm(join(media, 'music/Abba/Three/folder.jpg'));
    later(24);
    await look();
    expect((await rowOf(three))?.source).toBe('provider');
  });

  it('refuses what is no picture, what is huge and SVG, by content', async () => {
    const artist = await addArtist();
    const bad: Record<string, string> = {
      Text: 'not a picture',
      Svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    };
    const ids: string[] = [];
    for (const [title, content] of Object.entries(bad)) {
      await sample('plain.mp3', `music/Abba/${title}/1.mp3`);
      await writeFile(join(media, `music/Abba/${title}/cover.jpg`), content);
      ids.push(await addAlbum(artist, title, [`Abba/${title}/1.mp3`]));
    }
    await sample('plain.mp3', 'music/Abba/Huge/1.mp3');
    await sample('huge.png', 'music/Abba/Huge/cover.png');
    ids.push(await addAlbum(artist, 'Huge', ['Abba/Huge/1.mp3']));
    cover.mockResolvedValue(Buffer.from(bad.Svg!));

    expect(await look()).toMatchObject({ found: 0 });
    for (const id of ids) expect(await rowOf(id)).toMatchObject({ version: null });
  });

  it('serves its own JPEG, to a width it has, and starts over when the cache is lost', async () => {
    const artist = await addArtist();
    await sample('plain.mp3', 'music/Abba/One/1.mp3');
    await sample('green.png', 'music/Abba/One/cover.png');
    const album = await addAlbum(artist, 'One', ['Abba/One/1.mp3']);
    await look();

    const [artistRow] = (await createTitleStore(db).artists([artist])).map(({ title }) => title);
    const [albumRow] = (await createTitleStore(db).albums([album])).map(({ title }) => title);
    const url = albumRow!.artworkUrl!;
    expect(url.replace(/[0-9a-f]{16}$/, 'version')).toBe(
      `/api/v1/artwork/album/${album}/cover?width=600&v=version`,
    );
    // An artist without a picture has the cover of an album.
    expect(artistRow!.artworkUrl).toBe(url);
    const listed = await createMusicLibraryStore(db).listArtists();
    expect(listed.map((row) => toMusicArtistDto(row).artworkUrl)).toEqual([url]);

    const answer = await get(url, 200);
    expect(answer.headers.get('content-type')).toBe('image/jpeg');
    expect(answer.headers.get('cache-control')).toContain('immutable');
    expect([...answer.body.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const path = `/api/v1/artwork/album/${album}/cover`;
    await get(`${path}?width=601`, 400);
    await get(`/api/v1/artwork/album/..%2f..%2fx/cover`, 400);
    expect(
      (await get(`/api/v1/artwork/album/${randomUUID()}/cover`, 404)).body.toString(),
    ).toContain('no_artwork');
    expect(lost).not.toHaveBeenCalled();

    await rm(cacheFolder, { recursive: true });
    const gone = await get(url, 404);
    expect(gone.headers.get('cache-control')).toBe('no-store');
    expect(lost).toHaveBeenCalledOnce();
    await look();
    await get(url, 200);
  });

  it('keeps a picture while its disk is away, and does not ask the provider instead', async () => {
    const artist = await addArtist();
    await sample('plain.mp3', 'music/Abba/One/1.mp3');
    await sample('red.jpg', 'music/Abba/One/cover.jpg');
    const album = await addAlbum(artist, 'One', ['Abba/One/1.mp3']);
    await look();
    const before = await rowOf(album);

    await rename(join(media, 'music'), join(media, 'away'));
    later(24);
    // The album and the artist.
    expect(await look()).toMatchObject({ skipped: 2 });
    expect(await rowOf(album)).toEqual(before);
    expect(cover).not.toHaveBeenCalled();
  });

  it('skips only the album whose file cannot be read, not its whole disk', async () => {
    const artist = await addArtist();
    const ids: string[] = [];
    for (const title of ['Bad', 'Good', 'Last']) {
      await sample('plain.mp3', `music/Abba/${title}/1.mp3`);
      await sample('red.jpg', `music/Abba/${title}/cover.jpg`);
      ids.push(await addAlbum(artist, title, [`Abba/${title}/1.mp3`]));
    }
    expect(await look(undefined, failingAt('Bad/cover.jpg', 'file_io_error'))).toMatchObject({
      found: 2,
      skipped: 1,
    });
    // It can be asked for: the disk is there.
    expect(cover).toHaveBeenCalledOnce();

    await look();
    for (const id of ids) expect((await rowOf(id))?.source).toBe('folder');
  });

  it('asks the provider for an album whose folder can never be listed', async () => {
    const artist = await addArtist();
    for (const title of ['Bad', 'Good']) await sample('plain.mp3', `music/Abba/${title}/1.mp3`);
    await sample('red.jpg', 'music/Abba/Good/cover.jpg');
    const bad = await addAlbum(artist, 'Bad', ['Abba/Bad/1.mp3']);
    cover.mockResolvedValue(await readFile(join(samples, 'green.png')));

    // Nothing on the disk answers: it may be away, and have a cover.
    await look(undefined, failingAt('Abba', 'file_not_found'));
    expect(cover).not.toHaveBeenCalled();

    await addAlbum(artist, 'Good', ['Abba/Good/1.mp3']);
    await look(undefined, failingAt('Bad', 'file_not_found'));
    expect(cover).toHaveBeenCalledOnce();
    expect((await rowOf(bad))?.source).toBe('provider');
  });

  it('looks into a file again after ffmpeg was killed', async () => {
    const artist = await addArtist();
    await sample('covered.mp3', 'music/Abba/One/1.mp3');
    const album = await addAlbum(artist, 'One', ['Abba/One/1.mp3']);
    const tools = join(base, 'tools');
    await mkdir(tools);
    await writeFile(join(tools, 'ffmpeg'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${tools}:${process.env.PATH ?? ''}`);
    try {
      expect(await look()).toMatchObject({ found: 0, skipped: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
    await look();
    expect((await rowOf(album))?.source).toBe('file');
  });

  it('forgets a picture that is lost while its disk is away', async () => {
    const artist = await addArtist();
    await sample('plain.mp3', 'music/Abba/One/1.mp3');
    await sample('red.jpg', 'music/Abba/One/cover.jpg');
    const album = await addAlbum(artist, 'One', ['Abba/One/1.mp3']);
    await look();
    await rm(cacheFolder, { recursive: true });
    await look(undefined, failingAt('Abba', 'folder_unresponsive'));
    expect(await rowOf(album)).toMatchObject({ version: null });
    expect(cover).not.toHaveBeenCalled();
    await look();
    expect((await rowOf(album))?.source).toBe('folder');
  });

  it('does not let a few titles that always fail hold up the others', async () => {
    const artist = await addArtist();
    const ids: string[] = [];
    for (const title of ['1', '2', '3', '4', '5']) ids.push(await addAlbum(artist, title, []));
    const groups = await db.select().from(musicAlbums);
    const failing = new Set(
      groups.filter(({ title }) => Number(title) <= 3).map(({ releaseGroupId }) => releaseGroupId),
    );
    const green = await readFile(join(samples, 'green.png'));
    cover.mockImplementation(async (request) => {
      if (request.from === 'coverartarchive' && failing.has(request.releaseGroupId)) {
        throw new CoverProviderError('bad_answer');
      }
      return green;
    });
    await look();
    later(6);
    await look();
    for (const id of ids.slice(3)) expect((await rowOf(id))?.source).toBe('provider');
    expect((await rowOf(ids[0]!))?.providerFailedAt).not.toBeNull();
  });

  it('keeps a cover of the same book when a later answer has none', async () => {
    const [author] = await db.insert(bookAuthors).values({ name: 'Herbert' }).returning();
    const [book] = await db
      .insert(bookBooks)
      .values({ authorId: author!.id, title: 'Dune', workKey: 'OL1W' })
      .returning();
    const addEdition = (isbn13: string) =>
      db.insert(bookEditions).values({ bookId: book!.id, isbn13 });
    await addEdition('9780140328721');
    cover.mockResolvedValue(await readFile(join(samples, 'green.png')));
    await look();
    const { version } = (await rowOf(book!.id))!;
    expect(version).not.toBeNull();

    cover.mockResolvedValue(null);
    await addEdition('9780140328722');
    await look();
    expect(cover).toHaveBeenCalledTimes(2);
    expect(await rowOf(book!.id)).toMatchObject({ source: 'provider', version });

    // Another work: that was not its cover.
    await db.update(bookBooks).set({ workKey: 'OL2W' });
    await look();
    expect(await rowOf(book!.id)).toMatchObject({ source: null, version: null });
  });

  it('asks again soon after a failure, and only much later after a no', async () => {
    const artist = await addArtist();
    for (const title of ['1', '2', '3', '4', '5']) await addAlbum(artist, title, []);
    cover.mockRejectedValue(new CoverProviderError('unreachable'));
    await look();
    expect(cover).toHaveBeenCalledTimes(3);

    cover.mockReset().mockResolvedValue(null);
    await look();
    expect(cover).toHaveBeenCalledTimes(5);
    later(24);
    await look();
    expect(cover).toHaveBeenCalledTimes(5);
    later(31 * 24);
    await look();
    expect(cover).toHaveBeenCalledTimes(10);
  });

  it('leaves the providers when new files wait, and goes on there in the next run', async () => {
    const artist = await addArtist();
    for (const title of ['1', '2', '3']) await addAlbum(artist, title, []);
    await look(() => cover.mock.calls.length === 1);
    expect(cover).toHaveBeenCalledTimes(1);
    await look();
    expect(cover).toHaveBeenCalledTimes(3);
  });

  it('finds the cover inside an EPUB', async () => {
    const [author] = await db.insert(bookAuthors).values({ name: 'Herbert' }).returning();
    const [book] = await db
      .insert(bookBooks)
      .values({ authorId: author!.id, title: 'Dune' })
      .returning();
    await mkdir(join(media, 'books/Herbert'), { recursive: true });
    await writeFile(
      join(media, 'books/Herbert/Dune.epub'),
      buildZip([
        {
          name: 'META-INF/container.xml',
          data: enc(
            '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
          ),
        },
        {
          name: 'OEBPS/content.opf',
          data: enc(
            '<package><metadata><meta name="cover" content="c1"/></metadata><manifest>' +
              '<item id="c1" href="../Images/The%20Cover.jpg" media-type="image/jpeg"/></manifest></package>',
          ),
        },
        {
          name: 'Images/The Cover.jpg',
          data: await readFile(join(samples, 'red.jpg')),
          method: 8,
        },
      ]),
    );
    const libraryFileId = await addFile('books', 'Herbert/Dune.epub');
    await db.insert(bookEditions).values({ bookId: book!.id, libraryFileId, format: 'epub' });
    await look();
    expect(await rowOf(book!.id)).toMatchObject({ source: 'file' });
    const [listed] = await createBooksLibraryStore(db).getBooks();
    expect(listed!.coverUrl).toContain(`/artwork/book/${book!.id}/cover`);
    expect((await createBooksLibraryStore(db).getBookWithEditions(book!.id))!.coverUrl).toBe(
      listed!.coverUrl,
    );
  });

  it('uses the pictures of movies and series only for what TMDB has none of', async () => {
    await sample('plain.mp3', 'movies/Home Video/Home Video.mkv');
    await sample('red.jpg', 'movies/Home Video/poster.jpg');
    await sample('wide.jpg', 'movies/Home Video/Home Video-fanart.jpg');
    await sample('plain.mp3', 'tv/Show/Season 1/S01E01.mkv');
    await sample('wide.jpg', 'tv/Show/fanart.jpg');
    const [movie, known] = await db
      .insert(movies)
      .values([
        {
          title: 'Home Video',
          libraryFileId: await addFile('movies', 'Home Video/Home Video.mkv'),
        },
        {
          title: 'Known',
          posterUrl: 'https://image.tmdb.org/p.jpg',
          backdropPath: '/b.jpg',
        },
      ])
      .returning();
    const [series] = await db.insert(tvSeries).values({ title: 'Show' }).returning();
    const [season] = await db
      .insert(tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    await db.insert(tvEpisodes).values({
      ...{ seasonId: season!.id, episodeNumber: '1' },
      libraryFileId: await addFile('tv', 'Show/Season 1/S01E01.mkv'),
    });
    await look();

    const listed = (await createMovieLibraryStore(db).listMovies()).map(toMovieGridItemDto);
    expect(listed[0]).toMatchObject({
      posterUrl: expect.stringContaining(`/artwork/movie/${movie!.id}/cover?`),
      backdropUrl: expect.stringContaining(`/artwork/movie/${movie!.id}/backdrop?width=780&`),
      backdropUrlLarge: expect.stringContaining('width=1280'),
    });
    expect(listed[1]!.posterUrl).toBe('https://image.tmdb.org/p.jpg');
    expect(await rowOf(known!.id)).toBeUndefined();
    await get(listed[0]!.backdropUrlLarge!, 200);
    const [show] = await createTvSeriesStore(db).listSeries(now);
    expect(toSeriesListItemDto(show!)).toMatchObject({
      posterUrl: null,
      backdropUrl: expect.stringContaining(`/artwork/series/${series!.id}/backdrop?`),
    });

    // TMDB has a poster by now, and the series was removed.
    await db.update(movies).set({ posterUrl: 'https://image.tmdb.org/new.jpg' });
    await db.delete(tvSeries);
    await look();
    expect((await store().rows()).map(({ kind, type }) => `${kind} ${type}`)).toEqual([
      'movie backdrop',
    ]);
    expect(await readdir(join(cacheFolder, 'tv'))).toEqual([]);
    expect(await readdir(join(cacheFolder, 'movies'))).toHaveLength(2);
  });

  it('takes no picture from a folder shared with titles that TMDB has pictures of', async () => {
    const art = { posterUrl: 'https://image.tmdb.org/p.jpg', backdropPath: '/b.jpg' };
    await sample('red.jpg', 'movies/Alien Collection/poster.jpg');
    const ids: string[] = [];
    for (const [title, values] of [
      ['Alien', art],
      ['Aliens', {}],
    ] as const) {
      await sample('plain.mp3', `movies/Alien Collection/${title}.mkv`);
      const libraryFileId = await addFile('movies', `Alien Collection/${title}.mkv`);
      const [movie] = await db
        .insert(movies)
        .values({ title, libraryFileId, ...values })
        .returning();
      ids.push(movie!.id);
    }
    expect(await look()).toMatchObject({ found: 0 });
    expect(await rowOf(ids[0]!)).toBeUndefined();
    expect(await rowOf(ids[1]!)).toMatchObject({ version: null });
  });

  it('takes an audiobook\'s cover from its folder, its audio, or the provider (#410)', async () => {
    await sample('covered.mp3', 'audiobooks/One/1.mp3');
    await sample('red.jpg', 'audiobooks/One/cover.jpg');
    await sample('covered.mp3', 'audiobooks/Two/1.mp3');
    await sample('plain.mp3', 'audiobooks/Three/1.mp3');
    const one = await addAudiobook('One', 'B08G9PH11Z', ['One/1.mp3']);
    const two = await addAudiobook('Two', null, ['Two/1.mp3']);
    const three = await addAudiobook('Three', 'B08G9PH12Z', ['Three/1.mp3']);
    cover.mockResolvedValue(await readFile(join(samples, 'green.png')));

    expect(await look()).toMatchObject({ found: 3, skipped: 0 });
    const sources = await Promise.all(
      [one, two, three].map(async (id) => (await rowOf(id))?.source),
    );
    expect(sources).toEqual(['folder', 'file', 'provider']);
    // The cover rides the audiobook kind of the artwork route (#644).
    await get(`/api/v1/artwork/audiobook/${one}/cover`, 200);
  });

  it('asks the provider for an audiobook\'s ASIN, and leaves an author alone (#410)', async () => {
    const book = await addAudiobook('Ask', 'B08G9PH11Z', []);
    const author = await addAudiobookAuthor('Some Author');
    cover.mockResolvedValue(await readFile(join(samples, 'green.png')));

    expect(await look()).toMatchObject({ found: 1 });
    expect(cover).toHaveBeenCalledWith(
      { from: 'audnexus', asin: 'B08G9PH11Z' },
      expect.anything(),
    );
    expect((await rowOf(book))?.source).toBe('provider');
    // An author has no files and no request: nothing is asked, nothing saved.
    expect(await rowOf(author)).toBeUndefined();
    await get(`/api/v1/artwork/audiobookAuthor/${author}/cover`, 404);
  });

  it('leaves a cover a person set by hand alone, until the cache loses it (#410)', async () => {
    await sample('covered.mp3', 'audiobooks/One/1.mp3');
    await sample('red.jpg', 'audiobooks/One/cover.jpg');
    const book = await addAudiobook('One', 'B08G9PH11Z', ['One/1.mp3']);
    // The hand set this cover: the row says manual, the cache holds its files.
    const version = '0123456789abcdef';
    const cache = createArtworkCache(cacheFolder);
    await cache.prepare();
    await cache.write(
      { kind: 'audiobook', titleId: book, type: 'cover', version },
      new Map([[600, await readFile(join(samples, 'red.jpg'))]]),
    );
    await db.insert(artwork).values({
      kind: 'audiobook',
      titleId: book,
      type: 'cover',
      source: 'manual',
      sourceKey: 'upload',
      version,
      checkedAt: now,
    });

    // A scan finds a folder cover and the provider an ASIN: the hand keeps it.
    expect(await look()).toMatchObject({ found: 0, skipped: 0 });
    expect(await rowOf(book)).toMatchObject({ source: 'manual', sourceKey: 'upload', version });
    expect(cover).not.toHaveBeenCalled();

    // The cache volume is disposable: with it gone, the automatic ones return.
    await rm(cacheFolder, { recursive: true });
    await look();
    expect(await rowOf(book)).toMatchObject({ source: 'folder' });
  });

  it('does not overwrite a cover a person sets by hand while the run works (#826 review)', async () => {
    const book = await addAudiobook('Hand', 'B08G9PH11Z', []);
    // The hand falls between the run's reading of the table and its saving:
    // while the provider is asked, a person sets the cover by hand. The run
    // has not read that row, so it writes through the guarded upsert — and
    // the guard in the statement leaves the manual row alone.
    cover.mockImplementation(async () => {
      await db.insert(artwork).values({
        kind: 'audiobook',
        titleId: book,
        type: 'cover',
        source: 'manual',
        sourceKey: 'upload',
        version: 'abcdef0123456789',
        checkedAt: now,
      });
      return await readFile(join(samples, 'green.png'));
    });

    await look();
    expect(await rowOf(book)).toMatchObject({
      source: 'manual',
      sourceKey: 'upload',
      version: 'abcdef0123456789',
    });
  });

  it('does not put back a cover removed while the run works (#826 review)', async () => {
    const book = await addAudiobook('Gone', 'B08G9PH11Z', []);
    // The first run asks the provider and gets nothing: the row stays,
    // without a version.
    expect(await look()).toMatchObject({ found: 0 });
    expect((await rowOf(book))?.version).toBeNull();
    // The next run asks again — a month has passed — and while it waits for
    // the provider, a person removes the cover. The run saves the row it read
    // with an update: an update of a row that is gone matches nothing, and
    // the row stays gone.
    later(24 * 31);
    cover.mockImplementation(async () => {
      await db
        .delete(artwork)
        .where(
          and(sqlEq(artwork.kind, 'audiobook'), sqlEq(artwork.titleId, book), sqlEq(artwork.type, 'cover')),
        );
      return await readFile(join(samples, 'green.png'));
    });

    await look();
    expect(await rowOf(book)).toBeUndefined();
  });

  it('does nothing when it cannot write its folder', async () => {
    await addAlbum(await addArtist(), 'One', []);
    await writeFile(cacheFolder, 'a file in the way');
    expect(await look()).toEqual({ found: 0, skipped: 0, removed: 0 });
    expect(await store().rows()).toEqual([]);
    expect(cover).not.toHaveBeenCalled();
  });
});
