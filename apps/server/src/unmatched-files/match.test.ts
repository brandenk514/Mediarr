/** What a person decides about files (#645), against Postgres: nearly all of it is in the database. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  createTvIdentifier,
  createTvIdentifyStore,
  type TvIdentifyProvider,
} from '@mediarr/module-tv';
import {
  createMovieImportStore,
  runMovieImport,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import type { MatchedModule, MatchFilesRequest, RootFolderModule } from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import type { Logger } from '../lib/logger.js';
import { loadChosenTitles } from '../library-identify/chosen-titles.js';
import { runLibraryIdentify } from '../library-identify/job.js';
import { parseSeriesIds } from '../library-identify/names.js';
import { createLibraryIdentifyStore } from '../library-identify/store.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAddRequest } from '../setup/add-request.js';
import type { AppDeps } from '../setup/context.js';
import { createFileMatcher, type FileMatcher } from './match.js';
import { createUnmatchedFileStore, type UnmatchedFileStore } from './store.js';
import { createTitleFiles } from './title-files.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;

const { bookAuthors, bookBooks, bookEditions, libraryFiles, movies, movieVersions } = schema;
const { musicAlbums, musicArtists, musicTracks, rootFolders, tvEpisodes, tvSeasons, tvSeries } = schema;
const { mediaItems, mediaLibraries, mediaServers, titleProgress, users } = schema;

const MOVIES: Record<number, string> = { 1: 'Nosferatu', 2: 'Metropolis' };
const movieProvider = {
  getMovie: async (tmdbId: number) =>
    MOVIES[tmdbId] === undefined
      ? null
      : {
          ...{ tmdbId, title: MOVIES[tmdbId], overview: null, posterUrl: null, backdropUrl: null },
          ...{ backdropPath: null, releaseDate: '1922-03-04', collection: null },
        },
} as unknown as MovieMetadataProvider;
const tvProvider = {
  searchSeries: async () => [],
  getSeries: async (tmdbId: number) => ({
    ...{ tmdbId, title: 'Harbor Lights', overview: null, posterUrl: null, backdropUrl: null },
    ...{ backdropPath: null, firstAiredAt: '1952-01-01', status: null, network: null },
    seasons: [{ seasonNumber: 1, episodeCount: 3 }],
  }),
  getSeasonEpisodes: async () =>
    [1, 2, 3].map((episodeNumber) => ({
      ...{ seasonNumber: 1, episodeNumber, title: `No. ${episodeNumber}`, overview: null },
      ...{ airDate: `1952-01-0${episodeNumber}`, stillUrl: null },
    })),
} as unknown as TvIdentifyProvider;

describe.skipIf(databaseUrl === undefined)('matching files to a title', () => {
  let db: AppDeps['db'];
  let close: () => Promise<void>;
  let addRequest: ReturnType<typeof createAddRequest>;
  let matcher: FileMatcher;
  let store: UnmatchedFileStore;
  let tags: Record<string, { title: string; track: number }>;
  const unreadable = new Set<string>();
  const startIdentify = vi.fn(async () => {});

  beforeAll(async () => {
    ({ db, close } = await openTestDatabase(databaseUrl!));
  });
  afterAll(() => close());

  beforeEach(async () => {
    for (const table of [rootFolders, movies, tvSeries, musicArtists, bookAuthors]) await db.delete(table);
    startIdentify.mockClear();
    unreadable.clear();
    tags = {};
    store = createUnmatchedFileStore(db);
    addRequest = createAddRequest({
      ...{ db, logger },
      metadataProviders: {
        tvMetadataProvider: tvProvider,
        movieMetadataProvider: movieProvider,
        musicMetadataProvider: {
          findAlbum: async (releaseGroupId: string) => ({
            ...{ releaseGroupId, title: 'Blue Train', firstReleaseDate: '1957' },
            ...{ primaryType: 'Album', disambiguation: null },
            artists: [{ artistMbid: 'coltrane', name: 'John Coltrane' }],
          }),
          getArtist: async (artistMbid: string) => ({ artistMbid, name: 'John Coltrane', sortName: null }),
          searchArtists: async () => [],
        },
        booksMetadataProvider: {},
      },
    } as unknown as AppDeps);
    matcher = createFileMatcher({
      ...{ db, tv: tvProvider, startIdentify, addRequest },
      readTags: async (id) => {
        if (unreadable.has(id)) throw new CodedError(503, 'files_unreadable');
        return tags[id] === undefined
          ? null
          : {
              ...{ artist: null, album: null, albumArtist: null, date: null, originalDate: null },
              ...{ disc: null, compilation: false, ...tags[id]! },
              musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: [] },
            };
      },
    });
  });

  const GUESSES = [{ tmdbId: 1, movieId: null, title: 'Nosferatu', year: 1922 }];

  async function addFiles(
    module: RootFolderModule,
    paths: string[],
    values: Partial<typeof libraryFiles.$inferInsert> = {},
  ): Promise<string[]> {
    const [folder] = await db
      .insert(rootFolders)
      .values({ moduleId: module, path: `/media/${module}` })
      .onConflictDoUpdate({ target: rootFolders.path, set: { moduleId: module } })
      .returning();
    const rows = await db
      .insert(libraryFiles)
      .values(
        paths.map((path) => ({
          ...{ rootFolderId: folder!.id, module, path, size: 5, modifiedAt: new Date(0) },
          ...{ inode: path, device: '1', state: 'unidentified' as const, reason: 'no_clear_match' },
          candidates: GUESSES,
          ...values,
        })),
      )
      .returning({ id: libraryFiles.id });
    return rows.map(({ id }) => id);
  }

  const fileRow = async (id: string) =>
    (await db.select().from(libraryFiles).where(eq(libraryFiles.id, id)))[0]!;

  const match = (
    module: MatchedModule,
    fileIds: string[],
    title: MatchFilesRequest['title'],
    episode: MatchFilesRequest['episode'] = null,
  ) => matcher.match({ module, fileIds, title, episode });

  const byId = (providerId: string | number) => ({ providerId: String(providerId), year: null });

  /** The episodes that have a file, with its path. */
  const episodes = async () =>
    db
      .select({
        season: tvSeasons.seasonNumber,
        episode: tvEpisodes.episodeNumber,
        path: libraryFiles.path,
      })
      .from(tvEpisodes)
      .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
      .innerJoin(libraryFiles, eq(libraryFiles.id, tvEpisodes.libraryFileId))
      .orderBy(asc(tvSeasons.seasonNumber), asc(tvEpisodes.episodeNumber));

  function identify() {
    const tv = createTvIdentifier({
      ...{ store: createTvIdentifyStore(db), provider: tvProvider, parseIds: parseSeriesIds },
      readNfo: async () => null,
    });
    const never = async () => Promise.reject(new Error('no such file here'));
    return runLibraryIdentify({
      store: createLibraryIdentifyStore(db),
      ...{ tvIdentify: tv, movieIdentify: never, bookIdentify: never, musicIdentify: never },
      ...{ readNfo: async () => null, readBook: never, readMusic: never },
      ...{ promoteVersions: async () => 0, onModuleDone: async () => {}, logger, signal: new AbortController().signal },
    });
  }

  it('adds the movie, links the file, and puts everything back on undo', async () => {
    const [file] = await addFiles('movies', ['capture.mkv']);
    const answer = await match('movies', [file!], byId(1));
    expect(answer).toMatchObject({ title: 'Nosferatu', fileIds: [file], withoutEpisode: 0 });
    const [movie] = await db.select().from(movies);
    expect(movie).toMatchObject({
      ...{ id: answer.titleId, tmdbId: 1, libraryFileId: file, filePath: '/media/movies/capture.mkv' },
    });
    expect(await fileRow(file!)).toMatchObject({
      ...{ state: 'identified', reason: null, candidates: null, titleId: movie!.id },
    });
    expect(startIdentify).toHaveBeenCalledOnce();

    await matcher.undo([file!]);
    expect(await db.select().from(movies)).toEqual([]);
    expect(await fileRow(file!)).toMatchObject({
      ...{ state: 'unidentified', reason: 'no_clear_match', candidates: GUESSES },
      ...{ titleId: null, choice: null },
    });
    await expect(matcher.undo([file!])).rejects.toMatchObject({ code: 'nothing_to_undo' });
  });

  it('keeps a choice through a scan, but not when the folder gets another type', async () => {
    const scans = createLibraryScanStore(db);
    const [file] = await addFiles('movies', ['capture.mkv']);
    await match('movies', [file!], byId(1));
    const scan = async (module: RootFolderModule) => {
      const { rootFolderId, path, inode, device } = await fileRow(file!);
      const facts = { rootFolderId, module, path, size: 6, modifiedAt: new Date(1), inode, device };
      const states = { state: 'new', reason: null, readState: 'identified' } as const;
      await scans.update([{ id: file!, ...facts, ...states }], new Date());
      return fileRow(file!);
    };
    const [movie] = await db.select().from(movies);
    expect(await scan('movies')).toMatchObject({ titleId: movie!.id, choice: { episode: null } });
    expect(await scan('tv')).toMatchObject({ state: 'new', titleId: null, choice: null });
  });

  it('keeps a title on undo that has another file by now', async () => {
    const [first, second] = await addFiles('movies', ['a.mkv', 'b.mkv']);
    const { titleId } = await match('movies', [first!], byId(1));
    await match('movies', [second!], { titleId });
    await matcher.undo([first!]);
    const [movie] = await db.select().from(movies);
    expect(movie).toMatchObject({ id: titleId, libraryFileId: second });
    expect(await db.select().from(movieVersions)).toEqual([]);
  });

  it('leaves nothing behind when the title or the files are not there', async () => {
    const [file] = await addFiles('movies', ['a.mkv']);
    await expect(match('movies', [file!], byId(9))).rejects.toMatchObject({ code: 'title_not_found' });
    await expect(match('tv', [file!], byId(1))).rejects.toMatchObject({ code: 'files_not_found' });
    await db.update(libraryFiles).set({ state: 'ignored' });
    await expect(match('movies', [file!], byId(1))).rejects.toMatchObject({ code: 'nothing_to_match' });
    expect(await db.select().from(movies)).toEqual([]);
  });

  it('moves a file to another movie, and no longer looks for the one it leaves', async () => {
    const [wrong, right] = await db
      .insert(movies)
      .values([{ title: 'Wrong' }, { title: 'Right' }])
      .returning();
    const [good, poor] = await addFiles('movies', ['F (1922) 1080p WEB-DL.mkv', 'F 480p DVD.mkv'], {
      ...{ state: 'identified', reason: null, candidates: null },
    });
    await db
      .update(movies)
      .set({ libraryFileId: good, filePath: '/media/movies/F (1922) 1080p WEB-DL.mkv' })
      .where(eq(movies.id, wrong!.id));
    await db.insert(movieVersions).values({ movieId: wrong!.id, libraryFileId: poor! });

    // The version that stays takes its place.
    const first = await match('movies', [good!], { titleId: right!.id });
    expect(first.stoppedMonitoring).toEqual([]);
    const movie = async (id: string) => (await db.select().from(movies).where(eq(movies.id, id)))[0]!;
    expect((await movie(wrong!.id)).libraryFileId).toBe(poor);
    expect((await movie(right!.id)).libraryFileId).toBe(good);

    const second = await match('movies', [poor!], { titleId: right!.id });
    expect(second.stoppedMonitoring).toEqual(['Wrong']);
    expect(await movie(wrong!.id)).toMatchObject({
      ...{ libraryFileId: null, filePath: null, addedAt: null, monitored: false },
    });
    // The better file goes on playing.
    expect((await movie(right!.id)).libraryFileId).toBe(good);

    await matcher.undo([poor!]);
    expect(await movie(wrong!.id)).toMatchObject({ libraryFileId: poor, monitored: true });
    expect(await fileRow(poor!)).toMatchObject({ state: 'identified', titleId: wrong!.id });
    expect(await db.select().from(movieVersions)).toEqual([]);
  });

  it('matches a series folder, and asks for the episode of a file that names none', async () => {
    const [one, two, extra] = await addFiles('tv', [
      ...['Lights/S01E01.mkv', 'Lights/S01E02.mkv', 'Lights/Making of.mkv'],
    ]);
    const answer = await match('tv', [one!, two!, extra!], byId(7));
    expect(answer.withoutEpisode).toBe(1);
    expect(await episodes()).toEqual([
      { season: 1, episode: '1', path: 'Lights/S01E01.mkv' },
      { season: 1, episode: '2', path: 'Lights/S01E02.mkv' },
    ]);
    expect(await fileRow(extra!)).toMatchObject({
      ...{ state: 'unidentified', reason: 'no_episode_number', titleId: answer.titleId },
      candidates: [{ seriesId: answer.titleId }],
    });

    await match('tv', [extra!], { titleId: answer.titleId }, { season: 0, episode: 4 });
    expect(await episodes()).toContainEqual({ season: 0, episode: '4', path: 'Lights/Making of.mkv' });

    // Nobody but the file knew of that episode, so it would count as missing.
    await matcher.undo([extra!]);
    const seasons = await db.select({ number: tvSeasons.seasonNumber }).from(tvSeasons);
    expect(seasons).toEqual([{ number: 1 }]);
    expect(await fileRow(extra!)).toMatchObject({ state: 'unidentified', titleId: answer.titleId });
  });

  it('keeps to the choice when identification runs again', async () => {
    const [other] = await db.insert(tvSeries).values({ title: 'Lights', tmdbId: 99 }).returning();
    const [good, copy, extra] = await addFiles('tv', [
      ...['Lights/S01E01 1080p WEB-DL.mkv', 'Lights/S01E01 480p DVD.mkv', 'Lights/Making of.mkv'],
    ]);
    const { titleId } = await match('tv', [good!, copy!, extra!], byId(7));
    await identify();
    for (const id of [good!, copy!, extra!]) {
      const row = await fileRow(id);
      expect(row.titleId).toBe(titleId);
      expect(row.choice).not.toBeNull();
    }
    expect(await episodes()).toHaveLength(1);
    // The second version takes the place once the first is gone.
    await db.update(libraryFiles).set({ goneAt: new Date() }).where(eq(libraryFiles.id, good!));
    await identify();
    expect(await episodes()).toEqual([
      { season: 1, episode: '1', path: 'Lights/S01E01 480p DVD.mkv' },
    ]);
    // Without the chosen series, the rules decide again.
    await db.delete(tvSeries).where(eq(tvSeries.id, titleId));
    await identify();
    expect(await fileRow(copy!)).toMatchObject({ titleId: other!.id, choice: null });
  });

  it('gives music files their tracks, also of an artist who is not monitored', async () => {
    await db
      .insert(musicArtists)
      .values({ name: 'John Coltrane', artistMbid: 'coltrane', monitored: false });
    const [a, b] = await addFiles('music', ['Rips/a.flac', 'Rips/b.flac']);
    tags = { [a!]: { title: 'Blue Train', track: 1 }, [b!]: { title: 'Locomotion', track: 3 } };
    await match('music', [a!, b!], byId('blue-train'));
    const tracks = db
      .select({ number: musicTracks.trackNumber, title: musicTracks.title })
      .from(musicTracks)
      .orderBy(asc(musicTracks.trackNumber));
    expect(await tracks).toEqual([
      { number: 1, title: 'Blue Train' },
      { number: 3, title: 'Locomotion' },
    ]);
    await matcher.undo([a!, b!]);
    expect(await tracks).toEqual([]);
    expect(await db.select().from(musicAlbums)).toEqual([]);
    expect(await db.select().from(musicArtists)).toHaveLength(1);
  });

  it('changes nothing while the tags of music files cannot be read', async () => {
    const [a] = await addFiles('music', ['Rips/a.flac']);
    const before = await fileRow(a!);
    unreadable.add(a!);
    const refused = { status: 503, code: 'files_unreadable' };
    await expect(match('music', [a!], byId('blue-train'))).rejects.toMatchObject(refused);
    expect(await fileRow(a!)).toEqual(before);
    expect(await db.select().from(musicArtists)).toEqual([]);

    // The undo of a file that had no title needs no tags.
    unreadable.clear();
    await match('music', [a!], byId('blue-train'));
    unreadable.add(a!);
    await matcher.undo([a!]);
    expect(await fileRow(a!)).toMatchObject({ state: 'unidentified', titleId: null });
  });

  it('looks for what is missing of a title that it added, once the files are linked', async () => {
    const [file] = await addFiles('tv', ['Lights/S01E01.mkv']);
    const { titleId } = await match('tv', [file!], byId(7));
    const [series] = await db.select().from(tvSeries).where(eq(tvSeries.id, titleId));
    expect(series!.monitored).toBe(true);
    const monitored = () =>
      db.selectDistinct({ monitored: tvEpisodes.monitored }).from(tvEpisodes);
    expect(await monitored()).toEqual([{ monitored: true }]);

    // Until then nothing may look for them: a download could start first.
    await db.delete(tvSeries);
    await addRequest.addSeries({ tmdbId: 7, hasFiles: true });
    await addRequest.addMovie({ tmdbId: 1, hasFiles: true });
    const ids = { newId: randomUUID(), newCreatorId: randomUUID() };
    await addRequest.addRequestedAlbum({ providerId: 'blue-train', ...ids, hasFiles: true });
    expect(await monitored()).toEqual([{ monitored: false }]);
    for (const table of [tvSeries, movies, musicAlbums]) {
      expect(await db.select().from(table)).toMatchObject([{ monitored: false }]);
    }
  });

  it('keeps an episode that somebody watched through a move and its undo', async () => {
    const [watcher] = await db
      .insert(users)
      .values({ username: `watcher ${Date.now()}`, passwordHash: 'x' })
      .returning();
    const [extra] = await addFiles('tv', ['Lights/Making of.mkv']);
    const first = await match('tv', [extra!], byId(7), { season: 0, episode: 4 });
    const watched = await db.select().from(tvEpisodes).where(eq(tvEpisodes.libraryFileId, extra!));
    await db.insert(titleProgress).values({
      ...{ userId: watcher!.id, episodeId: watched[0]!.id },
      ...{ playedAt: new Date(), recordedAt: new Date() },
    });
    const [other] = await db.insert(tvSeries).values({ title: 'Other' }).returning();
    await match('tv', [extra!], { titleId: other!.id }, { season: 0, episode: 1 });
    await matcher.undo([extra!]);
    expect(await db.select().from(titleProgress)).toMatchObject([{ episodeId: watched[0]!.id }]);
    expect(
      await db.select().from(tvEpisodes).where(eq(tvEpisodes.libraryFileId, extra!)),
    ).toMatchObject([{ id: watched[0]!.id }]);
    expect(await fileRow(extra!)).toMatchObject({ titleId: first.titleId });
    await db.delete(users).where(eq(users.id, watcher!.id));
  });

  it('keeps the chosen movie when the media server takes the file for another one', async () => {
    const [server] = await db
      .insert(mediaServers)
      .values({ name: 'Server', type: 'jellyfin', url: 'http://server' })
      .returning();
    const [library] = await db
      .insert(mediaLibraries)
      .values({
        ...{ mediaServerId: server!.id, externalId: 'l', contentType: 'movies', moduleId: 'movies' },
        ...{ name: 'Movies', path: '/data/films' },
      })
      .returning();
    const [item] = await db
      .insert(mediaItems)
      .values({
        ...{ mediaLibraryId: library!.id, externalId: 'i', title: 'Metropolis' },
        ...{ contentType: 'movie', year: 1927 },
        details: { filePath: '/data/films/Rip/capture.mkv', providerIds: { Tmdb: '2' } },
      })
      .returning();
    const [file] = await addFiles('movies', ['Rip/capture.mkv']);
    const { titleId } = await match('movies', [file!], byId(1));
    await runMovieImport(createMovieImportStore(db), {
      chosenTitleOf: await loadChosenTitles(db, 'movies'),
    });
    expect(await db.select().from(movies)).toMatchObject([
      { id: titleId, title: 'Nosferatu', tmdbId: 1, libraryFileId: file, mediaItemId: item!.id },
    ]);
    await db.delete(mediaServers).where(eq(mediaServers.id, server!.id));
  });

  it('finds the choice for a path of the media server, unless it may be the one of another file', async () => {
    const [one, two] = await addFiles('movies', ['Rip/capture.mkv', 'deep/Rip/other.mkv']);
    await addFiles('movies', ['a/Rip/capture.mkv', 'Rip/loose.mkv']);
    const { titleId } = await match('movies', [one!], byId(1));
    await match('movies', [two!], { titleId });
    const chosenTitleOf = await loadChosenTitles(db, 'movies');
    const chosen = { titleId, episode: null };
    expect(chosenTitleOf('/media/movies/Rip/capture.mkv')).toEqual(chosen);
    expect(chosenTitleOf('/data/films/Rip/capture.mkv')).toEqual(chosen);
    expect(chosenTitleOf('/data/films/deep/Rip/other.mkv')).toEqual(chosen);
    // Another file without a choice, and one that nobody knows.
    expect(chosenTitleOf('/data/films/a/Rip/capture.mkv')).toBeNull();
    expect(chosenTitleOf('/data/films/capture.mkv')).toBeNull();
    // The title is gone.
    await db.delete(movies);
    expect((await loadChosenTitles(db, 'movies'))('/data/films/Rip/capture.mkv')).toBeNull();
  });

  it('forgets why an ignored file had no title when its folder gets another type', async () => {
    const scans = createLibraryScanStore(db);
    const [file] = await addFiles('movies', ['capture.mkv']);
    await store.ignore([file!]);
    const { rootFolderId, path, inode, device } = await fileRow(file!);
    const facts = { rootFolderId, path, inode, device, size: 5, modifiedAt: new Date(0) };
    await scans.update(
      [{ id: file!, ...facts, module: 'tv', state: 'ignored', reason: null, readState: 'ignored' }],
      new Date(),
    );
    expect(await fileRow(file!)).toMatchObject({
      ...{ state: 'ignored', reason: null, candidates: null, choice: null, titleId: null },
    });
    expect(await store.stopIgnoring([file!])).toEqual({ hasNew: true });
  });

  it('gives a book its file', async () => {
    const [author] = await db.insert(bookAuthors).values({ name: 'Bram Stoker' }).returning();
    const [book] = await db
      .insert(bookBooks)
      .values({ authorId: author!.id, title: 'Dracula' })
      .returning();
    const [file] = await addFiles('books', ['scan.epub']);
    await match('books', [file!], { titleId: book!.id });
    expect(await db.select().from(bookEditions)).toMatchObject([
      { bookId: book!.id, libraryFileId: file, format: 'epub' },
    ]);
    await matcher.undo([file!]);
    expect(await db.select().from(bookEditions)).toEqual([]);
  });

  it('ignores files and puts them back as they were', async () => {
    const [a, b] = await addFiles('movies', ['a.mkv', 'b.mkv']);
    await store.ignore([a!]);
    expect(await store.counts()).toMatchObject({ movies: 1, ignored: 1, tv: 0 });
    expect((await store.files('ignored')).map(({ id }) => id)).toEqual([a]);
    expect((await store.files('movies')).map(({ id }) => id)).toEqual([b]);
    expect(await store.stopIgnoring([a!, b!])).toEqual({ hasNew: false });
    expect(await fileRow(a!)).toMatchObject({
      ...{ state: 'unidentified', reason: 'no_clear_match', candidates: GUESSES },
    });
  });

  it('leaves out the files of a type that gets no titles', async () => {
    const [badName] = await addFiles('audiobooks', ['a.m4b'], { reason: 'name_not_utf8' });
    await addFiles('audiobooks', ['b.m4b'], { state: 'ignored' });
    await addFiles('movies', ['c.mkv']);
    expect(await store.counts()).toEqual({ tv: 0, movies: 1, music: 0, books: 0, ignored: 0 });
    expect(await store.files('ignored')).toEqual([]);
    await expect(matcher.undo([badName!])).rejects.toMatchObject({ code: 'nothing_to_undo' });
  });

  it('finds library titles by name, also ones with signs that SQL reads', async () => {
    await db.insert(movies).values([{ title: '100% Wolf', year: 2020 }, { title: '1000 Wolves' }]);
    const found = await store.titles('movies', { name: '100% w' });
    expect(found).toMatchObject([{ title: '100% Wolf', year: 2020, providerId: null }]);
    for (const module of ['tv', 'music', 'books'] as const) {
      expect(await store.titles(module, { name: 'x' })).toEqual([]);
      expect(await store.titles(module, { providerIds: ['1'] })).toEqual([]);
    }
  });

  it('lists the files of a title with what each is, and scans their folders only', async () => {
    const trigger = { scan: vi.fn(async () => ''), scanFolder: vi.fn(async () => '') };
    const files = createTitleFiles({ db, trigger });
    const ids = await addFiles('tv', [
      ...['Lights/S01E01 480p DVD.mkv', 'Lights/Season 1/S01E01 1080p WEB-DL.mkv', 'Lights/x.mkv'],
    ]);
    const { titleId } = await match('tv', ids, byId(7));
    const listed = await files.list({ module: 'tv', titleId });
    expect(listed.map(({ name, role, size }) => [name, role, size])).toEqual([
      ['S01E01 480p DVD.mkv', 'other', 5],
      ['S01E01 1080p WEB-DL.mkv', null, 5],
      ['x.mkv', 'no_episode', 5],
    ]);
    expect(listed[1]).toMatchObject({
      ...{ path: '/media/tv/Lights/Season 1/S01E01 1080p WEB-DL.mkv', isMissing: false },
      quality: { resolution: '1080p' },
    });
    await files.scan({ module: 'tv', titleId });
    expect(trigger.scanFolder.mock.calls).toEqual([[(await fileRow(ids[0]!)).rootFolderId, 'Lights']]);
    expect(trigger.scan).not.toHaveBeenCalled();
  });

  it('marks which version of a movie plays', async () => {
    const files = createTitleFiles({ db, trigger: { scan: vi.fn(), scanFolder: vi.fn() } });
    const ids = await addFiles('movies', ['N/N 480p DVD.mkv', 'N/N 1080p WEB-DL.mkv']);
    const { titleId } = await match('movies', ids, byId(1));
    expect((await files.list({ module: 'movies', titleId })).map(({ role }) => role)).toEqual([
      ...['default', 'other'],
    ]);
  });
});
