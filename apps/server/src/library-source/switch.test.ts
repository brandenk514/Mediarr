import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createBookIdentifyStore,
  createBooksImportStore,
  identifyBookFile,
  runBooksImport,
} from '@mediarr/module-books';
import {
  createMovieImportStore,
  identifyMovieFile,
  movieHasFile,
  promoteSurvivingVersions,
  runMovieImport,
} from '@mediarr/module-movies';
import {
  createMusicIdentifier,
  createMusicIdentifyStore,
  createMusicImportStore,
  missingAlbums,
  runMusicImport,
  type MusicFileTags,
} from '@mediarr/module-music';
import {
  createTvIdentifier,
  createTvIdentifyStore,
  createTvImportStore,
  runTvImport,
  tvEpisodeHasFile,
} from '@mediarr/module-tv';
import type { LibrarySwitchModule, MatchedModule, RootFolderState } from '@mediarr/shared';
import { runLibraryIdentify } from '../library-identify/job.js';
import { parseSeriesIds } from '../library-identify/names.js';
import { createLibraryIdentifyStore } from '../library-identify/store.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createLibrarySourceService, type LibrarySourceService } from './service.js';
import { bootLibrarySource, createLibrarySourceStore } from './settings.js';
import { createWorkGate } from './work-gate.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const {
  bookBooks,
  bookEditions,
  downloadClients,
  downloadGrabs,
  libraryFiles,
  libraryScans,
  mediaItems,
  mediaLibraries,
  mediaRequests,
  mediaServers,
  movies,
  musicAlbums,
  musicArtists,
  musicTracks,
  qualityProfiles,
  rootFolders,
  settings,
  titleProgress,
  tvEpisodes,
  tvSeasons,
  tvSeries,
  users,
} = schema;

const ADDED = new Date('2024-03-04T05:06:07.123Z');
const SCANNED = new Date('2026-12-30T12:00:00Z');

/** The same library as two servers see it: a Plex in Docker, and a Jellyfin on Windows. */
const SERVERS = [
  { type: 'plex', at: (path: string) => `/data/${path}` },
  { type: 'jellyfin', at: (path: string) => `D:\\Media\\${path.replaceAll('/', '\\')}` },
] as const;

/** What a scan by Mediarr finds in its own folders, below /media. */
const FILES: Record<MatchedModule, string[]> = {
  movies: [
    'Heat (1995)/Heat (1995) 1080p.mkv',
    'Up (2009)/Up (2009).mkv',
    // Its name says something else than the server's title.
    'Der Stadtneurotiker (1977)/Der Stadtneurotiker (1977).mkv',
    'New Here (2020)/New Here (2020).mkv',
  ],
  tv: [
    'Lost/Season 01/Lost S01E01.mkv',
    'Lost/Season 01/Lost S01E02-E03.mkv',
    'Haus des Geldes/Season 01/Haus des Geldes S01E01.mkv',
  ],
  music: ['Air/Moon Safari/CD1/01 - One.flac', 'Air/Moon Safari/CD2/01 - Two.flac'],
  books: ['Frank Herbert/Dune/Dune.epub'],
};

const TAGS: MusicFileTags = {
  title: null,
  artist: 'AIR (French Band)',
  album: 'Moon Safari (Deluxe)',
  albumArtist: 'AIR (French Band)',
  date: null,
  originalDate: null,
  track: 1,
  disc: null,
  compilation: false,
  musicBrainz: { releaseGroup: 'group-1', release: null, artists: [], albumArtists: [] },
};

describe.skipIf(databaseUrl === undefined).each(SERVERS)(
  'switching from $type to the media folders (#646)',
  ({ type, at }) => {
    let database: Awaited<ReturnType<typeof openTestDatabase>>;
    let db: MediarrDb;
    let service: LibrarySourceService;
    let userId: string;
    let profileId: string;
    let states: Partial<Record<string, RootFolderState>>;
    const onSwitched = vi.fn(async () => {});

    beforeAll(async () => {
      database = await openTestDatabase(databaseUrl!);
      db = database.db;
    }, 60_000);
    afterAll(() => database?.close());

    beforeEach(async () => {
      for (const table of [
        ...[movies, tvSeries, musicArtists, schema.bookAuthors, mediaServers, rootFolders],
        ...[settings, users, downloadClients, qualityProfiles, schema.librarySwitchRows],
      ]) {
        await db.delete(table);
      }
      onSwitched.mockClear();
      states = {};
      const store = createLibrarySourceStore(db);
      service = createLibrarySourceService({
        db,
        store,
        gate: createWorkGate(50),
        rootFolders: createRootFolderStore(db),
        monitor: {
          check: async (path) => ({ state: states[path] ?? 'writable', checkedAt: SCANNED }),
        },
        scans: createLibraryScanStore(db),
        control: { running: () => null, waiting: async () => new Set() },
        onSwitched,
        now: () => SCANNED,
      });
      await seedServer();
      await bootLibrarySource(db);
      await runImports();
      await seedChoices();
    });

    /** What a sync with the server stores. */
    async function seedServer() {
      const [server] = await db
        .insert(mediaServers)
        .values({ name: 'Server', type, url: 'http://server.test' })
        .returning();
      let count = 0;
      const add = async (
        moduleId: MatchedModule,
        items: { contentType: string; title: string; year?: number; path?: string; details?: object }[],
      ) => {
        const [library] = await db
          .insert(mediaLibraries)
          .values({
            mediaServerId: server!.id,
            externalId: moduleId,
            contentType: moduleId,
            moduleId,
            name: moduleId,
            path: at(moduleId),
          })
          .returning();
        await db.insert(mediaItems).values(
          items.map(({ path, details, ...item }) => ({
            ...item,
            mediaLibraryId: library!.id,
            externalId: String((count += 1)),
            addedAt: ADDED,
            details: { ...details, ...(path && { filePath: at(`${moduleId}/${path}`) }) },
          })),
        );
      };
      await add('movies', [
        { contentType: 'movie', title: 'Heat', year: 1995, path: FILES.movies[0]! },
        { contentType: 'movie', title: 'Up', year: 2009, path: FILES.movies[1]! },
        { contentType: 'movie', title: 'Annie Hall', year: 1977, path: FILES.movies[2]! },
        { contentType: 'movie', title: 'Gone', year: 2001, path: 'Gone (2001)/Gone (2001).mkv' },
      ]);
      const episode = (seriesTitle: string, episodeNumber: number, path: string) => ({
        contentType: 'episode',
        title: `Episode ${episodeNumber}`,
        path,
        details: { seriesTitle, seasonNumber: 1, episodeNumber },
      });
      await add('tv', [
        episode('Lost', 1, FILES.tv[0]!),
        episode('Lost', 2, FILES.tv[1]!),
        episode('Money Heist', 1, FILES.tv[2]!),
      ]);
      await add('music', [
        { contentType: 'musicartist', title: 'Air', path: 'Air' },
        { contentType: 'musicalbum', title: 'Moon Safari', path: 'Air/Moon Safari' },
        ...FILES.music.map((path, disc) => ({
          contentType: 'audio',
          title: path.includes('One') ? 'One' : 'Two',
          path,
          details: { discNumber: disc + 1, trackNumber: 1 },
        })),
      ]);
      await add('books', [{ contentType: 'book', title: 'Dune', path: FILES.books[0]! }]);
    }

    async function runImports() {
      await runMovieImport(createMovieImportStore(db));
      await runTvImport(createTvImportStore(db));
      await runMusicImport(createMusicImportStore(db));
      await runBooksImport(createBooksImportStore(db));
    }

    /** What people did with the library, all of which has to survive. */
    async function seedChoices() {
      const [user] = await db
        .insert(users)
        .values({ username: 'admin', passwordHash: 'x', role: 'admin' })
        .returning();
      userId = user!.id;
      const [profile] = await db
        .insert(qualityProfiles)
        .values({ module: 'movies', name: 'Mine', qualities: [] })
        .returning();
      profileId = profile!.id;
      const [client] = await db
        .insert(downloadClients)
        .values({ name: 'Client', type: 'qbittorrent', url: 'http://client' })
        .returning();
      const heat = await movie('Heat');
      await db
        .update(movies)
        .set({ tmdbId: 949, monitored: false, qualityProfileId: profileId })
        .where(eq(movies.id, heat!.id));
      await db.insert(downloadGrabs).values({
        moduleId: 'movies',
        movieId: heat!.id,
        title: 'Heat.1995',
        downloadUrl: 'magnet:?xt=1',
        clientId: client!.id,
        status: 'imported',
      });
      await db.insert(mediaRequests).values({
        module: 'movies',
        providerId: '949',
        title: 'Heat',
        requestedBy: userId,
        status: 'approved',
        libraryTitleId: heat!.id,
      });
      await db.insert(titleProgress).values({
        userId,
        movieId: heat!.id,
        positionMs: 60_000,
        durationMs: 120_000,
        recordedAt: ADDED,
      });
    }

    const movie = async (title: string) =>
      (await db.select().from(movies).where(eq(movies.title, title)))[0];

    async function addFolder(moduleId: MatchedModule, paths: readonly string[], scan = true) {
      const [folder] = await db
        .insert(rootFolders)
        .values({ moduleId, path: `/media/${moduleId}` })
        .returning();
      if (paths.length > 0) {
        await db.insert(libraryFiles).values(
          paths.map((path, index) => ({
            rootFolderId: folder!.id,
            module: moduleId,
            path,
            size: 1,
            modifiedAt: SCANNED,
            inode: `${moduleId}-${index}`,
            device: '1',
          })),
        );
      }
      if (scan) {
        await db.insert(libraryScans).values({
          rootFolderId: folder!.id,
          status: 'completed',
          startedAt: SCANNED,
          finishedAt: SCANNED,
          completedAt: SCANNED,
        });
      }
      return folder!.id;
    }
    async function addFolders(some: Partial<typeof FILES> = {}) {
      for (const module of ['movies', 'tv', 'music', 'books'] as const) {
        await addFolder(module, some[module] ?? FILES[module]);
      }
    }

    /** As after every scan, without a metadata provider. */
    async function identify() {
      const now = () => SCANNED;
      const movieStore = createMovieImportStore(db);
      const identifyMusic = createMusicIdentifier({ store: createMusicIdentifyStore(db), now });
      await runLibraryIdentify({
        store: createLibraryIdentifyStore(db),
        movieIdentify: (evidence) =>
          identifyMovieFile({ store: movieStore, metadataProvider: null, now }, evidence),
        tvIdentify: createTvIdentifier({
          store: createTvIdentifyStore(db),
          provider: null,
          parseIds: parseSeriesIds,
          readNfo: async () => null,
          now,
        }),
        bookIdentify: (evidence) =>
          identifyBookFile(
            { store: createBookIdentifyStore(db), provider: null as never, now },
            evidence,
          ),
        musicIdentify: identifyMusic,
        promoteVersions: () => promoteSurvivingVersions(movieStore),
        onModuleDone: async () => {},
        readNfo: async () => null,
        readBook: async () => ({ sidecar: null, file: null, fileStatus: 'ok' }),
        readMusic: async ({ path }) => ({ tags: { ...TAGS, disc: path.includes('CD1') ? 1 : 2 } }),
        logger: { info: vi.fn(), warn: vi.fn() },
        signal: new AbortController().signal,
      });
    }

    /** Every row of the library and of what people did with it. */
    async function everything() {
      const tables = [
        ...['movies', 'movie_versions', 'tv_series', 'tv_seasons', 'tv_episodes'],
        ...['music_artists', 'music_albums', 'music_tracks'],
        ...['book_authors', 'book_books', 'book_editions', 'library_files', 'title_progress'],
        ...['download_grabs', 'media_requests', 'media_items', 'media_libraries', 'media_servers'],
      ];
      const all: Record<string, unknown[]> = {};
      for (const table of tables) {
        const rows = await db.execute<{ row: unknown }>(
          sql`select to_jsonb(t) as row from ${sql.identifier(table)} t order by to_jsonb(t)::text`,
        );
        all[table] = [...rows].map(({ row }) => row);
      }
      return all;
    }

    /** What the searches would look for. */
    async function wanted() {
      const lost = await db.select().from(movies).where(sql`${movies.monitored} and not (${movieHasFile()})`);
      const episodes = await db
        .select()
        .from(tvEpisodes)
        .where(sql`${tvEpisodes.monitored} and not (${tvEpisodeHasFile()})`);
      const albums = await db
        .select({ title: musicAlbums.title })
        .from(musicAlbums)
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .where(missingAlbums(db));
      return [...lost.map(({ title }) => title), ...episodes, ...albums];
    }

    const moduleOf = (modules: LibrarySwitchModule[], id: MatchedModule) =>
      modules.find(({ moduleId }) => moduleId === id);

    describe.each([
      ['before', false],
      ['after', true],
    ])('%s the scan has given its files titles', (_when, isIdentified) => {
      beforeEach(async () => {
        await addFolders();
        if (isIdentified) await identify();
      });

      it('says what a switch would do, and changes nothing', async () => {
        const before = await everything();
        const { modules, folders, problems } = await service.check();
        expect(problems).toEqual([]);
        expect(modules.map(({ moduleId, files, matched }) => [moduleId, files, matched])).toEqual([
          ['tv', 3, 3],
          ['movies', 4, 3],
          ['music', 2, 2],
          ['books', 1, 1],
        ]);
        expect(moduleOf(modules, 'movies')).toMatchObject({
          missing: {
            titles: 1,
            monitored: 1,
            items: [{ title: 'Gone', year: 2001, files: 1, isMonitored: true }],
          },
          [isIdentified ? 'newFiles' : 'waiting']: 1,
        });
        expect(folders).toContainEqual({
          moduleId: 'movies',
          path: at('movies').replaceAll('\\', '/'),
          files: 4,
          found: 3,
          mediaFolder: '/media/movies',
        });
        expect(await everything()).toEqual(before);
      });

      it('links the files, and keeps everything else as it was', async () => {
        const kept = async () => ({
          movies: await db
            .select({
              ...{ id: movies.id, title: movies.title, monitored: movies.monitored },
              ...{ profile: movies.qualityProfileId, addedAt: movies.addedAt },
              ...{ tmdbId: movies.tmdbId, createdAt: movies.createdAt },
            })
            .from(movies)
            .where(sql`${movies.title} in ('Heat', 'Up', 'Annie Hall', 'Gone')`)
            .orderBy(movies.title),
          grabs: await db.select().from(downloadGrabs),
          requests: await db.select().from(mediaRequests),
          progress: await db.select().from(titleProgress),
          episodes: await db
            .select({ id: tvEpisodes.id, added: tvEpisodes.addedAt, on: tvEpisodes.monitored })
            .from(tvEpisodes)
            .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
            .innerJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId))
            .where(sql`${tvSeries.title} in ('Lost', 'Money Heist') and ${tvEpisodes.addedAt} = ${ADDED.toISOString()}`)
            .orderBy(tvEpisodes.id),
        });
        const before = await kept();
        expect(before.movies).toHaveLength(4);
        expect(before.episodes).toHaveLength(3);

        const { source, switchedAt, searchesPaused, result } = await service.switchToFolders({
          acceptMissing: false,
        });
        expect({ source, switchedAt, searchesPaused }).toEqual({
          source: 'folders',
          switchedAt: SCANNED.toISOString(),
          searchesPaused: true,
        });
        expect(onSwitched).toHaveBeenCalledWith('folders');
        // Only the title without a file changes: its added date would keep it on Home.
        expect(await kept()).toEqual({
          ...before,
          movies: before.movies.map((row) => (row.title === 'Gone' ? { ...row, addedAt: null } : row)),
        });

        // Every title has its file, in the media folders, and nothing of the server.
        for (const [title, path] of [
          ['Heat', FILES.movies[0]],
          ['Up', FILES.movies[1]],
          ['Annie Hall', FILES.movies[2]],
        ]) {
          expect(await movie(title!)).toMatchObject({
            mediaItemId: null,
            libraryFileId: expect.any(String),
            filePath: `/media/movies/${path}`,
          });
        }
        expect(await movie('Gone')).toMatchObject({ filePath: null, libraryFileId: null });
        for (const table of [movies, tvEpisodes, musicArtists, musicAlbums, musicTracks, bookEditions]) {
          expect(await db.select().from(table).where(isNotNull(table.mediaItemId))).toEqual([]);
        }

        // Nothing is looked for but what is really missing.
        expect(await wanted()).toEqual(['Gone']);
        expect(result?.modules.map(({ moduleId, files, matched }) => [moduleId, files, matched])).toEqual([
          ['tv', 3, 3],
          ['movies', 4, 3],
          ['music', 2, 2],
          ['books', 1, 1],
        ]);
        expect(result?.modules[1]?.missing.items).toMatchObject([{ title: 'Gone' }]);
      });

      it('leaves no title and no edition twice', async () => {
        await service.switchToFolders({ acceptMissing: false });
        await identify();
        const titles = async (table: typeof movies | typeof tvSeries | typeof musicAlbums | typeof bookBooks) =>
          (await db.select({ title: table.title }).from(table)).map(({ title }) => title).sort();
        expect(await titles(movies)).toEqual(['Annie Hall', 'Gone', 'Heat', 'New Here', 'Up']);
        expect(await titles(tvSeries)).toEqual(['Lost', 'Money Heist']);
        expect(await titles(musicAlbums)).toEqual(['Moon Safari']);
        expect(await titles(bookBooks)).toEqual(['Dune']);
        expect(await db.select().from(musicArtists)).toHaveLength(1);
        expect(await db.select().from(musicTracks)).toHaveLength(2);
        expect(await db.select().from(bookEditions)).toHaveLength(1);
        expect(await db.select().from(libraryFiles).where(sql`state <> 'identified'`)).toEqual([]);
        expect(await wanted()).toEqual(['Gone']);
      });

      it('leaves the library as it was after switching back', async () => {
        const before = await everything();
        await service.switchToFolders({ acceptMissing: false });
        expect(await everything()).not.toEqual(before);
        expect(await service.switchBack()).toEqual({
          source: 'media_server',
          switchedAt: null,
          searchesPaused: false,
          result: null,
        });
        expect(onSwitched).toHaveBeenLastCalledWith('media_server');
        expect(await everything()).toEqual(before);
        expect(await db.select().from(schema.librarySwitchRows)).toEqual([]);
        // The next sync finds its titles, and adds none.
        await runImports();
        expect(await db.select().from(movies)).toHaveLength(isIdentified ? 6 : 4);
        await service.switchToFolders({ acceptMissing: false });
        expect(await wanted()).toEqual(['Gone']);
      });
    });

    it('takes over what a scan knew of a movie, and what somebody watched of it', async () => {
      await addFolders();
      await identify();
      const copy = (await movie('Der Stadtneurotiker'))!;
      const old = (await movie('Annie Hall'))!;
      await db.update(movies).set({ tmdbId: 703 }).where(eq(movies.id, copy.id));
      await db.insert(titleProgress).values({ userId, movieId: copy.id, playedAt: ADDED, recordedAt: ADDED });
      const before = await everything();
      await service.switchToFolders({ acceptMissing: false });
      expect(await movie('Der Stadtneurotiker')).toBeUndefined();
      expect(await movie('Annie Hall')).toMatchObject({ id: old.id, tmdbId: 703 });
      const watched = () => db.select().from(titleProgress).where(eq(titleProgress.movieId, old.id));
      expect(await watched()).toMatchObject([{ playedAt: ADDED }]);
      await service.switchBack();
      expect(await everything()).toEqual(before);
    });

    it('takes over the episodes that somebody watched in a second copy of a series', async () => {
      await addFolders();
      const [copy] = await db.insert(tvSeries).values({ title: 'Haus des Geldes', tmdbId: 71446 }).returning();
      const [season] = await db.insert(tvSeasons).values({ seriesId: copy!.id, seasonNumber: 1 }).returning();
      const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.path, FILES.tv[2]!));
      const [watched, missing] = await db
        .insert(tvEpisodes)
        .values([
          {
            ...{ seasonId: season!.id, episodeNumber: '1', libraryFileId: file!.id },
            filePath: `/media/tv/${FILES.tv[2]}`,
          },
          { seasonId: season!.id, episodeNumber: '2', providerCreated: true },
        ])
        .returning();
      await db
        .update(libraryFiles)
        .set({ state: 'identified', titleId: copy!.id })
        .where(eq(libraryFiles.id, file!.id));
      await db.insert(titleProgress).values({ userId, episodeId: watched!.id, playedAt: ADDED, recordedAt: ADDED });
      const before = await everything();

      await service.switchToFolders({ acceptMissing: false });
      expect((await db.select().from(tvSeries)).map(({ title, tmdbId }) => [title, tmdbId]).sort()).toEqual([
        ['Lost', null],
        ['Money Heist', 71446],
      ]);
      const [progress] = await db
        .select({ title: tvSeries.title })
        .from(titleProgress)
        .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .innerJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId));
      expect(progress).toEqual({ title: 'Money Heist' });
      await service.switchBack();
      expect(await everything()).toEqual(before);

      // Its second episode is not one of the old series, so nothing may be lost.
      await db.insert(titleProgress).values({ userId, episodeId: missing!.id, playedAt: ADDED, recordedAt: ADDED });
      await service.switchToFolders({ acceptMissing: false });
      expect(await db.select().from(tvSeries)).toHaveLength(3);
      expect(await db.select().from(titleProgress)).toHaveLength(3);
    });

    it('takes over both episodes of one file that somebody watched in a second copy', async () => {
      await addFolders();
      const path = FILES.tv[1]!;
      const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.path, path));
      const [old] = await db
        .select({ seasonId: tvSeasons.id })
        .from(tvSeasons)
        .innerJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId))
        .where(eq(tvSeries.title, 'Lost'));
      await db
        .insert(tvEpisodes)
        .values({ seasonId: old!.seasonId, episodeNumber: '3', filePath: at(`tv/${path}`), addedAt: ADDED });
      const [copy] = await db.insert(tvSeries).values({ title: 'Lost again' }).returning();
      const [season] = await db.insert(tvSeasons).values({ seriesId: copy!.id, seasonNumber: 1 }).returning();
      const watched = await db
        .insert(tvEpisodes)
        .values(
          ['2', '3'].map((episodeNumber) => ({
            ...{ seasonId: season!.id, episodeNumber, libraryFileId: file!.id },
            filePath: `/media/tv/${path}`,
          })),
        )
        .returning();
      await db
        .update(libraryFiles)
        .set({ state: 'identified', titleId: copy!.id })
        .where(eq(libraryFiles.id, file!.id));
      await db
        .insert(titleProgress)
        .values(watched.map(({ id }) => ({ userId, episodeId: id, playedAt: ADDED, recordedAt: ADDED })));
      const before = await everything();

      await service.switchToFolders({ acceptMissing: false });
      expect(await db.select().from(tvSeries).where(eq(tvSeries.id, copy!.id))).toEqual([]);
      const progress = await db
        .select({ seasonId: tvEpisodes.seasonId, number: tvEpisodes.episodeNumber })
        .from(titleProgress)
        .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
        .orderBy(tvEpisodes.episodeNumber);
      expect(progress).toEqual(['2', '3'].map((number) => ({ seasonId: old!.seasonId, number })));
      await service.switchBack();
      expect(await everything()).toEqual(before);
    });

    it('loses no place when somebody has one in two copies of an album', async () => {
      await addFolders();
      const [old] = await db.select().from(musicAlbums);
      for (const [index, path] of FILES.music.entries()) {
        const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.path, path));
        const [copy] = await db
          .insert(musicAlbums)
          .values({ artistId: old!.artistId, title: `Moon Safari (Disc ${index + 1})` })
          .returning();
        await db.insert(musicTracks).values({
          ...{ albumId: copy!.id, title: path, discNumber: index + 1, trackNumber: 1 },
          ...{ libraryFileId: file!.id, filePath: `/media/music/${path}` },
        });
        await db
          .update(libraryFiles)
          .set({ state: 'identified', titleId: copy!.id })
          .where(eq(libraryFiles.id, file!.id));
        await db.insert(titleProgress).values({ userId, albumId: copy!.id, playedAt: ADDED, recordedAt: ADDED });
      }
      const before = await everything();

      await service.switchToFolders({ acceptMissing: false });
      // One copy went into the old album; the other one stays, with its place.
      const albums = (await db.select().from(musicAlbums)).map(({ id }) => id);
      expect(albums).toHaveLength(2);
      const places = await db.select().from(titleProgress).where(isNotNull(titleProgress.albumId));
      expect(places.map(({ albumId }) => albumId).sort()).toEqual(albums.sort());
      await service.switchBack();
      expect(await everything()).toEqual(before);
    });

    it('takes an album without files off Home, and puts it back', async () => {
      await addFolders({ music: [] });
      await db.delete(rootFolders).where(eq(rootFolders.moduleId, 'music'));
      const added = async () => (await db.select().from(musicAlbums)).map(({ addedAt }) => addedAt);
      expect(await added()).toEqual([ADDED]);
      const before = await everything();
      await service.switchToFolders({ acceptMissing: true });
      expect(await added()).toEqual([null]);
      await service.switchBack();
      expect(await everything()).toEqual(before);
    });

    it('asks first when a scan could not open every folder', async () => {
      await addFolders();
      await db.update(libraryScans).set({ unreadable: 2 });
      expect((await service.check()).problems).toEqual([
        { code: 'partly_unreadable', moduleId: 'movies', path: '/media/movies', isBlocking: false },
      ]);
      await expect(service.switchToFolders({ acceptMissing: false })).rejects.toMatchObject({
        code: 'switch_needs_confirmation',
      });
    });

    it('keeps both titles when somebody asked for the second one, and looks for neither', async () => {
      await addFolders();
      await identify();
      const copy = (await movie('Der Stadtneurotiker'))!;
      await db.insert(mediaRequests).values({
        module: 'movies',
        providerId: '703',
        title: 'Annie Hall',
        requestedBy: userId,
        libraryTitleId: copy.id,
      });
      await service.switchToFolders({ acceptMissing: false });
      expect((await movie('Annie Hall'))?.libraryFileId).toBe(copy.libraryFileId);
      expect((await movie('Der Stadtneurotiker'))?.libraryFileId).toBe(copy.libraryFileId);
      expect(await wanted()).toEqual(['Gone']);
    });

    it('does not give a title the file that somebody gave to another one', async () => {
      await addFolders();
      await identify();
      const other = (await movie('New Here'))!;
      await db
        .update(libraryFiles)
        .set({ titleId: other.id, choice: { episode: null } })
        .where(eq(libraryFiles.path, FILES.movies[1]!));
      await db.update(movies).set({ libraryFileId: null }).where(eq(movies.title, 'Up'));
      const { modules } = await service.check();
      expect(moduleOf(modules, 'movies')?.missing.items.map(({ title }) => title)).toEqual(['Gone', 'Up']);
    });

    it('keeps what changed after the switch when switching back', async () => {
      await addFolders();
      await service.switchToFolders({ acceptMissing: false });
      const [better] = await db
        .insert(libraryFiles)
        .values({
          rootFolderId: (await db.select().from(rootFolders).where(eq(rootFolders.moduleId, 'movies')))[0]!.id,
          ...{ module: 'movies', path: 'Up (2009)/Up 2160p.mkv', size: 2, inode: 'new', device: '1' },
          modifiedAt: SCANNED,
        })
        .returning();
      await db
        .update(movies)
        .set({ libraryFileId: better!.id, filePath: '/media/movies/Up (2009)/Up 2160p.mkv', monitored: false })
        .where(eq(movies.title, 'Up'));
      await db.delete(mediaItems).where(eq(mediaItems.title, 'Annie Hall'));
      await service.switchBack();
      expect(await movie('Up')).toMatchObject({
        libraryFileId: better!.id,
        monitored: false,
        mediaItemId: expect.any(String),
      });
      expect(await movie('Annie Hall')).toMatchObject({ mediaItemId: null });
    });

    it('says that a folder is not mounted, and does not switch', async () => {
      await addFolders({ movies: [] });
      const { problems, folders } = await service.check();
      expect(problems).toEqual([
        { code: 'nothing_found', moduleId: 'movies', path: null, isBlocking: true },
      ]);
      expect(folders).toContainEqual(expect.objectContaining({ moduleId: 'movies', found: 0 }));
      const before = await everything();
      await expect(service.switchToFolders({ acceptMissing: true })).rejects.toMatchObject({
        code: 'switch_not_possible',
      });
      expect(await everything()).toEqual(before);
      expect((await service.get()).source).toBe('media_server');
    });

    it('does not empty the library of an install without media folders', async () => {
      await db.delete(rootFolders);
      const { problems } = await service.check();
      expect(problems.map(({ code, isBlocking }) => [code, isBlocking])).toEqual(
        Array(4).fill(['no_media_folder', true]),
      );
      await expect(service.switchToFolders({ acceptMissing: true })).rejects.toMatchObject({
        code: 'switch_not_possible',
      });
    });

    it('waits for a scan, and for a folder that is out of reach', async () => {
      await addFolder('movies', FILES.movies, false);
      await addFolder('tv', FILES.tv);
      await addFolder('music', FILES.music);
      await addFolder('books', FILES.books);
      states['/media/tv'] = 'not_found';
      expect((await service.check()).problems).toEqual([
        { code: 'folder_unreachable', moduleId: 'tv', path: '/media/tv', isBlocking: true },
        { code: 'not_scanned', moduleId: 'movies', path: '/media/movies', isBlocking: true },
      ]);
    });

    it('asks first when one of the folders of the server has nothing here', async () => {
      await addFolders({ books: [] });
      await db.delete(rootFolders).where(eq(rootFolders.moduleId, 'books'));
      const [library] = await db.select().from(mediaLibraries).where(eq(mediaLibraries.externalId, 'movies'));
      const old = at('old-disk');
      await db
        .update(mediaLibraries)
        .set({ path: `${at('movies')}|${old}` })
        .where(eq(mediaLibraries.id, library!.id));
      await db
        .update(mediaItems)
        .set({ details: { filePath: at('old-disk/Gone (2001).mkv') } })
        .where(and(eq(mediaItems.title, 'Gone')));
      expect((await service.check()).problems).toEqual([
        {
          code: 'folder_not_found',
          moduleId: 'movies',
          path: old.replaceAll('\\', '/'),
          isBlocking: false,
        },
        { code: 'no_media_folder', moduleId: 'books', path: null, isBlocking: false },
      ]);
      await expect(service.switchToFolders({ acceptMissing: false })).rejects.toMatchObject({
        code: 'switch_needs_confirmation',
      });
      expect(await service.switchToFolders({ acceptMissing: true })).toMatchObject({
        source: 'folders',
      });
    });

    it('goes on with the searches once an admin has seen the result', async () => {
      await addFolders();
      await service.switchToFolders({ acceptMissing: false });
      await expect(service.switchToFolders({ acceptMissing: false })).rejects.toMatchObject({
        code: 'already_switched',
      });
      expect(await service.resumeSearches()).toEqual({
        source: 'folders',
        switchedAt: SCANNED.toISOString(),
        searchesPaused: false,
        result: null,
      });
      await service.switchBack();
      await expect(service.switchBack()).rejects.toMatchObject({ code: 'never_switched' });
    });
  },
);

describe.skipIf(databaseUrl === undefined)('the source of an install (#646)', () => {
  it('is the media folders for a new one, and the server for one that has it', async () => {
    const { db, close } = await openTestDatabase(databaseUrl!);
    try {
      expect(await bootLibrarySource(db)).toMatchObject({ source: 'folders', searchesPaused: false });
      await db.delete(settings);
      await db.insert(mediaServers).values({ name: 'Plex', type: 'plex', url: 'http://plex' });
      expect(await bootLibrarySource(db)).toMatchObject({ source: 'media_server' });
      // Removing the server later does not make it a new install.
      await db.delete(mediaServers);
      expect(await bootLibrarySource(db)).toMatchObject({ source: 'media_server' });
      // Nor does removing it before the update: its titles still have its paths.
      await db.delete(settings);
      await db.insert(movies).values({ title: 'Heat', filePath: '/data/movies/Heat.mkv' });
      expect(await bootLibrarySource(db)).toMatchObject({ source: 'media_server' });
      // A path in a media folder is one of Mediarr's own.
      await db.delete(settings);
      await db.insert(rootFolders).values({ moduleId: 'movies', path: '/data/movies' });
      expect(await bootLibrarySource(db)).toMatchObject({ source: 'folders' });
    } finally {
      await close();
    }
  }, 60_000);
});
