import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createBookIdentifyStore,
  identifyBookFile,
} from '@mediarr/module-books';
import {
  createMovieImportStore,
  identifyMovieFile,
  movieHasFile,
  promoteSurvivingVersions,
} from '@mediarr/module-movies';
import {
  createMusicIdentifier,
  createMusicIdentifyStore,
  missingAlbums,
  type MusicFileTags,
} from '@mediarr/module-music';
import {
  createTvIdentifier,
  createTvIdentifyStore,
  tvEpisodeHasFile,
} from '@mediarr/module-tv';
import type { LibraryMatchModule, MatchedModule, RootFolderState } from '@mediarr/shared';
import { runLibraryIdentify } from '../library-identify/job.js';
import { parseSeriesIds } from '../library-identify/names.js';
import { createLibraryIdentifyStore } from '../library-identify/store.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createLibraryMatchService, type LibraryMatchService } from './service.js';
import { createLibraryMatchStore, writeLibraryMatch } from './settings.js';
import { createWorkGate } from './work-gate.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const {
  bookBooks,
  bookEditions,
  downloadClients,
  downloadGrabs,
  libraryFiles,
  libraryOldFiles,
  libraryScans,
  mediaRequests,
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

/** The same library where its files were before: in Docker, and on Windows. */
const PLACES = [
  { place: 'Docker', at: (path: string) => `/data/${path}` },
  { place: 'Windows', at: (path: string) => `D:\\Media\\${path.replaceAll('/', '\\')}` },
] as const;

/** What a scan by Mediarr finds in its own folders, below /media. */
const FILES: Record<MatchedModule, string[]> = {
  movies: [
    'Heat (1995)/Heat (1995) 1080p.mkv',
    'Up (2009)/Up (2009).mkv',
    // Its name says something else than the old title.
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

const LIBRARY_IDS: Record<MatchedModule, string> = {
  movies: '00000000-0000-4000-8000-000000000001',
  tv: '00000000-0000-4000-8000-000000000002',
  music: '00000000-0000-4000-8000-000000000003',
  books: '00000000-0000-4000-8000-000000000004',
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

describe.skipIf(databaseUrl === undefined).each(PLACES)(
  'matching a library from $place to the media folders (#648)',
  ({ at }) => {
    let database: Awaited<ReturnType<typeof openTestDatabase>>;
    let db: MediarrDb;
    let service: LibraryMatchService;
    let userId: string;
    let profileId: string;
    let states: Partial<Record<string, RootFolderState>>;
    const onMatched = vi.fn(async () => {});

    beforeAll(async () => {
      database = await openTestDatabase(databaseUrl!);
      db = database.db;
    }, 60_000);
    afterAll(() => database?.close());

    beforeEach(async () => {
      for (const table of [
        ...[movies, tvSeries, musicArtists, schema.bookAuthors, rootFolders],
        ...[settings, users, downloadClients, qualityProfiles, libraryOldFiles],
      ]) {
        await db.delete(table);
      }
      onMatched.mockClear();
      states = {};
      const store = createLibraryMatchStore(db);
      service = createLibraryMatchService({
        db,
        store,
        gate: createWorkGate(50),
        rootFolders: createRootFolderStore(db),
        monitor: {
          check: async (path) => ({ state: states[path] ?? 'writable', checkedAt: SCANNED }),
        },
        scans: createLibraryScanStore(db),
        control: { running: () => null, waiting: async () => new Set() },
        onMatched,
        now: () => SCANNED,
      });
      await seedOldLibrary();
      await seedChoices();
    });

    /** What the update to this version leaves of an older library. */
    async function seedOldLibrary() {
      const oldFiles = (module: MatchedModule, rows: { id: string; filePath: string | null }[]) =>
        db.insert(libraryOldFiles).values(
          rows.map(({ id, filePath }) => ({
            ...{ module, rowId: id, path: filePath, libraryId: LIBRARY_IDS[module] },
            libraryFolders: at(module),
          })),
        );
      const old = (module: MatchedModule, path: string) => ({
        filePath: at(`${module}/${path}`),
        addedAt: ADDED,
      });
      await oldFiles(
        'movies',
        await db
          .insert(movies)
          .values([
            { title: 'Heat', year: 1995, ...old('movies', FILES.movies[0]!) },
            { title: 'Up', year: 2009, ...old('movies', FILES.movies[1]!) },
            { title: 'Annie Hall', year: 1977, ...old('movies', FILES.movies[2]!) },
            { title: 'Gone', year: 2001, ...old('movies', 'Gone (2001)/Gone (2001).mkv') },
          ])
          .returning(),
      );
      for (const [title, paths] of [
        ['Lost', FILES.tv.slice(0, 2)],
        ['Money Heist', FILES.tv.slice(2)],
      ] as const) {
        const [series] = await db.insert(tvSeries).values({ title }).returning();
        const [season] = await db
          .insert(tvSeasons)
          .values({ seriesId: series!.id, seasonNumber: 1 })
          .returning();
        const episodes = paths.map((path, index) => ({
          ...{ seasonId: season!.id, episodeNumber: String(index + 1) },
          ...old('tv', path),
        }));
        await oldFiles('tv', await db.insert(tvEpisodes).values(episodes).returning());
      }
      const [artist] = await db.insert(musicArtists).values({ name: 'Air' }).returning();
      const [album] = await db
        .insert(musicAlbums)
        .values({ artistId: artist!.id, title: 'Moon Safari', addedAt: ADDED })
        .returning();
      const tracks = FILES.music.map((path, disc) => ({
        ...{ albumId: album!.id, title: disc === 0 ? 'One' : 'Two' },
        ...{ discNumber: disc + 1, trackNumber: 1, filePath: at(`music/${path}`) },
      }));
      await oldFiles('music', await db.insert(musicTracks).values(tracks).returning());
      const [author] = await db.insert(schema.bookAuthors).values({ name: 'Frank Herbert' }).returning();
      const [book] = await db
        .insert(bookBooks)
        .values({ authorId: author!.id, title: 'Dune' })
        .returning();
      const edition = { bookId: book!.id, format: 'epub', ...old('books', FILES.books[0]!) };
      await oldFiles('books', await db.insert(bookEditions).values(edition).returning());
      await writeLibraryMatch(db, { step: 'match', matchedAt: null });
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
        ...['download_grabs', 'media_requests', 'library_old_files'],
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

    const moduleOf = (modules: LibraryMatchModule[], id: MatchedModule) =>
      modules.find(({ moduleId }) => moduleId === id);

    describe.each([
      ['before', false],
      ['after', true],
    ])('%s the scan has given its files titles', (_when, isIdentified) => {
      beforeEach(async () => {
        await addFolders();
        if (isIdentified) await identify();
      });

      it('says what matching would do, and changes nothing', async () => {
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

        const { step, matchedAt, result } = await service.match({ acceptMissing: false });
        expect({ step, matchedAt }).toEqual({ step: 'review', matchedAt: SCANNED.toISOString() });
        expect(onMatched).toHaveBeenCalledOnce();
        // Only the title without a file changes: its added date would keep it on Home.
        expect(await kept()).toEqual({
          ...before,
          movies: before.movies.map((row) => (row.title === 'Gone' ? { ...row, addedAt: null } : row)),
        });

        // Every title has its file, in the media folders.
        for (const [title, path] of [
          ['Heat', FILES.movies[0]],
          ['Up', FILES.movies[1]],
          ['Annie Hall', FILES.movies[2]],
        ]) {
          expect(await movie(title!)).toMatchObject({
            libraryFileId: expect.any(String),
            filePath: `/media/movies/${path}`,
          });
        }
        expect(await movie('Gone')).toMatchObject({ filePath: null, libraryFileId: null });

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
        await service.match({ acceptMissing: false });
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
    });

    it('takes over what a scan knew of a movie, and what somebody watched of it', async () => {
      await addFolders();
      await identify();
      const copy = (await movie('Der Stadtneurotiker'))!;
      const old = (await movie('Annie Hall'))!;
      await db.update(movies).set({ tmdbId: 703 }).where(eq(movies.id, copy.id));
      await db.insert(titleProgress).values({ userId, movieId: copy.id, playedAt: ADDED, recordedAt: ADDED });
      await service.match({ acceptMissing: false });
      expect(await movie('Der Stadtneurotiker')).toBeUndefined();
      expect(await movie('Annie Hall')).toMatchObject({ id: old.id, tmdbId: 703 });
      const watched = () => db.select().from(titleProgress).where(eq(titleProgress.movieId, old.id));
      expect(await watched()).toMatchObject([{ playedAt: ADDED }]);
    });

    it('takes over the episodes that somebody watched in a second copy of a series', async () => {
      await addFolders();
      const [copy] = await db.insert(tvSeries).values({ title: 'Haus des Geldes', tmdbId: 71446 }).returning();
      const [season] = await db.insert(tvSeasons).values({ seriesId: copy!.id, seasonNumber: 1 }).returning();
      const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.path, FILES.tv[2]!));
      const [watched] = await db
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

      await service.match({ acceptMissing: false });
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
    });

    it('leaves a second copy of a series with a watched episode that the old one has not', async () => {
      await addFolders();
      const [copy] = await db.insert(tvSeries).values({ title: 'Haus des Geldes' }).returning();
      const [season] = await db.insert(tvSeasons).values({ seriesId: copy!.id, seasonNumber: 1 }).returning();
      const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.path, FILES.tv[2]!));
      const [, missing] = await db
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
      await db.insert(titleProgress).values({ userId, episodeId: missing!.id, playedAt: ADDED, recordedAt: ADDED });
      await service.match({ acceptMissing: false });
      expect(await db.select().from(tvSeries)).toHaveLength(3);
      expect(await db.select().from(titleProgress)).toHaveLength(2);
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
      const [third] = await db
        .insert(tvEpisodes)
        .values({ seasonId: old!.seasonId, episodeNumber: '3', filePath: at(`tv/${path}`), addedAt: ADDED })
        .returning();
      await db.insert(libraryOldFiles).values({ module: 'tv', rowId: third!.id, path: third!.filePath });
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

      await service.match({ acceptMissing: false });
      expect(await db.select().from(tvSeries).where(eq(tvSeries.id, copy!.id))).toEqual([]);
      const progress = await db
        .select({ seasonId: tvEpisodes.seasonId, number: tvEpisodes.episodeNumber })
        .from(titleProgress)
        .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
        .orderBy(tvEpisodes.episodeNumber);
      expect(progress).toEqual(['2', '3'].map((number) => ({ seasonId: old!.seasonId, number })));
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

      await service.match({ acceptMissing: false });
      // One copy went into the old album; the other one stays, with its place.
      const albums = (await db.select().from(musicAlbums)).map(({ id }) => id);
      expect(albums).toHaveLength(2);
      const places = await db.select().from(titleProgress).where(isNotNull(titleProgress.albumId));
      expect(places.map(({ albumId }) => albumId).sort()).toEqual(albums.sort());
    });

    it('takes an album without files off Home', async () => {
      await addFolders({ music: [] });
      await db.delete(rootFolders).where(eq(rootFolders.moduleId, 'music'));
      const added = async () => (await db.select().from(musicAlbums)).map(({ addedAt }) => addedAt);
      expect(await added()).toEqual([ADDED]);
      await service.match({ acceptMissing: true });
      expect(await added()).toEqual([null]);
    });

    it('asks first when a scan could not open every folder', async () => {
      await addFolders();
      await db.update(libraryScans).set({ unreadable: 2 });
      expect((await service.check()).problems).toEqual([
        { code: 'partly_unreadable', moduleId: 'movies', path: '/media/movies', isBlocking: false },
      ]);
      await expect(service.match({ acceptMissing: false })).rejects.toMatchObject({
        code: 'match_needs_confirmation',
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
      await service.match({ acceptMissing: false });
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

    it('says that a folder is not mounted, and matches nothing', async () => {
      await addFolders({ movies: [] });
      const { problems, folders, findsNothing } = await service.check();
      expect(problems).toEqual([
        { code: 'nothing_found', moduleId: 'movies', path: null, isBlocking: false },
      ]);
      expect(findsNothing).toBe(true);
      expect(folders).toContainEqual(expect.objectContaining({ moduleId: 'movies', found: 0 }));
      const before = await everything();
      for (const options of [
        { acceptMissing: true },
        { acceptMissing: false, acceptNothingFound: true },
      ]) {
        await expect(service.match(options)).rejects.toMatchObject({
          code: 'match_needs_confirmation',
        });
      }
      expect(await everything()).toEqual(before);
      expect((await service.get()).step).toBe('match');
    });

    it.each<[string, Partial<typeof FILES>, MatchedModule[]]>([
      ['empty folders', { movies: [], tv: [], music: [], books: [] }, []],
      ['a folder for some of it', { movies: [] }, ['tv', 'music', 'books']],
    ])('goes on without files that are gone for good: %s', async (_name, files, without) => {
      await addFolders(files);
      for (const module of without) {
        await db.delete(rootFolders).where(eq(rootFolders.moduleId, module));
      }
      const { problems, findsNothing } = await service.check();
      expect(problems.some(({ isBlocking }) => isBlocking)).toBe(false);
      expect(findsNothing).toBe(true);
      const titles = (await db.select().from(movies)).length;
      expect(
        await service.match({ acceptMissing: true, acceptNothingFound: true }),
      ).toMatchObject({ step: 'review' });
      const rows = await db.select().from(movies);
      expect(rows).toHaveLength(titles);
      expect(rows.every(({ filePath }) => filePath === null)).toBe(true);
      expect(await service.startSearches()).toMatchObject({ step: 'done' });
    });

    it('does not empty the library of an install without media folders', async () => {
      await db.delete(rootFolders);
      const { problems } = await service.check();
      expect(problems.map(({ code, isBlocking }) => [code, isBlocking])).toEqual(
        Array(4).fill(['no_media_folder', true]),
      );
      await expect(
        service.match({ acceptMissing: true, acceptNothingFound: true }),
      ).rejects.toMatchObject({ code: 'match_not_possible' });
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

    it('asks first when one of the old folders has nothing here', async () => {
      await addFolders({ books: [] });
      await db.delete(rootFolders).where(eq(rootFolders.moduleId, 'books'));
      const old = at('old-disk');
      const gone = await movie('Gone');
      await db
        .update(libraryOldFiles)
        .set({ libraryFolders: `${at('movies')}|${old}` })
        .where(eq(libraryOldFiles.module, 'movies'));
      await db
        .update(libraryOldFiles)
        .set({ path: at('old-disk/Gone (2001).mkv') })
        .where(eq(libraryOldFiles.rowId, gone!.id));
      expect((await service.check()).problems).toEqual([
        {
          code: 'folder_not_found',
          moduleId: 'movies',
          path: old.replaceAll('\\', '/'),
          isBlocking: false,
        },
        { code: 'no_media_folder', moduleId: 'books', path: null, isBlocking: false },
      ]);
      await expect(service.match({ acceptMissing: false })).rejects.toMatchObject({
        code: 'match_needs_confirmation',
      });
      expect(await service.match({ acceptMissing: true })).toMatchObject({ step: 'review' });
    });

    it('goes on with the searches once an admin has seen the result', async () => {
      await addFolders();
      await service.match({ acceptMissing: false });
      await expect(service.match({ acceptMissing: false })).rejects.toMatchObject({
        code: 'already_matched',
      });
      expect(await service.startSearches()).toEqual({
        step: 'done',
        matchedAt: SCANNED.toISOString(),
        result: null,
      });
      expect(await db.select().from(libraryOldFiles)).toEqual([]);
    });
  },
);
